// SPDX-License-Identifier: GPL-3.0-or-later
//! Les pochettes servies à la webview par un protocole à elle,
//! `pochette://localhost/<id d'album>` : WebKit les lit, les décode et les
//! garde en cache lui-même, hors du fil principal. Avant, chaque pochette
//! passait par une commande (fichier lu, encodé en base64, envoyé par l'IPC,
//! puis décodé en URL `data:`), en rafale pendant le défilement.
//!
//! L'export écrit la pochette d'un album à `pochettes/<id>.jpg` dans la
//! valise (`rusty_music_valise::valise`) ; l'id est un `hacher` en
//! hexadécimal, le même pour un album dans toutes les valises.
//!
//! `pochette://localhost/petite/<id>` rend la vignette (`vignettes/<id>.jpg`),
//! pour les grilles et les listes : une pochette de 600 px décodée pour un
//! carré de 96 points coûte neuf fois la mémoire utile. Une valise d'avant
//! les vignettes, ou le catalogue (dont les pochettes sont déjà petites),
//! n'en porte pas : la pochette entière est rendue à la place.

use std::path::{Path, PathBuf};

use tauri::http::{header, Request, Response, StatusCode};
use tauri::Manager;

use crate::{verrou, Etat};

/// Le nom du protocole, à déclarer aussi dans la CSP (`tauri.conf.json`).
pub(crate) const PROTOCOLE: &str = "pochette";

/// L'id d'album demandé par `chemin` (`/<id>`, ou `/petite/<id>` pour la
/// vignette), s'il a la forme d'un id ; le booléen dit si c'est la vignette.
fn id_demande(chemin: &str) -> Option<(&str, bool)> {
    let reste = chemin.strip_prefix('/')?;
    let (id, petite) = match reste.strip_prefix("petite/") {
        Some(id) => (id, true),
        None => (reste, false),
    };
    (!id.is_empty() && id.len() <= 32 && id.bytes().all(|o| o.is_ascii_hexdigit()))
        .then_some((id, petite))
}

/// Le fichier de la pochette `id` dans la valise `racine`.
fn fichier(racine: &Path, id: &str) -> PathBuf {
    racine.join("pochettes").join(format!("{id}.jpg"))
}

/// Le fichier de la vignette `id` dans la valise `racine`.
fn vignette(racine: &Path, id: &str) -> PathBuf {
    racine
        .join(rusty_music_valise::valise::DOSSIER_VIGNETTES)
        .join(format!("{id}.jpg"))
}

/// Les octets de la pochette `id` ; `petite` : la vignette si la valise en
/// porte une, la pochette entière sinon.
fn lire(racine: &Path, id: &str, petite: bool) -> Option<Vec<u8>> {
    if petite {
        if let Ok(octets) = std::fs::read(vignette(racine, id)) {
            return Some(octets);
        }
    }
    std::fs::read(fichier(racine, id)).ok()
}

fn reponse(statut: StatusCode, octets: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(statut)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "max-age=86400")
        .body(octets)
        .unwrap_or_default()
}

/// Répond à une demande de pochette, sur un fil à part : la lecture du
/// fichier ne retient ni l'interface ni les autres demandes.
pub(crate) fn servir<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    requete: Request<Vec<u8>>,
    repondeur: tauri::UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let id = id_demande(requete.uri().path()).map(|(id, petite)| (id.to_owned(), petite));
    std::thread::spawn(move || {
        let racine = verrou(&app.state::<Etat>().valise)
            .as_ref()
            .map(|v| v.racine.clone());
        let octets = id
            .zip(racine)
            .and_then(|((id, petite), racine)| lire(&racine, &id, petite));
        repondeur.respond(match octets {
            Some(o) => reponse(StatusCode::OK, o),
            None => reponse(StatusCode::NOT_FOUND, Vec::new()),
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seul_un_id_hexadecimal_est_servi() {
        assert_eq!(id_demande("/00ff3a9c12"), Some(("00ff3a9c12", false)));
        assert_eq!(id_demande("/petite/00ff3a9c12"), Some(("00ff3a9c12", true)));
        assert_eq!(id_demande("/petite/"), None);
        assert_eq!(id_demande("/petite/../base.sqlite"), None);
        assert_eq!(id_demande("/"), None);
        assert_eq!(id_demande("/../base.sqlite"), None);
        assert_eq!(id_demande("/ab/cd"), None);
        assert_eq!(
            fichier(Path::new("/v"), "ab12"),
            Path::new("/v/pochettes/ab12.jpg")
        );
    }

    #[test]
    fn la_vignette_absente_laisse_la_pochette_entiere() {
        let racine = std::env::temp_dir().join(format!("rusty-vignettes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&racine);
        std::fs::create_dir_all(racine.join("pochettes")).unwrap();
        std::fs::create_dir_all(racine.join("vignettes")).unwrap();
        std::fs::write(fichier(&racine, "a1"), b"grande").unwrap();
        std::fs::write(fichier(&racine, "b2"), b"grande").unwrap();
        std::fs::write(vignette(&racine, "a1"), b"petite").unwrap();

        assert_eq!(lire(&racine, "a1", true).as_deref(), Some(&b"petite"[..]));
        assert_eq!(lire(&racine, "a1", false).as_deref(), Some(&b"grande"[..]));
        // Valise d'avant les vignettes, ou catalogue : la pochette entière.
        assert_eq!(lire(&racine, "b2", true).as_deref(), Some(&b"grande"[..]));
        assert_eq!(lire(&racine, "c3", true), None);
        std::fs::remove_dir_all(&racine).unwrap();
    }
}
