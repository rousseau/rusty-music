// SPDX-License-Identifier: GPL-3.0-or-later
//! Parité de la CQT des accords avec `librosa.cqt` : lit un signal mono à
//! 22 050 Hz en f32 brut (petit-boutiste), écrit ses caractéristiques
//! (`trames × 144`, f32 brut). Comparaison : `experiments/accords/parite_cqt.py`.
//!
//! cargo run --release -p rusty-music-transcription --example accords_parite -- entree.f32 sortie.f32

use rusty_music_transcription::accords::cqt;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (entree, sortie) = (&args[1], &args[2]);
    let octets = std::fs::read(entree).expect("entrée lisible");
    let mono: Vec<f32> = octets
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    let debut = std::time::Instant::now();
    let (trames, c) = cqt::caracteristiques(&mono);
    eprintln!("{trames} trames en {} ms", debut.elapsed().as_millis());
    let o: Vec<u8> = c.iter().flat_map(|x| x.to_le_bytes()).collect();
    std::fs::write(sortie, o).expect("sortie écrite");
}
