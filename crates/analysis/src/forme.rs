// SPDX-License-Identifier: GPL-3.0-or-later
//! La forme d'un morceau, tirée de son seul mixage : ses passages, ceux qui
//! reviennent, et l'accord entendu à chaque instant.
//!
//! C'est ce que dessine la vue « Dedans » du Parcours d'Écouter. Aucun modèle
//! et aucun démixage, à la différence de `sections` (transcription) qui nomme
//! couplets et refrains mais demande les pistes séparées : ici, les passages
//! portent des lettres, A, B, C, et deux passages de même lettre se
//! ressemblent.
//!
//! La méthode, en quatre temps :
//! 1. un chroma et un profil de timbre toutes les demi-secondes ;
//! 2. la ressemblance de chaque instant à chaque autre, moyennée le long de
//!    diagonales de 6 s de pentes voisines de 1 — un pianiste ne rejoue pas un
//!    thème exactement au même tempo ;
//! 3. des coupes là où la façon dont l'instant ressemble au reste du morceau
//!    change (matrice temps-retard lissée : Serrà et al., 2014), ou là où le
//!    timbre bascule ;
//! 4. un regroupement des passages qui se superposent le long d'une diagonale.
//!
//! Réglée sur treize enregistrements (piano seul, chanson, électronique, métal,
//! rap, folk, jazz) et relue contre la forme connue de quelques-uns, sans
//! vérité terrain annotée : les lettres et les accords sont des
//! **estimations**, et l'interface le dit.

use crate::mel::SR;
use rustfft::{num_complex::Complex, FftPlanner};

/// Trames par seconde du chroma et de l'énergie.
const CADENCE: usize = 10;
const N_FFT: usize = 16_384;
/// Trames de chroma par pas de la matrice de ressemblance : 0,5 s.
const PAS: usize = 5;
const PAS_S: f32 = PAS as f32 / CADENCE as f32;
const BANDES: usize = 20;
/// Longueur des diagonales, en pas (6 s), et pentes essayées.
const DIAGONALE: isize = 12;
const PENTES: [f32; 5] = [0.88, 0.94, 1.0, 1.06, 1.12];
/// Au-delà, la matrice (carrée en durée) coûterait trop : pas de forme.
const DUREE_MAX_S: f32 = 25.0 * 60.0;
const DUREE_MIN_S: f32 = 20.0;
/// Ressemblance à partir de laquelle deux groupes de passages n'en font qu'un.
const SEUIL_PARENTE: f32 = 0.70;
/// Coût d'un changement d'accord dans le chemin de Viterbi.
const COUT_ACCORD: f32 = 6.0;

/// Un passage du morceau.
#[derive(Debug, Clone, PartialEq)]
pub struct Passage {
    pub debut_s: f32,
    pub fin_s: f32,
    /// Même numéro : même lettre à l'écran. Numérotés par ordre d'apparition.
    pub famille: usize,
}

/// Un accord, tenu jusqu'au suivant.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Accord {
    pub debut_s: f32,
    /// Fondamentale, 0 = do.
    pub fondamentale: u8,
    pub mineur: bool,
}

#[derive(Debug, Clone)]
pub struct Forme {
    pub duree_s: f32,
    pub passages: Vec<Passage>,
    pub accords: Vec<Accord>,
    /// Énergie toutes les demi-secondes, 0..1 (1 = le plus fort du morceau).
    pub energie: Vec<f32>,
    /// Présence des douze notes toutes les demi-secondes, 0..1, à la suite.
    pub notes: Vec<f32>,
    /// Clarté du timbre toutes les demi-secondes, 0..1 : où pèse le spectre,
    /// du grave (0) à l'aigu (1).
    pub clarte: Vec<f32>,
    /// Les attaques (coups, débuts de notes), dans l'ordre du temps.
    pub attaques: Vec<Attaque>,
}

/// Une attaque : un coup ou un début de note. Ce qui rythme la toile que la
/// vue « Dedans » peint avec le morceau.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Attaque {
    pub t_s: f32,
    /// 0..1, rapportée aux plus fortes attaques du morceau.
    pub force: f32,
    /// Portée par le grave (un pied, une basse) : un temps fort.
    pub grave: bool,
}

/// Matrice carrée, rangée par lignes.
struct Carre {
    n: usize,
    v: Vec<f32>,
}

impl Carre {
    fn new(n: usize, x: f32) -> Self {
        Self {
            n,
            v: vec![x; n * n],
        }
    }
    fn en(&self, i: usize, j: usize) -> f32 {
        self.v[i * self.n + j]
    }
}

/// La forme d'un signal mono à [`SR`]. `None` s'il est trop court, trop long
/// ou muet.
pub fn forme(signal: &[f32]) -> Option<Forme> {
    let duree_s = signal.len() as f32 / SR as f32;
    if !(DUREE_MIN_S..=DUREE_MAX_S).contains(&duree_s) {
        return None;
    }
    let Trames {
        chroma,
        timbre,
        energie,
    } = trames(signal);
    let max = energie.iter().copied().fold(0.0f32, f32::max);
    if max <= 1e-6 {
        return None;
    }

    let c = un_sur(&lisser(&chroma, 4.0), PAS, normer);
    let mut b = un_sur(&lisser(&timbre, 8.0), PAS, |_| {});
    centrer_reduire(&mut b);
    let n = c.len();
    let (chemins, timbres) = ressemblances(&c, &b);
    let coupes = coupes(&chemins, &timbres, &b);
    let familles = familles(&chemins, &timbres, &coupes);
    let passages = coupes
        .windows(2)
        .zip(familles)
        .map(|(p, famille)| Passage {
            debut_s: p[0] as f32 * PAS_S,
            fin_s: if p[1] == n {
                duree_s
            } else {
                p[1] as f32 * PAS_S
            },
            famille,
        })
        .collect();

    let energie = lisser(
        &energie.iter().map(|e| vec![e / max]).collect::<Vec<_>>(),
        8.0,
    );
    let notes = un_sur(&chroma, PAS, |v| {
        let m = v.iter().copied().fold(1e-9, f32::max);
        v.iter_mut().for_each(|x| *x = (*x / m).powf(2.5));
    });
    let clarte = lisser(
        &timbre
            .iter()
            .map(|b| {
                let poids: f32 = b.iter().sum();
                let centre: f32 = b.iter().enumerate().map(|(i, x)| i as f32 * x).sum();
                vec![centre / poids.max(1e-9) / (BANDES - 1) as f32]
            })
            .collect::<Vec<_>>(),
        4.0,
    );
    Some(Forme {
        duree_s,
        passages,
        accords: accords(&chroma),
        energie: energie.iter().step_by(PAS).map(|e| e[0].min(1.0)).collect(),
        notes: notes.concat(),
        clarte: clarte
            .iter()
            .step_by(PAS)
            .map(|c| c[0].clamp(0.0, 1.0))
            .collect(),
        attaques: attaques(signal),
    })
}

/// Fenêtre et saut du relevé des attaques : 46 ms toutes les 12 ms à 22 kHz.
const N_ATTAQUE: usize = 1024;
const SAUT_ATTAQUE: usize = 256;
/// Sous cette fréquence, une attaque est un temps fort.
const GRAVE_HZ: f32 = 160.0;
/// Deux attaques ne se suivent pas de plus près.
const ECART_ATTAQUES_S: f32 = 0.09;

/// Les attaques d'un signal : les sauts du spectre (flux spectral, sur des
/// amplitudes comprimées), relevés à part dans le grave. Un pic compte s'il
/// dépasse nettement la moyenne de son voisinage.
fn attaques(signal: &[f32]) -> Vec<Attaque> {
    if signal.len() < N_ATTAQUE {
        return Vec::new();
    }
    let fft = FftPlanner::new().plan_fft_forward(N_ATTAQUE);
    let fenetre: Vec<f32> = (0..N_ATTAQUE)
        .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / N_ATTAQUE as f32).cos())
        .collect();
    let n_grave = ((GRAVE_HZ * N_ATTAQUE as f32 / SR as f32).ceil() as usize).max(2);
    let mut avant = vec![0.0f32; N_ATTAQUE / 2];
    let (mut tout, mut grave) = (Vec::new(), Vec::new());
    let mut tampon = vec![Complex::new(0.0f32, 0.0); N_ATTAQUE];
    let mut place = vec![Complex::new(0.0f32, 0.0); fft.get_inplace_scratch_len()];
    for d in (0..=signal.len() - N_ATTAQUE).step_by(SAUT_ATTAQUE) {
        for ((x, s), w) in tampon.iter_mut().zip(&signal[d..]).zip(&fenetre) {
            *x = Complex::new(s * w, 0.0);
        }
        fft.process_with_scratch(&mut tampon, &mut place);
        let (mut f, mut g) = (0.0f32, 0.0f32);
        for (k, (x, a)) in tampon[1..N_ATTAQUE / 2].iter().zip(&mut avant).enumerate() {
            let m = (1.0 + x.norm()).ln();
            let saut = (m - *a).max(0.0);
            *a = m;
            f += saut;
            if k < n_grave {
                g += saut;
            }
        }
        tout.push(f / (N_ATTAQUE / 2) as f32);
        grave.push(g / n_grave as f32);
    }
    let instant = |i: usize| (i * SAUT_ATTAQUE + N_ATTAQUE / 2) as f32 / SR as f32;
    let mut liste: Vec<Attaque> = pics(&grave)
        .into_iter()
        .map(|(i, force)| Attaque {
            t_s: instant(i),
            force,
            grave: true,
        })
        .collect();
    let forts = liste.clone();
    liste.extend(
        pics(&tout)
            .into_iter()
            .map(|(i, force)| Attaque {
                t_s: instant(i),
                force,
                grave: false,
            })
            // Le coup de pied fait aussi sauter tout le spectre : il ne compte qu'une fois.
            .filter(|a| forts.iter().all(|f| (f.t_s - a.t_s).abs() > 0.05)),
    );
    liste.sort_by(|a, b| a.t_s.total_cmp(&b.t_s));
    liste
}

/// Les pics d'un flux : `(trame, force 0..1)`. Un pic domine ses voisins à
/// 35 ms près, dépasse de moitié la moyenne des 0,8 s qui l'entourent et vaut
/// au moins le tiers du plus haut de ces 0,8 s.
fn pics(flux: &[f32]) -> Vec<(usize, f32)> {
    let par_s = SR as f32 / SAUT_ATTAQUE as f32;
    let (large, proche) = ((0.4 * par_s) as usize, 3usize);
    let ecart = (ECART_ATTAQUES_S * par_s).ceil() as usize;
    let mut cumul = vec![0.0f64; flux.len() + 1];
    for (i, x) in flux.iter().enumerate() {
        cumul[i + 1] = cumul[i] + *x as f64;
    }
    let moyenne = cumul[flux.len()] as f32 / flux.len().max(1) as f32;
    let mut bruts: Vec<(usize, f32)> = Vec::new();
    for (i, &x) in flux.iter().enumerate() {
        let (a, b) = (i.saturating_sub(large), (i + large + 1).min(flux.len()));
        let autour = ((cumul[b] - cumul[a]) / (b - a) as f64) as f32;
        // Le sillage d'un coup (ses battements dans la fenêtre) n'est pas un autre coup.
        let voisin = flux[a..b].iter().copied().fold(0.0f32, f32::max);
        let (a, b) = (i.saturating_sub(proche), (i + proche + 1).min(flux.len()));
        let sommet = flux[a..b].iter().all(|&y| y <= x);
        if !sommet || x <= autour * 1.5 + moyenne * 0.1 || x < voisin * 0.3 || x <= 1e-6 {
            continue;
        }
        match bruts.last_mut() {
            Some(dernier) if i - dernier.0 < ecart => {
                if x - autour > dernier.1 {
                    *dernier = (i, x - autour);
                }
            }
            _ => bruts.push((i, x - autour)),
        }
    }
    let haut = quantile(bruts.iter().map(|p| p.1).collect(), 0.95).max(1e-9);
    bruts
        .into_iter()
        .map(|(i, x)| (i, (x / haut).min(1.0)))
        .collect()
}

struct Trames {
    chroma: Vec<Vec<f32>>,
    timbre: Vec<Vec<f32>>,
    energie: Vec<f32>,
}

fn trames(signal: &[f32]) -> Trames {
    let fft = FftPlanner::new().plan_fft_forward(N_FFT);
    let fenetre: Vec<f32> = (0..N_FFT)
        .map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / N_FFT as f32).cos())
        .collect();
    let hz = |k: usize| SR as f32 * k as f32 / N_FFT as f32;
    // Classe de hauteur et poids de chaque raie : voir `Analyseur::new`.
    let classes: Vec<Option<(usize, f32)>> = (0..N_FFT / 2)
        .map(|k| {
            let f = hz(k);
            if !(60.0..2500.0).contains(&f) {
                return None;
            }
            let note = 69.0 + 12.0 * (f / 440.0).log2();
            let poids = (1.0 - 2.0 * (note - note.round()).abs()).max(0.0);
            Some(((note.round() as i32).rem_euclid(12) as usize, poids))
        })
        .collect();
    let bande: Vec<Option<usize>> = (0..N_FFT / 2)
        .map(|k| {
            let x = (hz(k) / 60.0).ln() / (9000.0f32 / 60.0).ln() * BANDES as f32;
            (x >= 0.0 && x < BANDES as f32).then_some(x as usize)
        })
        .collect();
    let mut raies_par_bande = [0usize; BANDES];
    bande
        .iter()
        .flatten()
        .for_each(|&b| raies_par_bande[b] += 1);

    let mut t = Trames {
        chroma: Vec::new(),
        timbre: Vec::new(),
        energie: Vec::new(),
    };
    let mut tampon = vec![Complex::new(0.0f32, 0.0); N_FFT];
    let mut place = vec![Complex::new(0.0f32, 0.0); fft.get_inplace_scratch_len()];
    for d in (0..=signal.len() - N_FFT).step_by(SR as usize / CADENCE) {
        for ((x, s), w) in tampon.iter_mut().zip(&signal[d..]).zip(&fenetre) {
            *x = Complex::new(s * w, 0.0);
        }
        fft.process_with_scratch(&mut tampon, &mut place);
        let (mut c, mut b, mut e) = (vec![0.0f32; 12], vec![0.0f32; BANDES], 0.0f32);
        for (k, x) in tampon[..N_FFT / 2].iter().enumerate() {
            // Ramené à l'échelle de 8 192 points à 22 kHz, celle des réglages.
            let m = x.norm() * 0.5;
            e += m * m;
            if let Some((classe, poids)) = classes[k] {
                c[classe] += m * poids;
            }
            if let Some(i) = bande[k] {
                b[i] += m;
            }
        }
        c.iter_mut().for_each(|x| *x = (1.0 + 5.0 * *x).ln());
        for (x, n) in b.iter_mut().zip(raies_par_bande) {
            *x = (1.0 + 50.0 * *x / n.max(1) as f32).ln();
        }
        t.chroma.push(c);
        t.timbre.push(b);
        t.energie.push(e.sqrt());
    }
    t
}

/// Lissage gaussien le long du temps, bords en miroir.
fn lisser(x: &[Vec<f32>], sigma: f32) -> Vec<Vec<f32>> {
    let noyau = noyau(sigma);
    let (n, r) = (x.len() as isize, (noyau.len() / 2) as isize);
    (0..n)
        .map(|t| {
            let mut s = vec![0.0f32; x[0].len()];
            for (d, w) in (-r..=r).zip(&noyau) {
                for (a, b) in s.iter_mut().zip(&x[miroir(t + d, n)]) {
                    *a += w * b;
                }
            }
            s
        })
        .collect()
}

fn noyau(sigma: f32) -> Vec<f32> {
    let r = (4.0 * sigma + 0.5) as i32;
    let v: Vec<f32> = (-r..=r)
        .map(|d| (-0.5 * (d as f32 / sigma).powi(2)).exp())
        .collect();
    let s: f32 = v.iter().sum();
    v.iter().map(|x| x / s).collect()
}

fn miroir(i: isize, n: isize) -> usize {
    let p = i.rem_euclid(2 * n);
    (if p < n { p } else { 2 * n - 1 - p }) as usize
}

fn un_sur(x: &[Vec<f32>], pas: usize, f: impl Fn(&mut [f32])) -> Vec<Vec<f32>> {
    x.iter()
        .step_by(pas)
        .map(|v| {
            let mut v = v.clone();
            f(&mut v);
            v
        })
        .collect()
}

/// Moyenne nulle, norme 1 : un produit scalaire devient une corrélation.
fn normer(v: &mut [f32]) {
    let m = v.iter().sum::<f32>() / v.len() as f32;
    v.iter_mut().for_each(|x| *x -= m);
    let l = v.iter().map(|x| x * x).sum::<f32>().sqrt() + 1e-6;
    v.iter_mut().for_each(|x| *x /= l);
}

/// Chaque bande centrée, puis le tout ramené à un même écart-type.
fn centrer_reduire(b: &mut [Vec<f32>]) {
    let n = b.len() as f32;
    for k in 0..BANDES {
        let m = b.iter().map(|v| v[k]).sum::<f32>() / n;
        b.iter_mut().for_each(|v| v[k] -= m);
    }
    let e = (b.iter().flatten().map(|x| x * x).sum::<f32>() / (n * BANDES as f32)).sqrt() + 1e-6;
    b.iter_mut().flatten().for_each(|x| *x /= e);
}

fn produit(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn quantile(mut v: Vec<f32>, q: f32) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let k = ((v.len() - 1) as f32 * q) as usize;
    *v.select_nth_unstable_by(k, f32::total_cmp).1
}

/// Ressemblance harmonique le long de diagonales, et ressemblance de timbre.
fn ressemblances(c: &[Vec<f32>], b: &[Vec<f32>]) -> (Carre, Carre) {
    let n = c.len();
    let mut s = Carre::new(n, 0.0);
    let mut t = Carre::new(n, 0.0);
    for i in 0..n {
        for j in 0..n {
            s.v[i * n + j] = produit(&c[i], &c[j]);
            t.v[i * n + j] = b[i]
                .iter()
                .zip(&b[j])
                .map(|(x, y)| (x - y) * (x - y))
                .sum::<f32>()
                / BANDES as f32;
        }
    }
    let med = quantile(t.v.clone(), 0.5) + 1e-6;
    t.v.iter_mut().for_each(|x| *x = (-*x / med).exp());

    let borne = |x: isize| x.clamp(0, n as isize - 1) as usize;
    let mut p = Carre::new(n, -1.0);
    let mut ligne = vec![0.0f32; n];
    for i in 0..n {
        for pente in PENTES {
            ligne.fill(0.0);
            for d in -DIAGONALE / 2..=DIAGONALE / 2 {
                let source = &s.v[borne(i as isize + d) * n..][..n];
                let e = (d as f32 * pente).round() as isize;
                for (j, x) in ligne.iter_mut().enumerate() {
                    *x += source[borne(j as isize + e)];
                }
            }
            for (m, x) in p.v[i * n..][..n].iter_mut().zip(&ligne) {
                *m = m.max(x / (DIAGONALE + 1) as f32);
            }
        }
    }
    (p, t)
}

/// Les coupes du morceau, en pas, de 0 à `n` compris.
fn coupes(p: &Carre, timbre: &Carre, b: &[Vec<f32>]) -> Vec<usize> {
    let n = p.n;
    // Qui ressemble à qui : les plus proches voisins, à condition de l'être
    // l'un pour l'autre.
    let k = (n * 6 / 100).max(6).min(n);
    let mut a = Carre::new(n, 0.0);
    let mut seuils = vec![0.0f32; n];
    for (i, seuil) in seuils.iter_mut().enumerate() {
        for j in 0..n {
            a.v[i * n + j] = if i.abs_diff(j) <= 6 {
                -9.0
            } else {
                p.en(i, j) + 0.5 * timbre.en(i, j)
            };
        }
        let mut l = a.v[i * n..][..n].to_vec();
        *seuil = *l.select_nth_unstable_by(n - k, f32::total_cmp).1;
    }
    // Temps en ligne, retard en colonne : une reprise y est un trait droit, et
    // le lissage efface ce qui ne tient pas.
    let retards: Vec<Vec<f32>> = (0..n)
        .map(|j| {
            (0..n)
                .map(|l| {
                    let i = (l + j) % n;
                    f32::from(a.en(i, j) >= seuils[i] && a.en(i, j) >= seuils[j])
                })
                .collect()
        })
        .collect();
    let noy = noyau(2.0);
    let r = noy.len() / 2;
    let retards: Vec<Vec<f32>> = retards
        .iter()
        .map(|v| {
            (0..n)
                .map(|l| {
                    noy.iter()
                        .enumerate()
                        .map(|(q, w)| w * v[(l + q + n * r - r) % n])
                        .sum()
                })
                .collect()
        })
        .collect();
    let retards = lisser(&retards, 9.0);
    let mut reprise = vec![0.0f32; n];
    for t in 1..n {
        reprise[t] = retards[t]
            .iter()
            .zip(&retards[t - 1])
            .map(|(x, y)| (x - y) * (x - y))
            .sum();
    }
    // Bascule de timbre : les 6 s d'après contre les 6 s d'avant.
    const G: usize = 12;
    let moyenne = |de: usize, k: usize| b[de..de + G].iter().map(|v| v[k]).sum::<f32>() / G as f32;
    let mut bascule = vec![0.0f32; n];
    for (t, x) in bascule.iter_mut().enumerate().take(n - G).skip(G) {
        let e: f32 = (0..BANDES)
            .map(|k| (moyenne(t, k) - moyenne(t - G, k)).powi(2))
            .sum();
        *x = (e / BANDES as f32).sqrt();
    }
    let (qr, qb) = (
        quantile(reprise.clone(), 0.98) + 1e-9,
        quantile(bascule.clone(), 0.98) + 1e-9,
    );
    let brut: Vec<Vec<f32>> = reprise
        .iter()
        .zip(&bascule)
        .map(|(x, y)| vec![x / qr + 0.8 * y / qb])
        .collect();
    let nouveaute: Vec<f32> = lisser(&brut, 2.0).into_iter().map(|v| v[0]).collect();

    let mut c = vec![0];
    for t in 8..n - 8 {
        let v = nouveaute[t];
        let sommet = nouveaute[t.saturating_sub(12)..(t + 13).min(n)]
            .iter()
            .all(|x| *x <= v);
        let autour = &nouveaute[t.saturating_sub(40)..(t + 41).min(n)];
        // Un plateau donnerait deux sommets voisins : le premier suffit.
        let neuf = t - c[c.len() - 1] >= 8;
        if sommet && neuf && v > autour.iter().sum::<f32>() / autour.len() as f32 + 0.12 {
            c.push(t);
        }
    }
    c.push(n);
    c
}

/// La famille de chaque passage : regroupement hiérarchique, lien moyen.
fn familles(p: &Carre, timbre: &Carre, coupes: &[usize]) -> Vec<usize> {
    let n = p.n;
    let base = quantile(p.v.clone(), 0.5);
    let loin = (0..n)
        .flat_map(|i| (i + 16..n).map(move |j| (i, j)))
        .map(|(i, j)| p.en(i, j))
        .collect();
    let haut = quantile(loin, 0.995).max(base + 0.05);
    let seg: Vec<(usize, usize)> = coupes.windows(2).map(|c| (c[0], c[1])).collect();
    let m: Vec<Vec<f32>> = seg
        .iter()
        .map(|&a| {
            seg.iter()
                .map(|&b| {
                    if a == b {
                        1.0
                    } else {
                        parente(p, timbre, a, b, base, haut)
                    }
                })
                .collect()
        })
        .collect();
    let mut g: Vec<Vec<usize>> = (0..seg.len()).map(|i| vec![i]).collect();
    loop {
        let mut mieux = (SEUIL_PARENTE, None);
        for i in 0..g.len() {
            for j in 0..i {
                let s: f32 = g[i]
                    .iter()
                    .flat_map(|&x| g[j].iter().map(move |&y| (x, y)))
                    .map(|(x, y)| 0.5 * (m[x][y] + m[y][x]))
                    .sum::<f32>()
                    / (g[i].len() * g[j].len()) as f32;
                if s >= mieux.0 {
                    mieux = (s, Some((i, j)));
                }
            }
        }
        let Some((i, j)) = mieux.1 else { break };
        let v = g.remove(i);
        g[j].extend(v);
    }
    g.sort_by_key(|v| v.iter().min().copied());
    (0..seg.len())
        .map(|i| g.iter().position(|v| v.contains(&i)).unwrap_or(0))
        .collect()
}

/// À quel point deux passages sont le même : la meilleure diagonale qui les
/// superpose, à 7 s de décalage près (une coupe tombe rarement au même endroit
/// de deux refrains), et un peu de timbre.
fn parente(
    p: &Carre,
    timbre: &Carre,
    a: (usize, usize),
    b: (usize, usize),
    base: f32,
    haut: f32,
) -> f32 {
    let (la, lb) = (a.1 - a.0, b.1 - b.0);
    let l = la.min(lb);
    if (l as f32) < 0.4 * la.max(lb) as f32 {
        return 0.0;
    }
    let mut mieux = -1.0f32;
    for o in -14..la.abs_diff(lb) as isize + 15 {
        let (oa, ob) = if la > lb {
            (o, 0)
        } else if lb > la {
            (0, o)
        } else {
            (o, o)
        };
        let (mut s, mut dans, mut communs) = (0.0f32, 0usize, 0usize);
        for q in 0..l as isize {
            let (i, j) = (a.0 as isize + oa + q, b.0 as isize + ob + q);
            if i < 0 || j < 0 || i >= p.n as isize || j >= p.n as isize {
                continue;
            }
            let (i, j) = (i as usize, j as usize);
            s += p.en(i, j);
            dans += 1;
            communs += usize::from((a.0..a.1).contains(&i) && (b.0..b.1).contains(&j));
        }
        if dans * 10 >= l * 8 {
            mieux = mieux.max(s / dans as f32 - 0.25 * (1.0 - communs as f32 / l as f32));
        }
    }
    let t: f32 = (a.0..a.1)
        .map(|i| timbre.v[i * p.n + b.0..i * p.n + b.1].iter().sum::<f32>())
        .sum::<f32>()
        / (la * lb) as f32;
    0.8 * (mieux - base) / (haut - base) + 0.2 * t
}

/// L'accord de chaque instant, parmi les 24 accords parfaits : le chemin qui
/// colle le mieux au chroma sans changer d'accord pour un rien (Viterbi).
fn accords(chroma: &[Vec<f32>]) -> Vec<Accord> {
    let modeles: Vec<Vec<f32>> = (0..24)
        .map(|a| {
            let tierce = if a < 12 { 4 } else { 3 };
            let mut v = vec![0.0f32; 12];
            for i in [0, tierce, 7] {
                v[(a % 12 + i) % 12] = 1.0;
            }
            normer(&mut v);
            v
        })
        .collect();
    let mut score = [0.0f32; 24];
    let mut venus: Vec<[usize; 24]> = Vec::with_capacity(chroma.len());
    for mut c in lisser(chroma, 2.5) {
        normer(&mut c);
        let j = (0..24)
            .max_by(|&x, &y| score[x].total_cmp(&score[y]))
            .unwrap_or(0);
        let saut = score[j] - COUT_ACCORD;
        let mut de = [0usize; 24];
        for (a, s) in score.iter_mut().enumerate() {
            de[a] = if *s >= saut { a } else { j };
            *s = s.max(saut) + 8.0 * produit(&c, &modeles[a]);
        }
        venus.push(de);
    }
    let mut a = (0..24)
        .max_by(|&x, &y| score[x].total_cmp(&score[y]))
        .unwrap_or(0);
    let mut suite: Vec<usize> = Vec::with_capacity(venus.len());
    for de in venus.iter().rev() {
        suite.push(a);
        a = de[a];
    }
    suite.reverse();
    let mut sortie: Vec<Accord> = Vec::new();
    let mut avant = None;
    for (t, &a) in suite.iter().enumerate() {
        if avant != Some(a) {
            sortie.push(Accord {
                debut_s: t as f32 / CADENCE as f32,
                fondamentale: (a % 12) as u8,
                mineur: a >= 12,
            });
            avant = Some(a);
        }
    }
    sortie
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Une suite d'accords parfaits de `duree` secondes chacun, en harmoniques
    /// décroissantes, avec l'attaque d'une corde frappée.
    fn jouer(suite: &[(u8, bool)], duree: f32, gain: f32, sortie: &mut Vec<f32>) {
        for &(f, mineur) in suite {
            let n = (duree * SR as f32) as usize;
            let notes = [0, if mineur { 3 } else { 4 }, 7].map(|i| 48 + f as i32 + i);
            sortie.extend((0..n).map(|t| {
                let s = t as f32 / SR as f32;
                notes
                    .iter()
                    .map(|m| 440.0 * 2f32.powf((*m as f32 - 69.0) / 12.0))
                    .flat_map(|hz| (1..5).map(move |h| (hz * h as f32, 0.6f32.powi(h))))
                    .map(|(hz, g)| g * (std::f32::consts::TAU * hz * s).sin())
                    .sum::<f32>()
                    * gain
                    * (-s * 0.8).exp()
            }));
        }
    }

    const A: [(u8, bool); 4] = [(0, false), (5, false), (7, false), (0, false)];
    const B: [(u8, bool); 4] = [(9, true), (4, true), (2, true), (8, false)];

    fn aba() -> Vec<f32> {
        let mut s = Vec::new();
        // La reprise un peu plus lente, comme sous des doigts.
        for (suite, d) in [
            (&A, 2.0),
            (&A, 2.0),
            (&B, 2.0),
            (&B, 2.0),
            (&A, 2.1),
            (&A, 2.1),
        ] {
            jouer(suite, d, 0.05, &mut s);
        }
        s
    }

    #[test]
    fn un_theme_qui_revient_garde_sa_lettre() {
        let f = forme(&aba()).expect("une forme");
        let a = |s: f32| {
            f.passages
                .iter()
                .find(|p| s >= p.debut_s && s < p.fin_s)
                .expect("chaque instant a son passage")
                .famille
        };
        assert_eq!(a(8.0), a(40.0), "{:?}", f.passages);
        assert_ne!(a(8.0), a(24.0), "{:?}", f.passages);
        assert!(
            f.passages.iter().any(|p| (p.debut_s - 16.0).abs() < 2.0),
            "{:?}",
            f.passages
        );
    }

    #[test]
    fn les_passages_couvrent_le_morceau_sans_trou() {
        let s = aba();
        let f = forme(&s).expect("une forme");
        assert_eq!(f.passages[0].debut_s, 0.0);
        assert_eq!(f.passages.last().map(|p| p.fin_s), Some(f.duree_s));
        assert!(f.passages.windows(2).all(|p| p[0].fin_s == p[1].debut_s));
        assert_eq!(f.notes.len(), 12 * f.energie.len());
    }

    #[test]
    fn les_accords_joues_sont_reconnus() {
        let f = forme(&aba()).expect("une forme");
        let a = |s: f32| {
            let x = f
                .accords
                .iter()
                .rfind(|x| x.debut_s <= s)
                .expect("un accord");
            (x.fondamentale, x.mineur)
        };
        // Au milieu de chaque accord, la fenêtre d'analyse étant de 0,3 s.
        assert_eq!([0.8, 2.8, 4.8].map(a), [A[0], A[1], A[2]]);
        assert_eq!([16.8, 18.8, 20.8, 22.8].map(a), B);
    }

    #[test]
    fn ni_silence_ni_jingle_ni_livre_audio() {
        assert!(forme(&vec![0.0; SR as usize * 30]).is_none());
        assert!(forme(&vec![0.1; SR as usize * 5]).is_none());
        assert!(forme(&vec![0.1; SR as usize * 26 * 60]).is_none());
    }

    /// Contrôle à l'oreille : `FORME=dossier cargo test -p rusty-music-analysis
    /// --release forme_des_fichiers -- --ignored --nocapture`.
    /// Un pied toutes les demi-secondes, un coup clair à contretemps : les
    /// attaques tombent dessus, le pied seul est un temps fort.
    #[test]
    fn les_attaques_tombent_sur_les_coups() {
        let mut s = vec![0.0f32; 30 * SR as usize];
        let mut coup = |t: f32, hz: f32, gain: f32| {
            let d = (t * SR as f32) as usize;
            for i in 0..(0.12 * SR as f32) as usize {
                let x = i as f32 / SR as f32;
                s[d + i] += gain * (std::f32::consts::TAU * hz * x).sin() * (-x * 40.0).exp();
            }
        };
        for k in 0..58 {
            coup(0.5 + k as f32 * 0.5, 60.0, 0.8);
            coup(0.75 + k as f32 * 0.5, 3000.0, 0.3);
        }
        let liste = attaques(&s);
        let pres = |a: &Attaque, phase: f32| {
            ((a.t_s - phase) * 2.0)
                .fract()
                .min(1.0 - ((a.t_s - phase) * 2.0).fract())
                < 0.08
        };
        let (graves, clairs): (Vec<_>, Vec<_>) = liste.iter().partition(|a| a.grave);
        assert!(
            (55..=61).contains(&graves.len()),
            "{} temps forts",
            graves.len()
        );
        assert!(
            (55..=61).contains(&clairs.len()),
            "{} coups clairs",
            clairs.len()
        );
        assert!(graves.iter().all(|a| pres(a, 0.5)), "{graves:?}");
        assert!(clairs.iter().all(|a| pres(a, 0.75)), "{clairs:?}");
        assert!(liste.windows(2).all(|p| p[0].t_s <= p[1].t_s));
        assert!(liste.iter().all(|a| (0.0..=1.0).contains(&a.force)));
        assert!(attaques(&[0.0; 4000]).is_empty());
    }

    #[test]
    #[ignore = "lit les fichiers du dossier $FORME"]
    fn forme_des_fichiers() {
        let Ok(dossier) = std::env::var("FORME") else {
            return;
        };
        let mut fichiers: Vec<_> = std::fs::read_dir(dossier)
            .expect("dossier lisible")
            .flatten()
            .map(|e| e.path())
            .collect();
        fichiers.sort();
        for f in fichiers {
            let Ok(mono) = crate::decode::mono_complet(&f) else {
                continue;
            };
            let t = std::time::Instant::now();
            let Some(x) = forme(&mono) else { continue };
            let p: Vec<String> = x
                .passages
                .iter()
                .map(|p| {
                    let s = p.debut_s as u32;
                    format!(
                        "{}{}:{:02}",
                        (b'A' + p.famille as u8) as char,
                        s / 60,
                        s % 60
                    )
                })
                .collect();
            println!(
                "{} {} ms, {} accords : {}",
                f.file_stem().unwrap_or_default().to_string_lossy(),
                t.elapsed().as_millis(),
                x.accords.len(),
                p.join(" ")
            );
        }
    }
}
