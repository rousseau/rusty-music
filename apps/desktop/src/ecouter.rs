// SPDX-License-Identifier: GPL-3.0-or-later
//! Commandes d'Écouter : transport, file, amélioration « E », « HD » (AERO),
//! minuteur, playlists et listes, session et touches média.

use super::*;

/// Avancement d'une régénération HD (super-résolution), sondé par l'interface.
#[derive(Clone, Default, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct AvancementSuperres {
    /// Le morceau traité, pour que l'interface sache si l'avancement est le sien.
    pub(crate) source: String,
    pub(crate) faits: usize,
    pub(crate) total: usize,
    /// Téléchargement des poids au premier usage, en octets (0 / 0 sinon).
    pub(crate) telecharges: u64,
    pub(crate) a_telecharger: u64,
}
pub(crate) type EtatSuperres = Passe<AvancementSuperres>;

/// Régénère un morceau en haute résolution (AERO) — rendu hors ligne vers le
/// cache `hd/`. Tourne dans son fil : ~30 s par minute d'audio stéréo, plus le
/// chargement du modèle au premier appel, et le téléchargement des poids
/// (156 Mo) au tout premier.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn start_superres(
    app: tauri::AppHandle,
    etat: State<Etat>,
    path: String,
) -> Result<(), String> {
    let source = PathBuf::from(&path);
    if !source.is_file() {
        return Err(format!("{path} est introuvable"));
    }
    let cible = rusty_music_superres::chemin_cache(&etat.hd, &source);
    let depart = AvancementSuperres {
        source: path.clone(),
        ..Default::default()
    };
    let deja = "une régénération est déjà en cours";
    passe::lancer(
        app,
        |e| &e.superres,
        deja,
        depart,
        move |etat| {
            let _ = std::fs::create_dir_all(&etat.hd);
            rusty_music_superres::purger_anciens(&etat.hd);

            let progres = |faits: usize, total: usize| {
                let mut s = verrou(&etat.superres);
                s.avancement.faits = faits;
                s.avancement.total = total;
            };

            let issue = (|| -> Result<f32, String> {
                let mut garde = verrou(&etat.superres_modele);
                if garde.valeur.is_none() {
                    use rusty_music_superres as sr;
                    let modele_onnx = match rusty_music_core::modeles::trouver(sr::POIDS_FICHIER) {
                        Some(p) => p,
                        None => rusty_music_core::modeles::telecharger(
                            sr::POIDS_FICHIER,
                            sr::POIDS_URL,
                            sr::POIDS_OCTETS,
                            Some(sr::POIDS_SHA256),
                            |recus, attendus| {
                                let mut s = verrou(&etat.superres);
                                s.avancement.telecharges = recus;
                                s.avancement.a_telecharger = attendus.unwrap_or(sr::POIDS_OCTETS);
                            },
                        )
                        .map_err(|e| format!("téléchargement du modèle : {e}"))?,
                    };
                    garde.valeur =
                        Some(sr::Modele::charger(&modele_onnx).map_err(|e| e.to_string())?);
                }
                let modele = garde.valeur.as_mut().expect("modèle chargé");
                let resultat = rusty_music_superres::regenerer(&source, &cible, modele, progres);
                garde.touche = Some(Instant::now());
                resultat.map_err(|e| e.to_string())
            })();

            let bilan = match issue {
                // Le spectre de la source est conservé (mélange HF), donc le HD ne
                // peut pas ternir ; mais au-dessus de ~16 kHz de coupure il n'a
                // presque rien à ajouter — autant le dire.
                Ok(coupure) if coupure >= 16_000.0 => format!(
                    "régénéré, mais la source monte déjà à {} kHz — le HD n'ajoute presque rien",
                    (coupure / 1000.0).round() as i32
                ),
                Ok(_) => "régénéré en HD".to_string(),
                Err(e) => {
                    let _ = std::fs::remove_file(&cible);
                    format!("échec : {e}")
                }
            };
            tracing::info!(%bilan, source = %path, "régénération HD terminée");
            bilan
        },
    )
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn superres_state(etat: State<Etat>) -> Result<EtatSuperres, String> {
    Ok(verrou(&etat.superres).clone())
}

/// Vrai si le morceau a déjà une version HD en cache.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn superres_disponible(etat: State<Etat>, path: String) -> Result<bool, String> {
    Ok(rusty_music_superres::chemin_cache(&etat.hd, Path::new(&path)).is_file())
}

/// Active/coupe la lecture des versions HD (quand elles existent). Réouvre le
/// morceau en cours en tâche de fond, comme le bouton « E ».
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn set_lecture_hd(app: tauri::AppHandle, actif: bool) -> Result<(), String> {
    rusty_music_superres::set_lecture_hd(actif);
    rouvrir_courant(app);
    Ok(())
}

/// Une demande à la fois, la dernière : ce que [`rouvrir_courant`] fait tourner
/// dans son fil.
///
/// Chaque clic lançait son propre décodage du morceau entier. Dix bascules
/// rapides en faisaient dix de front, et c'est le dernier **fini** qui
/// s'imposait, pas le dernier demandé.
#[derive(Default)]
pub(crate) struct DerniereDemande(Mutex<Demande>);

#[derive(Default)]
struct Demande {
    en_attente: bool,
    au_travail: bool,
}

impl DerniereDemande {
    /// Note une demande. Vrai si personne ne travaille : à l'appelant de
    /// lancer le fil qui les servira.
    fn deposer(&self) -> bool {
        let mut d = verrou(&self.0);
        d.en_attente = true;
        !std::mem::replace(&mut d.au_travail, true)
    }

    /// Prend la demande en attente ; faux, et le fil doit s'arrêter, s'il n'y en
    /// a plus.
    fn prendre(&self) -> bool {
        let mut d = verrou(&self.0);
        let prise = std::mem::take(&mut d.en_attente);
        d.au_travail = prise;
        prise
    }

    /// Une demande plus récente attend : le travail en cours est périmé.
    fn depassee(&self) -> bool {
        verrou(&self.0).en_attente
    }
}

/// Rouvre le morceau en cours à sa position, avec les réglages du moment
/// (« E », version HD, normalisation). En tâche de fond : le son continue
/// pendant le décodage, puis on bascule sans coupure. Le préchargement se
/// reconstruit tout seul au sondage suivant.
pub(crate) fn rouvrir_courant(app: tauri::AppHandle) {
    if !app.state::<Etat>().reouverture.deposer() {
        return;
    }
    std::thread::spawn(move || {
        let etat = app.state::<Etat>();
        while etat.reouverture.prendre() {
            // Une panique du décodeur ne doit pas laisser la place prise.
            if let Err(e) = rusty_music_core::panique::sans_panique(|| rouvrir(&etat)) {
                tracing::warn!(erreur = %e, "réouverture du morceau en cours : panique");
            }
        }
    });
}

fn rouvrir(etat: &Etat) {
    let Some(chemin) = verrou(&etat.player).current().map(Path::to_path_buf) else {
        return;
    };
    // Hors du verrou `player` : `ouvrir` lit le disque et décode.
    let gain = gain_pour(etat, &chemin);
    let ouvert = rusty_music_superres::resoudre(&etat.hd, &chemin);
    let source = match rusty_music_player::ouvrir(&ouvert, gain) {
        Ok(source) => source,
        Err(e) => {
            tracing::warn!(error = %e, "réouverture du morceau en cours impossible");
            return;
        }
    };
    if etat.reouverture.depassee() {
        return;
    }
    if let Err(e) = verrou(&etat.player).remplacer_courant(&chemin, source) {
        tracing::warn!(error = %e, "bascule du morceau en cours impossible");
    }
}

/// Taille du cache HD et nombre de morceaux régénérés.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn superres_cache(etat: State<Etat>) -> Result<(u64, usize), String> {
    let dossier = &etat.hd;
    let mut octets = 0;
    let mut n = 0;
    if let Ok(entrees) = std::fs::read_dir(dossier) {
        for e in entrees.flatten() {
            if let Ok(m) = e.metadata() {
                octets += m.len();
                n += 1;
            }
        }
    }
    Ok((octets, n))
}

/// Vide le cache HD.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn vider_cache_hd(etat: State<Etat>) -> Result<(), String> {
    if etat.hd.is_dir() {
        std::fs::remove_dir_all(&etat.hd).map_err(echec)?;
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct EtatLecture {
    current: Option<String>,
    paused: bool,
    finished: bool,
    position_ms: u64,
    remaining: usize,
    volume: f32,
    /// « aucune », « toutes » ou « une » — reflète `set_repetition`.
    repetition: &'static str,
    alea: bool,
    /// Rang de la file à partir duquel elle peut encore être mélangée ou
    /// réordonnée — voir `rusty_music_player::Player::verrou`.
    verrou: usize,
    /// Pistes sautées depuis le sondage précédent parce qu'elles ne s'ouvraient
    /// pas — relevées une seule fois, l'interface les montre dans le transport.
    ignorees: Vec<PisteIgnoree>,
    /// Minuteur d'arrêt armé, avec ce qu'il reste — l'interface l'affiche.
    minuteur: Option<minuteur::EtatMinuteur>,
    /// Un multipiste de stems est chargé. L'interface s'y aligne : c'est le
    /// moteur qui sait ce qui sonne, pas la copie qu'elle en garde.
    stems: bool,
    /// La lecture ne progressait pas, même après réouverture de la sortie :
    /// le moteur s'est mis en pause. Relevé une seule fois ; l'interface dit
    /// de relancer l'app (`Player::surveiller_sortie`).
    sortie_muette: bool,
}

/// Une piste que le lecteur a sautée : fichier disparu, corrompu ou non décodé.
#[derive(serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct PisteIgnoree {
    path: String,
    raison: String,
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn play(etat: State<Etat>, paths: Vec<String>) -> Result<(), String> {
    let chemins: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    couper_stems(&etat);
    verrou(&etat.player).play(&chemins).map_err(echec)
}

/// Comme `play`, mais ne redémarre pas si le premier morceau ne change pas —
/// la régénération d'un chemin sur la carte (bruit, « Autre tirage »).
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn set_queue(etat: State<Etat>, paths: Vec<String>) -> Result<(), String> {
    let chemins: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let stems_coupes = couper_stems(&etat);
    let mut player = verrou(&etat.player);
    player.set_queue(&chemins).map_err(echec)?;
    // Même départ que la file en cours : `set_queue` ne redémarre rien, et le
    // lecteur est resté en pause là où `stems_play` l'avait laissé.
    if stems_coupes {
        player.resume();
    }
    Ok(())
}

/// Remplace la file par `paths` en gardant la piste écoutée sans coupure.
///
/// Le bouton ✦ « playlist dans l'esprit de ce morceau » : la nouvelle liste
/// part du morceau en cours et doit vraiment enchaîner dès le suivant.
/// `set_queue` gardait le préchargement de l'ancienne file — un ou deux
/// morceaux des résultats de recherche se glissaient avant la playlist.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn remplacer_file(etat: State<Etat>, paths: Vec<String>) -> Result<(), String> {
    let chemins: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let stems_coupes = couper_stems(&etat);

    let courant = verrou(&etat.player)
        .current()
        .map(std::path::Path::to_path_buf);

    // Tête de file différente de ce qu'on écoute (ou rien en lecture) :
    // `play` suffit, rien à rouvrir.
    if courant.as_deref() != chemins.first().map(PathBuf::as_path) {
        return verrou(&etat.player).play(&chemins).map_err(echec);
    }
    let chemin = courant.expect("tête de file == piste en cours");

    // Hors du verrou `player` : `ouvrir` peut lire le disque plusieurs
    // secondes. Même précaution que la bascule d'amélioration et le
    // préchargement.
    let gain = gain_pour(&etat, &chemin);
    let ouvert = rusty_music_superres::resoudre(&etat.hd, &chemin);
    let source = rusty_music_player::ouvrir(&ouvert, gain).map_err(echec)?;
    let mut player = verrou(&etat.player);
    player.rebrancher_file(&chemins, source).map_err(echec)?;
    // `rebrancher_file` garde l'état de pause : après des stems, le lecteur est
    // en pause, et « jouer cette playlist » doit sonner.
    if stems_coupes {
        player.resume();
    }
    Ok(())
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn toggle_pause(etat: State<Etat>) -> Result<bool, String> {
    let stems_coupes = couper_stems(&etat);
    let player = verrou(&etat.player);
    // Des stems chargés, c'est le lecteur en pause : demander la lecture au
    // lecteur ordinaire, c'est lui rendre la main, pas alterner.
    if stems_coupes || player.is_paused() {
        player.resume();
    } else {
        player.pause();
    }
    Ok(player.is_paused())
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn skip(etat: State<Etat>) -> Result<(), String> {
    let stems_coupes = couper_stems(&etat);
    let mut player = verrou(&etat.player);
    player.skip();
    // ⏭ pendant des stems : le lecteur est en pause depuis `stems_play`, et
    // passer au suivant ne le relance pas.
    if stems_coupes {
        player.resume();
    }
    Ok(())
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn previous(etat: State<Etat>) -> Result<(), String> {
    // `previous` recharge la file et relance le lecteur : sans couper les
    // stems avant, le morceau d'origine sonnait par-dessus eux.
    couper_stems(&etat);
    verrou(&etat.player).previous().map_err(echec)
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn jump_to(etat: State<Etat>, index: usize) -> Result<(), String> {
    couper_stems(&etat);
    verrou(&etat.player).jump_to(index).map_err(echec)
}

/// File d'attente dans l'ordre courant — après un mélange ou une
/// ré-ordonnance manuelle, c'est le seul moyen fiable pour l'interface de
/// savoir ce que le moteur a réellement retenu (`set_alea`/`deplacer_file`
/// l'ignorent silencieusement quand la piste visée est déjà confiée à la
/// sortie).
pub(crate) fn file_en_chaines(player: &rusty_music_player::Player) -> Vec<String> {
    player
        .queue()
        .iter()
        .map(|p| p.display().to_string())
        .collect()
}

/// Bascule l'aléatoire du panneau « file d'attente ». Rend la file dans son
/// ordre effectif : mélangée à l'activation, restaurée à la désactivation.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn set_alea(etat: State<Etat>, actif: bool) -> Result<Vec<String>, String> {
    let mut player = verrou(&etat.player);
    player.set_alea(actif);
    Ok(file_en_chaines(&player))
}

/// Répétition du panneau « file d'attente » — `mode` vaut « aucune »,
/// « toutes » ou « une ».
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn set_repetition(etat: State<Etat>, mode: String) -> Result<(), String> {
    let mode = match mode.as_str() {
        "toutes" => rusty_music_player::Repetition::Toutes,
        "une" => rusty_music_player::Repetition::Une,
        _ => rusty_music_player::Repetition::Aucune,
    };
    verrou(&etat.player).set_repetition(mode);
    Ok(())
}

/// Déplace une piste de la file — la ré-ordonnance manuelle par
/// glisser-déposer du panneau. Rend la file dans son ordre effectif : voir
/// [`file_en_chaines`].
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn deplacer_file(etat: State<Etat>, de: usize, a: usize) -> Result<Vec<String>, String> {
    let mut player = verrou(&etat.player);
    player.deplacer(de, a);
    Ok(file_en_chaines(&player))
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn seek(etat: State<Etat>, position_ms: u64) -> Result<(), String> {
    verrou(&etat.player)
        .seek(std::time::Duration::from_millis(position_ms))
        .map_err(echec)
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn set_volume(etat: State<Etat>, volume: f32) -> Result<(), String> {
    verrou(&etat.player).set_volume(volume);
    // Le même curseur commande les stems quand ils ont la main.
    if let Some(m) = verrou(&etat.stems).as_ref() {
        m.set_volume(volume);
    }
    Ok(())
}

/// Bouton « E » : active/coupe l'amélioration du son (excitation
/// psychoacoustique) et, si fourni, règle son intensité (`0.0`..=`1.0`). Si un
/// morceau joue, il est réouvert **en tâche de fond** à la même position — le
/// son en cours continue pendant le décodage, puis on bascule sans coupure. Le
/// préchargement se reconstruit tout seul au sondage suivant, avec la nouvelle
/// version.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn set_amelioration(
    app: tauri::AppHandle,
    actif: bool,
    intensite: Option<f32>,
) -> Result<(), String> {
    let ame = rusty_music_player::amelioration();
    ame.set_actif(actif);
    if let Some(i) = intensite {
        ame.set_intensite(i);
    }
    rouvrir_courant(app);
    Ok(())
}

/// L'état du disque en mode scratch, rendu à chaque geste (~60 Hz).
#[derive(serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct EtatScratch {
    /// Le mode est armé côté moteur. `false` : il en est sorti (autre piste,
    /// fin du morceau, « E »…), l'interface désarme le disque.
    pub(crate) actif: bool,
    /// Tête du disque, en millisecondes (fractionnaires : l'angle du dessin).
    pub(crate) position_ms: f64,
    /// Vitesse lissée du disque (1 = nominale, négative = marche arrière).
    pub(crate) vitesse: f32,
    /// Délai entre la dernière vitesse déposée et sa relève par le fil audio,
    /// en microsecondes.
    pub(crate) latence_us: u64,
    /// Latence de la sortie (tampon et appareil), en microsecondes.
    pub(crate) latence_sortie_us: u64,
}

fn etat_scratch(e: Option<rusty_music_player::scratch::EtatDisque>) -> EtatScratch {
    match e {
        Some(e) => EtatScratch {
            actif: true,
            position_ms: e.position.as_secs_f64() * 1000.0,
            vitesse: e.vitesse,
            latence_us: e.latence_main.as_micros() as u64,
            latence_sortie_us: rusty_music_player::latence_sortie().as_micros() as u64,
        },
        None => EtatScratch {
            actif: false,
            position_ms: 0.0,
            vitesse: 0.0,
            latence_us: 0,
            latence_sortie_us: 0,
        },
    }
}

/// Arme le mode scratch du vinyle sur le morceau en cours : il est décodé en
/// mémoire hors du verrou (comme `ouvrir`, « E » et HD compris), puis la
/// source à vitesse signée prend la place du lecteur, à sa position. Refusé
/// pendant des stems : le vinyle est celui du lecteur ordinaire.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn scratch_entrer(etat: State<Etat>) -> Result<EtatScratch, String> {
    if verrou(&etat.stems).is_some() {
        return Err("le scratch ne joue pas les stems".into());
    }
    let Some((courant, ouvert, gain)) = verrou(&etat.player).a_scratcher() else {
        return Ok(etat_scratch(None));
    };
    let disque =
        rusty_music_player::scratch::Disque::decoder(&ouvert, gain).map_err(|e| e.to_string())?;
    let mut player = verrou(&etat.player);
    player.entrer_scratch(&courant, disque);
    let rendu = etat_scratch(player.main_scratch(None));
    crate::trackpad::armer(rendu.actif);
    Ok(rendu)
}

/// La main sur le disque : `vitesse` (1 = nominale, négative = arrière), ou
/// `None` quand elle se lève — le moteur reprend. Rend l'état du disque.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn scratch_main(etat: State<Etat>, vitesse: Option<f32>) -> EtatScratch {
    let mut player = verrou(&etat.player);
    player.entretenir_scratch();
    let rendu = etat_scratch(player.main_scratch(vitesse));
    if !rendu.actif {
        crate::trackpad::armer(false);
    }
    rendu
}

/// Quitte le mode scratch : la lecture reprend là où le disque s'est arrêté.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn scratch_sortir(etat: State<Etat>) -> Result<(), String> {
    crate::trackpad::armer(false);
    verrou(&etat.player)
        .sortir_scratch()
        .map_err(|e| e.to_string())
}

/// Précharge la piste suivante dans la file, si la réserve n'est pas pleine.
///
/// En trois temps plutôt qu'un `player.completer()` verrou tenu : la lecture
/// disque de `ouvrir` peut prendre plusieurs secondes sur la carte SD, et ce
/// verrou est aussi celui de `toggle_pause` — le tenir pendant l'I/O rendrait
/// le bouton lecture/pause silencieusement peu réactif le temps qu'une piste
/// suivante se précharge.
///
/// Appelée à la fois par [`playback_state`] (sondage de l'interface) et par
/// le fil de fond démarré dans `main` : la fenêtre en arrière-plan ou
/// minimisée fait ralentir voire suspendre les temporisateurs JS de la
/// webview (WKWebView sur macOS), et avec elle le seul sondage — la lecture
/// s'arrêtait alors en fin de piste jusqu'à ramener l'appli au premier plan.
/// Le fil de fond n'a pas ce problème : il tourne côté natif, indépendamment
/// de la visibilité de la fenêtre.
///
/// **Un seul appel à la fois** (`Etat::precharge`, `try_lock`). Ces deux
/// appelants se croisent : `a_precharger` avance `prochain` avant que le
/// fichier soit ouvert, et la sortie ne compte la piste qu'une fois ajoutée —
/// pendant les ~1 s de décodage, un second appel voyait encore la réserve
/// vide et prenait la piste d'après. Les deux arrivaient dans l'ordre où elles
/// finissaient de décoder : sur un album, la piste 3 (plus courte) pouvait
/// passer avant la 2, que ⏭ semblait alors « sauter ». Le second appelant
/// passe son tour ; le battement suivant réessaiera.
pub(crate) fn precharger_suivante(etat: &Etat) -> Result<(), String> {
    let Ok(_seul) = etat.precharge.try_lock() else {
        return Ok(());
    };
    let Some(p) = verrou(&etat.player).preparer_suivante() else {
        return Ok(());
    };
    let ouverte = p.ouvrir(gain_pour(etat, &p.piste));
    verrou(&etat.player).poser_suivante(&p, ouverte);
    Ok(())
}

/// Sondé par l'interface : `rodio` ne pousse pas d'évènements.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn playback_state(etat: State<Etat>) -> Result<EtatLecture, String> {
    precharger_suivante(&etat)?;
    verrou(&etat.player).entretenir_scratch();
    // Avant de tenir le verrou du lecteur : le minuteur le prend lui-même, et
    // aucune commande ne tient les stems et le lecteur à la fois.
    let minuteur = etat_du_minuteur(&etat);
    let stems = verrou(&etat.stems).is_some();
    let mut player = verrou(&etat.player);
    let sortie_muette = player.surveiller_sortie();
    let ignorees = player
        .prendre_echecs()
        .into_iter()
        .map(|e| PisteIgnoree {
            path: e.chemin.display().to_string(),
            raison: e.raison,
        })
        .collect();
    Ok(EtatLecture {
        current: player.current().map(|p| p.display().to_string()),
        paused: player.is_paused(),
        finished: player.is_finished(),
        position_ms: player.position().as_millis() as u64,
        remaining: player.remaining(),
        volume: player.volume(),
        repetition: player.repetition().nom(),
        alea: player.alea(),
        verrou: player.verrou(),
        ignorees,
        minuteur,
        stems,
        sortie_muette,
    })
}

/// Photo du lecteur pour le minuteur. La durée est celle que le lecteur a
/// **décodée** (`Player::duree_courante`), pas celle de la base : c'est la fin
/// qu'on entend, et c'est elle que le minuteur vise.
pub(crate) fn photo_lecteur(etat: &Etat) -> minuteur::Lecteur {
    let p = verrou(&etat.player);
    minuteur::Lecteur {
        courant: p.current().map(Path::to_path_buf),
        position: p.position(),
        duree: p.duree_courante(),
        volume: p.volume(),
        repetition_une: p.repetition() == rusty_music_player::Repetition::Une,
    }
}

/// Ce que le minuteur armé affiche, ou `None` s'il n'y en a pas.
pub(crate) fn etat_du_minuteur(etat: &Etat) -> Option<minuteur::EtatMinuteur> {
    let garde = verrou(&etat.minuteur);
    let m = garde.as_ref()?;
    let lecteur = photo_lecteur(etat);
    Some(m.etat(std::time::Instant::now(), &lecteur))
}

/// Applique au lecteur ce que le minuteur demande.
pub(crate) fn appliquer_minuteur(etat: &Etat, action: minuteur::Action) {
    use minuteur::Action;
    match action {
        Action::Rien => {}
        Action::Volume(v) => verrou(&etat.player).set_volume(v),
        Action::Pause { rendre_volume } => {
            let mut p = verrou(&etat.player);
            p.pause();
            // Pause d'abord : remettre le volume avant ferait entendre la
            // reprise du son pendant un instant.
            if let Some(v) = rendre_volume {
                p.set_volume(v);
            }
        }
        Action::Annuler { rendre_volume } => {
            if let Some(v) = rendre_volume {
                verrou(&etat.player).set_volume(v);
            }
        }
    }
}

/// Un tour de surveillance : fait avancer le minuteur armé et rend le délai
/// avant le suivant (500 ms tant qu'aucun n'est armé).
pub(crate) fn surveiller_minuteur(etat: &Etat) -> Duration {
    let mut garde = verrou(&etat.minuteur);
    let Some(m) = garde.as_mut() else {
        return Duration::from_millis(500);
    };
    let lecteur = photo_lecteur(etat);
    let (action, fini) = m.avancer(std::time::Instant::now(), &lecteur);
    let attente = m.battement(&lecteur);
    if fini {
        *garde = None;
    }
    appliquer_minuteur(etat, action);
    attente
}

/// Les morceaux de l'album du morceau en cours qui restent dans la file, dans
/// l'ordre, morceau en cours en tête : la suite ininterrompue de pistes du même
/// album. Sans album connu, le morceau en cours seul.
pub(crate) fn album_a_venir(etat: &Etat, courant: &Path) -> Vec<PathBuf> {
    let a_venir: Vec<String> = {
        let p = verrou(&etat.player);
        let queue = p.queue();
        let debut = queue.iter().position(|c| c == courant).unwrap_or(0);
        queue[debut..]
            .iter()
            .map(|c| c.display().to_string())
            .collect()
    };
    let Ok(pistes) = verrou(&etat.lib).pistes_par_chemins(&a_venir) else {
        return vec![courant.to_path_buf()];
    };
    let Some(album) = pistes.first().and_then(|t| t.album.clone()) else {
        return vec![courant.to_path_buf()];
    };
    pistes
        .iter()
        .take_while(|t| t.album.as_deref() == Some(album.as_str()))
        .map(|t| PathBuf::from(&t.path))
        .collect()
}

/// Arme le minuteur d'arrêt. `mode` : « duree » (avec `minutes`), « piste » ou
/// « album ». Remplace le minuteur précédent, en rendant son volume s'il était
/// en plein fondu.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn minuteur_demarrer(
    etat: State<Etat>,
    mode: String,
    minutes: Option<u64>,
) -> Result<Option<minuteur::EtatMinuteur>, String> {
    let lecteur = photo_lecteur(&etat);
    let maintenant = std::time::Instant::now();
    let rien_ne_joue = || "rien ne joue : pas de morceau à finir".to_string();
    let nouveau = match mode.as_str() {
        "duree" => {
            let m = minutes
                .filter(|m| (1..=24 * 60).contains(m))
                .ok_or("durée du minuteur invalide")?;
            minuteur::Minuteur::dans(maintenant, Duration::from_secs(m * 60))
        }
        "piste" => minuteur::Minuteur::fin_de_piste(
            lecteur.courant.clone().ok_or_else(rien_ne_joue)?,
            lecteur.position,
        ),
        "album" => {
            let courant = lecteur.courant.clone().ok_or_else(rien_ne_joue)?;
            minuteur::Minuteur::fin_d_album(album_a_venir(&etat, &courant), lecteur.position)
                .ok_or_else(rien_ne_joue)?
        }
        autre => return Err(format!("mode de minuteur inconnu : {autre}")),
    };
    let affichage = nouveau.etat(maintenant, &lecteur);
    let mut garde = verrou(&etat.minuteur);
    if let Some(v) = garde.take().and_then(|ancien| ancien.annuler()) {
        verrou(&etat.player).set_volume(v);
    }
    *garde = Some(nouveau);
    Ok(Some(affichage))
}

/// Désarme le minuteur ; rend le volume s'il était en plein fondu.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn minuteur_annuler(etat: State<Etat>) {
    if let Some(v) = verrou(&etat.minuteur).take().and_then(|m| m.annuler()) {
        verrou(&etat.player).set_volume(v);
    }
}

/// Le minuteur armé et ce qu'il reste, ou `None`.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn minuteur_etat(etat: State<Etat>) -> Option<minuteur::EtatMinuteur> {
    etat_du_minuteur(&etat)
}

/// La file du lecteur, avec les métadonnées de la bibliothèque, dans l'ordre
/// du moteur. Sert à l'interface quand elle ne la connaît pas — au lancement,
/// après la reprise de session, le lecteur tient une file que la webview n'a
/// jamais vue.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn file_courante(etat: State<Etat>) -> Result<Vec<TrackRow>, String> {
    let chemins: Vec<String> = verrou(&etat.player)
        .queue()
        .iter()
        .map(|p| p.display().to_string())
        .collect();
    verrou(&etat.lib)
        .pistes_par_chemins(&chemins)
        .map_err(echec)
}

/// Les playlists enregistrées, la plus récemment modifiée d'abord.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn playlists(etat: State<Etat>) -> Result<Vec<PlaylistRow>, String> {
    verrou(&etat.lib).playlists().map_err(echec)
}

/// Enregistre `paths` (la file, dans l'ordre) sous le nom `nom`. `origine` dit
/// d'où elle vient quand l'interface le sait (la demande faite à Lama…).
/// Rend l'identifiant de la playlist.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn creer_playlist(
    etat: State<Etat>,
    nom: String,
    origine: Option<String>,
    paths: Vec<String>,
) -> Result<i64, String> {
    if paths.is_empty() {
        return Err("la file est vide : il n'y a rien à enregistrer".into());
    }
    verrou(&etat.lib)
        .creer_playlist(&nom, origine.as_deref(), &paths)
        .map_err(echec)
}

/// Les pistes de la playlist `id` que la bibliothèque connaît encore, dans
/// l'ordre enregistré.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn playlist_pistes(etat: State<Etat>, id: i64) -> Result<Vec<TrackRow>, String> {
    verrou(&etat.lib).pistes_de_playlist(id).map_err(echec)
}

/// Bascule le favori du morceau `path` ; rend son nouvel état.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn basculer_favori(etat: State<Etat>, path: String) -> Result<bool, String> {
    verrou(&etat.lib).basculer_favori(&path).map_err(echec)
}

/// Les chemins des favoris : l'interface en tient l'ensemble pour marquer les
/// lignes (un favori est un chemin, pas un identifiant — voir `memoire.rs`).
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn favoris(etat: State<Etat>) -> Result<Vec<String>, String> {
    verrou(&etat.lib).chemins_favoris().map_err(echec)
}

/// La page d'accueil d'Écouter (`docs/plan-ecouter-accueil.md`) : l'album à
/// la une et les rangées du jour `date` (AAAA-MM-JJ, **date locale de
/// l'interface** : le moteur ne connaît pas le fuseau). `decalages` compte les
/// « ↻ » de chaque rangée, par id.
///
/// Sur sa propre connexion, comme le scan : le premier calcul d'une session
/// prend quelques secondes (`docs/journal.md`, A1), pendant lesquelles le
/// verrou de `etat.lib` aurait fait attendre tout le reste (grille, pochettes,
/// lecture). La partie lourde reste en cache d'un appel à l'autre
/// (`accueil.rs`, clé par chemin de base).
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn accueil(
    etat: State<Etat>,
    date: String,
    decalages: HashMap<String, u32>,
) -> Result<rusty_music_core::accueil::PageAccueil, String> {
    Library::open(&etat.db)
        .and_then(|lib| lib.page_accueil(rusty_music_analysis::passe::MODELE, &date, &decalages))
        .map_err(echec)
}

/// L'image large de l'artiste de l'album à la une (A3), en `data:` URI : un
/// fond TheAudioDB (`fond_par_mbid`), résolu par MBID d'artiste, jamais par
/// nom. Même cache disque que les photos de Découvrir (`<données>/pochettes`,
/// clé `tadb-fond-<mbid>`) : une image trouvée y reste, un « pas d'image »
/// périme après 30 jours, une panne n'est jamais écrite. Le réglage « pochettes
/// cherchées en ligne » coupé, seul le cache répond.
///
/// `Ok(None)` : pas d'image, l'interface garde le dégradé de la pochette.
/// `Err` : panne réseau, à redemander plus tard.
#[tauri::command]
#[cfg_attr(test, specta::specta)]
pub(crate) async fn accueil_fond(
    etat: State<'_, Etat>,
    mbid: String,
) -> Result<Option<String>, String> {
    // Il sert de nom de fichier de cache et part dans une URL.
    if mbid.len() != 36 || !mbid.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("identifiant d'artiste invalide".into());
    }
    let dossier_cache = etat.db.with_file_name("pochettes");
    tauri::async_runtime::spawn_blocking(move || {
        let cle = format!("tadb-fond-{mbid}");
        if !pochettes_en_ligne() {
            return Ok(lire_cache_pochette(&dossier_cache, &cle).flatten());
        }
        match source_de_pochette(&dossier_cache, &cle, || theaudiodb().fond_par_mbid(&mbid)) {
            Reponse::Image(v) => Ok(Some(v)),
            Reponse::Non => Ok(None),
            Reponse::Panne => Err("image de l'artiste indisponible (panne réseau)".to_string()),
        }
    })
    .await
    .map_err(echec)?
}

/// Les listes calculées à partir des écoutes (récents, plus écoutés, oubliés,
/// favoris)
/// qui ne sont pas vides, pour la tête de la vue Playlists.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn listes_intelligentes(etat: State<Etat>) -> Result<Vec<ListeIntelligente>, String> {
    verrou(&etat.lib).listes_intelligentes().map_err(echec)
}

/// Les pistes d'une liste calculée (`quoi` : « recents », « plus-ecoutes »,
/// « oublies », « favoris »).
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn liste_intelligente(etat: State<Etat>, quoi: String) -> Result<Vec<TrackRow>, String> {
    verrou(&etat.lib)
        .liste_intelligente(&quoi)
        .map_err(echec)?
        .ok_or_else(|| format!("liste inconnue : {quoi}"))
}

/// Écrit la playlist `id` en `.m3u8` dans `dossier` (celui que l'utilisateur a
/// choisi) et rend le chemin du fichier. Les pistes que la bibliothèque ne
/// connaît plus n'y figurent pas. N'écrase jamais un fichier existant.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn exporter_playlist(
    etat: State<Etat>,
    id: i64,
    dossier: String,
) -> Result<String, String> {
    let (nom, pistes) = {
        let lib = verrou(&etat.lib);
        let nom = lib
            .playlists()
            .map_err(echec)?
            .into_iter()
            .find(|p| p.id == id)
            .map(|p| p.nom)
            .ok_or("cette playlist n'existe plus")?;
        (nom, lib.pistes_de_playlist(id).map_err(echec)?)
    };
    if pistes.is_empty() {
        return Err("aucune piste de cette playlist n'est dans la bibliothèque".into());
    }
    rusty_music_core::playlists::ecrire_m3u8(Path::new(&dossier), &nom, &pistes)
        .map(|p| p.display().to_string())
        .map_err(echec)
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn renommer_playlist(etat: State<Etat>, id: i64, nom: String) -> Result<(), String> {
    match verrou(&etat.lib)
        .renommer_playlist(id, &nom)
        .map_err(echec)?
    {
        true => Ok(()),
        false => Err("cette playlist n'existe plus".into()),
    }
}

#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn supprimer_playlist(etat: State<Etat>, id: i64) -> Result<(), String> {
    match verrou(&etat.lib).supprimer_playlist(id).map_err(echec)? {
        true => Ok(()),
        false => Err("cette playlist n'existe plus".into()),
    }
}

/// P1 : une retouche de playlist rendue en message clair pour l'interface.
fn issue_edition(issue: EditionPlaylist) -> Result<(), String> {
    match issue {
        EditionPlaylist::Faite => Ok(()),
        EditionPlaylist::Inconnue => Err("cette playlist n'existe plus".into()),
        EditionPlaylist::Perimee => {
            Err("la playlist a changé entre-temps : elle est rouverte telle qu'elle est".into())
        }
    }
}

/// Crée une playlist vide nommée `nom`, ou remplie de `paths` s'il y en a
/// (« Nouvelle playlist… » d'un menu d'ajout). Rend son identifiant.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn nouvelle_playlist(
    etat: State<Etat>,
    nom: String,
    paths: Vec<String>,
) -> Result<i64, String> {
    let lib = verrou(&etat.lib);
    let id = lib.creer_playlist(&nom, None, &[]).map_err(echec)?;
    if !paths.is_empty() {
        lib.ajouter_a_playlist(id, &paths).map_err(echec)?;
    }
    Ok(id)
}

/// Ajoute `paths` à la fin de la playlist `id`, sans doublon.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn ajouter_a_playlist(
    etat: State<Etat>,
    id: i64,
    paths: Vec<String>,
) -> Result<AjoutPlaylist, String> {
    verrou(&etat.lib)
        .ajouter_a_playlist(id, &paths)
        .map_err(echec)?
        .ok_or_else(|| "cette playlist n'existe plus".into())
}

/// Retire la piste affichée au rang `rang` (qui doit être `path`).
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn retirer_de_playlist(
    etat: State<Etat>,
    id: i64,
    rang: u32,
    path: String,
) -> Result<(), String> {
    issue_edition(
        verrou(&etat.lib)
            .retirer_de_playlist(id, rang as usize, &path)
            .map_err(echec)?,
    )
}

/// Remet `path` au rang affiché `rang` : l'annulation d'un retrait.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn remettre_dans_playlist(
    etat: State<Etat>,
    id: i64,
    rang: u32,
    path: String,
) -> Result<(), String> {
    issue_edition(
        verrou(&etat.lib)
            .inserer_dans_playlist(id, rang as usize, &path)
            .map_err(echec)?,
    )
}

/// Déplace la piste affichée du rang `de` au rang `a` (qui doit être `path`).
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn deplacer_dans_playlist(
    etat: State<Etat>,
    id: i64,
    de: u32,
    a: u32,
    path: String,
) -> Result<(), String> {
    issue_edition(
        verrou(&etat.lib)
            .deplacer_dans_playlist(id, de as usize, a as usize, &path)
            .map_err(echec)?,
    )
}

/// Branche [`SuiviEcoute::avancer`] sur le lecteur et la base. Appelé par le fil
/// de fond : côté natif, donc exact même fenêtre masquée. Rend l'identifiant
/// du morceau dont l'écoute vient d'être notée.
pub(crate) fn suivre_ecoute(etat: &Etat, s: &mut SuiviEcoute) -> Option<i64> {
    let ecoule = s.battement();
    let (courant, en_pause, position) = {
        let p = verrou(&etat.player);
        (
            p.current().map(Path::to_path_buf),
            p.is_paused(),
            p.position(),
        )
    };
    let ecoute = s.avancer(courant, en_pause, position, ecoule, |c| {
        verrou(&etat.lib)
            .pistes_par_chemins(&[c.display().to_string()])
            .ok()
            .and_then(|v| v.first().and_then(|t| t.duration_ms))
    });
    let chemin = ecoute?.display().to_string();
    let lib = verrou(&etat.lib);
    if let Err(e) = lib.noter_ecoute(&chemin) {
        tracing::warn!(erreur = %e, "écoute non enregistrée");
        return None;
    }
    lib.pistes_par_chemins(&[chemin])
        .ok()
        .and_then(|v| v.first().map(|t| t.id))
}

/// Ce que [`sauvegarder_session`] a déjà écrit de la file : tant qu'elle ne
/// change pas, seules la position et les réglages sont mis à jour — une file
/// de plusieurs milliers de pistes n'est pas réécrite toutes les cinq
/// secondes.
#[derive(Default)]
pub(crate) struct MemoSession {
    empreinte_file: Option<u64>,
}

/// Retient la lecture en cours pour la reprise de session (`Library::session`).
/// Sans effet quand rien ne joue : on ne remplace pas une session valable par
/// du vide.
pub(crate) fn sauvegarder_session(etat: &Etat, memo: &mut MemoSession) -> Result<(), String> {
    use std::hash::{Hash, Hasher};
    let Some(mut i) = verrou(&etat.player).instantane() else {
        return Ok(());
    };
    // Pendant le fondu d'un minuteur, le volume du lecteur est en train de
    // baisser : c'est le volume d'avant qu'on retient, sans quoi on le
    // retrouverait presque éteint au lancement suivant.
    if let Some(nominal) = verrou(&etat.minuteur)
        .as_ref()
        .and_then(minuteur::Minuteur::volume_nominal)
    {
        i.volume = nominal;
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    i.file.hash(&mut h);
    i.avant_melange.hash(&mut h);
    let empreinte = h.finish();
    let repetition = i.repetition.nom();
    let position_ms = i.position.as_millis() as u64;

    let lib = verrou(&etat.lib);
    if memo.empreinte_file == Some(empreinte)
        && lib
            .enregistrer_position(i.rang, position_ms, i.alea, repetition, i.volume)
            .map_err(echec)?
    {
        return Ok(());
    }

    // La file a changé (ou la ligne n'existe pas) : écriture complète, en
    // identifiants. Une piste que la bibliothèque ne connaît pas est omise, et
    // le rang recalé : il compte les pistes retenues avant la piste en cours.
    let chemins =
        |v: &[PathBuf]| -> Vec<String> { v.iter().map(|p| p.display().to_string()).collect() };
    let ids = lib.ids_par_chemins(&chemins(&i.file)).map_err(echec)?;
    let (file, rang, _) = retenir(ids, i.rang);
    if file.is_empty() {
        return Ok(());
    }
    let avant_melange: Vec<i64> = lib
        .ids_par_chemins(&chemins(&i.avant_melange))
        .map_err(echec)?
        .into_iter()
        .flatten()
        .collect();
    lib.enregistrer_session(&Session {
        file,
        avant_melange,
        rang,
        position_ms,
        alea: i.alea,
        repetition: repetition.to_string(),
        volume: i.volume,
    })
    .map_err(echec)?;
    memo.empreinte_file = Some(empreinte);
    Ok(())
}

/// Reprend la session enregistrée : la file revient, la piste en cours est
/// chargée **en pause** à sa position. Jamais de son au lancement.
///
/// Fait en tâche de fond : décoder la piste prend de quoi retarder
/// l'ouverture de la fenêtre. Si l'utilisateur a lancé quelque chose entre-temps,
/// `Player::restaurer` s'efface devant. Rend `true` quand une session a bien
/// été reprise.
pub(crate) fn restaurer_session(etat: &Etat) -> Result<bool, String> {
    let (session, chemins, anciens) = {
        let lib = verrou(&etat.lib);
        let Some(s) = lib.session().map_err(echec)? else {
            return Ok(false);
        };
        let chemins = lib.chemins_par_ids(&s.file).map_err(echec)?;
        let anciens = lib.chemins_par_ids(&s.avant_melange).map_err(echec)?;
        (s, chemins, anciens)
    };
    // Les pistes retirées de la bibliothèque depuis sont omises ; le rang suit
    // la piste en cours, ou la suivante si c'est elle qui a disparu (la
    // position, alors, ne signifie plus rien).
    let (chemins, rang, courante_presente) = retenir(chemins, session.rang);
    let file: Vec<PathBuf> = chemins.into_iter().map(PathBuf::from).collect();
    if file.is_empty() {
        return Ok(false);
    }
    let avant_melange: Vec<PathBuf> = anciens.into_iter().flatten().map(PathBuf::from).collect();
    verrou(&etat.player)
        .restaurer(rusty_music_player::Instantane {
            file,
            avant_melange,
            rang,
            position: if courante_presente {
                Duration::from_millis(session.position_ms)
            } else {
                Duration::ZERO
            },
            alea: session.alea,
            repetition: rusty_music_player::Repetition::depuis_nom(&session.repetition),
            volume: session.volume,
        })
        .map_err(echec)
}

/// Enregistre les touches média du clavier (▶⏸, précédent, suivant) comme
/// raccourcis globaux et relaie chaque appui à l'interface par un évènement —
/// c'est elle qui sait piloter le transport (garde anti-double-appui, sondage
/// de l'état, mise à jour de l'inspecteur), pas ce module.
///
/// **Sans ça, ces trois touches restent au système** : sur macOS, une touche
/// média que personne ne capte ouvre ou pilote l'app Musique à la place —
/// aucune erreur, aucun message, juste la mauvaise application qui répond.
/// macOS demande l'autorisation « Surveillance des saisies » au premier
/// appui pour les capter ; échoue en silence si elle est refusée ou sur une
/// plateforme sans ces touches, un clavier qui n'en a pas n'en a simplement
/// pas besoin.
pub(crate) fn enregistrer_touches_media(app: tauri::AppHandle) {
    use global_hotkey::{
        hotkey::{Code, HotKey},
        GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState,
    };

    let gestionnaire = match GlobalHotKeyManager::new() {
        Ok(g) => g,
        Err(e) => {
            tracing::warn!(%e, "gestionnaire de touches média indisponible");
            return;
        }
    };

    let lecture = HotKey::new(None, Code::MediaPlayPause);
    let suivant = HotKey::new(None, Code::MediaTrackNext);
    let precedent = HotKey::new(None, Code::MediaTrackPrevious);
    if let Err(e) = gestionnaire.register_all(&[lecture, suivant, precedent]) {
        tracing::warn!(%e, "échec de l'enregistrement des touches média");
        return;
    }

    let noms: [(u32, &str); 3] = [
        (lecture.id(), "lecture"),
        (suivant.id(), "suivant"),
        (precedent.id(), "precedent"),
    ];

    let pour_fil = app.clone();
    std::thread::spawn(move || {
        let recepteur = GlobalHotKeyEvent::receiver();
        while let Ok(evt) = recepteur.recv() {
            if evt.state() != HotKeyState::Pressed {
                continue; // on agit à l'appui, pas au relâchement
            }
            if let Some((_, nom)) = noms.iter().find(|(id, _)| *id == evt.id()) {
                let _ = pour_fil.emit("touche-media", *nom);
            }
        }
    });

    // Le gestionnaire doit vivre autant que l'application : le laisser
    // tomber couperait l'écoute des touches.
    app.manage(gestionnaire);
}

/// La grille de battements du morceau joué : ce qui fait battre la pochette du
/// transport et l'anneau du morceau dans le nuage, et règle la dérive du fond
/// de la vue « En cours » (`ui/js/pouls.js`).
#[derive(Clone, Copy, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct GrilleLecture {
    pub(crate) bpm: f32,
    /// Instant du premier battement, en secondes depuis le début du fichier.
    pub(crate) phase_s: f32,
    /// Ce que vaut la phase : vers 1, rien ne pulse ; au-delà de 2, la
    /// pulsation est franche (`battements::Grille::nettete`).
    pub(crate) nettete: f32,
}

/// Morceaux dont la grille reste en mémoire : une écoute d'une soirée.
const GRILLES_GARDEES: usize = 64;

/// La grille d'un morceau, calculée à sa première lecture et gardée pour la
/// session (`null` quand rien ne pulse).
///
/// **À la demande, pas dans la passe de descripteurs.** Celle-ci ne lit que
/// cinq extraits de dix secondes : on en tire un tempo, pas l'endroit où
/// tombent les temps d'un morceau entier. Ici, le morceau décodé une fois et
/// le peigne de `battements.rs` : une fraction de seconde, hors du fil
/// principal, seulement pour ce qu'on écoute vraiment. Pas en base : à
/// recalculer, ça ne coûte presque rien ; à garder, il faudrait une migration
/// et une version d'algorithme de plus.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn grille_lecture(path: String) -> Result<Option<GrilleLecture>, String> {
    use rusty_music_analysis::{battements, decode, descripteurs::Analyseur};
    static GRILLES: Mutex<Vec<(String, Option<GrilleLecture>)>> = Mutex::new(Vec::new());

    if let Some((_, g)) = verrou(&GRILLES).iter().find(|(p, _)| *p == path) {
        return Ok(*g);
    }
    let chemin = PathBuf::from(&path);
    // Un décodage qui panique ne doit pas emporter la commande avec lui : la
    // pochette ne battra pas, voilà tout.
    let grille = rusty_music_core::panique::sans_panique(|| {
        let mono = decode::mono_complet(&chemin).map_err(echec)?;
        Ok::<_, String>(battements::grille(&mono, &Analyseur::new()))
    })??
    .map(|g| GrilleLecture {
        bpm: g.bpm,
        phase_s: g.phase_s,
        nettete: g.nettete,
    });
    let mut grilles = verrou(&GRILLES);
    if grilles.len() >= GRILLES_GARDEES {
        grilles.remove(0);
    }
    grilles.push((path, grille));
    Ok(grille)
}

/// Un passage du morceau : deux passages de même `famille` se ressemblent.
#[derive(Clone, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct PassageLecture {
    pub(crate) debut_s: f32,
    pub(crate) fin_s: f32,
    pub(crate) famille: u32,
}

/// Un accord estimé, tenu jusqu'au suivant. `fondamentale` : 0 = do.
#[derive(Clone, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct AccordLecture {
    pub(crate) debut_s: f32,
    pub(crate) fondamentale: u8,
    pub(crate) mineur: bool,
}

/// La forme du morceau joué, pour la vue « Dedans » du Parcours
/// (`ui/js/dedans.js`). Voir `rusty_music_analysis::forme`.
#[derive(Clone, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct FormeLecture {
    pub(crate) duree_s: f32,
    pub(crate) passages: Vec<PassageLecture>,
    pub(crate) accords: Vec<AccordLecture>,
    /// Toutes les demi-secondes, 0..255.
    pub(crate) energie: Vec<u8>,
    /// Les douze notes toutes les demi-secondes, à la suite, 0..255.
    pub(crate) notes: Vec<u8>,
    /// La clarté du timbre toutes les demi-secondes, du grave (0) à l'aigu (255).
    pub(crate) clarte: Vec<u8>,
    /// Les attaques (coups, débuts de notes), dans l'ordre du temps : ce qui
    /// rythme la toile peinte (`ui/js/atelier.js`).
    pub(crate) attaques: Vec<AttaqueLecture>,
}

#[derive(Clone, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct AttaqueLecture {
    pub(crate) t_s: f32,
    /// 0..255, rapportée aux plus fortes attaques du morceau.
    pub(crate) force: u8,
    /// Portée par le grave : un temps fort.
    pub(crate) grave: bool,
}

/// La forme d'un morceau, calculée quand la vue « Dedans » la demande et gardée
/// pour la session, comme [`grille_lecture`] et pour les mêmes raisons (`null`
/// pour un morceau trop court, trop long ou muet).
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn forme_lecture(path: String) -> Result<Option<FormeLecture>, String> {
    use rusty_music_analysis::{decode, forme};
    static FORMES: Mutex<Vec<(String, Option<FormeLecture>)>> = Mutex::new(Vec::new());

    if let Some((_, f)) = verrou(&FORMES).iter().find(|(p, _)| *p == path) {
        return Ok(f.clone());
    }
    let chemin = PathBuf::from(&path);
    let octets = |v: Vec<f32>| v.into_iter().map(|x| (x * 255.0).round() as u8).collect();
    let forme = rusty_music_core::panique::sans_panique(|| {
        let mono = decode::mono_complet(&chemin).map_err(echec)?;
        Ok::<_, String>(forme::forme(&mono))
    })??
    .map(|f| FormeLecture {
        duree_s: f.duree_s,
        passages: f
            .passages
            .into_iter()
            .map(|p| PassageLecture {
                debut_s: p.debut_s,
                fin_s: p.fin_s,
                famille: p.famille as u32,
            })
            .collect(),
        accords: f
            .accords
            .into_iter()
            .map(|a| AccordLecture {
                debut_s: a.debut_s,
                fondamentale: a.fondamentale,
                mineur: a.mineur,
            })
            .collect(),
        energie: octets(f.energie),
        notes: octets(f.notes),
        clarte: octets(f.clarte),
        attaques: f
            .attaques
            .into_iter()
            .map(|a| AttaqueLecture {
                t_s: a.t_s,
                force: (a.force * 255.0).round() as u8,
                grave: a.grave,
            })
            .collect(),
    });
    let mut formes = verrou(&FORMES);
    if formes.len() >= GRILLES_GARDEES {
        formes.remove(0);
    }
    formes.push((path, forme.clone()));
    Ok(forme)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Dix clics pendant un décodage : un seul fil, et une seule reprise après.
    #[test]
    fn seule_la_derniere_demande_est_servie() {
        let d = DerniereDemande::default();
        assert!(d.deposer(), "le premier lance le fil");
        assert!(d.prendre());
        for _ in 0..10 {
            assert!(!d.deposer(), "le fil tourne déjà");
        }
        assert!(d.depassee(), "ce qu'il décode est périmé");
        assert!(d.prendre());
        assert!(!d.depassee());
        assert!(!d.prendre(), "plus rien : il s'arrête");
        assert!(d.deposer(), "et le suivant en relance un");
    }
}
