// SPDX-License-Identifier: GPL-3.0-or-later
//! Surveillance continue de la racine (notify).
//!
//! Les éditeurs de tags écrivent souvent en plusieurs opérations rapprochées :
//! on regroupe donc les évènements sur une courte fenêtre avant d'agir, plutôt
//! que de relire les tags à chaque notification.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use notify::event::ModifyKind;
use notify::{Event, EventKind, RecursiveMode, Watcher};
use tracing::{debug, info, warn};
use walkdir::WalkDir;

use crate::error::Result;
use crate::scan::inchange;
use crate::{
    db::{Disparu, Library},
    is_audio, tags,
};

/// Fenêtre de regroupement des évènements.
pub const DEBOUNCE: Duration = Duration::from_millis(750);

/// Ce qu'un regroupement d'évènements a changé en base — rendu au rappel de
/// [`boucle`], pour que l'application prévienne son interface (le cœur ne
/// connaît pas Tauri).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Changements {
    pub ajoutes: usize,
    pub mis_a_jour: usize,
    pub retires: usize,
    /// Disparus mais retrouvés à un autre chemin, qui a reçu leur historique.
    /// Un renommage compte aussi ce chemin dans `ajoutes`.
    pub deplaces: usize,
}

impl Changements {
    /// Vrai si rien n'a bougé en base (évènements sans effet, échecs seuls).
    pub fn est_vide(&self) -> bool {
        *self == Self::default()
    }
}

/// Handle d'une surveillance active — opaque : ce qu'il y a dedans (un
/// `notify::RecommendedWatcher`) n'a pas besoin d'être connu de qui
/// l'appelle. L'abandonner (`drop`) arrête la surveillance du filesystem et
/// fait sortir la [`boucle`] qui lui est associée.
pub struct Surveillance(#[allow(dead_code)] notify::RecommendedWatcher);

/// Pose la surveillance de `root` et rend le handle à conserver, avec le
/// récepteur des évènements à passer à [`boucle`].
///
/// Ne bloque pas : poser un watcher est immédiat, seule [`boucle`] tourne
/// indéfiniment. Séparé de `watch_root` pour qui doit garder la main sur
/// plusieurs racines à la fois (l'application de bureau, une par racine) —
/// [`watch_root`] combine les deux pour l'usage à une seule racine du CLI.
pub fn demarrer(root: &Path) -> Result<(Surveillance, mpsc::Receiver<notify::Result<Event>>)> {
    let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
    let mut watcher = notify::recommended_watcher(move |res| {
        let _ = tx.send(res);
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok((Surveillance(watcher), rx))
}

/// Regroupe et applique les évènements du récepteur rendu par [`demarrer`].
///
/// Bloquant : à lancer dans un thread dédié. Sort quand la [`Surveillance`]
/// associée est abandonnée — c'est le seul signal d'arrêt, il n'y en a pas
/// d'autre à envoyer explicitement.
///
/// `rappel` reçoit, après chaque regroupement qui a changé la base, ce qui a
/// été ajouté, mis à jour et retiré ; il n'est pas appelé pour un
/// regroupement sans effet.
pub fn boucle(
    lib: &Library,
    rx: mpsc::Receiver<notify::Result<Event>>,
    mut rappel: impl FnMut(Changements),
) {
    let mut pending = Attente::default();
    let mut last_event = Instant::now();

    loop {
        match rx.recv_timeout(DEBOUNCE) {
            Ok(Ok(event)) => {
                last_event = Instant::now();
                debug!(kind = ?event.kind, paths = ?event.paths, "évènement brut");
                pending.noter(&event);
            }
            Ok(Err(e)) => warn!(error = %e, "évènement de surveillance invalide"),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }

        if !pending.est_vide() && last_event.elapsed() >= DEBOUNCE {
            let changements = flush(lib, &mut pending);
            if !changements.est_vide() {
                rappel(changements);
            }
        }
    }
}

/// Surveille `root` indéfiniment et met la base à jour. Bloquant : à lancer
/// dans un thread dédié.
pub fn watch_root(lib: &Library, root: &Path) -> Result<()> {
    let (_surveillance, rx) = demarrer(root)?;
    info!(root = %root.display(), "surveillance active");
    boucle(lib, rx, |_| {});
    Ok(())
}

/// Applique les changements accumulés pendant la fenêtre de regroupement.
///
/// Le type d'évènement ne dit pas de façon fiable s'il faut ajouter ou retirer :
/// FSEvents (macOS) livre en un seul lot l'historique cumulé d'un chemin — un
/// fichier supprimé arrive en `Create` + `Remove` + `Modify`, sans ordre
/// exploitable. Seul l'état du disque au moment du traitement fait foi : le
/// chemin existe encore ⇒ ajout ou mise à jour, il a disparu ⇒ retrait. Cela
/// couvre du même coup le renommage, qui n'est qu'une disparition suivie d'une
/// apparition.
///
/// Les ajouts passent **avant** les retraits : c'est ce qui permet de
/// reconnaître un fichier renommé ([`Library::oublier_disparu`]).
fn flush(lib: &Library, pending: &mut Attente) -> Changements {
    let mut changements = Changements::default();
    let mut disparus: Vec<PathBuf> = Vec::new();
    for path in pending.deployer(lib) {
        // `Path::exists` renvoie faux aussi bien sur une absence avérée que
        // sur une erreur de permission ou d'E/S transitoire (support qui se
        // fait attendre) — la distinction compte : la première seule justifie
        // un retrait, dont la cascade emporterait des heures d'analyse sur un
        // simple incident de lecture. Même réflexe que `Library::prune_missing`.
        match std::fs::symlink_metadata(&path) {
            Ok(_) => {
                let connu = lib.contient_chemin(&path).unwrap_or(false);
                match tags::read(&path).and_then(|m| lib.upsert(&m)) {
                    Ok(_) if connu => {
                        changements.mis_a_jour += 1;
                        info!(path = %path.display(), "mis à jour");
                    }
                    Ok(_) => {
                        changements.ajoutes += 1;
                        info!(path = %path.display(), "ajouté");
                    }
                    Err(e) => warn!(path = %path.display(), error = %e, "ingestion impossible"),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => disparus.push(path),
            Err(e) => {
                warn!(path = %path.display(), error = %e, "métadonnées illisibles, morceau conservé par prudence");
            }
        }
    }
    for path in disparus {
        match lib.oublier_disparu(&path) {
            Ok(Disparu::Retire) => {
                changements.retires += 1;
                info!(path = %path.display(), "retiré de la bibliothèque");
            }
            Ok(Disparu::Deplace(vers)) => {
                changements.deplaces += 1;
                info!(de = %path.display(), vers = %vers.display(), "déplacé");
            }
            Ok(Disparu::Inconnu) => {}
            Err(e) => warn!(path = %path.display(), error = %e, "suppression impossible"),
        }
    }
    if let Err(e) = lib.reunir_graphies() {
        warn!(error = %e, "graphies non réunies");
    }
    changements
}

/// Ce que les évènements ont désigné depuis le dernier regroupement.
#[derive(Debug, Default)]
struct Attente {
    /// Des fichiers audio.
    fichiers: HashSet<PathBuf>,
    /// Le reste, peut-être des dossiers : renommer ou glisser un album ne
    /// produit qu'un évènement, sur le dossier, aucun sur ses morceaux.
    autres: HashSet<PathBuf>,
}

impl Attente {
    fn noter(&mut self, event: &Event) {
        // Une simple lecture ne change rien : inutile de relire les tags.
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        // Un dossier dont seuls le contenu ou les attributs changent
        // l'annonce aussi, mais ses fichiers ont alors leurs propres évènements.
        let dossiers = !matches!(
            event.kind,
            EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_))
        );
        for p in &event.paths {
            if is_audio(p) {
                self.fichiers.insert(p.clone());
            } else if dossiers {
                self.autres.insert(p.clone());
            }
        }
    }

    fn est_vide(&self) -> bool {
        self.fichiers.is_empty() && self.autres.is_empty()
    }

    /// Vide l'attente et rend les fichiers à traiter, ceux des dossiers
    /// compris : ce qu'un dossier présent contient de neuf, et ce que la base
    /// connaissait sous un dossier disparu.
    fn deployer(&mut self, lib: &Library) -> HashSet<PathBuf> {
        let mut fichiers = std::mem::take(&mut self.fichiers);
        let mut disparus: Vec<PathBuf> = Vec::new();
        for p in self.autres.drain() {
            match std::fs::symlink_metadata(&p) {
                Ok(m) if m.is_dir() => {
                    for e in WalkDir::new(&p).into_iter().filter_map(|e| e.ok()) {
                        if e.file_type().is_file()
                            && is_audio(e.path())
                            && !e.metadata().is_ok_and(|m| inchange(lib, e.path(), &m))
                        {
                            fichiers.insert(e.into_path());
                        }
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => disparus.push(p),
                _ => {}
            }
        }
        if !disparus.is_empty() {
            match lib.paths_under(Path::new("/")) {
                Ok(connus) => fichiers.extend(
                    connus
                        .into_iter()
                        .map(PathBuf::from)
                        .filter(|c| disparus.iter().any(|d| c.starts_with(d))),
                ),
                Err(e) => warn!(error = %e, "chemins connus illisibles"),
            }
        }
        fichiers
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tags::TrackMeta;

    /// Un chemin disparu doit sortir de la base quel que soit le type
    /// d'évènement reçu : FSEvents signale une suppression avec, entre autres,
    /// un `Modify` postérieur au `Remove`.
    #[test]
    fn flush_retire_les_chemins_disparus() {
        let lib = Library::open_in_memory().unwrap();
        let absent = PathBuf::from("/musique/disparu.flac");
        lib.upsert(&TrackMeta {
            path: absent.clone(),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(lib.count().unwrap(), 1);

        let mut pending = Attente {
            fichiers: HashSet::from([absent]),
            ..Default::default()
        };
        let changements = flush(&lib, &mut pending);

        assert_eq!(lib.count().unwrap(), 0);
        assert!(pending.est_vide());
        assert_eq!(
            changements,
            Changements {
                retires: 1,
                ..Default::default()
            }
        );
    }

    /// Un fichier copié dans une racine surveillée déclenche le rappel avec un
    /// ajout — c'est ce qui permet à l'application de recharger Écouter sans
    /// relance.
    #[test]
    fn boucle_signale_un_fichier_copie() {
        let racine =
            std::env::temp_dir().join(format!("rusty-music-watch-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&racine);
        std::fs::create_dir_all(&racine).unwrap();
        // FSEvents rend des chemins canoniques (/private/var/… sur macOS).
        let racine = racine.canonicalize().unwrap();

        let (surveillance, rx) = demarrer(&racine).unwrap();
        let (tx_chg, rx_chg) = mpsc::channel::<Changements>();
        let fil = std::thread::spawn(move || {
            let lib = Library::open_in_memory().unwrap();
            boucle(&lib, rx, |c| {
                let _ = tx_chg.send(c);
            });
        });

        // Laisser le watcher s'installer avant d'écrire.
        std::thread::sleep(Duration::from_millis(300));
        crate::scan::tests::wav_minimal(&racine.join("nouveau.wav"));

        let recu = rx_chg.recv_timeout(Duration::from_secs(15));
        drop(surveillance);
        fil.join().unwrap();
        let _ = std::fs::remove_dir_all(&racine);

        let c = recu.expect("le rappel n'a pas été appelé");
        assert_eq!(c.ajoutes, 1, "{c:?}");
        assert_eq!(c.retires, 0, "{c:?}");
    }

    /// Un album renommé, glissé dans la bibliothèque puis sorti : un seul
    /// évènement à chaque fois, sur le dossier. Les morceaux suivent, avec leur
    /// favori et leur identifiant.
    #[test]
    fn boucle_suit_les_dossiers() {
        let base =
            std::env::temp_dir().join(format!("rusty-music-dossiers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (racine, dehors) = (base.join("musique"), base.join("dehors"));
        std::fs::create_dir_all(racine.join("Album")).unwrap();
        std::fs::create_dir_all(dehors.join("Neuf")).unwrap();
        let (racine, dehors) = (
            racine.canonicalize().unwrap(),
            dehors.canonicalize().unwrap(),
        );
        crate::scan::tests::wav_minimal(&racine.join("Album/1.wav"));
        crate::scan::tests::wav_minimal(&dehors.join("Neuf/9.wav"));
        // Même contenu que l'autre : sans tags, c'est la date qui les distingue.
        std::fs::File::options()
            .write(true)
            .open(dehors.join("Neuf/9.wav"))
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(3600))
            .unwrap();

        let db = base.join("b.sqlite");
        let lib = Library::open(&db).unwrap();
        crate::scan::scan_root_jobs(&lib, &racine, 1, false).unwrap();
        let id = |p: &Path| -> Option<i64> {
            lib.conn
                .query_row(
                    "SELECT id FROM tracks WHERE path = ?1",
                    [p.to_string_lossy()],
                    |r| r.get(0),
                )
                .ok()
        };
        let avant = id(&racine.join("Album/1.wav")).unwrap();
        lib.basculer_favori(&racine.join("Album/1.wav").to_string_lossy())
            .unwrap();

        let (surveillance, rx) = demarrer(&racine).unwrap();
        let (tx, recus) = mpsc::channel::<Changements>();
        let fil = std::thread::spawn(move || {
            boucle(&Library::open(&db).unwrap(), rx, |c| {
                let _ = tx.send(c);
            });
        });
        std::thread::sleep(Duration::from_millis(300));
        let attendre = || recus.recv_timeout(Duration::from_secs(15)).expect("rappel");

        std::fs::rename(racine.join("Album"), racine.join("Album 2")).unwrap();
        assert_eq!(attendre().deplaces, 1);
        assert_eq!(id(&racine.join("Album 2/1.wav")), Some(avant));
        assert_eq!(id(&racine.join("Album/1.wav")), None);
        assert_eq!(
            lib.chemins_favoris()
                .unwrap()
                .into_iter()
                .collect::<Vec<_>>(),
            [racine.join("Album 2/1.wav").to_string_lossy().into_owned()]
        );

        std::fs::rename(dehors.join("Neuf"), racine.join("Neuf")).unwrap();
        assert_eq!(attendre().ajoutes, 1);
        assert!(id(&racine.join("Neuf/9.wav")).is_some());

        std::fs::rename(racine.join("Neuf"), dehors.join("Neuf")).unwrap();
        let c = attendre();
        assert_eq!((c.retires, c.deplaces), (1, 0), "{c:?}");

        drop(surveillance);
        fil.join().unwrap();
        let _ = std::fs::remove_dir_all(&base);
    }
}
