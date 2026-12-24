// SPDX-License-Identifier: GPL-3.0-or-later
//! Le Mac et l'iPhone sur le Wi-Fi local (étape 4B de
//! `docs/plan-ios-compagnon.md`) : le passage de la lecture dans les deux sens
//! (option B), en attendant la synchronisation des valises.
//!
//! **Appairage au câble.** Le Mac tire un jeton au hasard et le dépose avec
//! [`FICHIER`] dans les Documents de l'app compagnon, par `devicectl`, au
//! prochain envoi ou passage par câble ; « Oublier l'iPhone » l'efface.
//!
//! **Chacun prouve qu'il a le jeton, sans l'envoyer.** L'iPhone tire un défi
//! ([`route::DEFI`]) ; l'ordinateur y répond par une [`Preuve`], un HMAC du
//! défi sous le jeton. L'iPhone ne dit rien de plus à une machine qui ne l'a
//! pas donnée. Sa propre preuve, un second HMAC sur le même échange, accompagne
//! ensuite chaque requête ([`Appairage::acces`]) et vaut [`DUREE_ACCES`]. Le
//! reste n'est pas chiffré (HTTP, pas de TLS) : qui écoute le réseau voit
//! passer la musique, et peut rejouer un accès le temps qu'il vaut ; Tailscale
//! évite l'un et l'autre.
//!
//! **Pas de Bonjour.** Sur iOS, le multicast brut demande un droit qu'Apple
//! accorde au cas par cas ; le fichier porte donc les adresses où chercher le
//! Mac, dans l'ordre : son nom `.local` (résolu par le système), son adresse
//! sur le réseau local, son adresse Tailscale s'il en a une.
//!
//! Le protocole suit les règles du `handoff.ts` de Disc Player
//! (<https://github.com/eudj1n/snowsky-disc-player>, licence MIT, © eudj1n) :
//! chaque pas est confirmé par l'autre côté avant que la source ne se taise.
//! - Mac → iPhone : le Mac garde le passage en attente ([`route::PASSAGE`]) ;
//!   l'iPhone le prend à son retour au premier plan puis l'accuse
//!   ([`route::PASSAGE_RECU`]), et c'est seulement alors que le Mac se met en
//!   pause.
//! - iPhone → Mac : l'iPhone envoie sa lecture ; le Mac la charge en pause et
//!   répond un [`Accuse`], après quoi l'iPhone se met en pause.
//!
//! **Valise par différence.** « Envoyer sur l'iPhone » sans câble prépare la
//! base, les pochettes et le manifeste ([`crate::valise::preparer`]) et tient
//! un [`EnvoiValise`] en attente ([`route::VALISE`]). L'iPhone renvoie d'abord
//! ses journaux d'écoutes ([`route::JOURNAL`]), reprend par lien dur les
//! fichiers qu'il porte déjà (même chemin d'origine, même taille), télécharge
//! les autres ([`route::VALISE_FICHIER`]), puis accuse réception
//! ([`route::VALISE_RECUE`]). Interrompu, il reprend où il en était.
//!
//! **Bibliothèque distante.** Le Mac tient un catalogue de toute sa
//! bibliothèque ([`crate::valise::preparer_catalogue`]) : une valise sans
//! audio, aux vignettes réduites, dont la version est l'empreinte de la
//! bibliothèque. [`route::CATALOGUE`] la décrit, ou répond 202 le temps de la
//! préparer (une demi-minute pour 30 000 pistes) ; l'iPhone en prend les
//! fichiers ([`route::CATALOGUE_FICHIER`]), puis chaque morceau au moment de
//! le jouer ([`route::MORCEAU`]), par son chemin d'origine : le Mac ne sert
//! qu'un chemin que sa base connaît.

use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::passage::Passage;
use rusty_music_core::error::{Error, Result};

/// Nom du fichier d'appairage, à la racine des Documents de l'app et dans les
/// données de l'app de bureau.
pub const FICHIER: &str = "appairage.json";

/// Version du protocole, rendue par [`route::BONJOUR`].
pub const VERSION: u32 = 1;

/// Port d'écoute du Mac, hors des plages réservées.
pub const PORT: u16 = 47391;

/// Ce que vaut un accès. Assez pour une grosse valise d'une traite ; l'iPhone
/// en demande un neuf chaque fois qu'il joint l'ordinateur.
pub const DUREE_ACCES: Duration = Duration::from_secs(12 * 3600);

/// Les chemins servis par le Mac.
pub mod route {
    /// `GET`, `Authorization: Defi <défi>` : l'ordinateur prouve qu'il a le
    /// jeton ([`super::Preuve`]). La seule route ouverte sans accès.
    pub const DEFI: &str = "/v1/defi";
    /// `GET` : le Mac répond son nom ([`super::Bonjour`]).
    pub const BONJOUR: &str = "/v1/bonjour";
    /// `GET` : le passage que le Mac tient en attente (204 s'il n'y en a pas).
    /// `POST` : l'iPhone rend la lecture au Mac.
    pub const PASSAGE: &str = "/v1/passage";
    /// `POST` : l'iPhone accuse réception d'un passage ([`super::Recu`]).
    pub const PASSAGE_RECU: &str = "/v1/passage/recu";
    /// `GET` : la valise que le Mac tient prête ([`super::EnvoiValise`], 204
    /// s'il n'y en a pas).
    pub const VALISE: &str = "/v1/valise";
    /// `POST` `{"rel": …}` : un fichier de la valise prête, en octets.
    pub const VALISE_FICHIER: &str = "/v1/valise/fichier";
    /// `POST` `{"nom": …}` : la valise est arrivée, le Mac l'oublie.
    pub const VALISE_RECUE: &str = "/v1/valise/recue";
    /// `POST` : un journal d'écoutes du téléphone ([`crate::valise::Journal`]).
    pub const JOURNAL: &str = "/v1/journal";
    /// `GET` : le catalogue de la bibliothèque ([`super::Catalogue`]) ; 202
    /// tant que le Mac le prépare.
    pub const CATALOGUE: &str = "/v1/catalogue";
    /// `POST` `{"rel": …}` : un fichier du catalogue, en octets.
    pub const CATALOGUE_FICHIER: &str = "/v1/catalogue/fichier";
    /// `POST` `{"chemin": …}` : un morceau de la bibliothèque, par son chemin
    /// d'origine ([`super::DemandeMorceau`]).
    pub const MORCEAU: &str = "/v1/morceau";
    /// `GET` : les playlists et les rangées d'accueil du Mac
    /// ([`crate::selections::Selections`]).
    pub const SELECTIONS: &str = "/v1/selections";
    /// `POST` [`crate::selections::DemandeEsprit`] : une playlist « dans
    /// l'esprit de » un morceau, un album ou un artiste
    /// ([`crate::selections::Esprit`]).
    pub const ESPRIT: &str = "/v1/esprit";
}

/// Ce que le câble dépose sur l'iPhone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Appairage {
    pub version: u32,
    /// Nom du Mac, pour le dire à l'écran.
    pub mac: String,
    pub jeton: String,
    pub port: u16,
    /// Où chercher le Mac, dans l'ordre (nom `.local`, adresses IPv4).
    #[serde(default)]
    pub adresses: Vec<String>,
}

/// Réponse de [`route::DEFI`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Preuve {
    /// Quand l'ordinateur l'a donnée (secondes, à son horloge) : l'accès de
    /// l'iPhone en part.
    pub emis_le: u64,
    pub preuve: String,
}

/// Réponse de [`route::BONJOUR`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bonjour {
    pub mac: String,
    pub version: u32,
}

/// Accusé de réception d'un passage Mac → iPhone : son instant d'émission,
/// pour que le Mac ne se taise pas sur un passage remplacé entre-temps.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Recu {
    pub emis_le: i64,
}

/// La valise que le Mac tient prête pour le Wi-Fi.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnvoiValise {
    /// Nom du dossier de la valise sur le téléphone.
    pub nom: String,
    pub cree_le: i64,
    /// L'audio, servi depuis la bibliothèque du Mac.
    pub fichiers: Vec<crate::valise::FichierEnvoi>,
    /// Le reste (base, pochettes), `valise.json` en dernier : une valise
    /// n'existe pour l'app qu'une fois son manifeste arrivé.
    pub annexes: Vec<String>,
}

/// `rel` est-il un chemin sûr dans une valise : relatif, sans `..` ?
pub fn chemin_sur(rel: &str) -> bool {
    !rel.is_empty()
        && !rel.starts_with('/')
        && !rel.contains('\\')
        && rel
            .split('/')
            .all(|c| !c.is_empty() && c != "." && c != "..")
}

/// Corps de [`route::VALISE_FICHIER`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DemandeFichier {
    pub rel: String,
}

/// Le catalogue que le Mac tient prêt.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Catalogue {
    /// L'empreinte de la bibliothèque au moment de la préparation
    /// ([`crate::valise::empreinte_bibliotheque`]) : l'iPhone ne
    /// retélécharge que si elle a changé.
    pub version: String,
    pub albums: usize,
    pub pistes: usize,
    /// Les fichiers (base, vignettes, manifeste), `valise.json` en dernier.
    pub annexes: Vec<String>,
}

/// Corps de [`route::MORCEAU`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DemandeMorceau {
    pub chemin: String,
}

/// Corps de [`route::VALISE_RECUE`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ValiseRecue {
    pub nom: String,
}

/// Réponse de [`route::JOURNAL`] : écoutes ajoutées à la base du Mac.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct JournalVerse {
    pub nouvelles: usize,
}

/// Ce que le Mac a repris d'une lecture rendue par l'iPhone.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Accuse {
    pub pistes: usize,
    /// Morceaux de la file introuvables sur le Mac.
    pub absents: usize,
    pub courante_presente: bool,
}

impl Appairage {
    /// Un appairage neuf, au jeton tiré au hasard.
    pub fn nouveau(mac: String, port: u16, adresses: Vec<String>) -> Result<Self> {
        Ok(Self {
            version: VERSION,
            mac,
            jeton: alea()?,
            port,
            adresses,
        })
    }

    pub fn lire(chemin: &Path) -> Result<Self> {
        serde_json::from_slice(&std::fs::read(chemin)?).map_err(|e| Error::Parsing(e.to_string()))
    }

    /// Écrit le fichier, lisible par son seul propriétaire dès sa création : il
    /// porte le jeton.
    pub fn ecrire(&self, chemin: &Path) -> Result<()> {
        let json = serde_json::to_vec_pretty(self).map_err(|e| Error::Parsing(e.to_string()))?;
        let provisoire = chemin.with_extension("json.part");
        let _ = std::fs::remove_file(&provisoire);
        let mut options = std::fs::File::options();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(&provisoire)?.write_all(&json)?;
        std::fs::rename(&provisoire, chemin)?;
        Ok(())
    }

    /// Côté ordinateur : la preuve demandée par l'en-tête `Authorization` de
    /// [`route::DEFI`], ou `None` si ce n'est pas un défi.
    pub fn repondre_au_defi(&self, entete: Option<&str>) -> Option<Preuve> {
        let defi = entete?.strip_prefix("Defi ")?;
        est_un_defi(defi).then(|| {
            let emis_le = maintenant();
            Preuve {
                emis_le,
                preuve: hexa(
                    &self
                        .hmac("ordinateur", defi, emis_le)
                        .finalize()
                        .into_bytes(),
                ),
            }
        })
    }

    /// Côté iPhone : l'en-tête `Authorization` des requêtes suivantes, si
    /// `preuve` répond bien à `defi`. `None` : cette machine n'a pas le jeton.
    pub fn acces(&self, defi: &str, preuve: &Preuve) -> Option<String> {
        let emis_le = preuve.emis_le;
        self.hmac("ordinateur", defi, emis_le)
            .verify_slice(&octets(&preuve.preuve)?)
            .ok()?;
        let mienne = hexa(&self.hmac("iphone", defi, emis_le).finalize().into_bytes());
        Some(format!("Acces {defi}.{emis_le}.{mienne}"))
    }

    /// Côté ordinateur : `entete` porte-t-il un accès encore valable ?
    ///
    /// `Bearer <jeton>` est celui des Rusty Valise d'avant le 24 décembre
    /// 2026 : accepté pour qu'elles marchent encore le temps d'être mises à
    /// jour.
    pub fn autorise(&self, entete: Option<&str>) -> bool {
        let Some(entete) = entete else { return false };
        if let Some(jeton) = entete.strip_prefix("Bearer ") {
            return egaux(jeton, &self.jeton);
        }
        self.acces_valable(entete, maintenant()).is_some()
    }

    fn acces_valable(&self, entete: &str, maintenant: u64) -> Option<()> {
        let mut parts = entete.strip_prefix("Acces ")?.split('.');
        let (defi, emis_le, preuve) = (parts.next()?, parts.next()?, parts.next()?);
        let emis_le: u64 = emis_le.parse().ok()?;
        // Une minute de marge : l'horloge peut avoir été remise à l'heure.
        let frais = emis_le <= maintenant.saturating_add(60)
            && maintenant.saturating_sub(emis_le) <= DUREE_ACCES.as_secs();
        if !frais || !est_un_defi(defi) || parts.next().is_some() {
            return None;
        }
        self.hmac("iphone", defi, emis_le)
            .verify_slice(&octets(preuve)?)
            .ok()
    }

    /// `role` sépare les deux preuves : celle de l'ordinateur ne peut pas
    /// servir d'accès. Les champs n'ont pas de point, le découpage est unique.
    fn hmac(&self, role: &str, defi: &str, emis_le: u64) -> Hmac<Sha256> {
        Hmac::<Sha256>::new_from_slice(self.jeton.as_bytes())
            .expect("HMAC accepte une clé de toute longueur")
            .chain_update(format!("rusty-valise.{role}.{defi}.{emis_le}"))
    }
}

/// Comparaison en temps constant : la durée de la réponse ne dit pas combien
/// de caractères étaient justes.
fn egaux(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

/// Secondes depuis 1970.
fn maintenant() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Ce que [`alea`] produit, rien d'autre.
fn est_un_defi(defi: &str) -> bool {
    defi.len() == 48 && defi.bytes().all(|o| o.is_ascii_hexdigit())
}

fn hexa(octets: &[u8]) -> String {
    octets.iter().map(|o| format!("{o:02x}")).collect()
}

fn octets(hexa: &str) -> Option<Vec<u8>> {
    (hexa.is_ascii() && hexa.len().is_multiple_of(2)).then_some(())?;
    (0..hexa.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hexa[i..i + 2], 16).ok())
        .collect()
}

/// 24 octets du générateur du système, en hexadécimal : un jeton, un défi.
fn alea() -> Result<String> {
    let mut octets = [0u8; 24];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut octets)?;
    Ok(hexa(&octets))
}

/// Ce que peut durer un silence de l'ordinateur pendant l'envoi d'un fichier,
/// première réponse comprise (un disque externe endormi met plusieurs
/// secondes à repartir).
const SILENCE_MAX: Duration = Duration::from_secs(15);

/// Le client de l'iPhone. Les délais sont courts : il est interrogé au retour
/// au premier plan, et un Mac absent ne doit pas faire attendre l'écran.
pub struct Client {
    agent: ureq::Agent,
    /// Sans délai global : un fichier audio peut mettre une minute à venir.
    /// Seul le silence de l'ordinateur l'interrompt ([`SILENCE_MAX`]).
    fichiers: ureq::Agent,
    /// Pour un calcul : le premier graphe des voisins prend plusieurs
    /// dizaines de secondes à construire.
    calculs: ureq::Agent,
    base: String,
    autorisation: String,
}

impl Client {
    /// Essaie `preferee` puis chaque adresse de l'appairage ; rend le client
    /// de la première qui prouve avoir le jeton, et le nom du Mac. Une machine
    /// qui ne le prouve pas n'est pas la bonne, on passe à la suivante
    /// ([`Error::AccesRefuse`] si aucune ne le fait).
    pub fn joindre(a: &Appairage, preferee: Option<&str>) -> Result<(Self, Bonjour)> {
        Self::joindre_avec(a, preferee, SILENCE_MAX)
    }

    fn joindre_avec(
        a: &Appairage,
        preferee: Option<&str>,
        silence: Duration,
    ) -> Result<(Self, Bonjour)> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_global(Some(Duration::from_secs(5)))
            .http_status_as_error(false)
            .build()
            .into();
        // Pas de `timeout_recv_response` : `ureq` le laisse courir pendant la
        // lecture du corps, et tout fichier de plus de 15 s était coupé.
        let fichiers = crate::inactivite::agent(
            ureq::Agent::config_builder()
                .timeout_connect(Some(Duration::from_millis(1500)))
                .http_status_as_error(false)
                .build(),
            silence,
        );
        let calculs: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_millis(1500)))
            .timeout_recv_response(Some(Duration::from_secs(120)))
            .http_status_as_error(false)
            .build()
            .into();
        let mut derniere = Error::Reseau("aucune adresse où chercher le Mac".into());
        let adresses = preferee.into_iter().chain(
            a.adresses
                .iter()
                .map(String::as_str)
                .filter(|x| Some(*x) != preferee),
        );
        for adresse in adresses {
            let mut client = Self {
                agent: agent.clone(),
                fichiers: fichiers.clone(),
                calculs: calculs.clone(),
                base: format!("http://{adresse}:{}", a.port),
                autorisation: String::new(),
            };
            match client.entrer(a) {
                Ok(b) => return Ok((client, b)),
                // Un refus en dit plus long qu'une adresse muette.
                Err(e) if !matches!(derniere, Error::AccesRefuse(_)) => derniere = e,
                Err(_) => {}
            }
        }
        Err(derniere)
    }

    /// L'adresse qui a répondu, à essayer d'abord la fois suivante.
    pub fn adresse(&self) -> &str {
        let sans_schema = self.base.trim_start_matches("http://");
        sans_schema.rsplit_once(':').map_or(sans_schema, |(h, _)| h)
    }

    /// Fait prouver à la machine qu'elle a le jeton, puis se présente à elle.
    fn entrer(&mut self, a: &Appairage) -> Result<Bonjour> {
        let defi = alea()?;
        self.autorisation = format!("Defi {defi}");
        let (code, corps) = self.envoyer("GET", route::DEFI, None)?;
        attendre(code, 200, route::DEFI)?;
        self.autorisation = a.acces(&defi, &json(&corps)?).ok_or_else(refus)?;
        self.bonjour()
    }

    fn bonjour(&self) -> Result<Bonjour> {
        let (code, corps) = self.envoyer("GET", route::BONJOUR, None)?;
        attendre(code, 200, route::BONJOUR)?;
        json(&corps)
    }

    /// Le passage que le Mac tient en attente, s'il y en a un.
    pub fn passage_en_attente(&self) -> Result<Option<Passage>> {
        let (code, corps) = self.envoyer("GET", route::PASSAGE, None)?;
        if code == 204 {
            return Ok(None);
        }
        attendre(code, 200, route::PASSAGE)?;
        Passage::depuis_json(&corps).map(Some)
    }

    /// Accuse réception d'un passage : le Mac se met alors en pause.
    pub fn accuser(&self, emis_le: i64) -> Result<()> {
        let corps =
            serde_json::to_vec(&Recu { emis_le }).map_err(|e| Error::Parsing(e.to_string()))?;
        let (code, _) = self.envoyer("POST", route::PASSAGE_RECU, Some(&corps))?;
        attendre(code, 204, route::PASSAGE_RECU)
    }

    /// Rend la lecture au Mac, qui la charge en pause.
    pub fn rendre(&self, passage: &Passage) -> Result<Accuse> {
        let corps = serde_json::to_vec(passage).map_err(|e| Error::Parsing(e.to_string()))?;
        let (code, reponse) = self.envoyer("POST", route::PASSAGE, Some(&corps))?;
        if code == 422 {
            return Err(Error::Parsing(
                String::from_utf8_lossy(&reponse).into_owned(),
            ));
        }
        attendre(code, 200, route::PASSAGE)?;
        json(&reponse)
    }

    /// La valise que le Mac tient prête, s'il y en a une.
    pub fn valise_en_attente(&self) -> Result<Option<EnvoiValise>> {
        let (code, corps) = self.envoyer("GET", route::VALISE, None)?;
        if code == 204 {
            return Ok(None);
        }
        attendre(code, 200, route::VALISE)?;
        json(&corps).map(Some)
    }

    /// Télécharge le fichier `rel` de la valise prête dans `dest`, par un
    /// fichier provisoire : un fichier présent est toujours complet.
    pub fn telecharger(&self, rel: &str, dest: &Path) -> Result<u64> {
        let corps = serde_json::to_vec(&DemandeFichier { rel: rel.into() })
            .map_err(|e| Error::Parsing(e.to_string()))?;
        self.recevoir_fichier(route::VALISE_FICHIER, &corps, rel, dest)
    }

    /// Le catalogue de la bibliothèque du Mac ; `None` tant qu'il le prépare
    /// (redemander quelques secondes plus tard).
    pub fn catalogue(&self) -> Result<Option<Catalogue>> {
        let (code, corps) = self.envoyer("GET", route::CATALOGUE, None)?;
        if code == 202 {
            return Ok(None);
        }
        attendre(code, 200, route::CATALOGUE)?;
        json(&corps).map(Some)
    }

    /// Les playlists et les rangées d'accueil du Mac ; `None` d'un Mac qui ne
    /// les sert pas encore (version antérieure).
    pub fn selections(&self) -> Result<Option<crate::selections::Selections>> {
        let (code, corps) = self.envoyer("GET", route::SELECTIONS, None)?;
        if code == 404 {
            return Ok(None);
        }
        attendre(code, 200, route::SELECTIONS)?;
        json(&corps).map(Some)
    }

    /// Une playlist « dans l'esprit de », calculée par l'ordinateur ; `None`
    /// d'un ordinateur qui ne sait pas encore le faire (version antérieure).
    pub fn esprit(
        &self,
        demande: &crate::selections::DemandeEsprit,
    ) -> Result<Option<crate::selections::Esprit>> {
        let corps = serde_json::to_vec(demande).map_err(|e| Error::Parsing(e.to_string()))?;
        let url = format!("{}{}", self.base, route::ESPRIT);
        let reseau = |e: ureq::Error| Error::Reseau(format!("{} : {e}", route::ESPRIT));
        let mut reponse = self
            .calculs
            .post(&url)
            .header("Authorization", &self.autorisation)
            .header("Content-Type", "application/json")
            .send(&corps[..])
            .map_err(reseau)?;
        let code = reponse.status().as_u16();
        let corps = reponse.body_mut().read_to_vec().map_err(reseau)?;
        match code {
            401 => Err(refus()),
            404 => Ok(None),
            200 => json(&corps).map(Some),
            // Le calcul a échoué (aucun morceau analysé…) : son message.
            _ => Err(Error::Reseau(String::from_utf8_lossy(&corps).into_owned())),
        }
    }

    /// Télécharge le fichier `rel` du catalogue dans `dest`.
    pub fn telecharger_catalogue(&self, rel: &str, dest: &Path) -> Result<u64> {
        let corps = serde_json::to_vec(&DemandeFichier { rel: rel.into() })
            .map_err(|e| Error::Parsing(e.to_string()))?;
        self.recevoir_fichier(route::CATALOGUE_FICHIER, &corps, rel, dest)
    }

    /// Télécharge le morceau de chemin d'origine `chemin` dans `dest`.
    pub fn telecharger_morceau(&self, chemin: &str, dest: &Path) -> Result<u64> {
        let corps = serde_json::to_vec(&DemandeMorceau {
            chemin: chemin.into(),
        })
        .map_err(|e| Error::Parsing(e.to_string()))?;
        self.recevoir_fichier(route::MORCEAU, &corps, chemin, dest)
    }

    fn recevoir_fichier(&self, route: &str, corps: &[u8], nom: &str, dest: &Path) -> Result<u64> {
        let reseau = |e: ureq::Error| Error::Reseau(format!("{nom} : {e}"));
        let mut reponse = self
            .fichiers
            .post(format!("{}{route}", self.base))
            .header("Authorization", &self.autorisation)
            .header("Content-Type", "application/json")
            .send(corps)
            .map_err(reseau)?;
        let code = reponse.status().as_u16();
        if code == 401 {
            return Err(refus());
        }
        attendre(code, 200, nom)?;
        let provisoire = dest.with_extension("partiel");
        let mut sortie = std::fs::File::create(&provisoire)?;
        let n = std::io::copy(&mut reponse.body_mut().as_reader(), &mut sortie)?;
        sortie.sync_all()?;
        std::fs::rename(&provisoire, dest)?;
        Ok(n)
    }

    /// Verse un journal d'écoutes du téléphone dans la base du Mac.
    pub fn envoyer_journal(&self, journal: &crate::valise::Journal) -> Result<usize> {
        let corps = serde_json::to_vec(journal).map_err(|e| Error::Parsing(e.to_string()))?;
        let (code, reponse) = self.envoyer("POST", route::JOURNAL, Some(&corps))?;
        attendre(code, 200, route::JOURNAL)?;
        json::<JournalVerse>(&reponse).map(|v| v.nouvelles)
    }

    /// Dit au Mac que la valise `nom` est arrivée.
    pub fn accuser_valise(&self, nom: &str) -> Result<()> {
        let corps = serde_json::to_vec(&ValiseRecue { nom: nom.into() })
            .map_err(|e| Error::Parsing(e.to_string()))?;
        let (code, _) = self.envoyer("POST", route::VALISE_RECUE, Some(&corps))?;
        attendre(code, 204, route::VALISE_RECUE)
    }

    fn envoyer(&self, methode: &str, route: &str, corps: Option<&[u8]>) -> Result<(u16, Vec<u8>)> {
        let url = format!("{}{route}", self.base);
        let reseau = |e: ureq::Error| Error::Reseau(format!("{route} : {e}"));
        let mut reponse = match (methode, corps) {
            ("POST", Some(c)) => self
                .agent
                .post(&url)
                .header("Authorization", &self.autorisation)
                .header("Content-Type", "application/json")
                .send(c),
            _ => self
                .agent
                .get(&url)
                .header("Authorization", &self.autorisation)
                .call(),
        }
        .map_err(reseau)?;
        let code = reponse.status().as_u16();
        if code == 401 {
            return Err(refus());
        }
        let corps = reponse.body_mut().read_to_vec().map_err(reseau)?;
        Ok((code, corps))
    }
}

fn refus() -> Error {
    Error::AccesRefuse(
        "cet ordinateur ne reconnaît pas l'iPhone : mettre à jour Rusty Music, ou rebrancher \
         le câble pour l'appairer"
            .into(),
    )
}

fn attendre(code: u16, attendu: u16, route: &str) -> Result<()> {
    if code == attendu {
        Ok(())
    } else {
        Err(Error::Reseau(format!("{route} : réponse {code}")))
    }
}

fn json<T: serde::de::DeserializeOwned>(octets: &[u8]) -> Result<T> {
    serde_json::from_slice(octets).map_err(|e| Error::Parsing(e.to_string()))
}

/// Le nom de cet ordinateur, pour le dire à l'écran de l'iPhone : celui des
/// Réglages sur macOS (« MacBook Pro de François »), le nom joli de
/// `hostnamectl` sous Linux, sinon le nom d'hôte.
pub fn nom_machine() -> String {
    #[cfg(target_os = "macos")]
    let nom = commande("scutil", &["--get", "ComputerName"]);
    #[cfg(not(target_os = "macos"))]
    let nom = commande("hostnamectl", &["--pretty"]).or_else(nom_hote);
    nom.unwrap_or_else(|| "Ordinateur".into())
}

/// Où l'iPhone cherchera cet ordinateur : son nom `.local` (Bonjour sur
/// macOS, avahi sous Linux s'il tourne), puis son adresse sur la route par
/// défaut, puis son adresse Tailscale. Une socket UDP « connectée »
/// n'envoie rien : elle dit seulement quelle adresse locale servirait.
pub fn adresses_locales() -> Vec<String> {
    #[cfg(target_os = "macos")]
    let local = commande("scutil", &["--get", "LocalHostName"]);
    #[cfg(not(target_os = "macos"))]
    let local = Path::new("/run/avahi-daemon/socket")
        .exists()
        .then(nom_hote)
        .flatten();
    let mut v: Vec<String> = local.map(|n| format!("{n}.local")).into_iter().collect();
    // 192.0.2.1 (TEST-NET-1) suit la route par défaut ; 100.100.100.100 est
    // l'adresse de service de Tailscale, joignable par son seul réseau.
    for (cible, tailscale) in [("192.0.2.1:9", false), ("100.100.100.100:53", true)] {
        let Some(ip) = std::net::UdpSocket::bind("0.0.0.0:0")
            .and_then(|s| s.connect(cible).and_then(|()| s.local_addr()))
            .ok()
            .map(|a| a.ip())
        else {
            continue;
        };
        let ip = ip.to_string();
        if ip != "0.0.0.0" && (!tailscale || ip.starts_with("100.")) && !v.contains(&ip) {
            v.push(ip);
        }
    }
    v
}

/// Le nom d'hôte sous Linux (`/etc/hostname`, sinon `hostname`).
#[cfg(not(target_os = "macos"))]
fn nom_hote() -> Option<String> {
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .or_else(|| commande("hostname", &[]))
}

/// La sortie d'une commande, sans blancs, si elle a réussi et dit quelque chose.
fn commande(programme: &str, args: &[&str]) -> Option<String> {
    let sortie = std::process::Command::new(programme)
        .args(args)
        .output()
        .ok()?;
    let texte = String::from_utf8_lossy(&sortie.stdout).trim().to_string();
    (sortie.status.success() && !texte.is_empty()).then_some(texte)
}

/// Crée l'appairage de cet ordinateur dans `chemin`, ou le rafraîchit : le
/// jeton est gardé, le nom et les adresses sont ceux du moment (`nom` prend
/// la place du nom de la machine s'il est donné).
pub fn appairage_local(chemin: &Path, nom: Option<&str>) -> Result<Appairage> {
    let nom = nom.map_or_else(nom_machine, str::to_string);
    let a = match Appairage::lire(chemin) {
        Ok(a) => Appairage {
            mac: nom,
            adresses: adresses_locales(),
            ..a
        },
        Err(_) => Appairage::nouveau(nom, PORT, adresses_locales())?,
    };
    a.ecrire(chemin)?;
    Ok(a)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn le_jeton_est_neuf_et_seul_le_bon_passe() {
        let a = Appairage::nouveau("Mac".into(), PORT, vec!["mac.local".into()]).unwrap();
        let b = Appairage::nouveau("Mac".into(), PORT, Vec::new()).unwrap();
        assert_eq!(a.jeton.len(), 48);
        assert_ne!(a.jeton, b.jeton);
        for (qui, passe) in [(&a, true), (&b, false)] {
            assert_eq!(a.autorise(Some(&format!("Bearer {}", qui.jeton))), passe);
            assert_eq!(a.autorise(Some(&acces(qui))), passe);
        }
        assert!(!a.autorise(Some("Bearer ")));
        assert!(!a.autorise(Some("Acces ..")));
        assert!(!a.autorise(None));
    }

    /// Un accès obtenu de `a` par un iPhone au même jeton.
    fn acces(a: &Appairage) -> String {
        let defi = alea().unwrap();
        let preuve = a.repondre_au_defi(Some(&format!("Defi {defi}"))).unwrap();
        a.acces(&defi, &preuve).unwrap()
    }

    #[test]
    fn la_preuve_ne_vaut_que_pour_son_defi_et_son_jeton() {
        let a = Appairage::nouveau("Mac".into(), PORT, Vec::new()).unwrap();
        let autre = Appairage::nouveau("Mac".into(), PORT, Vec::new()).unwrap();
        let defi = alea().unwrap();
        let demande = format!("Defi {defi}");
        let preuve = a.repondre_au_defi(Some(&demande)).unwrap();
        assert!(!preuve.preuve.contains(&a.jeton));
        assert!(a.acces(&defi, &preuve).is_some());
        assert!(a.acces(&alea().unwrap(), &preuve).is_none());
        let fausse = autre.repondre_au_defi(Some(&demande)).unwrap();
        assert!(a.acces(&defi, &fausse).is_none());
        // La preuve de l'ordinateur ne sert pas d'accès.
        let detournee = format!("Acces {defi}.{}.{}", preuve.emis_le, preuve.preuve);
        assert!(!a.autorise(Some(&detournee)));
        for mauvais in ["Defi ", "Defi x.y", "Bearer x", ""] {
            assert!(a.repondre_au_defi(Some(mauvais)).is_none(), "{mauvais}");
        }
    }

    #[test]
    fn un_acces_expire_et_ne_se_prolonge_pas() {
        let a = Appairage::nouveau("Mac".into(), PORT, Vec::new()).unwrap();
        let entete = acces(&a);
        let (la, duree) = (maintenant(), DUREE_ACCES.as_secs());
        assert!(a.acces_valable(&entete, la + duree - 60).is_some());
        assert!(a.acces_valable(&entete, la + duree + 60).is_none());
        assert!(a.acces_valable(&entete, la - 3600).is_none());
        let emis = entete.split('.').nth(1).unwrap();
        let prolonge = entete.replace(emis, &(la + 30).to_string());
        assert!(emis == (la + 30).to_string() || !a.autorise(Some(&prolonge)));
    }

    /// Une machine inconnue à l'adresse de l'ordinateur ne voit jamais le
    /// jeton, qu'elle refuse ou qu'elle invente une preuve.
    #[test]
    fn le_jeton_ne_part_pas_vers_une_machine_inconnue() {
        let fausse = r#"{"emis_le":1,"preuve":"00ff"}"#;
        for reponse in [
            "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_string(),
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{fausse}",
                fausse.len()
            ),
        ] {
            let ecoute = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = ecoute.local_addr().unwrap().port();
            let fil = std::thread::spawn(move || {
                let (mut flux, _) = ecoute.accept().unwrap();
                let mut bloc = [0u8; 4096];
                let n = flux.read(&mut bloc).unwrap();
                flux.write_all(reponse.as_bytes()).unwrap();
                String::from_utf8_lossy(&bloc[..n]).into_owned()
            });
            let a = Appairage::nouveau("Mac".into(), port, vec!["127.0.0.1".into()]).unwrap();
            assert!(matches!(
                Client::joindre(&a, None),
                Err(Error::AccesRefuse(_))
            ));
            let vu = fil.join().unwrap();
            assert!(vu.contains("Defi "), "{vu}");
            assert!(!vu.contains(&a.jeton), "{vu}");
        }
    }

    #[test]
    fn le_fichier_fait_l_aller_retour_et_reste_prive() {
        let dossier = std::env::temp_dir().join(format!("rusty-appairage-{}", std::process::id()));
        std::fs::create_dir_all(&dossier).unwrap();
        let chemin = dossier.join(FICHIER);
        let a = Appairage::nouveau("Mac".into(), PORT, vec!["10.0.0.2".into()]).unwrap();
        a.ecrire(&chemin).unwrap();
        assert_eq!(Appairage::lire(&chemin).unwrap(), a);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&chemin).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        std::fs::remove_dir_all(&dossier).unwrap();
    }

    #[test]
    fn seuls_les_chemins_de_valise_passent() {
        for bon in ["valise.json", "pochettes/a1.jpg", "audio/a1/01 - Titre.mp3"] {
            assert!(chemin_sur(bon), "{bon}");
        }
        for mauvais in [
            "",
            "/etc/passwd",
            "../x",
            "audio/../../x",
            "a//b",
            "a\\b",
            "./x",
        ] {
            assert!(!chemin_sur(mauvais), "{mauvais}");
        }
    }

    #[test]
    fn sans_mac_joignable_le_client_le_dit() {
        // Port 9 (discard) sur la boucle locale : rien n'y écoute.
        let a = Appairage {
            version: VERSION,
            mac: "Mac".into(),
            jeton: "x".into(),
            port: 9,
            adresses: vec!["127.0.0.1".into()],
        };
        assert!(matches!(Client::joindre(&a, None), Err(Error::Reseau(_))));
    }

    /// Un ordinateur qui répond au bonjour, puis envoie `morceaux` fois 1 000
    /// octets d'un fichier annoncé de 20 000, un toutes les 100 ms, et se tait
    /// sans raccrocher. `entete` : envoie-t-il seulement le début de réponse ?
    fn ordinateur(entete: bool, morceaux: usize) -> Appairage {
        let ecoute = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = ecoute.local_addr().unwrap().port();
        let a = Appairage::nouveau("Mac".into(), port, vec!["127.0.0.1".into()]).unwrap();
        let sien = a.clone();
        std::thread::spawn(move || {
            for flux in ecoute.incoming() {
                let mut flux = flux.unwrap();
                let sien = sien.clone();
                std::thread::spawn(move || {
                    let mut recu = String::new();
                    let mut bloc = [0u8; 4096];
                    // Une demande de fichier finit par son corps JSON.
                    let accueil = loop {
                        let n = flux.read(&mut bloc).unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        recu.push_str(&String::from_utf8_lossy(&bloc[..n]));
                        if recu.starts_with("GET ") && recu.ends_with("\r\n\r\n") {
                            // `Preuve` à un défi, `Bonjour` ensuite.
                            let defi = recu.find("Defi ").map(|i| &recu[i..i + 53]);
                            break Some(match sien.repondre_au_defi(defi) {
                                Some(p) => serde_json::to_string(&p).unwrap(),
                                None => r#"{"mac":"Mac","version":1}"#.into(),
                            });
                        }
                        if recu.ends_with('}') {
                            break None;
                        }
                    };
                    if let Some(corps) = accueil {
                        let _ = write!(
                            flux,
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corps}",
                            corps.len()
                        );
                        return;
                    }
                    if entete {
                        let _ = write!(flux, "HTTP/1.1 200 OK\r\nContent-Length: 20000\r\n\r\n");
                    }
                    for _ in 0..morceaux {
                        if flux.write_all(&[7u8; 1000]).is_err() {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    // Se tait, connexion ouverte, jusqu'à ce que l'autre parte.
                    let _ = flux.read(&mut bloc);
                });
            }
        });
        a
    }

    fn telecharger_de(a: &Appairage, nom: &str) -> (Result<u64>, Duration, bool) {
        let dossier = std::env::temp_dir().join(format!("rusty-{nom}-{}", std::process::id()));
        std::fs::create_dir_all(&dossier).unwrap();
        let dest = dossier.join("morceau.flac");
        let (client, _) = Client::joindre_avec(a, None, Duration::from_millis(700)).unwrap();
        let depart = std::time::Instant::now();
        let recu = client.telecharger_morceau("/musique/morceau.flac", &dest);
        let (duree, present) = (depart.elapsed(), dest.exists());
        std::fs::remove_dir_all(&dossier).unwrap();
        (recu, duree, present)
    }

    /// Un fichier lent, qui dure bien plus que le silence toléré, arrive
    /// entier : c'est le silence qui est borné, pas le transfert.
    #[test]
    fn un_transfert_lent_va_au_bout() {
        let (recu, duree, present) = telecharger_de(&ordinateur(true, 20), "lent");
        assert_eq!(recu.unwrap(), 20_000);
        assert!(duree > Duration::from_millis(1400), "{duree:?}");
        assert!(present);
    }

    /// Un ordinateur qui se tait, avant de répondre ou en cours d'envoi, est
    /// abandonné, et aucun fichier incomplet ne passe pour un morceau.
    #[test]
    fn un_ordinateur_muet_est_abandonne() {
        for (entete, morceaux) in [(false, 0), (true, 5)] {
            let (recu, duree, present) =
                telecharger_de(&ordinateur(entete, morceaux), &format!("muet-{morceaux}"));
            assert!(recu.is_err());
            assert!(duree < Duration::from_secs(10), "{duree:?}");
            assert!(!present);
        }
    }
}
