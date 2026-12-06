// SPDX-License-Identifier: GPL-3.0-or-later
//! La bibliothèque distante (`docs/plan-ios-compagnon.md`) : parcourir toute
//! la bibliothèque du Mac et en jouer n'importe quel morceau, quand le Mac
//! répond.
//!
//! **Le catalogue** est une valise sans audio
//! (`rusty_music_valise::valise::preparer_catalogue`) rangée dans
//! `Documents/.bibliotheque` : l'app l'ouvre comme une valise, avec les mêmes
//! écrans et la même mémoire d'écoute. [`lancer`] le met à jour au lancement
//! et au retour au premier plan, s'il a changé sur le Mac : la nouvelle
//! version arrive dans `.bibliotheque.neuve` et ne prend la place de
//! l'ancienne qu'à la prochaine ouverture, ses écoutes reprises.
//!
//! **Les morceaux** sont téléchargés entiers au moment de les jouer
//! ([`assurer`]) dans le dossier des caches (que iOS peut vider, et que la
//! sauvegarde ignore), puis ceux qui suivent dans la file, [`AVANCE`] à
//! l'avance ([`precharger`]). Le lecteur décode de toute façon la piste
//! entière avant de jouer : un flux n'apporterait rien. Un morceau qu'une
//! valise porte déjà est joué depuis la valise. Le cache garde au plus
//! [`CACHE_MAX`] octets ; les morceaux joués il y a le plus longtemps partent
//! d'abord.

use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use rusty_music_core::loudness::{ModeGain, CIBLE_LUFS};
use rusty_music_core::Library;
use rusty_music_valise::appairage::{self, Client};
use rusty_music_valise::valise::{self, JournalValise};
use serde::Serialize;
use tauri::Manager;

use crate::{echec, verrou, wifi, Etat};

/// Le catalogue du premier ordinateur appairé (au câble, `appairage.json`)
/// dans le dossier des valises : caché (point), le Finder ne le montre pas.
/// Ceux des suivants s'appellent `.bibliotheque-<id>`.
pub(crate) const NOM: &str = ".bibliotheque";
/// Les appairages des ordinateurs suivants : `appairages/<id>.json`, déposés
/// par le Mac au câble pour un ordinateur qui n'a pas `devicectl` (l'iMac
/// sous Linux).
pub(crate) const AUTRES: &str = "appairages";
/// La version du catalogue (`appairage::Catalogue::version`).
const VERSION: &str = "version.txt";
/// Le nom du Mac qui sert le catalogue.
const MAC: &str = "mac.txt";

/// Taille du cache des morceaux.
pub(crate) const CACHE_MAX: u64 = 5 << 30;
/// Morceaux de la file téléchargés à l'avance.
pub(crate) const AVANCE: usize = 3;
/// Temps laissé au Mac pour préparer un catalogue (une demi-minute pour
/// 30 000 pistes).
const PREPARATION_MAX: Duration = Duration::from_secs(180);

/// Où en est la bibliothèque distante, sondé par l'interface.
#[derive(Clone, Default, Serialize)]
pub(crate) struct EtatDistant {
    pub(crate) en_cours: bool,
    /// Le Mac répondait au dernier essai.
    joignable: bool,
    /// Le Mac prépare le catalogue.
    preparation: bool,
    faits: usize,
    total: usize,
    /// La phrase de fin, s'il y a quelque chose à dire.
    issue: Option<String>,
    /// Une nouvelle version est arrivée.
    arrive: bool,
    /// Les playlists ou les rangées d'un ordinateur ont changé.
    selections: bool,
}

/// Un ordinateur qui sert sa bibliothèque : son appairage et son catalogue.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Source {
    pub(crate) appairage: PathBuf,
    /// Le dossier du catalogue, dans le dossier des valises.
    pub(crate) nom: String,
}

impl Source {
    /// La version suivante, le temps qu'elle arrive puis qu'elle prenne la place.
    fn neuve(&self) -> String {
        format!("{}.neuve", self.nom)
    }
}

/// Les ordinateurs connus : le premier, puis ceux d'`appairages/`, par nom.
pub(crate) fn sources(dossier: &Path) -> Vec<Source> {
    let mut v = vec![Source {
        appairage: dossier.join(appairage::FICHIER),
        nom: NOM.into(),
    }];
    let mut autres: Vec<(String, PathBuf)> = std::fs::read_dir(dossier.join(AUTRES))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let id = p.file_stem()?.to_str()?.to_string();
            let sur = !id.is_empty()
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            (sur && p.extension()? == "json").then_some((id, p))
        })
        .collect();
    autres.sort();
    v.extend(autres.into_iter().map(|(id, p)| Source {
        appairage: p,
        nom: format!("{NOM}-{id}"),
    }));
    v
}

/// Les playlists et rangées d'accueil de `source`
/// (`rusty_music_valise::selections`), à côté de son catalogue : elles
/// changent plus souvent que lui (chaque jour, chaque retouche d'une
/// playlist) et ne suivent pas ses versions.
pub(crate) fn chemin_selections(dossier: &Path, source: &Source) -> PathBuf {
    dossier.join(format!("{}.selections.json", source.nom))
}

/// Demande au Mac ses sélections ; `true` si elles ont changé. Un échec
/// garde les précédentes : elles servent hors de portée du Mac.
fn prendre_selections(etat: &Etat, client: &Client, source: &Source) -> bool {
    let s = match client.selections() {
        Ok(Some(s)) => s,
        Ok(None) => return false,
        Err(e) => {
            tracing::warn!(catalogue = %source.nom, erreur = %e, "sélections pas reçues");
            return false;
        }
    };
    let Ok(octets) = serde_json::to_vec(&s) else {
        return false;
    };
    let chemin = chemin_selections(&etat.dossier, source);
    if std::fs::read(&chemin).is_ok_and(|o| o == octets) {
        return false;
    }
    let provisoire = chemin.with_extension("json.part");
    std::fs::write(&provisoire, &octets).is_ok() && std::fs::rename(&provisoire, &chemin).is_ok()
}

/// La source du catalogue `nom`, si c'en est un.
pub(crate) fn source(dossier: &Path, nom: &str) -> Option<Source> {
    sources(dossier).into_iter().find(|s| s.nom == nom)
}

/// Ce que l'écran montre d'une bibliothèque distante.
#[derive(Serialize)]
pub(crate) struct Resume {
    /// Le dossier du catalogue, à rendre à `ouvrir_valise`.
    nom: String,
    mac: String,
    albums: i64,
    /// La version suivante attend la prochaine ouverture.
    neuve: bool,
}

/// Les catalogues présents sur le téléphone, un par ordinateur.
pub(crate) fn resumes(dossier: &Path) -> Vec<Resume> {
    sources(dossier)
        .iter()
        .filter_map(|s| resume(dossier, s))
        .collect()
}

fn resume(dossier: &Path, source: &Source) -> Option<Resume> {
    let racine = dossier.join(&source.nom);
    let manifeste: serde_json::Value = std::fs::read(racine.join("valise.json"))
        .ok()
        .and_then(|o| serde_json::from_slice(&o).ok())?;
    Some(Resume {
        nom: source.nom.clone(),
        mac: std::fs::read_to_string(racine.join(MAC)).unwrap_or_else(|_| "Mac".into()),
        albums: manifeste["albums"].as_array().map_or(0, |a| a.len() as i64),
        neuve: complete(&dossier.join(source.neuve())),
    })
}

/// Une version arrivée en entier : le manifeste arrive en dernier, la
/// version est écrite après lui.
fn complete(racine: &Path) -> bool {
    racine.join("valise.json").is_file() && racine.join(VERSION).is_file()
}

/// Met la version neuve à la place de l'ancienne, s'il y en a une ; les
/// écoutes de l'ancienne passent dans la neuve, rien ne se perd même sans le
/// Mac. À appeler quand le catalogue n'est pas ouvert.
pub(crate) fn remplacer_si_neuve(dossier: &Path, source: &Source) -> Result<(), String> {
    let neuve = dossier.join(source.neuve());
    if !complete(&neuve) {
        return Ok(());
    }
    let ancienne = dossier.join(&source.nom);
    if let Ok(journal) = valise::lire_journal(&ancienne) {
        let lib = Library::open(&neuve.join("base.sqlite")).map_err(echec)?;
        lib.importer_journal(&journal).map_err(echec)?;
        valise::ecrire_journal(&lib, &neuve).map_err(echec)?;
    }
    if ancienne.exists() {
        std::fs::remove_dir_all(&ancienne).map_err(echec)?;
    }
    std::fs::rename(&neuve, &ancienne).map_err(echec)?;
    tracing::info!("nouvelle version du catalogue en place");
    Ok(())
}

/// Lance la mise à jour des catalogues sur son fil, un ordinateur après
/// l'autre ; `false` si une tourne déjà.
pub(crate) fn lancer(app: &tauri::AppHandle) -> bool {
    let etat = app.state::<Etat>();
    {
        let mut s = verrou(&etat.distant);
        if s.en_cours {
            return false;
        }
        *s = EtatDistant {
            en_cours: true,
            ..Default::default()
        };
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let etat = app.state::<Etat>();
        let mut arrive = false;
        let mut issue = None;
        for source in sources(&etat.dossier) {
            if !source.appairage.is_file() {
                continue;
            }
            avancer(&etat, |s| {
                s.faits = 0;
                s.total = 0;
            });
            match actualiser(&etat, &source) {
                Ok(a) => arrive |= a,
                Err(e) => {
                    tracing::warn!(catalogue = %source.nom, erreur = %e, "catalogue interrompu");
                    issue = Some(format!(
                        "Catalogue interrompu : {e}. Il reprendra à la prochaine ouverture."
                    ));
                }
            }
        }
        let mut s = verrou(&etat.distant);
        s.en_cours = false;
        s.preparation = false;
        s.arrive = arrive;
        s.issue = issue;
    });
    true
}

fn avancer(etat: &Etat, maj: impl FnOnce(&mut EtatDistant)) {
    maj(&mut verrou(&etat.distant));
}

/// Prend le catalogue du Mac s'il a changé ; `Ok(true)` quand une nouvelle
/// version est arrivée.
fn actualiser(etat: &Etat, source: &Source) -> Result<bool, String> {
    let Some((client, bonjour)) = wifi::joindre_avec(etat, &source.appairage) else {
        return Ok(false);
    };
    avancer(etat, |s| s.joignable = true);
    let actuelle = etat.dossier.join(&source.nom);
    // Les écoutes d'abord, comme pour une valise : le Mac les veut tôt.
    if actuelle.join(valise::JOURNAL).is_file() {
        let journal = valise::lire_journal(&actuelle).map_err(echec)?;
        client.envoyer_journal(&journal).map_err(echec)?;
    }
    if prendre_selections(etat, &client, source) {
        avancer(etat, |s| s.selections = true);
    }

    let debut = Instant::now();
    let catalogue = loop {
        if let Some(c) = client.catalogue().map_err(echec)? {
            break c;
        }
        if debut.elapsed() > PREPARATION_MAX {
            return Err("le Mac prépare encore le catalogue".into());
        }
        avancer(etat, |s| s.preparation = true);
        std::thread::sleep(Duration::from_secs(3));
    };
    avancer(etat, |s| s.preparation = false);
    let neuve = etat.dossier.join(source.neuve());
    let deja = |racine: &Path| {
        std::fs::read_to_string(racine.join(VERSION))
            .ok()
            .as_deref()
            == Some(catalogue.version.as_str())
    };
    if (deja(&actuelle) && actuelle.join("valise.json").is_file())
        || (deja(&neuve) && complete(&neuve))
    {
        return Ok(false);
    }

    // Une version neuve d'un autre numéro ne reprendra jamais : elle s'en va.
    let en_cours = std::fs::read_to_string(neuve.join("en-cours.txt")).ok();
    if en_cours.as_deref() != Some(catalogue.version.as_str()) {
        let _ = std::fs::remove_dir_all(&neuve);
    }
    std::fs::create_dir_all(&neuve).map_err(echec)?;
    std::fs::write(neuve.join("en-cours.txt"), &catalogue.version).map_err(echec)?;
    avancer(etat, |s| s.total = catalogue.annexes.len());
    for rel in &catalogue.annexes {
        if !appairage::chemin_sur(rel) {
            return Err(format!("chemin refusé : {rel}"));
        }
        let dest = neuve.join(rel);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(echec)?;
        }
        // Une vignette déjà là (téléchargée avant une interruption, ou
        // portée par l'ancienne version : même album, même identifiant) n'est
        // pas redemandée. La base et le manifeste, si.
        let vignette = rel.starts_with("pochettes/");
        if vignette && !dest.is_file() {
            let ancienne = actuelle.join(rel);
            if ancienne.is_file() {
                let _ = std::fs::hard_link(&ancienne, &dest);
            }
        }
        if !(vignette && dest.is_file()) {
            client.telecharger_catalogue(rel, &dest).map_err(echec)?;
        }
        avancer(etat, |s| s.faits += 1);
    }
    std::fs::write(neuve.join(MAC), &bonjour.mac).map_err(echec)?;
    std::fs::write(neuve.join(VERSION), &catalogue.version).map_err(echec)?;
    let _ = std::fs::remove_file(neuve.join("en-cours.txt"));
    tracing::info!(
        albums = catalogue.albums,
        pistes = catalogue.pistes,
        "catalogue du Mac arrivé"
    );

    // À sa place tout de suite si on ne le parcourt pas.
    let ouvert = verrou(&etat.valise)
        .as_ref()
        .is_some_and(|v| v.racine == actuelle);
    if !ouvert {
        remplacer_si_neuve(&etat.dossier, source)?;
    }
    Ok(true)
}

/// Le fichier du cache pour un chemin d'origine.
pub(crate) fn chemin_cache(cache: &Path, origine: &Path) -> PathBuf {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    origine.hash(&mut h);
    let ext = origine
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    cache.join(format!("{:016x}.{ext}", h.finish()))
}

/// Chemin d'origine → fichier, pour les morceaux du catalogue : celui d'une
/// valise qui le porte, sinon sa place dans le cache.
pub(crate) fn fichiers(
    dossier: &Path,
    cache: &Path,
    origines: impl Iterator<Item = String>,
) -> HashMap<PathBuf, PathBuf> {
    let valises = crate::synchro::deja_la(dossier);
    origines
        .map(|o| {
            let fichier = valises
                .get(&o)
                .map(|(f, _)| f.clone())
                .unwrap_or_else(|| chemin_cache(cache, Path::new(&o)));
            (PathBuf::from(o), fichier)
        })
        .collect()
}

/// `true` si le catalogue est ouvert : la lecture passe par [`assurer`].
pub(crate) fn ouvert(etat: &Etat) -> bool {
    verrou(&etat.valise)
        .as_ref()
        .is_some_and(|v| v.source.is_some())
}

/// Le fichier du morceau `origine`, téléchargé s'il n'est pas encore là.
/// Bloque le temps du téléchargement : à appeler hors du fil principal.
pub(crate) fn assurer(etat: &Etat, origine: &Path) -> Result<PathBuf, String> {
    let (source, fichier) = verrou(&etat.valise)
        .as_ref()
        .and_then(|v| v.source.clone())
        .and_then(|s| {
            let f = etat
                .fichiers
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .get(origine)
                .cloned()?;
            Some((s, f))
        })
        .ok_or("ce morceau n'est pas dans le catalogue")?;
    // Un seul téléchargement par morceau : le second attend le premier.
    let debut = Instant::now();
    loop {
        if fichier.is_file() {
            break;
        }
        let pris = verrou(&etat.telechargements).insert(origine.to_path_buf());
        if pris {
            let issue = telecharger(etat, &source, origine, &fichier);
            verrou(&etat.telechargements).remove(origine);
            issue?;
            break;
        }
        if debut.elapsed() > Duration::from_secs(120) {
            return Err("téléchargement trop long".into());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    if fichier.starts_with(&etat.cache) {
        // L'âge dans le cache est celui de la dernière lecture.
        if let Ok(f) = std::fs::File::options().write(true).open(&fichier) {
            let _ = f.set_modified(SystemTime::now());
        }
    }
    noter_gain(etat, origine);
    Ok(fichier)
}

fn telecharger(etat: &Etat, source: &Source, origine: &Path, dest: &Path) -> Result<(), String> {
    let (client, _) = wifi::joindre_avec(etat, &source.appairage)
        .ok_or("l'ordinateur ne répond pas sur ce réseau")?;
    std::fs::create_dir_all(&etat.cache).map_err(echec)?;
    let debut = Instant::now();
    let n = recevoir(&client, origine, dest)?;
    tracing::info!(
        octets = n,
        ms = debut.elapsed().as_millis() as u64,
        "morceau reçu du Mac"
    );
    elaguer(&etat.cache, CACHE_MAX, &a_garder(etat));
    Ok(())
}

fn recevoir(client: &Client, origine: &Path, dest: &Path) -> Result<u64, String> {
    client
        .telecharger_morceau(&origine.to_string_lossy(), dest)
        .map_err(echec)
}

/// Le gain de normalisation, mesuré sur le Mac, pour un morceau qui arrive.
fn noter_gain(etat: &Etat, origine: &Path) {
    if etat
        .gains
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(origine)
    {
        return;
    }
    let gain = verrou(&etat.valise).as_ref().and_then(|v| {
        v.lib
            .gain_lecture(origine, ModeGain::Album, CIBLE_LUFS)
            .ok()
            .flatten()
    });
    if let Some(g) = gain {
        etat.gains
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(origine.to_path_buf(), g);
    }
}

/// Les fichiers à ne pas effacer : la piste en cours et ce qui la suit.
fn a_garder(etat: &Etat) -> HashSet<PathBuf> {
    let fenetre = a_venir(etat, AVANCE + 1);
    let fichiers = etat.fichiers.read().unwrap_or_else(|e| e.into_inner());
    fenetre
        .iter()
        .filter_map(|o| fichiers.get(o).cloned())
        .collect()
}

/// La piste en cours et les `n - 1` suivantes de la file, en chemins
/// d'origine.
fn a_venir(etat: &Etat, n: usize) -> Vec<PathBuf> {
    let garde = verrou(&etat.player);
    let Some(p) = garde.as_ref() else {
        return Vec::new();
    };
    let depart = p.rang_courant().unwrap_or_else(|| p.verrou());
    p.queue().iter().skip(depart).take(n).cloned().collect()
}

/// Efface les fichiers lus il y a le plus longtemps jusqu'à passer sous
/// `max` octets, sauf ceux de `garder`.
pub(crate) fn elaguer(cache: &Path, max: u64, garder: &HashSet<PathBuf>) {
    let Ok(entrees) = std::fs::read_dir(cache) else {
        return;
    };
    let mut fichiers: Vec<(SystemTime, u64, PathBuf)> = entrees
        .flatten()
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            m.is_file().then(|| {
                (
                    m.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                    m.len(),
                    e.path(),
                )
            })
        })
        .collect();
    let mut total: u64 = fichiers.iter().map(|f| f.1).sum();
    if total <= max {
        return;
    }
    fichiers.sort();
    for (_, taille, chemin) in fichiers {
        if total <= max {
            break;
        }
        if garder.contains(&chemin) {
            continue;
        }
        if std::fs::remove_file(&chemin).is_ok() {
            total -= taille;
        }
    }
}

/// Télécharge à l'avance les morceaux qui suivent dans la file. Appelé en
/// boucle sur un fil à part ; rend `false` après un échec, pour espacer les
/// essais.
pub(crate) fn precharger(etat: &Etat) -> bool {
    if !ouvert(etat) {
        return true;
    }
    for origine in a_venir(etat, AVANCE + 1) {
        if let Err(e) = assurer(etat, &origine) {
            tracing::warn!(morceau = %origine.display(), erreur = %e, "morceau suivant pas téléchargé");
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_cache_garde_les_plus_recents_et_la_file() {
        let cache = std::env::temp_dir().join(format!("rusty-distant-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&cache);
        std::fs::create_dir_all(&cache).unwrap();
        let mut chemins = Vec::new();
        for i in 0..4u64 {
            let f = cache.join(format!("{i}.mp3"));
            std::fs::write(&f, vec![0u8; 100]).unwrap();
            let quand = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000 + i);
            std::fs::File::options()
                .write(true)
                .open(&f)
                .unwrap()
                .set_modified(quand)
                .unwrap();
            chemins.push(f);
        }
        // Le plus ancien est dans la file : il reste, le suivant part.
        let garder = HashSet::from([chemins[0].clone()]);
        elaguer(&cache, 300, &garder);
        assert!(chemins[0].exists());
        assert!(!chemins[1].exists());
        assert!(chemins[2].exists() && chemins[3].exists());
        std::fs::remove_dir_all(&cache).unwrap();
    }

    #[test]
    fn les_ordinateurs_suivants_viennent_d_appairages() {
        let dossier =
            std::env::temp_dir().join(format!("rusty-distant-sources-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dossier);
        std::fs::create_dir_all(dossier.join(AUTRES)).unwrap();
        for f in ["imac.json", "a b.json", "notes.txt"] {
            std::fs::write(dossier.join(AUTRES).join(f), "{}").unwrap();
        }
        let s = sources(&dossier);
        let noms: Vec<&str> = s.iter().map(|s| s.nom.as_str()).collect();
        assert_eq!(noms, [".bibliotheque", ".bibliotheque-imac"]);
        assert_eq!(s[1].appairage, dossier.join(AUTRES).join("imac.json"));
        assert_eq!(source(&dossier, ".bibliotheque-imac"), Some(s[1].clone()));
        assert!(source(&dossier, "valise-1").is_none());
        assert!(!crate::est_valise(&dossier.join(".bibliotheque-imac")));
        std::fs::remove_dir_all(&dossier).unwrap();
    }

    #[test]
    fn le_cache_nomme_par_l_origine_et_garde_l_extension() {
        let a = chemin_cache(Path::new("/c"), Path::new("/m/a/01 - Titre.MP3"));
        let b = chemin_cache(Path::new("/c"), Path::new("/m/b/01 - Titre.MP3"));
        assert_ne!(a, b);
        assert_eq!(a.extension().unwrap(), "mp3");
        assert!(a.starts_with("/c"));
    }

    #[test]
    fn la_version_neuve_reprend_les_ecoutes_de_l_ancienne() {
        let dossier =
            std::env::temp_dir().join(format!("rusty-distant-neuve-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dossier);
        let source = Source {
            appairage: dossier.join(appairage::FICHIER),
            nom: NOM.into(),
        };
        let ancienne = dossier.join(NOM);
        let neuve = dossier.join(source.neuve());
        for r in [&ancienne, &neuve] {
            std::fs::create_dir_all(r).unwrap();
            Library::open(&r.join("base.sqlite")).unwrap();
            std::fs::write(r.join("valise.json"), r#"{"albums":[]}"#).unwrap();
        }
        std::fs::write(neuve.join(VERSION), "v2").unwrap();
        let journal = valise::Journal {
            format: 1,
            ecoutes: vec![valise::EcouteJournal {
                chemin: "/m/a.mp3".into(),
                le: 42,
            }],
        };
        std::fs::write(
            ancienne.join(valise::JOURNAL),
            serde_json::to_vec(&journal).unwrap(),
        )
        .unwrap();
        // Incomplète (sans version) : rien ne bouge.
        std::fs::remove_file(neuve.join(VERSION)).unwrap();
        remplacer_si_neuve(&dossier, &source).unwrap();
        assert!(neuve.exists());
        std::fs::write(neuve.join(VERSION), "v2").unwrap();
        remplacer_si_neuve(&dossier, &source).unwrap();
        assert!(!neuve.exists());
        assert_eq!(
            std::fs::read_to_string(ancienne.join(VERSION)).unwrap(),
            "v2"
        );
        let repris = valise::lire_journal(&ancienne).unwrap();
        assert_eq!(repris.ecoutes, journal.ecoutes);
        std::fs::remove_dir_all(&dossier).unwrap();
    }
}
