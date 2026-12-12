// SPDX-License-Identifier: GPL-3.0-or-later
//! Ce que le Mac a déjà choisi, servi au téléphone avec le catalogue : ses
//! playlists enregistrées (demandes à Lama comprises) et les rangées de la
//! page d'accueil d'Écouter (`docs/plan-ecouter-accueil.md`), précédées des
//! derniers albums arrivés.
//!
//! Tout y est désigné par **chemin d'origine** : le téléphone retrouve
//! l'album ou le morceau dans son catalogue, qui porte les mêmes chemins, et
//! laisse de côté ce qu'il n'y trouve pas (un catalogue en retard d'un ajout).
//! Petit (quelques dizaines de Ko), recalculé à chaque demande : la page
//! d'accueil change avec le jour, les playlists à chaque retouche.

use std::collections::HashMap;

use rusty_music_core::db::Library;
use rusty_music_core::error::Result;
use serde::{Deserialize, Serialize};

/// Albums de la rangée « Derniers ajouts ».
pub const DERNIERS_AJOUTS: usize = 20;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Selections {
    /// Le jour de la page d'accueil, AAAA-MM-JJ (date locale du Mac).
    pub date: String,
    /// Dans l'ordre d'affichage.
    pub rangees: Vec<Rangee>,
    /// La plus récemment modifiée d'abord.
    pub playlists: Vec<Playlist>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Rangee {
    /// `derniers`, puis les ids de la page d'accueil (`hasard`, `oublies`…).
    pub id: String,
    pub titre: String,
    pub raison: String,
    /// Une piste de chaque album, par chemin d'origine.
    pub albums: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Playlist {
    pub id: i64,
    pub nom: String,
    /// D'où elle vient (demande faite à Lama…), si connue.
    pub origine: Option<String>,
    /// Les pistes présentes, dans l'ordre, par chemin d'origine.
    pub pistes: Vec<String>,
}

/// D'où part une playlist « dans l'esprit de » : un morceau, son album ou
/// son artiste, toujours désignés par le chemin d'origine d'un morceau — le
/// téléphone n'a pas les identifiants MusicBrainz, et un nom d'album seul est
/// ambigu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Depart {
    Morceau,
    Album,
    Artiste,
}

/// Corps de `route::ESPRIT` : une errance sonique de `pistes` morceaux depuis
/// `chemin`, calculée sur l'ordinateur (le graphe des voisins CLAP n'est pas
/// sur le téléphone).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DemandeEsprit {
    pub depart: Depart,
    pub chemin: String,
    pub pistes: usize,
    /// Graine du tirage : deux demandes de suite donnent deux playlists.
    pub graine: u64,
}

/// Réponse de `route::ESPRIT`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Esprit {
    /// « Dans l'esprit de « … » », comme sur le bureau.
    pub nom: String,
    /// Dans l'ordre de l'errance, par chemin d'origine.
    pub pistes: Vec<String>,
}

/// Les sélections du jour `date` (AAAA-MM-JJ), pour le modèle d'empreintes
/// `modele`. Une page d'accueil impossible à calculer (base sans empreintes,
/// par exemple) laisse les rangées aux derniers ajouts.
pub fn selections(lib: &Library, modele: &str, date: &str) -> Result<Selections> {
    let mut rangees = Vec::new();

    let mut albums = lib.albums(None)?;
    albums.retain(|a| a.ajoute_le.is_some());
    albums.sort_by_key(|a| std::cmp::Reverse(a.ajoute_le));
    albums.truncate(DERNIERS_AJOUTS);
    if !albums.is_empty() {
        rangees.push(Rangee {
            id: "derniers".into(),
            titre: "Derniers ajouts".into(),
            raison: "Les albums arrivés en dernier dans la bibliothèque.".into(),
            albums: albums.into_iter().map(|a| a.path).collect(),
        });
    }

    if let Ok(page) = lib.page_accueil(modele, date, &HashMap::new()) {
        rangees.extend(page.rangees.into_iter().map(|r| Rangee {
            id: r.id,
            titre: r.titre,
            raison: r.raison,
            albums: r.albums.into_iter().map(|a| a.path).collect(),
        }));
    }

    let playlists = lib
        .playlists()?
        .into_iter()
        .map(|p| {
            Ok(Playlist {
                pistes: lib
                    .pistes_de_playlist(p.id)?
                    .into_iter()
                    .map(|t| t.path)
                    .collect(),
                id: p.id,
                nom: p.nom,
                origine: p.origine,
            })
        })
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .filter(|p| !p.pistes.is_empty())
        .collect();

    Ok(Selections {
        date: date.into(),
        rangees,
        playlists,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusty_music_core::TrackMeta;
    use std::path::PathBuf;

    #[test]
    fn derniers_ajouts_et_playlists_par_chemin() {
        let lib = Library::open_in_memory().unwrap();
        for k in 0..3 {
            lib.upsert(&TrackMeta {
                path: PathBuf::from(format!("/m/A{k}/1.mp3")),
                title: Some("Titre".into()),
                artist: Some(format!("Artiste {k}")),
                album: Some(format!("Album {k}")),
                mtime: 1000 + k,
                ..Default::default()
            })
            .unwrap();
        }
        let chemins = vec!["/m/A2/1.mp3".to_string(), "/disparu.mp3".to_string()];
        lib.creer_playlist("Soir", Some("du calme"), &chemins)
            .unwrap();
        lib.creer_playlist("Vide", None, &["/disparu.mp3".to_string()])
            .unwrap();

        let s = selections(&lib, "modele", "2026-12-06").unwrap();
        assert_eq!(s.rangees[0].id, "derniers");
        assert_eq!(s.rangees[0].albums[0], "/m/A2/1.mp3");
        assert_eq!(s.rangees[0].albums.len(), 3);
        // La piste disparue est omise ; une playlist sans piste présente aussi.
        assert_eq!(s.playlists.len(), 1);
        assert_eq!(s.playlists[0].nom, "Soir");
        assert_eq!(s.playlists[0].origine.as_deref(), Some("du calme"));
        assert_eq!(s.playlists[0].pistes, ["/m/A2/1.mp3"]);
    }
}
