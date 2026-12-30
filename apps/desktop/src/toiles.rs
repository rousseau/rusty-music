// SPDX-License-Identifier: GPL-3.0-or-later
//! Les toiles peintes d'avance : essai du 30 décembre 2026.
//!
//! Une toile est le film d'un dessin né d'un morceau, peint hors de
//! l'application. Elle tient dans un dossier `toiles/<nom>/` des données :
//! `toile.json` (la [`Fiche`]) et ses images, `0000.jpg`, `0001.jpg`…,
//! réparties sur la durée du morceau. Un morceau peut en avoir plusieurs, une
//! par écoute peinte. L'application ne fait que les montrer
//! (`ui/js/toile-peinte.js`) : elle ne lance aucun modèle. Une toile peut aussi
//! être peinte pendant l'écoute, par un programme à part : `atelier_direct.rs`.

use super::*;
use std::path::Path;

/// Au-delà de cet écart de durée, c'est un autre enregistrement.
const ECART_DUREE_S: f64 = 3.0;

#[derive(serde::Deserialize)]
struct Fiche {
    titre: String,
    artiste: String,
    duree_s: f64,
    images: u32,
    papier: String,
    #[serde(default)]
    cartel: String,
    /// Les images déjà peintes, quand la toile est en cours ; toutes, sinon.
    faites: Option<u32>,
    /// Fausse tant que le peintre n'a pas posé son dernier trait.
    #[serde(default = "vrai")]
    finie: bool,
}

fn vrai() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct ToilePeinte {
    /// Le nom de son dossier, à rendre à [`image_de_toile`].
    pub(crate) id: String,
    pub(crate) images: u32,
    /// La couleur du papier, `#rrggbb`.
    pub(crate) papier: String,
    pub(crate) cartel: String,
    /// Les images déjà peintes : `images` pour une toile finie.
    pub(crate) faites: u32,
}

/// Les noms comparés sans casse, ni ponctuation, ni espaces.
fn cle(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn couleur_valide(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

/// Le nom vient de l'interface : un seul composant de chemin, sans détour.
fn nom_valide(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn lire_fiche(racine: &Path, id: &str) -> Option<Fiche> {
    let texte = std::fs::read_to_string(racine.join(id).join("toile.json")).ok()?;
    serde_json::from_str::<Fiche>(&texte)
        .inspect_err(|e| tracing::warn!("toile {id} illisible : {e}"))
        .ok()
        .filter(|f| f.images > 0 && couleur_valide(&f.papier))
}

fn montrable(id: String, f: Fiche) -> ToilePeinte {
    ToilePeinte {
        id,
        images: f.images,
        papier: f.papier,
        cartel: f.cartel,
        faites: f.faites.unwrap_or(f.images).min(f.images),
    }
}

/// La toile `id`, finie ou non ; `None` si elle n'existe pas encore.
pub(crate) fn lire_toile(racine: &Path, id: &str) -> Option<ToilePeinte> {
    let id = Some(id).filter(|id| nom_valide(id))?;
    Some(montrable(id.to_owned(), lire_fiche(racine, id)?))
}

/// Les toiles finies de ce morceau. Un dossier illisible est noté et sauté.
fn chercher(racine: &Path, titre: &str, artiste: &str, duree_s: f64) -> Vec<ToilePeinte> {
    let Ok(dossiers) = std::fs::read_dir(racine) else {
        return Vec::new(); // aucune toile : le cas ordinaire
    };
    let mut toiles: Vec<ToilePeinte> = dossiers
        .flatten()
        .filter_map(|d| {
            let id = d
                .file_name()
                .into_string()
                .ok()
                .filter(|id| nom_valide(id))?;
            let f = lire_fiche(racine, &id)?;
            let sienne = f.finie
                && cle(&f.titre) == cle(titre)
                && cle(&f.artiste) == cle(artiste)
                && (f.duree_s - duree_s).abs() <= ECART_DUREE_S;
            sienne.then(|| montrable(id, f))
        })
        .collect();
    toiles.sort_by(|a, b| a.id.cmp(&b.id));
    toiles
}

/// Les toiles peintes d'avance pour ce morceau, reconnu à son titre, son
/// artiste et sa durée ; vide s'il n'y en a pas.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn toiles_du_morceau(
    app: tauri::AppHandle,
    titre: String,
    artiste: String,
    duree_ms: f64,
) -> Result<Vec<ToilePeinte>, String> {
    let racine = systeme::dossier_des_donnees(&app)
        .map_err(echec)?
        .join("toiles");
    Ok(chercher(&racine, &titre, &artiste, duree_ms / 1000.0))
}

/// Les octets (JPEG) d'une image d'une toile.
#[tauri::command(async)]
pub(crate) fn image_de_toile(
    app: tauri::AppHandle,
    toile: String,
    rang: u32,
) -> Result<tauri::ipc::Response, String> {
    if !nom_valide(&toile) {
        return Err(format!("toile inconnue : {toile}"));
    }
    let chemin = systeme::dossier_des_donnees(&app)
        .map_err(echec)?
        .join("toiles")
        .join(toile)
        .join(format!("{rang:04}.jpg"));
    std::fs::read(&chemin)
        .map(tauri::ipc::Response::new)
        .map_err(echec)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn poser(racine: &Path, nom: &str, fiche: &str) {
        let d = racine.join(nom);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("toile.json"), fiche).unwrap();
    }

    #[test]
    fn une_toile_se_reconnait_au_titre_a_l_artiste_et_a_la_duree() {
        let racine = std::env::temp_dir().join(format!("toiles-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&racine);
        assert!(chercher(&racine, "Hurt", "Nin", 200.0).is_empty());
        let fiche = |duree: f64, papier: &str| {
            format!(
                r#"{{"titre":"'Round Midnight","artiste":"Bill Evans","duree_s":{duree},"images":240,"papier":"{papier}"}}"#
            )
        };
        poser(&racine, "evans-2", &fiche(300.0, "#f4efe4"));
        poser(&racine, "evans-1", &fiche(301.0, "#f4efe4"));
        poser(&racine, "autre-prise", &fiche(420.0, "#f4efe4"));
        poser(&racine, "papier-faux", &fiche(300.0, "url(x)"));
        poser(&racine, "abimee", "{");
        let en_cours = fiche(300.0, "#f4efe4").replace('}', r#","faites":12,"finie":false}"#);
        poser(&racine, "en-cours", &en_cours);
        let ids = |t: &str, a: &str| -> Vec<String> {
            chercher(&racine, t, a, 300.4)
                .into_iter()
                .map(|x| x.id)
                .collect()
        };
        assert_eq!(ids("’round midnight", "BILL EVANS"), ["evans-1", "evans-2"]);
        assert!(ids("'Round Midnight", "Miles Davis").is_empty());
        // En cours, elle ne se montre qu'à qui l'a demandée.
        assert_eq!(lire_toile(&racine, "en-cours").unwrap().faites, 12);
        assert_eq!(lire_toile(&racine, "evans-1").unwrap().faites, 240);
        assert_eq!(lire_toile(&racine, "../evans-1"), None);
        std::fs::remove_dir_all(&racine).unwrap();
    }

    #[test]
    fn un_nom_de_toile_ne_sort_pas_du_dossier() {
        assert!(nom_valide("closer-1"));
        for nom in ["", "..", "../x", "a/b", "a\\b", "/etc", "a.b"] {
            assert!(!nom_valide(nom), "{nom}");
        }
    }
}
