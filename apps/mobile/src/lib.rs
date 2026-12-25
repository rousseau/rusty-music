// SPDX-License-Identifier: GPL-3.0-or-later
//! Compagnon iOS du mode Écouter — prototype (étape 0 de
//! `docs/plan-ios-compagnon.md`).
//!
//! Lit une **valise** déposée dans le dossier Documents de l'app (voir
//! `rusty_music_valise::valise`) et la joue avec le même lecteur que le bureau.
//! La file porte les chemins **d'origine** des morceaux (leur identité dans
//! la base) ; `Player::set_resolveur` les traduit en fichiers de la valise.
//!
//! Toute commande qui touche à la base, aux fichiers ou au lecteur est
//! déclarée `#[tauri::command(async)]` : sans cela Tauri l'exécute sur le fil
//! principal, et l'interface reste figée le temps qu'elle rende (ouverture
//! d'une valise, file de lecture, ou simple attente du verrou du lecteur pendant
//! qu'une piste s'ouvre).

mod distant;
mod en_cours;
mod passage;
mod pochettes;
mod selections;
mod session;
mod session_audio;
mod synchro;
mod wifi;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::Duration;

use rusqlite::params;
use rusty_music_core::loudness::{ModeGain, CIBLE_LUFS};
use rusty_music_core::memoire::SuiviEcoute;
use rusty_music_core::Library;
use rusty_music_player::{Player, Repetition};
use rusty_music_valise::valise;
use serde::Serialize;
use tauri::{Manager, State};

/// Une valise ouverte : sa racine et sa base réduite.
struct Valise {
    racine: PathBuf,
    lib: Library,
    /// Le catalogue d'un ordinateur (`distant.rs`) : les morceaux sont
    /// téléchargés de lui au moment de les jouer.
    source: Option<distant::Source>,
}

/// `racine` est-elle une valise qu'on montre : un manifeste, et pas un
/// dossier caché (le catalogue, une valise en route).
pub(crate) fn est_valise(racine: &Path) -> bool {
    racine.join("valise.json").is_file()
        && !racine
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with('.'))
}

pub(crate) struct Etat {
    /// Dossier où chercher les valises.
    dossier: PathBuf,
    valise: Mutex<Option<Valise>>,
    /// Ouvert au premier « lecture » : la session audio doit être réglée
    /// avant que `cpal` n'ouvre la sortie.
    player: Mutex<Option<Player>>,
    /// Chemin d'origine → fichier dans la valise, lu par le résolveur du
    /// lecteur (qui ne peut pas tenir le verrou de la valise).
    fichiers: Arc<RwLock<HashMap<PathBuf, PathBuf>>>,
    /// Chemin d'origine → gain de normalisation (album), calculé une fois à
    /// l'ouverture de la valise : le lecteur le demande pour toute piste
    /// ajoutée à la file, sans accès à la base.
    gains: Arc<RwLock<HashMap<PathBuf, f32>>>,
    /// Un seul préchargement à la fois — même raison que sur le bureau
    /// (`precharger_suivante` dans `apps/desktop/src/main.rs`).
    precharge: Mutex<()>,
    /// Par appairage, l'adresse de l'ordinateur qui a répondu en dernier
    /// (`wifi.rs`), essayée d'abord.
    adresse_mac: Mutex<HashMap<PathBuf, String>>,
    /// Instant d'émission du dernier passage reçu : celui du Wi-Fi reste en
    /// attente sur le Mac tant que l'accusé n'est pas arrivé.
    dernier_passage: Mutex<i64>,
    /// La valise en route par le Wi-Fi (`synchro.rs`).
    synchro: Mutex<synchro::EtatSynchro>,
    /// Les morceaux de la bibliothèque distante (`distant.rs`).
    cache: PathBuf,
    /// Le catalogue en route.
    distant: Mutex<distant::EtatDistant>,
    /// Les morceaux en cours de téléchargement, un seul fil par morceau.
    telechargements: Mutex<HashSet<PathBuf>>,
    /// Le dernier état de lecture lu, rendu à l'écran quand le lecteur est
    /// occupé (une piste s'ouvre) plutôt que de l'attendre.
    lecture: Mutex<Option<EtatLecture>>,
}

fn verrou<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn echec(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
struct ValiseResume {
    nom: String,
    albums: i64,
    cree_le: Option<i64>,
}

#[derive(Serialize)]
struct AlbumVue {
    id: String,
    album: String,
    artiste: String,
    annee: Option<i64>,
    regle: String,
    pistes: i64,
}

#[derive(Serialize)]
struct Reprise {
    nom: String,
    albums: Vec<AlbumVue>,
}

#[derive(Serialize)]
struct PisteFile {
    titre: String,
    artiste: Option<String>,
    album_id: Option<String>,
    duree_ms: Option<i64>,
}

#[derive(Serialize)]
struct FileVue {
    pistes: Vec<PisteFile>,
    /// Rang de la piste en cours, `None` si la file est épuisée.
    rang: Option<usize>,
    /// Premier rang qu'on peut retirer : ceux d'avant sont déjà confiés à la
    /// sortie (`Player::verrou`).
    retirable: usize,
}

#[derive(Serialize)]
struct PisteVue {
    id: i64,
    titre: String,
    artiste: Option<String>,
    duree_ms: Option<i64>,
}

#[derive(Serialize, Clone, PartialEq)]
pub(crate) struct EtatLecture {
    pub titre: Option<String>,
    pub artiste: Option<String>,
    pub album: Option<String>,
    pub album_id: Option<String>,
    /// Identifiant du morceau dans la base ouverte : l'écran surligne la ligne
    /// qui joue par lui, pas par son titre (deux morceaux peuvent le partager).
    pub piste_id: Option<i64>,
    /// Rang dans la file : l'écran de la file suit la piste en cours.
    pub rang: usize,
    pub position_ms: u64,
    pub duree_ms: Option<u64>,
    pub pause: bool,
    /// Lecture aléatoire de ce qui reste de la file.
    pub alea: bool,
    /// « aucune », « toutes » ou « une » (`Repetition::nom`).
    pub repetition: &'static str,
    /// Pochette de l'album dans la valise, pour « En cours de lecture ».
    #[serde(skip)]
    pub pochette: Option<PathBuf>,
}

/// `racine` porte-t-elle une valise, entière ou non ? Un envoi interrompu
/// laisse un dossier sans manifeste, que rien n'affiche mais qui prend sa place.
fn contenu_de_valise(racine: &Path) -> bool {
    racine.join("valise.json").is_file()
        || racine.join("base.sqlite").is_file()
        || racine.join("audio").is_dir()
}

/// Dit au Mac la place libre, une fois les valises retirées (`devicectl` ne la
/// donne pas) : il lance l'app, puis lit ce fichier avant d'envoyer. `le`
/// (millisecondes) distingue cette réponse de celle d'un lancement précédent.
/// `statvfs` et non la capacité « pour un usage important » d'iOS : celle-ci
/// compte de l'espace récupérable qu'un transfert n'obtient pas toujours.
fn ecrire_place(dossier: &Path) {
    let Some(libre) = place_libre(dossier) else {
        return;
    };
    let le = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let texte = serde_json::json!({ "libre": libre, "le": le }).to_string();
    if let Err(e) = std::fs::write(dossier.join("place.json"), texte) {
        tracing::warn!("place libre non écrite : {e}");
    }
}

/// Octets libres sur le volume de `dossier`.
fn place_libre(dossier: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let chemin = std::ffi::CString::new(dossier.as_os_str().as_bytes()).ok()?;
    let mut s = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY : `chemin` finit par un zéro, et `s` n'est lu que si l'appel l'a rempli.
    let s = unsafe {
        if libc::statvfs(chemin.as_ptr(), s.as_mut_ptr()) != 0 {
            return None;
        }
        s.assume_init()
    };
    #[allow(clippy::unnecessary_cast)] // la largeur des champs dépend du système
    Some(s.f_bavail as u64 * s.f_frsize as u64)
}

/// Supprime les valises que le Mac a remplacées : il dépose leurs noms dans
/// `a-retirer.json` après avoir repris leurs écoutes (`devicectl` ne sait pas
/// supprimer un fichier sur l'iPhone). La valise ouverte attend le prochain
/// passage ; la liste est réécrite sans les noms traités.
pub(crate) fn retirer_valises_remplacees(dossier: &Path, ouverte: Option<&Path>) {
    let liste = dossier.join("a-retirer.json");
    let Some(noms) = std::fs::read(&liste)
        .ok()
        .and_then(|o| serde_json::from_slice::<Vec<String>>(&o).ok())
    else {
        return;
    };
    let mut restants = Vec::new();
    for nom in noms {
        let racine = dossier.join(&nom);
        // Un nom simple, et un dossier qui est bien une valise, même restée
        // incomplète après un envoi interrompu.
        if nom.contains(['/', '\\']) || nom.starts_with('.') || !contenu_de_valise(&racine) {
            continue;
        }
        if ouverte == Some(racine.as_path()) {
            restants.push(nom);
            continue;
        }
        match std::fs::remove_dir_all(&racine) {
            Ok(()) => tracing::info!(valise = %nom, "valise remplacée, retirée"),
            Err(e) => tracing::warn!(valise = %nom, "retrait impossible : {e}"),
        }
    }
    let _ = if restants.is_empty() {
        std::fs::remove_file(&liste)
    } else {
        std::fs::write(&liste, serde_json::to_vec(&restants).unwrap_or_default())
    };
}

/// Exécute `f` sur un fil à part, pour les commandes qui peuvent attendre un
/// ordinateur (Wi-Fi, téléchargement d'un morceau, calcul d'une playlist).
/// Une commande `async` ordinaire bloquerait l'un des quelques fils du
/// runtime : loin des ordinateurs, quelques attentes suffisaient à figer
/// toutes les autres commandes, et l'écran restait noir.
pub(crate) async fn a_part<T: Send + 'static>(
    app: tauri::AppHandle,
    f: impl FnOnce(&Etat) -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<Etat>()))
        .await
        .map_err(echec)
}

/// Les valises du dossier : chaque sous-dossier qui porte un `valise.json`.
#[tauri::command(async)]
fn valises(etat: State<Etat>) -> Result<Vec<ValiseResume>, String> {
    {
        let ouverte = verrou(&etat.valise);
        retirer_valises_remplacees(&etat.dossier, ouverte.as_ref().map(|v| v.racine.as_path()));
    }
    let mut out = Vec::new();
    let Ok(entrees) = std::fs::read_dir(&etat.dossier) else {
        return Ok(out);
    };
    for entree in entrees.flatten() {
        let racine = entree.path();
        if !est_valise(&racine) {
            continue;
        }
        let manifeste: serde_json::Value = std::fs::read(racine.join("valise.json"))
            .ok()
            .and_then(|o| serde_json::from_slice(&o).ok())
            .unwrap_or_default();
        out.push(ValiseResume {
            nom: entree.file_name().to_string_lossy().into_owned(),
            albums: manifeste["albums"].as_array().map_or(0, |a| a.len() as i64),
            cree_le: manifeste["cree_le"].as_i64(),
        });
    }
    out.sort_by_key(|v| std::cmp::Reverse(v.cree_le));
    Ok(out)
}

/// Ouvre une valise et rend ses albums, dans l'ordre de la valise.
#[tauri::command(async)]
fn ouvrir_valise(etat: State<Etat>, nom: String) -> Result<Vec<AlbumVue>, String> {
    ouvrir(&etat, &nom)
}

fn ouvrir(etat: &Etat, nom: &str) -> Result<Vec<AlbumVue>, String> {
    let source = distant::source(&etat.dossier, nom);
    let distante = source.is_some();
    if let Some(source) = &source {
        // Une version neuve du catalogue attendait qu'on le referme.
        let mut ouverte = verrou(&etat.valise);
        if ouverte.as_ref().is_some_and(|v| v.source.is_some()) {
            *ouverte = None;
        }
        drop(ouverte);
        if let Err(e) = distant::remplacer_si_neuve(&etat.dossier, source) {
            tracing::warn!(erreur = %e, "nouvelle version du catalogue pas mise en place");
        }
    }
    let racine = etat.dossier.join(nom);
    let lib = Library::open_valise(&racine.join("base.sqlite")).map_err(echec)?;

    let albums = {
        let mut stmt = lib
            .conn
            .prepare(
                "SELECT a.id, a.album, a.artiste, MIN(t.year), a.regle, COUNT(f.track_id)
                   FROM valise_album a
                   JOIN valise_fichier f ON f.album_id = a.id
                   JOIN tracks t ON t.id = f.track_id
                  GROUP BY a.id ORDER BY a.rang",
            )
            .map_err(echec)?;
        let lignes = stmt
            .query_map([], |r| {
                Ok(AlbumVue {
                    id: r.get(0)?,
                    album: r.get(1)?,
                    artiste: r.get(2)?,
                    annee: r.get(3)?,
                    regle: r.get(4)?,
                    pistes: r.get(5)?,
                })
            })
            .map_err(echec)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(echec)?;
        lignes
    };

    let fichiers = {
        let mut stmt = lib
            .conn
            .prepare(
                "SELECT t.path, f.fichier FROM tracks t JOIN valise_fichier f ON f.track_id = t.id",
            )
            .map_err(echec)?;
        let paires = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(echec)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(echec)?;
        if distante {
            distant::fichiers(
                &etat.dossier,
                &etat.cache,
                paires.into_iter().map(|(o, _)| o),
            )
        } else {
            paires
                .into_iter()
                .map(|(origine, fichier)| (PathBuf::from(origine), racine.join(fichier)))
                .collect::<HashMap<_, _>>()
        }
    };
    // Le catalogue porte toute la bibliothèque : ses gains se lisent morceau
    // par morceau, à l'arrivée (`distant::assurer`).
    let gains = fichiers
        .keys()
        .filter(|_| !distante)
        .filter_map(|p| {
            let g = lib
                .gain_lecture(p, ModeGain::Album, CIBLE_LUFS)
                .ok()
                .flatten()?;
            Some((p.clone(), g))
        })
        .collect();
    *etat.fichiers.write().unwrap_or_else(|e| e.into_inner()) = fichiers;
    *etat.gains.write().unwrap_or_else(|e| e.into_inner()) = gains;
    *verrou(&etat.valise) = Some(Valise {
        racine,
        lib,
        source,
    });
    Ok(albums)
}

/// Au lancement : rouvre la valise de la dernière session et reprend sa file
/// en pause. `None` s'il n'y a rien à reprendre.
#[tauri::command(async)]
fn reprendre(etat: State<Etat>) -> Result<Option<Reprise>, String> {
    retirer_valises_remplacees(&etat.dossier, None);
    let Some(nom) = session::valise_la_plus_recente(&etat.dossier) else {
        return Ok(None);
    };
    let albums = ouvrir(&etat, &nom)?;
    if let Err(e) = session::restaurer(&etat) {
        tracing::warn!(erreur = %e, "reprise de la session impossible");
    }
    en_cours::afficher(lecture_courante(&etat).as_ref());
    Ok(Some(Reprise { nom, albums }))
}

/// Un passage du Mac (`passage.rs`) : demandé au lancement, avant
/// [`reprendre`], et à chaque retour au premier plan. Hors du fil principal :
/// il peut attendre le Mac sur le Wi-Fi. `wifi: false` ne regarde que le
/// passage déposé au câble : au lancement, l'écran n'attend pas le Mac (loin
/// de lui, chaque adresse essayée coûte jusqu'à quelques secondes) ; celui du
/// Wi-Fi est demandé ensuite, une fois la dernière session affichée.
#[tauri::command]
async fn recevoir_passage(
    app: tauri::AppHandle,
    wifi: Option<bool>,
) -> Result<Option<passage::Recu>, String> {
    a_part(app, move |etat| recevoir_passage_bloquant(etat, wifi))
        .await
        .and_then(|r| r)
}

fn recevoir_passage_bloquant(
    etat: &Etat,
    wifi: Option<bool>,
) -> Result<Option<passage::Recu>, String> {
    let recu = passage::recevoir(etat, wifi.unwrap_or(true))?;
    if recu.is_some() {
        en_cours::afficher(lecture_courante(etat).as_ref());
    }
    Ok(recu)
}

/// Le nom du Mac appairé s'il répond sur le Wi-Fi (`wifi.rs`) : le bouton
/// « Sur le Mac » ne se montre qu'alors.
#[tauri::command]
async fn mac_wifi(app: tauri::AppHandle) -> Option<String> {
    a_part(app, mac_wifi_bloquant).await.ok().flatten()
}

fn mac_wifi_bloquant(etat: &Etat) -> Option<String> {
    wifi::joindre(etat).map(|(_, bonjour)| bonjour.mac)
}

/// Prend la valise que le Mac tient prête, s'il y en a une (`synchro.rs`) :
/// rend tout de suite, la suite se sonde par [`synchro_etat`].
#[tauri::command]
fn synchro_lancer(app: tauri::AppHandle) -> bool {
    synchro::lancer(&app)
}

#[tauri::command]
fn synchro_etat(etat: State<Etat>) -> synchro::EtatSynchro {
    verrou(&etat.synchro).clone()
}

/// Les catalogues des ordinateurs présents sur le téléphone, un par ordinateur.
#[tauri::command(async)]
fn bibliotheque(etat: State<Etat>) -> Vec<distant::Resume> {
    distant::resumes(&etat.dossier)
}

/// Met à jour le catalogue s'il a changé sur le Mac (`distant.rs`) : rend
/// tout de suite, la suite se sonde par [`bibliotheque_etat`].
#[tauri::command]
fn bibliotheque_lancer(app: tauri::AppHandle) -> bool {
    distant::lancer(&app)
}

#[tauri::command]
fn bibliotheque_etat(etat: State<Etat>) -> distant::EtatDistant {
    verrou(&etat.distant).clone()
}

/// Rend la lecture au Mac par le Wi-Fi.
#[tauri::command]
async fn rendre_au_mac(app: tauri::AppHandle) -> Result<wifi::Rendu, String> {
    a_part(app, rendre_au_mac_bloquant).await.and_then(|r| r)
}

fn rendre_au_mac_bloquant(etat: &Etat) -> Result<wifi::Rendu, String> {
    wifi::rendre(etat)
}

/// Les pistes d'un album de la valise, dans l'ordre du disque (les fichiers
/// sont numérotés à l'export).
fn pistes_album(lib: &Library, album_id: &str) -> rusqlite::Result<Vec<(PisteVue, PathBuf)>> {
    let mut stmt = lib.conn.prepare(
        "SELECT t.id, COALESCE(t.title, f.fichier), t.artist, t.duration_ms, t.path
           FROM valise_fichier f JOIN tracks t ON t.id = f.track_id
          WHERE f.album_id = ?1 ORDER BY f.fichier",
    )?;
    let lignes = stmt
        .query_map(params![album_id], |r| {
            Ok((
                PisteVue {
                    id: r.get(0)?,
                    titre: r.get(1)?,
                    artiste: r.get(2)?,
                    duree_ms: r.get(3)?,
                },
                PathBuf::from(r.get::<_, String>(4)?),
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(sans_copies(lignes))
}

/// Un album rangé deux fois sur l'ordinateur (dans son dossier et dans
/// « Compilations », par exemple) arrive en un seul album du catalogue, chaque
/// morceau deux fois. On garde la première copie : même titre, même artiste,
/// durée à deux secondes près.
fn sans_copies(pistes: Vec<(PisteVue, PathBuf)>) -> Vec<(PisteVue, PathBuf)> {
    let norme = |s: &Option<String>| s.as_deref().unwrap_or("").trim().to_lowercase();
    let mut gardees: Vec<(PisteVue, PathBuf)> = Vec::with_capacity(pistes.len());
    for (p, chemin) in pistes {
        let copie = gardees.iter().any(|(g, _)| {
            g.titre.trim().to_lowercase() == p.titre.trim().to_lowercase()
                && norme(&g.artiste) == norme(&p.artiste)
                && match (g.duree_ms, p.duree_ms) {
                    (Some(a), Some(b)) => (a - b).abs() < 2000,
                    (a, b) => a.is_none() && b.is_none(),
                }
        });
        if !copie {
            gardees.push((p, chemin));
        }
    }
    gardees
}

#[tauri::command(async)]
fn pistes(etat: State<Etat>, album_id: String) -> Result<Vec<PisteVue>, String> {
    let valise = verrou(&etat.valise);
    let v = valise.as_ref().ok_or("aucune valise ouverte")?;
    Ok(pistes_album(&v.lib, &album_id)
        .map_err(echec)?
        .into_iter()
        .map(|(p, _)| p)
        .collect())
}

/// Ouvre la sortie audio au premier besoin, résolveur et gain branchés.
pub(crate) fn lecteur(etat: &Etat) -> Result<MutexGuard<'_, Option<Player>>, String> {
    let mut garde = verrou(&etat.player);
    if garde.is_none() {
        let mut player = Player::new().map_err(echec)?;
        let fichiers = etat.fichiers.clone();
        player.set_resolveur(move |p| {
            fichiers
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .get(p)
                .cloned()
                .unwrap_or_else(|| p.to_path_buf())
        });
        let gains = etat.gains.clone();
        player.set_gain_resolveur(move |p| {
            gains
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .get(p)
                .copied()
                .unwrap_or(1.0)
        });
        *garde = Some(player);
    }
    Ok(garde)
}

/// Gain de normalisation (album, comme le bureau par défaut) — 1.0 si la
/// piste n'a pas été mesurée sur le Mac.
pub(crate) fn gain_pour(etat: &Etat, chemin: &Path) -> f32 {
    etat.gains
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .get(chemin)
        .copied()
        .unwrap_or(1.0)
}

/// Les chemins d'origine des pistes d'un album, dans l'ordre du disque.
fn chemins_album(etat: &Etat, album_id: &str) -> Result<Vec<PathBuf>, String> {
    let valise = verrou(&etat.valise);
    let v = valise.as_ref().ok_or("aucune valise ouverte")?;
    let file: Vec<PathBuf> = pistes_album(&v.lib, album_id)
        .map_err(echec)?
        .into_iter()
        .map(|(_, p)| p)
        .collect();
    if file.is_empty() {
        return Err("album vide".into());
    }
    Ok(file)
}

/// Joue l'album `album_id` à partir de la piste de rang `rang`. Hors du fil
/// principal : dans le catalogue, la piste est d'abord téléchargée.
#[tauri::command]
async fn jouer(app: tauri::AppHandle, album_id: String, rang: usize) -> Result<(), String> {
    a_part(app, move |etat| jouer_bloquant(etat, album_id, rang))
        .await
        .and_then(|r| r)
}

fn jouer_bloquant(etat: &Etat, album_id: String, rang: usize) -> Result<(), String> {
    let file = chemins_album(etat, &album_id)?;
    let rang = rang.min(file.len() - 1);
    if distant::ouvert(etat) {
        distant::assurer(etat, &file[rang])?;
    }
    let mut garde = lecteur(etat)?;
    let player = garde.as_mut().expect("ouvert par `lecteur`");
    player.play_depuis(&file, rang).map_err(echec)
}

/// Transport, commun à l'interface et aux commandes à distance (écran
/// verrouillé, centre de contrôle, AirPods — voir `en_cours`).
pub(crate) enum Geste {
    /// `None` bascule ; `Some(true)` met en pause, `Some(false)` relance.
    Pause(Option<bool>),
    Suivante,
    Precedente,
    AllerA(Duration),
}

pub(crate) fn transport(etat: &Etat, geste: Geste) -> Result<(), String> {
    let mut garde = verrou(&etat.player);
    let Some(player) = garde.as_mut() else {
        return Ok(());
    };
    match geste {
        Geste::Pause(voulu) => {
            if voulu.unwrap_or(!player.is_paused()) {
                player.pause();
            } else {
                player.resume();
            }
        }
        Geste::Suivante => player.skip(),
        Geste::Precedente => player.previous().map_err(echec)?,
        Geste::AllerA(position) => player.seek(position).map_err(echec)?,
    }
    drop(garde);
    // Le geste se voit tout de suite sur l'écran verrouillé, sans attendre
    // le battement suivant.
    en_cours::afficher(lecture_courante(etat).as_ref());
    Ok(())
}

#[tauri::command(async)]
fn basculer_pause(etat: State<Etat>) -> Result<(), String> {
    transport(&etat, Geste::Pause(None))
}

#[tauri::command(async)]
fn suivante(etat: State<Etat>) -> Result<(), String> {
    transport(&etat, Geste::Suivante)
}

#[tauri::command]
async fn precedente(app: tauri::AppHandle) -> Result<(), String> {
    a_part(app, precedente_bloquant).await.and_then(|r| r)
}

fn precedente_bloquant(etat: &Etat) -> Result<(), String> {
    // Dans le catalogue, la piste d'avant a pu quitter le cache.
    if distant::ouvert(etat) {
        let avant = verrou(&etat.player).as_ref().and_then(|p| {
            let i = p.rang_courant()?;
            p.queue().get(i.checked_sub(1)?).cloned()
        });
        if let Some(origine) = avant {
            distant::assurer(etat, &origine)?;
        }
    }
    transport(etat, Geste::Precedente)
}

#[tauri::command(async)]
fn aller_a(etat: State<Etat>, position_ms: u64) -> Result<(), String> {
    transport(&etat, Geste::AllerA(Duration::from_millis(position_ms)))
}

/// Bascule la lecture aléatoire : ce qui n'est pas encore confié à la sortie
/// est mélangé, et l'ordre d'avant revient quand on la coupe. Rend le nouvel
/// état. Retenu avec la session, comme sur le bureau.
#[tauri::command(async)]
fn basculer_alea(etat: State<Etat>) -> bool {
    let mut garde = verrou(&etat.player);
    let Some(player) = garde.as_mut() else {
        return false;
    };
    let actif = !player.alea();
    player.set_alea(actif);
    actif
}

/// Passe à la répétition suivante : aucune, toute la file, le morceau. Rend
/// son nom (`Repetition::nom`).
#[tauri::command(async)]
fn changer_repetition(etat: State<Etat>) -> &'static str {
    let mut garde = verrou(&etat.player);
    let Some(player) = garde.as_mut() else {
        return Repetition::Aucune.nom();
    };
    let suivante = repetition_suivante(player.repetition());
    player.set_repetition(suivante);
    suivante.nom()
}

fn repetition_suivante(r: Repetition) -> Repetition {
    match r {
        Repetition::Aucune => Repetition::Toutes,
        Repetition::Toutes => Repetition::Une,
        Repetition::Une => Repetition::Aucune,
    }
}

/// Met l'album à la suite de la file — ou le lance si rien ne joue.
#[tauri::command]
async fn ajouter_album(app: tauri::AppHandle, album_id: String) -> Result<(), String> {
    a_part(app, move |etat| ajouter_album_bloquant(etat, album_id))
        .await
        .and_then(|r| r)
}

fn ajouter_album_bloquant(etat: &Etat, album_id: String) -> Result<(), String> {
    let album = chemins_album(etat, &album_id)?;
    let rien = verrou(&etat.player)
        .as_ref()
        .is_none_or(|p| p.is_finished() || p.rang_courant().is_none());
    if rien && distant::ouvert(etat) {
        distant::assurer(etat, &album[0])?;
    }
    let mut garde = lecteur(etat)?;
    let player = garde.as_mut().expect("ouvert par `lecteur`");
    if player.is_finished() || player.rang_courant().is_none() {
        return player.play(&album).map_err(echec);
    }
    // `set_queue` garde la piste en cours et ce qui est déjà confié à la
    // sortie : la file commence par les mêmes pistes, rien n'est coupé.
    let file: Vec<PathBuf> = player.queue().iter().cloned().chain(album).collect();
    player.set_queue(&file).map_err(echec)
}

/// La file du lecteur, avec ce qu'il faut pour l'afficher.
#[tauri::command(async)]
fn file_lecture(etat: State<Etat>) -> Result<FileVue, String> {
    let (file, rang, retirable) = {
        let garde = verrou(&etat.player);
        let Some(p) = garde.as_ref() else {
            return Ok(FileVue {
                pistes: Vec::new(),
                rang: None,
                retirable: 0,
            });
        };
        let rang = if p.is_finished() {
            None
        } else {
            p.rang_courant()
        };
        (p.queue().to_vec(), rang, p.verrou())
    };
    let valise = verrou(&etat.valise);
    let v = valise.as_ref().ok_or("aucune valise ouverte")?;
    let mut stmt = v
        .lib
        .conn
        .prepare(
            "SELECT t.title, t.artist, t.duration_ms, f.album_id
               FROM tracks t LEFT JOIN valise_fichier f ON f.track_id = t.id
              WHERE t.path = ?1",
        )
        .map_err(echec)?;
    let pistes = file
        .iter()
        .map(|chemin| {
            stmt.query_row(params![chemin.to_string_lossy()], |r| {
                Ok(PisteFile {
                    titre: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    artiste: r.get(1)?,
                    duree_ms: r.get(2)?,
                    album_id: r.get(3)?,
                })
            })
            .unwrap_or_else(|_| PisteFile {
                titre: chemin
                    .file_stem()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                artiste: None,
                duree_ms: None,
                album_id: None,
            })
        })
        .collect();
    Ok(FileVue {
        pistes,
        rang,
        retirable,
    })
}

/// Saute à la piste de rang `rang` de la file.
#[tauri::command]
async fn sauter_a(app: tauri::AppHandle, rang: usize) -> Result<(), String> {
    a_part(app, move |etat| sauter_a_bloquant(etat, rang))
        .await
        .and_then(|r| r)
}

fn sauter_a_bloquant(etat: &Etat, rang: usize) -> Result<(), String> {
    if distant::ouvert(etat) {
        let cible = verrou(&etat.player)
            .as_ref()
            .and_then(|p| p.queue().get(rang).cloned());
        if let Some(origine) = cible {
            distant::assurer(etat, &origine)?;
        }
    }
    let mut garde = verrou(&etat.player);
    let Some(player) = garde.as_mut() else {
        return Ok(());
    };
    player.jump_to(rang).map_err(echec)
}

/// Retire de la file la piste de rang `rang`, si elle n'est pas déjà confiée
/// à la sortie (la piste en cours et celle préchargée ne se retirent pas).
#[tauri::command(async)]
fn retirer_de_la_file(etat: State<Etat>, rang: usize) -> Result<(), String> {
    let mut garde = verrou(&etat.player);
    let Some(player) = garde.as_mut() else {
        return Ok(());
    };
    if rang < player.verrou() || rang >= player.queue().len() {
        return Err("cette piste ne peut plus être retirée".into());
    }
    let mut file = player.queue().to_vec();
    file.remove(rang);
    player.set_queue(&file).map_err(echec)
}

/// Ce qui joue, avec ses métadonnées ; `None` si rien ne joue.
pub(crate) fn lecture_courante(etat: &Etat) -> Option<EtatLecture> {
    let (chemin, rang, position, duree, pause, alea, repetition) = {
        let garde = verrou(&etat.player);
        let player = garde.as_ref()?;
        if player.is_finished() {
            return None;
        }
        (
            player.current()?.to_path_buf(),
            player.rang_courant()?,
            player.position(),
            player.duree_courante(),
            player.is_paused(),
            player.alea(),
            player.repetition().nom(),
        )
    };
    let valise = verrou(&etat.valise);
    let v = valise.as_ref()?;
    let (titre, artiste, album, album_id, pochette, piste_id) = v
        .lib
        .conn
        .query_row(
            "SELECT t.title, t.artist, t.album, f.album_id, a.pochette, t.id
               FROM tracks t LEFT JOIN valise_fichier f ON f.track_id = t.id
                             LEFT JOIN valise_album a ON a.id = f.album_id
              WHERE t.path = ?1",
            params![chemin.to_string_lossy()],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get(5)?,
                ))
            },
        )
        .ok()?;
    let pochette = pochette.map(|rel| v.racine.join(rel));
    Some(EtatLecture {
        titre,
        artiste,
        album,
        album_id,
        piste_id,
        rang,
        position_ms: position.as_millis() as u64,
        duree_ms: duree.map(|d| d.as_millis() as u64),
        pause,
        alea,
        repetition,
        pochette,
    })
}

/// Sondé par l'écran deux fois par seconde. `jouer`, `sauter_a`… tiennent le
/// verrou du lecteur le temps d'ouvrir le fichier (et, dans le catalogue, de
/// le recevoir) : on rend alors le dernier état connu au lieu d'attendre.
#[tauri::command(async)]
fn etat_lecture(etat: State<Etat>) -> Option<EtatLecture> {
    if lecteur_occupe(&etat) {
        return verrou(&etat.lecture).clone();
    }
    let l = lecture_courante(&etat);
    *verrou(&etat.lecture) = l.clone();
    l
}

/// Le verrou du lecteur est-il tenu ailleurs en ce moment ?
fn lecteur_occupe(etat: &Etat) -> bool {
    matches!(
        etat.player.try_lock(),
        Err(std::sync::TryLockError::WouldBlock)
    )
}

/// Mémoire d'écoute, au même seuil que le bureau ([`SuiviEcoute`]) : une
/// écoute est notée dans la base de la valise (chemin d'origine), puis
/// `journal.json` est réécrit pour que le Mac la reprenne
/// (`rusty-music valise importer`).
fn suivre_ecoute(etat: &Etat, s: &mut SuiviEcoute) {
    let ecoule = s.battement();
    let (courant, en_pause, position) = {
        let garde = verrou(&etat.player);
        match garde.as_ref() {
            Some(p) if !p.is_finished() => (
                p.current().map(Path::to_path_buf),
                p.is_paused(),
                p.position(),
            ),
            _ => (None, false, Duration::ZERO),
        }
    };
    let valise = verrou(&etat.valise);
    let Some(v) = valise.as_ref() else {
        return;
    };
    let ecoute = s.avancer(courant, en_pause, position, ecoule, |c| {
        v.lib
            .pistes_par_chemins(&[c.to_string_lossy().into_owned()])
            .ok()
            .and_then(|t| t.first().and_then(|t| t.duration_ms))
    });
    if let Some(chemin) = ecoute {
        let note = v
            .lib
            .noter_ecoute(&chemin.to_string_lossy())
            .and_then(|()| valise::ecrire_journal(&v.lib, &v.racine));
        if let Err(e) = note {
            tracing::warn!(erreur = %e, "écoute non enregistrée");
        }
    }
}

/// Précharge la piste suivante — version courte de `precharger_suivante` du
/// bureau : le verrou du lecteur n'est pas tenu pendant l'ouverture du
/// fichier.
fn precharger_suivante(etat: &Etat) {
    let Ok(_seul) = etat.precharge.try_lock() else {
        return;
    };
    let a_charger = {
        let mut garde = verrou(&etat.player);
        let Some(player) = garde.as_mut() else {
            return;
        };
        // Dans le catalogue, la suivante attend d'être téléchargée
        // (`distant::precharger`) : `a_precharger` l'enjamberait sinon.
        let suivante = player
            .prochaine()
            .and_then(|rang| player.queue().get(rang).cloned());
        if let Some(origine) = suivante {
            let fichier = etat
                .fichiers
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .get(&origine)
                .cloned();
            if fichier.is_some_and(|f| !f.is_file()) {
                return;
            }
        }
        let epoque = player.epoque();
        player.a_precharger().map(|(rang, piste)| {
            let original = player
                .queue()
                .get(rang)
                .cloned()
                .unwrap_or_else(|| piste.clone());
            (epoque, rang, piste, original)
        })
    };
    let Some((epoque, rang, piste, original)) = a_charger else {
        return;
    };
    let gain = gain_pour(etat, &original);
    match rusty_music_player::ouvrir(&piste, gain) {
        Ok(source) => {
            if let Some(player) = verrou(&etat.player).as_mut() {
                player.charger_precharge_si(epoque, rang, source);
            }
        }
        Err(e) => {
            tracing::warn!(error = %e, "préparation de la piste suivante impossible");
            if let Some(player) = verrou(&etat.player).as_mut() {
                if player.epoque() == epoque {
                    player.signaler_echec(rang, &e.to_string());
                }
            }
        }
    }
}

/// Le dossier des valises : `$RUSTY_VALISES` s'il est posé, sinon le dossier
/// Documents de l'app (sur iOS, celui que le Finder montre).
fn dossier_valises(app: &tauri::App) -> PathBuf {
    if let Some(d) = std::env::var_os("RUSTY_VALISES") {
        return PathBuf::from(d);
    }
    app.path()
        .document_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))
                .add_directive("symphonia=warn".parse().expect("directive valide")),
        )
        .without_time()
        .init();

    session_audio::configurer();

    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(pochettes::PROTOCOLE, pochettes::servir)
        .setup(|app| {
            let dossier = dossier_valises(app);
            tracing::info!(dossier = %dossier.display(), "dossier des valises");
            // Avant d'ouvrir quoi que ce soit : le Mac relance l'app pour vider
            // les anciennes valises, et attend la place libre.
            retirer_valises_remplacees(&dossier, None);
            ecrire_place(&dossier);
            let cache = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| dossier.join(".cache"))
                .join("morceaux");
            app.manage(Etat {
                dossier,
                valise: Mutex::new(None),
                player: Mutex::new(None),
                fichiers: Arc::new(RwLock::new(HashMap::new())),
                gains: Arc::new(RwLock::new(HashMap::new())),
                precharge: Mutex::new(()),
                adresse_mac: Mutex::default(),
                dernier_passage: Mutex::new(0),
                synchro: Mutex::new(synchro::EtatSynchro::default()),
                cache,
                distant: Mutex::new(distant::EtatDistant::default()),
                telechargements: Mutex::new(HashSet::new()),
                lecture: Mutex::new(None),
            });
            // Les morceaux de la bibliothèque distante qui suivent dans la
            // file, sur leur propre fil : un téléchargement ne doit pas
            // retenir l'enchaînement ni la mémoire d'écoute.
            let pour_le_fil = app.handle().clone();
            std::thread::spawn(move || loop {
                let etat = pour_le_fil.state::<Etat>();
                let pause = if distant::precharger(&etat) { 1 } else { 10 };
                std::thread::sleep(Duration::from_secs(pause));
            });
            // Le préchargement tourne côté natif : les minuteries JS d'une
            // webview en arrière-plan sont suspendues, et l'enchaînement des
            // pistes avec elles (même piège que sur le bureau).
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut affiche = en_cours::Suivi::default();
                let mut ecoute = SuiviEcoute::nouveau();
                let mut memo = session::Memo::default();
                let mut tour = 0u32;
                loop {
                    tour = tour.wrapping_add(1);
                    std::thread::sleep(Duration::from_millis(250));
                    let etat = handle.state::<Etat>();
                    precharger_suivante(&etat);
                    suivre_ecoute(&etat, &mut ecoute);
                    let lecture = lecture_courante(&etat);
                    affiche.battement(lecture.as_ref());
                    *verrou(&etat.lecture) = lecture;
                    // Session toutes les cinq secondes, comme le bureau : iOS
                    // peut fermer l'app suspendue sans prévenir.
                    if tour.is_multiple_of(20) {
                        if let Err(e) = session::sauvegarder(&etat, &mut memo) {
                            tracing::warn!(erreur = %e, "sauvegarde de la session impossible");
                        }
                    }
                }
            });
            en_cours::brancher_commandes(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            valises,
            ouvrir_valise,
            pistes,
            reprendre,
            recevoir_passage,
            mac_wifi,
            rendre_au_mac,
            synchro_lancer,
            synchro_etat,
            bibliotheque,
            bibliotheque_lancer,
            bibliotheque_etat,
            jouer,
            ajouter_album,
            file_lecture,
            sauter_a,
            retirer_de_la_file,
            basculer_pause,
            suivante,
            precedente,
            aller_a,
            basculer_alea,
            changer_repetition,
            etat_lecture,
            selections::selections,
            selections::pistes_playlist,
            selections::jouer_playlist,
            selections::jouer_esprit,
        ])
        .run(tauri::generate_context!())
        .expect("échec du lancement de l'application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_retrait_prend_aussi_les_valises_incompletes() {
        let dossier = std::env::temp_dir().join(format!("rusty-retrait-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dossier);
        let creer = |rel: &str| {
            let p = dossier.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        };
        creer("entiere/valise.json");
        creer("incomplete/audio/a/1.mp3");
        creer("gardee/valise.json");
        creer("ouverte/valise.json");
        creer("appairages/mac.json");
        creer(".bibliotheque/valise.json");
        std::fs::write(
            dossier.join("a-retirer.json"),
            r#"["entiere","incomplete","ouverte","appairages",".bibliotheque","../ailleurs"]"#,
        )
        .unwrap();

        retirer_valises_remplacees(&dossier, Some(&dossier.join("ouverte")));
        for (nom, reste) in [
            ("entiere", false),
            ("incomplete", false),
            ("gardee", true),
            ("ouverte", true),
            ("appairages", true),
            (".bibliotheque", true),
        ] {
            assert_eq!(dossier.join(nom).exists(), reste, "{nom}");
        }
        // La valise ouverte part au lancement suivant.
        retirer_valises_remplacees(&dossier, None);
        assert!(!dossier.join("ouverte").exists());
        assert!(!dossier.join("a-retirer.json").exists());

        ecrire_place(&dossier);
        let place: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dossier.join("place.json")).unwrap()).unwrap();
        assert!(place["libre"].as_u64().unwrap() > 0);
        assert!(place["le"].as_u64().unwrap() > 0);
        std::fs::remove_dir_all(&dossier).unwrap();
    }

    #[test]
    fn la_repetition_fait_le_tour_des_trois_modes() {
        let mut r = Repetition::Aucune;
        let mut vus = Vec::new();
        for _ in 0..3 {
            r = repetition_suivante(r);
            vus.push(r.nom());
        }
        assert_eq!(vus, ["toutes", "une", "aucune"]);
    }

    #[test]
    fn la_copie_d_un_album_range_deux_fois_est_laissee() {
        let piste = |titre: &str, duree: i64, dossier: &str| {
            (
                PisteVue {
                    id: 0,
                    titre: titre.into(),
                    artiste: Some("Propellerheads".into()),
                    duree_ms: Some(duree),
                },
                PathBuf::from(format!("/{dossier}/{titre}.mp3")),
            )
        };
        let pistes = vec![
            piste("Take California", 450_000, "a"),
            piste("Take California", 450_900, "b"),
            piste("Echo and Bounce", 300_000, "a"),
            piste("Echo and Bounce", 300_400, "b"),
            // Même titre, autre durée : une autre version, gardée.
            piste("Take California", 240_000, "b"),
        ];
        let gardees: Vec<String> = sans_copies(pistes)
            .into_iter()
            .map(|(_, c)| c.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            gardees,
            [
                "/a/Take California.mp3",
                "/a/Echo and Bounce.mp3",
                "/b/Take California.mp3"
            ]
        );
    }
}
