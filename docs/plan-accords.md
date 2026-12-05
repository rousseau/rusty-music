# Accords sur les partitions de Pratiquer

5 déc. 2026. Constat à l'essai de « Do Nothing » (The Smile) : les doigtés
de guitare de la partition ne sont pas ceux du guitariste. Demande : l'accord
des mesures, et comment le jouer à la guitare, sur les partitions de guitare,
de basse, de voix et de piano.

## Pourquoi les doigtés se trompaient

`guitare::poser` cherchait, parmi toutes les positions des notes transcrites,
le chemin le moins cher (écart de la main, main haute, cordes à vide). Le
guitariste, lui, plaque une **forme** (accord ouvert, barré, forme mobile) :
avec deux ou trois notes entendues, des dizaines de positions se valent, et
rien ne poussait vers la sienne. Aucune notion d'harmonie dans le pipeline.

## Ce qui est fait

1. **Détection, à l'audio** — `crates/transcription/src/accords/`.
   ChordNet « 2E1D » de ChordMini (MIT), export ONNX de
   `musetric/chordmini-onnx` lu tel quel par `ort` (17 Mo, téléchargé au
   premier usage). Entrée : la CQT de librosa (144 cases, 24 par octave, pas
   de 2048 à 22 050 Hz), **réécrite en Rust** pas à pas (`cqt.rs`) ; écart
   moyen 1e-4 (en log) avec `librosa.cqt`, 80 ms pour 20 s
   (`experiments/accords/parite_cqt.py`). Signal : la somme des stems sans
   voix ni batterie, moyenne des canaux (le réseau est sensible au gain).
   Sortie : 170 classes (12 fondamentales × 14 natures, X, N), lissées sur
   9 trames, puis **un accord par temps** de Beat This! (vote des trames),
   les temps voisins fondus en segments. Cache `accords.json` à côté des
   stems ; commande `accords`.
2. **Formes de guitare** — `accords/formes.rs`. Les cinq formes mobiles
   CAGED (do, la, sol, mi, ré) pour les 14 natures ; à la frette 0, les
   accords ouverts ; plus haut, barrés et formes mobiles. Un test vérifie
   que chaque forme de chaque accord ne joue que des notes de l'accord.
3. **Doigtés guidés** — `guitare::poser_selon_accords`. Un doigté dont
   toutes les notes tombent dans une forme de l'accord du moment coûte 2 de
   moins (deux frettes de déplacement) ; le Viterbi garde la forme qui bouge
   le moins la main. Le diagramme montré est la forme retenue par le chemin
   (`formes` de la transcription). Une transcription de guitare en cache est
   reposée quand les accords arrivent, sans retranscrire.
4. **Partitions** — `pratiquer.js`. `{ch "Am"}` sur le temps où l'accord
   commence (le temps le plus proche), rappelé en tête de chaque ligne de
   quatre mesures ; guitare : diagrammes (`\chord`, barré, première case),
   basse, voix, piano : le nom seul. Bouton **« Grille »** (guitare) : une
   barre oblique par temps et les accords au-dessus, sans transcription.

## À faire

- Essai réel sur « Do Nothing » et deux ou trois grilles connues ; noter les
  accords faux (renversements, accords absents du vocabulaire : 9, 11, 13,
  accords de puissance).
- Basse : préférer la case de la fondamentale de l'accord (léger).
- Accords de puissance (quinte seule) et renversements (`/basse`) : le
  vocabulaire de ChordMini n'en a pas ; la basse transcrite pourrait donner
  le renversement.
- Piano : un petit clavier dessiné pour la position (alphaTab n'a pas de
  diagramme de clavier).
