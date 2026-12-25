// SPDX-License-Identifier: GPL-3.0-or-later
//! Les décors du jardin de « Dedans » (`ui/js/decors.js`) : des images de fond
//! posées par l'utilisateur dans le dossier `decors/` des données de
//! l'application, une par décor, `<nom>.jpg`.
//!
//! Elles ne sont pas livrées avec l'application : engendrées par un modèle
//! dont la licence n'est pas celle du dépôt. Sans elles, le jardin est dessiné.

use std::path::{Path, PathBuf};

use crate::bibliotheque::base64;
use crate::systeme::dossier_des_donnees;

/// Les seuls noms acceptés : l'interface ne choisit pas un chemin.
const NOMS: [&str; 6] = ["lavis", "abysses", "givre", "exoplanete", "papier", "serre"];

fn chemin(dossier: &Path, nom: &str) -> Option<PathBuf> {
    NOMS.contains(&nom)
        .then(|| dossier.join("decors").join(format!("{nom}.jpg")))
        .filter(|c| c.is_file())
}

/// Les décors dont l'image est là.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn decors(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dossier = dossier_des_donnees(&app).map_err(|e| e.to_string())?;
    Ok(NOMS
        .iter()
        .filter(|n| chemin(&dossier, n).is_some())
        .map(|n| n.to_string())
        .collect())
}

/// L'image d'un décor, en `data:` URI ; `null` si elle n'est pas là.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn decor(app: tauri::AppHandle, nom: String) -> Result<Option<String>, String> {
    let dossier = dossier_des_donnees(&app).map_err(|e| e.to_string())?;
    let Some(c) = chemin(&dossier, &nom) else {
        return Ok(None);
    };
    let octets = std::fs::read(c).map_err(|e| e.to_string())?;
    Ok(Some(format!("data:image/jpeg;base64,{}", base64(&octets))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seuls_les_decors_connus_et_presents_sont_lus() {
        let d = std::env::temp_dir().join(format!("rusty-decors-{}", std::process::id()));
        std::fs::create_dir_all(d.join("decors")).unwrap();
        std::fs::write(d.join("decors/givre.jpg"), b"x").unwrap();
        std::fs::write(d.join("secret.jpg"), b"x").unwrap();
        assert!(chemin(&d, "givre").is_some());
        assert!(chemin(&d, "serre").is_none());
        assert!(chemin(&d, "../secret").is_none());
        std::fs::remove_dir_all(&d).unwrap();
    }
}
