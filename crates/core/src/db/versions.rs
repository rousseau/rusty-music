// SPDX-License-Identifier: GPL-3.0-or-later
//! Les autres versions d'un morceau présentes dans la bibliothèque
//! ([`crate::versions`]).

use super::*;
use crate::versions::{
    album_live, decouper, meme_artiste, meme_enregistrement, Comparaison, Nature, Titre,
};

/// Une autre version du morceau demandé.
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[derive(Debug, Clone, serde::Serialize)]
pub struct Version {
    pub piste: TrackRow,
    /// Ce que son titre ou son album en dit ; vide pour une version studio.
    pub natures: Vec<Nature>,
    pub meme_artiste: bool,
    /// MusicBrainz y voit la même œuvre. Faux : seul le titre les rapproche.
    pub confirmee: bool,
    /// L'enregistrement MusicBrainz du fichier : pour demander son œuvre.
    pub enregistrement: Option<String>,
}

/// Ce que MusicBrainz a dit des enregistrements, par identifiant.
#[derive(Debug, Clone, Default)]
pub struct Oeuvres {
    /// De la même œuvre que le morceau : rapprochés même si le titre diffère.
    pub meme: HashSet<String>,
    /// D'une autre œuvre : des homonymes, écartés.
    pub autre: HashSet<String>,
}

struct Candidat {
    version: Version,
    vecteur: Option<Vec<f32>>,
}

impl Library {
    /// Les autres versions du morceau `id` : même chanson, autre
    /// enregistrement. Celles du même artiste d'abord, puis les reprises
    /// confirmées, puis les morceaux de même titre ; par année.
    ///
    /// Un balayage des titres (une chaîne courte par morceau), rien en base.
    /// `model` : les empreintes qui aident à reconnaître un doublon.
    pub fn autres_versions(&self, id: i64, model: &str, oeuvres: &Oeuvres) -> Result<Vec<Version>> {
        let Some(piste) = self.track(id)? else {
            return Ok(Vec::new());
        };
        let cle = decouper(piste.title.as_deref().unwrap_or("")).cle;
        if cle.is_empty() && oeuvres.meme.is_empty() {
            return Ok(Vec::new());
        }

        let mut stmt = self
            .conn
            .prepare("SELECT id, title, mb_recording_id FROM tracks WHERE title IS NOT NULL")?;
        let mut lignes = stmt.query([])?;
        let mut retenus: Vec<(i64, Option<String>)> = Vec::new();
        let mut depart = None;
        while let Some(r) = lignes.next()? {
            let autre: i64 = r.get(0)?;
            let enregistrement: Option<String> = r.get(2)?;
            if autre == id {
                depart = enregistrement;
                continue;
            }
            let dit = |s: &HashSet<String>| enregistrement.as_ref().is_some_and(|e| s.contains(e));
            if dit(&oeuvres.autre) {
                continue;
            }
            let titre = r.get_ref(1)?.as_str().unwrap_or("");
            if dit(&oeuvres.meme) || (!cle.is_empty() && decouper(titre).cle == cle) {
                retenus.push((autre, enregistrement));
            }
        }
        if retenus.is_empty() {
            return Ok(Vec::new());
        }

        let ici = self.candidat(piste.clone(), depart, &piste, model, oeuvres)?;
        let mut candidats = Vec::with_capacity(retenus.len());
        for (autre, enregistrement) in retenus {
            if let Some(t) = self.track(autre)? {
                candidats.push(self.candidat(t, enregistrement, &piste, model, oeuvres)?);
            }
        }
        candidats.sort_by_key(|c| {
            let v = &c.version;
            (
                !v.meme_artiste,
                !v.confirmee,
                v.piste.year.unwrap_or(i64::MAX),
                v.piste.id,
            )
        });

        // Chaque enregistrement une seule fois, et jamais celui qu'on écoute.
        let mut gardes: Vec<Candidat> = Vec::new();
        for c in candidats {
            if !double(&ici, &c) && !gardes.iter().any(|g| double(g, &c)) {
                gardes.push(c);
            }
        }
        Ok(gardes.into_iter().map(|c| c.version).collect())
    }

    /// Le nom de l'enregistrement MusicBrainz d'un morceau, s'il en porte un.
    pub fn enregistrement(&self, id: i64) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT mb_recording_id FROM tracks WHERE id = ?1",
                params![id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten())
    }

    fn candidat(
        &self,
        piste: TrackRow,
        enregistrement: Option<String>,
        depart: &TrackRow,
        model: &str,
        oeuvres: &Oeuvres,
    ) -> Result<Candidat> {
        let Titre { mut natures, .. } = decouper(piste.title.as_deref().unwrap_or(""));
        if !natures.contains(&Nature::Live) && self.sur_un_live(&piste)? {
            natures.push(Nature::Live);
            natures.sort();
        }
        let vecteur = self
            .conn
            .query_row(
                "SELECT vector FROM features WHERE track_id = ?1 AND model = ?2",
                params![piste.id, model],
                |r| r.get::<_, Vec<u8>>(0),
            )
            .optional()?
            .map(|blob| {
                let (quads, _) = blob.as_chunks::<4>();
                quads.iter().map(|c| f32::from_le_bytes(*c)).collect()
            });
        let meme_mbid = piste.artist_mbid.is_some() && piste.artist_mbid == depart.artist_mbid;
        Ok(Candidat {
            version: Version {
                natures,
                meme_artiste: meme_mbid
                    || meme_artiste(
                        piste.artist.as_deref().unwrap_or(""),
                        depart.artist.as_deref().unwrap_or(""),
                    ),
                confirmee: enregistrement
                    .as_ref()
                    .is_some_and(|e| oeuvres.meme.contains(e)),
                enregistrement,
                piste,
            },
            vecteur,
        })
    }

    /// Le morceau est sur un album enregistré en public : son titre le dit, ou
    /// MusicBrainz (types secondaires de l'album).
    fn sur_un_live(&self, t: &TrackRow) -> Result<bool> {
        let Some(album) = t.album.as_deref() else {
            return Ok(false);
        };
        if album_live(album) {
            return Ok(true);
        }
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM tracks t JOIN mb_release_groups r
                             ON r.artist_mbid = t.mb_album_artist_id
                            AND r.title_norm = titre_normalise(t.album)
                            WHERE t.id = ?1 AND r.secondary_types LIKE '%Live%')",
            params![t.id],
            |r| r.get(0),
        )?)
    }
}

/// Deux candidats qui portent le même enregistrement.
fn double(a: &Candidat, b: &Candidat) -> bool {
    let (va, vb) = (&a.version, &b.version);
    let nom = |t: &TrackRow| t.artist.clone().unwrap_or_default();
    let distance2 = match (&a.vecteur, &b.vecteur) {
        (Some(x), Some(y)) if x.len() == y.len() => {
            Some(x.iter().zip(y).map(|(p, q)| (p - q) * (p - q)).sum())
        }
        _ => None,
    };
    meme_enregistrement(&Comparaison {
        enregistrements: (va.enregistrement.as_deref(), vb.enregistrement.as_deref()),
        natures: (&va.natures, &vb.natures),
        durees_ms: (va.piste.duration_ms, vb.piste.duration_ms),
        meme_artiste: (va.piste.artist_mbid.is_some()
            && va.piste.artist_mbid == vb.piste.artist_mbid)
            || meme_artiste(&nom(&va.piste), &nom(&vb.piste)),
        meme_album: va.piste.album.is_some() && va.piste.album == vb.piste.album,
        distance2,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ajoute(lib: &Library, n: i64, artiste: &str, album: &str, titre: &str, s: i64) -> i64 {
        lib.upsert(&TrackMeta {
            path: format!("/m/{n}.mp3").into(),
            title: Some(titre.into()),
            artist: Some(artiste.into()),
            album: Some(album.into()),
            year: Some(1990 + n),
            duration_ms: Some(s * 1000),
            mb_recording_id: Some(format!("r{n}")),
            ..Default::default()
        })
        .unwrap()
    }

    fn noms(v: &[Version]) -> Vec<(i64, bool, bool)> {
        v.iter()
            .map(|v| (v.piste.id, v.meme_artiste, v.confirmee))
            .collect()
    }

    #[test]
    fn autres_versions_sans_doublons_ni_homonymes_ecartes() {
        let lib = Library::open_in_memory().unwrap();
        let studio = ajoute(&lib, 1, "Untel", "Disque", "Paris", 200);
        let _best_of = ajoute(&lib, 2, "Untel", "Best of", "Paris (Remastered)", 201);
        let live = ajoute(&lib, 3, "Untel", "Live at Leeds", "Paris", 200);
        let demo = ajoute(&lib, 4, "Untel", "Coffret", "Paris (Demo)", 150);
        let reprise = ajoute(&lib, 5, "Unetelle", "Chansons", "Paris", 240);
        let homonyme = ajoute(&lib, 6, "Tiers", "Villes", "Paris", 300);
        let autre_titre = ajoute(&lib, 7, "Quart", "Ailleurs", "Parigi", 210);
        ajoute(&lib, 8, "Untel", "Disque", "Lyon", 200);

        let v = lib
            .autres_versions(studio, "clap", &Oeuvres::default())
            .unwrap();
        assert_eq!(
            noms(&v),
            [
                (live, true, false),
                (demo, true, false),
                (reprise, false, false),
                (homonyme, false, false),
            ]
        );
        assert_eq!(v[0].natures, [Nature::Live], "l'album est un live");

        // MusicBrainz tranche : l'homonyme part, la reprise d'un autre titre
        // arrive.
        let dit = |ids: &[i64]| ids.iter().map(|i| format!("r{i}")).collect();
        let v = lib
            .autres_versions(
                studio,
                "clap",
                &Oeuvres {
                    meme: dit(&[1, 5, 7]),
                    autre: dit(&[6]),
                },
            )
            .unwrap();
        assert_eq!(
            noms(&v),
            [
                (live, true, false),
                (demo, true, false),
                (reprise, false, true),
                (autre_titre, false, true),
            ]
        );

        // Depuis le live, la version studio, une seule fois.
        let v = lib
            .autres_versions(live, "clap", &Oeuvres::default())
            .unwrap();
        assert_eq!(
            v.iter()
                .filter(|v| v.natures.is_empty() && v.meme_artiste)
                .count(),
            1
        );
        assert_eq!(v[0].piste.id, studio);
    }

    #[test]
    fn le_son_reconnait_un_doublon_que_la_duree_separe() {
        let lib = Library::open_in_memory().unwrap();
        let a = ajoute(&lib, 1, "Untel", "Disque", "Paris", 200);
        let b = ajoute(&lib, 2, "Untel", "Best of", "Paris", 208);
        let trouve = |lib: &Library| {
            lib.autres_versions(a, "clap", &Oeuvres::default())
                .unwrap()
                .len()
        };
        assert_eq!(trouve(&lib), 1);
        lib.save_features(a, "clap", &[1.0, 0.0], 0.0, 0.0, 0)
            .unwrap();
        lib.save_features(b, "clap", &[1.0, 0.001], 0.0, 0.0, 0)
            .unwrap();
        assert_eq!(trouve(&lib), 0);
    }

    #[test]
    fn un_morceau_inconnu_ou_sans_titre_na_pas_de_version() {
        let lib = Library::open_in_memory().unwrap();
        let a = ajoute(&lib, 1, "Untel", "Disque", "Intro", 60);
        ajoute(&lib, 2, "Untel", "Autre", "Intro", 90);
        for id in [a, 999] {
            assert!(lib
                .autres_versions(id, "clap", &Oeuvres::default())
                .unwrap()
                .is_empty());
        }
    }
}
