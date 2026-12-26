// SPDX-License-Identifier: GPL-3.0-or-later
//! Rapprochement de textes : ce que la base et l'enrichissement partagent pour
//! reconnaître un titre d'album d'une source à l'autre.

/// Réduit un titre d'album à ce qui permet de le reconnaître.
///
/// Nos fichiers ne portent pas d'identifiant d'album : le rapprochement se
/// fait par le titre, et les titres divergent. « In Utero (super deluxe) » chez
/// nous, « In Utero » chez MusicBrainz ; « Songs of Freedom » contre « Songs Of
/// Freedom ». On retire donc les parenthèses et crochets de fin — qui portent
/// presque toujours une mention d'édition — les accents, la ponctuation et la
/// casse.
pub fn normaliser_titre(titre: &str) -> String {
    let mut s = titre.trim();
    // Répété : « Album (deluxe) [remaster] » porte deux mentions.
    loop {
        let coupe = match s.chars().last() {
            Some(')') => s.rfind('('),
            Some(']') => s.rfind('['),
            _ => None,
        };
        match coupe {
            Some(i) if i > 0 => s = s[..i].trim(),
            _ => break,
        }
    }
    s.chars()
        .filter_map(|c| {
            let c = sans_accent(c);
            c.is_alphanumeric()
                .then(|| c.to_lowercase().next().unwrap_or(c))
        })
        .collect()
}

/// Ce que deux graphies d'un même nom ont en commun : la casse, la forme des
/// apostrophes, guillemets et traits d'union, « & » ou « and » et les espaces
/// n'y comptent pas.
///
/// Volontairement plus stricte que [`normaliser_titre`] : elle sert à confondre
/// deux albums, pas à en chercher un. Accents, ponctuation et parenthèses
/// restent distinctifs (« In Utero » et « In Utero (super deluxe) »).
pub fn cle_graphie(nom: &str) -> String {
    let mut s = String::with_capacity(nom.len());
    for c in nom.chars() {
        match c {
            '’' | '‘' | 'ʼ' | '`' | '´' => s.push('\''),
            '“' | '”' => s.push('"'),
            '‐' | '‑' | '–' | '—' => s.push('-'),
            c => s.extend(c.to_lowercase()),
        }
    }
    s.split_whitespace()
        .map(|m| if m == "&" { "and" } else { m })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Rabat les lettres accentuées les plus courantes sur leur base.
///
/// Écrit à la main plutôt qu'avec une bibliothèque de normalisation Unicode :
/// c'est vingt lignes contre une dépendance, et le besoin se limite aux
/// alphabets latins que portent des titres d'albums.
pub fn sans_accent(c: char) -> char {
    match c {
        'à'..='å' | 'À'..='Å' => 'a',
        'è'..='ë' | 'È'..='Ë' => 'e',
        'ì'..='ï' | 'Ì'..='Ï' => 'i',
        'ò'..='ö' | 'Ò'..='Ö' => 'o',
        'ù'..='ü' | 'Ù'..='Ü' => 'u',
        'ç' | 'Ç' => 'c',
        'ñ' | 'Ñ' => 'n',
        'ý' | 'ÿ' | 'Ý' => 'y',
        autre => autre,
    }
}

#[cfg(test)]
mod tests {
    use super::cle_graphie;

    #[test]
    fn la_cle_ne_confond_que_des_graphies() {
        for (a, b) in [
            ("Le Peuple de l’Herbe", "Le Peuple de l'Herbe"),
            ("‐M‐", "-M-"),
            ("Renegades Of Jazz", "Renegades of Jazz"),
            ("Lemonade & Brownies", "Lemonade  and Brownies "),
        ] {
            assert_eq!(cle_graphie(a), cle_graphie(b));
        }
        for (a, b) in [
            ("In Utero", "In Utero (super deluxe)"),
            ("Volume 2", "Volume 3"),
            ("Mano", "Maño"),
            ("R&B", "RandB"),
        ] {
            assert_ne!(cle_graphie(a), cle_graphie(b));
        }
    }
}
