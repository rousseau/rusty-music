// SPDX-License-Identifier: GPL-3.0-or-later
//! Le piano : des notes polyphoniques à une partition sur deux portées
//! (clé de sol pour la main droite, clé de fa pour la gauche).
//!
//! Le transcripteur ne dit pas quelle main joue quoi. [`mains`] le devine,
//! accord par accord (notes attaquées ensemble) : il coupe l'accord trié en
//! deux, la main gauche en dessous, au point qui garde chaque main près de
//! là où elle jouait (centre glissant), dans un empan jouable (une dixième)
//! et sous cinq doigts, avec une légère préférence pour le do central comme
//! frontière. Puis chaque main est quantifiée à part
//! ([`crate::quantification::quantifier_accords`]) : une basse tenue sous
//! une mélodie garde sa durée, au lieu d'être coupée à chaque attaque de la
//! main droite.
//!
//! Chaque portée se lit en une voix (accords plaqués), comme la guitare.

use serde::Serialize;

use crate::quantification::{quantifier_accords, Mesure};
use crate::Note;

/// Notes attaquées ensemble : un accord.
const ACCORD_S: f32 = 0.035;
/// Do central (do4).
const DO4: f32 = 60.0;
/// Où chaque main se trouve au départ : sol4 et do3.
const DEPART_DROITE: f32 = 67.0;
const DEPART_GAUCHE: f32 = 48.0;
/// Empan d'une main, en demi-tons (une dixième).
const EMPAN: u8 = 16;
/// Doigts d'une main.
const DOIGTS: usize = 5;
/// Poids du centre glissant d'une main (moyenne exponentielle).
const GLISSEMENT: f32 = 0.3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Main {
    Gauche,
    Droite,
}

/// Les deux portées d'un piano, mesure pour mesure (autant de mesures de
/// part et d'autre). Le rang `note` des évènements est celui des notes
/// données à [`quantifier`].
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MesuresPiano {
    pub droite: Vec<Mesure>,
    pub gauche: Vec<Mesure>,
}

/// Les accords : indices des notes attaquées ensemble, les notes triées par
/// attaque.
fn accords(notes: &[Note]) -> Vec<Vec<usize>> {
    let mut ordre: Vec<usize> = (0..notes.len()).collect();
    ordre.sort_by(|&a, &b| notes[a].debut_s.total_cmp(&notes[b].debut_s));
    let mut groupes: Vec<Vec<usize>> = Vec::new();
    let mut debut = f32::NEG_INFINITY;
    for i in ordre {
        let t = notes[i].debut_s;
        match groupes.last_mut() {
            Some(g) if t - debut <= ACCORD_S => g.push(i),
            _ => {
                debut = t;
                groupes.push(vec![i]);
            }
        }
    }
    groupes
}

/// Le coût d'une main qui joue `h` (hauteurs triées) en partant de `centre`.
fn cout_main(h: &[u8], centre: f32, main: Main) -> f32 {
    if h.is_empty() {
        return 0.0;
    }
    let moyenne = h.iter().map(|&x| x as f32).sum::<f32>() / h.len() as f32;
    let empan = h[h.len() - 1] - h[0];
    let hors_empan = empan.saturating_sub(EMPAN) as f32;
    let doigts = h.len().saturating_sub(DOIGTS) as f32;
    // Une main loin de son côté du do central : un peu plus chère.
    let cote: f32 = h
        .iter()
        .map(|&x| {
            let x = x as f32;
            match main {
                Main::Gauche => (x - (DO4 + 7.0)).max(0.0),
                Main::Droite => ((DO4 - 7.0) - x).max(0.0),
            }
        })
        .sum::<f32>()
        / 12.0;
    (moyenne - centre).abs() / 12.0 + 0.5 * hors_empan + doigts + 0.3 * cote
}

/// La main de chaque note (même ordre que `notes`).
pub fn mains(notes: &[Note]) -> Vec<Main> {
    let mut quelle = vec![Main::Droite; notes.len()];
    let (mut droite, mut gauche) = (DEPART_DROITE, DEPART_GAUCHE);
    for mut g in accords(notes) {
        g.sort_by_key(|&i| notes[i].hauteur);
        let h: Vec<u8> = g.iter().map(|&i| notes[i].hauteur).collect();
        // La coupe k : h[..k] à gauche, h[k..] à droite.
        let k = (0..=h.len())
            .min_by(|&a, &b| {
                let c = |k: usize| {
                    cout_main(&h[..k], gauche, Main::Gauche)
                        + cout_main(&h[k..], droite, Main::Droite)
                };
                c(a).total_cmp(&c(b))
            })
            .expect("au moins une coupe");
        for (j, &i) in g.iter().enumerate() {
            quelle[i] = if j < k { Main::Gauche } else { Main::Droite };
        }
        let moyenne = |h: &[u8]| h.iter().map(|&x| x as f32).sum::<f32>() / h.len() as f32;
        if k > 0 {
            gauche += GLISSEMENT * (moyenne(&h[..k]) - gauche);
        }
        if k < h.len() {
            droite += GLISSEMENT * (moyenne(&h[k..]) - droite);
        }
        // Les mains ne se croisent pas : au moins une quinte entre leurs centres.
        if droite - gauche < 7.0 {
            let milieu = 0.5 * (droite + gauche);
            (gauche, droite) = (milieu - 3.5, milieu + 3.5);
        }
    }
    quelle
}

/// Prépare les notes d'un stem de piano : triées, sans doublon dans un
/// accord (une même touche ne s'enfonce qu'une fois), et au plus cinq notes
/// par main dans un accord (on retire les plus faibles, puis celles du
/// milieu : la basse et la mélodie restent).
pub fn preparer(notes: Vec<Note>) -> Vec<Note> {
    let mut gardees: Vec<Note> = Vec::with_capacity(notes.len());
    for g in accords(&notes) {
        let mut accord: Vec<Note> = Vec::with_capacity(g.len());
        for i in g {
            let n = &notes[i];
            match accord.iter_mut().find(|a| a.hauteur == n.hauteur) {
                Some(a) => a.fin_s = a.fin_s.max(n.fin_s),
                None => accord.push(n.clone()),
            }
        }
        accord.sort_by_key(|n| n.hauteur);
        gardees.extend(accord);
    }
    let quelle = mains(&gardees);
    let mut retirer = vec![false; gardees.len()];
    for g in accords(&gardees) {
        for main in [Main::Gauche, Main::Droite] {
            let mut m: Vec<usize> = g.iter().copied().filter(|&i| quelle[i] == main).collect();
            m.sort_by_key(|&i| gardees[i].hauteur);
            while m.len() > DOIGTS {
                // Jamais la plus grave ni la plus aiguë.
                let milieu = 1..m.len() - 1;
                let j = milieu
                    .min_by(|&a, &b| {
                        gardees[m[a]]
                            .amplitude
                            .total_cmp(&gardees[m[b]].amplitude)
                            .then((2 * a).abs_diff(m.len()).cmp(&(2 * b).abs_diff(m.len())))
                    })
                    .expect("plus de cinq notes");
                retirer[m[j]] = true;
                m.remove(j);
            }
        }
    }
    let mut out: Vec<Note> = gardees
        .into_iter()
        .zip(retirer)
        .filter(|(_, r)| !r)
        .map(|(n, _)| n)
        .collect();
    out.sort_by(|a, b| {
        a.debut_s
            .total_cmp(&b.debut_s)
            .then(a.hauteur.cmp(&b.hauteur))
    });
    out
}

/// Les deux portées : mains séparées, chacune quantifiée sur la pulsation.
pub fn quantifier(notes: &[Note], temps: &[f32], premiers: &[f32], metrique: u32) -> MesuresPiano {
    let quelle = mains(notes);
    let portee = |main: Main| -> Vec<Mesure> {
        let rangs: Vec<u32> = (0..notes.len() as u32)
            .filter(|&i| quelle[i as usize] == main)
            .collect();
        let siennes: Vec<Note> = rangs.iter().map(|&i| notes[i as usize].clone()).collect();
        let mut mesures = quantifier_accords(&siennes, temps, premiers, metrique);
        for e in mesures.iter_mut().flat_map(|m| m.evenements.iter_mut()) {
            if let Some(r) = e.note.as_mut() {
                *r = rangs[*r as usize];
            }
        }
        mesures
    };
    MesuresPiano {
        droite: portee(Main::Droite),
        gauche: portee(Main::Gauche),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(debut_s: f32, fin_s: f32, hauteur: u8) -> Note {
        Note {
            debut_s,
            fin_s,
            hauteur,
            amplitude: 1.0,
            corde: None,
            frette: None,
        }
    }

    #[test]
    fn basse_a_gauche_accord_a_droite() {
        // Do2 seul, puis do4-mi4-sol4 avec do3 dessous.
        let notes = vec![
            note(0.0, 1.0, 36),
            note(1.0, 2.0, 48),
            note(1.0, 2.0, 60),
            note(1.0, 2.0, 64),
            note(1.0, 2.0, 67),
        ];
        let m = mains(&notes);
        assert_eq!(
            m,
            vec![
                Main::Gauche,
                Main::Gauche,
                Main::Droite,
                Main::Droite,
                Main::Droite
            ]
        );
    }

    #[test]
    fn une_melodie_aigue_reste_a_droite() {
        let notes: Vec<Note> = [72u8, 74, 76, 77, 79, 77, 76, 74]
            .iter()
            .enumerate()
            .map(|(i, &h)| note(i as f32 * 0.5, i as f32 * 0.5 + 0.4, h))
            .collect();
        assert!(mains(&notes).iter().all(|&m| m == Main::Droite));
    }

    #[test]
    fn un_accord_trop_large_se_partage() {
        // Do2 à mi5 attaqués ensemble : aucune main ne couvre trois octaves.
        let notes: Vec<Note> = [36u8, 43, 48, 64, 67, 72, 76]
            .iter()
            .map(|&h| note(0.0, 1.0, h))
            .collect();
        let m = mains(&notes);
        assert_eq!(m[0], Main::Gauche);
        assert_eq!(m[6], Main::Droite);
        // Les mains ne se croisent pas.
        let derniere_gauche = m.iter().rposition(|&x| x == Main::Gauche).unwrap();
        let premiere_droite = m.iter().position(|&x| x == Main::Droite).unwrap();
        assert!(derniere_gauche < premiere_droite);
    }

    #[test]
    fn cinq_doigts_au_plus() {
        // Sept notes serrées à droite : il en reste cinq, extrêmes gardés.
        let notes: Vec<Note> = [60u8, 62, 64, 65, 67, 69, 71]
            .iter()
            .map(|&h| note(0.0, 1.0, h))
            .collect();
        let p = preparer(notes);
        let mut h: Vec<u8> = p.iter().map(|n| n.hauteur).collect();
        h.sort_unstable();
        assert!(h.len() <= 2 * DOIGTS);
        let q = mains(&p);
        for main in [Main::Gauche, Main::Droite] {
            assert!(q.iter().filter(|&&m| m == main).count() <= DOIGTS);
        }
        assert!(h.contains(&60) && h.contains(&71));
    }

    #[test]
    fn la_basse_tenue_garde_sa_duree() {
        // Quatre temps à 1 s ; ronde de do2 sous quatre noires à droite.
        let temps: Vec<f32> = (0..9).map(|i| i as f32).collect();
        let premiers = vec![0.0, 4.0];
        let mut notes = vec![note(0.0, 3.9, 36)];
        notes.extend((0..4).map(|i| note(i as f32, i as f32 + 0.9, 72)));
        let p = quantifier(&notes, &temps, &premiers, 4);
        assert_eq!(p.droite.len(), p.gauche.len());
        let g = &p.gauche[0].evenements;
        assert_eq!(g[0].seiziemes, 16);
        assert_eq!(g[0].note, Some(0));
        let d = &p.droite[0].evenements;
        assert_eq!(d.iter().filter(|e| e.jeu.is_some()).count(), 4);
        assert!(d.iter().filter_map(|e| e.note).all(|r| r >= 1));
    }
}
