# Analyse d'ensemble des partitions : banc tonalité et accords

Les partitions d'un morceau (basse, guitare, piano, voix) jouent la même
musique : ensemble, elles disent sa tonalité et ses accords
(`crates/transcription/src/ensemble.rs`, 6 déc. 2026). L'application en
tire l'armure de toutes les partitions et les accords écrits au-dessus des
portées. Ce banc mesure les deux contre Isophonics (Mauch et al. 2009),
sur les morceaux de la bibliothèque appariés par
`experiments/annotations/apparier.py` (30 avec accords et tonalités : 27
Beatles, 3 Queen).

```
cargo build --release -p rusty-music-cli -p rusty-music-transcription --example banc_ensemble \
  -p rusty-music-editor --example verif_pulsation
export MUSCRIPTOR_POIDS=".../models/muscriptor-medium.safetensors"
uv run --with mir_eval --with numpy python banc_accords.py [N]          # démixe et transcrit ce qui manque
uv run --with mir_eval --with numpy python banc_accords.py --sans-calcul # réglage : notes gardées
```

Par morceau, dans `$RUSTY_DEV/banc-ensemble/<id>/` (LaCie, jamais sur le
SSD) : stems BS-RoFormer « SW » (≈ 5 min 30 par morceau sur le Mac, le
GPU fait tout), pulsation Beat This!, notes de chaque partie
(`notes-*.json`, ≈ 75 s : MuScriptor pour basse, guitare, piano, pYIN pour
la voix, même chaîne que l'application), puis `ensemble.json`. Un second
passage ne retranscrit rien : régler l'harmonie prend quelques secondes.

## Notation

- Tonalité : `mir_eval.key.weighted_score` (MIREX : 1 juste, 0,5 quinte,
  0,3 relative, 0,2 homonyme) contre la tonalité la plus longue de keylab.
- Accords : précision pondérée par la durée, `root`, `majmin`, `thirds`.
  Nos accords de quinte (« A5 ») s'écrivent `A:(1,5)` : faux en `majmin`.
- Calage : nos fichiers sont souvent des remasters décalés ; le décalage
  constant est cherché à ±3 s sur `root` (un peu optimiste).

## Pièges

- L'exFAT du LaCie double chaque fichier d'un `._…` de macOS : à écarter
  quand on cherche les stems.
- Ne pas compiler pendant un démixage : la mémoire partagée du GPU ne
  suffit plus, le démixage échoue.

## Résultats

Voir `docs/journal.md` (6 déc. 2026).
