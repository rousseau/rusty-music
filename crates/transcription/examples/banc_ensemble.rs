// SPDX-License-Identifier: GPL-3.0-or-later
//! Banc de l'analyse d'ensemble (`ensemble`, 6 déc.) : sur les stems d'un
//! morceau, la chaîne de transcription de l'application (MuScriptor pour la
//! basse, la guitare et le piano, porte d'énergie et préparation propre à
//! chaque instrument ; pYIN pour la voix), puis la tonalité et les accords.
//! Les notes de chaque partie sont gardées à côté des stems (`notes-*.json`) :
//! un second passage ne retranscrit rien, pour régler l'harmonie vite.
//! Notation contre Isophonics : `experiments/ensemble/banc_accords.py`.
//!
//!   cargo run --release -p rusty-music-transcription --example banc_ensemble -- <dossier des stems> <pulsation.json> <sortie.json>
//!
//! `pulsation.json` : `{"temps": [...], "premiers": [...]}` (une ligne de
//! `verif_pulsation`). Les stems : `<nom>.wav` (bass, guitar, piano, vocals),
//! comme les écrit `rusty-music demix`.

use std::path::{Path, PathBuf};

use rodio::{Decoder, Source};
use rusty_music_transcription::ensemble::{accords, tonalite, Partie, Role};
use rusty_music_transcription::{guitare, monophonie, muscriptor, piano, porte, voix, Note};

fn mono(chemin: &Path) -> (Vec<f32>, u32) {
    let dec = Decoder::try_from(std::fs::File::open(chemin).unwrap()).unwrap();
    let (sr, c) = (dec.sample_rate().get(), dec.channels().get() as usize);
    let b: Vec<f32> = dec.collect();
    (
        b.chunks(c)
            .map(|x| x.iter().sum::<f32>() / c as f32)
            .collect(),
        sr,
    )
}

fn stem(dossier: &Path, nom: &str) -> Option<PathBuf> {
    std::fs::read_dir(dossier)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .find(|p| {
            p.file_stem()
                .and_then(|s| s.to_str())
                // L'exFAT du LaCie double chaque fichier d'un « ._… » de macOS.
                .is_some_and(|s| {
                    !s.starts_with("._") && (s == nom || s.ends_with(&format!(" {nom}")))
                })
                && p.extension().is_some_and(|e| e == "wav")
        })
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let dossier = PathBuf::from(&a[0]);
    let p: serde_json::Value = serde_json::from_slice(&std::fs::read(&a[1]).unwrap()).unwrap();
    let f = |k: &str| -> Vec<f32> {
        p[k].as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_f64().unwrap() as f32)
            .collect()
    };
    let (temps, premiers) = (f("temps"), f("premiers"));
    let mut modele: Option<muscriptor::Muscriptor<muscriptor::Moteur>> = None;
    let mut parties: Vec<(String, Role, Vec<Note>)> = Vec::new();
    for (nom, role) in [
        ("bass", Role::Basse),
        ("guitar", Role::Harmonie),
        ("piano", Role::Harmonie),
        ("vocals", Role::Melodie),
    ] {
        let garde = dossier.join(format!("notes-{nom}.json"));
        let notes: Vec<Note> = match std::fs::read(&garde) {
            Ok(o) => serde_json::from_slice(&o).unwrap(),
            Err(_) => {
                let Some(s) = stem(&dossier, nom) else {
                    continue;
                };
                let (x, sr) = mono(&s);
                let t = std::time::Instant::now();
                let notes = if nom == "vocals" {
                    porte::filtrer(voix::notes(&x, sr).unwrap(), &x, sr, porte::SEUIL_DB)
                } else {
                    let m = modele.get_or_insert_with(|| {
                        let poids = std::env::var_os("MUSCRIPTOR_POIDS")
                            .map(PathBuf::from)
                            .or_else(muscriptor::poids)
                            .expect("poids de MuScriptor");
                        muscriptor::Muscriptor::charger(&poids, &muscriptor::appareil()).unwrap()
                    });
                    let groupes = match nom {
                        "guitar" => muscriptor::GUITARES,
                        "piano" => muscriptor::PIANOS,
                        _ => muscriptor::BASSES,
                    };
                    let (brutes, _) = m
                        .transcrire(&x, sr, groupes, muscriptor::LOT, |_, _| {})
                        .unwrap();
                    let brutes = porte::filtrer(brutes, &x, sr, porte::SEUIL_DB);
                    match nom {
                        "guitar" => guitare::preparer(brutes, &guitare::STANDARD),
                        "piano" => piano::preparer(brutes),
                        _ => monophonie::monophonique(brutes),
                    }
                };
                eprintln!(
                    "{nom} : {} notes en {:.0} s",
                    notes.len(),
                    t.elapsed().as_secs_f32()
                );
                std::fs::write(&garde, serde_json::to_vec(&notes).unwrap()).unwrap();
                notes
            }
        };
        parties.push((nom.to_string(), role, notes));
    }
    let vues: Vec<Partie> = parties
        .iter()
        .map(|(_, r, n)| Partie { notes: n, role: *r })
        .collect();
    let t = tonalite(&vues);
    let acc = t
        .map(|t| accords(&vues, &temps, &premiers, t.armure))
        .unwrap_or_default();
    let sortie = serde_json::json!({
        "tonalite": t,
        "accords": acc,
        "parties": parties.iter().map(|(n, _, v)| (n.clone(), v.len())).collect::<Vec<_>>(),
    });
    std::fs::write(&a[2], serde_json::to_vec_pretty(&sortie).unwrap()).unwrap();
}
