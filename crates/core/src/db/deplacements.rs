// SPDX-License-Identifier: GPL-3.0-or-later
//! Suivre un fichier renommé ou déplacé.
//!
//! La base repère un morceau par son chemin. Un fichier renommé y est donc une
//! disparition et une apparition, et ce qu'on savait de lui (favori, écoutes,
//! playlists, réglages de Pratiquer, analyse) partait avec l'ancien chemin.
//! Au moment de retirer un disparu, on cherche donc le même enregistrement
//! ailleurs dans la bibliothèque, et on lui transmet le tout. Il faut pour cela
//! que les nouveaux fichiers aient été ingérés **avant** ce retrait : le scan et
//! la surveillance procèdent dans cet ordre.

use super::*;

/// Ce qu'est devenu un morceau dont le fichier a disparu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Disparu {
    /// La base ne le connaissait pas.
    Inconnu,
    /// Aucun fichier ne lui correspond : retiré.
    Retire,
    /// Retrouvé à ce chemin, avec tout ce qu'on savait de lui.
    Deplace(PathBuf),
}

/// Ce qu'un élagage a fait.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Elagage {
    pub retires: usize,
    pub deplaces: usize,
}

/// Ce qui identifie un enregistrement indépendamment de son chemin.
struct Signature {
    id: i64,
    chemin: String,
    taille: i64,
    mtime: i64,
    duree: Option<i64>,
    titre: Option<String>,
    artiste: Option<String>,
    album: Option<String>,
    piste: Option<i64>,
}

const COLONNES: &str =
    "id, path, COALESCE(size_bytes, 0), COALESCE(mtime, 0), duration_ms, title, artist, album, track_no";

impl Signature {
    fn lire(r: &rusqlite::Row) -> rusqlite::Result<Self> {
        let chemin: String = r.get(1)?;
        // Sans titre dans les tags, `tags::read` met le nom du fichier : il
        // change avec lui, et ne dit rien de l'enregistrement.
        let nom = Path::new(&chemin)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned());
        Ok(Self {
            id: r.get(0)?,
            taille: r.get(2)?,
            mtime: r.get(3)?,
            duree: r.get(4)?,
            titre: r
                .get::<_, Option<String>>(5)?
                .filter(|t| Some(t) != nom.as_ref()),
            artiste: r.get(6)?,
            album: r.get(7)?,
            piste: r.get(8)?,
            chemin,
        })
    }

    fn nom_de_fichier(&self) -> Option<&std::ffi::OsStr> {
        Path::new(&self.chemin).file_name()
    }

    /// Le même enregistrement ? Taille, durée et tags identiques. Sans titre ni
    /// artiste, deux fichiers sans rapport peuvent s'accorder sur le reste (des
    /// WAV de même longueur) : on exige alors aussi la date, qu'un renommage
    /// ne change pas.
    fn est(&self, autre: &Self) -> bool {
        // Artiste et album à la graphie près : celle de la base a pu être
        // réunie à une autre ([`Library::reunir_graphies`]).
        let cle = |s: &Option<String>| s.as_deref().map(crate::texte::cle_graphie);
        let tags = |s: &Self| (s.titre.clone(), cle(&s.artiste), cle(&s.album), s.piste);
        let anonyme = self.titre.is_none() || self.artiste.is_none();
        self.taille > 0
            && self.taille == autre.taille
            && self.duree == autre.duree
            && tags(self) == tags(autre)
            && (!anonyme || self.mtime == autre.mtime)
    }
}

impl Library {
    /// Retire de la base un morceau dont le fichier a disparu, ou lui rend son
    /// nouveau chemin s'il a été renommé ou déplacé. À l'appelant de s'être
    /// assuré que le fichier manque vraiment.
    pub fn oublier_disparu(&self, chemin: &Path) -> Result<Disparu> {
        let tx = self.conn.unchecked_transaction()?;
        let issue = oublier_dans(&tx, &chemin.to_string_lossy())?;
        tx.commit()?;
        Ok(issue)
    }

    /// Retire les morceaux de `root` dont le fichier a disparu du disque, sauf
    /// ceux qu'on retrouve sous un autre nom ([`Self::oublier_disparu`]).
    ///
    /// Ne supprime que sur une absence avérée (`NotFound`) : un dossier devenu
    /// illisible ou une racine qui bronche remonte une autre erreur, et la
    /// ligne est alors conservée. Mieux vaut une ligne en trop qu'une
    /// bibliothèque vidée par un incident de lecture.
    pub fn prune_missing(&self, root: &Path) -> Result<Elagage> {
        let disparus: Vec<String> = self
            .paths_under(root)?
            .into_iter()
            .filter(|p| {
                matches!(
                    std::fs::symlink_metadata(p),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound
                )
            })
            .collect();

        let mut bilan = Elagage::default();
        let tx = self.conn.unchecked_transaction()?;
        for p in &disparus {
            match oublier_dans(&tx, p)? {
                Disparu::Inconnu => {}
                Disparu::Retire => bilan.retires += 1,
                Disparu::Deplace(_) => bilan.deplaces += 1,
            }
        }
        tx.commit()?;
        Ok(bilan)
    }

    /// Les déplacements suivis depuis le dernier [`Self::effacer_deplacement`],
    /// du plus ancien au plus récent : `(id, ancien, nouveau)`.
    pub fn deplacements(&self) -> Result<Vec<(i64, PathBuf, PathBuf)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, ancien, nouveau FROM deplacement ORDER BY id")?;
        let lignes = stmt
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    PathBuf::from(r.get::<_, String>(1)?),
                    PathBuf::from(r.get::<_, String>(2)?),
                ))
            })?
            .collect::<std::result::Result<_, _>>()?;
        Ok(lignes)
    }

    pub fn effacer_deplacement(&self, id: i64) -> Result<()> {
        self.conn
            .execute("DELETE FROM deplacement WHERE id = ?1", params![id])?;
        Ok(())
    }
}

fn oublier_dans(conn: &Connection, chemin: &str) -> Result<Disparu> {
    let Some(ancien) = conn
        .query_row(
            &format!("SELECT {COLONNES} FROM tracks WHERE path = ?1"),
            params![chemin],
            Signature::lire,
        )
        .optional()?
    else {
        return Ok(Disparu::Inconnu);
    };
    if let Some(nouveau) = retrouver(conn, &ancien)? {
        transmettre(conn, &ancien, &nouveau)?;
        return Ok(Disparu::Deplace(PathBuf::from(nouveau.chemin)));
    }
    conn.execute("DELETE FROM tracks WHERE id = ?1", params![ancien.id])?;
    Ok(Disparu::Retire)
}

/// Le même enregistrement à un autre chemin, présent sur le disque. De
/// plusieurs copies, celle de même date puis de même nom : c'est elle qui a
/// bougé, les autres étaient déjà là.
fn retrouver(conn: &Connection, ancien: &Signature) -> Result<Option<Signature>> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT {COLONNES} FROM tracks WHERE size_bytes = ?1 AND id <> ?2 ORDER BY id DESC"
    ))?;
    let candidats = stmt
        .query_map(params![ancien.taille, ancien.id], Signature::lire)?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(candidats
        .into_iter()
        .filter(|c| ancien.est(c) && Path::new(&c.chemin).is_file())
        .min_by_key(|c| {
            (
                c.mtime != ancien.mtime,
                c.nom_de_fichier() != ancien.nom_de_fichier(),
            )
        }))
}

/// Transmet à `nouveau` tout ce que la base savait d'`ancien`. Il ne reste
/// qu'un morceau : celui qui est analysé, `ancien` si les deux le sont.
fn transmettre(conn: &Connection, ancien: &Signature, nouveau: &Signature) -> Result<()> {
    let (de, vers) = (&ancien.chemin, &nouveau.chemin);
    let analyse = |id: i64| {
        conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM features WHERE track_id = ?1)
                 OR EXISTS (SELECT 1 FROM descriptors WHERE track_id = ?1)",
            params![id],
            |r| r.get::<_, bool>(0),
        )
    };
    if analyse(ancien.id)? || !analyse(nouveau.id)? {
        // Les tags de `nouveau` sont les plus frais ; `added_at` reste celui
        // d'`ancien` : renommer un album n'en fait pas une nouveauté.
        conn.execute(
            "UPDATE tracks SET (title, album_artist, genre, year, disc_no, mtime, a_relire) =
                    (SELECT title, album_artist, genre, year, disc_no, mtime, a_relire
                       FROM tracks WHERE id = ?2)
              WHERE id = ?1",
            params![ancien.id, nouveau.id],
        )?;
        conn.execute("DELETE FROM tracks WHERE id = ?1", params![nouveau.id])?;
        conn.execute(
            "UPDATE tracks SET path = ?2 WHERE id = ?1",
            params![ancien.id, vers],
        )?;
    } else {
        conn.execute("DELETE FROM tracks WHERE id = ?1", params![ancien.id])?;
    }

    for (table, colonne) in [
        ("ecoute", "chemin"),
        ("playlist_piste", "chemin"),
        ("pratique_playlist", "chemin"),
        ("favori", "chemin"),
        ("edition_piste", "path"),
    ] {
        // `OR IGNORE` : les deux copies pouvaient être en favori.
        conn.execute(
            &format!("UPDATE OR IGNORE {table} SET {colonne} = ?2 WHERE {colonne} = ?1"),
            params![de, vers],
        )?;
        conn.execute(
            &format!("DELETE FROM {table} WHERE {colonne} = ?1"),
            params![de],
        )?;
    }

    // Pratiquer : une ligne par morceau et ses tables filles. Si `nouveau` a
    // déjà les siens, on n'y touche pas et ceux d'`ancien` restent en base.
    let pris: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM pratique WHERE path = ?1)",
        params![vers],
        |r| r.get(0),
    )?;
    if !pris {
        // Vérifiées au `COMMIT` : la mère et les filles changent tour à tour.
        conn.execute_batch("PRAGMA defer_foreign_keys = ON")?;
        for table in [
            "pratique",
            "pratique_boucle",
            "pratique_correction",
            "pratique_mesure",
        ] {
            conn.execute(
                &format!("UPDATE {table} SET path = ?2 WHERE path = ?1"),
                params![de, vers],
            )?;
        }
    }

    // La pochette choisie l'est pour un dossier : elle suit s'il n'existe plus.
    if let (Some(avant), Some(apres)) = (Path::new(de).parent(), Path::new(vers).parent()) {
        if avant != apres && !avant.exists() {
            conn.execute(
                "UPDATE OR IGNORE pochette_choix SET dossier = ?2 WHERE dossier = ?1",
                params![avant.to_string_lossy(), apres.to_string_lossy()],
            )?;
        }
    }

    conn.execute(
        "INSERT INTO deplacement(ancien, nouveau) VALUES (?1, ?2)",
        params![de, vers],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Essai {
        dossier: PathBuf,
        lib: Library,
    }

    impl Essai {
        fn nouveau(nom: &str) -> Self {
            let dossier = std::env::temp_dir()
                .join(format!("rusty-deplacements-{nom}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dossier);
            std::fs::create_dir_all(&dossier).unwrap();
            let lib = Library::open_in_memory().unwrap();
            Self { dossier, lib }
        }

        /// Un morceau en base ; `present` : son fichier existe-t-il ?
        fn morceau(&self, nom: &str, present: bool, regler: impl FnOnce(&mut TrackMeta)) -> i64 {
            let path = self.dossier.join(nom);
            if present {
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(&path, b"x").unwrap();
            }
            let mut m = TrackMeta {
                path,
                size_bytes: 1000,
                mtime: 7,
                duration_ms: Some(60_000),
                title: Some("Titre".into()),
                artist: Some("X".into()),
                album: Some("A".into()),
                track_no: Some(1),
                ..Default::default()
            };
            regler(&mut m);
            self.lib.upsert(&m).unwrap()
        }

        fn chemin(&self, nom: &str) -> String {
            self.dossier.join(nom).to_string_lossy().into_owned()
        }

        fn oublier(&self, nom: &str) -> Disparu {
            self.lib.oublier_disparu(&self.dossier.join(nom)).unwrap()
        }

        fn compter(&self, sql: &str, nom: &str) -> i64 {
            self.lib
                .conn
                .query_row(sql, params![self.chemin(nom)], |r| r.get(0))
                .unwrap()
        }
    }

    impl Drop for Essai {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dossier);
        }
    }

    /// La base a réuni les graphies, le fichier déplacé porte encore la sienne.
    #[test]
    fn une_graphie_reunie_n_empeche_pas_de_suivre_un_fichier() {
        let e = Essai::nouveau("graphie");
        e.morceau("a.flac", false, |m| m.artist = Some("Doolin’".into()));
        e.morceau("b.flac", true, |m| m.artist = Some("Doolin'".into()));
        let b = e.dossier.join("b.flac");
        assert_eq!(e.oublier("a.flac"), Disparu::Deplace(b));
    }

    /// Renommé, un morceau garde favori, écoutes, playlists, réglages de
    /// Pratiquer, analyse et date d'ajout.
    #[test]
    fn un_fichier_renomme_garde_son_histoire() {
        let e = Essai::nouveau("histoire");
        let ancien = e.morceau("a.flac", false, |_| {});
        let c = &e.lib.conn;
        let a = e.chemin("a.flac");
        c.execute("UPDATE tracks SET added_at = 42", []).unwrap();
        e.lib.save_embedding(ancien, "m", &[0.1, 0.2]).unwrap();
        e.lib.basculer_favori(&a).unwrap();
        for _ in 0..2 {
            e.lib.noter_ecoute(&a).unwrap();
        }
        c.execute(
            "INSERT INTO playlist_piste(playlist_id, rang, chemin) VALUES (1, 0, ?1)",
            params![a],
        )
        .unwrap();
        c.execute("INSERT INTO pratique(path) VALUES (?1)", params![a])
            .unwrap();
        c.execute(
            "INSERT INTO pratique_boucle(path, rang, nom, debut_s, fin_s) VALUES (?1, 0, 'b', 1, 2)",
            params![a],
        )
        .unwrap();

        e.morceau("b.flac", true, |_| {});
        let b = e.dossier.join("b.flac");
        assert_eq!(e.oublier("a.flac"), Disparu::Deplace(b.clone()));

        assert_eq!(e.lib.count().unwrap(), 1);
        let (id, ajoute): (i64, i64) = c
            .query_row(
                "SELECT id, added_at FROM tracks WHERE path = ?1",
                params![e.chemin("b.flac")],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!((id, ajoute), (ancien, 42));
        assert_eq!(e.lib.count_embeddings("m").unwrap(), 1);
        for (sql, attendu) in [
            ("SELECT COUNT(*) FROM favori WHERE chemin = ?1", 1),
            ("SELECT COUNT(*) FROM ecoute WHERE chemin = ?1", 2),
            ("SELECT COUNT(*) FROM playlist_piste WHERE chemin = ?1", 1),
            ("SELECT COUNT(*) FROM pratique WHERE path = ?1", 1),
            ("SELECT COUNT(*) FROM pratique_boucle WHERE path = ?1", 1),
        ] {
            assert_eq!(e.compter(sql, "b.flac"), attendu, "{sql}");
            assert_eq!(e.compter(sql, "a.flac"), 0, "{sql}");
        }
        // La recherche suit : l'index est tenu par des déclencheurs.
        assert_eq!(e.lib.search("titre", 10).unwrap().len(), 1);

        let suivis = e.lib.deplacements().unwrap();
        assert_eq!(suivis.len(), 1);
        assert_eq!(suivis[0].2, b);
        e.lib.effacer_deplacement(suivis[0].0).unwrap();
        assert!(e.lib.deplacements().unwrap().is_empty());
    }

    /// Rien ne va à un autre morceau, ni à un fichier absent.
    #[test]
    fn un_morceau_different_n_herite_de_rien() {
        let e = Essai::nouveau("different");
        e.morceau("a.flac", false, |_| {});
        e.morceau("titre.flac", true, |m| m.title = Some("Autre".into()));
        e.morceau("duree.flac", true, |m| m.duration_ms = Some(61_000));
        e.morceau("taille.flac", true, |m| m.size_bytes = 1001);
        e.morceau("absent.flac", false, |_| {});
        assert_eq!(e.oublier("a.flac"), Disparu::Retire);
        assert_eq!(e.oublier("a.flac"), Disparu::Inconnu);
        assert_eq!(e.lib.count().unwrap(), 4);
        assert!(e.lib.deplacements().unwrap().is_empty());
    }

    /// Sans tags, le titre est le nom du fichier : il change avec lui. Seule
    /// une date identique permet alors de conclure.
    #[test]
    fn sans_tags_la_date_departage() {
        let e = Essai::nouveau("sans-tags");
        let nu = |titre: &str, mtime| {
            let titre = titre.to_string();
            move |m: &mut TrackMeta| {
                (m.title, m.artist, m.album, m.track_no) = (Some(titre), None, None, None);
                m.mtime = mtime;
            }
        };
        e.morceau("un.wav", false, nu("un", 7));
        e.morceau("etranger.wav", true, nu("etranger", 8));
        e.morceau("deux.wav", true, nu("deux", 7));
        assert_eq!(
            e.oublier("un.wav"),
            Disparu::Deplace(e.dossier.join("deux.wav"))
        );
        e.morceau("trois.wav", false, nu("trois", 9));
        assert_eq!(e.oublier("trois.wav"), Disparu::Retire);
    }

    /// De plusieurs copies, c'est celle de même nom qui a bougé ; et une copie
    /// déjà en favori n'empêche pas de suivre.
    #[test]
    fn la_copie_de_meme_nom_l_emporte() {
        let e = Essai::nouveau("copies");
        e.morceau("A/1.flac", false, |_| {});
        e.morceau("B/1.flac", true, |_| {});
        e.morceau("C/autre.flac", true, |_| {});
        for f in ["A/1.flac", "B/1.flac"] {
            e.lib.basculer_favori(&e.chemin(f)).unwrap();
        }
        assert_eq!(
            e.oublier("A/1.flac"),
            Disparu::Deplace(e.dossier.join("B/1.flac"))
        );
        assert_eq!(
            e.compter("SELECT COUNT(*) FROM favori WHERE chemin = ?1", "B/1.flac"),
            1
        );
        assert_eq!(e.lib.count().unwrap(), 2);
    }
}
