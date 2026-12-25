// SPDX-License-Identifier: GPL-3.0-or-later
//! L'étagère d'Écouter : ranger les albums sur une ligne de sorte que chacun
//! soit à côté de ceux qui lui ressemblent à l'oreille.
//!
//! La carte du son a deux dimensions, l'étagère une seule : on cherche le plus
//! court chemin qui passe une fois par chaque album (voyageur de commerce).
//! Plus proche voisin pour partir, puis 2-opt (retourner un tronçon) et Or-opt
//! (déplacer un à trois albums) tant que le tour raccourcit. Sur 2 100 albums,
//! le voisin d'étagère est, en médiane, le deuxième plus proche sur la carte.

/// Au-delà, le tour ne raccourcit presque plus (cinq passes suffisent sur
/// 2 100 albums) : une borne, pas un réglage.
const PASSES_MAX: usize = 40;
const GAIN_MIN: f64 = 1e-9;

/// Le point le plus central d'un nuage : celui dont la somme des distances aux
/// autres est la plus petite. Un vrai morceau, contrairement à la moyenne, qui
/// tomberait entre deux styles pour un album partagé. `None` si vide.
pub fn plus_central(points: &[(f32, f32)]) -> Option<(f32, f32)> {
    let somme = |p: &(f32, f32)| points.iter().map(|q| distance(*p, *q)).sum::<f64>();
    points
        .iter()
        .map(|p| (somme(p), *p))
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, p)| p)
}

fn distance(a: (f32, f32), b: (f32, f32)) -> f64 {
    f64::from(a.0 - b.0).hypot(f64::from(a.1 - b.1))
}

/// L'ordre des points sur l'étagère, par indices. Sans hasard : les mêmes
/// points donnent le même ordre.
pub fn ordonner(points: &[(f32, f32)]) -> Vec<usize> {
    let n = points.len();
    let d = |i: usize, j: usize| distance(points[i], points[j]);
    if n < 4 {
        return (0..n).collect();
    }
    let mut tour = plus_proche_voisin(n, &d);
    for _ in 0..PASSES_MAX {
        let retourne = deux_opt(&mut tour, &d);
        let deplace = or_opt(&mut tour, &d);
        if !retourne && !deplace {
            break;
        }
    }
    // Le tour est fermé, l'étagère a deux bouts : on coupe au plus grand saut.
    let coupe = (0..n)
        .max_by(|&a, &b| d(tour[a], tour[(a + 1) % n]).total_cmp(&d(tour[b], tour[(b + 1) % n])))
        .map_or(0, |i| (i + 1) % n);
    tour.rotate_left(coupe);
    tour
}

fn plus_proche_voisin(n: usize, d: &impl Fn(usize, usize) -> f64) -> Vec<usize> {
    let mut restants: Vec<usize> = (1..n).collect();
    let mut tour = vec![0];
    let mut ici = 0;
    while let Some(k) =
        (0..restants.len()).min_by(|&a, &b| d(ici, restants[a]).total_cmp(&d(ici, restants[b])))
    {
        ici = restants.swap_remove(k);
        tour.push(ici);
    }
    tour
}

/// Une passe de 2-opt : retourne les tronçons dont l'inversion raccourcit le
/// tour. Vrai si quelque chose a bougé.
fn deux_opt(tour: &mut [usize], d: &impl Fn(usize, usize) -> f64) -> bool {
    let n = tour.len();
    let mut bouge = false;
    for i in 0..n - 2 {
        for j in i + 2..n {
            if i == 0 && j == n - 1 {
                continue; // la même arête, vue des deux côtés
            }
            let (a, b, c, e) = (tour[i], tour[i + 1], tour[j], tour[(j + 1) % n]);
            if d(a, c) + d(b, e) < d(a, b) + d(c, e) - GAIN_MIN {
                tour[i + 1..=j].reverse();
                bouge = true;
            }
        }
    }
    bouge
}

/// Une passe d'Or-opt : déplace un à trois albums voisins là où ils allongent
/// le moins le tour, à l'endroit ou retournés.
fn or_opt(tour: &mut Vec<usize>, d: &impl Fn(usize, usize) -> f64) -> bool {
    let n = tour.len();
    let mut bouge = false;
    for taille in 1..=3 {
        for i in 1..n.saturating_sub(taille) {
            let (avant, tete, queue, apres) =
                (tour[i - 1], tour[i], tour[i + taille - 1], tour[i + taille]);
            let gagne = d(avant, tete) + d(queue, apres) - d(avant, apres);
            if gagne <= GAIN_MIN {
                continue;
            }
            let mut mieux: Option<(f64, usize, bool)> = None;
            for j in (0..n - 1).filter(|j| !(i - 1..i + taille).contains(j)) {
                let (x, y) = (tour[j], tour[j + 1]);
                for (cout, retourne) in [
                    (d(x, tete) + d(queue, y) - d(x, y), false),
                    (d(x, queue) + d(tete, y) - d(x, y), true),
                ] {
                    if cout < mieux.map_or(gagne - GAIN_MIN, |m| m.0) {
                        mieux = Some((cout, j, retourne));
                    }
                }
            }
            if let Some((_, j, retourne)) = mieux {
                let mut troncon: Vec<usize> = tour.drain(i..i + taille).collect();
                if retourne {
                    troncon.reverse();
                }
                let place = if j >= i { j + 1 - taille } else { j + 1 };
                tour.splice(place..place, troncon);
                bouge = true;
            }
        }
    }
    bouge
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_ligne_melangee_retrouve_son_ordre() {
        // Vingt points alignés, donnés dans le désordre.
        let points: Vec<(f32, f32)> = (0..20).map(|i| ((i * 7 % 20) as f32, 0.0)).collect();
        let xs: Vec<f32> = ordonner(&points).iter().map(|&i| points[i].0).collect();
        let croissant = xs.windows(2).all(|w| w[1] > w[0]);
        let decroissant = xs.windows(2).all(|w| w[1] < w[0]);
        assert!(croissant || decroissant, "{xs:?}");
    }

    #[test]
    fn chaque_album_une_fois_et_les_groupes_restent_ensemble() {
        // Trois groupes éloignés, entrelacés à l'entrée.
        let mut graine = 7u32;
        let mut alea = || {
            graine = graine.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (graine >> 16) as f32 / 65_536.0
        };
        let centres = [(0.0, 0.0), (50.0, 0.0), (0.0, 50.0)];
        let points: Vec<(f32, f32)> = (0..150)
            .map(|i| (centres[i % 3].0 + alea(), centres[i % 3].1 + alea()))
            .collect();
        let ordre = ordonner(&points);
        let mut tri = ordre.clone();
        tri.sort_unstable();
        assert_eq!(tri, (0..150).collect::<Vec<_>>());
        let passages = ordre.windows(2).filter(|w| w[0] % 3 != w[1] % 3).count();
        assert_eq!(passages, 2);
    }

    #[test]
    fn petits_rayons_et_points_confondus() {
        for n in 0..8 {
            assert_eq!(ordonner(&vec![(1.0, 1.0); n]).len(), n);
        }
    }

    #[test]
    fn le_plus_central_est_un_vrai_morceau() {
        let p = [(0.0, 0.0), (1.0, 0.0), (1.2, 0.0), (9.0, 0.0)];
        assert_eq!(plus_central(&p), Some((1.0, 0.0)));
        assert_eq!(plus_central(&[]), None);
    }
}
