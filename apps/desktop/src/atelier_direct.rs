// SPDX-License-Identifier: GPL-3.0-or-later
//! Peindre une toile pendant l'écoute : essai du 30 décembre 2026.
//!
//! L'application n'exécute aucun modèle elle-même. Si le dossier des données
//! contient `atelier/atelier.json`, posé à la main, elle lance la commande qui
//! y est écrite (le peintre, une maquette hors de l'application) et lui parle
//! par des fichiers. Sans ce fichier, le cas de tout le monde, rien ne change.
//!
//! - `atelier/morceaux/<id>.json` et `<id>.pochette` : ce que l'on sait du
//!   morceau (étiquettes, forme, paroles locales) ;
//! - `atelier/demande.json` : l'écoute en cours et la position de la tête,
//!   réécrites tant que la vue « Dedans » est ouverte ;
//! - `atelier/etat.json`, écrit par le peintre : la toile qu'il peint pour cette
//!   écoute, dans `toiles/`, et un mot sur ce qu'il fait.
//!
//! Le peintre s'arrête seul quand plus rien ne lui est demandé, quand la musique
//! s'arrête, ou quand l'application se ferme. La lecture passe avant lui : il
//! n'est lancé que si un morceau joue, et en priorité basse.

use super::*;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Un peintre qui s'arrête n'est pas relancé plus souvent.
const ENTRE_LANCEMENTS: Duration = Duration::from_secs(30);

#[derive(serde::Deserialize)]
struct Atelier {
    /// Le programme et ses arguments ; le dossier `atelier/` est ajouté à la fin.
    commande: Vec<String>,
    #[serde(default)]
    variables: std::collections::BTreeMap<String, String>,
}

/// Ce que le peintre dit de son travail.
#[derive(serde::Deserialize)]
struct EtatPeintre {
    ecoute: u32,
    toile: Option<String>,
    #[serde(default)]
    dit: String,
}

#[derive(serde::Serialize)]
struct Demande {
    ecoute: u32,
    morceau: i64,
    position_s: f64,
    joue: bool,
    /// L'heure de cette position, en secondes depuis 1970.
    a_s: f64,
    suivant: Option<i64>,
}

#[derive(serde::Serialize)]
struct Morceau {
    id: i64,
    chemin: String,
    titre: String,
    artiste: String,
    album: String,
    annee: Option<i64>,
    /// Les paroles du fichier ou de son voisin `.lrc` ; rien n'est demandé en ligne.
    paroles: Option<String>,
    forme: ecouter::FormeLecture,
}

#[derive(Debug, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct ToileEnDirect {
    /// `null` tant que la feuille n'est pas posée.
    pub(crate) toile: Option<toiles::ToilePeinte>,
    /// Ce que fait le peintre, en quelques mots.
    pub(crate) dit: String,
}

static PEINTRE: Mutex<Option<(Child, Instant)>> = Mutex::new(None);

/// Écrit d'un coup : le peintre ne lit jamais un fichier à moitié écrit.
fn ecrire(chemin: &Path, octets: &[u8]) -> Result<(), String> {
    let essai = chemin.with_extension("tmp");
    std::fs::write(&essai, octets).map_err(echec)?;
    std::fs::rename(&essai, chemin).map_err(echec)
}

/// Pose dans `morceaux/` ce que l'on sait du morceau `id`, une seule fois.
/// Faux s'il n'y a pas de quoi peindre : inconnu, muet, trop court ou trop long.
fn presenter(atelier: &Path, base: &Path, id: i64) -> Result<bool, String> {
    let dossier = atelier.join("morceaux");
    let fiche = dossier.join(format!("{id}.json"));
    if fiche.exists() {
        return Ok(true);
    }
    let Some(t) = Library::open(base)
        .and_then(|l| l.track(id))
        .map_err(echec)?
    else {
        return Ok(false);
    };
    let Some(forme) = ecouter::forme_lecture(t.path.clone())? else {
        return Ok(false);
    };
    std::fs::create_dir_all(&dossier).map_err(echec)?;
    let chemin = Path::new(&t.path);
    if let Some(c) = bibliotheque::cover_locale(base, chemin) {
        ecrire(&dossier.join(format!("{id}.pochette")), &c.data)?;
    }
    let morceau = Morceau {
        id,
        titre: t.title.unwrap_or_default(),
        artiste: t.artist.unwrap_or_default(),
        album: t.album.unwrap_or_default(),
        annee: t.year,
        paroles: rusty_music_core::tags::read_lyrics(chemin).ok().flatten(),
        forme,
        chemin: t.path,
    };
    ecrire(&fiche, &serde_json::to_vec(&morceau).map_err(echec)?)?;
    Ok(true)
}

/// Ce que le peintre cède aux autres programmes, lecture comprise (`nice`, de 0
/// à 20). Ses propres enfants en héritent.
#[cfg(unix)]
const CEDE: libc::c_int = 10;

/// Met le programme `enfant` en priorité basse. Un refus ne l'empêche pas de
/// peindre.
#[cfg(unix)]
fn ceder(enfant: &Child) {
    // SAFETY : un appel système sans pointeur, sur un programme que l'on vient
    // de lancer et que l'on n'a pas encore attendu : son numéro est bien à lui.
    if unsafe { libc::setpriority(libc::PRIO_PROCESS, enfant.id(), CEDE) } != 0 {
        tracing::warn!(erreur = %std::io::Error::last_os_error(), "priorité du peintre inchangée");
    }
}

/// Lance le peintre s'il ne tourne pas. Rend un mot s'il vient de s'arrêter.
fn reveiller(atelier: &Path, reglage: &Atelier) -> Result<Option<String>, String> {
    let mut peintre = verrou(&PEINTRE);
    if let Some((enfant, depuis)) = peintre.as_mut() {
        if enfant.try_wait().map_err(echec)?.is_none() {
            return Ok(None);
        }
        if depuis.elapsed() < ENTRE_LANCEMENTS {
            return Ok(Some("Le peintre s'est arrêté.".into()));
        }
    }
    let (programme, arguments) = reglage
        .commande
        .split_first()
        .ok_or("atelier.json : commande vide")?;
    let journal = std::fs::File::create(atelier.join("peintre.log")).map_err(echec)?;
    let enfant = Command::new(programme)
        .args(arguments)
        .arg(atelier)
        .envs(&reglage.variables)
        .stdin(Stdio::null())
        .stdout(journal.try_clone().map_err(echec)?)
        .stderr(journal)
        .spawn()
        .map_err(|e| format!("le peintre ne se lance pas : {e}"))?;
    #[cfg(unix)]
    ceder(&enfant);
    tracing::info!("peintre lancé ({})", enfant.id());
    *peintre = Some((enfant, Instant::now()));
    Ok(None)
}

/// La toile peinte pour cette écoute ; `null` s'il n'y a pas d'atelier. Appelée
/// toutes les secondes ou presque tant que la vue est ouverte : elle dit au
/// peintre où en est la lecture. `ecoute` : un nombre neuf à chaque écoute.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn toile_en_direct(
    app: tauri::AppHandle,
    etat: State<Etat>,
    ecoute: u32,
    morceau: i64,
    position_s: f64,
    joue: bool,
    suivant: Option<i64>,
) -> Result<Option<ToileEnDirect>, String> {
    let donnees = systeme::dossier_des_donnees(&app).map_err(echec)?;
    let atelier = donnees.join("atelier");
    let Ok(texte) = std::fs::read_to_string(atelier.join("atelier.json")) else {
        return Ok(None);
    };
    let reglage: Atelier =
        serde_json::from_str(&texte).map_err(|e| format!("atelier.json illisible : {e}"))?;
    if !presenter(&atelier, &etat.db, morceau)? {
        return Ok(None);
    }
    let demande = Demande {
        ecoute,
        morceau,
        position_s,
        joue,
        a_s: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(echec)?
            .as_secs_f64(),
        suivant: suivant.filter(|&s| presenter(&atelier, &etat.db, s).unwrap_or(false)),
    };
    ecrire(
        &atelier.join("demande.json"),
        &serde_json::to_vec(&demande).map_err(echec)?,
    )?;
    // Musique arrêtée : on garde sa toile, on ne le relance pas.
    let arret = if joue {
        reveiller(&atelier, &reglage)?
    } else {
        None
    };
    let peintre = std::fs::read_to_string(atelier.join("etat.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<EtatPeintre>(&t).ok())
        .filter(|e| e.ecoute == ecoute);
    let toile = peintre
        .as_ref()
        .and_then(|e| e.toile.as_deref())
        .and_then(|id| toiles::lire_toile(&donnees.join("toiles"), id));
    let dit = arret.or(peintre.map(|e| e.dit)).unwrap_or_else(|| {
        if joue {
            "Le peintre prépare ses outils."
        } else {
            "Le peintre attend la musique."
        }
        .into()
    });
    Ok(Some(ToileEnDirect { toile, dit }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_peintre_n_est_lance_qu_une_fois_puis_dit_qu_il_s_est_arrete() {
        let d = std::env::temp_dir().join(format!("atelier-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        // Il dort, puis s'en va ; `$0` est le dossier qu'on lui donne.
        let r: Atelier = serde_json::from_str(
            r#"{"commande":["/bin/sh","-c","echo x >> \"$0/fois\"; echo $COULEUR; sleep 1; ps -o nice= -p $$ > \"$0/cede\""],"variables":{"COULEUR":"ocre"}}"#,
        )
        .unwrap();
        assert_eq!(reveiller(&d, &r).unwrap(), None);
        assert_eq!(reveiller(&d, &r).unwrap(), None);
        verrou(&PEINTRE).as_mut().unwrap().0.wait().unwrap();
        assert!(reveiller(&d, &r).unwrap().is_some());
        assert_eq!(std::fs::read_to_string(d.join("fois")).unwrap(), "x\n");
        assert_eq!(
            std::fs::read_to_string(d.join("peintre.log")).unwrap(),
            "ocre\n"
        );
        #[cfg(unix)]
        assert_eq!(
            std::fs::read_to_string(d.join("cede")).unwrap().trim(),
            "10"
        );
        std::fs::remove_dir_all(&d).unwrap();
    }
}
