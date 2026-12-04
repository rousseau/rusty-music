// SPDX-License-Identifier: GPL-3.0-or-later
//! Normalisation de volume par morceau — loudness EBU R128 / BS.1770.
//!
//! `docs/amelioration-audio.md` § « Hors périmètre — normalisation de
//! loudness » avait déjà tranché le principe : hors ligne, option du mode
//! Bibliothèque, crate `ebur128`. Distinct de `descriptors.loudness`
//! (`crates/analysis/src/descripteurs.rs`), un RMS perceptif sur 50 s de
//! fichier utilisé pour la couleur de la carte — sans pondération K ni
//! gating, impropre à égaliser un volume perçu.
//!
//! **On stocke la mesure brute (LUFS, pic vrai), pas un gain figé** : le
//! gain effectif se calcule à la lecture ([`gain_effectif_db`]). Changer
//! [`CIBLE_LUFS`] plus tard ne coûte donc aucune repasse de la bibliothèque.
//!
//! **Pas de péremption temporelle.** La loudness d'un fichier ne change
//! jamais ; seul un changement de méthode de mesure justifie un recalcul —
//! voir [`VERSION_LOUDNESS`], sur le patron de
//! `rusty_music_analysis::passe::VERSION_DESCRIPTEURS`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;

use tracing::warn;

use crate::db::Library;
use crate::error::{Error, Result};

/// Cible de loudness (LUFS) — convention ReplayGain 2.0 / la plupart des
/// lecteurs de bureau.
pub const CIBLE_LUFS: f64 = -18.0;

/// Version de la mesure — à incrémenter seulement si la méthode change
/// (canaux/fréquence de décodage, bug de calcul, montée majeure d'`ebur128`).
pub const VERSION_LOUDNESS: i32 = 1;

/// Référence du gain appliqué à la lecture : la piste seule, ou l'album dont
/// elle fait partie (préserve les écarts voulus entre ses pistes).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModeGain {
    Piste,
    Album,
}

/// Ce qu'une passe de mesure a produit.
#[derive(Debug, Default, Clone, Copy)]
pub struct Bilan {
    pub demandes: usize,
    pub mesures: usize,
    pub echecs: usize,
    /// Albums dont la loudness combinée a été (re)calculée.
    pub albums: usize,
}

/// Gain (dB) qui ramène `loudness_lufs` vers `cible`, plafonné pour que
/// `true_peak_dbtp + gain <= 0` — anti-écrêtage, pratique standard
/// ReplayGain (« prevent clipping »).
pub fn gain_effectif_db(loudness_lufs: f64, true_peak_dbtp: f64, cible: f64) -> f64 {
    (cible - loudness_lufs).min(-true_peak_dbtp)
}

/// Convertit un gain en décibels en facteur linéaire (1.0 = neutre).
pub fn db_vers_lineaire(db: f64) -> f32 {
    10f32.powf((db as f32) / 20.0)
}

fn erreur_ebur128(e: ebur128::Error) -> Error {
    Error::Parsing(format!("ebur128 : {e}"))
}

/// Une seconde d'audio (au débit le plus courant, 44,1/48 kHz) : assez gros
/// pour ne pas multiplier les appels à `add_frames_f32`, assez petit pour ne
/// jamais garder tout un morceau décodé en mémoire à la fois — voir
/// `crate::decode::decoder_natif_par_blocs`, dont c'est tout l'intérêt par
/// rapport à `decoder_natif` : celui-ci décode un fichier entier avant de le
/// faire traverser l'analyseur, alors qu'EBU R128 est conçu pour un usage
/// incrémental (fenêtres glissantes de 400 ms).
const BLOC_STREAMING: usize = 48_000;

/// Décode `chemin` en flux et lui fait traverser un analyseur `ebur128` neuf
/// dans le mode demandé — `Mode::I` seul pour la combinaison d'album (moins
/// coûteux, pas besoin du pic), `Mode::I | Mode::TRUE_PEAK` pour la mesure de
/// piste.
fn analyser(chemin: &Path, mode: ebur128::Mode) -> Result<ebur128::EbuR128> {
    // `EbuR128::new` a besoin de canaux et de fréquence, connus dès le
    // premier bloc (voir `decoder_natif_par_blocs`) : construit à la volée
    // plutôt qu'avant, pour ne dépendre que d'une seule source de vérité.
    let mut etat: Option<ebur128::EbuR128> = None;
    let mut echec: Option<Error> = None;
    crate::decode::decoder_natif_par_blocs(chemin, BLOC_STREAMING, |canaux, taux, bloc| {
        if echec.is_some() {
            return;
        }
        if etat.is_none() {
            match ebur128::EbuR128::new(canaux as u32, taux, mode) {
                Ok(e) => etat = Some(e),
                Err(e) => {
                    echec = Some(erreur_ebur128(e));
                    return;
                }
            }
        }
        if let Err(e) = etat
            .as_mut()
            .expect("posé juste au-dessus")
            .add_frames_f32(bloc)
        {
            echec = Some(erreur_ebur128(e));
        }
    })?;
    if let Some(e) = echec {
        return Err(e);
    }
    etat.ok_or_else(|| Error::Parsing(format!("{} : aucun bloc décodé", chemin.display())))
}

/// Mesure la loudness intégrée et le pic vrai (dBTP) d'un morceau.
///
/// `None` de fait (erreur) sur un morceau silencieux : BS.1770 ne trouve
/// alors aucun bloc au-dessus du seuil de gating absolu et rend une loudness
/// infinie — pas une mesure, au même titre qu'un tempo sur du silence
/// (`descripteurs::analyser_fenetres`). Le morceau joue alors sans
/// normalisation plutôt qu'avec une valeur inventée.
#[cfg(test)]
fn mesurer(chemin: &Path) -> Result<(f64, f64)> {
    let etat = analyser(chemin, ebur128::Mode::I | ebur128::Mode::TRUE_PEAK)?;
    mesure_de(&etat, chemin)
}

/// La loudness intégrée et le pic vrai (dBTP) d'un état déjà nourri de tout
/// le morceau.
fn mesure_de(etat: &ebur128::EbuR128, chemin: &Path) -> Result<(f64, f64)> {
    let integrated_lufs = etat.loudness_global().map_err(erreur_ebur128)?;
    if !integrated_lufs.is_finite() {
        return Err(Error::Parsing(format!(
            "{} : silencieux, loudness non mesurable",
            chemin.display()
        )));
    }
    let mut pic = 0.0f64;
    for c in 0..etat.channels() {
        let p = etat.true_peak(c).map_err(erreur_ebur128)?;
        if p > pic {
            pic = p;
        }
    }
    // Le pic vrai d'`ebur128` est linéaire ; l'équation vers dBTP est celle
    // que la doc de la crate donne (`true_peak`) : 20·log10(pic).
    let true_peak_dbtp = if pic > 0.0 {
        20.0 * pic.log10()
    } else {
        -100.0
    };
    Ok((integrated_lufs, true_peak_dbtp))
}

/// Une unité de travail : les pistes en attente d'un même album (ou une
/// piste sans album, seule). `complet` : elles sont toutes les pistes de
/// l'album, qui se combine alors sans rien redécoder.
struct Groupe {
    album: String,
    album_artist: String,
    pistes: Vec<(i64, PathBuf)>,
    complet: bool,
}

/// Ce qu'un travailleur rend au fil qui écrit.
enum Resultat {
    Piste {
        id: i64,
        chemin: PathBuf,
        mesure: Option<(f64, f64)>,
    },
    Album {
        album: String,
        album_artist: String,
        integrated_lufs: f64,
        pistes: usize,
    },
}

/// Décode et mesure une piste ; l'état `ebur128` est rendu avec la mesure
/// (`None` si le décodage a échoué), pour la combinaison d'album.
fn mesurer_piste(chemin: &Path) -> (Option<ebur128::EbuR128>, Option<(f64, f64)>) {
    // Un décodage qui panique (fichier hasardeux) ne doit pas emporter toute
    // la passe — voir `crate::panique`.
    let etat = match crate::panique::sans_panique(|| {
        analyser(chemin, ebur128::Mode::I | ebur128::Mode::TRUE_PEAK)
    }) {
        Ok(r) => r,
        Err(message) => Err(Error::Panique {
            path: chemin.to_path_buf(),
            message,
        }),
    };
    let etat = match etat {
        Ok(e) => e,
        Err(e) => {
            warn!(path = %chemin.display(), error = %e, "loudness impossible");
            return (None, None);
        }
    };
    match mesure_de(&etat, chemin) {
        Ok(m) => (Some(etat), Some(m)),
        Err(e) => {
            warn!(path = %chemin.display(), error = %e, "loudness impossible");
            // Silencieux : pas de mesure, mais il compte dans le programme
            // de l'album, comme dans `recalculer_album`.
            (Some(etat), None)
        }
    }
}

/// Mesure la loudness des morceaux en attente, puis celle des albums touchés.
///
/// Même architecture que `rusty_music_analysis::passe::descripteurs` : un
/// curseur atomique et un bassin de travailleurs décodent et mesurent (aucun
/// n'ouvre la base), un fil unique écrit au fil de l'eau et se reprend —
/// `pending_loudness` ne rend que ce qui manque.
///
/// **Un travailleur prend un album entier** et garde les états `ebur128` de
/// ses pistes : quand elles sont toutes à mesurer (première passe, album
/// ajouté), l'album se combine sans redécoder. Sinon (une piste ajoutée à un
/// album déjà mesuré, album coupé par `limite`), [`recalculer_album`] le
/// redécode après coup. Sur la première passe d'une bibliothèque de
/// 42 000 morceaux, ce redécodage, sur un seul fil, prenait 6 h 38.
pub fn actualiser(
    lib: &Library,
    limite: i64,
    travailleurs: usize,
    mut avancement: impl FnMut(usize, usize) + Send,
) -> Result<Bilan> {
    let pistes = lib.pending_loudness(VERSION_LOUDNESS, limite)?;
    let mut bilan = Bilan {
        demandes: pistes.len(),
        ..Default::default()
    };
    if pistes.is_empty() {
        return Ok(bilan);
    }
    let total = pistes.len();

    // `pending_loudness` trie par album : ses pistes se suivent.
    let mut groupes: Vec<Groupe> = Vec::new();
    for p in &pistes {
        let piste = (p.id, PathBuf::from(&p.path));
        match groupes.last_mut() {
            Some(g)
                if !p.album.is_empty()
                    && g.album == p.album
                    && g.album_artist == p.album_artist =>
            {
                g.pistes.push(piste)
            }
            _ => groupes.push(Groupe {
                album: p.album.clone(),
                album_artist: p.album_artist.clone(),
                pistes: vec![piste],
                complet: false,
            }),
        }
    }
    for g in groupes.iter_mut().filter(|g| !g.album.is_empty()) {
        let ids: std::collections::HashSet<i64> = g.pistes.iter().map(|(id, _)| *id).collect();
        g.complet = lib
            .pistes_de_lalbum(&g.album, &g.album_artist)?
            .iter()
            .all(|(id, _)| ids.contains(id));
    }

    let curseur = AtomicUsize::new(0);
    let (tx, rx) = mpsc::sync_channel::<Resultat>(travailleurs.max(1) * 2);
    let mut albums_touches: std::collections::HashSet<(String, String)> =
        std::collections::HashSet::new();

    std::thread::scope(|pool| {
        for _ in 0..travailleurs.max(1) {
            let tx = tx.clone();
            let (curseur, groupes) = (&curseur, &groupes);
            pool.spawn(move || loop {
                let i = curseur.fetch_add(1, Ordering::Relaxed);
                let Some(g) = groupes.get(i) else {
                    break;
                };
                let mut etats = Vec::new();
                let mut une_mesure = false;
                for (id, chemin) in &g.pistes {
                    let (etat, mesure) = mesurer_piste(chemin);
                    une_mesure |= mesure.is_some();
                    if g.complet {
                        etats.extend(etat);
                    }
                    let r = Resultat::Piste {
                        id: *id,
                        chemin: chemin.clone(),
                        mesure,
                    };
                    if tx.send(r).is_err() {
                        return;
                    }
                }
                // Comme `recalculer_album` : seulement si une piste au moins
                // a été mesurée.
                if !g.complet || !une_mesure || etats.is_empty() {
                    continue;
                }
                match ebur128::EbuR128::loudness_global_multiple(etats.iter()) {
                    Ok(lufs) if lufs.is_finite() => {
                        let r = Resultat::Album {
                            album: g.album.clone(),
                            album_artist: g.album_artist.clone(),
                            integrated_lufs: lufs,
                            pistes: etats.len(),
                        };
                        if tx.send(r).is_err() {
                            return;
                        }
                    }
                    Ok(_) => {}
                    Err(e) => warn!(album = g.album, error = %e, "loudness d'album impossible"),
                }
            });
        }
        drop(tx);

        let complets: std::collections::HashSet<(&str, &str)> = groupes
            .iter()
            .filter(|g| g.complet)
            .map(|g| (g.album.as_str(), g.album_artist.as_str()))
            .collect();
        let album_de: HashMap<i64, (&str, &str)> = pistes
            .iter()
            .map(|p| (p.id, (p.album.as_str(), p.album_artist.as_str())))
            .collect();
        let mut vus = 0usize;
        for r in rx {
            match r {
                Resultat::Piste {
                    id,
                    mesure: Some((integrated_lufs, true_peak_dbtp)),
                    ..
                } => match lib.save_loudness(id, integrated_lufs, true_peak_dbtp, VERSION_LOUDNESS)
                {
                    Ok(()) => {
                        bilan.mesures += 1;
                        if let Some(&cle) = album_de.get(&id) {
                            if !cle.0.is_empty() && !complets.contains(&cle) {
                                albums_touches.insert((cle.0.to_owned(), cle.1.to_owned()));
                            }
                        }
                    }
                    Err(e) => {
                        warn!(id, error = %e, "écriture loudness impossible");
                        bilan.echecs += 1;
                    }
                },
                Resultat::Piste {
                    chemin,
                    mesure: None,
                    ..
                } => {
                    bilan.echecs += 1;
                    let _ = lib.enregistrer_echec_scan(
                        &chemin,
                        "décodage impossible pendant la mesure de loudness",
                    );
                }
                Resultat::Album {
                    album,
                    album_artist,
                    integrated_lufs,
                    pistes,
                } => {
                    match lib.save_album_loudness(
                        &album,
                        &album_artist,
                        integrated_lufs,
                        pistes,
                        VERSION_LOUDNESS,
                    ) {
                        Ok(()) => bilan.albums += 1,
                        Err(e) => {
                            warn!(album, album_artist, error = %e, "loudness d'album impossible")
                        }
                    }
                    continue;
                }
            }
            vus += 1;
            avancement(vus, total);
        }
    });

    for (album, album_artist) in &albums_touches {
        match recalculer_album(lib, album, album_artist) {
            Ok(true) => bilan.albums += 1,
            Ok(false) => {}
            Err(e) => warn!(album, album_artist, error = %e, "loudness d'album impossible"),
        }
    }

    Ok(bilan)
}

/// Recalcule la loudness combinée d'un album — le programme EBU R128
/// combiné (`EbuR128::loudness_global_multiple`, les pistes comme si elles
/// étaient concaténées), pas une moyenne : le gating relatif de BS.1770 se
/// calcule sur l'ensemble du programme.
///
/// **Redécode toutes les pistes de l'album**, y compris celles déjà mesurées
/// avant cette passe : la combinaison exacte demande des états `EbuR128`
/// vivants, qu'on ne conserve pas entre deux passes (voir la décision de ne
/// stocker que la mesure brute par piste, pas un gain figé). Seulement pour
/// les albums dont `actualiser` n'avait pas toutes les pistes en main.
fn recalculer_album(lib: &Library, album: &str, album_artist: &str) -> Result<bool> {
    let pistes = lib.pistes_de_lalbum(album, album_artist)?;
    let mut etats = Vec::with_capacity(pistes.len());
    for (_, chemin) in &pistes {
        match analyser(Path::new(chemin), ebur128::Mode::I) {
            Ok(etat) => etats.push(etat),
            Err(e) => warn!(chemin, error = %e, "piste ignorée pour le gain d'album"),
        }
    }
    if etats.is_empty() {
        return Ok(false);
    }
    let integrated_lufs =
        ebur128::EbuR128::loudness_global_multiple(etats.iter()).map_err(erreur_ebur128)?;
    if !integrated_lufs.is_finite() {
        return Ok(false);
    }
    lib.save_album_loudness(
        album,
        album_artist,
        integrated_lufs,
        etats.len(),
        VERSION_LOUDNESS,
    )?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gain_effectif_ramene_vers_la_cible() {
        // Piste plus forte que la cible (loudness haute) → gain négatif.
        assert!(gain_effectif_db(-10.0, -1.0, -18.0) < 0.0);
        // Piste plus faible que la cible → gain positif.
        assert!(gain_effectif_db(-25.0, -20.0, -18.0) > 0.0);
    }

    #[test]
    fn gain_effectif_plafonne_contre_lecretage() {
        // Naïf : cible(-18) - lufs(-25) = +7 dB. Mais le pic est à -0.5 dBTP :
        // amplifier de 7 dB écrêterait largement. Le plafond (+0.5 dB, celui
        // qui ramène le pic à 0 dBTP pile) doit l'emporter.
        let gain = gain_effectif_db(-25.0, -0.5, -18.0);
        assert!((gain - 0.5).abs() < 1e-9, "gain = {gain}, attendu 0.5");
    }

    #[test]
    fn db_vers_lineaire_est_neutre_a_zero() {
        assert!((db_vers_lineaire(0.0) - 1.0).abs() < 1e-6);
    }

    #[test]
    fn db_vers_lineaire_six_db_double_environ() {
        assert!((db_vers_lineaire(6.0) - 2.0).abs() < 0.05);
        assert!((db_vers_lineaire(-6.0) - 0.5).abs() < 0.02);
    }

    /// Un WAV PCM16 mono minimal, écrit à la main — pas de dépendance
    /// supplémentaire pour ce seul besoin de test.
    fn wav_sinus(nom: &str, freq: f32, taux: u32, duree_s: f32, amplitude: f32) -> PathBuf {
        let n = (taux as f32 * duree_s) as usize;
        let mut donnees = Vec::with_capacity(n * 2);
        for i in 0..n {
            let t = i as f32 / taux as f32;
            let s = amplitude * (2.0 * std::f32::consts::PI * freq * t).sin() * i16::MAX as f32;
            donnees.extend_from_slice(&(s as i16).to_le_bytes());
        }
        let octets_data = donnees.len() as u32;
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + octets_data).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&taux.to_le_bytes());
        wav.extend_from_slice(&(taux * 2).to_le_bytes()); // octets/s
        wav.extend_from_slice(&2u16.to_le_bytes()); // alignement bloc
        wav.extend_from_slice(&16u16.to_le_bytes()); // bits/échantillon
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&octets_data.to_le_bytes());
        wav.extend_from_slice(&donnees);

        let p =
            std::env::temp_dir().join(format!("rusty-music-loudness-{}-{nom}", std::process::id()));
        std::fs::write(&p, wav).expect("écriture wav");
        p
    }

    /// Bout en bout : décodage natif + `ebur128`, sur un ton pur d'amplitude
    /// connue. Sert de garde-fou plutôt que de référence exacte — la valeur
    /// LUFS d'un ton pur dépend du filtre K et du gating, pas d'une formule
    /// simple ; validé une fois à la main contre `ffmpeg -af loudnorm` (accord
    /// à 0,01 LU et 0,00 dBTP sur un cas réel, cf. journal d'implémentation).
    #[test]
    fn mesurer_un_ton_pur_rend_une_loudness_plausible() {
        let p = wav_sinus("ton.wav", 1000.0, 44_100, 3.0, 0.1);
        let (lufs, tp) = mesurer(&p).expect("mesure attendue");
        assert!(lufs > -35.0 && lufs < -10.0, "lufs = {lufs}");
        assert!(tp < 0.0 && tp > -25.0, "tp = {tp}");
        let _ = std::fs::remove_file(&p);
    }

    /// Un silence numérique ne franchit le seuil de gating absolu d'aucun
    /// bloc : `mesurer` doit échouer plutôt que rendre une valeur inventée.
    #[test]
    fn mesurer_un_silence_echoue() {
        let p = wav_sinus("silence.wav", 1000.0, 44_100, 2.0, 0.0);
        assert!(mesurer(&p).is_err());
        let _ = std::fs::remove_file(&p);
    }

    /// Bout en bout : deux pistes d'un même album, d'amplitudes différentes.
    /// `actualiser` doit mesurer les deux et recalculer la loudness d'album
    /// (programme combiné, pas une moyenne — sa valeur doit donc se situer
    /// entre les deux loudness individuelles, sans leur être égale).
    #[test]
    fn actualiser_mesure_les_pistes_et_lalbum() {
        use crate::db::Library;
        use crate::tags::TrackMeta;

        let p1 = wav_sinus("album-1.wav", 1000.0, 44_100, 2.0, 0.2);
        let p2 = wav_sinus("album-2.wav", 1000.0, 44_100, 2.0, 0.05);

        let lib = Library::open_in_memory().unwrap();
        for p in [&p1, &p2] {
            lib.upsert(&TrackMeta {
                path: p.clone(),
                album: Some("Album test".into()),
                album_artist: Some("Artiste test".into()),
                ..Default::default()
            })
            .unwrap();
        }

        let bilan = actualiser(&lib, i64::MAX, 2, |_, _| {}).unwrap();
        assert_eq!(bilan.demandes, 2);
        assert_eq!(bilan.mesures, 2);
        assert_eq!(bilan.echecs, 0);
        assert_eq!(bilan.albums, 1);

        let (faits, total) = lib.compter_loudness(VERSION_LOUDNESS).unwrap();
        assert_eq!((faits, total), (2, 2));

        let (lufs1, _) = mesurer(&p1).unwrap();
        let (lufs2, _) = mesurer(&p2).unwrap();
        let g1 = lib
            .gain_lecture(&p1, ModeGain::Album, CIBLE_LUFS)
            .unwrap()
            .expect("mesurée");
        let g2 = lib
            .gain_lecture(&p2, ModeGain::Album, CIBLE_LUFS)
            .unwrap()
            .expect("mesurée");
        // Loudness d'album combinée : même cible pour les deux pistes de
        // l'album, donc même gain — contrairement au mode piste, qui les
        // ferait converger l'une vers l'autre indépendamment.
        assert!((g1 - g2).abs() < 1e-6, "g1={g1} g2={g2}");
        // La combinaison n'est ni l'une ni l'autre valeur individuelle : le
        // gain d'album doit différer de ce qu'un gain par piste donnerait
        // pour au moins l'une des deux (sinon la combinaison n'a rien fait).
        let g_piste_1 = lib
            .gain_lecture(&p1, ModeGain::Piste, CIBLE_LUFS)
            .unwrap()
            .unwrap();
        assert!(lufs1 != lufs2 && (g_piste_1 - g1).abs() > 1e-6);

        // Combiné dans la passe, sans redécoder : la même valeur que
        // `recalculer_album`, qui redécode tout l'album.
        assert!(recalculer_album(&lib, "Album test", "Artiste test").unwrap());
        let g1_redecode = lib
            .gain_lecture(&p1, ModeGain::Album, CIBLE_LUFS)
            .unwrap()
            .unwrap();
        assert!((g1 - g1_redecode).abs() < 1e-9, "{g1} ≠ {g1_redecode}");

        // Une piste ajoutée à l'album déjà mesuré : seule elle est à
        // mesurer, l'album se recalcule en redécodant les trois.
        let p3 = wav_sinus("album-3.wav", 1000.0, 44_100, 2.0, 0.8);
        lib.upsert(&TrackMeta {
            path: p3.clone(),
            album: Some("Album test".into()),
            album_artist: Some("Artiste test".into()),
            ..Default::default()
        })
        .unwrap();
        let bilan = actualiser(&lib, i64::MAX, 2, |_, _| {}).unwrap();
        assert_eq!((bilan.demandes, bilan.mesures, bilan.albums), (1, 1, 1));
        let g1_trois = lib
            .gain_lecture(&p1, ModeGain::Album, CIBLE_LUFS)
            .unwrap()
            .unwrap();
        assert!((g1_trois - g1).abs() > 1e-3, "l'album a changé de loudness");

        for p in [&p1, &p2, &p3] {
            let _ = std::fs::remove_file(p);
        }
    }
}
