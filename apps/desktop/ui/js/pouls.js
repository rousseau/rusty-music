// Le pouls du morceau joué : où tombent ses temps, et ce qui bat avec eux.
//
// Deux choses seulement suivent les temps, discrètement : la pochette du
// transport, qui respire, et l'anneau du morceau en écoute dans le nuage
// d'Explorer (`explorer/nuage.js`), qui s'élargit et s'efface avant le temps
// suivant. Le fond de la vue « En cours » ne bat pas : il dérive à une vitesse
// réglée sur le tempo (`en-cours.js`, `grilleCourante`). Rien d'autre ne
// bouge — la Règle 5 (`docs/interface-guidelines.md`) borne ce mouvement au
// morceau qui joue.
//
// **Rien n'écoute le son.** La grille (tempo et phase) est calculée une fois
// par morceau par le moteur (`grille_lecture`, `battements.rs`), la position
// vient du sondage du lecteur (`lecture.positionMs`, relevée à `lueA`) et
// s'extrapole entre deux relevés, l'intensité se lit dans la colonne du
// spectrogramme du transport déjà calculé (`spectreCourant`). Un seul
// minuteur, posé sur le temps suivant : deux réveils par seconde à 120 BPM,
// aucun quand rien ne joue, que la fenêtre est cachée ou que le système
// demande moins de mouvement.
//
// Hors de la chaîne d'exécution (`main.js`) : ce module déclare, et ne
// démarre qu'à l'appel de `suivrePouls` par le sondage du lecteur.

import { remonter } from "./socle.js";
import { lecture, transport } from "./etat-lecture.js";
import { spectreCourant, teteCourante } from "./lecteur.js";

const { invoke } = window.__TAURI__.core;
const reduit = matchMedia("(prefers-reduced-motion: reduce)");

/// En deçà, la phase ne vaut rien (un conte lu, une nappe) : rien ne bat
/// plutôt qu'un battement à contretemps. 1 = aucune structure, 2 = franche.
const NETTETE_MIN = 1.5;

const pouls = {
  chemin: null, // le morceau dont on tient (ou attend) la grille
  grille: null, // { bpm, phase_s, nettete }, ou null
  jeton: 0,
  minuteur: 0,
  abonnes: new Set(),
};

/// La grille du morceau en lecture, ou `null` (pas encore là, ou rien ne
/// pulse).
const grilleCourante = () => (pouls.chemin === lecture.courant ? pouls.grille : null);

/// Où en est la lecture, en secondes, extrapolé depuis le dernier relevé ;
/// `null` quand rien ne joue. Les stems ont leur propre horloge : l'établi
/// n'est pas l'endroit où la pochette doit battre.
function positionS(maintenant) {
  if (!transport.veutJouer || lecture.stems.charges || lecture.lueA === undefined) return null;
  return (lecture.positionMs + Math.max(0, maintenant - lecture.lueA)) / 1000;
}

/// L'intensité du morceau à la tête de lecture, 0..1 : la colonne du
/// spectrogramme du transport, comme la lueur du disque d'« En cours ».
function intensite() {
  const s = spectreCourant;
  if (!s?.pixels) return 0.5;
  const col = Math.min(s.largeur - 1, Math.floor(teteCourante * s.largeur));
  let somme = 0;
  for (let k = 0; k < s.hauteur; k++) somme += s.pixels[k * s.largeur + col];
  return Math.min(1, (somme / (s.hauteur * 255)) * 1.8) ** 0.8;
}

function battre(periodeS) {
  const e = intensite();
  for (const f of pouls.abonnes) {
    try {
      f(e, periodeS);
    } catch (err) {
      remonter(err, "pouls");
    }
  }
}

/// Pose le minuteur sur le prochain temps. Rappelée à chaque relevé du
/// lecteur : la position extrapolée ne dérive donc jamais plus de 200 ms.
function planifier() {
  clearTimeout(pouls.minuteur);
  pouls.minuteur = 0;
  const g = grilleCourante();
  if (!g || g.nettete < NETTETE_MIN || reduit.matches || document.hidden) return;
  if (pouls.abonnes.size === 0) return;
  const t = positionS(performance.now());
  if (t === null) return;
  const p = 60 / g.bpm;
  const prochain = g.phase_s + (Math.floor((t - g.phase_s) / p) + 1) * p;
  pouls.minuteur = setTimeout(() => {
    pouls.minuteur = 0;
    if (positionS(performance.now()) !== null) battre(p);
    planifier();
  }, Math.max(15, (prochain - t) * 1000));
}

/// Demande la grille d'un nouveau morceau. Une seule fois par morceau et par
/// session : le moteur la garde en mémoire.
async function chargerGrille(chemin) {
  const jeton = ++pouls.jeton;
  pouls.chemin = chemin;
  pouls.grille = null;
  if (!chemin) return;
  try {
    const g = await invoke("grille_lecture", { path: chemin });
    if (jeton !== pouls.jeton) return;
    pouls.grille = g ?? null;
    planifier();
  } catch (e) {
    remonter(e, "grille de lecture");
  }
}

/// Appelée par le sondage du lecteur (`battement`, 5 Hz pendant la lecture) :
/// suit le changement de morceau et recale le minuteur sur la position lue.
function suivrePouls() {
  if (lecture.courant !== pouls.chemin) chargerGrille(lecture.courant);
  planifier();
}

/// `f(intensite, periodeS)` à chaque temps du morceau joué.
function abonnerPouls(f) {
  pouls.abonnes.add(f);
  planifier();
}

reduit.addEventListener("change", planifier);
document.addEventListener("visibilitychange", planifier);

// La pochette du transport respire : un peu plus grande au temps, revenue
// avant le suivant. `animate` passe par le compositeur, pas par la mise en
// page ; l'ampleur suit l'intensité (1,5 à 3 % de 38 px : un pixel).
const art = document.getElementById("transport-art");
abonnerPouls((e, p) => {
  if (!art.style.backgroundImage) return; // pas de pochette, pas de pouls
  const ampleur = 1 + 0.015 + 0.015 * e;
  art.animate(
    [{ transform: `scale(${ampleur.toFixed(4)})` }, { transform: "scale(1)" }],
    { duration: Math.min(280, p * 1000 * 0.6), easing: "cubic-bezier(.2,.7,.3,1)" },
  );
});

// Le morceau en écoute dans le nuage ou sur le plan : un anneau part de son
// halo à chaque temps et s'efface avant le suivant. Un élément posé sur le
// canevas plutôt qu'un redessin : le canevas porte jusqu'à 27 000 points, le
// repeindre deux fois par seconde coûterait plus que tout le reste.
const anneauNuage = document.getElementById("carte-pouls");
const vueCarte = document.getElementById("carte-vue");

/// Le centre du halo du morceau en écoute, en pixels du canevas, ou `null`
/// quand il n'est pas dessiné (`explorer/nuage.js`, à chaque redessin).
function placerPoulsNuage(x, y) {
  if (x === null || x === undefined) {
    anneauNuage.hidden = true;
    return;
  }
  anneauNuage.hidden = false;
  anneauNuage.style.left = `${x}px`;
  anneauNuage.style.top = `${y}px`;
}

abonnerPouls((e, p) => {
  if (anneauNuage.hidden || vueCarte.hidden) return;
  anneauNuage.animate(
    [
      { transform: "scale(1)", opacity: (0.3 + 0.3 * e).toFixed(2) },
      { transform: "scale(2.4)", opacity: 0 },
    ],
    { duration: p * 1000 * 0.85, easing: "cubic-bezier(.2,.7,.3,1)" },
  );
});

export {
  abonnerPouls, grilleCourante, placerPoulsNuage, suivrePouls,
};
