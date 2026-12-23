// SPDX-License-Identifier: GPL-3.0-or-later
//! Un délai d'**inactivité** pour `ureq`, qui n'en a pas : ses délais bornent
//! chacun une phase entière, corps compris. Ici, chaque lecture sur la prise
//! repart de zéro ; un gros fichier prend le temps qu'il faut tant que des
//! octets arrivent, et un correspondant muet est abandonné.
//!
//! S'appuie sur `ureq::unversioned`, que `ureq` peut changer dans une version
//! mineure : une mise à jour qui le ferait casserait la compilation, ici
//! seulement.

use std::time::Duration;

use ureq::unversioned::resolver::DefaultResolver;
use ureq::unversioned::transport::{
    Buffers, ConnectionDetails, Connector, DefaultConnector, NextTimeout, Transport,
};
use ureq::{config::Config, Agent, Error};

/// Un agent de configuration `config`, qui abandonne après `silence` sans
/// recevoir un octet.
pub(crate) fn agent(config: Config, silence: Duration) -> Agent {
    Agent::with_parts(
        config,
        DefaultConnector::default().chain(Inactivite(silence)),
        DefaultResolver::default(),
    )
}

#[derive(Debug)]
struct Inactivite(Duration);

impl<T: Transport> Connector<T> for Inactivite {
    type Out = PriseBornee<T>;

    fn connect(&self, _: &ConnectionDetails, prise: Option<T>) -> Result<Option<Self::Out>, Error> {
        Ok(prise.map(|prise| PriseBornee {
            prise,
            silence: self.0,
        }))
    }
}

#[derive(Debug)]
struct PriseBornee<T> {
    prise: T,
    silence: Duration,
}

impl<T: Transport> Transport for PriseBornee<T> {
    fn buffers(&mut self) -> &mut dyn Buffers {
        self.prise.buffers()
    }

    fn transmit_output(&mut self, taille: usize, delai: NextTimeout) -> Result<(), Error> {
        self.prise.transmit_output(taille, delai)
    }

    fn await_input(&mut self, mut delai: NextTimeout) -> Result<bool, Error> {
        delai.after = delai.after.min(self.silence.into());
        self.prise.await_input(delai)
    }

    fn is_open(&mut self) -> bool {
        self.prise.is_open()
    }

    fn is_tls(&self) -> bool {
        self.prise.is_tls()
    }
}
