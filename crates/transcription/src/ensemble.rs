// SPDX-License-Identifier: GPL-3.0-or-later
//! Ce que les partitions d'un morceau disent **ensemble** (6 déc.) : la
//! tonalité commune, qui devient l'armure de chaque partition, et les
//! accords, un par temps au plus, écrits au-dessus des portées.
//!
//! Point de départ, une analyse croisée de « Burnin' Alive » (AC/DC) et
//! « Andy » (Zappa) : la tonalité de l'ensemble se trouve sûrement (r = 0,83
//! à 0,87), alors que chaque partition, seule, est écrite en do avec des
//! altérations partout. Voir `docs/journal.md`, 6 déc.
//!
//! - [`tonalite`] : profils de Krumhansl et Kessler, corrélés à
//!   l'histogramme des classes de hauteur de toutes les parties (durées
//!   pondérées) ; armure de la gamme majeure ou de la relative majeure.
//! - [`accords`] : par temps de la pulsation, le chroma des parties
//!   harmoniques (guitare, piano), la basse qui vote pour la fondamentale,
//!   la voix pour un peu ; comparé à des modèles d'accords ; puis Viterbi
//!   sur les temps, un changement d'accord coûtant [`CHANGEMENT`] — un
//!   accord ne tombe pas à chaque note de passage. Chaque changement est
//!   situé dans sa mesure, en doubles croches, comme les notes.

use serde::{Deserialize, Serialize};

use crate::quantification::{indice, DIVISIONS};
use crate::Note;

/// Le rôle d'une partie dans l'harmonie.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    /// Guitare, piano : les accords.
    Harmonie,
    /// La basse : la fondamentale.
    Basse,
    /// La voix : la mélodie, pleine de notes de passage.
    Melodie,
}

impl Role {
    fn poids(self) -> f32 {
        match self {
            Role::Harmonie => 1.0,
            Role::Basse => 0.6,
            Role::Melodie => 0.25,
        }
    }
}

/// Une partie du morceau : ses notes et son rôle. Les notes de confiance
/// nulle (le chant crié) ne comptent pas : leur hauteur est indicative.
pub struct Partie<'a> {
    pub notes: &'a [Note],
    pub role: Role,
}

/// La tonalité commune.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Tonalite {
    /// Classe de hauteur de la tonique (0 = do).
    pub tonique: u8,
    pub mineur: bool,
    /// L'armure : dièses (> 0) ou bémols (< 0), de −6 à 6.
    pub armure: i8,
    /// Corrélation au profil retenu : moins de 0,6, peu sûre.
    pub confiance: f32,
}

/// Un accord du morceau, de son temps de départ au suivant.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct AccordMorceau {
    pub debut_s: f32,
    pub fin_s: f32,
    /// Classe de hauteur de la fondamentale.
    pub fondamentale: u8,
    /// Le nom, épelé selon l'armure (« C#m », « Eb7 », « A5 »).
    pub nom: String,
    /// La mesure où il commence (rang dans les premiers temps) et la double
    /// croche dans la mesure.
    pub mesure: u32,
    pub seizieme: u32,
}

/// Profils de Krumhansl et Kessler (1982).
const MAJEUR: [f32; 12] = [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINEUR: [f32; 12] = [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];
/// Armure d'une tonalité majeure, par classe de hauteur de la tonique (ré♭
/// plutôt que do♯, fa♯ plutôt que sol♭).
const ARMURE_MAJEURE: [i8; 12] = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];

fn correlation(a: &[f32; 12], b: &[f32; 12]) -> f32 {
    let ma = a.iter().sum::<f32>() / 12.0;
    let mb = b.iter().sum::<f32>() / 12.0;
    let (mut num, mut da, mut db) = (0.0, 0.0, 0.0);
    for k in 0..12 {
        num += (a[k] - ma) * (b[k] - mb);
        da += (a[k] - ma).powi(2);
        db += (b[k] - mb).powi(2);
    }
    if da <= 0.0 || db <= 0.0 {
        0.0
    } else {
        num / (da * db).sqrt()
    }
}

fn sure(n: &Note) -> bool {
    n.amplitude > 0.0 && n.fin_s > n.debut_s
}

/// La tonalité de l'ensemble ; `None` sans note.
pub fn tonalite(parties: &[Partie]) -> Option<Tonalite> {
    let mut h = [0f32; 12];
    for p in parties {
        for n in p.notes.iter().filter(|n| sure(n)) {
            h[(n.hauteur % 12) as usize] += n.fin_s - n.debut_s;
        }
    }
    if h.iter().sum::<f32>() <= 0.0 {
        return None;
    }
    let mut meilleure: Option<(f32, u8, bool)> = None;
    for (profil, mineur) in [(&MAJEUR, false), (&MINEUR, true)] {
        for t in 0..12u8 {
            let mut tourne = [0f32; 12];
            for k in 0..12 {
                tourne[(k + t as usize) % 12] = profil[k];
            }
            let r = correlation(&tourne, &h);
            if meilleure.is_none_or(|m| r > m.0) {
                meilleure = Some((r, t, mineur));
            }
        }
    }
    let (r, t, mineur) = meilleure?;
    let majeure = if mineur { (t + 3) % 12 } else { t };
    Some(Tonalite {
        tonique: t,
        mineur,
        armure: ARMURE_MAJEURE[majeure as usize],
        confiance: r,
    })
}

/// Une qualité d'accord : suffixe, intervalles pondérés, pénalité.
type Qualite = (&'static str, &'static [(u8, f32)], f32);

/// Les qualités d'accord reconnues : suffixe et intervalles depuis la
/// fondamentale (pondérés : la tierce compte plus que la quinte).
///
/// Et une pénalité : à score voisin, la triade majeure ou mineure avant la
/// tétrade (0,04), et bien avant la quinte seule, le sus4 et le diminué.
/// Réglé sur Isophonics (`experiments/ensemble/regler.py`, 6 déc.) : sans
/// ces pénalités, quintes et sus4 prenaient la place des triades (majmin
/// 0,50 sur dix Beatles) ; avec, 0,82. Une quinte pure, sans tierce, garde
/// encore 0,21 d'avance sur la triade : les accords de quinte d'AC/DC
/// restent des « 5 ».
/// Tenu sur les vingt autres morceaux du banc : majmin 0,42 → 0,70.
const QUALITES: &[Qualite] = &[
    ("", &[(0, 1.0), (4, 1.0), (7, 0.8)], 0.0),
    ("m", &[(0, 1.0), (3, 1.0), (7, 0.8)], 0.0),
    ("7", &[(0, 1.0), (4, 1.0), (7, 0.7), (10, 0.8)], 0.04),
    ("m7", &[(0, 1.0), (3, 1.0), (7, 0.7), (10, 0.8)], 0.04),
    ("5", &[(0, 1.0), (7, 1.0)], 0.15),
    ("sus4", &[(0, 1.0), (5, 1.0), (7, 0.8)], 0.12),
    ("dim", &[(0, 1.0), (3, 1.0), (6, 1.0)], 0.05),
];
/// Bonus quand la basse joue la fondamentale.
const BONUS_BASSE: f32 = 0.15;
/// Coût d'un changement d'accord d'un temps au suivant.
pub const CHANGEMENT: f32 = 0.25;
/// Sous ce score, pas d'accord : « N.C. », rien d'écrit.
const SCORE_MIN: f32 = 0.45;

const DIESES: [&str; 12] = [
    "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
];
const BEMOLS: [&str; 12] = [
    "C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B",
];

/// Le nom d'une classe de hauteur, épelé selon l'armure.
pub fn nom_note(pc: u8, armure: i8) -> &'static str {
    if armure < 0 {
        BEMOLS[(pc % 12) as usize]
    } else {
        DIESES[(pc % 12) as usize]
    }
}

/// Le score d'un accord (fondamentale, qualité) pour un chroma normé et la
/// basse du temps.
fn score(chroma: &[f32; 12], basse: &[f32; 12], f: u8, q: usize) -> f32 {
    let (_, intervalles, penalite) = QUALITES[q];
    let mut modele = [0f32; 12];
    for &(i, p) in intervalles {
        modele[((f + i) % 12) as usize] = p;
    }
    let norme_m = modele.iter().map(|x| x * x).sum::<f32>().sqrt();
    let cos = (0..12).map(|k| chroma[k] * modele[k]).sum::<f32>() / norme_m;
    let total_basse: f32 = basse.iter().sum();
    let bonus = if total_basse > 0.0 {
        BONUS_BASSE * basse[f as usize] / total_basse
    } else {
        0.0
    };
    cos + bonus - penalite
}

/// Les accords du morceau, sur les temps `temps` et les mesures `premiers`
/// de la pulsation, épelés selon `armure`.
pub fn accords(
    parties: &[Partie],
    temps: &[f32],
    premiers: &[f32],
    armure: i8,
) -> Vec<AccordMorceau> {
    if temps.len() < 2 || premiers.is_empty() {
        return Vec::new();
    }
    let n = temps.len() - 1;
    // Chroma et basse de chaque temps : durée de recouvrement × poids.
    let mut chromas = vec![[0f32; 12]; n];
    let mut basses = vec![[0f32; 12]; n];
    for p in parties {
        for note in p.notes.iter().filter(|n| sure(n)) {
            let pc = (note.hauteur % 12) as usize;
            let a = temps
                .partition_point(|&t| t <= note.debut_s)
                .saturating_sub(1);
            for k in a..n {
                let (t0, t1) = (temps[k], temps[k + 1]);
                if t0 >= note.fin_s {
                    break;
                }
                let o = note.fin_s.min(t1) - note.debut_s.max(t0);
                if o <= 0.0 {
                    continue;
                }
                chromas[k][pc] += o * p.role.poids();
                if p.role == Role::Basse {
                    basses[k][pc] += o;
                }
            }
        }
    }
    let n_q = QUALITES.len();
    let etats = 12 * n_q + 1; // + « pas d'accord »
    let silence = etats - 1;
    // Scores d'émission.
    let emission: Vec<Vec<f32>> = chromas
        .iter()
        .zip(&basses)
        .map(|(c, b)| {
            let norme = c.iter().map(|x| x * x).sum::<f32>().sqrt();
            let mut e = vec![0f32; etats];
            if norme <= 1e-6 {
                e[silence] = 1.0;
                return e;
            }
            let c = c.map(|x| x / norme);
            for f in 0..12u8 {
                for q in 0..n_q {
                    e[f as usize * n_q + q] = score(&c, b, f, q);
                }
            }
            e[silence] = SCORE_MIN;
            e
        })
        .collect();
    // Viterbi (maximisation).
    let mut cumul = emission[0].clone();
    let mut retours = vec![vec![0usize; etats]; n];
    for k in 1..n {
        let (meilleur_prec, arg) = cumul.iter().enumerate().fold(
            (f32::NEG_INFINITY, 0),
            |m, (i, &v)| if v > m.0 { (v, i) } else { m },
        );
        let mut suivant = vec![0f32; etats];
        for s in 0..etats {
            let rester = cumul[s];
            let changer = meilleur_prec - CHANGEMENT;
            let (v, d) = if rester >= changer {
                (rester, s)
            } else {
                (changer, arg)
            };
            suivant[s] = v + emission[k][s];
            retours[k][s] = d;
        }
        cumul = suivant;
    }
    let mut s = cumul
        .iter()
        .enumerate()
        .fold(
            (f32::NEG_INFINITY, 0),
            |m, (i, &v)| if v > m.0 { (v, i) } else { m },
        )
        .1;
    let mut chemin = vec![0usize; n];
    for k in (0..n).rev() {
        chemin[k] = s;
        s = retours[k][s];
    }
    // Les segments, situés dans leurs mesures.
    let premier = indice(temps, premiers[0]);
    let bornes: Vec<f32> = premiers.iter().map(|&p| indice(temps, p)).collect();
    let mut sortie: Vec<AccordMorceau> = Vec::new();
    for k in 0..n {
        let etat = chemin[k];
        if k > 0 && chemin[k - 1] == etat {
            if let Some(a) = sortie.last_mut() {
                a.fin_s = temps[k + 1];
            }
            continue;
        }
        if etat == silence || (k as f32) < premier - 0.01 {
            continue;
        }
        let (f, q) = ((etat / n_q) as u8, etat % n_q);
        let m = bornes
            .partition_point(|&b| b <= k as f32 + 0.01)
            .saturating_sub(1);
        let seizieme = ((k as f32 - bornes[m]) * DIVISIONS as f32).round().max(0.0) as u32;
        sortie.push(AccordMorceau {
            debut_s: temps[k],
            fin_s: temps[k + 1],
            fondamentale: f,
            nom: format!("{}{}", nom_note(f, armure), QUALITES[q].0),
            mesure: m as u32,
            seizieme,
        });
    }
    sortie
}

/// Les accords du morceau en segments chiffrés ([`crate::accords::Segment`]),
/// pour les formes de guitare et le doigté guidé. Un nom que
/// [`crate::accords::Accord::du_nom`] ne lit pas garde son nom, sans forme.
pub fn segments(accords: &[AccordMorceau]) -> Vec<crate::accords::Segment> {
    accords
        .iter()
        .map(|a| crate::accords::Segment {
            debut_s: a.debut_s,
            fin_s: a.fin_s,
            accord: crate::accords::Accord::du_nom(&a.nom),
            nom: a.nom.clone(),
        })
        .collect()
}

/// L'empreinte d'une suite d'accords (FNV-1a sur débuts et noms) : le
/// doigté de guitare qu'elle a guidé la garde, et se repose quand elle
/// change (une partie de plus change l'harmonie).
pub fn signature(accords: &[AccordMorceau]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut melanger = |octets: &[u8]| {
        for &o in octets {
            h ^= o as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    };
    for a in accords {
        melanger(&a.debut_s.to_bits().to_le_bytes());
        melanger(a.nom.as_bytes());
        melanger(&[0]);
    }
    format!("{h:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(debut: f32, fin: f32, hauteur: u8) -> Note {
        Note {
            debut_s: debut,
            fin_s: fin,
            hauteur,
            amplitude: 1.0,
            corde: None,
            frette: None,
        }
    }

    /// Une grille à 120 BPM, 4/4 : temps toutes les 0,5 s.
    fn grille(mesures: usize) -> (Vec<f32>, Vec<f32>) {
        (
            (0..=mesures * 4).map(|k| k as f32 * 0.5).collect(),
            (0..mesures).map(|m| m as f32 * 2.0).collect(),
        )
    }

    /// Un accord tenu une mesure : ses notes (hauteurs MIDI), à la guitare.
    fn mesure(m: usize, hauteurs: &[u8]) -> Vec<Note> {
        let t = m as f32 * 2.0;
        hauteurs.iter().map(|&h| note(t, t + 2.0, h)).collect()
    }

    #[test]
    fn la_tonalite_de_do_diese_mineur() {
        // i – VI – VII – i en do♯ mineur : C#m A B C#m.
        let mut g = Vec::new();
        for (m, a) in [[61u8, 64, 68], [57, 61, 64], [59, 63, 66], [61, 64, 68]]
            .iter()
            .enumerate()
        {
            g.extend(mesure(m, a));
        }
        let t = tonalite(&[Partie {
            notes: &g,
            role: Role::Harmonie,
        }])
        .unwrap();
        assert_eq!((t.tonique, t.mineur, t.armure), (1, true, 4), "{t:?}");
    }

    #[test]
    fn les_accords_suivent_la_grille_et_la_basse() {
        // Une mesure chacun : E, A, B7, puis Am en bémols.
        let (temps, premiers) = grille(4);
        let mut g = Vec::new();
        g.extend(mesure(0, &[52, 56, 59, 64]));
        g.extend(mesure(1, &[57, 61, 64]));
        g.extend(mesure(2, &[59, 63, 66, 69]));
        g.extend(mesure(3, &[57, 60, 64]));
        let b: Vec<Note> = [40u8, 45, 47, 45]
            .iter()
            .enumerate()
            .map(|(m, &h)| note(m as f32 * 2.0, m as f32 * 2.0 + 1.9, h))
            .collect();
        let parties = [
            Partie {
                notes: &g,
                role: Role::Harmonie,
            },
            Partie {
                notes: &b,
                role: Role::Basse,
            },
        ];
        let a = accords(&parties, &temps, &premiers, 4);
        let noms: Vec<(&str, u32, u32)> = a
            .iter()
            .map(|a| (a.nom.as_str(), a.mesure, a.seizieme))
            .collect();
        assert_eq!(noms, [("E", 0, 0), ("A", 1, 0), ("B7", 2, 0), ("Am", 3, 0)]);
        let bemols = accords(&parties, &temps, &premiers, -3);
        assert_eq!(bemols[0].nom, "E");
    }

    #[test]
    fn une_note_de_passage_ne_change_pas_l_accord() {
        // Une mesure de do majeur, la mélodie passe par ré et fa.
        let (temps, premiers) = grille(1);
        let g = mesure(0, &[48, 52, 55]);
        let v = vec![
            note(0.0, 0.5, 72),
            note(0.5, 1.0, 74),
            note(1.0, 1.5, 77),
            note(1.5, 2.0, 76),
        ];
        let a = accords(
            &[
                Partie {
                    notes: &g,
                    role: Role::Harmonie,
                },
                Partie {
                    notes: &v,
                    role: Role::Melodie,
                },
            ],
            &temps,
            &premiers,
            0,
        );
        assert_eq!(a.len(), 1, "{a:?}");
        assert_eq!(a[0].nom, "C");
    }

    #[test]
    fn le_silence_n_a_pas_d_accord() {
        let (temps, premiers) = grille(2);
        let g = mesure(1, &[48, 52, 55]);
        let a = accords(
            &[Partie {
                notes: &g,
                role: Role::Harmonie,
            }],
            &temps,
            &premiers,
            0,
        );
        assert_eq!(a.len(), 1);
        assert_eq!((a[0].mesure, a[0].nom.as_str()), (1, "C"));
    }
}
