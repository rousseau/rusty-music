// SPDX-License-Identifier: GPL-3.0-or-later
//! Démixage en stems (module 3 — Éditeur / MAO).
//!
//! Sépare un morceau en batterie, basse, voix et « autre », par HTDemucs
//! exécuté sur Burn. Le modèle n'est pas importé depuis ONNX : `docs/module3-
//! demixage.md` raconte pourquoi cette voie a été écartée — 66 % du graphe
//! exporté n'est qu'une transformée de Fourier déroulée, et le backend GPU
//! s'y trompait. On s'appuie sur `demucs-core`, où la STFT reste en Rust et
//! où Burn ne reçoit que le réseau.

pub mod coach;
pub mod decode;
pub mod etirement;
pub mod greffe;
pub mod presence;
pub mod pulsation;
pub mod roformer;
pub mod wav;

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use demucs_core::listener::{ForwardEvent, ForwardListener};
use demucs_core::model::metadata::{self, ModelInfo, StemId};
use demucs_core::{Demucs, ModelOptions};

pub use decode::{Stereo, SR};

/// Le backend, choisi à la compilation — même règle que le module 2.
///
/// Côté GPU, `fusion` et `autotune` ne sont pas facultatifs pour ce modèle :
/// mesuré 90 s par segment sans eux, 728 ms avec. Ils sont activés par la
/// feature `gpu` du crate.
#[cfg(feature = "gpu")]
pub type Moteur = burn::backend::Wgpu<f32, i32>;
#[cfg(not(feature = "gpu"))]
pub type Moteur = burn::backend::NdArray<f32>;

/// Nom du backend, pour les traces.
pub fn moteur() -> &'static str {
    if cfg!(feature = "gpu") {
        "wgpu"
    } else {
        "ndarray (CPU)"
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("poids du modèle introuvables : {0}")]
    PoidsAbsents(String),

    #[error("téléchargement des poids : {0}")]
    Telechargement(String),

    #[error("lecture des poids : {0}")]
    Poids(#[from] std::io::Error),

    #[error("modèle : {0}")]
    Modele(String),

    #[error("décodage : {0}")]
    Decodage(#[from] decode::Error),

    #[error("écriture : {0}")]
    Ecriture(#[from] wav::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Exécute un futur jusqu'à son terme, sur le fil courant.
///
/// Les futurs de `demucs-core` n'attendent que le GPU : ni ordonnanceur ni
/// entrées-sorties, seulement d'être relancés quand leur réveil sonne. Trente
/// lignes suffisent, et `CLAUDE.md` demande de ne pas ajouter de dépendance
/// sans raison — `pollster`, que `demucs-rs` emploie pour exactement cela,
/// ne fait rien d'autre.
fn attendre<F: Future>(futur: F) -> F::Output {
    struct Reveil(std::thread::Thread);
    impl std::task::Wake for Reveil {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
        fn wake_by_ref(self: &Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = std::task::Waker::from(Arc::new(Reveil(std::thread::current())));
    let mut ctx = std::task::Context::from_waker(&waker);
    let mut futur = std::pin::pin!(futur);
    loop {
        match futur.as_mut().poll(&mut ctx) {
            std::task::Poll::Ready(v) => return v,
            std::task::Poll::Pending => std::thread::park(),
        }
    }
}

/// Les variantes de démixage disponibles : trois HTDemucs, et BS-RoFormer.
///
/// Le défaut est [`Variante::Standard`] : c'est le meilleur rapport
/// qualité/temps, et les autres ont chacune une contrepartie que la
/// documentation assume.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Variante {
    /// 84 Mo, un réseau généraliste, quatre stems. 7,8 × le temps réel.
    #[default]
    Standard,
    /// 84 Mo, six stems — ajoute guitare et piano. Même vitesse, mais la
    /// séparation des quatre stems de base y est un peu moins bonne.
    SixStems,
    /// 333 Mo, quatre réseaux spécialisés (un par stem). La variante que
    /// Demucs recommande pour la qualité, et environ quatre fois plus lente
    /// puisqu'il faut faire tourner les quatre.
    Affinee,
    /// 699 Mo, BS-RoFormer « SW », six stems. Le meilleur au banc
    /// (`experiments/roformer/README.md` : +2,4 dB sur la batterie, basse
    /// transcrite nettement plus juste), et le plus lent. **Licence non
    /// déclarée, auteur inconnu** : téléchargé à la source, jamais
    /// redistribué (`docs/module3-roformer.md`).
    RoformerSw,
}

/// Les stems de SW, dans l'ordre de ses têtes de masque.
const STEMS_SW: [StemId; 6] = [
    StemId::Bass,
    StemId::Drums,
    StemId::Other,
    StemId::Vocals,
    StemId::Guitar,
    StemId::Piano,
];

/// Source des poids de SW — le miroir qui a pris le relais du dépôt
/// d'origine supprimé, à une révision épinglée (`scripts/preparer-roformer.sh`).
const URL_SW: &str = "https://huggingface.co/enerjazzer/BS-ROFO-SW-Fixed/resolve/a443a2985534b3bc815ef54a5d446c6a0390f974/BS-Rofo-SW-Fixed.ckpt";

/// Dépôt des poids safetensors — voir [`Variante::url`].
const DEPOT_POIDS: &str = "https://huggingface.co/set-soft/audio_separation/resolve/main/Demucs";

impl Variante {
    /// Nom en ligne de commande, et nom du fichier de poids.
    pub fn nom(self) -> &'static str {
        match self {
            Variante::Standard => metadata::HTDEMUCS_ID,
            Variante::SixStems => metadata::HTDEMUCS_6S_ID,
            Variante::Affinee => metadata::HTDEMUCS_FT_ID,
            Variante::RoformerSw => "bsrofo_sw",
        }
    }

    pub fn analyser(nom: &str) -> Option<Self> {
        match nom {
            metadata::HTDEMUCS_ID => Some(Variante::Standard),
            metadata::HTDEMUCS_6S_ID => Some(Variante::SixStems),
            metadata::HTDEMUCS_FT_ID => Some(Variante::Affinee),
            "bsrofo_sw" => Some(Variante::RoformerSw),
            _ => None,
        }
    }

    /// Une variante de HTDemucs ? (Les autres ne passent pas par `demucs-core`.)
    pub fn htdemucs(self) -> bool {
        self != Variante::RoformerSw
    }

    fn infos(self) -> &'static ModelInfo {
        match self {
            Variante::Standard => &metadata::HTDEMUCS,
            Variante::SixStems => &metadata::HTDEMUCS_6S,
            Variante::Affinee => &metadata::HTDEMUCS_FT,
            Variante::RoformerSw => unreachable!("BS-RoFormer n'a pas de métadonnées demucs-core"),
        }
    }

    /// Nom du fichier de poids attendu dans `models/`.
    pub fn fichier(self) -> &'static str {
        match self {
            Variante::RoformerSw => roformer::FICHIER_SW,
            _ => self.infos().filename,
        }
    }

    /// Taille exacte du fichier de poids, en octets — celle que sert le dépôt
    /// (`Content-Length`, mesurée). **Pas `size_mb` de `demucs-core`** : il
    /// annonce 84 Mo pour la variante à six stems, qui en pèse 55.
    pub fn octets(self) -> u64 {
        match self {
            Variante::Standard => 84_030_696,
            Variante::SixStems => 54_890_960,
            Variante::Affinee => 336_125_008,
            Variante::RoformerSw => 699_412_152,
        }
    }

    /// Poids du téléchargement, en mégaoctets (décimaux), arrondi.
    pub fn megaoctets(self) -> u32 {
        (self.octets() as f64 / 1e6).round() as u32
    }

    /// Où les poids se téléchargent : ceux de Meta (MIT) en safetensors,
    /// redistribués par set-soft — la source de `scripts/preparer-demucs.sh`
    /// et de `demucs-rs`.
    pub fn url(self) -> String {
        match self {
            Variante::RoformerSw => URL_SW.into(),
            _ => format!("{DEPOT_POIDS}/{}", self.fichier()),
        }
    }

    /// Empreinte SHA-256 connue du dépôt — même valeur que
    /// `scripts/preparer-demucs.sh`, qui ne vérifie aujourd'hui que la
    /// variante par défaut (`Standard`). `None` pour les deux autres, faute
    /// d'avoir été mesurées sur un téléchargement réel : leur téléchargement
    /// applicatif reste accepté, avec un avertissement, plutôt que refusé
    /// pour un défaut de données qu'on ne peut pas combler sans les
    /// télécharger nous-mêmes pour en mesurer l'empreinte.
    pub fn sha256(self) -> Option<&'static str> {
        match self {
            Variante::Standard => {
                Some("8193504cdfb3943adaf039b8acb524a46e87ebf232c383ac7a32c80a6578423e")
            }
            Variante::RoformerSw => Some(roformer::SHA256_SW),
            Variante::SixStems | Variante::Affinee => None,
        }
    }

    /// Les poids sont-ils déjà sur cette machine ?
    pub fn presente(self) -> bool {
        rusty_music_core::modeles::trouver(self.fichier()).is_some()
    }

    /// Les stems que cette variante produit.
    pub fn stems(self) -> &'static [StemId] {
        match self {
            Variante::RoformerSw => &STEMS_SW,
            _ => self.infos().stems,
        }
    }

    /// Script qui prépare ses poids à la main.
    fn script(self) -> String {
        match self {
            Variante::RoformerSw => "./scripts/preparer-roformer.sh".into(),
            _ => format!("./scripts/preparer-demucs.sh {}", self.nom()),
        }
    }

    fn options(self) -> ModelOptions {
        match self {
            Variante::Standard => ModelOptions::FourStem,
            Variante::SixStems => ModelOptions::SixStem,
            // Les quatre sous-modèles, donc les quatre stems : demander moins
            // n'économiserait rien puisqu'il faut de toute façon les charger.
            Variante::Affinee => ModelOptions::FineTuned(metadata::HTDEMUCS_FT.stems.to_vec()),
            Variante::RoformerSw => unreachable!("BS-RoFormer ne passe pas par demucs-core"),
        }
    }
}

/// Un stem séparé, prêt à être écrit.
pub struct Piste {
    pub nom: &'static str,
    pub gauche: Vec<f32>,
    pub droite: Vec<f32>,
}

/// Avancement d'une séparation, rapporté au fil du calcul.
///
/// Un morceau plus long que la fenêtre d'entraînement (~7,8 s) est découpé en
/// segments qui se recouvrent : c'est le seul jalon régulier que `demucs-core`
/// émette pendant l'inférence, et donc la mesure d'avancement. En dessous de
/// cette durée tout passe en un bloc et `segments_total` reste à zéro — la
/// séparation est alors quasi instantanée.
#[derive(Debug, Clone, Default)]
pub struct Progres {
    /// Segments franchis, et leur nombre total (0 tant qu'il est inconnu).
    pub segments_faits: usize,
    pub segments_total: usize,
    /// Variante affinée seulement : le stem dont le réseau tourne à présent.
    /// Les quatre réseaux passent l'un après l'autre — autant dire lequel.
    pub stem: Option<&'static str>,
}

/// Traduit les évènements de `demucs-core` en [`Progres`] pour l'appelant.
///
/// On n'écoute que le découpage en segments et, pour la variante affinée, la
/// fin de chaque réseau ; les évènements par couche du réseau sont ignorés.
struct Ecouteur<'a> {
    rappel: &'a mut dyn FnMut(&Progres),
    etat: Progres,
    stems: &'static [StemId],
    affinee: bool,
}

impl ForwardListener for Ecouteur<'_> {
    fn on_event(&mut self, event: ForwardEvent) {
        match event {
            ForwardEvent::ChunkStarted { index, total } => {
                self.etat.segments_faits = index;
                self.etat.segments_total = total;
                (self.rappel)(&self.etat);
            }
            ForwardEvent::ChunkDone { index, total } => {
                self.etat.segments_faits = index + 1;
                self.etat.segments_total = total;
                (self.rappel)(&self.etat);
            }
            // Variante affinée : un réseau par stem, dans l'ordre de `stems`.
            // Celui qui vient de finir porte `index` ; le suivant démarre.
            ForwardEvent::StemDone { index, total } if self.affinee => {
                self.etat.stem = self.stems.get((index + 1) % total).map(|s| s.as_str());
                (self.rappel)(&self.etat);
            }
            _ => {}
        }
    }
}

/// Où s'écrivent les stems d'une séparation en cours, dans leur dossier.
const DOSSIER_PROVISOIRE: &str = ".provisoire";

/// Écrit un jeu de stems dans `dossier`, un WAV par piste.
///
/// Les fichiers portent le nom du morceau suivi du stem, pour qu'un dossier
/// contenant plusieurs séparations reste lisible.
///
/// **Tous ou aucun** : ils sont écrits à part, dans [`DOSSIER_PROVISOIRE`], et
/// ne prennent leur nom qu'une fois complets. Une séparation interrompue
/// (disque plein, app fermée) laissait sinon des stems tronqués, ou une partie
/// seulement du jeu, que l'app tenait ensuite pour prêts.
fn ecrire_pistes(entree: &Path, dossier: &Path, pistes: &[Piste]) -> Result<Vec<PathBuf>> {
    let provisoire = dossier.join(DOSSIER_PROVISOIRE);
    // Les restes d'une séparation interrompue.
    let _ = std::fs::remove_dir_all(&provisoire);
    std::fs::create_dir_all(&provisoire)?;
    let base = entree
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "morceau".into());

    let mut ecrits = Vec::with_capacity(pistes.len());
    for p in pistes {
        let nom = format!("{base} — {}.wav", p.nom);
        wav::ecrire(&provisoire.join(&nom), &p.gauche, &p.droite, SR)?;
        ecrits.push(dossier.join(nom));
    }
    for sortie in &ecrits {
        if let Some(nom) = sortie.file_name() {
            std::fs::rename(provisoire.join(nom), sortie)?;
        }
    }
    let _ = std::fs::remove_dir(&provisoire);
    Ok(ecrits)
}

/// Le réseau chargé : HTDemucs par `demucs-core`, ou notre BS-RoFormer.
enum Modele {
    Demucs(Demucs<Moteur>),
    Roformer(Box<roformer::Roformer<Moteur>>),
}

/// Le démixeur, modèle chargé en mémoire.
pub struct Demixeur {
    modele: Modele,
    variante: Variante,
}

impl Demixeur {
    /// Fait en sorte que les poids d'une variante soient sur la machine : rien
    /// si elles y sont déjà, sinon le téléchargement, une fois pour toutes.
    ///
    /// C'est ce qui évite d'avoir à lancer `scripts/preparer-demucs.sh` à la
    /// main : choisir la variante affinée (333 Mo) suffit à la demander.
    /// `avancer(octets_reçus, octets_attendus)` n'est appelé que s'il y a
    /// quelque chose à télécharger. Rend vrai si un téléchargement a eu lieu.
    pub fn assurer_poids(
        variante: Variante,
        avancer: impl FnMut(u64, Option<u64>),
    ) -> Result<bool> {
        if variante.presente() {
            return Ok(false);
        }
        // Une réponse bien en dessous du poids attendu n'est pas un modèle
        // (page d'erreur, tronqué) : on exige au moins 90 % de sa taille.
        let minimum = variante.octets() / 10 * 9;
        if variante.sha256().is_none() {
            tracing::warn!(
                variante = variante.nom(),
                "poids téléchargés sans vérification d'intégrité (empreinte inconnue)"
            );
        }
        rusty_music_core::modeles::telecharger(
            variante.fichier(),
            &variante.url(),
            minimum,
            variante.sha256(),
            avancer,
        )
        .map_err(|e| Error::Telechargement(e.to_string()))?;
        Ok(true)
    }

    /// Charge les poids d'une variante.
    ///
    /// `dossier` vaut `None` dans le cas courant : les poids sont cherchés là
    /// où `rusty_music_core::modeles` les attend, ce qui couvre aussi bien le
    /// dépôt que l'application empaquetée. Un chemin explicite ne sert qu'à en
    /// désigner d'autres.
    pub fn charger(dossier: Option<&Path>, variante: Variante) -> Result<Self> {
        let poids = match dossier {
            Some(d) => d.join(variante.fichier()),
            None => rusty_music_core::modeles::trouver(variante.fichier()).unwrap_or_default(),
        };
        if !poids.is_file() {
            return Err(Error::PoidsAbsents(format!(
                "{}\n  {}",
                rusty_music_core::modeles::introuvable(variante.fichier()),
                rusty_music_core::modeles::remede(&variante.script())
            )));
        }
        let modele = if variante.htdemucs() {
            let octets = std::fs::read(&poids)?;
            Modele::Demucs(
                Demucs::<Moteur>::from_bytes(variante.options(), &octets, Default::default())
                    .map_err(|e| Error::Modele(e.to_string()))?,
            )
        } else {
            Modele::Roformer(Box::new(roformer::Roformer::charger(
                &poids,
                roformer::Config::sw(),
                &Default::default(),
            )?))
        };
        Ok(Self { modele, variante })
    }

    /// Fait tourner le modèle une fois à vide.
    ///
    /// Sur GPU, la première inférence compile ses noyaux et fait tourner
    /// l'autotune : 4,5 s mesurées. Les payer ici, plutôt que sur le premier
    /// morceau, rend les mesures suivantes lisibles.
    ///
    /// Pas pour BS-RoFormer : ses noyaux dépendent de la taille fixe d'un
    /// segment, la chauffe coûterait un segment entier (5 à 10 s) sans rien
    /// épargner au premier.
    pub fn chauffer(&self) {
        if let Modele::Demucs(m) = &self.modele {
            attendre(m.warmup());
        }
    }

    /// BS-RoFormer : les stems d'un morceau, `avancer(fait, total)` par segment.
    fn separer_roformer(
        m: &roformer::Roformer<Moteur>,
        audio: &Stereo,
        avancer: impl FnMut(usize, usize),
    ) -> Result<Vec<Piste>> {
        let stems = m.separer(&audio.gauche, &audio.droite, avancer)?;
        Ok(m.config()
            .stems
            .iter()
            .zip(stems)
            .map(|(&nom, [gauche, droite])| Piste {
                nom,
                gauche,
                droite,
            })
            .collect())
    }

    /// Sépare un morceau déjà décodé.
    pub fn separer(&self, audio: &Stereo) -> Result<Vec<Piste>> {
        let m = match &self.modele {
            Modele::Demucs(m) => m,
            Modele::Roformer(m) => return Self::separer_roformer(m, audio, |_, _| {}),
        };
        let stems = attendre(m.separate(&audio.gauche, &audio.droite, SR))
            .map_err(|e| Error::Modele(e.to_string()))?;
        Ok(stems
            .into_iter()
            .map(|s| Piste {
                nom: s.id.as_str(),
                gauche: s.left,
                droite: s.right,
            })
            .collect())
    }

    /// Sépare un fichier et écrit les stems dans `dossier`, en rappelant
    /// `progres` à chaque jalon du calcul (voir [`Progres`]).
    ///
    /// L'interface du mode Éditer s'en sert pour la barre de progression : le
    /// premier appel arrive quand le découpage en segments est connu, donc
    /// après le décodage et la chauffe.
    pub fn separer_fichier_suivi(
        &self,
        entree: &Path,
        dossier: &Path,
        mut progres: impl FnMut(&Progres),
    ) -> Result<Vec<PathBuf>> {
        let audio = decode::stereo(entree)?;
        tracing::info!(
            secondes = audio.duree(),
            "décodé, séparation sur {}",
            moteur()
        );

        let m = match &self.modele {
            Modele::Demucs(m) => m,
            Modele::Roformer(m) => {
                let mut etat = Progres::default();
                let pistes = Self::separer_roformer(m, &audio, |fait, total| {
                    etat.segments_faits = fait;
                    etat.segments_total = total;
                    progres(&etat);
                })?;
                return ecrire_pistes(entree, dossier, &pistes);
            }
        };
        let mut ecouteur = Ecouteur {
            rappel: &mut progres,
            etat: Progres::default(),
            stems: self.variante.stems(),
            affinee: self.variante == Variante::Affinee,
        };
        let stems =
            attendre(m.separate_with_listener(&audio.gauche, &audio.droite, SR, &mut ecouteur))
                .map_err(|e| Error::Modele(e.to_string()))?;

        let pistes: Vec<Piste> = stems
            .into_iter()
            .map(|s| Piste {
                nom: s.id.as_str(),
                gauche: s.left,
                droite: s.right,
            })
            .collect();
        ecrire_pistes(entree, dossier, &pistes)
    }
}

/// Rapport signal/distorsion, en décibels.
///
/// Sert au contrôle de bout en bout : la somme des stems doit reconstituer le
/// mélange. `demucs-core` exige 20 dB dans son propre test ; en dessous, la
/// séparation a perdu de la matière en route.
pub fn sdr(reference: &[f32], estimation: &[f32]) -> f64 {
    let signal: f64 = reference.iter().map(|x| (*x as f64).powi(2)).sum();
    let bruit: f64 = reference
        .iter()
        .zip(estimation)
        .map(|(a, b)| ((*a - *b) as f64).powi(2))
        .sum();
    if bruit <= f64::MIN_POSITIVE {
        return f64::INFINITY;
    }
    10.0 * (signal / bruit).log10()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_sdr_recompense_la_ressemblance() {
        let r: Vec<f32> = (0..1000).map(|i| (i as f32 / 50.0).sin()).collect();
        assert!(sdr(&r, &r).is_infinite(), "identique = pas de distorsion");

        // Un bruit à 1 % doit donner environ 40 dB.
        let bruite: Vec<f32> = r
            .iter()
            .enumerate()
            .map(|(i, x)| x + 0.01 * (i as f32).sin())
            .collect();
        let d = sdr(&r, &bruite);
        assert!((30.0..50.0).contains(&d), "SDR inattendu : {d:.1} dB");

        // Un signal sans rapport doit tomber vers zéro, voire en dessous.
        let autre: Vec<f32> = (0..1000).map(|i| (i as f32 / 7.0).cos()).collect();
        assert!(sdr(&r, &autre) < 6.0);
    }

    #[test]
    fn attendre_execute_un_futur_immediat() {
        assert_eq!(attendre(async { 21 * 2 }), 42);
    }

    #[test]
    fn les_variantes_se_nomment_et_se_relisent() {
        for v in [Variante::Standard, Variante::SixStems, Variante::Affinee] {
            assert_eq!(
                Variante::analyser(v.nom()),
                Some(v),
                "aller-retour sur {v:?}"
            );
            assert!(v.fichier().ends_with(".safetensors"));
        }
        assert_eq!(Variante::default(), Variante::Standard);
        assert_eq!(Variante::analyser("htdemucs_v9"), None);
        // Six stems veut dire six, et l'affinée reste sur quatre.
        assert_eq!(Variante::SixStems.stems().len(), 6);
        assert_eq!(Variante::Standard.stems().len(), 4);
        assert!(Variante::Affinee.megaoctets() > Variante::Standard.megaoctets());
        // BS-RoFormer : le .ckpt d'origine, six stems, empreinte connue.
        let sw = Variante::RoformerSw;
        assert_eq!(Variante::analyser(sw.nom()), Some(sw));
        assert!(!sw.htdemucs());
        assert_eq!(sw.fichier(), "BS-Rofo-SW-Fixed.ckpt");
        assert!(sw.url().ends_with(&format!("/{}", sw.fichier())));
        assert_eq!(sw.stems().len(), 6);
        assert!(sw.sha256().is_some());
        // L'adresse doit désigner le fichier que la recherche attend, sinon le
        // poids téléchargé ne serait jamais retrouvé.
        for v in [Variante::Standard, Variante::SixStems, Variante::Affinee] {
            assert!(v.url().starts_with("https://"));
            assert!(
                v.url().ends_with(&format!("/{}", v.fichier())),
                "{}",
                v.url()
            );
        }
    }
    /// Le vrai dépôt, la vraie redirection vers le CDN : la variante à six
    /// stems (55 Mo) arrive complète, à la taille de notre table.
    ///
    /// Sort sur le réseau : hors de la CI (`cargo test -- --ignored`).
    #[test]
    #[ignore = "télécharge 55 Mo"]
    fn le_depot_sert_les_poids_a_la_taille_attendue() {
        let dossier = std::env::temp_dir().join("rusty-music-test-poids-reels");
        let _ = std::fs::remove_dir_all(&dossier);
        let v = Variante::SixStems;
        let mut dernier = (0, None);
        let chemin = rusty_music_core::modeles::telecharger_dans(
            &dossier,
            v.fichier(),
            &v.url(),
            v.octets() / 10 * 9,
            v.sha256(),
            |vus, total| dernier = (vus, total),
        )
        .expect("téléchargement");
        assert_eq!(std::fs::metadata(&chemin).unwrap().len(), v.octets());
        assert_eq!(dernier, (v.octets(), Some(v.octets())));
        let _ = std::fs::remove_dir_all(&dossier);
    }

    /// Des stems complets ou pas de stems : ni reste, ni jeu entamé.
    #[test]
    fn les_stems_s_ecrivent_tous_ou_aucun() {
        let d = std::env::temp_dir().join(format!("rusty-stems-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let piste = |nom| Piste {
            nom,
            gauche: vec![0.1; 64],
            droite: vec![0.1; 64],
        };
        let noms = || {
            let mut n: Vec<_> = std::fs::read_dir(&d)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            n.sort();
            n
        };
        let entree = Path::new("/m/Titre.flac");

        // La seconde piste ne peut pas s'écrire : son nom désigne un dossier
        // qui n'existe pas.
        assert!(ecrire_pistes(entree, &d, &[piste("bass"), piste("absent/x")]).is_err());
        assert_eq!(noms(), [DOSSIER_PROVISOIRE]);

        let ecrits = ecrire_pistes(entree, &d, &[piste("bass"), piste("drums")]).unwrap();
        assert_eq!(noms(), ["Titre — bass.wav", "Titre — drums.wav"]);
        assert!(ecrits.iter().all(|f| f.is_file()));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
