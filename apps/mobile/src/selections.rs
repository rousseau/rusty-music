// SPDX-License-Identifier: GPL-3.0-or-later
//! Les playlists et les rangées d'accueil d'un ordinateur
//! (`rusty_music_valise::selections`), rapportées au catalogue ouvert :
//! chaque chemin d'origine y devient un album ou un morceau du catalogue, et
//! ce que le catalogue ne porte pas (pas encore, ou plus) est laissé de côté.
//! Le fichier arrive avec le catalogue (`distant::prendre_selections`) et
//! reste lisible hors de portée du Mac.
//!
//! Les playlists « dans l'esprit de » un morceau, un album ou un artiste
//! (`jouer_esprit`), elles, se demandent à l'ordinateur au moment même : le
//! graphe des voisins CLAP n'existe que là.

use std::collections::HashSet;
use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};
use rusty_music_core::Library;
use rusty_music_valise::selections::{DemandeEsprit, Depart, Playlist, Selections};
use serde::Serialize;
use tauri::State;

use crate::{a_part, distant, echec, gain_pour, lecteur, verrou, wifi, Etat};

/// Pochettes de la mosaïque d'une playlist.
const MOSAIQUE: usize = 4;

/// Longueur d'une playlist « dans l'esprit de », comme le ✦ du bureau.
const ESPRIT_PISTES: usize = 20;

#[derive(Serialize)]
pub(crate) struct SelectionsVue {
    rangees: Vec<RangeeVue>,
    playlists: Vec<PlaylistVue>,
}

#[derive(Serialize)]
struct RangeeVue {
    id: String,
    titre: String,
    raison: String,
    /// Identifiants d'albums du catalogue.
    albums: Vec<String>,
}

#[derive(Serialize)]
struct PlaylistVue {
    id: i64,
    nom: String,
    origine: Option<String>,
    pistes: usize,
    duree_ms: i64,
    /// Les premiers albums distincts, pour la mosaïque.
    albums: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct PistePlaylist {
    /// Identifiant du morceau dans le catalogue, comme `EtatLecture::piste_id`.
    id: i64,
    titre: String,
    artiste: Option<String>,
    album_id: String,
    duree_ms: Option<i64>,
}

/// Une piste du catalogue, retrouvée par son chemin d'origine.
struct Trouvee {
    chemin: PathBuf,
    vue: PistePlaylist,
}

fn trouver(lib: &Library, chemin: &str) -> rusqlite::Result<Option<Trouvee>> {
    lib.conn
        .query_row(
            "SELECT COALESCE(t.title, f.fichier), t.artist, f.album_id, t.duration_ms, t.id
               FROM tracks t JOIN valise_fichier f ON f.track_id = t.id
              WHERE t.path = ?1",
            params![chemin],
            |r| {
                Ok(Trouvee {
                    chemin: PathBuf::from(chemin),
                    vue: PistePlaylist {
                        titre: r.get(0)?,
                        artiste: r.get(1)?,
                        album_id: r.get(2)?,
                        duree_ms: r.get(3)?,
                        id: r.get(4)?,
                    },
                })
            },
        )
        .optional()
}

/// Les sélections du catalogue ouvert ; rien pour une valise de l'iPhone ou
/// un ordinateur qui n'en a pas encore envoyé.
fn lire(etat: &Etat) -> Option<Selections> {
    let valise = verrou(&etat.valise);
    let source = valise.as_ref()?.source.as_ref()?;
    let octets = std::fs::read(distant::chemin_selections(&etat.dossier, source)).ok()?;
    serde_json::from_slice(&octets).ok()
}

fn pistes_presentes(lib: &Library, p: &Playlist) -> Result<Vec<Trouvee>, String> {
    let mut v = Vec::new();
    for chemin in &p.pistes {
        if let Some(t) = trouver(lib, chemin).map_err(echec)? {
            v.push(t);
        }
    }
    Ok(v)
}

/// Les pistes présentes de la playlist `id`.
fn playlist(etat: &Etat, id: i64) -> Result<Vec<Trouvee>, String> {
    let s = lire(etat).ok_or("pas de playlists pour cette bibliothèque")?;
    let p = s
        .playlists
        .iter()
        .find(|p| p.id == id)
        .ok_or("playlist inconnue")?;
    let valise = verrou(&etat.valise);
    let v = valise.as_ref().ok_or("aucune valise ouverte")?;
    pistes_presentes(&v.lib, p)
}

#[tauri::command(async)]
pub(crate) fn selections(etat: State<Etat>) -> Result<SelectionsVue, String> {
    let Some(s) = lire(&etat) else {
        return Ok(SelectionsVue {
            rangees: Vec::new(),
            playlists: Vec::new(),
        });
    };
    let valise = verrou(&etat.valise);
    let v = valise.as_ref().ok_or("aucune valise ouverte")?;

    let mut rangees = Vec::new();
    for r in s.rangees {
        let mut albums = Vec::new();
        for chemin in &r.albums {
            if let Some(t) = trouver(&v.lib, chemin).map_err(echec)? {
                if !albums.contains(&t.vue.album_id) {
                    albums.push(t.vue.album_id);
                }
            }
        }
        if !albums.is_empty() {
            rangees.push(RangeeVue {
                id: r.id,
                titre: r.titre,
                raison: r.raison,
                albums,
            });
        }
    }

    let mut playlists = Vec::new();
    for p in &s.playlists {
        let pistes = pistes_presentes(&v.lib, p)?;
        if pistes.is_empty() {
            continue;
        }
        let mut vus = HashSet::new();
        let albums = pistes
            .iter()
            .map(|t| t.vue.album_id.clone())
            .filter(|a| vus.insert(a.clone()))
            .take(MOSAIQUE)
            .collect();
        playlists.push(PlaylistVue {
            id: p.id,
            nom: p.nom.clone(),
            origine: p.origine.clone(),
            pistes: pistes.len(),
            duree_ms: pistes.iter().filter_map(|t| t.vue.duree_ms).sum(),
            albums,
        });
    }
    Ok(SelectionsVue { rangees, playlists })
}

#[tauri::command(async)]
pub(crate) fn pistes_playlist(etat: State<Etat>, id: i64) -> Result<Vec<PistePlaylist>, String> {
    Ok(playlist(&etat, id)?.into_iter().map(|t| t.vue).collect())
}

/// Joue la playlist `id` à partir de sa piste de rang `rang` : comme un
/// album, la piste est d'abord téléchargée, les suivantes en avance.
#[tauri::command]
pub(crate) async fn jouer_playlist(
    app: tauri::AppHandle,
    id: i64,
    rang: usize,
) -> Result<(), String> {
    a_part(app, move |etat| jouer_playlist_bloquant(etat, id, rang))
        .await
        .and_then(|r| r)
}

fn jouer_playlist_bloquant(etat: &Etat, id: i64, rang: usize) -> Result<(), String> {
    let file: Vec<PathBuf> = playlist(etat, id)?.into_iter().map(|t| t.chemin).collect();
    if file.is_empty() {
        return Err("playlist vide".into());
    }
    let rang = rang.min(file.len() - 1);
    distant::assurer(etat, &file[rang])?;
    let mut garde = lecteur(etat)?;
    let player = garde.as_mut().expect("ouvert par `lecteur`");
    player.play_depuis(&file, rang).map_err(echec)
}

#[derive(Serialize)]
pub(crate) struct EspritVue {
    nom: String,
    /// Pistes jouées : celles que le catalogue porte.
    pistes: usize,
}

/// Le chemin d'origine d'un morceau de l'album `album_id`.
fn un_morceau_de(etat: &Etat, album_id: &str) -> Result<String, String> {
    let valise = verrou(&etat.valise);
    let v = valise.as_ref().ok_or("aucune valise ouverte")?;
    v.lib
        .conn
        .query_row(
            "SELECT t.path FROM tracks t JOIN valise_fichier f ON f.track_id = t.id
              WHERE f.album_id = ?1 ORDER BY COALESCE(t.disc_no, 1), t.track_no LIMIT 1",
            params![album_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(echec)?
        .ok_or_else(|| "album vide".into())
}

/// Demande à l'ordinateur du catalogue ouvert une playlist « dans l'esprit
/// de » l'album `album_id` ou de son artiste, ou, sans album, du morceau en
/// cours ; la joue. Dans l'esprit du morceau en cours, celui-ci continue sans
/// coupure et la playlist le suit, comme le ✦ du bureau.
#[tauri::command]
pub(crate) async fn jouer_esprit(
    app: tauri::AppHandle,
    depart: Depart,
    album_id: Option<String>,
) -> Result<EspritVue, String> {
    a_part(app, move |etat| {
        jouer_esprit_bloquant(etat, depart, album_id)
    })
    .await
    .and_then(|r| r)
}

fn jouer_esprit_bloquant(
    etat: &Etat,
    depart: Depart,
    album_id: Option<String>,
) -> Result<EspritVue, String> {
    let source = verrou(&etat.valise)
        .as_ref()
        .and_then(|v| v.source.clone())
        .ok_or("seul le catalogue d'un ordinateur sait faire ces playlists")?;
    let chemin = match &album_id {
        Some(a) => un_morceau_de(etat, a)?,
        None => verrou(&etat.player)
            .as_ref()
            .and_then(|p| p.current().map(|c| c.to_string_lossy().into_owned()))
            .ok_or("rien n'est en lecture")?,
    };
    let (client, _) = wifi::joindre_avec(etat, &source.appairage)
        .ok_or("l'ordinateur ne répond pas sur ce réseau")?;
    let graine = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(1, |d| d.as_nanos() as u64);
    let esprit = client
        .esprit(&DemandeEsprit {
            depart,
            chemin,
            pistes: ESPRIT_PISTES,
            graine,
        })
        .map_err(|e| {
            tracing::warn!(erreur = %e, "playlist « dans l'esprit de » refusée");
            echec(e)
        })?
        .ok_or("l'ordinateur ne sait pas encore faire ces playlists : mettre Rusty Music à jour")?;

    let file: Vec<PathBuf> = {
        let fichiers = etat.fichiers.read().unwrap_or_else(|e| e.into_inner());
        esprit
            .pistes
            .iter()
            .map(PathBuf::from)
            .filter(|p| fichiers.contains_key(p))
            .collect()
    };
    if file.is_empty() {
        return Err("aucun morceau de cette playlist dans le catalogue".into());
    }

    // La tête est le morceau en cours : le rouvrir à l'identique et brancher
    // la playlist derrière, sans couper le son.
    let courant = verrou(&etat.player)
        .as_ref()
        .and_then(|p| p.current().map(PathBuf::from));
    if courant.as_ref() == file.first() {
        let fichier = distant::assurer(etat, &file[0])?;
        let source =
            rusty_music_player::ouvrir(&fichier, gain_pour(etat, &file[0])).map_err(echec)?;
        let mut garde = lecteur(etat)?;
        let player = garde.as_mut().expect("ouvert par `lecteur`");
        player.rebrancher_file(&file, source).map_err(echec)?;
    } else {
        distant::assurer(etat, &file[0])?;
        let mut garde = lecteur(etat)?;
        let player = garde.as_mut().expect("ouvert par `lecteur`");
        player.play_depuis(&file, 0).map_err(echec)?;
    }
    Ok(EspritVue {
        nom: esprit.nom,
        pistes: file.len(),
    })
}
