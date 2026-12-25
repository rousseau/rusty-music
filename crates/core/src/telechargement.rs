// SPDX-License-Identifier: GPL-3.0-or-later
//! Téléchargement d'un gros fichier en flux : le dump Discogs (plusieurs Go) et
//! les poids des modèles (`crate::modeles`). Sans cadence ni réponse JSON —
//! voir `crate::http` pour les clients d'enrichissement.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use crate::error::{Error, Result};

/// Un agent HTTP pour les gros fichiers : pas de cadence (un seul
/// téléchargement, pas des milliers de petites requêtes) et pas de délai global,
/// qui coupait à une heure un fichier de plusieurs gigaoctets sur une ligne
/// lente. C'est le silence qui arrête : voir [`SILENCE_MAX`].
pub fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .user_agent(format!("rusty-music/{}", env!("CARGO_PKG_VERSION")))
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_recv_response(Some(SILENCE_MAX))
        // Filet : un fil de lecture muet ne doit pas vivre à jamais.
        .timeout_global(Some(Duration::from_secs(24 * 3600)))
        .build()
        .into()
}

/// Silence au bout duquel une connexion est tenue pour morte.
const SILENCE_MAX: Duration = Duration::from_secs(60);

/// Reprises de suite **sans un octet de plus** avant d'abandonner. Dès qu'une
/// reprise avance, le compte repart : une ligne qui tombe toutes les dix
/// minutes finit quand même par livrer le fichier.
const REPRISES_VAINES: u32 = 4;

/// Attente avant la première reprise, doublée à chaque reprise vaine.
const PAUSE_REPRISE: Duration = if cfg!(test) {
    Duration::from_millis(10)
} else {
    Duration::from_secs(2)
};

/// Télécharge `url` dans `dest`, en flux — jamais entièrement en mémoire.
pub fn telecharger(agent: &ureq::Agent, url: &str, dest: &Path) -> Result<()> {
    telecharger_avec_avancement(agent, url, dest, |_, _| {})
}

/// Taille des lots de copie pendant le téléchargement — assez gros pour ne
/// pas multiplier les appels à `avancer`, assez petit pour qu'un avancement
/// affiché reste vivant sur un fichier de plusieurs gigaoctets.
const TAILLE_LOT_TELECHARGEMENT: usize = 4 * 1024 * 1024;

/// Comme [`telecharger`], en rapportant l'avancement en octets déjà écrits —
/// `avancer(vus, total)`, `total` étant `None` si le serveur n'a pas annoncé
/// de `Content-Length` (ne devrait pas arriver pour un fichier statique, mais
/// mieux vaut ne rien y supposer côté appelant).
pub fn telecharger_avec_avancement(
    agent: &ureq::Agent,
    url: &str,
    dest: &Path,
    avancer: impl FnMut(u64, Option<u64>),
) -> Result<()> {
    telecharger_avec_jeton(agent, url, None, dest, avancer)
}

/// [`telecharger_avec_avancement`] avec un jeton d'accès (`Authorization:
/// Bearer`), pour un dépôt Hugging Face à accès restreint. ureq ne renvoie pas
/// l'en-tête à l'hôte d'une redirection (le CDN reçoit une URL déjà signée).
///
/// Une coupure en route est reprise où elle s'est produite (`Range`), si le
/// serveur le permet et sert toujours la même version du fichier ; sinon le
/// téléchargement repart du début.
pub fn telecharger_avec_jeton(
    agent: &ureq::Agent,
    url: &str,
    jeton: Option<&str>,
    dest: &Path,
    mut avancer: impl FnMut(u64, Option<u64>),
) -> Result<()> {
    let mut fichier = File::create(dest)?;
    let mut etat = Recu::default();
    let mut record = 0u64;
    let mut vaines = 0u32;
    loop {
        let e = match troncon(agent, url, jeton, &mut fichier, &mut etat, &mut avancer) {
            Ok(()) => return Ok(()),
            // Refus ou panne locale (disque plein) : insister n'y changerait rien.
            Err(Coupure::Definitive(e)) => return Err(e),
            Err(Coupure::Passagere(e)) => e,
        };
        // Le progrès se mesure au plus loin atteint : un serveur sans reprise,
        // qui recommence à zéro et retombe au même endroit, n'avance pas.
        if etat.octets > record {
            record = etat.octets;
            vaines = 0;
        } else {
            vaines += 1;
        }
        if vaines >= REPRISES_VAINES {
            return Err(e);
        }
        tracing::warn!(erreur = %e, octets = etat.octets, "téléchargement coupé, reprise");
        std::thread::sleep(PAUSE_REPRISE * 2u32.pow(vaines));
    }
}

/// Où en est un téléchargement, d'une reprise à l'autre.
#[derive(Default)]
struct Recu {
    octets: u64,
    total: Option<u64>,
    /// `ETag` fort de la première réponse : la reprise l'exige (`If-Range`),
    /// pour ne jamais coudre ensemble deux versions du fichier.
    version: Option<String>,
}

enum Coupure {
    Passagere(Error),
    Definitive(Error),
}

impl From<std::io::Error> for Coupure {
    fn from(e: std::io::Error) -> Self {
        Coupure::Definitive(e.into())
    }
}

/// Une requête, de l'octet où l'on en est jusqu'à la fin ou à la coupure.
fn troncon(
    agent: &ureq::Agent,
    url: &str,
    jeton: Option<&str>,
    fichier: &mut File,
    etat: &mut Recu,
    avancer: &mut impl FnMut(u64, Option<u64>),
) -> std::result::Result<(), Coupure> {
    let mut requete = agent.get(url);
    if let Some(j) = jeton {
        requete = requete.header("Authorization", format!("Bearer {j}"));
    }
    if let (true, Some(version)) = (etat.octets > 0, &etat.version) {
        requete = requete
            .header("Range", format!("bytes={}-", etat.octets))
            .header("If-Range", version);
    }
    let r = requete.call().map_err(|e| match e {
        ureq::Error::StatusCode(401 | 403) => Coupure::Definitive(Error::AccesRefuse(format!(
            "téléchargement {url} : accès refusé — conditions d'usage non acceptées sur Hugging Face, ou jeton absent ou invalide"
        ))),
        ureq::Error::StatusCode(c) if c < 500 && c != 408 && c != 429 => {
            Coupure::Definitive(Error::Reseau(format!("téléchargement {url} : {e}")))
        }
        e => Coupure::Passagere(Error::Reseau(format!("téléchargement {url} : {e}"))),
    })?;

    let entete = |nom| r.headers().get(nom).and_then(|v| v.to_str().ok());
    let debut_attendu = format!("bytes {}-", etat.octets);
    let suite = r.status() == 206
        && entete(ureq::http::header::CONTENT_RANGE).is_some_and(|v| v.starts_with(&debut_attendu));
    if !suite {
        // Première requête, ou serveur qui renvoie tout : on repart du début.
        fichier.set_len(0)?;
        fichier.seek(SeekFrom::Start(0))?;
        *etat = Recu {
            octets: 0,
            total: entete(ureq::http::header::CONTENT_LENGTH).and_then(|v| v.parse().ok()),
            version: entete(ureq::http::header::ETAG)
                .filter(|v| !v.starts_with("W/"))
                .map(str::to_string),
        };
    }

    // La lecture vit dans son fil : ureq ne sait borner que la durée totale du
    // corps, pas le silence entre deux paquets. Le canal, lui, le sait.
    let (tx, rx) = mpsc::sync_channel::<std::io::Result<Vec<u8>>>(2);
    std::thread::spawn(move || {
        let mut lecteur = r.into_body().into_reader();
        loop {
            let mut lot = vec![0u8; TAILLE_LOT_TELECHARGEMENT];
            let lu = lecteur.read(&mut lot).map(|n| {
                lot.truncate(n);
                lot
            });
            let fini = !matches!(&lu, Ok(l) if !l.is_empty());
            if tx.send(lu).is_err() || fini {
                break;
            }
        }
    });
    let coupe = |raison: String| {
        Coupure::Passagere(Error::Reseau(format!("téléchargement {url} : {raison}")))
    };
    loop {
        let lot = match rx.recv_timeout(SILENCE_MAX) {
            Ok(Ok(lot)) => lot,
            Ok(Err(e)) => return Err(coupe(e.to_string())),
            Err(_) => return Err(coupe("plus rien reçu".into())),
        };
        if lot.is_empty() {
            return match etat.total {
                Some(total) if etat.octets < total => Err(coupe(format!(
                    "interrompu, {} octets sur {total}",
                    etat.octets
                ))),
                _ => Ok(()),
            };
        }
        fichier.write_all(&lot)?;
        etat.octets += lot.len() as u64;
        avancer(etat.octets, etat.total);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// Un serveur qui rend `reponses` l'une après l'autre ; rend les requêtes
    /// reçues.
    fn serveur(reponses: Vec<String>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let ecoute = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/f", ecoute.local_addr().unwrap());
        let fil = std::thread::spawn(move || {
            reponses
                .into_iter()
                .map(|r| {
                    let (mut flux, _) = ecoute.accept().unwrap();
                    let mut requete = [0u8; 2048];
                    let n = flux.read(&mut requete).unwrap();
                    flux.write_all(r.as_bytes()).unwrap();
                    String::from_utf8_lossy(&requete[..n]).to_lowercase()
                })
                .collect()
        });
        (url, fil)
    }

    fn dest(nom: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("rusty-music-dl-{}-{nom}", std::process::id()))
    }

    const COUPEE: &str =
        "HTTP/1.1 200 OK\r\nContent-Length: 10\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n01234";

    #[test]
    fn une_coupure_est_reprise_ou_elle_sest_produite() {
        let (url, fil) = serveur(vec![
            COUPEE.into(),
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 5-9/10\r\nContent-Length: 5\r\nConnection: close\r\n\r\n56789".into(),
        ]);
        let f = dest("reprise");
        let mut dernier = (0, None);
        telecharger_avec_avancement(&agent(), &url, &f, |v, t| dernier = (v, t)).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"0123456789");
        assert_eq!(dernier, (10, Some(10)));
        let requetes = fil.join().unwrap();
        assert!(requetes[1].contains("range: bytes=5-"), "{}", requetes[1]);
        assert!(requetes[1].contains("if-range: \"v1\""), "{}", requetes[1]);
        let _ = std::fs::remove_file(f);
    }

    /// Le fichier a changé chez la source, ou le serveur ne sait pas reprendre :
    /// il renvoie tout, et rien de l'ancien morceau ne doit rester.
    #[test]
    fn une_reponse_entiere_repart_du_debut() {
        let (url, _fil) = serveur(vec![
            COUPEE.into(),
            "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nabcd".into(),
        ]);
        let f = dest("entiere");
        telecharger(&agent(), &url, &f).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"abcd");
        let _ = std::fs::remove_file(f);
    }

    #[test]
    fn un_serveur_qui_ne_livre_jamais_la_fin_est_abandonne() {
        let (url, _fil) = serveur(vec![COUPEE.into(); 1 + REPRISES_VAINES as usize]);
        let f = dest("abandon");
        assert!(telecharger(&agent(), &url, &f).is_err());
        let _ = std::fs::remove_file(f);
    }
}
