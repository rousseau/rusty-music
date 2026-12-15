// SPDX-License-Identifier: GPL-3.0-or-later
//! Lecture audio (module 1) : sortie, transport, file d'attente.
//!
//! Crate séparé du cœur d'ingestion à dessein : la pile audio du système
//! (CoreAudio, ALSA, WASAPI) n'a rien à faire dans un binaire qui se contente
//! de lire la base. Le lecteur ne connaît que des chemins — c'est la base qui
//! les lui fournit, aucun module ne relit le disque de son côté.
//!
//! Le décodage passe par `rodio`, qui s'appuie sur `symphonia` — le décodeur
//! retenu dans `docs/architecture.md`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rodio::{Decoder, DeviceSinkBuilder, MixerDeviceSink};
use tracing::debug;

pub mod amelioration;
pub mod aura;
pub mod gapless;
mod garde;
pub mod horloge;
pub mod instrument;
pub mod latence;
pub mod multipiste;
pub mod retour;
pub mod scratch;
pub mod spectre;
pub use amelioration::{amelioration, enregistrer_taux_sortie, Amelioration};
pub use latence::{detail_latence_sortie, latence_sortie, DetailLatence};
pub use multipiste::Multipiste;
pub use spectre::Spectre;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("aucune sortie audio disponible : {0}")]
    Output(#[from] rodio::DeviceSinkError),

    #[error("ouverture impossible de {path} : {source}")]
    Open {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("format non décodable pour {path} : {source}")]
    Decode {
        path: PathBuf,
        #[source]
        source: rodio::decoder::DecoderError,
    },

    #[error(transparent)]
    Opus(#[from] rusty_music_core::Error),

    #[error("étirement impossible : {0}")]
    Etirement(String),

    #[error("déplacement impossible dans la piste : {0}")]
    Seek(#[from] rodio::source::SeekError),

    #[error("durée inconnue pour {path} : enveloppe incalculable")]
    DureeInconnue { path: PathBuf },

    #[error("aucune piste à lire")]
    Vide,

    #[error("la sortie audio ne répond plus")]
    SortieMorte,
}

/// Un fichier Opus chargé en mémoire, ou `None` si ce n'en est pas un.
///
/// rodio décode par symphonia, qui ne connaît pas Opus. Le cœur sait le faire ;
/// il rend des échantillons entrelacés que `SamplesBuffer` transforme en source
/// rodio ordinaire, jouable et mesurable comme les autres.
///
/// **Le morceau entier tient en mémoire** — une soixantaine de mégaoctets pour
/// quatre minutes en stéréo. C'est le prix d'un format que la chaîne de
/// décodage en flux ne sait pas ouvrir, et il ne concerne que ces fichiers.
pub(crate) fn opus_en_memoire(
    path: &Path,
    gain_lineaire: f32,
) -> Result<Option<rodio::buffer::SamplesBuffer>> {
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("opus"))
    {
        return Ok(None);
    }
    let piste = rusty_music_core::opus::decoder(path)?;
    let canaux = u16::try_from(piste.canaux).unwrap_or(2).max(1);
    Ok(Some(tampon_traite(
        piste.echantillons,
        rusty_music_core::opus::SR,
        canaux,
        gain_lineaire,
    )))
}

/// Applique la chaîne d'amélioration (gain de normalisation, rééchantillonnage
/// vers la sortie, excitation si « E » est actif) au tampon décodé, puis le
/// remet en source `rodio`. Point de passage unique des deux branches de
/// [`ouvrir`].
fn tampon_traite(
    mut echantillons: Vec<f32>,
    taux: u32,
    canaux: u16,
    gain_lineaire: f32,
) -> rodio::buffer::SamplesBuffer {
    let taux = amelioration::traiter(&mut echantillons, taux, canaux, gain_lineaire);
    rodio::buffer::SamplesBuffer::new(
        canaux.try_into().expect("au moins un canal"),
        taux.try_into().expect("fréquence non nulle"),
        echantillons,
    )
}

/// Décode entièrement une source en mémoire.
///
/// **C'est le tampon anti-coupure.** `rodio` tirait jusqu'ici ses échantillons
/// d'un `Decoder` branché sur le fichier : toute lecture pendant la lecture —
/// un scan, une passe d'analyse, l'OS qui sollicite le disque pour autre
/// chose — pouvait retarder un paquet et couper le son. Une fois décodée ici,
/// la piste ne dépend plus du disque : elle vit en RAM, comme les fichiers
/// Opus le font déjà plus haut ([`opus_en_memoire`]) par nécessité (`rodio` ne
/// sait pas les décoder en flux). On applique maintenant la même recette à
/// tous les formats, mais par choix.
///
/// Le seek en profite aussi : sauter dans un `SamplesBuffer` est un calcul
/// direct sur l'index, pas une reprise de décodage depuis la dernière image
/// clé.
///
/// Le prix est en mémoire (une soixantaine de mégaoctets pour quatre minutes
/// en stéréo) et en temps de préchargement — mais `ouvrir` n'est appelée que
/// par le préchargement (voir [`Player::completer`] et son commentaire côté
/// appli desktop), déjà conçu pour tolérer un disque lent.
fn decoder_en_memoire(
    source: Box<dyn rodio::Source + Send>,
    gain_lineaire: f32,
    rognage: Option<&crate::gapless::Rognage>,
) -> rodio::buffer::SamplesBuffer {
    let canaux = source.channels().get();
    let taux = source.sample_rate().get();
    let mut echantillons: Vec<rodio::Sample> = source.collect();
    if let Some(r) = rognage {
        rogner(&mut echantillons, usize::from(canaux), r);
    }
    tampon_traite(echantillons, taux, canaux, gain_lineaire)
}

/// Retire les trames d'amorçage et de bourrage d'une piste décodée, **avant**
/// tout rééchantillonnage : le rognage est exprimé à la fréquence du fichier.
fn rogner(echantillons: &mut Vec<rodio::Sample>, canaux: usize, r: &crate::gapless::Rognage) {
    let debut = (r.debut * canaux).min(echantillons.len());
    echantillons.drain(..debut);
    if let Some(l) = r.longueur {
        echantillons.truncate(l * canaux);
    }
}

/// Ouvre `track` et rend une source jouable, entièrement décodée en mémoire —
/// voir [`decoder_en_memoire`].
///
/// `gain_lineaire` (1.0 = neutre) est le gain de normalisation de volume
/// (`rusty_music_core::loudness`) à appliquer à cette piste précise — voir
/// [`Player::set_gain_resolveur`] pour la voie interne (`completer`) et le
/// commentaire de `amelioration::traiter` pour l'ordre d'application.
///
/// Fonction libre plutôt que méthode : elle peut donc s'exécuter hors du
/// verrou qui protège `Player`, entre [`Player::a_precharger`] et
/// [`Player::charger_precharge`] — c'est tout l'intérêt de la séparation.
pub fn ouvrir(track: &Path, gain_lineaire: f32) -> Result<Box<dyn rodio::Source + Send>> {
    if let Some(buf) = opus_en_memoire(track, gain_lineaire)? {
        debug!(path = %track.display(), "piste Opus ouverte");
        return Ok(Box::new(buf));
    }
    let file = std::fs::File::open(track).map_err(|source| Error::Open {
        path: track.to_path_buf(),
        source,
    })?;
    let decoder = Decoder::try_from(file).map_err(|source| Error::Decode {
        path: track.to_path_buf(),
        source,
    })?;
    // Les M4A portent leur retard d'amorçage dans le conteneur, que symphonia
    // n'applique pas ; sans ça, +40 ms de blanc à chaque raccord.
    let rognage = crate::gapless::mp4(track, rodio::Source::sample_rate(&decoder).get());
    let tampon = decoder_en_memoire(Box::new(decoder), gain_lineaire, rognage.as_ref());
    debug!(path = %track.display(), "piste décodée en mémoire");
    Ok(Box::new(tampon))
}

/// Fréquence des extraits mono de l'aura (`docs/plan-balade.md`, P4) : celle
/// d'Opus et de CLAP ; le mélangeur de la sortie la convertit.
pub const SR_EXTRAIT: u32 = 48_000;

/// `track` en mono à [`SR_EXTRAIT`], positionné à `debut`.
///
/// **Saut dans le fichier, pas décodage jusqu'au point de départ** : c'est ce
/// que fait `skip_duration` de `rodio`, et il coûte d'autant plus que
/// l'extrait est loin dans le morceau. Le saut n'est refusé que par un
/// format qui ne sait pas où il va ; on décode alors jusque-là. Opus, que
/// symphonia ne lit pas, est décodé entier.
pub fn flux_extrait(track: &Path, debut: Duration) -> Result<Box<dyn rodio::Source + Send>> {
    use rodio::source::UniformSourceIterator;
    use rodio::Source;
    let mono = 1.try_into().expect("1 canal");
    let taux = SR_EXTRAIT.try_into().expect("48 kHz");
    if let Some(buf) = opus_brut(track)? {
        return Ok(Box::new(
            UniformSourceIterator::new(buf, mono, taux).skip_duration(debut),
        ));
    }
    let file = std::fs::File::open(track).map_err(|source| Error::Open {
        path: track.to_path_buf(),
        source,
    })?;
    let mut decoder = Decoder::try_from(file).map_err(|source| Error::Decode {
        path: track.to_path_buf(),
        source,
    })?;
    // Pas de saut vers zéro : sur certains MP3, symphonia le dit réussi et ne
    // rend ensuite plus rien (un intermède des Fugees, relevé par le banc
    // `extraits_aura`).
    if debut.is_zero() || decoder.try_seek(debut).is_ok() {
        return Ok(Box::new(UniformSourceIterator::new(decoder, mono, taux)));
    }
    Ok(Box::new(
        UniformSourceIterator::new(decoder, mono, taux).skip_duration(debut),
    ))
}

/// `duree` de `track` à partir de `debut`, mono à [`SR_EXTRAIT`], en mémoire
/// (voir [`flux_extrait`]).
///
/// Un départ au-delà de la fin rend un extrait vide : la durée en base peut
/// être fausse (« Codex » de Radiohead y dure 569 s, le fichier 287). On
/// reprend alors au début du morceau.
pub fn extrait_mono(track: &Path, debut: Duration, duree: Duration) -> Result<Vec<f32>> {
    let n = (duree.as_secs_f64() * f64::from(SR_EXTRAIT)).round() as usize;
    let extrait: Vec<f32> = flux_extrait(track, debut)?.take(n).collect();
    if extrait.is_empty() && !debut.is_zero() {
        return Ok(flux_extrait(track, Duration::ZERO)?.take(n).collect());
    }
    Ok(extrait)
}

/// Un fichier Opus décodé tel quel, sans la chaîne d'amélioration.
fn opus_brut(path: &Path) -> Result<Option<rodio::buffer::SamplesBuffer>> {
    if !path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("opus"))
    {
        return Ok(None);
    }
    let piste = rusty_music_core::opus::decoder(path)?;
    let canaux = u16::try_from(piste.canaux).unwrap_or(2).max(1);
    Ok(Some(rodio::buffer::SamplesBuffer::new(
        canaux.try_into().expect("au moins un canal"),
        rusty_music_core::opus::SR.try_into().expect("48 kHz"),
        piste.echantillons,
    )))
}

/// Spectrogramme du fichier **tel qu'il sortirait de [`ouvrir`]** : avec
/// l'excitateur « E » appliqué s'il est actif. Sert à montrer dans l'interface
/// ce que « E » ajoute, sans avoir à écrire un fichier.
pub fn spectre_ameliore(chemin: &Path, largeur: usize, hauteur: usize) -> Result<Spectre> {
    // Aperçu de ce que « E » ajoute, pas une lecture réelle : la
    // normalisation de volume n'a pas de sens hors contexte de lecture.
    let source = ouvrir(chemin, 1.0)?;
    let mono: Vec<rodio::Sample> = rodio::source::UniformSourceIterator::new(
        source,
        1.try_into().expect("1 canal"),
        multipiste::SR.try_into().expect("fréquence valide"),
    )
    .collect();
    Ok(spectre::calculer_echantillons(
        &mono,
        multipiste::SR,
        largeur,
        hauteur,
    ))
}

pub type Result<T> = std::result::Result<T, Error>;

/// Au-delà de ce temps écoulé, « précédent » reprend la piste en cours au lieu
/// de reculer d'un rang — convention partagée par tous les lecteurs.
pub const RETOUR_DEBUT: Duration = Duration::from_secs(3);

/// Nombre de pistes tenues prêtes dans la sortie.
///
/// Ouvrir un fichier et lire son en-tête coûte ~100 ms sur un support lent :
/// charger une file entière d'avance immobilisait le lecteur 17 s sur un album
/// de 157 pistes, et tout clic sur pause attendait d'autant. On n'en prépare
/// donc que quelques-unes, complétées au fil de la lecture.
///
/// Baissé de 3 à 2 le 14 septembre 2026 : depuis [`decoder_en_memoire`],
/// chaque piste prête pèse ~60-140 Mo de PCM décodé (pas juste un en-tête lu),
/// et `PRECHARGE` en tient plusieurs à la fois — mesuré en pratique, la seule
/// lecture d'un album (rien d'autre en cours) faisait grimper le processus à
/// plus de 400 Mo. Deux pistes prêtes (celle en cours, une d'avance) restent
/// la même marge contre un disque lent au moment du changement de piste ;
/// la troisième n'ajoutait qu'une garantie contre un imprévu déjà rare
/// (précharger la 3ᵉ pendant que la 2ᵉ tarde) pour le prix d'une piste entière
/// en RAM. À resurveiller si des coupures réapparaissent sur un support très
/// lent.
const PRECHARGE: usize = 2;

/// Mode de répétition de la file — panneau « file d'attente » du mode
/// Écouter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Repetition {
    #[default]
    Aucune,
    /// La file entière boucle : la dernière piste enchaîne sur la première.
    Toutes,
    /// La piste en cours rejoue indéfiniment.
    Une,
}

impl Repetition {
    /// Nom stable (« aucune », « toutes », « une ») : celui que l'interface et
    /// la reprise de session échangent.
    pub fn nom(self) -> &'static str {
        match self {
            Repetition::Aucune => "aucune",
            Repetition::Toutes => "toutes",
            Repetition::Une => "une",
        }
    }

    /// Inverse de [`Self::nom`] ; un nom inconnu donne « aucune ».
    pub fn depuis_nom(nom: &str) -> Self {
        match nom {
            "toutes" => Repetition::Toutes,
            "une" => Repetition::Une,
            _ => Repetition::Aucune,
        }
    }
}

/// Ce qu'il faut retenir du lecteur pour le retrouver au prochain lancement.
#[derive(Debug, Clone)]
pub struct Instantane {
    /// File dans l'ordre courant.
    pub file: Vec<PathBuf>,
    /// Ordre d'avant l'aléatoire (vide si l'aléatoire n'a pas servi).
    pub avant_melange: Vec<PathBuf>,
    /// Rang de la piste en cours dans `file`.
    pub rang: usize,
    pub position: Duration,
    pub alea: bool,
    pub repetition: Repetition,
    pub volume: f32,
}

/// xorshift64* minimal, pour mélanger la file — pas de graine à retenir,
/// contrairement à `crates/analysis::alea::Alea` : l'errance sur la carte
/// doit rejouer identique d'une fois sur l'autre, le mélange de la file veut
/// au contraire un tirage différent chaque fois qu'on l'active. Vingtaine de
/// lignes, aucune dépendance nouvelle — même choix que `crates/analysis`.
struct Rng(u64);

impl Rng {
    fn depuis(graine: u64) -> Self {
        Rng(if graine == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            graine
        })
    }

    fn horloge() -> Self {
        let graine = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        Self::depuis(graine)
    }

    /// Entier dans `[0, n)`. Rend 0 si `n` est nul.
    fn borne(&mut self, n: usize) -> usize {
        if n == 0 {
            return 0;
        }
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        let x = self.0.wrapping_mul(0x2545_F491_4F6C_DD1D);
        (x % n as u64) as usize
    }
}

/// Mélange de Fisher-Yates.
fn melanger_rng(tranche: &mut [PathBuf], rng: &mut Rng) {
    for i in (1..tranche.len()).rev() {
        let j = rng.borne(i + 1);
        tranche.swap(i, j);
    }
}

/// Graine fournie, pour rester testable — voir [`Rng`]. Utilisée seulement
/// par les tests ; [`melanger`] (graine tirée de l'horloge) est la version de
/// production.
#[cfg(test)]
fn melanger_avec(tranche: &mut [PathBuf], graine: u64) {
    melanger_rng(tranche, &mut Rng::depuis(graine));
}

fn melanger(tranche: &mut [PathBuf]) {
    melanger_rng(tranche, &mut Rng::horloge());
}

/// Déplace la piste au rang `de` pour qu'elle atterrisse au rang `a` — la
/// ré-ordonnance manuelle par glisser-déposer du panneau. `a` s'entend comme
/// dans `Vec::insert` : le rang visé une fois la piste retirée, pas son rang
/// avant retrait — convention `splice` habituelle pour « déplacer un élément
/// à l'index a ». Ignoré si l'un des deux rangs est déjà confié à la sortie
/// (avant `verrou`), hors limites, ou identique : on ne peut plus revenir sur
/// ce qui joue ou est déjà préparé, seule la suite se laisse réordonner.
///
/// Fonction libre plutôt que méthode de [`Player`] — comme [`melanger`] —
/// pour rester testable sans périphérique audio réel.
fn deplacer_dans(queue: &mut Vec<PathBuf>, verrou: usize, de: usize, a: usize) {
    if de == a || de >= queue.len() || a >= queue.len() {
        return;
    }
    if de < verrou || a < verrou {
        return;
    }
    let piste = queue.remove(de);
    queue.insert(a, piste);
}

/// Une piste que le lecteur a dû sauter parce qu'elle ne s'ouvrait pas :
/// fichier disparu, corrompu, format non décodé. L'interface la montre à
/// l'utilisateur — le moteur, lui, a déjà continué.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Echec {
    /// Chemin de la file (avant résolution du cache HD).
    pub chemin: PathBuf,
    pub raison: String,
}

/// Nombre d'échecs retenus avant que l'interface ne les relève : une file
/// entière de fichiers disparus (disque débranché) ne doit pas grossir sans
/// borne pendant que la fenêtre est masquée.
const ECHECS_MAX: usize = 32;

/// Attente maximale d'un `try_seek` avant de déclarer la sortie audio morte.
/// Le fil audio répond en ~5 ms sur un flux vivant.
const DELAI_SEEK: Duration = Duration::from_millis(750);

/// Ajoute `echec` à `echecs` en gardant les `ECHECS_MAX` plus récents.
fn noter_echec(echecs: &mut Vec<Echec>, echec: Echec) {
    if echecs.len() >= ECHECS_MAX {
        echecs.remove(0);
    }
    echecs.push(echec);
}

/// Sortie audio et transport.
///
/// Une seule instance par processus : elle tient la sortie du système ouverte.
pub struct Player {
    // L'ordre de déclaration fixe l'ordre de destruction. Le lecteur doit
    // tomber avant la sortie à laquelle il est raccordé, pas l'inverse.
    inner: Arc<rodio::Player>,
    /// L'aura de la carte (`docs/plan-balade.md`, P4) : sa source est
    /// raccordée au mélangeur de la sortie, à côté du lecteur.
    aura: aura::Aura,
    /// Niveau de l'aura relatif au volume du son principal.
    facteur_aura: f32,
    _output: MixerDeviceSink,
    /// Levé par cpal quand le flux ouvert est mort (périphérique débranché,
    /// changé, machine réveillée) : plus personne ne tire sur la source, et
    /// tout appel de `rodio` qui attend une réponse du fil audio — `try_seek`
    /// — ne revient jamais. Voir [`Self::seek`].
    sortie_perdue: Arc<AtomicBool>,
    /// Chemins empilés, dans l'ordre. Sert à savoir ce qui joue : `rodio` ne
    /// retient que le nombre de sources restantes, pas leur provenance.
    queue: Vec<PathBuf>,
    /// Rang de la prochaine piste à confier à la sortie.
    prochain: usize,
    /// Génération de la sortie : augmente chaque fois qu'elle est vidée puis
    /// regarnie (`charger_depuis`, `remplacer_courant`, `rebrancher_file`,
    /// `stop`). Un préchargement lancé avant la coupure et fini après porte
    /// l'ancienne génération — [`Self::charger_precharge_si`] le refuse.
    epoque: u64,
    /// Rangs des pistes effectivement confiées à la sortie, dans l'ordre.
    ///
    /// On ne peut pas déduire la piste courante d'un simple calcul sur
    /// `prochain` : une piste illisible est sautée sans jamais entrer dans la
    /// sortie, et décalerait tout le repérage. Cette liste ne retient que ce
    /// qui y est réellement entré.
    charges: Vec<usize>,
    /// Durée **réellement décodée** de chaque entrée de `charges`, de pair avec
    /// elle (`Source::total_duration`). Celle de la base peut différer — retard
    /// d'encodeur, MP3 sans en-tête — et le minuteur d'arrêt doit viser la vraie
    /// fin du morceau. Voir [`Self::duree_courante`].
    durees: Vec<Option<Duration>>,
    /// Traduit un chemin de la file en chemin réellement ouvert — l'identité
    /// par défaut, un aiguillage vers le cache HD (`crates/superres`) côté
    /// application. `queue` garde toujours les chemins d'origine : c'est eux
    /// que `current` rend, et l'interface s'y repère.
    resoudre: Box<dyn Fn(&Path) -> PathBuf + Send + Sync>,
    /// Traduit un chemin de la file (**avant** résolution du cache HD) en
    /// gain de normalisation de volume (linéaire, 1.0 = neutre) — l'identité
    /// par défaut. Sert [`Self::completer`], seul point d'ouverture interne
    /// au lecteur ; les ouvertures pilotées depuis l'application (bascule
    /// « E »/HD, préchargement manuel côté desktop) reçoivent leur gain en
    /// paramètre direct de [`ouvrir`]. Comme `resoudre`, le lecteur reste
    /// ignorant de la base — c'est l'application qui, côté closure, sait
    /// traduire un chemin en gain (`rusty_music_core::loudness`).
    gain: Box<dyn Fn(&Path) -> f32 + Send + Sync>,
    /// Répétition demandée par le panneau « file d'attente ».
    repetition: Repetition,
    /// Aléatoire demandé par le panneau « file d'attente ».
    alea: bool,
    /// Ordre de la file avant le dernier mélange — sert à le défaire quand
    /// l'aléatoire est coupé. Vide tant qu'il n'a jamais été activé sur cette
    /// file. Un réordonnancement manuel ([`Self::deplacer`]) pendant que
    /// l'aléatoire est actif n'y est pas répercuté : le couper ensuite
    /// retombe sur l'ordre du dernier mélange, pas sur ce réordonnancement —
    /// accepté plutôt que de retenir un historique complet pour ce cas
    /// marginal.
    avant_melange: Vec<PathBuf>,
    /// Pistes sautées faute de pouvoir être ouvertes, pas encore relevées par
    /// l'interface — voir [`Self::prendre_echecs`].
    echecs: Vec<Echec>,
    /// Le mode scratch du vinyle, quand il est armé : le lecteur principal
    /// est alors en pause et la source de [`scratch`] joue à sa place.
    platine: Option<scratch::Platine>,
    /// Surveille qu'une lecture lancée avance vraiment — voir [`garde`] et
    /// [`Self::surveiller_sortie`].
    garde: garde::GardeMuette,
}

/// Ouvre la sortie audio par défaut du système et retient sa fréquence. Rend
/// aussi le drapeau que cpal lève si le flux meurt ensuite.
/// Tampon demandé à la sortie de la lecture, en trames : 11,6 ms à 44,1 kHz.
///
/// **Pas le défaut de rodio** (≈ 50 ms, 2048 trames à 44,1 kHz) : sur les
/// haut-parleurs du MacBook Pro, il portait la latence de sortie à 63 ms, dont
/// 46 de tampon ; avec 512, 28,5 ms. Le rappel de la lecture (morceau déjà
/// décodé, « E » compris, aura) y prend au plus 0,5 ms, tous cœurs occupés
/// (`examples/rappels_sortie.rs`, 25 nov. 2026). Égal à
/// [`multipiste::TAMPON_STEMS`] : le tampon d'un appareil est commun à ses
/// flux et le dernier ouvert l'impose.
pub const TAMPON_SORTIE: u32 = 512;

/// `trames` ramené dans ce que la sortie par défaut accepte ; `None` si elle
/// ne répond pas.
pub(crate) fn tampon_borne(trames: u32) -> Option<cpal::BufferSize> {
    use cpal::traits::{DeviceTrait, HostTrait};
    cpal::default_host()
        .default_output_device()
        .and_then(|d| d.default_output_config().ok())
        .map(|c| match c.buffer_size() {
            cpal::SupportedBufferSize::Range { min, max } => {
                cpal::BufferSize::Fixed(trames.clamp(*min, (*max).max(*min)))
            }
            cpal::SupportedBufferSize::Unknown => cpal::BufferSize::Fixed(trames),
        })
}

/// L'erreur signalée par cpal veut-elle dire que le flux est mort ?
///
/// **Pas un sous-débit.** `BufferUnderrun` n'est qu'un craquement : le flux
/// continue de jouer. CoreAudio n'en signale presque jamais, mais ALSA et
/// PipeWire si, dès que le processeur est saturé — 17 en une nuit d'analyse
/// sur un iMac 2014 sous Linux. Chacun déclarait la sortie perdue : la
/// lecture suivante rouvrait tout, et l'ouverture abandonnait au passage le
/// mode scratch armé.
fn sortie_perdue_par(e: &cpal::StreamError) -> bool {
    !matches!(e, cpal::StreamError::BufferUnderrun)
}

fn ouvrir_sortie() -> Result<(MixerDeviceSink, Arc<AtomicBool>)> {
    let perdue = Arc::new(AtomicBool::new(false));
    let essai = |tampon: Option<cpal::BufferSize>| {
        let signal = Arc::clone(&perdue);
        DeviceSinkBuilder::from_default_device().and_then(|b| {
            let b = b.with_error_callback(move |e| {
                if !sortie_perdue_par(&e) {
                    tracing::warn!(erreur = %e, "flux audio : craquement, le flux continue");
                    return;
                }
                tracing::warn!(erreur = %e, "flux audio en erreur");
                signal.store(true, Ordering::Release);
            });
            match tampon {
                Some(t) => b.with_buffer_size(t),
                None => b,
            }
            .open_stream()
        })
    };
    // Le tampon court d'abord, puis celui de rodio. Le repli de
    // `open_default_sink` (autre périphérique, autre config) n'a pas de
    // callback : sur ce chemin rare le drapeau ne se lève jamais.
    let mut output = tampon_borne(TAMPON_SORTIE)
        .map_or_else(|| essai(None), |t| essai(Some(t)).or_else(|_| essai(None)))
        .or_else(|_| DeviceSinkBuilder::open_default_sink())?;
    // On ferme la sortie sciemment en fin de processus : le message que
    // `rodio` émet alors sur stderr n'apprend rien et pollue la CLI.
    output.log_on_drop(false);
    // La fréquence de la carte son : `ouvrir` rééchantillonne le tampon
    // décodé vers elle (sinc propre), plutôt que de laisser `rodio` faire
    // son interpolation linéaire au mélangeur.
    amelioration::enregistrer_taux_sortie(output.config().sample_rate().get());
    Ok((output, perdue))
}

impl Player {
    /// Ouvre la sortie audio par défaut du système.
    pub fn new() -> Result<Self> {
        // CoreAudio refuse parfois de démarrer le matériel un court instant
        // (« failed to start the hardware », coreaudiod) : quelques essais
        // espacés plutôt que d'échouer au lancement de l'app.
        let mut essai = 0;
        let (output, sortie_perdue) = loop {
            match ouvrir_sortie() {
                Ok(s) => break s,
                Err(e) if essai < 5 => {
                    essai += 1;
                    tracing::warn!(erreur = %e, essai, "sortie audio indisponible, nouvel essai");
                    std::thread::sleep(Duration::from_millis(400));
                }
                Err(e) => return Err(e),
            }
        };
        let inner = Arc::new(rodio::Player::connect_new(output.mixer()));
        let aura = aura::Aura::new();
        output.mixer().add(aura.source());
        Ok(Self {
            inner,
            aura,
            facteur_aura: 0.0,
            _output: output,
            sortie_perdue,
            queue: Vec::new(),
            prochain: 0,
            epoque: 0,
            charges: Vec::new(),
            durees: Vec::new(),
            resoudre: Box::new(|p| p.to_path_buf()),
            gain: Box::new(|_| 1.0),
            repetition: Repetition::default(),
            alea: false,
            avant_melange: Vec::new(),
            echecs: Vec::new(),
            platine: None,
            garde: garde::GardeMuette::default(),
        })
    }

    /// Remplace la file par `tracks` et lance la lecture.
    pub fn play(&mut self, tracks: &[PathBuf]) -> Result<()> {
        self.queue = tracks.to_vec();
        self.charger(0)
    }

    /// Comme [`Self::play`], en partant du rang `depart` : la piste de départ
    /// est la seule ouverte. Le compagnon iOS s'en sert pour la bibliothèque
    /// distante, où seule la piste choisie est déjà téléchargée.
    pub fn play_depuis(&mut self, tracks: &[PathBuf], depart: usize) -> Result<()> {
        self.queue = tracks.to_vec();
        self.charger(depart.min(tracks.len().saturating_sub(1)))
    }

    /// Remplace la file par `tracks`, sans couper la lecture en cours si le
    /// premier morceau ne change pas.
    ///
    /// Sert à la régénération d'un chemin sur la carte (curseur de bruit,
    /// « Autre tirage ») : le départ choisi reste le même, seule la suite
    /// change. Redémarrer à zéro à chaque ajustement du curseur coupait la
    /// piste en cours d'écoute — désagréable, et hors de propos puisque le
    /// départ n'a pas bougé. Ce qui est déjà confié à la sortie (`prochain`
    /// premiers rangs) ne peut de toute façon pas être retiré de `rodio` sans
    /// interrompre le son : on ne remplace donc que la suite pas encore
    /// chargée. Si le premier morceau diffère — un vrai autre départ, ou rien
    /// en cours de lecture — on retombe sur [`Self::play`], qui redémarre.
    pub fn set_queue(&mut self, tracks: &[PathBuf]) -> Result<()> {
        let meme_depart = matches!(
            (self.queue.first(), tracks.first()),
            (Some(a), Some(b)) if a == b
        );
        if !meme_depart || self.index().is_none() {
            return self.play(tracks);
        }
        let deja_confies = self.prochain.min(tracks.len());
        self.queue = self.queue[..deja_confies]
            .iter()
            .cloned()
            .chain(tracks[deja_confies..].iter().cloned())
            .collect();
        Ok(())
    }

    /// Remplace la file par `tracks` en gardant la piste en cours **sans
    /// coupure**, préchargement de l'ancienne file compris.
    ///
    /// Contrairement à [`Self::set_queue`], on ne conserve pas les `prochain`
    /// premiers rangs déjà confiés à la sortie : ce sont eux qui, sur le
    /// bouton ✦ « playlist dans l'esprit de ce morceau », faisaient jouer
    /// encore un ou deux morceaux de l'ancienne file avant que la nouvelle ne
    /// démarre. On vide la sortie et on y remet la seule piste en cours,
    /// rouverte à sa position (même procédé que [`Self::remplacer_courant`]) ;
    /// la suite est préparée par le sondage habituel, sur la nouvelle file.
    ///
    /// `tracks[0]` doit être la piste en cours et `source` en être une
    /// réouverture fraîche. Si rien ne joue, ou si la piste en cours a changé
    /// entre-temps, on retombe sur [`Self::play`] et `source` est ignorée.
    pub fn rebrancher_file(
        &mut self,
        tracks: &[PathBuf],
        source: Box<dyn rodio::Source + Send>,
    ) -> Result<()> {
        let joue_la_tete = self
            .current()
            .zip(tracks.first())
            .is_some_and(|(courant, tete)| courant == tete.as_path());
        if !joue_la_tete {
            return self.play(tracks);
        }
        let _ = self.sortir_scratch();
        let pos = self.inner.get_pos();
        let en_pause = self.inner.is_paused();
        // Position lue avant : le lecteur neuf repart à zéro. Sans cela, le
        // `try_seek` plus bas attendrait un flux mort.
        self.rouvrir_si_perdue();
        let duree = rodio::Source::total_duration(&*source);
        self.epoque += 1;
        self.inner.clear();
        self.inner.append(source);
        let _ = self.deplacer_borne(pos);
        if en_pause {
            self.inner.pause();
        } else {
            self.inner.play();
        }
        self.queue = tracks.to_vec();
        self.charges = vec![0];
        self.durees = vec![duree];
        self.prochain = 1;
        Ok(())
    }

    /// Complète la réserve de pistes prêtes. À appeler régulièrement — c'est
    /// ce qui remplace le chargement intégral de la file.
    ///
    /// Enchaîne [`Self::a_precharger`], [`ouvrir`] et
    /// [`Self::charger_precharge`] verrou tenu tout du long : pratique pour
    /// un contexte à un seul fil (le CLI), mais **c'est cette I/O tenue sous
    /// verrou qui bloquait le bouton lecture/pause de l'appli desktop** —
    /// `toggle_pause` attend le même verrou que le sondage qui appelle cette
    /// fonction toutes les 200 ms. Là où plusieurs commandes se disputent le
    /// même verrou (`apps/desktop/src/main.rs`), appeler séparément les trois
    /// étapes permet de ne tenir le verrou que pour les deux qui ne touchent
    /// pas le disque.
    pub fn completer(&mut self) -> Result<()> {
        let Some((rang, piste)) = self.a_precharger() else {
            return Ok(());
        };
        // Le gain se calcule sur le chemin de bibliothèque (`queue[rang]`),
        // pas `piste` (déjà résolue vers le cache HD s'il y a lieu) : la
        // loudness normalisée est une propriété du morceau, indépendante de
        // la version effectivement lue.
        let gain = (self.gain)(&self.queue[rang]);
        match ouvrir(&piste, gain) {
            Ok(source) => {
                self.charger_precharge(rang, source);
                Ok(())
            }
            Err(e) => {
                self.signaler_echec(rang, &e.to_string());
                Err(e)
            }
        }
    }

    /// Note que la piste de rang `rang` n'a pas pu s'ouvrir, pour que
    /// l'interface le dise. À appeler par qui ouvre hors de [`Self::completer`]
    /// (le préchargement du desktop) : la file, elle, a déjà avancé — voir
    /// [`Self::a_precharger`].
    pub fn signaler_echec(&mut self, rang: usize, raison: &str) {
        let Some(chemin) = self.queue.get(rang).cloned() else {
            return;
        };
        noter_echec(
            &mut self.echecs,
            Echec {
                chemin,
                raison: raison.to_string(),
            },
        );
    }

    /// À appeler au sondage, pendant la lecture : vérifie que la position
    /// avance. Figée plus de deux secondes, la sortie est rouverte et
    /// la piste reprise au même endroit ; figée encore après, le lecteur se
    /// met en pause et rend `true` (une fois) : la sortie ne répond plus, et
    /// l'interface doit le dire plutôt que de faire tourner le vinyle dans le
    /// silence. Voir `garde.rs`.
    pub fn surveiller_sortie(&mut self) -> bool {
        let actif = self.platine.is_none() && !self.inner.is_paused() && self.index().is_some();
        let position = self.inner.get_pos();
        match self
            .garde
            .observer(actif, position, std::time::Instant::now())
        {
            garde::Verdict::Rien => false,
            garde::Verdict::Relancer => {
                tracing::warn!(?position, "lecture figée : réouverture de la sortie audio");
                if self.recharger_courante().is_ok() && !position.is_zero() {
                    let _ = self.deplacer_borne(position);
                }
                self.garde.oublier();
                false
            }
            garde::Verdict::Muette => {
                tracing::error!("lecture toujours figée après réouverture : sortie audio muette");
                self.inner.pause();
                true
            }
        }
    }

    /// Rend les pistes sautées depuis le dernier appel, et les oublie.
    pub fn prendre_echecs(&mut self) -> Vec<Echec> {
        std::mem::take(&mut self.echecs)
    }

    /// Installe l'aiguillage chemin de file → chemin réellement ouvert (cache
    /// HD). Voir le champ `resoudre`.
    pub fn set_resolveur(&mut self, f: impl Fn(&Path) -> PathBuf + Send + Sync + 'static) {
        self.resoudre = Box::new(f);
    }

    /// Installe l'aiguillage chemin de bibliothèque → gain de normalisation
    /// de volume, pour les ouvertures internes ([`Self::completer`]). Voir
    /// le champ `gain`.
    pub fn set_gain_resolveur(&mut self, f: impl Fn(&Path) -> f32 + Send + Sync + 'static) {
        self.gain = Box::new(f);
    }

    /// Piste à précharger, si la réserve n'est pas pleine — ou `None`. Ne
    /// fait aucune I/O, sûr à appeler verrou tenu. Le chemin rendu est déjà
    /// **résolu** (cache HD compris) : c'est celui à passer à [`ouvrir`].
    ///
    /// Porte aussi la répétition : [`Repetition::Une`] renvoie sans cesse le
    /// rang courant sans avancer `prochain` (la file de sortie se retrouve
    /// avec plusieurs copies consécutives de la même piste — c'est ce qui
    /// enchaîne sans coupure, `rodio` ne poussant aucun évènement de fin de
    /// piste) ; [`Repetition::Toutes`] boucle `prochain` à zéro en bout de
    /// file plutôt que de s'arrêter.
    pub fn a_precharger(&mut self) -> Option<(usize, PathBuf)> {
        if self.inner.len() >= PRECHARGE || self.queue.is_empty() {
            return None;
        }
        let rang = if self.repetition == Repetition::Une {
            self.index()
                .unwrap_or(self.prochain.min(self.queue.len() - 1))
        } else {
            if self.prochain >= self.queue.len() {
                if self.repetition == Repetition::Toutes {
                    self.prochain = 0;
                } else {
                    return None;
                }
            }
            let rang = self.prochain;
            // On avance avant de tenter : une piste que `symphonia` ne sait
            // pas décoder — les fichiers Opus de la bibliothèque —
            // bloquerait sinon la file sur elle, réessayée à chaque passage.
            self.prochain += 1;
            rang
        };
        let piste = (self.resoudre)(&self.queue[rang]);
        Some((rang, piste))
    }

    /// Répétition en cours.
    pub fn repetition(&self) -> Repetition {
        self.repetition
    }

    pub fn set_repetition(&mut self, r: Repetition) {
        self.repetition = r;
    }

    /// Aléatoire en cours.
    pub fn alea(&self) -> bool {
        self.alea
    }

    /// Bascule l'aléatoire. À l'activation, mélange ce qui n'est pas encore
    /// confié à la sortie et retient l'ordre d'avant pour le rendre à la
    /// désactivation — voir [`Self::avant_melange`].
    pub fn set_alea(&mut self, actif: bool) {
        if actif == self.alea {
            return;
        }
        self.alea = actif;
        if actif {
            self.avant_melange = self.queue.clone();
            let verrou = self.prochain.min(self.queue.len());
            melanger(&mut self.queue[verrou..]);
        } else {
            let verrou = self.prochain.min(self.queue.len());
            // Les pistes déjà confiées à la sortie ne sont pas rejouées : on
            // les écarte de l'ordre d'avant avant de le rendre à la suite. Un
            // chemin dupliqué dans la file (rare) peut en écarter une copie
            // de trop — accepté, pas de quoi retenir un compte par chemin.
            let dejas: std::collections::HashSet<&Path> =
                self.queue[..verrou].iter().map(PathBuf::as_path).collect();
            let suite: Vec<PathBuf> = self
                .avant_melange
                .iter()
                .filter(|p| !dejas.contains(p.as_path()))
                .cloned()
                .collect();
            self.queue.truncate(verrou);
            self.queue.extend(suite);
        }
    }

    /// Déplace une piste de la file — la ré-ordonnance manuelle par
    /// glisser-déposer du panneau. Voir [`deplacer_dans`].
    pub fn deplacer(&mut self, de: usize, a: usize) {
        deplacer_dans(&mut self.queue, self.prochain, de, a);
    }

    /// Rang à partir duquel la file peut encore être réordonnée ou mélangée —
    /// tout ce qui précède est déjà confié à la sortie.
    pub fn verrou(&self) -> usize {
        self.prochain
    }

    /// Génération actuelle de la sortie. À relever **dans le même verrou** que
    /// [`Self::a_precharger`], puis à rendre à [`Self::charger_precharge_si`].
    pub fn epoque(&self) -> u64 {
        self.epoque
    }

    /// [`Self::charger_precharge`], sauf si la sortie a été vidée depuis que
    /// `epoque` a été relevée : la source appartient alors à l'ancienne file
    /// (retour en arrière, saut, nouvelle liste pendant son décodage) et
    /// l'empiler la ferait jouer au milieu de la nouvelle. Rend `false` — et
    /// jette la source — dans ce cas.
    pub fn charger_precharge_si(
        &mut self,
        epoque: u64,
        rang: usize,
        source: Box<dyn rodio::Source + Send>,
    ) -> bool {
        if epoque != self.epoque {
            return false;
        }
        self.charger_precharge(rang, source);
        true
    }

    /// Empile une source déjà ouverte par [`ouvrir`]. Ne fait aucune I/O, sûr
    /// à appeler verrou tenu.
    pub fn charger_precharge(&mut self, rang: usize, source: Box<dyn rodio::Source + Send>) {
        let duree = rodio::Source::total_duration(&*source);
        self.inner.append(source);
        self.charges.push(rang);
        self.durees.push(duree);
    }

    /// Revient à la piste précédente.
    ///
    /// Comme sur n'importe quel lecteur, une piste déjà entamée depuis plus de
    /// [`RETOUR_DEBUT`] est reprise à zéro plutôt que de reculer d'un rang.
    pub fn previous(&mut self) -> Result<()> {
        let Some(i) = self.index() else { return Ok(()) };
        let cible = if self.position() > RETOUR_DEBUT || i == 0 {
            i
        } else {
            i - 1
        };
        self.charger(cible)
    }

    /// Saute directement à une piste de la file.
    ///
    /// Les pistes qui précèdent restent dans la file : on peut revenir en
    /// arrière ensuite.
    pub fn jump_to(&mut self, index: usize) -> Result<()> {
        if index >= self.queue.len() {
            return Ok(());
        }
        self.charger(index)
    }

    /// File complète, dans l'ordre.
    pub fn queue(&self) -> &[PathBuf] {
        &self.queue
    }

    /// Remplace la source de la piste **en cours** par `source` — typiquement
    /// une réouverture du même fichier avec l'amélioration (dés)activée — en
    /// reprenant à la position courante, sans coupure perceptible.
    ///
    /// `attendu` protège d'une course : si la piste a changé pendant que
    /// `source` se décodait en tâche de fond, on ne touche à rien. La file
    /// n'est pas modifiée ; le préchargement, vidé ici, est reconstruit par le
    /// sondage habituel (avec la nouvelle version).
    ///
    /// Ne tient le verrou que pour `clear`/`append`/`seek` — le décodage, lui,
    /// a eu lieu hors verrou dans [`ouvrir`].
    pub fn remplacer_courant(
        &mut self,
        attendu: &Path,
        source: Box<dyn rodio::Source + Send>,
    ) -> Result<()> {
        let Some(i) = self.index() else {
            return Ok(());
        };
        if self.queue.get(i).map(PathBuf::as_path) != Some(attendu) {
            return Ok(());
        }
        let _ = self.sortir_scratch();
        let pos = self.inner.get_pos();
        let en_pause = self.inner.is_paused();
        // Position lue avant : le lecteur neuf repart à zéro. Sans cela, le
        // `try_seek` plus bas attendrait un flux mort.
        self.rouvrir_si_perdue();
        let duree = rodio::Source::total_duration(&*source);
        self.epoque += 1;
        self.inner.clear();
        self.charges.clear();
        self.durees.clear();
        self.inner.append(source);
        self.charges.push(i);
        self.durees.push(duree);
        self.prochain = i + 1;
        // `SamplesBuffer` : le seek est un calcul d'index, pas une reprise de
        // décodage. Une piste plus courte que `pos` (ne devrait pas arriver)
        // laisse simplement le seek échouer sans conséquence.
        let _ = self.deplacer_borne(pos);
        if en_pause {
            self.inner.pause();
        } else {
            self.inner.play();
        }
        Ok(())
    }

    /// (Re)remplit la sortie à partir de `depart` dans la file.
    ///
    /// `rodio` ne sait qu'avancer : reculer impose de vider la sortie et de la
    /// regarnir. `self.queue` n'est pas touchée — sans quoi on perdrait
    /// l'historique et un second retour en arrière serait impossible.
    fn charger(&mut self, depart: usize) -> Result<()> {
        self.charger_depuis(depart, true)
    }

    /// [`Self::charger`], avec le choix de **démarrer le son ou non** :
    /// `demarrer = false` laisse la piste prête et en pause (reprise de
    /// session). Ne pas passer par `charger` puis `pause` : le son partirait
    /// l'espace d'un instant.
    fn charger_depuis(&mut self, depart: usize, demarrer: bool) -> Result<()> {
        self.abandonner_scratch();
        self.rouvrir_sortie();
        self.epoque += 1;
        self.inner.clear();
        self.prochain = depart;
        self.charges.clear();
        self.durees.clear();
        // Une seule piste décodée ici, juste de quoi lancer le son : `ouvrir`
        // décode le fichier entier en mémoire (~0,3 à 1 s sur support lent) et
        // `charger` tient le verrou `Player`. En préparer `PRECHARGE` d'un coup
        // retardait le démarrage d'autant et gelait le transport (pause,
        // sondage) le temps du décodage. La réserve est complétée juste après,
        // hors verrou, par le sondage de `playback_state` (côté desktop) ou la
        // boucle du CLI — un fichier à la fois, toutes les 200 ms.
        //
        // Une piste de départ illisible ne doit pas laisser la lecture muette :
        // on essaie les suivantes, chacune une fois au plus (la répétition
        // ramènerait sinon sans fin sur les mêmes fichiers). Si toutes
        // échouent, la dernière erreur remonte et rien ne démarre.
        let mut derniere = None;
        for _ in 0..self.queue.len().max(1) {
            match self.completer() {
                Ok(()) => {
                    derniere = None;
                    break;
                }
                Err(e) => derniere = Some(e),
            }
        }
        if let Some(e) = derniere {
            return Err(e);
        }
        // `clear()` laisse le lecteur en pause : sans ça, rien ne sortirait.
        if demarrer {
            self.inner.play();
        }
        Ok(())
    }

    /// Ce qu'il faut pour reprendre cette lecture plus tard, ou `None` quand
    /// rien ne joue (file vide ou épuisée) : on ne remplace alors pas une
    /// session valable par du vide.
    pub fn instantane(&self) -> Option<Instantane> {
        let rang = self.index()?;
        Some(Instantane {
            file: self.queue.clone(),
            avant_melange: if self.alea {
                self.avant_melange.clone()
            } else {
                Vec::new()
            },
            rang,
            position: self.position(),
            alea: self.alea,
            repetition: self.repetition,
            volume: self.volume(),
        })
    }

    /// Reprend une session : installe la file et les réglages, charge la piste
    /// `rang` **en pause** et se replace à `position`. Rend `false` sans rien
    /// toucher quand une file existe déjà — l'utilisateur a lancé quelque
    /// chose avant la fin de la restauration, qui passe avant.
    ///
    /// Comme [`Self::play`], une piste de départ illisible est sautée (et
    /// signalée par [`Self::prendre_echecs`]).
    pub fn restaurer(&mut self, session: Instantane) -> Result<bool> {
        if !self.queue.is_empty() || session.file.is_empty() {
            return Ok(false);
        }
        let rang = session.rang.min(session.file.len() - 1);
        self.queue = session.file;
        self.avant_melange = session.avant_melange;
        self.alea = session.alea;
        self.repetition = session.repetition;
        self.inner.set_volume(session.volume);
        if let Err(e) = self.charger_depuis(rang, false) {
            // Rien de lisible : la file n'a pas à rester là, vide de sens.
            self.queue.clear();
            return Err(e);
        }
        // Un `seek` raté (position au-delà de la durée) laisse la piste au début.
        let _ = self.seek(session.position);
        Ok(true)
    }

    /// Rouvre la sortie par défaut du système, file et volume conservés.
    ///
    /// Le flux ouvert au démarrage ne survit pas à une veille de la machine
    /// (CoreAudio l'invalide sans que `rodio` ne le rouvre) ni à un
    /// changement de périphérique par défaut : toute lecture lancée ensuite
    /// partait dans le vide. Chaque nouveau départ de lecture repart donc d'un
    /// flux neuf — quelques millisecondes, sur un `clear` qui coupait déjà le
    /// son. Si la réouverture échoue, on garde l'ancien flux plutôt que de
    /// perdre une sortie qui marche peut-être encore.
    fn rouvrir_sortie(&mut self) {
        // La source du scratch est raccordée à l'ancienne sortie.
        self.abandonner_scratch();
        let (output, sortie_perdue) = match ouvrir_sortie() {
            Ok(ouverte) => ouverte,
            Err(e) => {
                tracing::warn!(erreur = %e, "réouverture de la sortie audio impossible");
                return;
            }
        };
        // L'aura était raccordée à l'ancienne sortie : une source neuve, sur
        // la même demande, la remplace.
        let inner = Arc::new(rodio::Player::connect_new(output.mixer()));
        inner.set_volume(self.inner.volume());
        output.mixer().add(self.aura.source());
        // Le lecteur tombe avant la sortie à laquelle il était raccordé.
        self.inner = inner;
        self._output = output;
        self.sortie_perdue = sortie_perdue;
    }

    /// [`Self::rouvrir_sortie`], seulement si cpal a signalé le flux mort.
    fn rouvrir_si_perdue(&mut self) {
        if self.sortie_perdue.load(Ordering::Acquire) {
            self.rouvrir_sortie();
        }
    }

    /// Rang de la piste en cours dans la file.
    ///
    /// La sortie se vide par l'avant : les `restantes` dernières entrées de
    /// `charges` sont donc celles qui restent, et la première d'entre elles est
    /// la piste courante.
    fn index(&self) -> Option<usize> {
        let restantes = self.inner.len();
        if restantes == 0 {
            return None;
        }
        let rang = self.charges.len().checked_sub(restantes)?;
        self.charges.get(rang).copied()
    }

    /// Durée **décodée** de la piste en cours, si elle est connue — celle qu'on
    /// entend vraiment, pas celle des tags (voir le champ `durees`). C'est elle
    /// qui permet de viser la fin d'un morceau au centième de seconde près.
    pub fn duree_courante(&self) -> Option<Duration> {
        let restantes = self.inner.len();
        let rang = self.durees.len().checked_sub(restantes)?;
        self.durees.get(rang).copied().flatten()
    }

    /// Rang de la piste en cours dans la file, `None` si rien ne joue.
    pub fn rang_courant(&self) -> Option<usize> {
        self.index()
    }

    /// Piste en cours de lecture, si la file n'est pas épuisée.
    pub fn current(&self) -> Option<&Path> {
        self.queue.get(self.index()?).map(PathBuf::as_path)
    }

    /// Pistes encore en file, celle en cours comprise.
    pub fn remaining(&self) -> usize {
        self.inner.len()
    }

    pub fn pause(&self) {
        if let Some(p) = &self.platine {
            return p.regler_moteur(false);
        }
        self.inner.pause();
    }

    pub fn resume(&self) {
        if let Some(p) = &self.platine {
            return p.regler_moteur(true);
        }
        self.inner.play();
    }

    /// Vide la file et arrête la sortie.
    pub fn stop(&mut self) {
        self.abandonner_scratch();
        self.epoque += 1;
        self.inner.stop();
        self.queue.clear();
        self.prochain = 0;
    }

    /// Passe à la piste suivante de la file.
    pub fn skip(&mut self) {
        let en_lecture = self.abandonner_scratch();
        self.inner.skip_one();
        if en_lecture == Some(true) {
            self.inner.play();
        }
    }

    pub fn is_paused(&self) -> bool {
        if let Some(p) = &self.platine {
            return !p.moteur();
        }
        self.inner.is_paused()
    }

    /// Vrai quand il n'y a plus rien à jouer.
    pub fn is_finished(&self) -> bool {
        self.inner.empty()
    }

    /// Position dans la piste en cours.
    pub fn position(&self) -> Duration {
        if let Some(p) = &self.platine {
            return p.position();
        }
        self.inner.get_pos()
    }

    /// Déplace la tête de lecture dans la piste en cours.
    ///
    /// **Si le flux audio est mort** (casque débranché, sortie changée), on ne
    /// passe pas par `try_seek` : il attend sans délai une réponse du fil audio
    /// qui ne viendra jamais, et comme l'appelant tient le verrou `Player`, le
    /// sondage, la sauvegarde de session et le préchargement se figeaient avec
    /// lui — l'app entière bloquée. On rouvre la sortie, on recharge la piste
    /// en cours (pause conservée) et on se place à `pos` sur le flux neuf.
    pub fn seek(&mut self, pos: Duration) -> Result<()> {
        if let Some(p) = &self.platine {
            p.sauter(pos);
            return Ok(());
        }
        if self.sortie_perdue.load(Ordering::Acquire) {
            self.recharger_courante()?;
        }
        match self.deplacer_borne(pos) {
            // Le drapeau cpal n'a rien dit mais le fil audio ne répond pas :
            // changement de périphérique par défaut sans que l'ancien
            // « meure » (casque débranché, Bluetooth), que cpal ne signale pas.
            Err(Error::SortieMorte) => {
                self.recharger_courante()?;
                self.deplacer_borne(pos)
            }
            autre => autre,
        }
    }

    /// Rouvre la sortie et recharge la piste en cours (pause conservée).
    /// Sans effet quand rien ne joue.
    fn recharger_courante(&mut self) -> Result<()> {
        let Some(rang) = self.index() else {
            // Rien ne joue : rien à déplacer. On ne rouvre la sortie qu'au
            // prochain départ de lecture.
            return Ok(());
        };
        let en_pause = self.is_paused();
        self.charger_depuis(rang, !en_pause)
    }

    /// `try_seek` de `rodio` borné dans le temps.
    ///
    /// Il attend sans délai une réponse du fil audio ; sur un flux mort elle
    /// ne vient jamais, et l'appelant tient le verrou `Player` — toute l'app
    /// se figeait. On le lance donc sur un fil jetable et on n'attend que
    /// [`DELAI_SEEK`] ; au-delà la sortie est déclarée perdue
    /// ([`Error::SortieMorte`]). Le fil reste alors bloqué tant que l'ancienne
    /// sortie n'est pas détruite : une fuite par incident, sans conséquence.
    fn deplacer_borne(&self, pos: Duration) -> Result<()> {
        let (tx, rx) = std::sync::mpsc::channel();
        let lecteur = Arc::clone(&self.inner);
        std::thread::spawn(move || {
            let _ = tx.send(lecteur.try_seek(pos));
        });
        match rx.recv_timeout(DELAI_SEEK) {
            Ok(res) => Ok(res?),
            Err(_) => {
                tracing::warn!("seek sans réponse du fil audio : sortie déclarée perdue");
                self.sortie_perdue.store(true, Ordering::Release);
                Err(Error::SortieMorte)
            }
        }
    }

    /// Volume linéaire : 1.0 = niveau d'origine.
    ///
    /// `rodio::Float` vaut `f32` tant que la feature `f64` de `rodio` reste
    /// désactivée — c'est le cas, la liste des features est fixée dans le
    /// `Cargo.toml` racine. L'activer ferait échouer la compilation ici, ce
    /// qui vaut mieux qu'une conversion silencieuse.
    pub fn volume(&self) -> f32 {
        self.inner.volume()
    }

    /// L'aura suit le volume : son niveau est relatif au son principal.
    pub fn set_volume(&mut self, volume: f32) {
        self.inner.set_volume(volume);
        if let Some(p) = &self.platine {
            p.regler_volume(volume);
        }
        self.aura.regler_niveau(self.facteur_aura * volume);
    }

    /// Niveau de l'aura relatif au volume (0 : muette). En balade, −18 dB
    /// sous le morceau principal ; seule, plus haut (`docs/plan-balade.md`,
    /// P4). Le changement se fait en fondu.
    pub fn regler_aura(&mut self, facteur: f32) {
        self.facteur_aura = facteur.max(0.0);
        self.aura
            .regler_niveau(self.facteur_aura * self.inner.volume());
    }

    // ------------------------------------------------------------ scratch

    /// Ce qu'il faut décoder pour armer le mode scratch : le chemin de la
    /// file (à rendre à [`Self::entrer_scratch`]), le chemin réellement
    /// ouvert (cache HD) et le gain de normalisation. `None` quand rien ne
    /// joue. À décoder **hors du verrou** ([`scratch::Disque::decoder`]).
    pub fn a_scratcher(&self) -> Option<(PathBuf, PathBuf, f32)> {
        let courant = self.current()?.to_path_buf();
        let ouvert = (self.resoudre)(&courant);
        let gain = (self.gain)(&courant);
        Some((courant, ouvert, gain))
    }

    /// Arme le mode scratch sur `disque`, le morceau `attendu` décodé. Le
    /// lecteur principal se met en pause ; la source du disque reprend à sa
    /// position, au même état de lecture. Rend `false` sans rien toucher si
    /// le morceau a changé pendant le décodage. Déjà armé : `true`.
    pub fn entrer_scratch(&mut self, attendu: &Path, disque: scratch::Disque) -> bool {
        if self.platine.is_some() {
            return true;
        }
        if self.current() != Some(attendu) {
            return false;
        }
        let en_lecture = !self.inner.is_paused();
        self.inner.pause();
        let depart = self.inner.get_pos();
        let (platine, source) =
            scratch::Platine::new(disque, depart, en_lecture, self.inner.volume());
        self._output.mixer().add(source);
        self.platine = Some(platine);
        true
    }

    /// Le mode scratch est armé.
    pub fn en_scratch(&self) -> bool {
        self.platine.is_some()
    }

    /// La main sur le disque à `vitesse`, ou levée (`None`). Rend l'état du
    /// disque, `None` hors du mode.
    pub fn main_scratch(&self, vitesse: Option<f32>) -> Option<scratch::EtatDisque> {
        let p = self.platine.as_ref()?;
        p.main(vitesse);
        Some(p.etat())
    }

    /// Quitte le mode : le lecteur principal reprend **à la tête du disque**,
    /// en lecture si le moteur tournait. Sans effet hors du mode.
    pub fn sortir_scratch(&mut self) -> Result<()> {
        let Some(platine) = self.platine.as_ref() else {
            return Ok(());
        };
        let pos = platine.position();
        let en_lecture = platine.moteur();
        // Au bout du morceau, un rien avant : `try_seek` refuse la fin exacte,
        // et le lecteur enchaîne de lui-même sur la suivante.
        let pos = match self.duree_courante() {
            Some(d) if pos + Duration::from_millis(5) >= d => {
                d.saturating_sub(Duration::from_millis(5))
            }
            _ => pos,
        };
        let res = self.deplacer_borne(pos);
        if en_lecture {
            self.inner.play();
        }
        // La source se tait en fondu pendant que le lecteur repart.
        self.platine = None;
        res
    }

    /// Le moteur a mené le disque au bout du morceau : rend la main au
    /// lecteur principal, qui enchaîne. À appeler au sondage.
    pub fn entretenir_scratch(&mut self) {
        if self.platine.as_ref().is_some_and(scratch::Platine::fini) {
            let _ = self.sortir_scratch();
        }
    }

    /// Fait taire la source du disque sans toucher au lecteur principal ;
    /// rend l'état du moteur (`Some(true)` : il tournait), `None` hors du
    /// mode. Pour ce qui vide ou change la piste de toute façon.
    fn abandonner_scratch(&mut self) -> Option<bool> {
        self.platine.take().map(|p| p.moteur())
    }

    /// L'aura de la carte, pour y charger des extraits et dire qui joue.
    /// La sortie perdue est rouverte d'abord : l'aura y est raccordée.
    pub fn aura(&mut self) -> &mut aura::Aura {
        self.rouvrir_si_perdue();
        &mut self.aura
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Un sous-débit n'est pas une sortie morte ; un périphérique disparu, si.
    #[test]
    fn sous_debit_ne_perd_pas_la_sortie() {
        assert!(!sortie_perdue_par(&cpal::StreamError::BufferUnderrun));
        assert!(sortie_perdue_par(&cpal::StreamError::DeviceNotAvailable));
        assert!(sortie_perdue_par(&cpal::StreamError::StreamInvalidated));
    }

    /// Ouvre réellement la sortie audio : ignoré par défaut, une machine sans
    /// périphérique de sortie (CI) échouerait.
    /// À lancer avec `cargo test -p rusty-music-player -- --ignored`.
    #[test]
    #[ignore]
    fn ouvre_la_sortie_par_defaut() {
        // Un autre flux a grossi le tampon de l'appareil : la lecture le
        // ramène au sien en s'ouvrant.
        let gros = DeviceSinkBuilder::from_default_device()
            .and_then(|b| {
                b.with_buffer_size(cpal::BufferSize::Fixed(2048))
                    .open_stream()
            })
            .ok()
            .map(|mut s| {
                s.log_on_drop(false);
                s
            });
        let player = Player::new().expect("sortie audio indisponible");
        drop(gros);
        if let (Some(d), Some(cpal::BufferSize::Fixed(t))) =
            (detail_latence_sortie(), tampon_borne(TAMPON_SORTIE))
        {
            eprintln!("{d:?} : {:?}", d.totale());
            assert_eq!(d.tampon, t);
        }
        assert!(player.is_finished());
        assert!(player.current().is_none());
        assert_eq!(player.remaining(), 0);
    }

    fn chemins(n: usize) -> Vec<PathBuf> {
        (0..n).map(|i| PathBuf::from(format!("{i}.flac"))).collect()
    }

    #[test]
    fn noter_echec_garde_les_plus_recents() {
        let mut echecs = Vec::new();
        for i in 0..(ECHECS_MAX + 5) {
            noter_echec(
                &mut echecs,
                Echec {
                    chemin: PathBuf::from(format!("{i}.mp3")),
                    raison: "illisible".into(),
                },
            );
        }
        assert_eq!(echecs.len(), ECHECS_MAX);
        assert_eq!(echecs[0].chemin, PathBuf::from("5.mp3"));
        assert_eq!(
            echecs.last().map(|e| e.chemin.clone()),
            Some(PathBuf::from(format!("{}.mp3", ECHECS_MAX + 4)))
        );
    }

    /// WAV mono 8 kHz de `n` échantillons de silence : le plus petit fichier
    /// que `rodio` décode.
    fn ecrire_wav(chemin: &Path, n: u32) {
        let donnees = n * 2;
        let mut v = Vec::new();
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&(36 + donnees).to_le_bytes());
        v.extend_from_slice(b"WAVEfmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes()); // PCM
        v.extend_from_slice(&1u16.to_le_bytes()); // mono
        v.extend_from_slice(&8000u32.to_le_bytes());
        v.extend_from_slice(&16000u32.to_le_bytes());
        v.extend_from_slice(&2u16.to_le_bytes());
        v.extend_from_slice(&16u16.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&donnees.to_le_bytes());
        v.resize(v.len() + donnees as usize, 0);
        std::fs::write(chemin, v).expect("écriture du wav");
    }

    /// Le mode scratch sur la vraie sortie : entrée à la position du lecteur,
    /// marche arrière, reprise du moteur, sortie à la tête du disque ; et la
    /// latence entre une vitesse déposée et sa relève par le fil audio.
    /// Ouvre la sortie audio : ignoré par défaut.
    /// `cargo test -p rusty-music-player scratch_de_bout -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn scratch_de_bout_en_bout() {
        let ms = Duration::from_millis;
        let dossier =
            std::env::temp_dir().join(format!("rusty-music-scratch-{}", std::process::id()));
        std::fs::create_dir_all(&dossier).expect("dossier");
        let wav = dossier.join("silence.wav");
        ecrire_wav(&wav, 8000 * 20);
        let mut player = Player::new().expect("sortie audio indisponible");
        player.play(std::slice::from_ref(&wav)).expect("lecture");
        std::thread::sleep(ms(1500));
        let (courant, ouvert, gain) = player.a_scratcher().expect("un morceau joue");
        let disque = scratch::Disque::decoder(&ouvert, gain).expect("décodage");
        let avant = player.position();
        assert!(player.entrer_scratch(&courant, disque));
        assert!(player.en_scratch() && !player.is_paused());
        let entree = player.position();
        assert!(entree.abs_diff(avant) < ms(60), "{avant:?} → {entree:?}");

        // La main fait reculer le disque, ~60 Hz comme l'interface.
        let mut releves = Vec::new();
        for _ in 0..30 {
            let e = player.main_scratch(Some(-1.0)).expect("armé");
            releves.push(e.latence_main);
            std::thread::sleep(ms(16));
        }
        let recule = player.position();
        assert!(recule + ms(200) < entree, "{entree:?} → {recule:?}");

        // Main levée : le moteur ramène le disque à la vitesse nominale.
        player.main_scratch(None);
        std::thread::sleep(ms(1000));
        let v = player.main_scratch(None).expect("armé").vitesse;
        assert!((v - 1.0).abs() < 1e-3, "vitesse {v}");

        let tete = player.position();
        player.sortir_scratch().expect("sortie");
        assert!(!player.en_scratch() && !player.is_paused());
        let reprise = player.position();
        assert!(reprise.abs_diff(tete) < ms(60), "{tete:?} → {reprise:?}");
        std::thread::sleep(ms(300));
        assert!(player.position() > reprise, "le lecteur repart");

        releves.sort();
        let med = releves[releves.len() / 2];
        let max = releves[releves.len() - 1];
        println!(
            "relève par le fil audio : médiane {:.1} ms, max {:.1} ms ; sortie {:.1} ms",
            med.as_secs_f64() * 1e3,
            max.as_secs_f64() * 1e3,
            latence_sortie().as_secs_f64() * 1e3
        );
        let _ = std::fs::remove_dir_all(&dossier);
    }

    /// Une file qui commence par un fichier disparu puis un fichier corrompu
    /// doit démarrer sur la première piste lisible, et dire ce qu'elle a
    /// sauté. Ouvre la sortie audio : ignoré par défaut, comme
    /// `ouvre_la_sortie_par_defaut`.
    #[test]
    #[ignore]
    fn une_piste_illisible_est_sautee_et_signalee() {
        let dossier =
            std::env::temp_dir().join(format!("rusty-music-echec-{}", std::process::id()));
        std::fs::create_dir_all(&dossier).expect("dossier");
        let disparu = dossier.join("disparu.wav");
        let corrompu = dossier.join("corrompu.mp3");
        let bonne = dossier.join("bonne.wav");
        let autre = dossier.join("autre.wav");
        std::fs::write(&corrompu, b"ceci n'est pas de l'audio").expect("fichier corrompu");
        ecrire_wav(&bonne, 8000);
        ecrire_wav(&autre, 8000);

        let mut player = Player::new().expect("sortie audio indisponible");
        player
            .play(&[
                disparu.clone(),
                corrompu.clone(),
                bonne.clone(),
                autre.clone(),
            ])
            .expect("la lecture doit démarrer sur la première piste lisible");
        assert_eq!(player.current(), Some(bonne.as_path()));
        let echecs = player.prendre_echecs();
        assert_eq!(
            echecs.iter().map(|e| e.chemin.clone()).collect::<Vec<_>>(),
            vec![disparu.clone(), corrompu.clone()]
        );
        assert!(player.prendre_echecs().is_empty(), "relevés une seule fois");

        // « Précédent » depuis la bonne piste ne retombe pas sur les mauvaises
        // sans prévenir : elles sont resautées et resignalées.
        player.jump_to(0).expect("jump_to saute aussi");
        assert_eq!(player.current(), Some(bonne.as_path()));
        assert_eq!(player.prendre_echecs().len(), 2);

        // Rien de lisible : l'erreur remonte, rien ne démarre.
        let seule = player.play(&[disparu.clone(), corrompu.clone()]);
        assert!(
            seule.is_err(),
            "une file entièrement illisible doit échouer"
        );

        // Avec la répétition, une file illisible ne boucle pas sans fin.
        player.set_repetition(Repetition::Toutes);
        assert!(player.play(&[disparu, corrompu]).is_err());
        let _ = std::fs::remove_dir_all(&dossier);
    }

    /// Reprendre une session charge la piste visée **en pause**, à la bonne
    /// position, avec les réglages mémorisés ; une session qui arrive après
    /// qu'on a lancé autre chose ne l'écrase pas. Ouvre la sortie audio.
    /// Sur une vraie sortie, une lecture qui joue avance : la garde ne la
    /// prend jamais pour muette, ni ne rouvre la sortie.
    /// À lancer avec `cargo test -p rusty-music-player -- --ignored`.
    #[test]
    #[ignore]
    fn une_lecture_vivante_n_est_pas_muette() {
        let dossier =
            std::env::temp_dir().join(format!("rusty-music-garde-{}", std::process::id()));
        std::fs::create_dir_all(&dossier).expect("dossier");
        let piste = dossier.join("silence.wav");
        ecrire_wav(&piste, 48_000); // 6 s à 8 kHz
        let mut player = Player::new().expect("sortie audio indisponible");
        player.set_volume(0.0);
        player.play(std::slice::from_ref(&piste)).expect("lecture");
        let epoque = player.epoque;
        for _ in 0..20 {
            std::thread::sleep(Duration::from_millis(200));
            assert!(
                !player.surveiller_sortie(),
                "lecture vivante prise pour muette"
            );
        }
        assert_eq!(
            player.epoque, epoque,
            "la sortie a été rouverte sans raison"
        );
        assert!(player.position() >= Duration::from_secs(3));
        let _ = std::fs::remove_dir_all(&dossier);
    }

    #[test]
    #[ignore]
    fn restaurer_reprend_en_pause_a_la_bonne_position() {
        let dossier =
            std::env::temp_dir().join(format!("rusty-music-session-{}", std::process::id()));
        std::fs::create_dir_all(&dossier).expect("dossier");
        let pistes: Vec<PathBuf> = ["a", "b", "c"]
            .iter()
            .map(|n| {
                let p = dossier.join(format!("{n}.wav"));
                ecrire_wav(&p, 16_000); // 2 s à 8 kHz
                p
            })
            .collect();
        let session = |rang, position: Duration| Instantane {
            file: pistes.clone(),
            avant_melange: Vec::new(),
            rang,
            position,
            alea: false,
            repetition: Repetition::Toutes,
            volume: 0.4,
        };

        let mut player = Player::new().expect("sortie audio indisponible");
        assert!(
            player.instantane().is_none(),
            "rien ne joue : rien à retenir"
        );
        assert!(player
            .restaurer(session(1, Duration::from_secs(1)))
            .expect("restauration"));
        assert!(
            player.is_paused(),
            "la reprise ne doit jamais lancer le son"
        );
        assert_eq!(player.current(), Some(pistes[1].as_path()));
        let pos = player.position();
        assert!(
            pos >= Duration::from_millis(900) && pos <= Duration::from_millis(1100),
            "position reprise à {pos:?}"
        );
        assert!((player.volume() - 0.4).abs() < 1e-6);
        assert_eq!(player.repetition(), Repetition::Toutes);
        // La durée décodée (2 s), celle que vise le minuteur d'arrêt.
        let duree = player.duree_courante().expect("durée décodée connue");
        assert!(
            duree >= Duration::from_millis(1990) && duree <= Duration::from_millis(2010),
            "durée décodée : {duree:?}"
        );

        let instantane = player.instantane().expect("une piste est chargée");
        assert_eq!(instantane.rang, 1);
        assert_eq!(instantane.file, pistes);

        // Une file existe déjà : une seconde restauration ne la remplace pas.
        assert!(!player
            .restaurer(session(2, Duration::ZERO))
            .expect("sans effet"));
        assert_eq!(player.current(), Some(pistes[1].as_path()));
        let _ = std::fs::remove_dir_all(&dossier);
    }

    #[test]
    fn melanger_garde_le_meme_ensemble_de_pistes() {
        let original = chemins(20);
        let mut melangee = original.clone();
        melanger_avec(&mut melangee, 7);

        let mut a = original.clone();
        let mut b = melangee.clone();
        a.sort();
        b.sort();
        assert_eq!(a, b, "le mélange a perdu ou dupliqué une piste");
        assert_ne!(
            original, melangee,
            "vingt pistes mélangées à l'identique — improbable"
        );
    }

    #[test]
    fn melanger_deux_graines_differentes_donnent_des_ordres_differents() {
        let mut a = chemins(20);
        let mut b = a.clone();
        melanger_avec(&mut a, 1);
        melanger_avec(&mut b, 2);
        assert_ne!(a, b);
    }

    #[test]
    fn melanger_tolere_les_tranches_courtes() {
        let mut vide: Vec<PathBuf> = Vec::new();
        melanger_avec(&mut vide, 1);
        assert!(vide.is_empty());

        let mut une = chemins(1);
        melanger_avec(&mut une, 1);
        assert_eq!(une, chemins(1));
    }

    #[test]
    fn deplacer_dans_bouge_la_piste() {
        let mut f = chemins(5);
        deplacer_dans(&mut f, 0, 1, 3);
        assert_eq!(
            f,
            vec![
                PathBuf::from("0.flac"),
                PathBuf::from("2.flac"),
                PathBuf::from("3.flac"),
                PathBuf::from("1.flac"),
                PathBuf::from("4.flac"),
            ]
        );
    }

    #[test]
    fn deplacer_dans_ignore_sous_le_verrou() {
        let mut f = chemins(5);
        let avant = f.clone();
        deplacer_dans(&mut f, 2, 0, 3); // de < verrou
        assert_eq!(f, avant);
        deplacer_dans(&mut f, 2, 3, 1); // a < verrou
        assert_eq!(f, avant);
    }

    #[test]
    fn deplacer_dans_ignore_hors_limites_ou_identite() {
        let mut f = chemins(5);
        let avant = f.clone();
        deplacer_dans(&mut f, 0, 2, 2); // de == a
        assert_eq!(f, avant);
        deplacer_dans(&mut f, 0, 9, 1); // de hors limites
        assert_eq!(f, avant);
        deplacer_dans(&mut f, 0, 1, 9); // a hors limites
        assert_eq!(f, avant);
    }
}
