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

use std::path::{Path, PathBuf};

use tauri::http::{header, Request, Response, StatusCode};
use tauri::Manager;

use crate::{verrou, Etat};

/// Le nom du protocole, à déclarer aussi dans la CSP (`tauri.conf.json`).
pub(crate) const PROTOCOLE: &str = "pochette";

/// L'id d'album demandé par `chemin` (`/<id>`), s'il a la forme d'un id.
fn id_demande(chemin: &str) -> Option<&str> {
    let id = chemin.strip_prefix('/')?;
    (!id.is_empty() && id.len() <= 32 && id.bytes().all(|o| o.is_ascii_hexdigit())).then_some(id)
}

/// Le fichier de la pochette `id` dans la valise `racine`.
fn fichier(racine: &Path, id: &str) -> PathBuf {
    racine.join("pochettes").join(format!("{id}.jpg"))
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
    let id = id_demande(requete.uri().path()).map(str::to_owned);
    std::thread::spawn(move || {
        let racine = verrou(&app.state::<Etat>().valise)
            .as_ref()
            .map(|v| v.racine.clone());
        let octets = id
            .zip(racine)
            .and_then(|(id, racine)| std::fs::read(fichier(&racine, &id)).ok());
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
        assert_eq!(id_demande("/00ff3a9c12"), Some("00ff3a9c12"));
        assert_eq!(id_demande("/"), None);
        assert_eq!(id_demande("/../base.sqlite"), None);
        assert_eq!(id_demande("/ab/cd"), None);
        assert_eq!(
            fichier(Path::new("/v"), "ab12"),
            Path::new("/v/pochettes/ab12.jpg")
        );
    }
}
