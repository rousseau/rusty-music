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

**Source des accords : l'ensemble des partitions** (`transcription::ensemble`,
6 déc., commande `ensemble_du_morceau`) : chroma pondéré par rôle, la basse
pour la fondamentale, Viterbi par temps ; banc Isophonics majmin 0,74. Une
première version (PR 5, 5 déc.) détectait les accords à l'audio par
ChordMini (ChordNet « 2E1D », ONNX, CQT de librosa réécrite en Rust) ;
**retirée le 6 déc.** au profit de l'ensemble (décision de François : « tes
accords, mes formes »). Elle reste dans l'historique de la PR 5 si un banc
veut la confronter à l'ensemble.

1. **Formes de guitare** — `crates/transcription/src/accords/formes.rs`. Les
   cinq formes mobiles CAGED (do, la, sol, mi, ré) pour 15 natures, dont les
   accords de puissance « 5 » (fondamentale, quinte, octave) ; à la frette 0,
   les accords ouverts ; plus haut, barrés et formes mobiles. Un test vérifie
   que chaque forme de chaque accord ne joue que des notes de l'accord. Les
   noms de l'ensemble (« C#m », « Eb7 », « A5 ») se lisent par
   `Accord::du_nom` ; `ensemble::segments` les convertit.
2. **Doigtés guidés** — `guitare::poser_selon_accords`. Un doigté dont
   toutes les notes tombent dans une forme de l'accord du moment coûte 2 de
   moins (deux frettes de déplacement) ; le Viterbi garde la forme qui bouge
   le moins la main. Les accords sont ceux de l'ensemble, les notes de la
   guitare comprises. La transcription garde la forme retenue par accord
   (`formes`) et l'empreinte des accords qui l'ont guidée
   (`accords_guides`, `ensemble::signature`) : quand une partie de plus
   change l'harmonie, le doigté se repose sans retranscrire (le moteur à la
   lecture du cache, l'interface en redemandant la guitare une fois).
3. **Partitions** — `pratiquer.js`. Les noms au-dessus de la portée
   principale (l'ensemble, 6 déc.) ; à la guitare, les **diagrammes**
   (`\chord`, barré, première case) : la forme du doigté, sinon la forme par
   défaut (`VueEnsemble::formes`). Ailleurs, le nom seul, sans diagramme
   vide. Bouton **« Grille »** (guitare) : une barre oblique par temps et les
   accords au-dessus ; il suffit qu'une autre partie soit calculée.

## À faire

- Essai réel sur « Do Nothing » et deux ou trois grilles connues ; noter les
  doigtés encore faux.
- Basse : préférer la case de la fondamentale de l'accord (léger).
- Renversements (`/basse`) : la basse transcrite pourrait les donner.
- Natures que l'ensemble ne nomme pas encore (maj7, 6, sus2, aug…) : les
  formes existent déjà.
- Piano : un petit clavier dessiné pour la position (alphaTab n'a pas de
  diagramme de clavier).
