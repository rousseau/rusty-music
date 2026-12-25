// SPDX-License-Identifier: GPL-3.0-or-later
//! Genres MusicBrainz : le client, et rien d'autre.
//!
//! Ce module parle au réseau et rend des données ; il n'écrit pas en base et
//! ne décide de rien. La passe qui l'emploie est dans [`crate::enrichir`].
//!
//! **Pourquoi une source de genres de plus.** Les fichiers en portent déjà un,
//! sur 90 % des morceaux — mais saisi à la main, à l'échelle de l'album, et
//! grossier : « Rock » couvre 40 % de la bibliothèque de test, et
//! « Children's » y nommait la famille de Regina Spektor et Nina Simone.
//! Mesuré sur la même bibliothèque, MusicBrainz améliore neuf familles sur
//! douze (`experiments/musicbrainz-genres/`).
//!
//! **Deux conditions d'accès, pas deux recommandations.** MusicBrainz exige un
//! agent qui identifie l'application et donne un contact, et limite à une
//! requête par seconde. Sans agent on est refusé ; en allant plus vite on
//! récolte des 503. Les deux sont tenues ici, dans le client, pour qu'aucun
//! appelant n'ait à y penser.

use std::time::Duration;

use serde_json::Value;

use rusty_music_core::error::Result;
use rusty_music_core::http::ClientCadence;
use rusty_music_core::texte::sans_accent;

pub use rusty_music_core::db::Relation;
pub use rusty_music_core::texte::normaliser_titre;

/// Un genre et le nombre de votes qui l'appuient.
///
/// MusicBrainz est contributif : le vote sépare le consensus de l'accident.
/// Un unique `amapiano` posé sur Yann Tiersen suffisait à nommer une famille
/// entière de piano néoclassique.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Genre {
    pub nom: String,
    pub votes: i64,
}

/// Un album au sens de MusicBrainz — un *release-group*, c'est-à-dire l'œuvre
/// indépendamment de ses rééditions, remasters et pressages.
#[derive(Debug, Clone)]
pub struct Album {
    pub mbid: String,
    pub titre: String,
    pub genres: Vec<Genre>,
    /// `first-release-date` : la première parution du release-group, tous
    /// pressages confondus. Souvent partielle (« 2026 », « 2026-08 »), parfois
    /// absente. Sert au mode Découvrir à ne garder que les sorties récentes.
    pub date_sortie: Option<String>,
    /// `primary-type` : Album, EP, Single, Broadcast, Other.
    pub type_primaire: Option<String>,
    /// `secondary-types` : Compilation, Live, Remix, Soundtrack…
    pub types_secondaires: Vec<String>,
}

/// Délai minimal entre deux requêtes. Une seconde est la limite annoncée ;
/// la marge évite de la frôler quand l'horloge et le réseau se décalent.
const CADENCE: Duration = Duration::from_millis(1_100);

/// Nombre de release-groups par page. 100 est le maximum accepté ; la plupart
/// des artistes tiennent en une seule requête.
const PAR_PAGE: usize = 100;

/// Plafond de pages parcourues pour un artiste. Un vrai groupe tient largement
/// en dessous — même Frank Zappa n'a pas 600 albums. Au-delà, c'est un artiste
/// spécial de MusicBrainz (« Various Artists », crédité sur des dizaines de
/// milliers de compilations) : sans ce plafond, une passe s'y enlise pour des
/// heures, une requête par seconde.
const MAX_PAGES: usize = 6;

/// Plafond de pages pour les enregistrements d'une œuvre : un standard de jazz
/// en a des milliers. Au-delà, il manque des versions au titre différent ; les
/// morceaux de même titre, eux, sont interrogés un par un.
const MAX_PAGES_OEUVRE: usize = 3;

/// Client MusicBrainz, cadencé.
///
/// Un seul suffit pour tout le processus : c'est lui qui porte l'horloge du
/// débit. En créer deux reviendrait à doubler la cadence sans le vouloir.
pub struct Client {
    http: ClientCadence,
}

impl Client {
    /// `contact` est l'adresse que MusicBrainz pourra joindre en cas d'abus.
    /// Elle part dans l'en-tête `User-Agent`, comme leur documentation l'exige.
    pub fn new(contact: &str) -> Self {
        Self {
            http: ClientCadence::presente(
                &format!("( {contact} )"),
                Duration::from_secs(30),
                CADENCE,
            ),
        }
    }

    /// Une requête, réessayée sur échec temporaire.
    ///
    /// `404` est une réponse, pas une panne : l'identifiant est inconnu, on
    /// rend `None` et on n'y revient pas. `503` est le signal de débit de
    /// MusicBrainz — on patiente en doublant l'attente, comme toute autre
    /// panne temporaire (voir [`rusty_music_core::http::ClientCadence`]).
    fn json(&self, url: &str) -> Result<Option<Value>> {
        self.http.get_json(url, "ws/2")
    }

    /// Les genres d'un artiste, du plus voté au moins voté.
    ///
    /// Une liste vide est une réponse valable : beaucoup d'artistes n'ont
    /// aucun genre chez MusicBrainz — les chanteurs bretons de la
    /// bibliothèque de test, par exemple. C'est à l'appelant de retomber sur
    /// le tag du fichier.
    pub fn genres_artiste(&self, mbid: &str) -> Result<Vec<Genre>> {
        let url = format!("https://musicbrainz.org/ws/2/artist/{mbid}?inc=genres&fmt=json");
        Ok(self.json(&url)?.map(|v| genres_de(&v)).unwrap_or_default())
    }

    /// Tous les albums d'un artiste, **avec leurs genres, en une requête**.
    ///
    /// C'est le point qui rend l'échelon album abordable. Interroger chaque
    /// album séparément demanderait deux requêtes par disque — l'enregistrement
    /// pour retrouver son release-group, puis le release-group pour ses
    /// genres — soit plus de quatre mille appels sur la bibliothèque de test.
    /// Le parcours par artiste en demande un peu moins de deux mille, et rend
    /// au passage les titres, dont on a besoin puisque nos fichiers ne portent
    /// pas d'identifiant d'album.
    pub fn albums_artiste(&self, mbid: &str) -> Result<Vec<Album>> {
        let mut albums = Vec::new();
        let mut depuis = 0usize;
        loop {
            let url = format!(
                "https://musicbrainz.org/ws/2/release-group?artist={mbid}\
                 &inc=genres&limit={PAR_PAGE}&offset={depuis}&fmt=json"
            );
            let Some(v) = self.json(&url)? else {
                return Ok(albums);
            };
            let page = v["release-groups"].as_array().cloned().unwrap_or_default();
            let recus = page.len();
            for rg in page {
                let (Some(mbid), Some(titre)) = (rg["id"].as_str(), rg["title"].as_str()) else {
                    continue;
                };
                albums.push(Album {
                    mbid: mbid.to_string(),
                    titre: titre.to_string(),
                    genres: genres_de(&rg),
                    date_sortie: rg["first-release-date"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    type_primaire: rg["primary-type"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    types_secondaires: rg["secondary-types"]
                        .as_array()
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default(),
                });
            }
            let total = v["release-group-count"].as_u64().unwrap_or(0) as usize;
            depuis += recus;
            // `recus == 0` protège du cas où le compte annoncé dépasse ce que
            // l'API rend réellement : sans lui, la boucle tournerait sans fin.
            if depuis >= total || recus == 0 {
                return Ok(albums);
            }
            if depuis >= MAX_PAGES * PAR_PAGE {
                tracing::warn!(
                    %mbid, total,
                    "discographie tronquée à {} albums — artiste spécial ?",
                    MAX_PAGES * PAR_PAGE
                );
                return Ok(albums);
            }
        }
    }

    /// Les artistes reliés à celui-ci — membre de, collaborateur,
    /// fondateur… Mode Découvrir.
    ///
    /// Une liste vide est une réponse valable, comme pour les genres : la
    /// plupart des artistes n'ont aucune relation cataloguée.
    pub fn relations_artiste(&self, mbid: &str) -> Result<Vec<Relation>> {
        let url = format!("https://musicbrainz.org/ws/2/artist/{mbid}?inc=artist-rels&fmt=json");
        Ok(self
            .json(&url)?
            .map(|v| relations_de(&v))
            .unwrap_or_default())
    }

    /// Les œuvres (*works*) que joue un enregistrement : ce qui relie une
    /// chanson à ses reprises. Vide si MusicBrainz n'en a pas noté.
    pub fn oeuvres_enregistrement(&self, mbid: &str) -> Result<Vec<String>> {
        let url = format!("https://musicbrainz.org/ws/2/recording/{mbid}?inc=work-rels&fmt=json");
        Ok(self.json(&url)?.map(|v| oeuvres_de(&v)).unwrap_or_default())
    }

    /// Les enregistrements d'une œuvre, dans la limite de
    /// [`MAX_PAGES_OEUVRE`] pages.
    pub fn enregistrements_oeuvre(&self, oeuvre: &str) -> Result<Vec<String>> {
        let mut ids = Vec::new();
        for page in 0..MAX_PAGES_OEUVRE {
            let url = format!(
                "https://musicbrainz.org/ws/2/recording?work={oeuvre}\
                 &limit={PAR_PAGE}&offset={}&fmt=json",
                page * PAR_PAGE
            );
            let Some(v) = self.json(&url)? else { break };
            let recus = v["recordings"].as_array().map_or(0, Vec::len);
            ids.extend(
                v["recordings"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|r| r["id"].as_str().map(str::to_string)),
            );
            if recus < PAR_PAGE {
                break;
            }
        }
        Ok(ids)
    }

    /// L'identifiant Discogs de l'édition (release) `mbid`, retrouvé par la
    /// relation d'URL que MusicBrainz porte vers Discogs — **jamais une
    /// recherche par nom**. `None` aussi bien pour une édition sans relation
    /// Discogs cataloguée que pour un MBID inconnu ; à l'appelant de marquer
    /// l'édition comme vérifiée dans les deux cas.
    pub fn discogs_release_id(&self, mbid: &str) -> Result<Option<u64>> {
        let url = format!("https://musicbrainz.org/ws/2/release/{mbid}?inc=url-rels&fmt=json");
        Ok(self
            .json(&url)?
            .and_then(|v| discogs_url_de(&v))
            .and_then(|u| discogs_id_depuis_url(&u)))
    }

    /// Les éditions (releases) d'un album, par titre et artiste, classées pour
    /// un album local de `pistes_locales` pistes
    /// ([`crate::editions::editions_de_recherche`]). Une requête : seuls le titre
    /// et l'artiste partent sur le réseau.
    pub fn chercher_editions(
        &self,
        titre: &str,
        artiste: &str,
        pistes_locales: u32,
    ) -> Result<Vec<crate::editions::EditionProposee>> {
        // Guillemets retirés : ils fermeraient la phrase de la requête Lucene.
        let propre = |s: &str| s.replace('"', " ");
        let mut requete = format!("release:\"{}\"", propre(titre));
        if !artiste.trim().is_empty() {
            requete.push_str(&format!(" AND artist:\"{}\"", propre(artiste)));
        }
        let v = self.http.get_json_requete(
            "https://musicbrainz.org/ws/2/release",
            &[("query", &requete), ("limit", "15"), ("fmt", "json")],
            "ws/2",
        )?;
        Ok(
            v.map(|v| crate::editions::editions_de_recherche(&v, pistes_locales))
                .unwrap_or_default(),
        )
    }

    /// Une édition et ses pistes (durées, enregistrements, artistes crédités).
    /// `None` pour un identifiant inconnu.
    pub fn edition(&self, id: &str) -> Result<Option<crate::editions::EditionDetaillee>> {
        let url = format!(
            "https://musicbrainz.org/ws/2/release/{id}?inc=recordings+artist-credits+release-groups&fmt=json"
        );
        Ok(self
            .json(&url)?
            .and_then(|v| crate::editions::edition_detaillee(&v)))
    }
}

/// Les œuvres d'une réponse `work-rels`, chacune une fois.
fn oeuvres_de(v: &Value) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for r in v["relations"].as_array().into_iter().flatten() {
        if r["target-type"].as_str() != Some("work") {
            continue;
        }
        if let Some(id) = r["work"]["id"].as_str() {
            if !ids.iter().any(|x| x == id) {
                ids.push(id.to_string());
            }
        }
    }
    ids
}

/// Extrait l'URL Discogs d'une réponse `url-rels`, si elle en porte une.
///
/// `target-type` filtre les relations qui ne visent pas une URL —
/// `inc=url-rels` ne devrait rendre que ça, même défense qu'ailleurs contre un
/// champ manquant ou inattendu.
fn discogs_url_de(v: &Value) -> Option<String> {
    v["relations"].as_array()?.iter().find_map(|r| {
        (r["target-type"].as_str() == Some("url") && r["type"].as_str() == Some("discogs"))
            .then(|| r["url"]["resource"].as_str())
            .flatten()
            .map(str::to_string)
    })
}

/// L'identifiant numérique d'une URL d'édition Discogs
/// (`https://www.discogs.com/release/249504-...` → `249504`) — c'est aussi la
/// clé des dumps mensuels CC0.
fn discogs_id_depuis_url(url: &str) -> Option<u64> {
    let apres = url.split("/release/").nth(1)?;
    let chiffres: String = apres.chars().take_while(|c| c.is_ascii_digit()).collect();
    chiffres.parse().ok()
}

/// Extrait les relations vers d'autres artistes d'une réponse `artist-rels`.
///
/// `target-type` filtre les entités non-artiste : `inc=artist-rels` ne
/// devrait rendre que ça, mais un champ manquant ou inattendu ne doit pas
/// produire une ligne à moitié vide plutôt que d'être sauté.
fn relations_de(v: &Value) -> Vec<Relation> {
    v["relations"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|r| r["target-type"].as_str() == Some("artist"))
                .filter_map(|r| {
                    let dst_mbid = r["artist"]["id"].as_str()?.to_string();
                    let dst_name = r["artist"]["name"].as_str()?.to_string();
                    let base = r["type"].as_str()?;
                    // Un attribut (« guitar », « vocal »…) précise le type
                    // générique : « instrumental supporting musician » seul
                    // ne dit pas sur quoi.
                    let attributs: Vec<&str> = r["attributes"]
                        .as_array()
                        .map(|a| a.iter().filter_map(Value::as_str).collect())
                        .unwrap_or_default();
                    let relation = if attributs.is_empty() {
                        base.to_string()
                    } else {
                        format!("{base} ({})", attributs.join(", "))
                    };
                    Some(Relation {
                        dst_mbid,
                        dst_name,
                        relation,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Extrait et classe les genres d'une entité MusicBrainz quelconque.
fn genres_de(v: &Value) -> Vec<Genre> {
    let mut g: Vec<Genre> = v["genres"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| {
                    Some(Genre {
                        nom: x["name"].as_str()?.to_string(),
                        votes: x["count"].as_i64().unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    g.sort_by(|a, b| b.votes.cmp(&a.votes).then_with(|| a.nom.cmp(&b.nom)));
    g
}

/// Réduit un nom d'artiste à ce qui permet de le reconnaître d'une source à
/// l'autre : minuscules, sans accent ni ponctuation, et sans le crédit
/// secondaire d'un « X feat. Y ». Sert au rapprochement Deezer, qui se fait
/// par recherche « artiste + titre » faute de MBID.
pub fn cle_artiste(nom: &str) -> String {
    let bas = nom.to_lowercase();
    let mut s = bas.as_str();
    for coupe in [
        " feat.",
        " feat ",
        " ft.",
        " ft ",
        " featuring ",
        " & ",
        " and ",
        " x ",
        " vs ",
        " vs.",
    ] {
        if let Some(i) = s.find(coupe) {
            s = &s[..i];
        }
    }
    s.chars()
        .filter_map(|c| {
            let c = sans_accent(c);
            c.is_alphanumeric().then_some(c)
        })
        .collect()
}

/// Complète une date MusicBrainz partielle en `YYYY-MM-DD`.
///
/// `first-release-date` vaut « 2026 », « 2026-08 » ou « 2026-08-15 » — parfois
/// rien. Complétée au premier jour du mois ou de l'année, elle se compare et se
/// trie comme une chaîne, sans dépendre d'un calendrier : c'est tout ce dont le
/// filtre de fenêtre du mode Découvrir a besoin. Rend `None` si l'entrée n'a
/// pas au moins une année de quatre chiffres.
pub fn completer_date(brute: &str) -> Option<String> {
    let mut parts = brute.trim().splitn(3, '-');
    let annee = parts.next()?;
    if annee.len() != 4 || !annee.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mois = parts.next().filter(|m| m.len() == 2).unwrap_or("01");
    let jour = parts.next().filter(|j| j.len() == 2).unwrap_or("01");
    Some(format!("{annee}-{mois}-{jour}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Les titres à rapprocher viennent de deux sources qui ne s'accordent ni
    /// sur la casse, ni sur les accents, ni sur les mentions d'édition.
    #[test]
    fn les_titres_se_rapprochent_malgre_leurs_variantes() {
        let meme = |a: &str, b: &str| {
            assert_eq!(
                normaliser_titre(a),
                normaliser_titre(b),
                "« {a} » et « {b} » devraient se rapprocher"
            );
        };
        meme("In Utero (super deluxe)", "In Utero");
        meme("Songs of Freedom", "Songs Of Freedom");
        meme("Ride the Lightning [remastered]", "Ride the Lightning");
        meme("Album (deluxe) [remaster]", "Album");
        meme("L'Odyssée du réel", "L'Odyssee du reel");
        meme("Été 67", "ete67");

        // Et deux disques différents doivent le rester.
        assert_ne!(normaliser_titre("Kid A"), normaliser_titre("Amnesiac"));
        // Une parenthèse qui porte tout le titre n'est pas une mention
        // d'édition : la retirer ne laisserait rien.
        assert_eq!(normaliser_titre("(What's the Story) Morning Glory?"), {
            let s = normaliser_titre("(What's the Story) Morning Glory?");
            assert!(!s.is_empty(), "titre vidé par la normalisation");
            s
        });
    }

    #[test]
    fn les_oeuvres_sortent_des_relations_une_fois_chacune() {
        let v: Value = serde_json::from_str(
            r#"{"id":"r","relations":[
                {"target-type":"work","type":"performance","attributes":["cover"],
                 "work":{"id":"w1","title":"A"}},
                {"target-type":"work","type":"performance","attributes":[],
                 "work":{"id":"w1","title":"A"}},
                {"target-type":"artist","type":"producer","artist":{"id":"a"}},
                {"target-type":"work","type":"performance","work":{"id":"w2","title":"B"}}]}"#,
        )
        .expect("JSON de test");
        assert_eq!(oeuvres_de(&v), ["w1", "w2"]);
        assert!(oeuvres_de(&serde_json::json!({"id": "r"})).is_empty());
    }

    #[test]
    fn les_genres_sortent_du_plus_vote_au_moins_vote() {
        let v: Value = serde_json::from_str(
            r#"{"genres":[{"name":"rock","count":3},{"name":"ska","count":9},
                          {"name":"reggae","count":9},{"name":"dub","count":1}]}"#,
        )
        .expect("JSON de test");
        let g = genres_de(&v);
        assert_eq!(
            g.iter().map(|x| x.nom.as_str()).collect::<Vec<_>>(),
            // À votes égaux, l'ordre alphabétique : sans ce départage, deux
            // passes sur la même donnée pourraient nommer différemment.
            ["reggae", "ska", "rock", "dub"]
        );
        assert_eq!(g[0].votes, 9);
    }

    #[test]
    fn une_entite_sans_genre_rend_une_liste_vide() {
        let v: Value = serde_json::from_str(r#"{"id":"x","name":"y"}"#).expect("JSON de test");
        assert!(genres_de(&v).is_empty());
    }

    /// Extrait d'une vraie réponse `artist-rels` (Nirvana), gardé en dur —
    /// pas d'accès réseau dans les tests.
    #[test]
    fn relations_de_ne_garde_que_les_artistes_et_ajoute_lattribut() {
        let v: Value = serde_json::from_str(
            r#"{"relations":[
                {"type":"instrumental supporting musician","direction":"backward",
                 "target-type":"artist","attributes":["guitar"],
                 "artist":{"id":"258e917c-4cf0-4a1a-a07d-dacfe6b93398","name":"John Duncan"}},
                {"type":"member of band","direction":"backward","target-type":"artist",
                 "attributes":[],
                 "artist":{"id":"aaaaaaaa-0000-0000-0000-000000000000","name":"Kurt Cobain"}},
                {"type":"publié par","target-type":"label",
                 "label":{"id":"bbbb","name":"Geffen"}}
            ]}"#,
        )
        .expect("JSON de test");
        let r = relations_de(&v);
        assert_eq!(
            r.len(),
            2,
            "la relation vers un label doit être écartée : {r:?}"
        );
        assert_eq!(
            r[0],
            Relation {
                dst_mbid: "258e917c-4cf0-4a1a-a07d-dacfe6b93398".to_string(),
                dst_name: "John Duncan".to_string(),
                relation: "instrumental supporting musician (guitar)".to_string(),
            }
        );
        assert_eq!(
            r[1].relation, "member of band",
            "pas d'attribut, pas de parenthèses"
        );
    }

    #[test]
    fn relations_de_dune_reponse_sans_relations_rend_une_liste_vide() {
        let v: Value = serde_json::from_str(r#"{"id":"x","name":"y"}"#).expect("JSON de test");
        assert!(relations_de(&v).is_empty());
    }

    /// Extrait d'une vraie réponse `url-rels` (une édition), gardé en dur.
    #[test]
    fn discogs_url_de_ne_garde_que_la_relation_discogs() {
        let v: Value = serde_json::from_str(
            r#"{"relations":[
                {"type":"amazon asin","target-type":"url",
                 "url":{"resource":"https://www.amazon.com/dp/B000000"}},
                {"type":"discogs","target-type":"url",
                 "url":{"resource":"https://www.discogs.com/release/249504-Rick-Astley-Never-Gonna-Give-You-Up"}}
            ]}"#,
        )
        .expect("JSON de test");
        assert_eq!(
            discogs_url_de(&v).as_deref(),
            Some("https://www.discogs.com/release/249504-Rick-Astley-Never-Gonna-Give-You-Up")
        );
    }

    #[test]
    fn discogs_url_de_sans_relation_discogs_rend_rien() {
        let v: Value = serde_json::from_str(r#"{"relations":[]}"#).expect("JSON de test");
        assert!(discogs_url_de(&v).is_none());
    }

    #[test]
    fn discogs_id_depuis_url_lit_lentier_avant_le_slug() {
        assert_eq!(
            discogs_id_depuis_url(
                "https://www.discogs.com/release/249504-Rick-Astley-Never-Gonna-Give-You-Up"
            ),
            Some(249504)
        );
        assert_eq!(
            discogs_id_depuis_url("https://www.discogs.com/master/12345"),
            None
        );
        assert_eq!(discogs_id_depuis_url("n'importe quoi"), None);
    }

    #[test]
    fn completer_date_remplit_les_dates_partielles() {
        assert_eq!(completer_date("2026").as_deref(), Some("2026-01-01"));
        assert_eq!(completer_date("2026-08").as_deref(), Some("2026-08-01"));
        assert_eq!(completer_date("2026-08-15").as_deref(), Some("2026-08-15"));
        assert_eq!(
            completer_date(" 2026-08-15 ").as_deref(),
            Some("2026-08-15")
        );
        // Une comparaison de chaînes suffit alors à ordonner deux sorties.
        assert!(completer_date("2026-08-01") > completer_date("2026-07-31"));
    }

    #[test]
    fn completer_date_rejette_ce_qui_na_pas_dannee() {
        assert_eq!(completer_date(""), None);
        assert_eq!(completer_date("????"), None);
        assert_eq!(completer_date("26-08"), None);
    }
}
