// SPDX-License-Identifier: GPL-3.0-or-later
//! Garde contre une **sortie muette** : la lecture est lancée, mais la
//! position n'avance pas.
//!
//! Vu le 15 déc. 2026 : l'app tournait sans plus aucun fil audio CoreAudio
//! dans son processus. Le lecteur se croyait en lecture (le vinyle tournait),
//! rien ne tirait sur la source, et même les sorties rouvertes à chaque départ
//! restaient muettes : seul un redémarrage de l'app rendait le son. cpal
//! n'avait rien signalé. La position (`get_pos` de `rodio`) n'avance que
//! quand le fil audio tire des échantillons : figée en pleine lecture, elle
//! trahit la panne.
//!
//! La garde observe la position à chaque sondage ([`GardeMuette::observer`]).
//! Figée plus de [`DELAI_MUET`] : on rouvre la sortie une fois
//! ([`Verdict::Relancer`]) ; toujours figée après : la sortie est muette
//! ([`Verdict::Muette`]), le lecteur se met en pause et l'interface le dit.

use std::time::{Duration, Instant};

/// Combien de temps une position peut rester figée en pleine lecture. Le
/// sondage de l'interface passe toutes les 200 ms ; une lecture vivante
/// avance entre deux.
pub(crate) const DELAI_MUET: Duration = Duration::from_secs(2);

/// Ce que la garde demande au lecteur.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Verdict {
    Rien,
    /// Première panne : rouvrir la sortie et reprendre à la même position.
    Relancer,
    /// Toujours figée après réouverture : mettre en pause et le signaler.
    Muette,
}

#[derive(Default)]
pub(crate) struct GardeMuette {
    /// Dernière position vue, et quand elle a été vue pour la première fois.
    vue: Option<(Duration, Instant)>,
    /// Une réouverture a déjà été tentée pour cette panne.
    relancee: bool,
}

impl GardeMuette {
    /// `actif` : une piste est en lecture (ni pause, ni fin, ni scratch).
    pub(crate) fn observer(
        &mut self,
        actif: bool,
        position: Duration,
        maintenant: Instant,
    ) -> Verdict {
        if !actif {
            *self = Self::default();
            return Verdict::Rien;
        }
        match self.vue {
            Some((pos, depuis)) if pos == position => {
                if maintenant.duration_since(depuis) < DELAI_MUET {
                    return Verdict::Rien;
                }
                self.vue = Some((position, maintenant));
                if self.relancee {
                    *self = Self::default();
                    Verdict::Muette
                } else {
                    self.relancee = true;
                    Verdict::Relancer
                }
            }
            Some(_) => {
                // Elle avance : la panne, s'il y en avait une, est réparée.
                self.vue = Some((position, maintenant));
                self.relancee = false;
                Verdict::Rien
            }
            None => {
                self.vue = Some((position, maintenant));
                Verdict::Rien
            }
        }
    }

    /// Un nouveau départ (autre piste, seek) : la position peut sauter ou
    /// repartir de zéro, on recommence à observer.
    pub(crate) fn oublier(&mut self) {
        self.vue = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: fn(u64) -> Duration = Duration::from_millis;

    #[test]
    fn une_lecture_qui_avance_ne_dit_rien() {
        let mut g = GardeMuette::default();
        let t0 = Instant::now();
        for i in 0..50 {
            assert_eq!(
                g.observer(true, MS(i * 200), t0 + MS(i * 200)),
                Verdict::Rien
            );
        }
    }

    #[test]
    fn figee_relance_puis_declare_muette() {
        let mut g = GardeMuette::default();
        let t0 = Instant::now();
        assert_eq!(g.observer(true, MS(0), t0), Verdict::Rien);
        assert_eq!(g.observer(true, MS(0), t0 + MS(1_000)), Verdict::Rien);
        assert_eq!(g.observer(true, MS(0), t0 + MS(2_000)), Verdict::Relancer);
        assert_eq!(g.observer(true, MS(0), t0 + MS(3_000)), Verdict::Rien);
        assert_eq!(g.observer(true, MS(0), t0 + MS(4_000)), Verdict::Muette);
    }

    #[test]
    fn la_relance_qui_marche_remet_a_zero() {
        let mut g = GardeMuette::default();
        let t0 = Instant::now();
        g.observer(true, MS(500), t0);
        assert_eq!(g.observer(true, MS(500), t0 + MS(2_000)), Verdict::Relancer);
        // Le son est reparti.
        assert_eq!(g.observer(true, MS(700), t0 + MS(2_200)), Verdict::Rien);
        // Une panne plus tard : de nouveau une réouverture d'abord.
        assert_eq!(g.observer(true, MS(700), t0 + MS(4_300)), Verdict::Relancer);
    }

    #[test]
    fn la_pause_n_est_pas_une_panne() {
        let mut g = GardeMuette::default();
        let t0 = Instant::now();
        g.observer(true, MS(0), t0);
        for i in 1..30 {
            assert_eq!(g.observer(false, MS(0), t0 + MS(i * 500)), Verdict::Rien);
        }
        assert_eq!(g.observer(true, MS(0), t0 + MS(15_000)), Verdict::Rien);
    }
}
