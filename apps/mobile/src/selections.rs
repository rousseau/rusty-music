// SPDX-License-Identifier: GPL-3.0-or-later
//! Les playlists et les rangées d'accueil d'un ordinateur
//! (`rusty_music_valise::selections`), rapportées au catalogue ouvert :
//! chaque chemin d'origine y devient un album ou un morceau du catalogue, et
//! ce que le catalogue ne porte pas (pas encore, ou plus) est laissé de côté.
//! Le fichier arrive avec le catalogue (`distant::prendre_selections`) et
//! reste lisible hors de portée du Mac.

use std::collections::HashSet;
use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};
use rusty_music_core::Library;
use rusty_music_valise::selections::{Playlist, Selections};
use serde::Serialize;
use tauri::State;

use crate::{distant, echec, lecteur, verrou, Etat};

/// Pochettes de la mosaïque d'une playlist.
const MOSAIQUE: usize = 4;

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
            "SELECT COALESCE(t.title, f.fichier), t.artist, f.album_id, t.duration_ms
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

#[tauri::command]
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

#[tauri::command]
pub(crate) fn pistes_playlist(etat: State<Etat>, id: i64) -> Result<Vec<PistePlaylist>, String> {
    Ok(playlist(&etat, id)?.into_iter().map(|t| t.vue).collect())
}

/// Joue la playlist `id` à partir de sa piste de rang `rang` : comme un
/// album, la piste est d'abord téléchargée, les suivantes en avance.
#[tauri::command(async)]
pub(crate) fn jouer_playlist(etat: State<Etat>, id: i64, rang: usize) -> Result<(), String> {
    let file: Vec<PathBuf> = playlist(&etat, id)?.into_iter().map(|t| t.chemin).collect();
    if file.is_empty() {
        return Err("playlist vide".into());
    }
    let rang = rang.min(file.len() - 1);
    distant::assurer(&etat, &file[rang])?;
    let mut garde = lecteur(&etat)?;
    let player = garde.as_mut().expect("ouvert par `lecteur`");
    player.play_depuis(&file, rang).map_err(echec)
}
