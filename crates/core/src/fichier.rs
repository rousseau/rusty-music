// SPDX-License-Identifier: GPL-3.0-or-later
//! Écriture d'un petit fichier en une fois : entier, ou pas du tout.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// Écrit `octets` dans `chemin` par un fichier voisin renommé à la fin.
///
/// Écrit directement sous son nom, un cache interrompu (app fermée, disque
/// plein) restait tronqué, et un lecteur concurrent pouvait en lire la moitié.
/// Le nom provisoire est propre à chaque appel : deux écritures simultanées ne
/// se mélangent pas, la dernière gagne.
pub fn ecrire(chemin: &Path, octets: impl AsRef<[u8]>) -> std::io::Result<()> {
    static RANG: AtomicU64 = AtomicU64::new(0);
    let mut nom = chemin.file_name().unwrap_or_default().to_os_string();
    nom.push(format!(
        ".{}-{}.partiel",
        std::process::id(),
        RANG.fetch_add(1, Ordering::Relaxed)
    ));
    let provisoire = chemin.with_file_name(nom);
    let issue =
        std::fs::write(&provisoire, octets).and_then(|()| std::fs::rename(&provisoire, chemin));
    if issue.is_err() {
        let _ = std::fs::remove_file(&provisoire);
    }
    issue
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remplace_sans_laisser_de_provisoire() {
        let d = std::env::temp_dir().join(format!("rusty-music-fichier-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("cache.json");
        ecrire(&f, b"avant").unwrap();
        ecrire(&f, "après").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "après");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1);
        assert!(ecrire(&d.join("absent/cache.json"), b"x").is_err());
        std::fs::remove_dir_all(&d).unwrap();
    }
}
