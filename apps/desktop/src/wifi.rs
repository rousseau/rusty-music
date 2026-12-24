// SPDX-License-Identifier: GPL-3.0-or-later
//! Le serveur Wi-Fi du compagnon iOS (étape 4B de `docs/plan-ios-compagnon.md`) :
//! le passage de la lecture dans les deux sens, sans câble (option B), et la
//! valise par différence. Le protocole et le client de l'iPhone vivent dans
//! `rusty_music_valise::appairage`.
//!
//! Il écoute tant que l'app est ouverte, dès qu'un iPhone a été appairé — au
//! câble, par [`appairer`], appelé après un envoi de valise ou un passage par
//! `devicectl`. « Oublier l'iPhone » ([`oublier_iphone`]) efface le jeton et
//! l'arrête. Chaque pas est confirmé par l'autre côté, comme dans le
//! `handoff.ts` de Disc Player (<https://github.com/eudj1n/snowsky-disc-player>,
//! licence MIT, © eudj1n) : le Mac ne se tait qu'à l'accusé de l'iPhone, et
//! l'iPhone qu'à celui du Mac.
//!
//! Il sert aussi la **bibliothèque distante** (`docs/plan-ios-compagnon.md`) :
//! un catalogue de toute la bibliothèque, préparé à la première demande et
//! chaque fois que la bibliothèque a changé, puis les morceaux un par un.

use std::io::Read;

use rusty_music_valise::appairage::{
    self, route, Accuse, Appairage, Bonjour, Catalogue, DemandeFichier, DemandeMorceau,
    EnvoiValise, JournalVerse, Recu, ValiseRecue,
};
use rusty_music_valise::passage::Passage;
use rusty_music_valise::selections::{self, DemandeEsprit, Esprit, Selections};
use rusty_music_valise::valise::{self, Journal, JournalValise, Rapport, Selection};

use super::*;

/// Un passage que l'iPhone n'est pas venu prendre ne vaut plus grand-chose
/// après une demi-heure : la lecture du Mac a continué.
const ATTENTE_MAX: Duration = Duration::from_secs(30 * 60);

/// Un passage tient en quelques kilo-octets, un journal d'écoutes en quelques
/// centaines ; au-delà, on ne lit pas.
const CORPS_MAX: u64 = 8 << 20;

#[derive(Default)]
pub(crate) struct EtatWifi {
    appairage: Option<Appairage>,
    /// Le serveur en marche : `unblock` l'arrête.
    serveur: Option<Arc<tiny_http::Server>>,
    erreur: Option<String>,
    /// Le passage Mac → iPhone que l'iPhone n'a pas encore pris.
    en_attente: Option<(Passage, Instant)>,
    /// La valise prête pour le Wi-Fi, que l'iPhone n'a pas encore prise.
    valise: Option<ValisePrete>,
    /// Ce qui s'est passé en dernier, pour le bloc iPhone de Valise.
    dernier: Option<String>,
    /// Le catalogue de la bibliothèque distante, s'il a été préparé.
    catalogue: Option<CataloguePret>,
    /// Un catalogue se prépare sur son fil.
    catalogue_en_cours: bool,
}

/// Un catalogue préparé ([`valise::preparer_catalogue`]) dans `dossier`.
#[derive(serde::Serialize, serde::Deserialize)]
struct CataloguePret {
    catalogue: Catalogue,
    dossier: PathBuf,
}

/// Une valise préparée sans son audio ([`valise::preparer`]) : la base, les
/// pochettes et le manifeste dans `dossier`, l'audio servi depuis la
/// bibliothèque.
struct ValisePrete {
    envoi: EnvoiValise,
    dossier: PathBuf,
}

/// Où vit la valise prête, avec `envoi.json` qui la décrit : elle survit à un
/// redémarrage du Mac.
fn dossier_envoi(etat: &Etat) -> PathBuf {
    etat.db
        .parent()
        .map_or_else(std::env::temp_dir, Path::to_path_buf)
        .join("valise-wifi")
}

/// Où vit le catalogue, avec `catalogue.json` qui le décrit.
fn dossier_catalogue(etat: &Etat) -> PathBuf {
    etat.db
        .parent()
        .map_or_else(std::env::temp_dir, Path::to_path_buf)
        .join("catalogue-wifi")
}

fn fichier(etat: &Etat) -> PathBuf {
    etat.db
        .parent()
        .map_or_else(std::env::temp_dir, Path::to_path_buf)
        .join(appairage::FICHIER)
}

/// Au lancement : relit l'appairage et écoute s'il y en a un.
pub(crate) fn demarrer(app: &tauri::AppHandle) {
    let etat = app.state::<Etat>();
    if let Ok(a) = Appairage::lire(&fichier(&etat)) {
        ecouter(app, &etat, a);
    }
    let racine = dossier_envoi(&etat);
    if let Some(envoi) = std::fs::read(racine.join("envoi.json"))
        .ok()
        .and_then(|o| serde_json::from_slice::<EnvoiValise>(&o).ok())
    {
        verrou(&etat.wifi).valise = Some(ValisePrete {
            dossier: racine.join(&envoi.nom),
            envoi,
        });
    }
    if let Some(c) = std::fs::read(dossier_catalogue(&etat).join("catalogue.json"))
        .ok()
        .and_then(|o| serde_json::from_slice::<CataloguePret>(&o).ok())
        .filter(|c| c.dossier.join("valise.json").is_file())
    {
        verrou(&etat.wifi).catalogue = Some(c);
    }
}

/// Prépare le catalogue de la bibliothèque sur son fil, dans une connexion à
/// part : une demi-minute sans tenir le verrou de la bibliothèque.
fn preparer_catalogue(app: &tauri::AppHandle, version: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        let etat = app.state::<Etat>();
        let racine = dossier_catalogue(&etat);
        let debut = Instant::now();
        let issue = (|| -> Result<CataloguePret, String> {
            let lib = Library::open(&etat.db).map_err(echec)?;
            let _ = std::fs::remove_dir_all(&racine);
            let dossier = racine.join(&version);
            let rapport =
                valise::preparer_catalogue(&lib, &dossier, |_, _, _| {}).map_err(echec)?;
            let mut annexes = Vec::new();
            lister(&dossier, "", &mut annexes).map_err(echec)?;
            annexes.sort();
            annexes.retain(|a| a != "valise.json");
            annexes.push("valise.json".into());
            let pret = CataloguePret {
                catalogue: Catalogue {
                    version: version.clone(),
                    albums: rapport.albums,
                    pistes: rapport.pistes,
                    annexes,
                },
                dossier,
            };
            std::fs::write(
                racine.join("catalogue.json"),
                serde_json::to_vec(&pret).map_err(echec)?,
            )
            .map_err(echec)?;
            Ok(pret)
        })();
        let mut w = verrou(&etat.wifi);
        w.catalogue_en_cours = false;
        match issue {
            Ok(pret) => {
                tracing::info!(
                    albums = pret.catalogue.albums,
                    pistes = pret.catalogue.pistes,
                    secondes = debut.elapsed().as_secs(),
                    "catalogue de la bibliothèque prêt pour l'iPhone"
                );
                w.catalogue = Some(pret);
            }
            Err(e) => tracing::warn!(erreur = %e, "catalogue impossible"),
        }
    });
}

/// `true` si le serveur écoute : un iPhone est appairé.
pub(crate) fn ecoute(etat: &Etat) -> bool {
    verrou(&etat.wifi).serveur.is_some()
}

/// Prépare `selection` pour le Wi-Fi sous le nom `nom` et la tient à la
/// disposition de l'iPhone, à la place d'une précédente.
pub(crate) fn preparer_valise(
    etat: &Etat,
    lib: &Library,
    selection: &Selection,
    nom: &str,
    progres: impl FnMut(usize, usize, &valise::AlbumValise),
) -> Result<Rapport, String> {
    let racine = dossier_envoi(etat);
    verrou(&etat.wifi).valise = None;
    let _ = std::fs::remove_dir_all(&racine);
    let dossier = racine.join(nom);
    let (rapport, fichiers) = valise::preparer(lib, selection, &dossier, progres).map_err(echec)?;
    let mut annexes = Vec::new();
    lister(&dossier, "", &mut annexes).map_err(echec)?;
    annexes.sort();
    // Le manifeste en dernier : une valise n'existe pour l'app qu'avec lui.
    annexes.retain(|a| a != "valise.json");
    annexes.push("valise.json".into());
    let envoi = EnvoiValise {
        nom: nom.into(),
        cree_le: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64),
        fichiers,
        annexes,
    };
    std::fs::write(
        racine.join("envoi.json"),
        serde_json::to_vec(&envoi).map_err(echec)?,
    )
    .map_err(echec)?;
    verrou(&etat.wifi).valise = Some(ValisePrete { envoi, dossier });
    Ok(rapport)
}

/// Les fichiers sous `dossier`, en chemins relatifs à `/`.
fn lister(dossier: &Path, prefixe: &str, out: &mut Vec<String>) -> std::io::Result<()> {
    for e in std::fs::read_dir(dossier)? {
        let e = e?;
        let nom = format!("{prefixe}{}", e.file_name().to_string_lossy());
        if e.file_type()?.is_dir() {
            lister(&e.path(), &format!("{nom}/"), out)?;
        } else {
            out.push(nom);
        }
    }
    Ok(())
}

/// Une valise partie par le câble rend caduque celle qui attendait le Wi-Fi.
pub(crate) fn retirer_valise(etat: &Etat) {
    if verrou(&etat.wifi).valise.take().is_some() {
        let _ = std::fs::remove_dir_all(dossier_envoi(etat));
    }
}

fn ecouter(app: &tauri::AppHandle, etat: &Etat, a: Appairage) {
    let mut w = verrou(&etat.wifi);
    if let Some(ancien) = w.serveur.take() {
        ancien.unblock();
    }
    match tiny_http::Server::http(("0.0.0.0", a.port)) {
        Ok(serveur) => {
            let serveur = Arc::new(serveur);
            w.serveur = Some(serveur.clone());
            w.erreur = None;
            let app = app.clone();
            // Une requête par fil : un calcul (`route::ESPRIT`, jusqu'à
            // trente secondes quand le graphe des voisins est à construire)
            // ne doit pas faire attendre le morceau ou le catalogue que le
            // téléphone demande en même temps — ils tombaient en délai
            // dépassé derrière lui.
            std::thread::spawn(move || {
                for requete in serveur.incoming_requests() {
                    let app = app.clone();
                    std::thread::spawn(move || servir(&app, requete));
                }
            });
            tracing::info!(port = a.port, "serveur Wi-Fi du compagnon à l'écoute");
        }
        Err(e) => {
            tracing::warn!(port = a.port, erreur = %e, "serveur Wi-Fi impossible");
            w.erreur = Some(format!("le port {} est pris ({e})", a.port));
        }
    }
    w.appairage = Some(a);
}

/// Appaire l'iPhone `udid` au câble : un jeton neuf la première fois, les
/// adresses du moment à chaque fois, déposés dans les Documents de l'app.
pub(crate) fn appairer(app: &tauri::AppHandle, etat: &Etat, udid: &str) -> Result<(), String> {
    let chemin = fichier(etat);
    let a = appairage::appairage_local(&chemin, None).map_err(echec)?;
    iphone::copier_vers(udid, &chemin, appairage::FICHIER)?;
    let ecoute = verrou(&etat.wifi).serveur.is_some();
    if ecoute {
        verrou(&etat.wifi).appairage = Some(a);
    } else {
        ecouter(app, etat, a);
    }
    Ok(())
}

/// Tient `passage` à la disposition de l'iPhone ; `false` sans appairage.
pub(crate) fn mettre_en_attente(etat: &Etat, passage: Passage) -> bool {
    let mut w = verrou(&etat.wifi);
    if w.serveur.is_none() {
        return false;
    }
    w.en_attente = Some((passage, Instant::now()));
    true
}

/// Un passage parti par le câble rend caduc celui qui attendait.
pub(crate) fn retirer_attente(etat: &Etat) {
    verrou(&etat.wifi).en_attente = None;
}

/// Une requête, réduite à ce que [`traiter`] lit.
pub(crate) struct Requete<'a> {
    pub(crate) methode: &'a str,
    pub(crate) chemin: &'a str,
    pub(crate) autorisation: Option<&'a str>,
    pub(crate) corps: &'a [u8],
}

/// Ce que le serveur demande au Mac ; à part pour tester [`traiter`] sans
/// lecteur audio.
pub(crate) trait Cote {
    fn bonjour(&self) -> Bonjour;
    fn en_attente(&self) -> Option<Passage>;
    /// L'iPhone a pris le passage émis à `emis_le`.
    fn recu(&self, emis_le: i64);
    /// L'iPhone rend la lecture.
    fn recevoir(&self, passage: Passage) -> Result<Accuse, String>;
    fn valise(&self) -> Option<EnvoiValise>;
    /// Le fichier à servir pour `rel` (déjà vérifié par
    /// [`appairage::chemin_sur`]), s'il est de la valise prête.
    fn fichier_valise(&self, rel: &str) -> Option<PathBuf>;
    fn valise_recue(&self, nom: &str);
    /// Verse un journal d'écoutes du téléphone ; rend les nouvelles.
    fn journal(&self, journal: Journal) -> Result<usize, String>;
    /// Le catalogue à jour, ou `None` le temps de le préparer.
    fn catalogue(&self) -> Option<Catalogue>;
    /// Le fichier à servir pour `rel` (déjà vérifié), s'il est du catalogue.
    fn fichier_catalogue(&self, rel: &str) -> Option<PathBuf>;
    /// Le fichier d'un morceau, si la bibliothèque connaît `chemin`.
    fn morceau(&self, chemin: &str) -> Option<PathBuf>;
    /// Les playlists et les rangées d'accueil du jour.
    fn selections(&self) -> Result<Selections, String>;
    /// Une playlist « dans l'esprit de », calculée sur le graphe des voisins.
    fn esprit(&self, demande: DemandeEsprit) -> Result<Esprit, String>;
}

/// Ce que le serveur répond.
#[derive(Debug, PartialEq)]
pub(crate) enum Corps {
    Rien,
    /// JSON en réponse 200, texte d'erreur sinon.
    Octets(Vec<u8>),
    /// Un fichier de la valise, envoyé tel quel.
    Fichier(PathBuf),
}

/// Le protocole : (code HTTP, corps).
pub(crate) fn traiter(a: &Appairage, r: &Requete, cote: &impl Cote) -> (u16, Corps) {
    if (r.methode, r.chemin) == ("GET", route::DEFI) {
        return match a.repondre_au_defi(r.autorisation) {
            Some(p) => json(&p),
            None => (400, Corps::Rien),
        };
    }
    if !a.autorise(r.autorisation) {
        return (401, Corps::Rien);
    }
    let illisible = |e: &dyn std::fmt::Display| (400, Corps::Octets(e.to_string().into_bytes()));
    match (r.methode, r.chemin) {
        ("GET", route::BONJOUR) => json(&cote.bonjour()),
        ("GET", route::PASSAGE) => match cote.en_attente() {
            Some(p) => json(&p),
            None => (204, Corps::Rien),
        },
        ("POST", route::PASSAGE_RECU) => match serde_json::from_slice::<Recu>(r.corps) {
            Ok(recu) => {
                cote.recu(recu.emis_le);
                (204, Corps::Rien)
            }
            Err(e) => illisible(&e),
        },
        ("POST", route::PASSAGE) => match Passage::depuis_json(r.corps) {
            Ok(p) => match cote.recevoir(p) {
                Ok(accuse) => json(&accuse),
                Err(e) => (422, Corps::Octets(e.into_bytes())),
            },
            Err(e) => illisible(&e),
        },
        ("GET", route::VALISE) => match cote.valise() {
            Some(v) => json(&v),
            None => (204, Corps::Rien),
        },
        ("POST", route::VALISE_FICHIER) => {
            match serde_json::from_slice::<DemandeFichier>(r.corps) {
                Ok(d) if appairage::chemin_sur(&d.rel) => match cote.fichier_valise(&d.rel) {
                    Some(f) => (200, Corps::Fichier(f)),
                    None => (404, Corps::Rien),
                },
                Ok(_) => (400, Corps::Rien),
                Err(e) => illisible(&e),
            }
        }
        ("POST", route::VALISE_RECUE) => match serde_json::from_slice::<ValiseRecue>(r.corps) {
            Ok(v) => {
                cote.valise_recue(&v.nom);
                (204, Corps::Rien)
            }
            Err(e) => illisible(&e),
        },
        ("GET", route::CATALOGUE) => match cote.catalogue() {
            Some(c) => json(&c),
            None => (202, Corps::Rien),
        },
        ("POST", route::CATALOGUE_FICHIER) => {
            match serde_json::from_slice::<DemandeFichier>(r.corps) {
                Ok(d) if appairage::chemin_sur(&d.rel) => match cote.fichier_catalogue(&d.rel) {
                    Some(f) => (200, Corps::Fichier(f)),
                    None => (404, Corps::Rien),
                },
                Ok(_) => (400, Corps::Rien),
                Err(e) => illisible(&e),
            }
        }
        ("POST", route::MORCEAU) => match serde_json::from_slice::<DemandeMorceau>(r.corps) {
            Ok(d) => match cote.morceau(&d.chemin) {
                Some(f) => (200, Corps::Fichier(f)),
                None => (404, Corps::Rien),
            },
            Err(e) => illisible(&e),
        },
        ("GET", route::SELECTIONS) => match cote.selections() {
            Ok(s) => json(&s),
            Err(e) => (500, Corps::Octets(e.into_bytes())),
        },
        ("POST", route::ESPRIT) => match serde_json::from_slice::<DemandeEsprit>(r.corps) {
            Ok(d) => match cote.esprit(d) {
                Ok(e) => json(&e),
                Err(e) => (422, Corps::Octets(e.into_bytes())),
            },
            Err(e) => illisible(&e),
        },
        ("POST", route::JOURNAL) => match serde_json::from_slice::<Journal>(r.corps) {
            Ok(j) => match cote.journal(j) {
                Ok(nouvelles) => json(&JournalVerse { nouvelles }),
                Err(e) => (500, Corps::Octets(e.into_bytes())),
            },
            Err(e) => illisible(&e),
        },
        _ => (404, Corps::Rien),
    }
}

fn json(v: &impl serde::Serialize) -> (u16, Corps) {
    (
        200,
        Corps::Octets(serde_json::to_vec(v).unwrap_or_default()),
    )
}

fn servir(app: &tauri::AppHandle, mut requete: tiny_http::Request) {
    let Some(etat) = app.try_state::<Etat>() else {
        return;
    };
    let Some(a) = verrou(&etat.wifi).appairage.clone() else {
        let _ = requete.respond(tiny_http::Response::empty(401));
        return;
    };
    let autorisation = requete
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .map(|h| h.value.as_str().to_string());
    if trop_longue(&requete) {
        tracing::warn!(octets = ?requete.body_length(), "requête Wi-Fi démesurée, ignorée");
        // `tiny_http` finit de lire le corps annoncé quand il libère la
        // requête, dans un tampon de cette taille : une annonce démesurée
        // ferait tomber l'app faute de mémoire. On ne la libère donc pas.
        std::mem::forget(requete);
        return;
    }
    // Le corps ne se lit que pour qui a le droit d'en envoyer un.
    let mut corps = Vec::new();
    if a.autorise(autorisation.as_deref()) {
        let _ = requete.as_reader().take(CORPS_MAX).read_to_end(&mut corps);
    }
    let methode = requete.method().as_str().to_string();
    let chemin = requete.url().split('?').next().unwrap_or("").to_string();
    let (code, reponse) = traiter(
        &a,
        &Requete {
            methode: &methode,
            chemin: &chemin,
            autorisation: autorisation.as_deref(),
            corps: &corps,
        },
        &CoteMac { app, etat: &etat },
    );
    if code == 401 {
        tracing::warn!(%chemin, "requête Wi-Fi sans le bon jeton, refusée");
    }
    repondre(requete, code, reponse);
}

fn trop_longue(requete: &tiny_http::Request) -> bool {
    requete.body_length().is_some_and(|n| n as u64 > CORPS_MAX)
}

fn repondre(requete: tiny_http::Request, code: u16, corps: Corps) {
    let _ = match corps {
        Corps::Fichier(f) => match std::fs::File::open(&f) {
            Ok(ouvert) => requete.respond(tiny_http::Response::from_file(ouvert)),
            Err(e) => {
                tracing::warn!(fichier = %f.display(), erreur = %e, "fichier de valise illisible");
                requete.respond(tiny_http::Response::empty(404))
            }
        },
        Corps::Octets(o) => {
            let mut r = tiny_http::Response::from_data(o).with_status_code(code);
            if code == 200 {
                r.add_header(
                    tiny_http::Header::from_bytes("Content-Type", "application/json")
                        .expect("en-tête valide"),
                );
            }
            requete.respond(r)
        }
        Corps::Rien => requete.respond(tiny_http::Response::empty(code)),
    };
}

struct CoteMac<'a> {
    app: &'a tauri::AppHandle,
    etat: &'a Etat,
}

impl Cote for CoteMac<'_> {
    fn bonjour(&self) -> Bonjour {
        Bonjour {
            mac: verrou(&self.etat.wifi)
                .appairage
                .as_ref()
                .map_or_else(appairage::nom_machine, |a| a.mac.clone()),
            version: appairage::VERSION,
        }
    }

    fn en_attente(&self) -> Option<Passage> {
        let mut w = verrou(&self.etat.wifi);
        if w.en_attente
            .as_ref()
            .is_some_and(|(_, depuis)| depuis.elapsed() > ATTENTE_MAX)
        {
            w.en_attente = None;
        }
        w.en_attente.as_ref().map(|(p, _)| p.clone())
    }

    fn recu(&self, emis_le: i64) {
        // Ordre des verrous : `wifi` avant `player`, ici seulement.
        let mut w = verrou(&self.etat.wifi);
        let Some((p, _)) = w.en_attente.take_if(|(p, _)| p.emis_le == emis_le) else {
            return;
        };
        // Comme par le câble : un geste fait sur le Mac entre-temps garde la
        // main, le Mac ne se tait que s'il joue encore ce qu'il a confié.
        let confie = p.file.get(p.rang).map(PathBuf::from);
        let player = verrou(&self.etat.player);
        let en_pause = confie.is_some() && player.current() == confie.as_deref();
        if en_pause {
            player.pause();
        }
        w.dernier = Some(
            if en_pause {
                "L'iPhone a pris la lecture ; le Mac s'est mis en pause."
            } else {
                "L'iPhone a pris la lecture ; elle avait changé ici, le Mac continue."
            }
            .into(),
        );
        tracing::info!(en_pause, "passage pris par l'iPhone");
    }

    fn recevoir(&self, passage: Passage) -> Result<Accuse, String> {
        // La file de l'iPhone est en chemins d'origine, ceux du Mac.
        let r = passage.reduire(|c| Path::new(c).is_file());
        if r.file.is_empty() {
            return Err("aucun morceau de cette file n'est sur le Mac".into());
        }
        {
            let mut player = verrou(&self.etat.player);
            // La lecture rendue remplace celle du Mac ; elle revient en pause,
            // au volume du Mac (celui de l'iPhone valait pour ses écouteurs).
            let volume = player.volume();
            player.stop();
            player
                .restaurer(rusty_music_player::Instantane {
                    file: r.file.iter().map(PathBuf::from).collect(),
                    avant_melange: r.avant_melange.iter().map(PathBuf::from).collect(),
                    rang: r.rang,
                    position: Duration::from_millis(r.position_ms),
                    alea: passage.alea,
                    repetition: rusty_music_player::Repetition::depuis_nom(&passage.repetition),
                    volume,
                })
                .map_err(echec)?;
        }
        {
            let mut w = verrou(&self.etat.wifi);
            w.en_attente = None;
            w.dernier = Some(match r.absents {
                0 => "Lecture reprise de l'iPhone, en pause.".into(),
                n => format!(
                    "Lecture reprise de l'iPhone, en pause ; {n} morceau{} de sa file introuvable{} ici.",
                    if n > 1 { "x" } else { "" },
                    if n > 1 { "s" } else { "" }
                ),
            });
        }
        // La page ne sonde le lecteur que quand il joue (`session-restauree`,
        // comme la reprise de session au lancement).
        let _ = self.app.emit("session-restauree", ());
        tracing::info!(
            pistes = r.file.len(),
            absents = r.absents,
            "lecture reprise de l'iPhone"
        );
        Ok(Accuse {
            pistes: r.file.len(),
            absents: r.absents,
            courante_presente: r.courante_presente,
        })
    }

    fn valise(&self) -> Option<EnvoiValise> {
        verrou(&self.etat.wifi)
            .valise
            .as_ref()
            .map(|v| v.envoi.clone())
    }

    fn fichier_valise(&self, rel: &str) -> Option<PathBuf> {
        let w = verrou(&self.etat.wifi);
        let v = w.valise.as_ref()?;
        if let Some(f) = v.envoi.fichiers.iter().find(|f| f.rel == rel) {
            return Some(PathBuf::from(&f.origine));
        }
        v.envoi
            .annexes
            .iter()
            .any(|a| a == rel)
            .then(|| v.dossier.join(rel))
    }

    fn valise_recue(&self, nom: &str) {
        let mut w = verrou(&self.etat.wifi);
        if w.valise.as_ref().is_some_and(|v| v.envoi.nom == nom) {
            w.valise = None;
            w.dernier = Some(format!("« {nom} » est arrivée sur l'iPhone."));
            drop(w);
            let _ = std::fs::remove_dir_all(dossier_envoi(self.etat));
            tracing::info!(valise = nom, "valise arrivée sur l'iPhone par le Wi-Fi");
        }
    }

    fn journal(&self, journal: Journal) -> Result<usize, String> {
        let import = verrou(&self.etat.lib)
            .importer_journal(&journal)
            .map_err(echec)?;
        tracing::info!(
            nouvelles = import.nouvelles,
            "journal du téléphone repris par le Wi-Fi"
        );
        Ok(import.nouvelles)
    }

    fn catalogue(&self) -> Option<Catalogue> {
        let version = valise::empreinte_bibliotheque(&verrou(&self.etat.lib)).ok()?;
        let mut w = verrou(&self.etat.wifi);
        if let Some(c) = w.catalogue.as_ref() {
            if c.catalogue.version == version {
                return Some(c.catalogue.clone());
            }
        }
        // Périmé ou absent : l'iPhone garde le sien en attendant.
        if !w.catalogue_en_cours {
            w.catalogue_en_cours = true;
            drop(w);
            preparer_catalogue(self.app, version);
        }
        None
    }

    fn fichier_catalogue(&self, rel: &str) -> Option<PathBuf> {
        let w = verrou(&self.etat.wifi);
        let c = w.catalogue.as_ref()?;
        c.catalogue
            .annexes
            .iter()
            .any(|a| a == rel)
            .then(|| c.dossier.join(rel))
    }

    fn morceau(&self, chemin: &str) -> Option<PathBuf> {
        // Seul un chemin que la base connaît : le jeton n'ouvre pas le disque.
        let connu = verrou(&self.etat.lib)
            .pistes_par_chemins(&[chemin.to_string()])
            .is_ok_and(|t| !t.is_empty());
        let f = PathBuf::from(chemin);
        (connu && f.is_file()).then_some(f)
    }

    fn selections(&self) -> Result<Selections, String> {
        // Sur sa propre connexion, comme la commande `accueil` : le premier
        // calcul de la page prend quelques secondes.
        Library::open(&self.etat.db)
            .and_then(|lib| {
                selections::selections(&lib, rusty_music_analysis::passe::MODELE, &date_locale())
            })
            .map_err(echec)
    }

    fn esprit(&self, demande: DemandeEsprit) -> Result<Esprit, String> {
        let debut = std::time::Instant::now();
        let issue = explorer::esprit(&self.app.state::<Etat>(), &demande);
        let ms = debut.elapsed().as_millis() as u64;
        match &issue {
            Ok(e) => {
                tracing::info!(depart = ?demande.depart, pistes = e.pistes.len(), ms, "playlist « dans l'esprit de » pour le téléphone")
            }
            Err(e) => {
                tracing::warn!(depart = ?demande.depart, erreur = %e, ms, "playlist « dans l'esprit de » impossible")
            }
        }
        issue
    }
}

/// Le jour local du Mac, AAAA-MM-JJ : la graine de la page d'accueil, comme
/// la date que l'interface passe à `accueil`.
fn date_locale() -> String {
    let t: libc::time_t = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as libc::time_t);
    // SAFETY: `localtime_r` remplit `tm`, à nous, sans état partagé.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&t, &mut tm) };
    format!(
        "{:04}-{:02}-{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday
    )
}

/// Ce que le bloc iPhone de Valise montre du Wi-Fi.
#[derive(serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct EtatWifiVue {
    appaire: bool,
    ecoute: bool,
    port: Option<u16>,
    adresses: Vec<String>,
    erreur: Option<String>,
    en_attente: bool,
    /// Le nom de la valise prête que l'iPhone n'a pas encore prise.
    valise: Option<String>,
    dernier: Option<String>,
}

#[tauri::command]
#[cfg_attr(test, specta::specta)]
pub(crate) fn wifi_etat(etat: State<Etat>) -> EtatWifiVue {
    let w = verrou(&etat.wifi);
    EtatWifiVue {
        appaire: w.appairage.is_some(),
        ecoute: w.serveur.is_some(),
        port: w.appairage.as_ref().map(|a| a.port),
        adresses: w
            .appairage
            .as_ref()
            .map(|a| a.adresses.clone())
            .unwrap_or_default(),
        erreur: w.erreur.clone(),
        en_attente: w
            .en_attente
            .as_ref()
            .is_some_and(|(_, depuis)| depuis.elapsed() <= ATTENTE_MAX),
        valise: w.valise.as_ref().map(|v| v.envoi.nom.clone()),
        dernier: w.dernier.clone(),
    }
}

/// Efface le jeton et arrête le serveur : l'iPhone ne sera plus servi tant
/// qu'il n'aura pas été rebranché.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn oublier_iphone(etat: State<Etat>) -> Result<(), String> {
    match std::fs::remove_file(fichier(&etat)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(echec(e)),
    }
    let mut w = verrou(&etat.wifi);
    if let Some(serveur) = w.serveur.take() {
        serveur.unblock();
    }
    *w = EtatWifi::default();
    drop(w);
    let _ = std::fs::remove_dir_all(dossier_envoi(&etat));
    tracing::info!("iPhone oublié : serveur Wi-Fi arrêté");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Faux {
        attente: Option<Passage>,
        recus: RefCell<Vec<i64>>,
        rendus: RefCell<Vec<Passage>>,
        valise: Option<EnvoiValise>,
        /// rel → fichier servi.
        fichiers: HashMap<String, PathBuf>,
        valises_recues: RefCell<Vec<String>>,
        journaux: RefCell<Vec<Journal>>,
        catalogue: Option<Catalogue>,
        /// chemin d'origine → fichier servi.
        morceaux: HashMap<String, PathBuf>,
    }

    impl Cote for Faux {
        fn bonjour(&self) -> Bonjour {
            Bonjour {
                mac: "Mac".into(),
                version: appairage::VERSION,
            }
        }
        fn en_attente(&self) -> Option<Passage> {
            self.attente.clone()
        }
        fn recu(&self, emis_le: i64) {
            self.recus.borrow_mut().push(emis_le);
        }
        fn recevoir(&self, p: Passage) -> Result<Accuse, String> {
            if p.file.is_empty() {
                return Err("vide".into());
            }
            let pistes = p.file.len();
            self.rendus.borrow_mut().push(p);
            Ok(Accuse {
                pistes,
                absents: 0,
                courante_presente: true,
            })
        }
        fn valise(&self) -> Option<EnvoiValise> {
            self.valise.clone()
        }
        fn fichier_valise(&self, rel: &str) -> Option<PathBuf> {
            self.fichiers.get(rel).cloned()
        }
        fn valise_recue(&self, nom: &str) {
            self.valises_recues.borrow_mut().push(nom.into());
        }
        fn journal(&self, journal: Journal) -> Result<usize, String> {
            let n = journal.ecoutes.len();
            self.journaux.borrow_mut().push(journal);
            Ok(n)
        }
        fn catalogue(&self) -> Option<Catalogue> {
            self.catalogue.clone()
        }
        fn fichier_catalogue(&self, rel: &str) -> Option<PathBuf> {
            self.fichiers.get(rel).cloned()
        }
        fn morceau(&self, chemin: &str) -> Option<PathBuf> {
            self.morceaux.get(chemin).cloned()
        }
        fn selections(&self) -> Result<Selections, String> {
            Ok(Selections::default())
        }
        fn esprit(&self, d: DemandeEsprit) -> Result<Esprit, String> {
            Ok(Esprit {
                nom: "Esprit".into(),
                pistes: vec![d.chemin],
            })
        }
    }

    fn passage(emis_le: i64) -> Passage {
        Passage {
            version: rusty_music_valise::passage::VERSION,
            emis_le,
            file: vec!["/m/a.mp3".into()],
            avant_melange: Vec::new(),
            rang: 0,
            position_ms: 1000,
            alea: false,
            repetition: "aucune".into(),
            volume: 1.0,
        }
    }

    fn appairage() -> Appairage {
        Appairage::nouveau("Mac".into(), appairage::PORT, Vec::new()).unwrap()
    }

    fn requete<'a>(a: &'a str, m: &'a str, c: &'a str, corps: &'a [u8]) -> Requete<'a> {
        Requete {
            methode: m,
            chemin: c,
            autorisation: Some(a),
            corps,
        }
    }

    fn octets(c: Corps) -> Vec<u8> {
        match c {
            Corps::Octets(o) => o,
            autre => panic!("pas des octets : {autre:?}"),
        }
    }

    #[test]
    fn l_esprit_se_demande_par_chemin() {
        let a = appairage();
        let jeton = format!("Bearer {}", a.jeton);
        let f = Faux::default();
        let corps = serde_json::to_vec(&DemandeEsprit {
            depart: selections::Depart::Album,
            chemin: "/m/a.flac".into(),
            pistes: 20,
            graine: 7,
        })
        .unwrap();
        let (code, reponse) = traiter(&a, &requete(&jeton, "POST", route::ESPRIT, &corps), &f);
        assert_eq!(code, 200);
        let e: Esprit = serde_json::from_slice(&octets(reponse)).unwrap();
        assert_eq!(e.pistes, ["/m/a.flac"]);
        assert_eq!(
            traiter(&a, &requete(&jeton, "POST", route::ESPRIT, b"{}"), &f).0,
            400
        );
    }

    #[test]
    fn sans_le_jeton_rien_ne_passe() {
        let a = appairage();
        let f = Faux {
            attente: Some(passage(1)),
            ..Default::default()
        };
        let r = Requete {
            methode: "GET",
            chemin: route::PASSAGE,
            autorisation: Some("Bearer faux"),
            corps: b"",
        };
        assert_eq!(traiter(&a, &r, &f), (401, Corps::Rien));
        let sans = Requete {
            autorisation: None,
            ..r
        };
        assert_eq!(traiter(&a, &sans, &f).0, 401);
    }

    #[test]
    fn le_defi_ouvre_un_acces_et_rien_d_autre() {
        let a = appairage();
        let f = Faux::default();
        let defi = "0123456789abcdef".repeat(3);
        let demande = format!("Defi {defi}");
        let (code, corps) = traiter(&a, &requete(&demande, "GET", route::DEFI, b""), &f);
        assert_eq!(code, 200);
        let preuve = serde_json::from_slice(&octets(corps)).unwrap();
        let acces = a.acces(&defi, &preuve).unwrap();
        let bonjour =
            |entete: &str| traiter(&a, &requete(entete, "GET", route::BONJOUR, b""), &f).0;
        assert_eq!(bonjour(&acces), 200);
        assert_eq!(bonjour(&demande), 401);
        assert_eq!(
            traiter(&a, &requete("Defi x", "GET", route::DEFI, b""), &f).0,
            400
        );
    }

    #[test]
    fn un_corps_demesure_se_voit_avant_d_etre_lu() {
        use std::io::Write;
        let serveur = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let adresse = serveur.server_addr().to_ip().unwrap();
        for (octets, demesure) in [(CORPS_MAX, false), (1 << 50, true)] {
            let mut flux = std::net::TcpStream::connect(adresse).unwrap();
            write!(
                flux,
                "POST /v1/passage HTTP/1.1\r\nHost: x\r\nContent-Length: {octets}\r\n\r\n"
            )
            .unwrap();
            let requete = serveur.recv().unwrap();
            assert_eq!(trop_longue(&requete), demesure);
            std::mem::forget(requete);
        }
    }

    #[test]
    fn le_passage_en_attente_se_prend_puis_s_accuse() {
        let a = appairage();
        let jeton = format!("Bearer {}", a.jeton);
        let vide = Faux::default();
        assert_eq!(
            traiter(&a, &requete(&jeton, "GET", route::PASSAGE, b""), &vide).0,
            204
        );

        let f = Faux {
            attente: Some(passage(42)),
            ..Default::default()
        };
        let (code, corps) = traiter(&a, &requete(&jeton, "GET", route::PASSAGE, b""), &f);
        assert_eq!(code, 200);
        assert_eq!(Passage::depuis_json(&octets(corps)).unwrap(), passage(42));

        let recu = serde_json::to_vec(&Recu { emis_le: 42 }).unwrap();
        assert_eq!(
            traiter(&a, &requete(&jeton, "POST", route::PASSAGE_RECU, &recu), &f).0,
            204
        );
        assert_eq!(*f.recus.borrow(), [42]);
    }

    #[test]
    fn la_lecture_rendue_par_l_iphone_est_accusee() {
        let a = appairage();
        let jeton = format!("Bearer {}", a.jeton);
        let f = Faux::default();
        let corps = serde_json::to_vec(&passage(7)).unwrap();
        let (code, reponse) = traiter(&a, &requete(&jeton, "POST", route::PASSAGE, &corps), &f);
        assert_eq!(code, 200);
        let accuse: Accuse = serde_json::from_slice(&octets(reponse)).unwrap();
        assert_eq!(accuse.pistes, 1);
        assert_eq!(f.rendus.borrow().len(), 1);

        // Un refus du Mac revient en 422 avec sa raison ; un corps illisible en 400.
        let mut vide = passage(8);
        vide.file.clear();
        let corps = serde_json::to_vec(&vide).unwrap();
        let reponse = traiter(&a, &requete(&jeton, "POST", route::PASSAGE, &corps), &f);
        assert_eq!(reponse, (422, Corps::Octets(b"vide".to_vec())));
        assert_eq!(
            traiter(&a, &requete(&jeton, "POST", route::PASSAGE, b"{"), &f).0,
            400
        );
        assert_eq!(
            traiter(&a, &requete(&jeton, "GET", "/ailleurs", b""), &f).0,
            404
        );
    }

    #[test]
    fn la_valise_ne_sert_que_ses_fichiers() {
        let a = appairage();
        let jeton = format!("Bearer {}", a.jeton);
        let f = Faux {
            fichiers: HashMap::from([("audio/a/01.mp3".into(), PathBuf::from("/m/a.mp3"))]),
            ..Default::default()
        };
        let demande = |rel: &str| serde_json::to_vec(&DemandeFichier { rel: rel.into() }).unwrap();
        let corps = demande("audio/a/01.mp3");
        assert_eq!(
            traiter(
                &a,
                &requete(&jeton, "POST", route::VALISE_FICHIER, &corps),
                &f
            ),
            (200, Corps::Fichier("/m/a.mp3".into()))
        );
        let corps = demande("audio/a/02.mp3");
        assert_eq!(
            traiter(
                &a,
                &requete(&jeton, "POST", route::VALISE_FICHIER, &corps),
                &f
            )
            .0,
            404
        );
        // Un chemin qui sort de la valise n'est même pas demandé au Mac.
        let corps = demande("../../etc/passwd");
        assert_eq!(
            traiter(
                &a,
                &requete(&jeton, "POST", route::VALISE_FICHIER, &corps),
                &f
            )
            .0,
            400
        );
        assert_eq!(
            traiter(&a, &requete(&jeton, "GET", route::VALISE, b""), &f).0,
            204
        );
    }

    #[test]
    fn le_catalogue_se_fait_attendre_et_ne_sert_que_les_morceaux_connus() {
        let a = appairage();
        let jeton = format!("Bearer {}", a.jeton);
        let mut f = Faux::default();
        // Pas encore prêt : 202, l'iPhone redemandera.
        assert_eq!(
            traiter(&a, &requete(&jeton, "GET", route::CATALOGUE, b""), &f).0,
            202
        );
        f.catalogue = Some(Catalogue {
            version: "v1".into(),
            albums: 1,
            pistes: 1,
            annexes: vec!["valise.json".into()],
        });
        f.morceaux = HashMap::from([("/m/a.mp3".into(), PathBuf::from("/m/a.mp3"))]);
        assert_eq!(
            traiter(&a, &requete(&jeton, "GET", route::CATALOGUE, b""), &f).0,
            200
        );
        let morceau = |c: &str| serde_json::to_vec(&DemandeMorceau { chemin: c.into() }).unwrap();
        let corps = morceau("/m/a.mp3");
        assert_eq!(
            traiter(&a, &requete(&jeton, "POST", route::MORCEAU, &corps), &f),
            (200, Corps::Fichier("/m/a.mp3".into()))
        );
        let corps = morceau("/etc/passwd");
        assert_eq!(
            traiter(&a, &requete(&jeton, "POST", route::MORCEAU, &corps), &f).0,
            404
        );
        let corps = serde_json::to_vec(&DemandeFichier {
            rel: "../base.sqlite".into(),
        })
        .unwrap();
        assert_eq!(
            traiter(
                &a,
                &requete(&jeton, "POST", route::CATALOGUE_FICHIER, &corps),
                &f
            )
            .0,
            400
        );
    }

    /// Le client de l'iPhone (`rusty_music_valise::appairage::Client`) contre un
    /// vrai `tiny_http` sur la boucle locale : passage, puis valise.
    #[test]
    fn le_client_de_l_iphone_parle_au_serveur() {
        let dossier = std::env::temp_dir().join(format!("rusty-wifi-mac-{}", std::process::id()));
        std::fs::create_dir_all(&dossier).unwrap();
        let source = dossier.join("source.mp3");
        std::fs::write(&source, vec![7u8; 300_000]).unwrap();

        let serveur = Arc::new(tiny_http::Server::http("127.0.0.1:0").unwrap());
        let port = serveur.server_addr().to_ip().unwrap().port();
        let a = Appairage {
            port,
            adresses: vec!["127.0.0.2".into(), "127.0.0.1".into()],
            ..appairage()
        };
        let envoi = EnvoiValise {
            nom: "valise-essai".into(),
            cree_le: 1,
            fichiers: vec![valise::FichierEnvoi {
                rel: "audio/a/01.mp3".into(),
                origine: source.display().to_string(),
                octets: 300_000,
            }],
            annexes: vec!["valise.json".into()],
        };
        let pour_le_fil = (serveur.clone(), a.clone(), envoi.clone(), source.clone());
        let fil = std::thread::spawn(move || {
            let (serveur, a, envoi, source) = pour_le_fil;
            let f = Faux {
                attente: Some(passage(5)),
                valise: Some(envoi),
                fichiers: HashMap::from([("audio/a/01.mp3".into(), source.clone())]),
                catalogue: Some(Catalogue {
                    version: "v1".into(),
                    albums: 1,
                    pistes: 1,
                    annexes: vec!["valise.json".into()],
                }),
                morceaux: HashMap::from([(source.display().to_string(), source)]),
                ..Default::default()
            };
            for mut req in serveur.incoming_requests() {
                let autorisation = req
                    .headers()
                    .iter()
                    .find(|h| h.field.equiv("Authorization"))
                    .map(|h| h.value.as_str().to_string());
                let mut corps = Vec::new();
                req.as_reader().read_to_end(&mut corps).unwrap();
                let methode = req.method().as_str().to_string();
                let chemin = req.url().to_string();
                let (code, rep) = traiter(
                    &a,
                    &Requete {
                        methode: &methode,
                        chemin: &chemin,
                        autorisation: autorisation.as_deref(),
                        corps: &corps,
                    },
                    &f,
                );
                repondre(req, code, rep);
            }
            (
                f.recus.into_inner(),
                f.valises_recues.into_inner(),
                f.journaux.into_inner().len(),
            )
        });

        let (client, bonjour) = appairage::Client::joindre(&a, None).unwrap();
        assert_eq!(bonjour.mac, "Mac");
        assert_eq!(client.adresse(), "127.0.0.1");
        let p = client.passage_en_attente().unwrap().unwrap();
        client.accuser(p.emis_le).unwrap();
        assert_eq!(client.rendre(&passage(6)).unwrap().pistes, 1);

        let v = client.valise_en_attente().unwrap().unwrap();
        assert_eq!(v, envoi);
        let dest = dossier.join("recu.mp3");
        assert_eq!(
            client.telecharger("audio/a/01.mp3", &dest).unwrap(),
            300_000
        );
        assert_eq!(
            std::fs::read(&dest).unwrap(),
            std::fs::read(&source).unwrap()
        );
        assert!(client.telecharger("audio/a/99.mp3", &dest).is_err());
        let journal = Journal {
            format: 1,
            ecoutes: vec![valise::EcouteJournal {
                chemin: "/m/a.mp3".into(),
                le: 10,
            }],
        };
        assert_eq!(client.envoyer_journal(&journal).unwrap(), 1);
        client.accuser_valise("valise-essai").unwrap();

        assert_eq!(client.catalogue().unwrap().unwrap().version, "v1");
        let morceau = dossier.join("morceau.mp3");
        assert_eq!(
            client
                .telecharger_morceau(&source.display().to_string(), &morceau)
                .unwrap(),
            300_000
        );
        assert!(client
            .telecharger_morceau("/etc/passwd", &dossier.join("x"))
            .is_err());

        // Un autre jeton : le client ne reconnaît pas cet ordinateur.
        let intrus = Appairage {
            jeton: "intrus".into(),
            ..a.clone()
        };
        assert!(matches!(
            appairage::Client::joindre(&intrus, Some("127.0.0.1")),
            Err(rusty_music_core::Error::AccesRefuse(_))
        ));

        serveur.unblock();
        let (recus, valises, journaux) = fil.join().unwrap();
        assert_eq!(recus, [5]);
        assert_eq!(valises, ["valise-essai"]);
        assert_eq!(journaux, 1);
        std::fs::remove_dir_all(&dossier).unwrap();
    }
}
