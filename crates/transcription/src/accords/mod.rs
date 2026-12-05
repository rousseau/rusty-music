// SPDX-License-Identifier: GPL-3.0-or-later
//! Les accords d'un morceau, à l'audio : ChordNet « 2E1D » de ChordMini
//! (Nghia Phan et al., code et poids MIT, <https://github.com/ptnghia-j/ChordMini>),
//! par ONNX Runtime comme Basic Pitch. Plan : `docs/plan-accords.md`.
//!
//! 1. [`cqt`] : la CQT de librosa sur laquelle le réseau a appris ;
//! 2. le réseau, par fenêtres de 108 trames (10 s), seize à la fois :
//!    170 accords (12 fondamentales × 14 natures, « X » inconnu, « N » sans
//!    accord) ;
//! 3. [`decoder`] : lissage uniforme sur 9 trames, puis le plus probable ;
//! 4. [`par_temps`] : un accord par temps de la pulsation (vote des trames),
//!    les temps voisins de même accord fondus en un segment.
//!
//! [`formes`] dit comment les jouer à la guitare ; `guitare::poser` s'en
//! sert pour choisir les doigtés.
//!
//! Le signal : les stems sans la voix (ni la batterie, qui n'apporte rien à
//! l'harmonie), comme l'hôte de référence de l'export, qui valide sur le
//! stem instrumental.

pub mod cqt;
pub mod formes;

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

/// L'export ONNX de `musetric/chordmini-onnx` (MIT), tel quel : normalisation
/// comprise, 16 fenêtres de 108 trames par passe.
pub const POIDS: crate::Poids = crate::Poids {
    nom: "chordmini_chordnet.onnx",
    url: "https://huggingface.co/musetric/chordmini-onnx/resolve/main/chordnet.onnx",
    octets: 17_080_550,
    sha256: "1faee8e1cf168300afe0f47517e76836ac200c3841b0fb430fad7dfea5ad6394",
};

/// Trames par fenêtre du réseau.
pub const FENETRE: usize = 108;
/// Fenêtres par passe : le graphe publié est figé à 16.
pub const LOT: usize = 16;
/// Sorties du réseau.
pub const CLASSES: usize = 170;
/// Largeur du lissage, en trames (`smoothingKernel`).
const LISSAGE: usize = 9;

/// La nature d'un accord, dans l'ordre du vocabulaire de ChordMini
/// (`idx2voca_chord`).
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
}

impl Nature {
    pub const TOUTES: [Nature; 14] = [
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
        }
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
    /// L'accord d'une sortie du réseau ; `None` pour « X » et « N ».
    pub fn de_classe(i: usize) -> Option<Self> {
        (i < 168).then(|| Accord {
            fondamentale: (i / 14) as u8,
            nature: Nature::TOUTES[i % 14],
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
/// (silence, batterie seule) ou inconnu du vocabulaire.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Segment {
    pub debut_s: f32,
    pub fin_s: f32,
    pub accord: Option<Accord>,
    /// Le nom à afficher (« Am7 ») ; vide sans accord.
    pub nom: String,
}

pub struct Reconnaisseur {
    session: ort::session::Session,
}

impl Reconnaisseur {
    pub fn charger(chemin: &Path) -> Result<Self> {
        let session = ort::session::Session::builder()?
            .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level1)?
            .commit_from_file(chemin)?;
        Ok(Self { session })
    }

    /// Le modèle, trouvé parmi les poids de la machine.
    pub fn charger_installe() -> Result<Self> {
        let chemin = rusty_music_core::modeles::trouver(POIDS.nom).ok_or_else(|| {
            Error::PoidsAbsents(rusty_music_core::modeles::introuvable(POIDS.nom).to_string())
        })?;
        Self::charger(&chemin)
    }

    /// Les logits du réseau sur des caractéristiques [`cqt`] : `trames ×
    /// 170`. Les trames sont coupées en fenêtres de 108, complétées de zéros
    /// (comme `chordmini_runner`), et passées seize à la fois.
    pub fn logits(&mut self, trames: usize, caracteristiques: &[f32]) -> Result<Vec<f32>> {
        let fenetres = trames.div_ceil(FENETRE);
        let mut logits = Vec::with_capacity(trames * CLASSES);
        for lot in 0..fenetres.div_ceil(LOT) {
            let mut entree = vec![0.0f32; LOT * FENETRE * cqt::CASES];
            let debut = lot * LOT * FENETRE * cqt::CASES;
            let fin = (debut + entree.len()).min(caracteristiques.len());
            entree[..fin - debut].copy_from_slice(&caracteristiques[debut..fin]);
            let tenseur = ort::value::Tensor::from_array(
                ndarray::Array::from_shape_vec((LOT, FENETRE, cqt::CASES), entree)
                    .expect("forme d'entrée"),
            )?;
            let sortie = self
                .session
                .run(ort::inputs!["features" => tenseur.view()])?;
            let (_, l) = sortie["logits"].try_extract_tensor::<f32>()?;
            if l.len() != LOT * FENETRE * CLASSES {
                return Err(Error::Sortie(format!(
                    "{} logits pour {LOT} fenêtres",
                    l.len()
                )));
            }
            let reste = trames - (lot * LOT * FENETRE).min(trames);
            let utiles = reste.min(LOT * FENETRE);
            logits.extend_from_slice(&l[..utiles * CLASSES]);
        }
        Ok(logits)
    }

    /// Les accords d'un signal mono à `frequence` Hz, posés sur les temps de
    /// la pulsation.
    pub fn accords(&mut self, mono: &[f32], frequence: u32, temps: &[f32]) -> Result<Vec<Segment>> {
        let audio = if frequence == cqt::SR {
            mono.to_vec()
        } else {
            crate::basic_pitch::reechantillonner(mono, frequence, cqt::SR)?
        };
        let (trames, carac) = cqt::caracteristiques(&audio);
        let logits = self.logits(trames, &carac)?;
        let classes = decoder(&logits, trames);
        Ok(par_temps(&classes, cqt::duree_trame(), temps))
    }
}

/// Lissage uniforme sur [`LISSAGE`] trames (aux bords, sur celles qui
/// existent), puis la classe la plus probable de chaque trame.
pub fn decoder(logits: &[f32], trames: usize) -> Vec<usize> {
    let demi = LISSAGE / 2;
    (0..trames)
        .map(|t| {
            let (a, b) = (t.saturating_sub(demi), (t + demi + 1).min(trames));
            let mut somme = [0.0f32; CLASSES];
            for u in a..b {
                for (s, &l) in somme
                    .iter_mut()
                    .zip(&logits[u * CLASSES..(u + 1) * CLASSES])
                {
                    *s += l;
                }
            }
            (0..CLASSES)
                .max_by(|&i, &j| somme[i].total_cmp(&somme[j]))
                .unwrap_or(CLASSES - 1)
        })
        .collect()
}

/// Un accord par temps : les trames dont le milieu tombe dans le temps
/// votent (à égalité, la plus ancienne l'emporte). Un temps sans trame garde
/// l'accord du précédent. Les temps voisins de même accord forment un
/// segment ; avant le premier temps, rien.
pub fn par_temps(classes: &[usize], duree_trame: f32, temps: &[f32]) -> Vec<Segment> {
    let mut segments: Vec<Segment> = Vec::new();
    let fin_morceau = classes.len() as f32 * duree_trame;
    let mut precedente = CLASSES - 1;
    for (i, &debut) in temps.iter().enumerate() {
        let fin = temps.get(i + 1).copied().unwrap_or(fin_morceau.max(debut));
        let mut votes = [0u32; CLASSES];
        let mut premiere = [usize::MAX; CLASSES];
        for (t, &c) in classes.iter().enumerate() {
            let milieu = t as f32 * duree_trame;
            if milieu >= debut && milieu < fin {
                votes[c] += 1;
                premiere[c] = premiere[c].min(t);
            }
        }
        let classe = (0..CLASSES)
            .filter(|&c| votes[c] > 0)
            .max_by(|&a, &b| votes[a].cmp(&votes[b]).then(premiere[b].cmp(&premiere[a])))
            .unwrap_or(precedente);
        precedente = classe;
        let accord = Accord::de_classe(classe);
        match segments.last_mut() {
            Some(s) if s.accord == accord => s.fin_s = fin,
            _ => segments.push(Segment {
                debut_s: debut,
                fin_s: fin,
                accord,
                nom: accord.map(|a| a.nom()).unwrap_or_default(),
            }),
        }
    }
    segments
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
    fn le_vocabulaire_est_celui_de_chordmini() {
        // `config.json` de l'export : 0 « C:min », 1 « C », 57 « E »,
        // 128 « A:min », 167 « B:sus4 », 168 « X », 169 « N ».
        assert_eq!(Accord::de_classe(0).unwrap().nom(), "Cm");
        assert_eq!(Accord::de_classe(1).unwrap().nom(), "C");
        assert_eq!(Accord::de_classe(57).unwrap().nom(), "E");
        assert_eq!(Accord::de_classe(126).unwrap().nom(), "Am");
        assert_eq!(Accord::de_classe(132).unwrap().nom(), "Am7");
        assert_eq!(Accord::de_classe(167).unwrap().nom(), "Bsus4");
        assert!(Accord::de_classe(168).is_none());
        assert!(Accord::de_classe(169).is_none());
    }

    #[test]
    fn un_accord_par_temps_fondu_en_segments() {
        let d = 0.1;
        // 0–1 s : do (1), 1–2 s : la mineur (126), une trame parasite.
        let mut classes = vec![1usize; 10];
        classes.extend(vec![126usize; 10]);
        classes[4] = 57;
        let temps = [0.0, 0.5, 1.0, 1.5];
        let s = par_temps(&classes, d, &temps);
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].nom, "C");
        assert_eq!((s[0].debut_s, s[0].fin_s), (0.0, 1.0));
        assert_eq!(s[1].nom, "Am");
        assert!((s[1].fin_s - 2.0).abs() < 1e-6);
        assert_eq!(a_l_instant(&s, 1.2).unwrap().nom, "Am");
        assert!(a_l_instant(&s, 2.5).is_none());
    }

    #[test]
    fn le_lissage_efface_une_trame_isolee() {
        let mut logits = vec![0.0f32; 20 * CLASSES];
        for t in 0..20 {
            let c = if t == 10 { 57 } else { 1 };
            logits[t * CLASSES + c] = 5.0;
        }
        assert!(decoder(&logits, 20).iter().all(|&c| c == 1));
    }
}
