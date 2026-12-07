// SPDX-License-Identifier: GPL-3.0-or-later
//! Génère les encodeurs CLAP en Rust natif, depuis l'ONNX, au moment du build.
//!
//! `burn-onnx` produit deux fichiers dans `OUT_DIR` par modèle : le code du
//! modèle et ses poids (`.bpk`), ces derniers chargés à l'exécution et non
//! embarqués dans le binaire.
//!
//! Deux modèles, même mécanique : l'encodeur **audio** (`encodeur.rs`), et
//! l'encodeur **texte** (`encodeur_texte.rs`) qui projette une description en
//! langage naturel dans le même espace à 512 dimensions — c'est lui qui rend
//! possible le champ d'intention d'Explorer (« texte → playlist »).
//!
//! Aucun des deux n'est le modèle publié tel quel : les formes dynamiques
//! (marges des blocs Swin côté audio, masque d'attention côté texte)
//! empêchent `burn-onnx` de générer du code. Voir
//! `scripts/preparer-modele.sh` / `scripts/preparer-clap-texte.sh` pour la
//! préparation qui fige ces formes, et `experiments/burn-clap/README.md` /
//! `experiments/clap-texte/README.md` pour la mesure qui l'a établi.

use std::path::{Path, PathBuf};

struct Modele {
    /// Nom de base, partagé par l'ONNX d'entrée et les poids produits.
    poids: &'static str,
    onnx: &'static str,
    script_manquant: &'static str,
}

const AUDIO: Modele = Modele {
    poids: "clap-audio-encoder-b5",
    onnx: "../../models/clap-audio-encoder-b5.onnx",
    script_manquant: "./scripts/preparer-modele.sh",
};

const TEXTE: Modele = Modele {
    poids: "clap-text-encoder",
    onnx: "../../models/clap-text-encoder.onnx",
    script_manquant: "./scripts/preparer-clap-texte.sh",
};

fn main() {
    println!("cargo:rerun-if-changed={}", AUDIO.onnx);
    println!("cargo:rerun-if-changed={}", TEXTE.onnx);
    println!("cargo:rerun-if-changed=build.rs");

    // `--features sans-modeles` : pas de traduction, les encodeurs sont des
    // bouchons (`encodeur.rs`). Les variables de chemin restent définies,
    // vides, pour que `env!` compile.
    if std::env::var_os("CARGO_FEATURE_SANS_MODELES").is_some() {
        for m in [&AUDIO, &TEXTE] {
            println!("cargo:rustc-env=RM_POIDS_{}=", variable(m.poids));
        }
        return;
    }

    generer(&AUDIO);
    generer(&TEXTE);
}

fn generer(modele: &Modele) {
    if !Path::new(modele.onnx).exists() {
        // Un message qui dit quoi faire : sans lui, l'échec est une trace de
        // `burn-onnx` incompréhensible pour qui n'a pas suivi la migration.
        panic!(
            "\n\n  Modèle absent : {}\n\
             \n  Le préparer une fois :\n\
             \n      {}\n\
             \n  (le script rappelle comment récupérer le modèle d'origine)\n\n",
            modele.onnx, modele.script_manquant
        );
    }

    // Un `.bpk` laissé par un passage précédent peut être un lien physique vers
    // le partage (`partager_les_poids`) : on retire le nom avant que
    // `burn-onnx` réécrive, sinon il écrirait dans le fichier partagé.
    let _ = std::fs::remove_file(chemin_des_poids(modele));

    burn_onnx::ModelGen::new()
        .input(modele.onnx)
        .out_dir("model/")
        .run_from_script();

    signaler_les_poids(modele);
    deposer_pour_le_paquet(modele);
    partager_les_poids(modele);
}

/// Les poids générés pour ce build : `OUT_DIR/model/<nom>.bpk`.
fn chemin_des_poids(modele: &Modele) -> PathBuf {
    let out = std::env::var("OUT_DIR").expect("OUT_DIR");
    Path::new(&out)
        .join("model")
        .join(format!("{}.bpk", modele.poids))
}

/// Remplace les poids de ce build par un lien physique vers une copie
/// identique déjà présente dans `target/`, pour qu'ils n'occupent le disque
/// qu'une fois.
///
/// Cargo donne un `OUT_DIR` à chaque combinaison de features et de profil
/// (bureau, mobile, tests, `--features cpu`…) et ne nettoie jamais les
/// anciens : chacun gardait sa copie des deux tours (0,6 Go), soit 5 Go pour
/// neuf `OUT_DIR` mesurés le 6 décembre 2026. On ne relie qu'à des poids **identiques à ceux de ce build**,
/// aux identifiants aléatoires près (`memes_poids`), jamais à ceux d'un
/// autre build qui différeraient (voir `signaler_les_poids`). Le partage vit dans
/// `<target>/poids-partages/` (même disque que `OUT_DIR`) ; `cargo clean`
/// l'efface avec le reste. Tout échec laisse simplement la copie en place.
fn partager_les_poids(modele: &Modele) {
    let poids = chemin_des_poids(modele);
    // OUT_DIR = <target>/<profil>/build/<paquet>-<hash>/out, ou
    // <target>/<profil>/build/<paquet>/<hash>/out selon la version de cargo.
    let Some(cible) = poids
        .ancestors()
        .skip(3)
        .take(3)
        .find(|d| d.file_name() == Some("build".as_ref()))
        .and_then(|build| build.parent()?.parent())
    else {
        return; // disposition inattendue : on garde la copie
    };
    let partage = cible.join("poids-partages");
    if std::fs::create_dir_all(&partage).is_err() {
        return;
    }
    retirer_les_orphelins(&partage);
    let Ok(taille) = std::fs::metadata(&poids).map(|m| m.len()) else {
        return;
    };
    for n in 0.. {
        let candidat = partage.join(format!("{}-{taille}-{n}.bpk", modele.poids));
        if !candidat.exists() {
            // Premier exemplaire de ces poids : il devient la copie partagée.
            match std::fs::hard_link(&poids, &candidat) {
                Ok(()) => return,
                // Un autre build l'a créé entre-temps : on le compare.
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(_) => return,
            }
        }
        if !memes_poids(&poids, &candidat) {
            continue;
        }
        // Remplacement atomique : un lien temporaire, puis un renommage
        // par-dessus les poids générés.
        let temporaire = poids.with_extension("bpk.lien");
        let _ = std::fs::remove_file(&temporaire);
        if std::fs::hard_link(&candidat, &temporaire).is_ok()
            && std::fs::rename(&temporaire, &poids).is_err()
        {
            let _ = std::fs::remove_file(&temporaire);
        }
        return;
    }
}

/// Efface les exemplaires partagés que plus aucun build ne relie (un seul lien,
/// le leur) : il en reste quand un `OUT_DIR` régénère ses poids.
#[cfg(unix)]
fn retirer_les_orphelins(partage: &Path) {
    use std::os::unix::fs::MetadataExt;
    let Ok(entrees) = std::fs::read_dir(partage) else {
        return;
    };
    for entree in entrees.flatten() {
        if entree
            .metadata()
            .is_ok_and(|m| m.is_file() && m.nlink() == 1)
        {
            let _ = std::fs::remove_file(entree.path());
        }
    }
}

#[cfg(not(unix))]
fn retirer_les_orphelins(_partage: &Path) {}

/// Vrai si les deux fichiers portent les mêmes poids : mêmes tenseurs (noms,
/// types, formes, positions) et mêmes données, octet pour octet.
///
/// Seule différence admise : les `param_id` de l'en-tête, des identifiants
/// que `burn-onnx` tire au hasard à chaque génération et qui ne servent qu'à
/// l'optimiseur, jamais à l'inférence. Format burnpack : `NRUB`, version
/// (u16), longueur de l'en-tête (u32), en-tête CBOR où chaque identifiant est
/// la clé texte `param_id` suivie d'un u64 (`0x1b` + 8 octets), puis les
/// données. Tout autre format, ou toute autre différence : faux.
fn memes_poids(a: &Path, b: &Path) -> bool {
    let (Ok(fa), Ok(fb)) = (std::fs::File::open(a), std::fs::File::open(b)) else {
        return false;
    };
    let (mut fa, mut fb) = (
        std::io::BufReader::with_capacity(1 << 20, fa),
        std::io::BufReader::with_capacity(1 << 20, fb),
    );
    let (Some(ea), Some(eb)) = (en_tete_masque(&mut fa), en_tete_masque(&mut fb)) else {
        return false;
    };
    if ea != eb {
        return false;
    }
    let (mut ba, mut bb) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    loop {
        let (Ok(na), Ok(nb)) = (lire_plein(&mut fa, &mut ba), lire_plein(&mut fb, &mut bb)) else {
            return false;
        };
        if na != nb || ba[..na] != bb[..nb] {
            return false;
        }
        if na == 0 {
            return true;
        }
    }
}

/// Le préambule et l'en-tête d'un burnpack, `param_id` mis à zéro ; `None`
/// si ce n'est pas un burnpack lisible.
fn en_tete_masque(lecteur: &mut impl std::io::Read) -> Option<Vec<u8>> {
    let mut preambule = [0u8; 10];
    lecteur.read_exact(&mut preambule).ok()?;
    if &preambule[..4] != b"NRUB" {
        return None;
    }
    let longueur = u32::from_le_bytes(preambule[6..10].try_into().ok()?) as usize;
    let mut en_tete = vec![0u8; 10 + longueur];
    en_tete[..10].copy_from_slice(&preambule);
    lecteur.read_exact(&mut en_tete[10..]).ok()?;
    const CLE: &[u8] = b"hparam_id\x1b";
    let mut i = 10;
    while let Some(j) = en_tete[i..].windows(CLE.len()).position(|w| w == CLE) {
        let debut = i + j + CLE.len();
        let fin = (debut + 8).min(en_tete.len());
        en_tete[debut..fin].fill(0);
        i = fin;
    }
    Some(en_tete)
}

/// Remplit `tampon` autant que possible ; 0 à la fin du fichier.
fn lire_plein(lecteur: &mut impl std::io::Read, tampon: &mut [u8]) -> std::io::Result<usize> {
    let mut lu = 0;
    while lu < tampon.len() {
        match lecteur.read(&mut tampon[lu..])? {
            0 => break,
            n => lu += n,
        }
    }
    Ok(lu)
}

/// Publie le chemin des poids générés, pour que le binaire les retrouve.
///
/// `burn-onnx` les laisse dans `OUT_DIR` et code en dur ce chemin absolu dans
/// le `Default` du modèle — inutilisable dès que le binaire quitte la machine
/// de build. `Embedder::charger`/`EmbedderTexte::charger` lisent donc une
/// variable d'environnement `RM_POIDS_<NOM>` en priorité : c'est le seul
/// chemin qui désigne à coup sûr les poids allant avec le code exécuté.
///
/// **Des poids venus d'un autre build ne provoquent aucune erreur** — Burn
/// charge ce qu'il reconnaît et laisse le reste à l'initialisation, d'où des
/// empreintes silencieusement fausses. C'est ce que vérifie l'exemple
/// `empreinte_reference` côté audio.
fn signaler_les_poids(modele: &Modele) {
    let poids = chemin_des_poids(modele);
    println!(
        "cargo:rustc-env=RM_POIDS_{}={}",
        variable(modele.poids),
        poids.display()
    );
}

fn variable(poids: &str) -> String {
    poids.to_uppercase().replace('-', "_")
}

/// Dépose les poids frais dans `models/`, où `apps/desktop/tauri.conf.json` les
/// déclare comme ressource du paquet.
///
/// **Seulement en `release`, et toujours en écrasant.** Voir la documentation
/// de l'ancienne version mono-modèle de cette fonction pour le pourquoi
/// (bogue passé : comparer les tailles pour éviter la copie la sautait
/// toujours, tous les `.bpk` faisant la même taille).
fn deposer_pour_le_paquet(modele: &Modele) {
    if std::env::var("PROFILE").as_deref() != Ok("release") {
        return;
    }
    let source = chemin_des_poids(modele);
    let dossier = Path::new("../../models");
    if !dossier.is_dir() {
        return;
    }
    if let Err(e) = std::fs::copy(&source, dossier.join(format!("{}.bpk", modele.poids))) {
        println!("cargo:warning=poids non recopiés ({}) : {e}", modele.poids);
    }
}
