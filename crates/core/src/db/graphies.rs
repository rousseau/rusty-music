// SPDX-License-Identifier: GPL-3.0-or-later
//! Une seule graphie par artiste et par album.
//!
//! Tout le logiciel regroupe par le texte exact de l'album et de l'artiste.
//! « Le Peuple de l’Herbe » et « Le Peuple de l'Herbe » y faisaient donc deux
//! artistes, et leurs albums se coupaient en deux. Plutôt que de normaliser
//! chaque requête, on range la base après chaque ingestion : les graphies de
//! même clé ([`cle_graphie`]) prennent celle que portent le plus de morceaux.
//! Les tags des fichiers ne sont pas touchés.

use super::*;
use crate::texte::cle_graphie;

/// Pour chaque clé, les graphies rencontrées et leur nombre de morceaux.
type Graphies<C> = HashMap<C, HashMap<String, i64>>;

/// La graphie la plus portée ; à égalité, la première dans l'ordre du texte,
/// pour que deux passages rendent la même.
fn retenue(graphies: &HashMap<String, i64>) -> &str {
    graphies
        .iter()
        .max_by(|(a, n), (b, m)| n.cmp(m).then_with(|| b.cmp(a)))
        .map(|(nom, _)| nom.as_str())
        .unwrap_or_default()
}

impl Library {
    /// Réunit les graphies d'un même artiste, puis celles d'un même album chez
    /// un même artiste. Rend le nombre de noms réécrits (0 : rien à faire).
    pub fn reunir_graphies(&self) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let n = reunir_artistes(&tx)? + reunir_albums(&tx)?;
        tx.commit()?;
        Ok(n)
    }
}

fn reunir_artistes(conn: &Connection) -> Result<usize> {
    let mut par_cle: Graphies<String> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT nom, COUNT(*) FROM (
             SELECT artist AS nom FROM tracks WHERE artist IS NOT NULL
             UNION ALL
             SELECT album_artist FROM tracks WHERE album_artist IS NOT NULL
         ) GROUP BY nom",
    )?;
    let lignes = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
    for ligne in lignes {
        let (nom, n) = ligne?;
        par_cle.entry(cle_graphie(&nom)).or_default().insert(nom, n);
    }
    let mut reecrits = 0;
    for (_, graphies) in par_cle.iter().filter(|(c, g)| !c.is_empty() && g.len() > 1) {
        let bonne = retenue(graphies);
        for nom in graphies.keys().filter(|n| *n != bonne) {
            for (table, colonne) in [
                ("tracks", "artist"),
                ("tracks", "album_artist"),
                ("album_loudness", "album_artist"),
                ("edition_choisie", "artiste"),
                ("edition_piste", "artiste"),
            ] {
                renommer(conn, table, colonne, nom, bonne, None)?;
            }
            reecrits += 1;
        }
    }
    Ok(reecrits)
}

fn reunir_albums(conn: &Connection) -> Result<usize> {
    // L'artiste tel quel : `reunir_artistes` est passé avant.
    let mut par_cle: Graphies<(String, String)> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT COALESCE(album_artist, artist, ''), album, COUNT(*) FROM tracks
          WHERE album IS NOT NULL GROUP BY 1, 2",
    )?;
    let lignes = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, i64>(2)?,
        ))
    })?;
    for ligne in lignes {
        let (artiste, album, n) = ligne?;
        let cle = (artiste, cle_graphie(&album));
        par_cle.entry(cle).or_default().insert(album, n);
    }
    let mut reecrits = 0;
    for ((artiste, cle), graphies) in &par_cle {
        if cle.is_empty() || graphies.len() < 2 {
            continue;
        }
        let bonne = retenue(graphies);
        for album in graphies.keys().filter(|a| *a != bonne) {
            for (table, de_l_artiste) in [
                ("tracks", "COALESCE(album_artist, artist, '')"),
                ("album_loudness", "album_artist"),
                ("edition_choisie", "artiste"),
                ("edition_piste", "artiste"),
            ] {
                let filtre = Some((de_l_artiste, artiste.as_str()));
                renommer(conn, table, "album", album, bonne, filtre)?;
            }
            reecrits += 1;
        }
    }
    Ok(reecrits)
}

/// Remplace `de` par `vers` dans une colonne, au besoin pour un seul artiste.
/// `OR IGNORE` : la bonne graphie peut déjà avoir sa ligne (gain d'album,
/// édition choisie), et c'est elle qui compte ; l'autre ne sert plus.
fn renommer(
    conn: &Connection,
    table: &str,
    colonne: &str,
    de: &str,
    vers: &str,
    filtre: Option<(&str, &str)>,
) -> Result<()> {
    let (expression, artiste) = filtre.unwrap_or(("''", ""));
    conn.execute(
        &format!(
            "UPDATE OR IGNORE {table} SET {colonne} = ?2
              WHERE {colonne} = ?1 AND {expression} = ?3"
        ),
        params![de, vers, artiste],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn poser(lib: &Library, chemin: &str, artiste: &str, album: &str) {
        lib.upsert(&TrackMeta {
            path: chemin.into(),
            title: Some(chemin.into()),
            artist: Some(artiste.into()),
            album_artist: Some(artiste.into()),
            album: Some(album.into()),
            ..Default::default()
        })
        .unwrap();
    }

    fn albums(lib: &Library) -> Vec<(String, String, i64)> {
        lib.albums(None)
            .unwrap()
            .into_iter()
            .map(|a| (a.artist.unwrap(), a.name, a.tracks))
            .collect()
    }

    #[test]
    fn deux_graphies_font_un_album_et_un_artiste() {
        let lib = Library::open_in_memory().unwrap();
        poser(&lib, "/m/1", "Doolin’", "Angels Are Free");
        poser(&lib, "/m/2", "Doolin’", "Angels are Free");
        poser(&lib, "/m/3", "Doolin’", "Angels Are Free");
        poser(&lib, "/m/4", "Doolin'", "Angels Are Free");
        // Même titre chez un autre : pas touché.
        poser(&lib, "/m/5", "Autre", "angels are free");
        lib.save_album_loudness("Angels Are Free", "Doolin'", -9.0, 1, 1)
            .unwrap();

        assert_eq!(lib.reunir_graphies().unwrap(), 2);
        assert_eq!(
            albums(&lib),
            vec![
                ("Doolin’".into(), "Angels Are Free".into(), 3 + 1),
                ("Autre".into(), "angels are free".into(), 1),
            ]
        );
        let gain: i64 = lib
            .conn
            .query_row(
                "SELECT COUNT(*) FROM album_loudness WHERE album_artist = 'Doolin’'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(gain, 1);
        assert_eq!(
            lib.reunir_graphies().unwrap(),
            0,
            "stable au second passage"
        );
        // La recherche suit.
        assert_eq!(lib.search("Doolin", 10).unwrap().len(), 4);
    }

    #[test]
    fn une_edition_et_un_volume_restent_a_part() {
        let lib = Library::open_in_memory().unwrap();
        for (i, album) in ["In Utero", "In Utero (super deluxe)", "Vol. 1", "Vol. 2"]
            .iter()
            .enumerate()
        {
            poser(&lib, &format!("/m/{i}"), "X", album);
        }
        assert_eq!(lib.reunir_graphies().unwrap(), 0);
        assert_eq!(albums(&lib).len(), 4);
    }
}
