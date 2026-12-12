// SPDX-License-Identifier: GPL-3.0-or-later
//! Comment jouer un accord à la guitare : les formes que plaque un
//! guitariste, tirées des cinq formes mobiles du système CAGED (formes de
//! do, la, sol, mi, ré). À la frette 0, chacune est un accord ouvert (do,
//! la, sol, mi, ré et leurs variantes) ; plus haut, elle devient un barré
//! (formes de mi et de la) ou une forme mobile.
//!
//! Le doigté de la tablature ([`crate::guitare`]) préfère une position qui
//! tombe dans une de ces formes ; le diagramme affiché au-dessus de la
//! partition est la forme ainsi retenue.

use super::{Accord, Nature};
use crate::guitare::STANDARD;

/// Frette la plus haute d'une forme proposée.
const FRETTE_MAX: u8 = 15;

/// Une forme d'accord : la frette de chaque corde, de la grave (mi2) à
/// l'aiguë (mi4) ; `None` : corde étouffée.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Forme {
    pub frettes: [Option<u8>; 6],
    /// Frette du barré, s'il y en a un.
    pub barre: Option<u8>,
}

impl Forme {
    /// La frette appuyée la plus basse (la position de la main) ; `None` :
    /// tout à vide.
    pub fn position(&self) -> Option<u8> {
        self.frettes
            .iter()
            .flatten()
            .copied()
            .filter(|&f| f > 0)
            .min()
    }

    /// La note `(corde, frette)` fait-elle partie de la forme ?
    pub fn contient(&self, corde: u8, frette: u8) -> bool {
        self.frettes.get(corde as usize).copied().flatten() == Some(frette)
    }

    /// Les hauteurs MIDI jouées, accordage standard.
    pub fn hauteurs(&self) -> Vec<u8> {
        self.frettes
            .iter()
            .zip(STANDARD)
            .filter_map(|(f, v)| f.map(|f| v + f))
            .collect()
    }
}

/// Une forme CAGED : frettes relatives au sillet de la forme, corde de la
/// fondamentale (0 = mi grave).
struct Gabarit {
    frettes: [Option<u8>; 6],
    corde_fondamentale: usize,
    /// Le gabarit se joue en barré (formes de mi et de la).
    barre: bool,
}

const X: Option<u8> = None;
const fn o(f: u8) -> Option<u8> {
    Some(f)
}

/// Les gabarits d'une nature, les plus courants d'abord.
fn gabarits(nature: Nature) -> Vec<Gabarit> {
    let e = |f: [Option<u8>; 6]| Gabarit {
        frettes: f,
        corde_fondamentale: 0,
        barre: true,
    };
    let a = |f: [Option<u8>; 6]| Gabarit {
        frettes: f,
        corde_fondamentale: 1,
        barre: true,
    };
    let c = |f: [Option<u8>; 6]| Gabarit {
        frettes: f,
        corde_fondamentale: 1,
        barre: false,
    };
    let g = |f: [Option<u8>; 6]| Gabarit {
        frettes: f,
        corde_fondamentale: 0,
        barre: false,
    };
    let d = |f: [Option<u8>; 6]| Gabarit {
        frettes: f,
        corde_fondamentale: 2,
        barre: false,
    };
    match nature {
        Nature::Maj => vec![
            e([o(0), o(2), o(2), o(1), o(0), o(0)]),
            a([X, o(0), o(2), o(2), o(2), o(0)]),
            c([X, o(3), o(2), o(0), o(1), o(0)]),
            g([o(3), o(2), o(0), o(0), o(0), o(3)]),
            d([X, X, o(0), o(2), o(3), o(2)]),
        ],
        Nature::Min => vec![
            e([o(0), o(2), o(2), o(0), o(0), o(0)]),
            a([X, o(0), o(2), o(2), o(1), o(0)]),
            c([X, o(3), o(1), o(0), o(1), X]),
            d([X, X, o(0), o(2), o(3), o(1)]),
        ],
        Nature::Sept => vec![
            e([o(0), o(2), o(0), o(1), o(0), o(0)]),
            a([X, o(0), o(2), o(0), o(2), o(0)]),
            c([X, o(3), o(2), o(3), o(1), o(0)]),
            g([o(3), o(2), o(0), o(0), o(0), o(1)]),
            d([X, X, o(0), o(2), o(1), o(2)]),
        ],
        Nature::Min7 => vec![
            e([o(0), o(2), o(0), o(0), o(0), o(0)]),
            a([X, o(0), o(2), o(0), o(1), o(0)]),
            d([X, X, o(0), o(2), o(1), o(1)]),
        ],
        Nature::Maj7 => vec![
            e([o(0), o(2), o(1), o(1), o(0), o(0)]),
            a([X, o(0), o(2), o(1), o(2), o(0)]),
            c([X, o(3), o(2), o(0), o(0), o(0)]),
            g([o(3), o(2), o(0), o(0), o(0), o(2)]),
            d([X, X, o(0), o(2), o(2), o(2)]),
        ],
        Nature::Minmaj7 => vec![
            e([o(0), o(2), o(1), o(0), o(0), o(0)]),
            a([X, o(0), o(2), o(1), o(1), o(0)]),
            d([X, X, o(0), o(2), o(2), o(1)]),
        ],
        Nature::Maj6 => vec![
            e([o(0), o(2), o(2), o(1), o(2), o(0)]),
            a([X, o(0), o(2), o(2), o(2), o(2)]),
            g([o(3), o(2), o(0), o(0), o(0), o(0)]),
            d([X, X, o(0), o(2), o(0), o(2)]),
        ],
        Nature::Min6 => vec![
            e([o(0), o(2), o(2), o(0), o(2), o(0)]),
            a([X, o(0), o(2), o(2), o(1), o(2)]),
            d([X, X, o(0), o(2), o(0), o(1)]),
        ],
        Nature::Sus4 => vec![
            e([o(0), o(2), o(2), o(2), o(0), o(0)]),
            a([X, o(0), o(2), o(2), o(3), o(0)]),
            d([X, X, o(0), o(2), o(3), o(3)]),
        ],
        Nature::Sus2 => vec![
            a([X, o(0), o(2), o(2), o(0), o(0)]),
            d([X, X, o(0), o(2), o(3), o(0)]),
            e([o(0), o(2), o(4), o(4), o(0), o(0)]),
        ],
        Nature::Dim => vec![
            a([X, o(0), o(1), o(2), o(1), X]),
            d([X, X, o(0), o(1), o(3), o(1)]),
            e([o(0), o(1), o(2), o(0), X, X]),
        ],
        Nature::Aug => vec![
            a([X, o(0), o(3), o(2), o(2), o(1)]),
            d([X, X, o(0), o(3), o(3), o(2)]),
            e([o(0), o(3), o(2), o(1), o(1), o(0)]),
        ],
        Nature::Dim7 => vec![
            a([X, o(0), o(1), o(2), o(1), o(2)]),
            d([X, X, o(0), o(1), o(0), o(1)]),
            e([o(0), o(1), o(2), o(0), o(2), o(0)]),
        ],
        // Accords de puissance : fondamentale, quinte, octave, sur la corde
        // de mi ou de la, sans barré.
        Nature::Cinq => vec![
            g([o(0), o(2), o(2), X, X, X]),
            c([X, o(0), o(2), o(2), X, X]),
        ],
        Nature::Hdim7 => vec![
            a([X, o(0), o(1), o(0), o(1), X]),
            d([X, X, o(0), o(1), o(1), o(1)]),
            e([o(0), o(1), o(0), o(0), X, X]),
        ],
    }
}

/// Les formes d'un accord sur le manche, accordage standard : chaque
/// gabarit posé là où sa fondamentale tombe juste, et une octave plus haut
/// tant que le manche le permet. Les plus basses d'abord (ouvertes,
/// puis par position).
pub fn formes(accord: &Accord) -> Vec<Forme> {
    let mut sortie = Vec::new();
    for gab in gabarits(accord.nature) {
        let c = gab.corde_fondamentale;
        let rel = gab.frettes[c].expect("la fondamentale est jouée");
        let vide = STANDARD[c] % 12;
        // Frette du sillet de la forme où la fondamentale tombe juste.
        let base = (accord.fondamentale as i32 - vide as i32 - rel as i32).rem_euclid(12) as u8;
        for r in [base, base + 12] {
            let frettes = gab.frettes.map(|f| f.map(|f| f + r));
            if frettes.iter().flatten().any(|&f| f > FRETTE_MAX) {
                continue;
            }
            let barre = (gab.barre && r > 0).then_some(r);
            // Hors barré, une forme posée plus haut que le sillet laisse ses
            // « 0 » à jouer frettés : ça reste une forme jouable tant que la
            // main ne s'écarte pas de plus de quatre frettes.
            let appuyees: Vec<u8> = frettes
                .iter()
                .flatten()
                .copied()
                .filter(|&f| f > 0)
                .collect();
            if let (Some(min), Some(max)) = (appuyees.iter().min(), appuyees.iter().max()) {
                if max - min > crate::guitare::ECART_MAX {
                    continue;
                }
            }
            sortie.push((r, Forme { frettes, barre }));
        }
    }
    // Les ouvertes (sillet de la forme à 0) d'abord, puis par position.
    sortie.sort_by_key(|(r, _)| *r);
    let mut formes: Vec<Forme> = Vec::with_capacity(sortie.len());
    for (_, f) in sortie {
        if !formes.contains(&f) {
            formes.push(f);
        }
    }
    formes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accords::Nature;

    /// Chaque forme de chaque accord ne joue que des notes de l'accord, et
    /// toutes ses notes : une coquille dans un gabarit se voit ici.
    #[test]
    fn chaque_forme_joue_l_accord() {
        for fondamentale in 0..12 {
            for nature in Nature::TOUTES {
                let a = Accord {
                    fondamentale,
                    nature,
                };
                let f = formes(&a);
                assert!(!f.is_empty(), "{} sans forme", a.nom());
                for forme in &f {
                    let classes: Vec<u8> = forme.hauteurs().iter().map(|h| h % 12).collect();
                    for h in &classes {
                        assert!(a.classes().contains(h), "{} : {forme:?} joue {h}", a.nom());
                    }
                    // La fondamentale est jouée ; quinte ou tierce peut manquer
                    // dans les formes à quatre notes de 7e.
                    assert!(classes.contains(&fondamentale), "{} : {forme:?}", a.nom());
                    let manquantes = a.classes().iter().filter(|c| !classes.contains(c)).count();
                    assert!(manquantes <= 1, "{} : {forme:?}", a.nom());
                }
            }
        }
    }

    #[test]
    fn les_accords_ouverts_d_abord() {
        let mi = formes(&Accord {
            fondamentale: 4,
            nature: Nature::Maj,
        });
        assert_eq!(mi[0].frettes, [o(0), o(2), o(2), o(1), o(0), o(0)]);
        let la_m = formes(&Accord {
            fondamentale: 9,
            nature: Nature::Min,
        });
        assert_eq!(la_m[0].frettes, [X, o(0), o(2), o(2), o(1), o(0)]);
        let fa = formes(&Accord {
            fondamentale: 5,
            nature: Nature::Maj,
        });
        assert_eq!(fa[0].frettes, [o(1), o(3), o(3), o(2), o(1), o(1)]);
        assert_eq!(fa[0].barre, Some(1));
    }
}
