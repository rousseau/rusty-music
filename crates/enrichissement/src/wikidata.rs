// SPDX-License-Identifier: GPL-3.0-or-later
//! Wikidata : les influences d'un artiste, dans les deux sens.
//!
//! Comme [`crate::musicbrainz`] et [`crate::theaudiodb`], ce module parle au
//! réseau et rend des données ; il n'écrit pas en base.
//!
//! **Pourquoi Wikidata.** MusicBrainz ne garde pas les influences (ses
//! relations d'artiste disent les groupes, les collaborations, les
//! professeurs, pas « influencé par ») ; Wikidata, si : la propriété
//! [P737](https://www.wikidata.org/wiki/Property:P737), « influencé par »,
//! sourcée dans la plupart des cas. Le sens inverse (« a influencé ») est la
//! même propriété lue depuis l'autre bout.
//!
//! **Résolution exclusivement par MBID**, comme TheAudioDB : l'élément Wikidata
//! de l'artiste est celui qui porte son identifiant MusicBrainz
//! ([P434](https://www.wikidata.org/wiki/Property:P434)). Pas de recherche par
//! nom : un homonyme serait une influence inventée.
//!
//! Une seule requête SPARQL par artiste (`query.wikidata.org`), à la demande
//! — quand on ouvre « Autour » au centre du Parcours — et gardée en mémoire
//! par l'appelant pour la session.

use std::time::Duration;

use serde_json::Value;

use rusty_music_core::error::Result;
use rusty_music_core::http::ClientCadence;

/// Le service SPARQL de Wikidata demande de la retenue : une requête à la
/// fois, et pas plus de quelques-unes par seconde.
const CADENCE: Duration = Duration::from_millis(500);

/// Plafond de lignes : un artiste très cité (les Beatles) en a des centaines ;
/// le Parcours n'en montre qu'une poignée.
const PLAFOND: usize = 120;

/// Le sens d'une influence, vu depuis l'artiste demandé.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum Sens {
    /// L'artiste demandé a été influencé par celui-ci.
    InfluencePar,
    /// L'artiste demandé a influencé celui-ci.
    AInfluence,
}

/// Une influence, telle que Wikidata la rend.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Influence {
    pub sens: Sens,
    /// L'élément Wikidata de l'autre artiste (`Q…`), pour le lien vers sa page.
    pub qid: String,
    /// Son nom, en français si Wikidata l'a, sinon en anglais, sinon le `Q…`.
    pub nom: String,
    /// Son identifiant MusicBrainz, s'il est connu : c'est par lui que
    /// l'interface sait s'il est dans la bibliothèque.
    pub mbid: Option<String>,
}

/// Les influences d'un artiste, et l'élément Wikidata d'où elles viennent (la
/// source à citer). `qid` vide : aucun élément ne porte ce MBID.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Influences {
    pub qid: String,
    pub liste: Vec<Influence>,
}

/// Un lien de la toile : `de` a influencé `vers`, tous deux par leur MBID.
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct LienInfluence {
    pub de: String,
    pub vers: String,
}

/// Artistes par requête de [`Client::toile`] : l'URL d'un GET reste sous les
/// 8 ko que le service accepte (un MBID fait 36 caractères, 39 une fois cité).
const LOT_TOILE: usize = 120;

pub struct Client {
    http: ClientCadence,
}

impl Client {
    /// `contact` part dans l'en-tête `User-Agent`, comme le demande la
    /// politique de Wikimedia pour les robots ; vide, l'adresse du dépôt.
    pub fn new(contact: &str) -> Self {
        let contact = if contact.trim().is_empty() {
            "https://github.com/rousseau/rusty-music".to_string()
        } else {
            contact.trim().to_string()
        };
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .user_agent(format!(
                "rusty-music/{} ( {contact} )",
                env!("CARGO_PKG_VERSION")
            ))
            .timeout_global(Some(Duration::from_secs(20)))
            .build()
            .into();
        Self {
            http: ClientCadence::new(agent, CADENCE),
        }
    }

    /// Les influences de l'artiste `mbid`, dans les deux sens.
    pub fn influences(&self, mbid: &str) -> Result<Influences> {
        if !mbid_sur(mbid) {
            return Ok(Influences::default());
        }
        let url = format!(
            "https://query.wikidata.org/sparql?format=json&query={}",
            encoder(&requete(mbid))
        );
        Ok(self
            .http
            .get_json(&url, "wikidata")?
            .map(|v| influences_de(&v))
            .unwrap_or_default())
    }

    /// La toile : toutes les influences **entre** les artistes `mbids`, en
    /// quelques requêtes (une par lot de [`LOT_TOILE`]) au lieu d'une par
    /// artiste. Un lien n'est gardé que si ses deux bouts sont dans `mbids`.
    pub fn toile(&self, mbids: &[String]) -> Result<Vec<LienInfluence>> {
        let surs: Vec<&String> = mbids.iter().filter(|m| mbid_sur(m)).collect();
        let connus: std::collections::HashSet<&str> = surs.iter().map(|m| m.as_str()).collect();
        let mut liens = Vec::new();
        for lot in surs.chunks(LOT_TOILE) {
            let url = format!(
                "https://query.wikidata.org/sparql?format=json&query={}",
                encoder(&requete_toile(lot))
            );
            if let Some(v) = self.http.get_json(&url, "wikidata")? {
                for l in liens_de(&v) {
                    if connus.contains(l.de.as_str())
                        && connus.contains(l.vers.as_str())
                        && l.de != l.vers
                        && !liens.contains(&l)
                    {
                        liens.push(l);
                    }
                }
            }
        }
        Ok(liens)
    }
}

/// Un MBID n'a que des chiffres hexadécimaux et des tirets : on refuse le
/// reste plutôt que de l'injecter dans une requête.
fn mbid_sur(mbid: &str) -> bool {
    !mbid.is_empty() && mbid.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// « Qui, parmi ce lot, a été influencé par un artiste qui a un MBID ? »
fn requete_toile(lot: &[&String]) -> String {
    let valeurs: Vec<String> = lot.iter().map(|m| format!("\"{m}\"")).collect();
    format!(
        r#"SELECT ?vers ?de WHERE {{
  VALUES ?vers {{ {} }}
  ?artiste wdt:P434 ?vers .
  ?artiste wdt:P737 ?autre .
  ?autre wdt:P434 ?de .
}}"#,
        valeurs.join(" ")
    )
}

/// Les liens d'une réponse de [`requete_toile`].
pub fn liens_de(v: &Value) -> Vec<LienInfluence> {
    let lignes = v["results"]["bindings"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    lignes
        .iter()
        .filter_map(|l| {
            Some(LienInfluence {
                de: l["de"]["value"].as_str()?.to_string(),
                vers: l["vers"]["value"].as_str()?.to_string(),
            })
        })
        .collect()
}

fn requete(mbid: &str) -> String {
    format!(
        r#"SELECT ?artiste ?sens ?autre ?autreLabel ?mb WHERE {{
  ?artiste wdt:P434 "{mbid}" .
  {{ ?artiste wdt:P737 ?autre . BIND("par" AS ?sens) }}
  UNION
  {{ ?autre wdt:P737 ?artiste . BIND("sur" AS ?sens) }}
  OPTIONAL {{ ?autre wdt:P434 ?mb . }}
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "fr,en". }}
}} LIMIT {PLAFOND}"#
    )
}

/// Encodage d'URL minimal (RFC 3986, caractères non réservés gardés).
fn encoder(s: &str) -> String {
    let mut o = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                o.push(b as char)
            }
            _ => o.push_str(&format!("%{b:02X}")),
        }
    }
    o
}

/// Le `Q…` au bout d'une URI d'entité (`http://www.wikidata.org/entity/Q1299`).
fn qid(uri: &str) -> Option<String> {
    let q = uri.rsplit('/').next()?;
    (q.starts_with('Q') && q.len() > 1 && q[1..].chars().all(|c| c.is_ascii_digit()))
        .then(|| q.to_string())
}

/// Les influences d'une réponse SPARQL (`application/sparql-results+json`).
///
/// Une ligne par (sens, autre artiste, MBID) : un artiste qui a deux MBID
/// (rare, mais Wikidata le permet) donne deux lignes, gardées en une seule.
pub fn influences_de(v: &Value) -> Influences {
    let lignes = v["results"]["bindings"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut out = Influences::default();
    for l in &lignes {
        let texte = |k: &str| l[k]["value"].as_str().map(str::to_string);
        if out.qid.is_empty() {
            if let Some(q) = texte("artiste").as_deref().and_then(qid) {
                out.qid = q;
            }
        }
        let sens = match texte("sens").as_deref() {
            Some("par") => Sens::InfluencePar,
            Some("sur") => Sens::AInfluence,
            _ => continue,
        };
        let Some(autre) = texte("autre").as_deref().and_then(qid) else {
            continue;
        };
        if out.liste.iter().any(|i| i.sens == sens && i.qid == autre) {
            continue;
        }
        // Sans libellé ni en français ni en anglais, le service rend le `Q…`
        // lui-même : on le garde, c'est encore une donnée vraie.
        let nom = texte("autreLabel").unwrap_or_else(|| autre.clone());
        out.liste.push(Influence {
            sens,
            qid: autre,
            nom,
            mbid: texte("mb"),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ligne(sens: &str, autre: &str, nom: Option<&str>, mb: Option<&str>) -> Value {
        let mut l = json!({
            "artiste": { "type": "uri", "value": "http://www.wikidata.org/entity/Q1299" },
            "sens": { "type": "literal", "value": sens },
            "autre": { "type": "uri", "value": format!("http://www.wikidata.org/entity/{autre}") },
        });
        if let Some(n) = nom {
            l["autreLabel"] = json!({ "type": "literal", "value": n, "xml:lang": "fr" });
        }
        if let Some(m) = mb {
            l["mb"] = json!({ "type": "literal", "value": m });
        }
        l
    }

    #[test]
    fn les_deux_sens_et_l_element_source() {
        let v = json!({ "results": { "bindings": [
            ligne("par", "Q5582", Some("Chuck Berry"), Some("8d0f6ae5-8bf7-4f0e-ab4b-2b4c3f0d3e4a")),
            ligne("sur", "Q11036", Some("The Beach Boys"), None),
        ]}});
        let i = influences_de(&v);
        assert_eq!(i.qid, "Q1299");
        assert_eq!(i.liste.len(), 2);
        assert_eq!(i.liste[0].sens, Sens::InfluencePar);
        assert_eq!(i.liste[0].nom, "Chuck Berry");
        assert!(i.liste[0].mbid.is_some());
        assert_eq!(i.liste[1].sens, Sens::AInfluence);
        assert_eq!(i.liste[1].mbid, None);
    }

    #[test]
    fn un_artiste_a_deux_mbid_ne_compte_qu_une_fois() {
        let v = json!({ "results": { "bindings": [
            ligne("par", "Q5582", Some("Chuck Berry"), Some("a")),
            ligne("par", "Q5582", Some("Chuck Berry"), Some("b")),
        ]}});
        assert_eq!(influences_de(&v).liste.len(), 1);
    }

    #[test]
    fn sans_libelle_le_qid_et_sans_reponse_rien() {
        let v = json!({ "results": { "bindings": [ligne("sur", "Q42", None, None)] }});
        assert_eq!(influences_de(&v).liste[0].nom, "Q42");
        assert_eq!(influences_de(&json!({})), Influences::default());
    }

    #[test]
    fn un_mbid_douteux_n_est_pas_injecte() {
        let c = Client::new("");
        let i = c.influences("\" } . ?x ?y ?z . {").unwrap();
        assert_eq!(i, Influences::default());
    }

    #[test]
    fn la_toile_lit_les_liens_et_ecarte_les_mbid_douteux() {
        let v = json!({ "results": { "bindings": [
            { "vers": { "value": "a" }, "de": { "value": "b" } },
            { "vers": { "value": "a" } },
        ]}});
        assert_eq!(
            liens_de(&v),
            vec![LienInfluence {
                de: "b".into(),
                vers: "a".into()
            }]
        );
        // Rien de sûr à demander : aucune requête ne part.
        let c = Client::new("");
        assert!(c.toile(&["\" } . {".to_string()]).unwrap().is_empty());
        let a = "a74b1b7f-71a5-4011-9441-d0b5e4122711".to_string();
        assert!(requete_toile(&[&a]).contains(&format!("\"{a}\"")));
    }

    /// En direct (réseau) : `cargo test -p rusty-music-enrichissement -- --ignored wikidata`.
    #[test]
    #[ignore]
    fn en_direct_radiohead() {
        let i = Client::new("")
            .influences("a74b1b7f-71a5-4011-9441-d0b5e4122711")
            .unwrap();
        assert!(!i.qid.is_empty());
        assert!(i
            .liste
            .iter()
            .any(|x| x.sens == Sens::InfluencePar && x.nom == "Pink Floyd"));
        assert!(i.liste.iter().any(|x| x.sens == Sens::AInfluence));
    }

    #[test]
    fn la_requete_est_encodee() {
        assert_eq!(encoder("a b\"é"), "a%20b%22%C3%A9");
        assert!(requete("abc-123").contains("wdt:P434 \"abc-123\""));
    }
}
