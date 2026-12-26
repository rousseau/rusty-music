// SPDX-License-Identifier: GPL-3.0-or-later
//! Les autres versions d'une chanson : live, acoustique, remix, démo, et la
//! même chanson chez un autre artiste (« Autour », au centre du Parcours).
//!
//! **Ce module ne lit que des titres.** Il sépare d'un titre ce qui nomme la
//! chanson (la clé) de ce qui nomme la version (« (Live at …) », « - Acoustic
//! Version »), et dit quand deux fichiers portent le **même enregistrement** :
//! un doublon, un remaster ou le morceau repris sur un best of ne sont pas
//! d'autres versions. La requête est dans [`crate::db`]
//! (`Library::autres_versions`).
//!
//! Même titre ne veut pas dire même chanson dès qu'on change d'artiste : seule
//! l'œuvre MusicBrainz le dit. Sans elle, l'interface écrit « même titre »,
//! jamais « reprise ».

use crate::texte::sans_accent;

/// Ce qu'une mention du titre (ou de l'album, pour un live) dit de la version.
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Nature {
    Live,
    Session,
    Acoustique,
    Remix,
    Demo,
    Instrumental,
    ACappella,
    Prise,
    Courte,
    Longue,
    Reprise,
    /// Une « version » que rien ne précise mieux (« Piano Version »).
    Autre,
}

/// Un titre découpé : la chanson, et ce qui est dit de la version.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Titre {
    /// La chanson, réduite à ses lettres et chiffres. Vide si le titre n'en a
    /// pas ou n'en nomme aucune (« Intro », « Allegro »).
    pub cle: String,
    /// Triées, sans répétition.
    pub natures: Vec<Nature>,
}

/// Les mots d'un texte : minuscules, sans accent ni apostrophe, « & » écrit
/// « and ».
fn mots(s: &str) -> Vec<String> {
    let mut t = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            // Accents décomposés (noms venus de macOS) et apostrophes.
            '\u{300}'..='\u{36f}' | '\'' | '’' | '‘' | '`' | '´' => {}
            '&' | '+' => t.push_str(" and "),
            'œ' | 'Œ' => t.push_str("oe"),
            'æ' | 'Æ' => t.push_str("ae"),
            c => {
                let c = sans_accent(c);
                if c.is_alphanumeric() {
                    t.extend(c.to_lowercase());
                } else {
                    t.push(' ');
                }
            }
        }
    }
    t.split_whitespace().map(str::to_string).collect()
}

fn est_nombre(m: &str) -> bool {
    m.bytes().all(|b| b.is_ascii_digit())
}

const INVITE: [&str; 3] = ["feat", "ft", "featuring"];

/// Ce que dit une parenthèse ou une fin après « - ». `None` : elle fait partie
/// du titre. Une liste vide : une mention qui ne change pas la version
/// (invité, remaster, « Album Version »).
///
/// Prudent avec les mots qui sont aussi des mots de chansons : « (Live Your
/// Life) », « (Take Me Home) » ou « (Cover Me) » restent dans le titre.
fn mention(texte: &str) -> Option<Vec<Nature>> {
    let w = mots(texte);
    let w: Vec<&str> = w.iter().map(String::as_str).collect();
    let (premier, dernier) = (*w.first()?, *w.last()?);
    if INVITE.contains(&premier) {
        return Some(Vec::new());
    }
    let a = |m: &str| w.contains(&m);
    let suite = |m: &str, n: &str| w.windows(2).any(|p| p[0] == m && p[1] == n);
    // « version », « mix », « edit » : en tête (« version longue ») ou en fin
    // (« Radio Edit »), pas au milieu d'une phrase.
    let version = dernier == "version" || premier == "version";
    let mix = dernier == "mix" || suite("mix", "version") || suite("mix", "edit");
    let edit = dernier == "edit";
    let precise = version || mix || edit;

    let mut n = Vec::new();
    if vaut_live(&w) {
        n.push(Nature::Live);
    }
    if a("session") || a("sessions") {
        n.push(Nature::Session);
    }
    if a("acoustic") || a("acoustique") || a("unplugged") {
        n.push(Nature::Acoustique);
    }
    let remix = ["remix", "remixed", "remixe", "rmx", "rework"]
        .iter()
        .any(|m| a(m))
        || (a("dub") && (w.len() == 1 || precise));
    if remix {
        n.push(Nature::Remix);
    }
    if a("demo") || a("demos") || a("maquette") {
        n.push(Nature::Demo);
    }
    if a("instrumental") || a("instrumentale") || a("karaoke") {
        n.push(Nature::Instrumental);
    }
    if a("acapella") || a("acappella") || suite("a", "cappella") || suite("a", "capella") {
        n.push(Nature::ACappella);
    }
    if a("outtake")
        || a("alternate")
        || (a("alternative") && precise)
        || (precise && (a("early") || a("rough")))
        || w.windows(2)
            .any(|p| (p[0] == "take" || p[0] == "prise") && est_nombre(p[1]))
    {
        n.push(Nature::Prise);
    }
    if edit || (precise && (a("radio") || a("single") || a("short") || a("courte"))) {
        n.push(Nature::Courte);
    }
    if precise && (a("extended") || a("long") || a("longue") || suite("12", "inch")) {
        n.push(Nature::Longue);
    }
    if a("reprise") || dernier == "cover" || suite("cover", "of") || suite("cover", "version") {
        n.push(Nature::Reprise);
    }
    if !n.is_empty() {
        n.sort();
        n.dedup();
        return Some(n);
    }

    // Le même enregistrement, autrement gravé.
    let grave = w.iter().any(|m| m.starts_with("remaster"))
        || suite("bonus", "track")
        || matches!(w[..], ["mono"] | ["stereo"] | ["explicit"] | ["bonus"])
        || (precise
            && ["album", "original", "lp", "mono", "stereo", "explicit"]
                .iter()
                .any(|m| a(m)));
    if grave {
        return Some(Vec::new());
    }
    // « (DJ Untel Mix) » est un remix ; « (Piano Version) », une version.
    if mix {
        return Some(vec![Nature::Remix]);
    }
    version.then(|| vec![Nature::Autre])
}

/// « Live », mais pas « Live Your Life » ni « How We Live ».
fn vaut_live(w: &[&str]) -> bool {
    const APRES: [&str; 11] = [
        "at", "in", "from", "on", "a", "au", "aux", "en", "version", "session", "sessions",
    ];
    const AVEC: [&str; 9] = [
        "recorded",
        "recording",
        "acoustic",
        "version",
        "bbc",
        "kexp",
        "remaster",
        "remastered",
        "concert",
    ];
    let public = w.windows(2).any(|p| {
        matches!(
            (p[0], p[1]),
            ("en" | "in", "concert") | ("en", "public" | "vivo") | ("ao", "vivo")
        )
    });
    public
        || w.iter().position(|m| *m == "live").is_some_and(|i| {
            w.len() == 1
                || (i == 0 && APRES.contains(&w[1]))
                || w.iter().any(|m| AVEC.contains(m) || est_nombre(m))
        })
}

/// Un album enregistré en public, d'après son titre (« Live at … », « … (Live) »).
pub fn album_live(album: &str) -> bool {
    let w = mots(album);
    let w: Vec<&str> = w.iter().map(String::as_str).collect();
    let en_tete = w.first() == Some(&"live") && w.len() > 1 && vaut_live(&w);
    let lieu = w
        .windows(2)
        .any(|p| p[0] == "live" && matches!(p[1], "at" | "from"));
    let concert = !w.contains(&"live") && vaut_live(&w);
    // « Beograd Live », « Untel Live: … », et l'album qui s'appelle « Live ».
    let debut = mots(album.split(':').next().unwrap_or(""));
    let en_fin = debut.last().is_some_and(|m| m == "live")
        && (debut.len() < 2
            || !["to", "we", "you", "i", "they", "and", "will", "can", "long"]
                .contains(&debut[debut.len() - 2].as_str()));
    let (_, parties) = parentheses(album);
    let fin = album.rsplit_once([':', '-', '–', '—']).map(|(_, f)| f);
    en_tete
        || en_fin
        || lieu
        || concert
        || w.contains(&"unplugged")
        || parties
            .iter()
            .map(String::as_str)
            .chain(fin)
            .any(|p| vaut_live(&mots(p).iter().map(String::as_str).collect::<Vec<_>>()))
}

/// Sépare un titre de ses parenthèses et crochets. Une parenthèse jamais
/// fermée va jusqu'à la fin.
fn parentheses(titre: &str) -> (String, Vec<String>) {
    let (mut dehors, mut parties, mut niveau) = (String::new(), Vec::new(), 0usize);
    for c in titre.chars() {
        match c {
            '(' | '[' => {
                niveau += 1;
                if niveau == 1 {
                    parties.push(String::new());
                    dehors.push(' ');
                }
            }
            ')' | ']' => niveau = niveau.saturating_sub(1),
            c if niveau == 0 => dehors.push(c),
            c => parties.last_mut().expect("ouverte au-dessus").push(c),
        }
    }
    (dehors, parties)
}

/// Des titres que portent des morceaux sans rapport entre eux.
const GENERIQUES: [&str; 46] = [
    "intro",
    "outro",
    "introduction",
    "interlude",
    "untitled",
    "sans",
    "titre",
    "title",
    "main",
    "end",
    "titles",
    "track",
    "piste",
    "prelude",
    "prologue",
    "epilogue",
    "opening",
    "ending",
    "credits",
    "skit",
    "bonus",
    "hidden",
    "silence",
    "overture",
    "ouverture",
    "finale",
    "allegro",
    "allegretto",
    "andante",
    "andantino",
    "adagio",
    "largo",
    "larghetto",
    "lento",
    "presto",
    "moderato",
    "vivace",
    "menuet",
    "menuetto",
    "scherzo",
    "rondo",
    "con",
    "brio",
    "ma",
    "non",
    "troppo",
];

/// « Intro », « Track 3 », « II. Andante con moto »… Un titre fait seulement de
/// chiffres (« 1979 ») n'en est pas un.
fn generique(w: &[String]) -> bool {
    let romain = |m: &str| m.chars().all(|c| matches!(c, 'i' | 'v' | 'x'));
    let mut connu = false;
    w.iter().all(|m| {
        let g =
            GENERIQUES.contains(&m.as_str()) || matches!(m.as_str(), "moto" | "molto" | "assai");
        connu |= g;
        g || est_nombre(m) || romain(m)
    }) && connu
}

/// Découpe un titre : la chanson, et ce qui est dit de la version.
pub fn decouper(titre: &str) -> Titre {
    let mut natures = Vec::new();
    // Les parenthèses d'abord : elles peuvent contenir un « - ».
    let (dehors, parties) = parentheses(titre);
    let mut reste = Vec::new();
    for p in parties {
        match mention(&p) {
            Some(n) => natures.extend(n),
            None => reste.push(p),
        }
    }
    let mut base = dehors.as_str();
    while let Some((debut, fin)) = [" - ", " – ", " — "]
        .iter()
        .filter_map(|t| base.rsplit_once(t))
        .max_by_key(|(d, _)| d.len())
    {
        if mots(fin).is_empty() {
            base = debut;
            continue;
        }
        let Some(n) = mention(fin).filter(|_| !mots(debut).is_empty()) else {
            break;
        };
        natures.extend(n);
        base = debut;
    }
    let mut w = mots(base);
    if let Some(i) = w.iter().position(|m| INVITE.contains(&m.as_str())) {
        if i > 0 {
            w.truncate(i);
        }
    }
    // Ce qui fait partie du titre sans être une mention : « (I Can't Get No)
    // Satisfaction », « Part 1 » et « Part 2 » doivent rester distincts. Où que
    // soit la parenthèse, l'ordre est le même d'un fichier à l'autre.
    for p in &reste {
        w.extend(mots(p));
    }
    if w.is_empty() {
        // Tout le titre était entre parenthèses : c'est lui, la chanson.
        natures.clear();
        w = mots(titre);
    }
    natures.sort();
    natures.dedup();
    let cle = if generique(&w) {
        String::new()
    } else {
        w.concat()
    };
    Titre { cle, natures }
}

/// Le même artiste, aux invités et à l'accompagnement près : « X feat. Y »,
/// « X & The Band », « X Trio ».
pub fn meme_artiste(a: &str, b: &str) -> bool {
    const LIENS: [&str; 14] = [
        "and",
        "et",
        "with",
        "avec",
        "y",
        "und",
        "trio",
        "quartet",
        "quintet",
        "sextet",
        "orchestra",
        "band",
        "group",
        "ensemble",
    ];
    let nom = |s: &str| {
        let mut w = mots(&s.replace([',', ';', '/'], " & "));
        if let Some(i) = w.iter().position(|m| INVITE.contains(&m.as_str())) {
            if i > 0 {
                w.truncate(i);
            }
        }
        if w.len() > 1 && w[0] == "the" {
            w.remove(0);
        }
        w
    };
    let (a, b) = (nom(a), nom(b));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let (court, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    court.concat() == long.concat()
        || (long.starts_with(&court) && LIENS.contains(&long[court.len()].as_str()))
}

/// Ce qu'il faut savoir de deux morceaux de même clé pour dire s'ils sont le
/// même enregistrement.
#[derive(Debug, Clone, Copy)]
pub struct Comparaison<'a> {
    pub enregistrements: (Option<&'a str>, Option<&'a str>),
    pub natures: (&'a [Nature], &'a [Nature]),
    pub durees_ms: (Option<i64>, Option<i64>),
    pub meme_artiste: bool,
    pub meme_album: bool,
    /// Carré de la distance entre empreintes sonores, si les deux existent.
    pub distance2: Option<f32>,
}

/// Le jeu d'une durée d'un encodage à l'autre ; le même que « Doublons
/// probables » (Bibliothèque).
const DUREE_EGALE_MS: i64 = 3_000;
/// Un silence de fin ou un fondu plus court sur un best of.
const DUREE_VOISINE_MS: i64 = 15_000;
/// Indiscernables à l'oreille du modèle (`SEUIL_DOUBLON_D2`).
const SON_EGAL_D2: f32 = 1e-3;
// Les deux seuils suivants viennent d'une base réelle de 27 044 morceaux
// (26 déc. 2026). Deux fichiers au même identifiant d'enregistrement sont à
// moins de 0,098 dans 95 cas sur 100 ; un live et sa version studio, à plus de
// 0,043 dans 95 cas sur 100.
/// En dessous, le même enregistrement malgré quelques secondes d'écart.
const SON_PROCHE_D2: f32 = 0.03;
/// Au-dessus, deux enregistrements, même de durée égale : souvent un live que
/// rien n'annonce.
const SON_DIFFERENT_D2: f32 = 0.1;

/// Doublon, remaster ou reprise sur une compilation : pas une autre version.
pub fn meme_enregistrement(c: &Comparaison) -> bool {
    if let (Some(a), Some(b)) = c.enregistrements {
        if a == b {
            return true;
        }
    }
    // « Live » d'un côté, rien de l'autre : deux versions, quelle que soit la
    // durée.
    if c.natures.0 != c.natures.1 {
        return false;
    }
    let ecart = match c.durees_ms {
        (Some(a), Some(b)) => (a - b).abs(),
        _ => 0,
    };
    let son = |seuil: f32| c.distance2.is_some_and(|d| d < seuil);
    if !c.meme_artiste {
        return son(SON_EGAL_D2) && ecart <= DUREE_VOISINE_MS;
    }
    if son(SON_PROCHE_D2) && ecart <= DUREE_VOISINE_MS {
        return true;
    }
    // Deux concerts peuvent durer autant à la seconde près : il faut en plus
    // le même disque.
    ecart <= DUREE_EGALE_MS
        && c.distance2.is_none_or(|d| d <= SON_DIFFERENT_D2)
        && (!c.natures.0.contains(&Nature::Live) || c.meme_album)
}

/// Un titre d'un ou deux mots : « Home », « Only You ». Chez un autre artiste,
/// c'est presque toujours une autre chanson.
pub fn titre_court(titre: &str) -> bool {
    let (dehors, _) = parentheses(titre);
    mots(&dehors).len() <= 2
}

#[cfg(test)]
mod tests {
    use super::*;
    use Nature::*;

    #[track_caller]
    fn decoupe(titre: &str, chanson: &str, natures: &[Nature]) {
        let t = decouper(titre);
        assert_eq!(t.cle, decouper(chanson).cle, "clé de « {titre} »");
        assert_eq!(t.natures, natures, "natures de « {titre} »");
        assert!(!t.cle.is_empty(), "« {titre} » n'a plus de clé");
    }

    #[test]
    fn une_mention_nomme_la_version_et_quitte_le_titre() {
        decoupe("Paris (Live at Olympia)", "Paris", &[Live]);
        decoupe("Paris - Live", "Paris", &[Live]);
        decoupe("Paris [Live 1994]", "Paris", &[Live]);
        decoupe("Paris (en concert)", "Paris", &[Live]);
        decoupe("Paris (Live Acoustic)", "Paris", &[Live, Acoustique]);
        decoupe("Paris (BBC Session)", "Paris", &[Session]);
        decoupe("Paris (MTV Unplugged)", "Paris", &[Acoustique]);
        decoupe("Paris (Untel Remix)", "Paris", &[Remix]);
        decoupe("Paris (Untel Mix)", "Paris", &[Remix]);
        decoupe("Paris (Démo)", "Paris", &[Demo]);
        decoupe("Paris (De\u{301}mo)", "Paris", &[Demo]);
        decoupe("Paris - Radio Edit", "Paris", &[Courte]);
        decoupe("Paris (version longue)", "Paris", &[Longue]);
        decoupe("Paris (Take 3)", "Paris", &[Prise]);
        decoupe("Paris (Piano Version)", "Paris", &[Autre]);
        decoupe("Paris (feat. Untel) [Live]", "Paris", &[Live]);
    }

    #[test]
    fn un_remaster_ou_un_invite_ne_font_pas_une_version() {
        for t in [
            "Paris (Remastered 2009)",
            "Paris - 2009 Remaster",
            "Paris (Album Version)",
            "Paris (Original Mix)",
            "Paris (feat. Untel)",
            "Paris feat. Untel",
            "Paris (Bonus Track)",
            "PARIS",
        ] {
            decoupe(t, "Paris", &[]);
        }
    }

    #[test]
    fn les_mots_des_chansons_restent_dans_le_titre() {
        for (t, sans) in [
            ("Demain (Live Your Life)", "Demain"),
            ("Demain (How We Live)", "Demain"),
            ("Demain (Take Me Home)", "Demain"),
            ("Demain (Cover Me)", "Demain"),
            ("Demain (Long Road)", "Demain"),
            ("Demain, Pt. 1", "Demain, Pt. 2"),
            ("Demain (Part 1)", "Demain (Part 2)"),
            ("Live Forever", "Forever"),
        ] {
            assert_ne!(decouper(t).cle, decouper(sans).cle, "« {t} »");
            assert_eq!(decouper(t).natures, [], "« {t} »");
        }
        // Un titre entre parenthèses reste un titre.
        assert_eq!(decouper("(Live)").cle, "live");
        // Même chanson malgré l'écriture.
        for (a, b) in [
            ("Don't Stop", "Dont stop"),
            ("Rock & Roll", "Rock and Roll"),
            ("Cœur d’été", "Coeur d'ete"),
        ] {
            assert_eq!(decouper(a).cle, decouper(b).cle);
        }
    }

    #[test]
    fn un_titre_generique_ne_rapproche_rien() {
        for t in [
            "Intro",
            "Interlude 2",
            "Track 03",
            "II. Andante con moto",
            "Outro (Live)",
            "???",
        ] {
            assert_eq!(decouper(t).cle, "", "« {t} »");
        }
        for t in ["1979", "Main Street", "Allegro barbaro", "X"] {
            assert_ne!(decouper(t).cle, "", "« {t} »");
        }
    }

    #[test]
    fn un_titre_court_se_compte_sans_ses_mentions() {
        for t in ["Home", "Only You", "Home (Live at Leeds)"] {
            assert!(titre_court(t), "« {t} »");
        }
        assert!(!titre_court("The Bonny Light Horseman"));
    }

    #[test]
    fn un_album_live_se_lit_dans_son_titre() {
        for t in [
            "Live at Leeds",
            "Live in Paris",
            "Untel (Live)",
            "Untel - Live 1975",
            "MTV Unplugged",
            "Untel en concert",
            "Live",
            "Beograd Live",
            "Untel Live: Coffret",
        ] {
            assert!(album_live(t), "« {t} »");
        }
        for t in [
            "Alive",
            "Live Through This",
            "How to Live",
            "Olive",
            "The Way We Live",
        ] {
            assert!(!album_live(t), "« {t} »");
        }
    }

    #[test]
    fn un_artiste_se_reconnait_a_ses_invites_pres() {
        assert!(meme_artiste("Untel", "Untel feat. Unetelle"));
        assert!(meme_artiste("Untel", "Untel & The Others"));
        assert!(meme_artiste("The Untels", "Untels"));
        assert!(meme_artiste("Jean Untel", "Jean Untel Trio"));
        assert!(!meme_artiste("Jean", "Jean Untel"));
        assert!(!meme_artiste("Untel", "Unetelle"));
        assert!(!meme_artiste("", "Untel"));
    }

    #[test]
    fn un_doublon_nest_pas_une_version() {
        let base = Comparaison {
            enregistrements: (None, None),
            natures: (&[], &[]),
            durees_ms: (Some(200_000), Some(201_500)),
            meme_artiste: true,
            meme_album: false,
            distance2: None,
        };
        // Studio, même durée : le même enregistrement sur un best of.
        assert!(meme_enregistrement(&base));
        // Une autre durée : une autre version, sauf si le son est le même.
        let long = Comparaison {
            durees_ms: (Some(200_000), Some(210_000)),
            ..base
        };
        assert!(!meme_enregistrement(&long));
        assert!(meme_enregistrement(&Comparaison {
            distance2: Some(0.02),
            ..long
        }));
        // La même durée, mais un autre son : un live que rien n'annonce.
        assert!(!meme_enregistrement(&Comparaison {
            distance2: Some(0.4),
            ..base
        }));
        // Live contre studio, à durée égale : deux versions.
        assert!(!meme_enregistrement(&Comparaison {
            natures: (&[], &[Live]),
            ..base
        }));
        // Deux concerts de même durée aussi, à moins du même son.
        let concerts = Comparaison {
            natures: (&[Live], &[Live]),
            ..base
        };
        assert!(!meme_enregistrement(&concerts));
        assert!(meme_enregistrement(&Comparaison {
            meme_album: true,
            ..concerts
        }));
        assert!(meme_enregistrement(&Comparaison {
            distance2: Some(0.01),
            ..concerts
        }));
        // Un autre artiste, à durée égale : une reprise est possible.
        let autre = Comparaison {
            meme_artiste: false,
            ..base
        };
        assert!(!meme_enregistrement(&autre));
        // L'identifiant tranche avant tout le reste.
        assert!(meme_enregistrement(&Comparaison {
            enregistrements: (Some("r1"), Some("r1")),
            natures: (&[], &[Live]),
            ..autre
        }));
    }
}
