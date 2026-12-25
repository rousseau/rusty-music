// SPDX-License-Identifier: GPL-3.0-or-later
//! Commandes d'Explorer : la carte (`carte`), le voisinage et les familles
//! (`voisinage`), Lama (`lama`), et ce qu'ils partagent (empreintes,
//! centroïdes, graphe des albums).

use super::*;

mod aura;
mod balade;
mod carte;
mod lama;
mod lieux;
pub(crate) mod modele_local;
mod relief;
mod traces;
mod voisinage;

pub(crate) use aura::{aura, entretenir_aura, EtatAura};
// La description de `aura` pour `types_commandes` : les autres modules
// passent par `*`, qui l'emporte avec la commande.
#[cfg(test)]
pub(crate) use aura::__specta__fn__aura;
pub(crate) use balade::*;
pub(crate) use carte::*;
pub(crate) use lama::*;
pub(crate) use lieux::*;
#[cfg(test)]
pub(crate) use modele_local::{
    __specta__fn__lama_telechargement_state, __specta__fn__lama_telecharger,
};
pub(crate) use modele_local::{
    lama_telechargement_state, lama_telecharger, EtatTelechargementLama,
};
pub(crate) use relief::*;
pub(crate) use traces::*;
pub(crate) use voisinage::*;

/// Charge les empreintes si elles ont changé depuis la dernière fois.
///
/// Elles pèsent 55 Mo sur la bibliothèque complète : on ne les relit pas à
/// chaque requête, mais elles bougent tant que l'analyse tourne.
pub(crate) fn charger_vecteurs(etat: &State<Etat>) -> Result<Arc<Vec<Empreinte>>, String> {
    let lib = verrou(&etat.lib);
    let mut cache = verrou(&etat.vecteurs);
    // L'état des empreintes, pas des points de la carte : ces derniers
    // excluent les morceaux pas encore projetés, et pendant une analyse les
    // deux nombres diffèrent en permanence — le cache se croirait alors
    // périmé à chaque appel, et le graphe se reconstruirait à chaque chemin.
    let version = lib
        .version_empreintes(rusty_music_analysis::passe::MODELE)
        .map_err(echec)?;
    cache.touche = Some(Instant::now());
    if let Some((_, v)) = cache.valeur.as_ref().filter(|(v, _)| *v == version) {
        return Ok(Arc::clone(v));
    }
    let neuf = Arc::new(
        lib.embeddings(rusty_music_analysis::passe::MODELE)
            .map_err(echec)?,
    );
    tracing::info!(n = neuf.len(), "empreintes chargées");
    cache.valeur = Some((version, Arc::clone(&neuf)));
    Ok(neuf)
}

/// Résumé d'un jeu d'empreintes : ce qui dit si un graphe construit dessus vaut
/// encore. Le nombre seul ne le dit pas — un morceau peut en remplacer un autre.
/// Quelques composantes par vecteur suffisent à les distinguer ; les lire
/// toutes coûterait 55 Mo de parcours à chaque chemin.
pub(crate) fn signature(vecteurs: &[Empreinte]) -> u64 {
    rusty_music_core::db::empreinte_fnv(vecteurs.iter().flat_map(|(id, v)| {
        id.to_le_bytes()
            .into_iter()
            .chain(v.iter().take(4).flat_map(|x| x.to_le_bytes()))
    }))
}

/// Centroïdes d'empreinte par album et leurs métadonnées, mis en cache
/// ensemble — mode Explorer → Anneau. Contrairement à `construire_graphe`,
/// pas de verrou de construction séparé : `album_embeddings`/`albums_annotes`
/// ne font qu'agréger du SQL, pas un balayage O(n²) — voir leur documentation
/// côté cœur.
pub(crate) fn charger_centroides_albums(
    etat: &State<Etat>,
) -> Result<(Arc<CentroidesAlbums>, Arc<NoeudsAlbums>), String> {
    let lib = verrou(&etat.lib);
    let version = lib
        .version_empreintes(rusty_music_analysis::passe::MODELE)
        .map_err(echec)?;

    let mut cache = verrou(&etat.album_centroides);
    let a_jour = cache.valeur.as_ref().is_some_and(|(v, _, _)| *v == version);
    if !a_jour {
        let debut = std::time::Instant::now();
        let centroides = Arc::new(
            lib.album_embeddings(rusty_music_analysis::passe::MODELE)
                .map_err(echec)?,
        );
        let noeuds = Arc::new(
            lib.albums_annotes(rusty_music_analysis::passe::MODELE)
                .map_err(echec)?
                .into_iter()
                .map(|a| (a.id, a))
                .collect::<HashMap<_, _>>(),
        );
        tracing::info!(
            albums = centroides.len(),
            ms = debut.elapsed().as_millis(),
            "centroïdes d'albums"
        );
        cache.valeur = Some((version, centroides, noeuds));
    }
    let (_, c, no) = cache.valeur.as_ref().expect("vient d'être posé");
    let (c, no) = (Arc::clone(c), Arc::clone(no));
    // Touché à chaque appel, coup au but compris — même raison que
    // `construire_graphe` : un cache très sollicité mais jamais reconstruit
    // ne doit pas sembler inactif à `liberer_si_inactif`.
    cache.touche = Some(Instant::now());
    Ok((c, no))
}

/// Le curseur « voisins » du rail plafonne à 20 (voir `index.html`) : le
/// graphe des albums doit couvrir au moins ça pour que `Graphe::voisins`
/// puisse rendre le maximum demandé, pas seulement ce qu'il faut au fond
/// permanent.
pub(crate) const ANNEAU_K_MAX: usize = 20;

/// Construit (ou retrouve en cache) le graphe des k plus proches albums —
/// voir `Etat::album_graphe`. Balayage complet sur les centroïdes, pas sur
/// les 27 000 morceaux : quelques milliers de nœuds, une fraction de seconde
/// même à plusieurs cœurs de moins que `construire_graphe`.
pub(crate) fn charger_graphe_albums(
    etat: &State<Etat>,
    centroides: &Arc<Vec<(i64, Vec<f32>)>>,
) -> Result<Arc<Graphe>, String> {
    let signature = signature(centroides);
    let mut cache = verrou(&etat.album_graphe);
    if let Some((s, g)) = cache.valeur.as_ref() {
        if *s == signature {
            let g = Arc::clone(g);
            cache.touche = Some(Instant::now());
            return Ok(g);
        }
    }
    let debut = std::time::Instant::now();
    let g = Arc::new(Graphe::construire(
        centroides,
        ANNEAU_K_MAX,
        coeurs_arriere_plan(),
    ));
    tracing::info!(
        albums = centroides.len(),
        ms = debut.elapsed().as_millis(),
        "graphe des albums"
    );
    cache.valeur = Some((signature, Arc::clone(&g)));
    cache.touche = Some(Instant::now());
    Ok(g)
}

/// `(fait, total)` du balayage qui construit le graphe des voisins.
///
/// `total == 0` : rien en cours — jamais construit, ou déjà en cache et donc
/// instantané. L'interface sonde ça pendant l'attente de la première playlist
/// « dans l'esprit de » pour montrer une jauge plutôt qu'une roulette muette.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn graphe_progress(etat: State<Etat>) -> (i64, i64) {
    (
        etat.graphe_fait.load(Ordering::Relaxed) as i64,
        etat.graphe_total.load(Ordering::Relaxed) as i64,
    )
}

/// Combien de morceaux restent à analyser — pour dire où en est la carte.
#[tauri::command(async)]
#[cfg_attr(test, specta::specta)]
pub(crate) fn map_progress(etat: State<Etat>) -> Result<(i64, i64), String> {
    let lib = verrou(&etat.lib);
    let total = lib.count().map_err(echec)?;
    let restants = lib
        .pending_analysis(rusty_music_analysis::passe::MODELE, i64::MAX)
        .map_err(echec)?
        .len() as i64;
    Ok((total - restants, total))
}

#[cfg(test)]
mod tests_signature {
    use super::signature;

    #[test]
    fn un_morceau_remplace_change_la_signature() {
        let avant = vec![(1, vec![0.1, 0.2]), (2, vec![0.3, 0.4])];
        let autre_id = vec![(1, vec![0.1, 0.2]), (3, vec![0.3, 0.4])];
        let autre_son = vec![(1, vec![0.1, 0.2]), (2, vec![0.3, 0.5])];
        assert_eq!(signature(&avant), signature(&avant.clone()));
        assert_ne!(signature(&avant), signature(&autre_id));
        assert_ne!(signature(&avant), signature(&autre_son));
    }
}
