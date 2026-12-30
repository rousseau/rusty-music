// SPDX-License-Identifier: GPL-3.0-or-later
// Les toiles peintes d'avance, dans Parcours › Dedans (30 déc. 2026, essai).
//
// Un dessin né du morceau, peint hors de l'application, se redessine au fil de
// l'écoute : l'image montrée est celle de la tête de lecture, fondue dans la
// suivante. Avancer ou revenir la suit. Quand un morceau en a plusieurs, l'une
// est tirée au hasard à chaque nouvelle écoute. Rien n'est calculé ici, et rien
// n'est demandé tant que la vue est fermée ; format : `src/toiles.rs`.
//
// Là où un atelier est posé (`src/atelier_direct.rs`), chaque écoute a sa toile,
// peinte pendant que le morceau joue : on lui dit où en est la tête, il dit
// combien d'images sont prêtes. Avant la première, la feuille est blanche.
//
// Hors de la chaîne d'exécution (`main.js`) : ce module déclare.
import { fileAttente, invoke, remonter } from "./socle.js";
import { transport } from "./etat-lecture.js";
import { MATIERES } from "./matieres.js";

const GARDEES = 24; // images décodées gardées, autour de la tête
const AVANCE = 3; // images demandées d'avance
const NOUVELLES_MS = 1200; // entre deux nouvelles du peintre
const FEUILLE = { id: "", images: 0, faites: 0, papier: "#faf8f2", cartel: "" }; // pas encore posée

const etat = {
  chemin: null, // le morceau dont on tient (ou attend) les toiles
  matiere: null, // son ambiance, s'il a une toile ; `null` sinon
  images: new Map(), // rang → ImageBitmap | null (en route) | false (illisible)
  peint: "", // ce que montre le canevas
  direct: null, // `{ ecoute, piste, demandeA, attend }` si la toile se peint en ce moment
};

const ambiance = (toile) => ({ ...MATIERES.lavis, id: "toile-peinte", nom: "Toile peinte", peinture: "toile-peinte", fond: toile.papier, toile });

/// Dit au peintre où en est la lecture (`f`, de 0 à 1), et prend de ses
/// nouvelles. Faux s'il n'y a pas d'atelier.
async function nouvelles(direct, f) {
  direct.attend = true;
  try {
    const { piste, ecoute } = direct, rang = fileAttente.pistes.findIndex((t) => t.path === piste.path);
    const recu = await invoke("toile_en_direct", {
      ecoute, morceau: piste.id, positionS: (f * (piste.duration_ms ?? 0)) / 1000, joue: !!transport.veutJouer,
      suivant: (rang >= 0 && fileAttente.pistes[rang + 1]?.id) || null,
    });
    if (!recu) return false;
    if (direct !== etat.direct && etat.chemin !== piste.path) return true; // un autre morceau joue
    const toile = recu.toile ?? { ...FEUILLE, cartel: recu.dit };
    etat.direct = direct;
    if (etat.matiere?.toile.id === toile.id && etat.matiere.fond === toile.papier) etat.matiere.toile = toile;
    else Object.assign(etat, { matiere: ambiance(toile), images: new Map(), peint: "" });
    return true;
  } finally {
    Object.assign(direct, { attend: false, demandeA: performance.now() });
  }
}

/// L'ambiance « Toile peinte » du morceau `piste` ; `null` s'il n'a pas de
/// toile, ou tant qu'on ne le sait pas.
function toilePeinte(piste) {
  if (piste.path !== etat.chemin) {
    for (const im of etat.images.values()) if (im) im.close();
    Object.assign(etat, { chemin: piste.path, matiere: null, images: new Map(), peint: "", direct: null });
    nouvelles({ ecoute: Math.floor(Math.random() * 2 ** 32), piste }, 0)
      .catch((e) => remonter(e, "toile en direct"))
      .then((peinte) => peinte || dAvance(piste));
  }
  return etat.matiere;
}

/// Sans atelier : l'une des toiles peintes d'avance, s'il y en a.
function dAvance(piste) {
  return invoke("toiles_du_morceau", { titre: piste.title ?? "", artiste: piste.artist ?? "", dureeMs: piste.duration_ms ?? 0 })
    .then((toiles) => {
      if (piste.path !== etat.chemin || !toiles?.length) return;
      etat.matiere = ambiance(toiles[Math.floor(Math.random() * toiles.length)]);
    })
    .catch((e) => remonter(e, "toile peinte"));
}

function demander(rang) {
  const { id, faites } = etat.matiere.toile, gardees = etat.images;
  if (rang >= faites || gardees.has(rang)) return;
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
  const { direct } = etat;
  if (direct && !direct.attend && performance.now() - direct.demandeA > NOUVELLES_MS) nouvelles(direct, f).catch((e) => remonter(e, "toile en direct"));
  const x = Math.max(0, Math.min(Math.max(0, Math.min(1, f)) * (toile.images - 1), toile.faites - 1)), rang = Math.floor(x), melange = Math.round((x - rang) * 20) / 20;
  for (let k = 0; k <= AVANCE; k++) demander(rang + k);
  menage(rang);
  const ici = etat.images.get(rang), suite = etat.images.get(rang + 1);
  const cle = `${W}x${H}:${rang}:${suite ? melange : 0}`;
  // Rien à refaire, sauf si une autre ambiance a peint ici entre-temps ; l'image
  // d'avant reste le temps que la suivante arrive.
  if ((!ici && toile.faites) || (cle === etat.peint && cv.dataset.maniere === "toile-peinte")) return;
  etat.peint = cle;
  if (cv.width !== W || cv.height !== H) [cv.width, cv.height] = [W, H];
  const c = cv.getContext("2d"), cote = Math.min(W, H), gauche = (W - cote) / 2, haut = (H - cote) / 2;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = "source-over";
  c.globalAlpha = 1;
  c.fillStyle = fond;
  c.fillRect(0, 0, W, H);
  if (ici) c.drawImage(ici, gauche, haut, cote, cote);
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
