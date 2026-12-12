// SPDX-License-Identifier: GPL-3.0-or-later
//! Les accords chiffrés et leur jeu à la guitare. Les accords d'un morceau
//! viennent de ses partitions ([`crate::ensemble`], 6 déc.) ; [`formes`] dit
//! comment les plaquer à la guitare, et `guitare::poser_selon_accords` s'en
//! sert pour choisir les doigtés. Plan : `docs/plan-accords.md`.

pub mod formes;

use serde::{Deserialize, Serialize};

/// La nature d'un accord.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum Nature {
    Min,
    Maj,
    Dim,
    Aug,
    Min6,
    Maj6,
    Min7,
    Minmaj7,
    Maj7,
    Sept,
    Dim7,
    Hdim7,
    Sus2,
    Sus4,
    /// Accord de puissance : fondamentale et quinte (« A5 »).
    Cinq,
}

impl Nature {
    pub const TOUTES: [Nature; 15] = [
        Nature::Min,
        Nature::Maj,
        Nature::Dim,
        Nature::Aug,
        Nature::Min6,
        Nature::Maj6,
        Nature::Min7,
        Nature::Minmaj7,
        Nature::Maj7,
        Nature::Sept,
        Nature::Dim7,
        Nature::Hdim7,
        Nature::Sus2,
        Nature::Sus4,
        Nature::Cinq,
    ];

    /// Intervalles depuis la fondamentale, en demi-tons.
    pub fn intervalles(self) -> &'static [u8] {
        match self {
            Nature::Min => &[0, 3, 7],
            Nature::Maj => &[0, 4, 7],
            Nature::Dim => &[0, 3, 6],
            Nature::Aug => &[0, 4, 8],
            Nature::Min6 => &[0, 3, 7, 9],
            Nature::Maj6 => &[0, 4, 7, 9],
            Nature::Min7 => &[0, 3, 7, 10],
            Nature::Minmaj7 => &[0, 3, 7, 11],
            Nature::Maj7 => &[0, 4, 7, 11],
            Nature::Sept => &[0, 4, 7, 10],
            Nature::Dim7 => &[0, 3, 6, 9],
            Nature::Hdim7 => &[0, 3, 6, 10],
            Nature::Sus2 => &[0, 2, 7],
            Nature::Sus4 => &[0, 5, 7],
            Nature::Cinq => &[0, 7],
        }
    }

    /// Le chiffrage usuel, en ASCII (l'alphaTex ne veut pas d'autre chose).
    pub fn suffixe(self) -> &'static str {
        match self {
            Nature::Min => "m",
            Nature::Maj => "",
            Nature::Dim => "dim",
            Nature::Aug => "aug",
            Nature::Min6 => "m6",
            Nature::Maj6 => "6",
            Nature::Min7 => "m7",
            Nature::Minmaj7 => "m(maj7)",
            Nature::Maj7 => "maj7",
            Nature::Sept => "7",
            Nature::Dim7 => "dim7",
            Nature::Hdim7 => "m7b5",
            Nature::Sus2 => "sus2",
            Nature::Sus4 => "sus4",
            Nature::Cinq => "5",
        }
    }

    /// La nature d'un chiffrage (« m7 », « 5 », « » pour le majeur) ;
    /// `None` s'il n'est pas connu.
    pub fn du_suffixe(suffixe: &str) -> Option<Nature> {
        Nature::TOUTES.into_iter().find(|n| n.suffixe() == suffixe)
    }
}

/// Noms des fondamentales, en anglais comme sur les grilles publiées ;
/// bémols pour mi♭, la♭, si♭ (plus courants à la guitare que ré#, sol#, la#).
const NOMS: [&str; 12] = [
    "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
];

/// Un accord : fondamentale (classe de hauteur, 0 = do) et nature. Côté
/// TypeScript « AccordChiffre » : `Accord` y est déjà celui de l'accordeur.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "AccordChiffre")]
pub struct Accord {
    pub fondamentale: u8,
    pub nature: Nature,
}

impl Accord {
    /// L'accord d'un nom chiffré (« C#m7 », « Eb », « A5 ») : une lettre,
    /// une altération, puis le chiffrage ; `None` s'il n'est pas lu.
    pub fn du_nom(nom: &str) -> Option<Self> {
        let mut car = nom.chars();
        let lettre = car.next()?;
        let mut pc: i32 = match lettre {
            'C' => 0,
            'D' => 2,
            'E' => 4,
            'F' => 5,
            'G' => 7,
            'A' => 9,
            'B' => 11,
            _ => return None,
        };
        let mut reste = car.as_str();
        if let Some(r) = reste.strip_prefix('#') {
            pc += 1;
            reste = r;
        } else if let Some(r) = reste.strip_prefix('b') {
            pc -= 1;
            reste = r;
        }
        Some(Accord {
            fondamentale: pc.rem_euclid(12) as u8,
            nature: Nature::du_suffixe(reste)?,
        })
    }

    pub fn nom(&self) -> String {
        format!(
            "{}{}",
            NOMS[self.fondamentale as usize % 12],
            self.nature.suffixe()
        )
    }

    /// Les classes de hauteur de l'accord (0 = do).
    pub fn classes(&self) -> Vec<u8> {
        self.nature
            .intervalles()
            .iter()
            .map(|i| (self.fondamentale + i) % 12)
            .collect()
    }

    /// La hauteur MIDI appartient-elle à l'accord ?
    pub fn contient(&self, hauteur: u8) -> bool {
        self.classes().contains(&(hauteur % 12))
    }
}

/// Un accord tenu de `debut_s` à `fin_s` ; `accord` vide : sans accord
/// ou de chiffrage inconnu.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Segment {
    pub debut_s: f32,
    pub fin_s: f32,
    pub accord: Option<Accord>,
    /// Le nom à afficher (« Am7 ») ; vide sans accord.
    pub nom: String,
}

/// Le segment tenu à l'instant `t`.
pub fn a_l_instant(segments: &[Segment], t: f32) -> Option<&Segment> {
    let i = segments.partition_point(|s| s.debut_s <= t);
    i.checked_sub(1)
        .map(|i| &segments[i])
        .filter(|s| t < s.fin_s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn les_noms_de_l_ensemble_se_lisent() {
        for (nom, f, n) in [
            ("C", 0, Nature::Maj),
            ("C#m", 1, Nature::Min),
            ("Eb7", 3, Nature::Sept),
            ("Bbm7", 10, Nature::Min7),
            ("A5", 9, Nature::Cinq),
            ("Gsus4", 7, Nature::Sus4),
            ("F#dim", 6, Nature::Dim),
            ("Cb", 11, Nature::Maj),
        ] {
            let a = Accord::du_nom(nom).unwrap_or_else(|| panic!("{nom}"));
            assert_eq!((a.fondamentale, a.nature), (f, n), "{nom}");
        }
        assert!(Accord::du_nom("N.C.").is_none());
        assert!(Accord::du_nom("Hm").is_none());
    }

    #[test]
    fn le_segment_tenu() {
        let s = vec![
            Segment {
                debut_s: 0.0,
                fin_s: 1.0,
                accord: Accord::du_nom("C"),
                nom: "C".into(),
            },
            Segment {
                debut_s: 1.0,
                fin_s: 2.0,
                accord: Accord::du_nom("Am"),
                nom: "Am".into(),
            },
        ];
        assert_eq!(a_l_instant(&s, 1.2).unwrap().nom, "Am");
        assert!(a_l_instant(&s, 2.5).is_none());
    }
}
