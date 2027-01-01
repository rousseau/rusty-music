// SPDX-License-Identifier: GPL-3.0-or-later
//! Les modules de l'application : ce que chaque fonction demande comme
//! modèles, lesquels sont là, d'où ils viennent, et leur téléchargement
//! (Bibliothèque → Modules).
//!
//! Un **module** est une fonction que l'on installe (la carte, le démixage,
//! Lama…) ; il regroupe un ou plusieurs **modèles**, chacun fait d'un ou
//! plusieurs fichiers de poids. Le paquet ne livre que les petits poids
//! (Pratiquer hors ligne, ADTOF qui n'a pas de source) ; les gros arrivent du
//! réseau, **au premier usage** de la fonction ou à la main depuis la liste.
//! Rien ne se télécharge au lancement : les deux tours de CLAP (620 Mo)
//! arrivent quand on analyse une bibliothèque ([`assurer`], tour audio) ou
//! qu'on cherche en mots (tour texte).
//!
//! Tous les téléchargements passent par `rusty_music_core::modeles` : un
//! poids demandé ici pendant qu'une passe le télécharge déjà n'est pas
//! téléchargé deux fois.

use super::*;
use rusty_music_core::modeles::{self as cm, Provenance};

/// Un fichier de poids et, quand il en a une, sa source en ligne.
#[derive(Clone, Copy)]
struct Fichier {
    nom: &'static str,
    url: Option<&'static str>,
    octets: u64,
    sha256: Option<&'static str>,
}

/// Un modèle tel que la liste le présente : un ou plusieurs fichiers.
struct Entree {
    id: &'static str,
    libelle: &'static str,
    usage: &'static str,
    fichiers: Vec<Fichier>,
    /// Le module (la fonction) auquel il appartient : un `id` de [`MODULES`].
    module: &'static str,
    /// « Installer » le module le télécharge : ce que ses fonctions demandent
    /// sans qu'on ait rien choisi (HTDemucs pour Créer et BS-RoFormer pour
    /// Pratiquer, Beat This! complet pour les temps). Les autres sont des
    /// variantes, à prendre une par une.
    par_defaut: bool,
    /// Pourquoi la liste ne propose pas de le télécharger, quand c'est le cas.
    remarque: Option<&'static str>,
}

fn fichier(nom: &'static str, url: &'static str, octets: u64, sha256: &'static str) -> Fichier {
    Fichier {
        nom,
        url: Some(url),
        octets,
        sha256: Some(sha256),
    }
}

/// Un module : une fonction de l'application et ce qu'elle apporte.
#[derive(Clone, Copy, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct Module {
    id: &'static str,
    libelle: &'static str,
    usage: &'static str,
}

/// Les modules, dans l'ordre de la liste. Chaque modèle du [`catalogue`] en
/// nomme un.
const MODULES: [Module; 6] = [
    Module {
        id: "carte",
        libelle: "Carte de la bibliothèque",
        usage: "Empreintes des morceaux : carte, familles, voisins (Explorer, Écouter)",
    },
    Module {
        id: "mots",
        libelle: "Recherche en mots",
        usage: "Chercher des morceaux par une description (Explorer, Lama, greffe)",
    },
    Module {
        id: "demixage",
        libelle: "Démixage",
        usage: "Séparer un morceau en stems (Pratiquer, Créer)",
    },
    Module {
        id: "pratiquer",
        libelle: "Partitions et temps",
        usage: "Temps, sections, basse et batterie transcrites (Pratiquer)",
    },
    Module {
        id: "hd",
        libelle: "HD",
        usage: "Super-résolution d'un morceau, bouton « HD » (Écouter)",
    },
    Module {
        id: "lama",
        libelle: "Lama local",
        usage: "Comprendre une demande en mots sans Ollama (Explorer)",
    },
];

/// Les modules de la liste : ceux qui ont au moins un modèle dans cette
/// version (Lama local n'existe qu'avec la feature `lama-local`).
#[tauri::command]
#[cfg_attr(test, specta::specta)]
pub(crate) fn modules_lister() -> Vec<Module> {
    let c = catalogue();
    MODULES
        .into_iter()
        .filter(|m| c.iter().any(|e| e.module == m.id))
        .collect()
}

/// Tous les modèles que l'application peut demander.
fn catalogue() -> Vec<Entree> {
    use rusty_music_analysis::poids as clap;
    use rusty_music_editor::pulsation::{Modele as Pulsation, MEL};
    use rusty_music_editor::Variante;
    use rusty_music_transcription as tr;

    let clap = |p: clap::PoidsEnLigne| fichier(p.nom, p.url, p.octets, p.sha256);
    let tr = |p: tr::Poids| fichier(p.nom, p.url, p.octets, p.sha256);
    let pulsation =
        |p: rusty_music_editor::pulsation::Poids| fichier(p.nom, p.url, p.octets, p.sha256);
    // Les URL des variantes de démixage sont construites : on les fige ici
    // pour la durée du processus.
    let demix = |v: Variante| Fichier {
        nom: v.fichier(),
        url: Some(Box::leak(v.url().into_boxed_str())),
        octets: v.octets(),
        sha256: v.sha256(),
    };

    let mut v = vec![
        Entree {
            id: "clap-audio",
            libelle: "CLAP, écoute",
            usage: "Empreintes des morceaux : carte, familles, voisins, Lama",
            fichiers: vec![clap(clap::AUDIO)],
            module: "carte",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "clap-texte",
            libelle: "CLAP, mots",
            usage: "Recherche en mots dans Explorer et Lama",
            fichiers: vec![clap(clap::TEXTE)],
            module: "mots",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "htdemucs",
            libelle: "HTDemucs",
            usage: "Démixage en 4 stems (Pratiquer, Créer)",
            fichiers: vec![demix(Variante::Standard)],
            module: "demixage",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "htdemucs-6s",
            libelle: "HTDemucs, 6 stems",
            usage: "Démixage avec guitare et piano",
            fichiers: vec![demix(Variante::SixStems)],
            module: "demixage",
            par_defaut: false,
            remarque: None,
        },
        Entree {
            id: "htdemucs-ft",
            libelle: "HTDemucs affiné",
            usage: "Démixage plus fin, quatre fois plus lent",
            fichiers: vec![demix(Variante::Affinee)],
            module: "demixage",
            par_defaut: false,
            remarque: None,
        },
        Entree {
            id: "roformer-sw",
            libelle: "BS-RoFormer SW",
            usage: "Démixage de qualité en 6 stems",
            fichiers: vec![demix(Variante::RoformerSw)],
            module: "demixage",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "beat-this",
            libelle: "Beat This!",
            usage: "Temps et mesures (petit modèle)",
            fichiers: vec![pulsation(MEL), pulsation(Pulsation::Petit.poids())],
            module: "pratiquer",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "beat-this-complet",
            libelle: "Beat This!, complet",
            usage: "Temps et mesures, un peu plus justes",
            fichiers: vec![pulsation(Pulsation::Complet.poids())],
            module: "pratiquer",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "basic-pitch",
            libelle: "Basic Pitch",
            usage: "Transcription de la basse",
            fichiers: vec![tr(tr::basic_pitch::POIDS)],
            module: "pratiquer",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "all-in-one",
            libelle: "All-in-one",
            usage: "Sections d'un morceau (couplet, refrain…)",
            fichiers: tr::sections::POIDS.iter().map(|p| tr(*p)).collect(),
            module: "pratiquer",
            par_defaut: true,
            remarque: None,
        },
        Entree {
            id: "adtof",
            libelle: "ADTOF",
            usage: "Transcription de la batterie",
            fichiers: vec![Fichier {
                nom: tr::batterie::FICHIER,
                url: None,
                octets: 1_811_789,
                sha256: None,
            }],
            module: "pratiquer",
            par_defaut: true,
            remarque: Some("livré avec l'application, sans source en ligne"),
        },
        Entree {
            id: "muscriptor",
            libelle: "MuScriptor",
            usage: "Transcription de qualité de la basse",
            fichiers: vec![Fichier {
                nom: tr::muscriptor::FICHIER,
                url: None,
                octets: tr::muscriptor::OCTETS,
                sha256: None,
            }],
            module: "pratiquer",
            par_defaut: false,
            remarque: Some(
                "conditions à accepter sur Hugging Face : se télécharge depuis Pratiquer",
            ),
        },
        Entree {
            id: "aero",
            libelle: "AERO",
            usage: "Super-résolution, bouton « HD »",
            fichiers: vec![fichier(
                rusty_music_superres::POIDS_FICHIER,
                rusty_music_superres::POIDS_URL,
                rusty_music_superres::POIDS_OCTETS,
                rusty_music_superres::POIDS_SHA256,
            )],
            module: "hd",
            par_defaut: true,
            remarque: None,
        },
    ];
    if cfg!(feature = "lama-local") {
        v.push(Entree {
            id: "gemma",
            libelle: "Gemma 4 E4B",
            usage: "Lama sans Ollama : les demandes en mots",
            fichiers: vec![fichier(
                explorer::modele_local::FICHIER,
                explorer::modele_local::URL,
                explorer::modele_local::OCTETS,
                explorer::modele_local::SHA256,
            )],
            module: "lama",
            par_defaut: true,
            remarque: None,
        });
    }
    v
}

/// Un modèle, vu de l'interface.
#[derive(serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct ModeleEtat {
    id: &'static str,
    libelle: &'static str,
    usage: &'static str,
    /// Taille de tous ses fichiers, en octets.
    octets: u64,
    /// `telecharge`, `paquet` (livré avec l'application), `autre` (dossier du
    /// dépôt ou de `RUSTY_MUSIC_MODELS`), `partiel` ou `absent`.
    etat: &'static str,
    /// Octets occupés dans le dossier de l'application, ceux que
    /// « Supprimer » libère.
    octets_supprimables: u64,
    telechargeable: bool,
    /// L'`id` de son module ([`modules_lister`]).
    module: &'static str,
    /// Pris par « Installer » sur le module.
    par_defaut: bool,
    remarque: Option<&'static str>,
}

fn etat_de(e: &Entree) -> ModeleEtat {
    let trouves: Vec<Option<std::path::PathBuf>> =
        e.fichiers.iter().map(|f| cm::trouver(f.nom)).collect();
    let presents = trouves.iter().flatten().count();
    let provenances: Vec<Provenance> = trouves
        .iter()
        .flatten()
        .map(|p| cm::provenance(p))
        .collect();
    let etat = if presents == 0 {
        "absent"
    } else if presents < e.fichiers.len() {
        "partiel"
    } else if provenances.iter().all(|p| *p == Provenance::Paquet) {
        "paquet"
    } else if provenances.iter().all(|p| *p == Provenance::Autre) {
        "autre"
    } else {
        "telecharge"
    };
    let octets_supprimables = trouves
        .iter()
        .flatten()
        .filter(|p| cm::provenance(p) == Provenance::Telecharge)
        .filter_map(|p| std::fs::metadata(p).ok())
        .map(|m| m.len())
        .sum();
    ModeleEtat {
        id: e.id,
        libelle: e.libelle,
        usage: e.usage,
        octets: e.fichiers.iter().map(|f| f.octets).sum(),
        etat,
        octets_supprimables,
        telechargeable: e.fichiers.iter().all(|f| f.url.is_some()),
        module: e.module,
        par_defaut: e.par_defaut,
        remarque: e.remarque,
    }
}

/// La liste des modèles et leur état.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn modeles_lister() -> Vec<ModeleEtat> {
    catalogue().iter().map(etat_de).collect()
}

/// Où en est le téléchargement : le modèle en cours, ses octets.
#[derive(Clone, Default, serde::Serialize)]
#[cfg_attr(test, derive(specta::Type))]
pub(crate) struct AvancementModeles {
    /// Identifiant du modèle en cours.
    id: Option<String>,
    libelle: Option<String>,
    recus: u64,
    total: u64,
    /// Modèles restants dans la file, celui en cours compris.
    restants: usize,
}

pub(crate) type EtatModeles = Passe<AvancementModeles>;

#[tauri::command]
#[cfg_attr(test, specta::specta)]
pub(crate) fn modeles_telechargement_state(etat: State<Etat>) -> EtatModeles {
    verrou(&etat.modeles).clone()
}

/// Télécharge les modèles demandés, l'un après l'autre, ce qui manque
/// seulement.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn modeles_telecharger(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    let entrees: Vec<Entree> = catalogue()
        .into_iter()
        .filter(|e| ids.iter().any(|i| i == e.id))
        .collect();
    if let Some(e) = entrees
        .iter()
        .find(|e| e.fichiers.iter().any(|f| f.url.is_none()))
    {
        return Err(format!("{} ne se télécharge pas d'ici", e.libelle));
    }
    telecharger_entrees(app, entrees)
}

fn telecharger_entrees(app: tauri::AppHandle, entrees: Vec<Entree>) -> Result<(), String> {
    let restants = entrees.len();
    passe::lancer(
        app,
        |e| &e.modeles,
        "un téléchargement de modèles est déjà en cours",
        AvancementModeles {
            restants,
            ..Default::default()
        },
        move |etat| {
            let mut echecs = Vec::new();
            for (i, e) in entrees.iter().enumerate() {
                {
                    let mut p = verrou(&etat.modeles);
                    p.avancement = AvancementModeles {
                        id: Some(e.id.into()),
                        libelle: Some(e.libelle.into()),
                        recus: 0,
                        total: e.fichiers.iter().map(|f| f.octets).sum(),
                        restants: restants - i,
                    };
                }
                // Les octets des fichiers déjà arrivés de ce modèle.
                let mut deja = 0u64;
                for f in &e.fichiers {
                    if cm::trouver(f.nom).is_some() {
                        deja += f.octets;
                        continue;
                    }
                    let Some(url) = f.url else { continue };
                    let issue =
                        cm::telecharger(f.nom, url, f.octets / 10 * 9, f.sha256, |vus, _| {
                            verrou(&etat.modeles).avancement.recus = deja + vus;
                        });
                    match issue {
                        Ok(_) => deja += f.octets,
                        Err(err) => {
                            tracing::warn!(modele = e.id, fichier = f.nom, error = %err, "téléchargement impossible");
                            echecs.push(format!("{} : {err}", e.libelle));
                            break;
                        }
                    }
                }
            }
            if echecs.is_empty() {
                format!(
                    "{restants} modèle{} prêt{}",
                    if restants > 1 { "s" } else { "" },
                    if restants > 1 { "s" } else { "" }
                )
            } else {
                format!("échec : {}", echecs.join(" ; "))
            }
        },
    )
}

/// Supprime les fichiers d'un modèle téléchargés dans le dossier de
/// l'application (jamais ceux du paquet). Rend les octets libérés.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn modeles_supprimer(id: String) -> Result<u64, String> {
    let e = catalogue()
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("modèle inconnu : {id}"))?;
    let mut liberes = 0;
    for f in &e.fichiers {
        liberes += cm::supprimer(f.nom).map_err(|err| err.to_string())?;
    }
    tracing::info!(modele = e.id, octets = liberes, "modèle supprimé");
    Ok(liberes)
}

/// Au premier usage : télécharge, dans le fil qui appelle, ce qui manque du
/// modèle `id`. Sans effet quand tout est là. Un fichier déjà en route
/// (demandé depuis la liste) n'est pas téléchargé deux fois : on l'attend.
///
/// C'est ce qui remplace le téléchargement des deux tours de CLAP au premier
/// lancement : l'analyse demande `clap-audio`, la recherche en mots
/// `clap-texte`.
pub(crate) fn assurer(id: &str) -> Result<(), String> {
    // Compilée sans les modèles (CI), l'application n'a pas d'encodeur à
    // nourrir : inutile de rapporter 620 Mo.
    // Sur la machine qui a compilé, les encodeurs prennent d'abord les poids
    // de leur build (`OUT_DIR`) : ceux-là suffisent.
    let du_build = match id {
        "clap-audio" => rusty_music_analysis::Embedder::poids_du_build(),
        "clap-texte" => rusty_music_analysis::EmbedderTexte::poids_du_build(),
        _ => false,
    };
    if du_build || (rusty_music_analysis::SANS_MODELES && id.starts_with("clap-")) {
        return Ok(());
    }
    let e = catalogue()
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("modèle inconnu : {id}"))?;
    for f in &e.fichiers {
        if cm::trouver_ou_attendre(f.nom).is_some() {
            continue;
        }
        let Some(url) = f.url else { continue };
        tracing::info!(
            modele = e.id,
            fichier = f.nom,
            "premier usage : téléchargement"
        );
        cm::telecharger(f.nom, url, f.octets / 10 * 9, f.sha256, |_, _| {})
            .map_err(|err| format!("{} ne se télécharge pas : {err}", e.libelle))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn les_identifiants_sont_uniques() {
        let c = catalogue();
        let mut ids: Vec<_> = c.iter().map(|e| e.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), c.len());
    }

    /// Chaque modèle nomme un module de la liste, et chaque module a de
    /// quoi s'installer : au moins un modèle pris par défaut.
    #[test]
    fn chaque_modele_a_son_module() {
        let c = catalogue();
        for e in &c {
            assert!(
                MODULES.iter().any(|m| m.id == e.module),
                "{} : module inconnu « {} »",
                e.id,
                e.module
            );
        }
        for m in modules_lister() {
            assert!(
                c.iter().any(|e| e.module == m.id && e.par_defaut),
                "{} : aucun modèle par défaut",
                m.id
            );
        }
    }

    /// Les deux tours de CLAP se téléchargent au premier usage : elles ont une
    /// source et une empreinte, et ne sont pas dans le paquet.
    #[test]
    fn clap_vient_du_reseau() {
        let ressources: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let ressources = ressources["bundle"]["resources"].as_object().unwrap();
        for e in catalogue().iter().filter(|e| e.id.starts_with("clap-")) {
            for f in &e.fichiers {
                assert!(f.url.is_some() && f.sha256.is_some(), "{}", f.nom);
                assert!(
                    !ressources.contains_key(&format!("../../models/{}", f.nom)),
                    "{} : téléchargé au premier usage, il n'a rien à faire dans le paquet",
                    f.nom
                );
            }
        }
    }

    /// Tout poids livré dans le paquet figure dans la liste.
    #[test]
    fn la_liste_couvre_le_paquet() {
        let ressources: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let noms: Vec<&str> = catalogue()
            .iter()
            .flat_map(|e| e.fichiers.iter().map(|f| f.nom))
            .collect();
        for (_, dest) in ressources["bundle"]["resources"].as_object().unwrap() {
            if let Some(nom) = dest.as_str().unwrap().strip_prefix("models/") {
                assert!(noms.contains(&nom), "{nom} manque à la liste des modèles");
            }
        }
    }
}
