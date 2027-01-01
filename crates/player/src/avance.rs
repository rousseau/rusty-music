// SPDX-License-Identifier: GPL-3.0-or-later
//! Garder prêtes les prochaines secondes d'un morceau décodé.
//!
//! Le morceau entier tient en mémoire (voir [`crate::ouvrir`]), une centaine de
//! mégaoctets dont la lecture n'a besoin que peu à peu. Quand la mémoire
//! manque, le système range ailleurs ce qui n'a pas servi depuis longtemps :
//! compressé, ou sur le disque. Le fil audio le redemande alors au moment même
//! où il doit livrer le son. Mesuré sur un Mac de 24 Go débordé (1er janvier
//! 2027) : 345 lectures de plus de 2 ms en trois minutes et demie, la pire de
//! 14,3 ms pour une échéance de 11,6 ; un tampon de deux secondes, toujours en
//! usage, n'en subit que 5.
//!
//! Un fil ordinaire relit donc d'avance les [`AVANCE`] prochaines secondes de
//! chaque morceau confié à la sortie. C'est lui qui attend le disque, pas le
//! fil audio, et les pages qu'il vient de lire sont les dernières que le
//! système voudra reprendre.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, Weak};
use std::time::Duration;

use rodio::source::SeekError;
use rodio::{ChannelCount, Sample, SampleRate, Source};

/// Ce que l'on garde prêt devant la tête de lecture.
const AVANCE: Duration = Duration::from_secs(10);
/// Le repos du fil entre deux passages.
const REPOS: Duration = Duration::from_millis(250);
/// Un échantillon lu par page suffit à la ramener : 4 Ko, la plus petite page
/// en usage (16 sur Apple Silicon).
const PAS: usize = 4096 / size_of::<Sample>();

/// Ce que partagent la source, lue par le fil audio, et le fil qui la devance.
struct Partage {
    echantillons: Vec<Sample>,
    /// Où en est la lecture, à [`PAS`] échantillons près.
    tete: AtomicUsize,
    /// [`AVANCE`], en échantillons.
    avance: usize,
}

impl Partage {
    /// Ce qu'il faut garder prêt en ce moment.
    fn fenetre(&self) -> &[Sample] {
        let debut = self
            .tete
            .load(Ordering::Relaxed)
            .min(self.echantillons.len());
        let fin = (debut + self.avance).min(self.echantillons.len());
        &self.echantillons[debut..fin]
    }

    /// De quoi toucher chaque page de la fenêtre. Le dernier échantillon compte :
    /// le bloc ne commence pas forcément au début d'une page.
    fn reperes(&self) -> impl Iterator<Item = &Sample> {
        let fenetre = self.fenetre();
        fenetre.iter().step_by(PAS).chain(fenetre.last())
    }

    fn preparer(&self) {
        for e in self.reperes() {
            std::hint::black_box(*e);
        }
    }
}

/// Un morceau décodé, source `rodio`. Se comporte comme
/// `rodio::buffer::SamplesBuffer`, sans recopier les échantillons.
pub(crate) struct Morceau {
    partage: Arc<Partage>,
    rang: usize,
    canaux: ChannelCount,
    taux: SampleRate,
}

impl Morceau {
    pub(crate) fn new(canaux: ChannelCount, taux: SampleRate, echantillons: Vec<Sample>) -> Self {
        let par_seconde = taux.get() as usize * usize::from(canaux.get());
        let partage = Arc::new(Partage {
            echantillons,
            tete: AtomicUsize::new(0),
            avance: par_seconde * AVANCE.as_secs() as usize,
        });
        confier(&partage);
        Self {
            partage,
            rang: 0,
            canaux,
            taux,
        }
    }

    fn aller(&mut self, rang: usize) {
        self.rang = rang;
        self.partage.tete.store(rang, Ordering::Relaxed);
    }
}

impl Iterator for Morceau {
    type Item = Sample;

    #[inline]
    fn next(&mut self) -> Option<Sample> {
        let e = *self.partage.echantillons.get(self.rang)?;
        self.rang += 1;
        if self.rang.is_multiple_of(PAS) {
            self.partage.tete.store(self.rang, Ordering::Relaxed);
        }
        Some(e)
    }

    #[inline]
    fn size_hint(&self) -> (usize, Option<usize>) {
        let reste = self.partage.echantillons.len().saturating_sub(self.rang);
        (reste, Some(reste))
    }
}

impl Source for Morceau {
    #[inline]
    fn current_span_len(&self) -> Option<usize> {
        let n = self.partage.echantillons.len();
        Some(if self.rang < n { n } else { 0 })
    }

    #[inline]
    fn channels(&self) -> ChannelCount {
        self.canaux
    }

    #[inline]
    fn sample_rate(&self) -> SampleRate {
        self.taux
    }

    fn total_duration(&self) -> Option<Duration> {
        let n = self.partage.echantillons.len() as u64;
        let (taux, canaux) = (self.taux.get(), self.canaux.get());
        Some(Duration::from_nanos(
            1_000_000_000 * n / u64::from(taux) / u64::from(canaux),
        ))
    }

    /// Un calcul d'index. Le prochain échantillon reste celui du canal attendu.
    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        let canaux = usize::from(self.canaux.get());
        let canal = self.rang % canaux;
        let trame = (pos.as_secs_f64() * f64::from(self.taux.get())) as usize;
        let n = self.partage.echantillons.len();
        self.aller(trame.saturating_mul(canaux).min(n).next_multiple_of(canaux) + canal);
        Ok(())
    }
}

/// Le fil qui devance la lecture, et ce qu'il suit. Il ne retient pas les
/// morceaux : une source abandonnée libère sa mémoire.
#[derive(Default)]
struct Devancier {
    suivis: Mutex<Vec<Weak<Partage>>>,
    arrivee: Condvar,
}

impl Devancier {
    fn liste(&self) -> MutexGuard<'_, Vec<Weak<Partage>>> {
        self.suivis.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Les morceaux encore tenus par une source. Dort tant qu'il n'y en a pas.
    fn presents(&self) -> Vec<Arc<Partage>> {
        let mut liste = self.liste();
        loop {
            let presents: Vec<_> = liste.iter().filter_map(Weak::upgrade).collect();
            if !presents.is_empty() {
                liste.retain(|s| s.strong_count() > 0);
                return presents;
            }
            liste.clear();
            liste = self.arrivee.wait(liste).unwrap_or_else(|e| e.into_inner());
        }
    }
}

fn confier(partage: &Arc<Partage>) {
    static DEVANCIER: OnceLock<Arc<Devancier>> = OnceLock::new();
    let devancier = DEVANCIER.get_or_init(|| {
        let d = Arc::new(Devancier::default());
        let a_lui = Arc::clone(&d);
        let fil = std::thread::Builder::new()
            .name("avance-lecture".into())
            .spawn(move || loop {
                for p in a_lui.presents() {
                    p.preparer();
                }
                std::thread::sleep(REPOS);
            });
        // Sans lui la lecture marche comme avant, sans cette protection.
        if let Err(e) = fil {
            tracing::warn!(erreur = %e, "pas de fil pour devancer la lecture");
        }
        d
    });
    devancier.liste().push(Arc::downgrade(partage));
    devancier.arrivee.notify_one();
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;

    fn deux(n: usize) -> (Morceau, SamplesBuffer) {
        let (canaux, taux) = (2.try_into().unwrap(), 100.try_into().unwrap());
        let e: Vec<Sample> = (0..n).map(|i| i as Sample).collect();
        (
            Morceau::new(canaux, taux, e.clone()),
            SamplesBuffer::new(canaux, taux, e),
        )
    }

    #[test]
    fn se_comporte_comme_le_tampon_de_rodio() {
        let (mut a, mut b) = deux(6001);
        assert_eq!(a.total_duration(), b.total_duration());
        for s in [0.0, 5.0, 12.5, 29.75, 1.0] {
            let pos = Duration::from_secs_f64(s);
            a.try_seek(pos).unwrap();
            b.try_seek(pos).unwrap();
            for _ in 0..4 {
                assert_eq!(a.next(), b.next(), "après un saut à {s} s");
            }
            assert_eq!(a.size_hint(), b.size_hint());
            assert_eq!(a.current_span_len(), b.current_span_len());
        }
        assert!(a.by_ref().eq(b.by_ref()));
        assert_eq!(a.current_span_len(), Some(0));
        assert_eq!(a.next(), None);
    }

    /// `rodio` peut sauter entre la gauche et la droite d'une trame, et vers
    /// le début du morceau.
    #[test]
    fn un_saut_garde_les_canaux_a_leur_place() {
        let (mut a, _) = deux(400);
        a.next();
        for (s, droite) in [(0, 1.0), (1, 201.0)] {
            a.try_seek(Duration::from_secs(s)).unwrap();
            assert_eq!(a.next(), Some(droite));
            assert_eq!(a.next(), Some(droite + 1.0));
            assert_eq!(a.next(), Some(droite + 2.0));
            assert_eq!(a.next(), Some(droite + 3.0)); // de nouveau au milieu d'une trame
        }
    }

    #[test]
    fn un_saut_au_dela_de_la_fin_termine_le_morceau() {
        let (mut a, _) = deux(400);
        a.try_seek(Duration::from_secs(3600)).unwrap();
        assert_eq!(a.next(), None);
        assert_eq!(a.size_hint(), (0, Some(0)));
        assert!(a.partage.fenetre().is_empty());
    }

    #[test]
    fn la_fenetre_suit_la_tete() {
        // 100 Hz en stéréo : dix secondes font 2000 échantillons.
        let (mut a, _) = deux(10_000);
        assert_eq!(a.partage.fenetre().len(), 2000);
        assert_eq!(a.partage.fenetre()[0], 0.0);
        a.by_ref().take(3 * PAS + 5).for_each(drop);
        assert_eq!(a.partage.fenetre()[0], (3 * PAS) as Sample);
        a.try_seek(Duration::from_secs(45)).unwrap();
        assert_eq!(a.partage.fenetre().first(), Some(&9001.0));
        assert_eq!(a.partage.fenetre().last(), Some(&9999.0));
        // La dernière page est touchée, même sans être alignée sur le pas.
        assert_eq!(a.partage.reperes().last(), Some(&9999.0));
    }

    #[test]
    fn un_morceau_abandonne_n_est_pas_retenu() {
        let (a, _) = deux(10);
        let trace = Arc::downgrade(&a.partage);
        drop(a);
        // Le fil peut le tenir le temps d'un passage.
        for _ in 0..50 {
            if trace.strong_count() == 0 {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("le morceau est encore en mémoire");
    }
}
