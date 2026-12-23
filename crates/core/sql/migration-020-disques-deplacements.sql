-- N° 20 (23 déc. 2026) : le numéro de disque, et ce qu'il faut pour suivre un
-- fichier renommé (`crates/core/src/db/deplacements.rs`).

ALTER TABLE tracks ADD COLUMN disc_no INTEGER;

-- 1 : relire les tags au prochain scan, même si le fichier n'a pas bougé.
ALTER TABLE tracks ADD COLUMN a_relire INTEGER NOT NULL DEFAULT 0;

-- Seuls les albums où un numéro de piste revient deux fois ont besoin de leur
-- numéro de disque : inutile de relire toute la bibliothèque.
UPDATE tracks SET a_relire = 1
 WHERE album IS NOT NULL
   AND (album, COALESCE(album_artist, artist, '')) IN (
         SELECT album, COALESCE(album_artist, artist, '') FROM tracks
          WHERE album IS NOT NULL AND track_no IS NOT NULL
          GROUP BY album, COALESCE(album_artist, artist, ''), track_no
         HAVING COUNT(*) > 1);

-- Retrouver le même fichier sous un autre nom part de sa taille.
CREATE INDEX idx_tracks_taille ON tracks(size_bytes);

-- Les déplacements suivis dont l'application n'a pas encore tiré les
-- conséquences hors de la base (dossiers de stems, versions HD).
CREATE TABLE deplacement (
    id      INTEGER PRIMARY KEY,
    ancien  TEXT NOT NULL,
    nouveau TEXT NOT NULL
);
