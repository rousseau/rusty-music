// SPDX-License-Identifier: GPL-3.0-or-later
//! La transformée à Q constant qu'attend ChordNet : `librosa.cqt` (0.10 et
//! suivantes) refaite pas à pas, parce que le réseau a appris sur elle et
//! qu'une autre CQT, même très proche, déplace des trames d'un accord à
//! l'autre (le README de l'export ONNX mesure 1,2 % de trames perdues avec
//! celle de nnAudio).
//!
//! Le calcul est celui de `librosa.core.constantq.vqt` :
//! - 144 cases de do1 (32,7 Hz) à si6, 24 par octave, à 22 050 Hz, pas de
//!   2048 échantillons ;
//! - un sous-échantillonnage d'avance (à 11 025 Hz, pas de 1024) ;
//! - puis octave par octave, de l'aiguë à la grave : une TFD de 512 points
//!   par trame (fenêtre rectangulaire, signal centré, bords nuls), projetée
//!   sur les filtres de l'octave (sinusoïdes complexes sous une fenêtre de
//!   Hann, normées en L1, passées en fréquence, la queue de 1 % retirée) ;
//!   le signal est ensuite divisé par deux en fréquence, et le pas aussi ;
//! - chaque case divisée par la racine de la longueur de son filtre ;
//!   `ln(|C| + 1e-6)`.
//!
//! Seul écart avec librosa : la division par deux passe par un filtre RIF
//! (Kaiser, 255 coefficients, coupure 0,48, β = 12, gain √2) au lieu de
//! soxr, comme l'hôte de référence de l'export (`musetric`, plan CQT), qui
//! retrouve ainsi exactement les accords de librosa. Parité : l'exemple
//! `accords_parite` et `experiments/accords/parite_cqt.py`.

use rustfft::num_complex::Complex32;
use rustfft::FftPlanner;

/// Fréquence d'entrée.
pub const SR: u32 = 22_050;
/// Pas entre deux trames, en échantillons à [`SR`].
pub const PAS: usize = 2048;
/// Cases de la CQT.
pub const CASES: usize = 144;
const PAR_OCTAVE: usize = 24;
const OCTAVES: usize = CASES / PAR_OCTAVE;
/// Do1, comme `librosa.note_to_hz("C1")`.
const FMIN: f64 = 32.703_195_662_574_83;
/// Largeur de bande équivalente d'une fenêtre de Hann (`window_bandwidth`).
const BANDE_HANN: f64 = 1.500_183_105_468_75;
/// Part de la masse de chaque filtre retirée en fréquence (`sparsity`).
const CREUX: f64 = 0.01;
const RIF_COEFS: usize = 255;
const RIF_COUPURE: f64 = 0.48;
const RIF_BETA: f64 = 12.0;

/// Durée d'une trame, en secondes.
pub fn duree_trame() -> f32 {
    PAS as f32 / SR as f32
}

/// Les filtres d'une octave, en fréquence : pour chaque case, les rangs de
/// TFD retenus et leurs coefficients.
struct Octave {
    n_fft: usize,
    lignes: Vec<Vec<(usize, Complex32)>>,
}

fn frequences() -> Vec<f64> {
    (0..CASES)
        .map(|k| FMIN * 2f64.powf(k as f64 / PAR_OCTAVE as f64))
        .collect()
}

/// `filters._relative_bandwidth` sur des cases régulières :
/// `(r² − 1) / (r² + 1)`, `r = 2^(1/24)`.
fn alpha() -> f64 {
    let r2 = 2f64.powf(2.0 / PAR_OCTAVE as f64);
    (r2 - 1.0) / (r2 + 1.0)
}

/// Longueurs (fractionnaires) des filtres à `sr` : `Q · sr / f`.
fn longueurs(sr: f64) -> Vec<f64> {
    let q = 1.0 / alpha();
    frequences().iter().map(|f| q * sr / f).collect()
}

/// Combien de fois diviser par deux avant la première octave
/// (`__early_downsample_count`).
fn divisions_d_avance() -> usize {
    let a = alpha();
    let q = 1.0 / a;
    let coupure = frequences()
        .iter()
        .map(|f| f * (1.0 + 0.5 * BANDE_HANN / q))
        .fold(0.0, f64::max);
    let nyquist = SR as f64 / 2.0;
    let n1 = ((nyquist / coupure).log2().ceil() as i64 - 1 - 1).max(0) as usize;
    let deux = PAS.trailing_zeros() as usize;
    let n2 = (deux + 1).saturating_sub(OCTAVES);
    n1.min(n2)
}

/// Fenêtre de Hann périodique de `n` points (`scipy.signal.get_window`).
fn hann(n: usize) -> Vec<f64> {
    (0..n)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f64::consts::PI * i as f64 / n as f64).cos())
        .collect()
}

/// Les filtres d'une octave à `sr` (`__vqt_filter_fft`), mis à l'échelle de
/// `vqt` (× √(sr d'avance / sr)) et divisés par √longueur (`scale=True`).
fn octave(freqs: &[f64], sr: f64, gain: f64, longueurs_echelle: &[f64]) -> Octave {
    let q = 1.0 / alpha();
    let longueurs: Vec<f64> = freqs.iter().map(|f| q * sr / f).collect();
    let max = longueurs.iter().cloned().fold(0.0, f64::max);
    let n_fft = 2usize.pow(max.log2().ceil() as u32);
    let mut planif = FftPlanner::<f64>::new();
    let fft = planif.plan_fft_forward(n_fft);
    let mut lignes = Vec::with_capacity(freqs.len());
    for (k, (&f, &l)) in freqs.iter().zip(&longueurs).enumerate() {
        // `np.arange(-l // 2, l // 2)` sur un flottant.
        let debut = (-l / 2.0).floor();
        let fin = (l / 2.0).floor();
        let n = (fin - debut).ceil() as usize;
        let fenetre = hann(n);
        let mut sig: Vec<rustfft::num_complex::Complex64> = (0..n)
            .map(|i| {
                let t = debut + i as f64;
                let phase = 2.0 * std::f64::consts::PI * f * t / sr;
                rustfft::num_complex::Complex64::new(phase.cos(), phase.sin()) * fenetre[i]
            })
            .collect();
        let norme: f64 = sig.iter().map(|z| z.norm()).sum();
        for z in &mut sig {
            *z /= norme;
        }
        // Centré dans `n_fft` (`pad_center`), puis × l / n_fft.
        let gauche = (n_fft - n) / 2;
        let mut tampon = vec![rustfft::num_complex::Complex64::new(0.0, 0.0); n_fft];
        for (i, z) in sig.into_iter().enumerate() {
            tampon[gauche + i] = z * (l / n_fft as f64);
        }
        fft.process(&mut tampon);
        let base = &tampon[..n_fft / 2 + 1];
        // `sparsify_rows` : retirer les plus petits coefficients tant que
        // leur masse cumulée reste sous 1 %.
        let mags: Vec<f64> = base.iter().map(|z| z.norm()).collect();
        let total: f64 = mags.iter().sum();
        let mut triees = mags.clone();
        triees.sort_by(|a, b| a.total_cmp(b));
        let mut seuil = triees[0];
        // Le premier rang où le cumul atteint le quantile, comme
        // `argmin(cumulative < quantile)`.
        let mut cumul = 0.0;
        for &m in &triees {
            if cumul + m / total >= CREUX {
                seuil = m;
                break;
            }
            cumul += m / total;
        }
        let echelle = gain / longueurs_echelle[k].sqrt();
        let ligne = base
            .iter()
            .zip(&mags)
            .enumerate()
            .filter(|(_, (_, &m))| m >= seuil)
            .map(|(b, (z, _))| {
                (
                    b,
                    Complex32::new((z.re * echelle) as f32, (z.im * echelle) as f32),
                )
            })
            .collect();
        lignes.push(ligne);
    }
    Octave { n_fft, lignes }
}

/// `scipy.special.i0`, par sa série.
fn i0(x: f64) -> f64 {
    let (mut somme, mut terme, mut k) = (1.0, 1.0, 1.0);
    loop {
        terme *= (x / (2.0 * k)) * (x / (2.0 * k));
        somme += terme;
        if terme < 1e-17 * somme {
            return somme;
        }
        k += 1.0;
    }
}

/// Le filtre de la division par deux : `firwin(255, 0.48, window=("kaiser",
/// 12), scale=True, fs=2)`.
fn rif() -> Vec<f32> {
    let m = (RIF_COEFS - 1) as f64 / 2.0;
    let mut h: Vec<f64> = (0..RIF_COEFS)
        .map(|n| {
            let x = n as f64 - m;
            let sinc = if x == 0.0 {
                1.0
            } else {
                let a = std::f64::consts::PI * RIF_COUPURE * x;
                a.sin() / a
            };
            let r = x / m;
            let kaiser = i0(RIF_BETA * (1.0 - r * r).max(0.0).sqrt()) / i0(RIF_BETA);
            RIF_COUPURE * sinc * kaiser
        })
        .collect();
    let somme: f64 = h.iter().sum();
    for c in &mut h {
        *c /= somme;
    }
    h.into_iter().map(|c| c as f32).collect()
}

/// Divise la fréquence par deux : filtre, un échantillon sur deux, × √2 ;
/// `ceil(n / 2)` échantillons, bords nuls.
fn diviser(x: &[f32], h: &[f32]) -> Vec<f32> {
    let retard = (h.len() - 1) / 2;
    let n = x.len().div_ceil(2);
    let gain = std::f32::consts::SQRT_2;
    (0..n)
        .map(|m| {
            let centre = 2 * m + retard;
            let mut s = 0.0f32;
            for (k, &c) in h.iter().enumerate() {
                if let Some(i) = centre.checked_sub(k) {
                    if let Some(&v) = x.get(i) {
                        s += c * v;
                    }
                }
            }
            gain * s
        })
        .collect()
}

/// La CQT logarithmique d'un signal mono à [`SR`] : `trames × 144`, ligne
/// par ligne, la case la plus grave d'abord.
pub fn caracteristiques(mono: &[f32]) -> (usize, Vec<f32>) {
    let h = rif();
    let avance = divisions_d_avance();
    let mut y = mono.to_vec();
    let mut sr = SR as f64;
    let mut pas = PAS;
    for _ in 0..avance {
        y = diviser(&y, &h);
        sr /= 2.0;
        pas /= 2;
    }
    let sr_avance = sr;
    let echelle = longueurs(sr_avance);
    let freqs = frequences();
    let mut reponses: Vec<(usize, Vec<Vec<f32>>)> = Vec::with_capacity(OCTAVES);
    let mut planif = FftPlanner::<f32>::new();
    for o in 0..OCTAVES {
        let fin = CASES - o * PAR_OCTAVE;
        let debut = fin - PAR_OCTAVE;
        let oct = octave(
            &freqs[debut..fin],
            sr,
            (sr_avance / sr).sqrt(),
            &echelle[debut..fin],
        );
        let n_fft = oct.n_fft;
        let fft = planif.plan_fft_forward(n_fft);
        let trames = 1 + y.len() / pas;
        let demi = n_fft / 2;
        let mut sortie = vec![vec![0.0f32; trames]; PAR_OCTAVE];
        let mut tampon = vec![Complex32::new(0.0, 0.0); n_fft];
        #[allow(clippy::needless_range_loop)] // `t` indexe chaque ligne de `sortie`
        for t in 0..trames {
            for (i, z) in tampon.iter_mut().enumerate() {
                let j = (t * pas + i) as isize - demi as isize;
                let v = if j >= 0 {
                    y.get(j as usize).copied().unwrap_or(0.0)
                } else {
                    0.0
                };
                *z = Complex32::new(v, 0.0);
            }
            fft.process(&mut tampon);
            for (k, ligne) in oct.lignes.iter().enumerate() {
                let mut acc = Complex32::new(0.0, 0.0);
                for &(b, c) in ligne {
                    acc += c * tampon[b];
                }
                sortie[k][t] = acc.norm();
            }
        }
        reponses.push((debut, sortie));
        if o + 1 < OCTAVES {
            // `f_max_next <= my_sr / 5` et un pas pair : toujours le cas ici.
            let f_suivante = freqs[debut - 1];
            if pas.is_multiple_of(2) && f_suivante <= sr / 5.0 {
                y = diviser(&y, &h);
                sr /= 2.0;
                pas /= 2;
            }
        }
    }
    let trames = reponses.iter().map(|(_, r)| r[0].len()).min().unwrap_or(0);
    let mut c = vec![0.0f32; trames * CASES];
    for (debut, r) in &reponses {
        for (k, ligne) in r.iter().enumerate() {
            for t in 0..trames {
                c[t * CASES + debut + k] = (ligne[t] + 1e-6).ln();
            }
        }
    }
    (trames, c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_division_d_avance_et_des_octaves_de_512() {
        assert_eq!(divisions_d_avance(), 1);
        let e = longueurs(11_025.0);
        let oct = octave(&frequences()[120..], 11_025.0, 1.0, &e[120..]);
        assert_eq!(oct.n_fft, 512);
    }

    #[test]
    fn le_filtre_de_division_passe_le_continu() {
        let h = rif();
        assert_eq!(h.len(), 255);
        let s: f32 = h.iter().sum();
        assert!((s - 1.0).abs() < 1e-5);
    }

    /// Un la 220 Hz allume la case du la3, pas ses voisines à un ton.
    #[test]
    fn un_la_allume_sa_case() {
        let x: Vec<f32> = (0..SR as usize * 3)
            .map(|i| (2.0 * std::f32::consts::PI * 220.0 * i as f32 / SR as f32).sin())
            .collect();
        let (trames, c) = caracteristiques(&x);
        assert_eq!(trames, 1 + x.len() / PAS);
        let t = trames / 2;
        let ligne = &c[t * CASES..(t + 1) * CASES];
        let max = (0..CASES)
            .max_by(|&a, &b| ligne[a].total_cmp(&ligne[b]))
            .unwrap();
        // la3 = do1 + 2 octaves + 9 demi-tons = 2·24 + 2·9 = 66.
        assert_eq!(max, 66);
        assert!(ligne[66] - ligne[62] > 2.0);
    }
}
