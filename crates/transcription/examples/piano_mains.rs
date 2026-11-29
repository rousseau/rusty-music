// SPDX-License-Identifier: GPL-3.0-or-later
//! Les deux mains d'un piano transcrit : lit des notes JSON (la sortie de
//! l'exemple `muscriptor`, instruments `acoustic_piano,electric_piano`),
//! les prépare (`piano::preparer`) et imprime, accord par accord, ce que
//! joue chaque main — pour juger la séparation à l'œil.
//!
//!   cargo run --release -p rusty-music-transcription --example piano_mains -- <notes.json> [secondes]

use rusty_music_transcription::piano::{self, Main};
use rusty_music_transcription::Note;

#[derive(serde::Deserialize)]
struct Brute {
    debut_s: f32,
    fin_s: f32,
    hauteur: u8,
}

fn nom(h: u8) -> String {
    const N: [&str; 12] = [
        "do", "do#", "ré", "ré#", "mi", "fa", "fa#", "sol", "sol#", "la", "la#", "si",
    ];
    format!("{}{}", N[h as usize % 12], h as i32 / 12 - 1)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let brutes: Vec<Brute> = serde_json::from_slice(&std::fs::read(&a[0])?)?;
    let jusqu_a: f32 = a
        .get(1)
        .and_then(|x| x.parse().ok())
        .unwrap_or(f32::INFINITY);
    let notes: Vec<Note> = brutes
        .into_iter()
        .map(|b| Note {
            debut_s: b.debut_s,
            fin_s: b.fin_s,
            hauteur: b.hauteur,
            amplitude: 1.0,
            corde: None,
            frette: None,
        })
        .collect();
    let avant = notes.len();
    let notes = piano::preparer(notes);
    let mains = piano::mains(&notes);
    let compte = |m: Main| mains.iter().filter(|&&x| x == m).count();
    println!(
        "{avant} notes, {} gardées : main droite {}, main gauche {}",
        notes.len(),
        compte(Main::Droite),
        compte(Main::Gauche)
    );
    let mut i = 0;
    while i < notes.len() && notes[i].debut_s <= jusqu_a {
        let t = notes[i].debut_s;
        let mut j = i;
        while j < notes.len() && notes[j].debut_s - t <= 0.035 {
            j += 1;
        }
        let liste = |m: Main| {
            (i..j)
                .filter(|&k| mains[k] == m)
                .map(|k| nom(notes[k].hauteur))
                .collect::<Vec<_>>()
                .join(" ")
        };
        println!(
            "{t:7.2}  {:>24} | {}",
            liste(Main::Gauche),
            liste(Main::Droite)
        );
        i = j;
    }
    Ok(())
}
