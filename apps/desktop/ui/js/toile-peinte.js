// SPDX-License-Identifier: GPL-3.0-or-later
// Les toiles peintes d'avance, dans Parcours › Dedans (30 déc. 2026, essai).
//
// Un dessin né du morceau, peint hors de l'application, se redessine au fil de
// l'écoute : l'image montrée est celle de la tête de lecture, fondue dans la
// suivante. Avancer ou revenir la suit. Quand un morceau en a plusieurs, l'une
// est tirée au hasard à chaque nouvelle écoute. Rien n'est calculé ici, et rien
// n'est demandé tant que la vue est fermée ; format : `src/toiles.rs`.
//
// Hors de la chaîne d'exécution (`main.js`) : ce module déclare.
import { invoke, remonter } from "./socle.js";
import { MATIERES } from "./matieres.js";

const GARDEES = 24; // images décodées gardées, autour de la tête
const AVANCE = 3; // images demandées d'avance

const etat = {
  chemin: null, // le morceau dont on tient (ou attend) les toiles
  matiere: null, // son ambiance, s'il a une toile ; `null` sinon
  images: new Map(), // rang → ImageBitmap | null (en route) | false (illisible)
  peint: "", // ce que montre le canevas
};

/// L'ambiance « Toile peinte » du morceau `piste` ; `null` s'il n'a pas de
/// toile, ou tant qu'on ne le sait pas.
function toilePeinte(piste) {
  if (piste.path !== etat.chemin) {
    for (const im of etat.images.values()) if (im) im.close();
    Object.assign(etat, { chemin: piste.path, matiere: null, images: new Map(), peint: "" });
    invoke("toiles_du_morceau", { titre: piste.title ?? "", artiste: piste.artist ?? "", dureeMs: piste.duration_ms ?? 0 })
      .then((toiles) => {
        if (piste.path !== etat.chemin || !toiles?.length) return;
        const toile = toiles[Math.floor(Math.random() * toiles.length)];
        etat.matiere = { ...MATIERES.lavis, id: "toile-peinte", nom: "Toile peinte", peinture: "toile-peinte", fond: toile.papier, toile };
      })
      .catch((e) => remonter(e, "toile peinte"));
  }
  return etat.matiere;
}

function demander(rang) {
  const { id, images } = etat.matiere.toile, gardees = etat.images;
  if (rang >= images || gardees.has(rang)) return;
  gardees.set(rang, null);
  invoke("image_de_toile", { toile: id, rang })
    .then((octets) => createImageBitmap(new Blob([octets], { type: "image/jpeg" })))
    .then((im) => {
      if (gardees !== etat.images) return im.close(); // un autre morceau joue
      gardees.set(rang, im);
    })
    .catch((e) => {
      gardees.set(rang, false);
      remonter(e, "toile peinte : image");
    });
}

/// Oublie les images les plus loin de `rang`.
function menage(rang) {
  if (etat.images.size <= GARDEES) return;
  const loin = [...etat.images.keys()].sort((a, b) => Math.abs(b - rang) - Math.abs(a - rang));
  for (const k of loin.slice(0, etat.images.size - GARDEES)) {
    if (etat.images.get(k)) etat.images.get(k).close();
    etat.images.delete(k);
  }
}

/// Montre la toile à la part `f` (0 à 1) du morceau, sur le canevas `cv`.
function montrerToile(cv, f) {
  const { toile, fond } = etat.matiere, r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(r.width * dpr), H = Math.round(r.height * dpr);
  if (W < 10 || H < 10) return;
  const x = Math.max(0, Math.min(1, f)) * (toile.images - 1), rang = Math.floor(x), melange = Math.round((x - rang) * 20) / 20;
  for (let k = 0; k <= AVANCE; k++) demander(rang + k);
  menage(rang);
  const ici = etat.images.get(rang), suite = etat.images.get(rang + 1);
  const cle = `${W}x${H}:${rang}:${suite ? melange : 0}`;
  // Rien à refaire, sauf si une autre ambiance a peint ici entre-temps ; l'image
  // d'avant reste le temps que la suivante arrive.
  if (!ici || (cle === etat.peint && cv.dataset.maniere === "toile-peinte")) return;
  etat.peint = cle;
  if (cv.width !== W || cv.height !== H) [cv.width, cv.height] = [W, H];
  const c = cv.getContext("2d"), cote = Math.min(W, H), gauche = (W - cote) / 2, haut = (H - cote) / 2;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = "source-over";
  c.globalAlpha = 1;
  c.fillStyle = fond;
  c.fillRect(0, 0, W, H);
  c.drawImage(ici, gauche, haut, cote, cote);
  if (suite && melange) {
    c.globalAlpha = melange;
    c.drawImage(suite, gauche, haut, cote, cote);
    c.globalAlpha = 1;
  }
  // Les bords de la feuille se perdent dans le fond de la vue.
  const bord = cote * 0.05;
  for (const [x0, y0, dx, dy] of [[gauche, haut, 1, 0], [gauche + cote, haut, -1, 0], [gauche, haut, 0, 1], [gauche, haut + cote, 0, -1]]) {
    const d = c.createLinearGradient(x0, y0, x0 + dx * bord, y0 + dy * bord);
    d.addColorStop(0, fond);
    d.addColorStop(1, `${fond}00`);
    c.fillStyle = d;
    c.fillRect(dx < 0 ? x0 - bord : x0, dy < 0 ? y0 - bord : y0, dx ? bord : cote, dy ? bord : cote);
  }
  Object.assign(cv.dataset, { maniere: "toile-peinte", image: rang });
}

export { montrerToile, toilePeinte };
