// SPDX-License-Identifier: GPL-3.0-or-later
//! Scan et dossier surveillé : surveillance par racine, oubli d'une racine,
//! scan et son avancement.

use super::*;

/// Démarre la surveillance continue de `root`, si elle ne l'est pas déjà.
///
/// Pose le watcher (immédiat) puis lance la boucle d'évènements dans son
/// propre fil, avec sa propre connexion — même raison que [`start_scan`] : ne
/// pas tenir `Etat::lib` pendant une opération qui dure toute la session.
/// Idempotent : sans effet si `root` est déjà surveillée, donc appelable sans
/// vérifier soi-même (au démarrage, après un scan réussi…).
///
/// Chaque regroupement qui change la base émet `bibliotheque-modifiee`
/// (`{ ajoutes, mis_a_jour, retires }`) : l'interface recharge Écouter sans
/// attendre une relance.
pub(crate) fn demarrer_surveillance(app: &tauri::AppHandle, root: &Path) {
    let etat = app.state::<Etat>();
    {
        let deja = verrou(&etat.surveillances);
        if deja.contains_key(root) {
            return;
        }
    }
    let (surveillance, rx) = match rusty_music_core::watch::demarrer(root) {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!(root = %root.display(), %e, "surveillance impossible");
            return;
        }
    };
    verrou(&etat.surveillances).insert(root.to_path_buf(), surveillance);
    tracing::info!(root = %root.display(), "surveillance démarrée");

    let db = etat.db.clone();
    let root = root.to_path_buf();
    let app = app.clone();
    std::thread::spawn(move || {
        match Library::open(&db) {
            Ok(lib) => rusty_music_core::watch::boucle(&lib, rx, |c| {
                tracing::info!(?c, "surveillance : bibliothèque modifiée");
                if c.deplaces > 0 {
                    suivre_deplacements(&app.state::<Etat>(), &lib);
                }
                if c.ajoutes > 0 {
                    programmer_analyse(&app);
                }
                let _ = app.emit(
                    "bibliotheque-modifiee",
                    serde_json::json!({
                        "ajoutes": c.ajoutes,
                        "mis_a_jour": c.mis_a_jour,
                        "retires": c.retires,
                        "deplaces": c.deplaces,
                    }),
                );
            }),
            Err(e) => tracing::warn!(%e, "surveillance : base inaccessible"),
        }
        tracing::info!(root = %root.display(), "surveillance arrêtée");
    });
}

/// Après un ajout vu par la surveillance, l'analyse attend ce calme : un
/// album copié arrive en plusieurs regroupements, on l'analyse une fois.
const CALME_AVANT_ANALYSE: std::time::Duration = Duration::from_secs(20);

/// Dernier ajout vu par la surveillance, et un fil d'attente déjà lancé.
static DERNIER_AJOUT: Mutex<Option<Instant>> = Mutex::new(None);
static ANALYSE_PROGRAMMEE: AtomicBool = AtomicBool::new(false);

/// Programme l'analyse des morceaux que la surveillance vient d'ajouter,
/// quand les ajouts se sont calmés ([`CALME_AVANT_ANALYSE`]).
///
/// `start_analysis` n'est pas enchaînée au **scan** : sur une bibliothèque
/// neuve elle dure des heures et l'utilisateur choisit son moment. Un ajout
/// au dossier surveillé, lui, se compte en albums : ses passes ne prennent
/// que ce qui manque (quelques secondes à une minute par album), et le
/// morceau rejoint la carte et la normalisation sans geste, comme dans Plex.
fn programmer_analyse(app: &tauri::AppHandle) {
    *verrou(&DERNIER_AJOUT) = Some(Instant::now());
    if ANALYSE_PROGRAMMEE.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let calme = verrou(&DERNIER_AJOUT).is_none_or(|t| t.elapsed() >= CALME_AVANT_ANALYSE);
            if calme {
                break;
            }
        }
        // Un ajout arrivé après ce point programme une nouvelle attente ; un
        // ajout arrivé juste avant est déjà en base, donc pris par les passes.
        ANALYSE_PROGRAMMEE.store(false, Ordering::Release);
        analyser_ajouts(&app);
    });
}

/// Loudness, descripteurs, puis empreintes et carte : les passes des
/// boutons de la Bibliothèque, l'une après l'autre (elles se partagent les
/// cœurs), chacune limitée à ce qui manque. Une passe déjà en cours (lancée
/// à la main) est attendue puis laissée telle quelle.
fn analyser_ajouts(app: &tauri::AppHandle) {
    tracing::info!("surveillance : analyse des morceaux ajoutés");
    let etat = app.state::<Etat>();
    let attendre = |en_cours: &dyn Fn() -> bool| {
        while en_cours() {
            std::thread::sleep(Duration::from_secs(2));
        }
    };
    let _ = start_loudness(app.clone(), app.state::<Etat>(), None);
    attendre(&|| verrou(&etat.loudness).en_cours);
    let _ = start_descripteurs(app.clone(), app.state::<Etat>(), None);
    attendre(&|| verrou(&etat.descripteurs).en_cours);
    let _ = start_analysis(app.clone(), app.state::<Etat>(), false);
    attendre(&|| verrou(&etat.analyse).en_cours);
    tracing::info!("surveillance : morceaux ajoutés analysés");
}

/// Oublie une racine **et les morceaux qui en dépendent**.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn forget_root(etat: State<Etat>, path: String) -> Result<usize, String> {
    let n = verrou(&etat.lib)
        .remove_root(Path::new(&path))
        .map_err(echec)?;
    // Sans ça, un évènement filesystem reçu après coup remettrait le morceau
    // en base — la surveillance ne sait pas que l'utilisateur vient de dire
    // « oublie ». Abandonner le handle est le seul moyen de l'arrêter.
    verrou(&etat.surveillances).remove(Path::new(&path));
    tracing::info!(%path, morceaux = n, "racine oubliée");
    Ok(n)
}

/// Lance le scan d'une racine dans un thread dédié.
///
/// Le scan tient la base pendant des dizaines de minutes sur un support lent :
/// le faire sous le verrou de `Etat::lib` figerait toute l'interface. Le thread
/// ouvre donc sa **propre** connexion sur le même fichier — le mode WAL du
/// schéma autorise un rédacteur et des lecteurs simultanés.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn start_scan(
    app: tauri::AppHandle,
    etat: State<Etat>,
    path: String,
    force: Option<bool>,
) -> Result<(), String> {
    let force = force.unwrap_or(false);
    let racine = PathBuf::from(&path);
    if !racine.is_dir() {
        return Err(format!("{path} n'est pas un dossier"));
    }
    let db = etat.db.clone();
    let app_surveillance = app.clone();
    let depart = AvancementScan {
        racine: path.clone(),
        morceaux: 0,
    };
    // La garde de `lancer` est posée avant `scan_root_jobs` : c'est là qu'est
    // le travail susceptible de paniquer (décodage des tags d'un fichier
    // arbitraire), et la garde ne protège que ce qu'elle a vu commencer.
    passe::lancer(
        app,
        |e| &e.scan,
        "un scan est déjà en cours",
        depart,
        move |etat| {
            let issue = Library::open(&db)
                .map_err(|e| e.to_string())
                .and_then(|lib| {
                    // Connue avant le calcul des fils : une carte SD qu'on vient
                    // d'ajouter doit déjà brider la passe.
                    if racine.is_dir() {
                        lib.add_root(&racine).map_err(|e| e.to_string())?;
                    }
                    let jobs = fils_pour_passe(&lib);
                    let rapport =
                        rusty_music_core::scan::scan_root_jobs(&lib, &racine, jobs, force)
                            .map_err(|e| e.to_string());
                    suivre_deplacements(etat, &lib);
                    rapport
                });

            let succes = issue.is_ok();
            let bilan = match issue {
                Ok(r) => format!(
                    "{} vus · {} ingérés · {} inchangés · {} déplacés · {} retirés · {} en échec",
                    r.seen, r.inserted, r.skipped, r.moved, r.removed, r.failed
                ),
                Err(e) => format!("échec : {e}"),
            };
            tracing::info!(%bilan, "scan terminé");

            // Une racine qui vient d'être scannée avec succès — nouvelle ou déjà
            // connue — doit être surveillée en continu ; `demarrer_surveillance`
            // ne fait rien si elle l'est déjà.
            if succes {
                demarrer_surveillance(&app_surveillance, &racine);
            }
            bilan
        },
    )
}

/// Avancement du scan. L'interface sonde, faute de rapport intermédiaire.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn scan_state(etat: State<Etat>) -> Result<EtatScan, String> {
    let mut s = verrou(&etat.scan).clone();
    if s.en_cours {
        // Le nombre de morceaux progresse pendant le scan : c'est la seule
        // mesure d'avancement qu'on puisse offrir sans instrumenter le cœur.
        s.avancement.morceaux = verrou(&etat.lib).count().map_err(echec)?;
    }
    Ok(s)
}
