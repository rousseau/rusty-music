// SPDX-License-Identifier: GPL-3.0-or-later
//! Une piste confiée à la sortie, mais que l'on peut encore reprendre.
//!
//! `rodio` ne sait pas retirer une source de sa file : `clear` coupe aussi le
//! morceau en cours. Or changer de répétition ou d'ordre pendant un morceau
//! doit changer **le suivant**, déjà préchargé. Chaque source passe donc par
//! [`Reservee`] : tant qu'elle n'a pas rendu son premier échantillon, son
//! contenu reste entre les mains du lecteur ([`Reserve`]), qui peut le
//! reprendre. La file de `rodio` la traverse alors sans un échantillon.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use rodio::source::SeekError;
use rodio::{ChannelCount, Sample, SampleRate, Source};

struct Attente {
    /// `None` une fois la piste commencée, ou reprise.
    source: Option<Box<dyn Source + Send>>,
    canaux: ChannelCount,
    taux: SampleRate,
}

/// La poignée que garde le lecteur.
pub(crate) struct Reserve(Arc<Mutex<Attente>>);

/// La source donnée à `rodio`.
pub(crate) struct Reservee {
    attente: Arc<Mutex<Attente>>,
    /// La piste, une fois commencée : plus aucun verrou n'est pris ensuite.
    source: Option<Box<dyn Source + Send>>,
    commencee: bool,
}

fn prendre(attente: &Mutex<Attente>) -> MutexGuard<'_, Attente> {
    attente.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn reserver(source: Box<dyn Source + Send>) -> (Reserve, Reservee) {
    let attente = Arc::new(Mutex::new(Attente {
        canaux: source.channels(),
        taux: source.sample_rate(),
        source: Some(source),
    }));
    (
        Reserve(Arc::clone(&attente)),
        Reservee {
            attente,
            source: None,
            commencee: false,
        },
    )
}

impl Reserve {
    /// Reprend la piste si elle n'a pas commencé, et libère son audio. Rend
    /// `false` si elle joue déjà.
    pub(crate) fn reprendre(&self) -> bool {
        // Libérée hors du verrou : c'est un morceau entier décodé.
        let source = prendre(&self.0).source.take();
        source.is_some()
    }

    /// Annonce le format de la piste qui suivra. `rodio` règle sa conversion
    /// de fréquence sur la prochaine source de sa file, même vide : reprise,
    /// celle-ci doit donc parler au nom de sa remplaçante.
    pub(crate) fn annoncer(&self, canaux: ChannelCount, taux: SampleRate) {
        let mut a = prendre(&self.0);
        a.canaux = canaux;
        a.taux = taux;
    }
}

impl Iterator for Reservee {
    type Item = Sample;

    #[inline]
    fn next(&mut self) -> Option<Sample> {
        if !self.commencee {
            self.commencee = true;
            self.source = prendre(&self.attente).source.take();
        }
        self.source.as_mut()?.next()
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        match &self.source {
            Some(s) => s.size_hint(),
            None => prendre(&self.attente)
                .source
                .as_ref()
                .map_or((0, Some(0)), |s| s.size_hint()),
        }
    }
}

impl Source for Reservee {
    fn current_span_len(&self) -> Option<usize> {
        match &self.source {
            Some(s) => s.current_span_len(),
            None => prendre(&self.attente)
                .source
                .as_ref()
                .map_or(Some(0), |s| s.current_span_len()),
        }
    }

    fn channels(&self) -> ChannelCount {
        match &self.source {
            Some(s) => s.channels(),
            None => prendre(&self.attente).canaux,
        }
    }

    fn sample_rate(&self) -> SampleRate {
        match &self.source {
            Some(s) => s.sample_rate(),
            None => prendre(&self.attente).taux,
        }
    }

    fn total_duration(&self) -> Option<Duration> {
        match &self.source {
            Some(s) => s.total_duration(),
            None => prendre(&self.attente)
                .source
                .as_ref()
                .and_then(|s| s.total_duration()),
        }
    }

    fn try_seek(&mut self, pos: Duration) -> Result<(), SeekError> {
        // Un déplacement demandé juste après l'ajout arrive avant le premier
        // échantillon.
        match &mut self.source {
            Some(s) => s.try_seek(pos),
            None => prendre(&self.attente)
                .source
                .as_mut()
                .map_or(Ok(()), |s| s.try_seek(pos)),
        }
    }
}
