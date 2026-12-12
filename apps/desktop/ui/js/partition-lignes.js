// SPDX-License-Identifier: GPL-3.0-or-later
/* ------------------------------------------------ partition-lignes */

// Combien de mesures par ligne dans la partition de Pratiquer.
//
// Toutes les mesures d'une ligne ont la même largeur (demande du 24 oct.) :
// le musicien lit le temps à la place du curseur, qui avance alors à vitesse
// constante. alphaTab, par défaut, élargit les mesures chargées en notes — le
// curseur ralentissait dans les doubles croches et filait dans les rondes.
//
// Quatre mesures par ligne tiennent sur un 27 pouces, pas sur le portable
// (12 déc.) : la voix, en doubles croches avec une syllabe chacune, y
// chevauchait ses paroles. Le nombre de mesures se déduit donc de la largeur
// du centre et de la mesure la plus chargée — quatre au plus, une au moins —
// et se recalcule quand le centre change de largeur (fenêtre, poignées).

/// Au plus, comme avant le 12 déc. : au-delà, l'œil perd la ligne.
export const MESURES_PAR_LIGNE_MAX = 4;

// Largeurs à l'échelle 1, relevées sur le rendu d'alphaTab (12 déc.).
/// La place d'un temps sans parole (tête de note, hampe, un peu d'air).
const PX_TEMPS = 18;
/// Une lettre de paroles (italique à 12 px), et l'air entre deux syllabes.
const PX_LETTRE = 6.5;
const PX_ENTRE_SYLLABES = 8;
/// Barre de mesure et marges de la mesure.
const PX_MESURE = 24;
/// Le début de chaque ligne : nom de la piste, clé, armure, métrique.
const PX_DEBUT_LIGNE = 120;
/// La part des mesures qu'on accepte de voir serrées : une mesure plus
/// chargée que les autres ne réduit pas toute la partition.
const QUANTILE = 0.9;

/// La largeur (échelle 1) dont une mesure a besoin, toutes pistes et voix
/// confondues : la voix la plus large l'emporte.
function besoinMesure(score, i) {
  let besoin = 0;
  for (const piste of score.tracks)
    for (const portee of piste.staves) {
      const mesure = portee.bars[i];
      if (!mesure) continue;
      for (const voix of mesure.voices) {
        let l = 0;
        for (const b of voix.beats) {
          if (b.isEmpty) continue;
          const parole = (b.lyrics ?? []).reduce((m, s) => Math.max(m, String(s ?? "").length), 0);
          l += Math.max(PX_TEMPS, parole ? parole * PX_LETTRE + PX_ENTRE_SYLLABES : 0);
        }
        besoin = Math.max(besoin, l);
      }
    }
  return besoin + PX_MESURE;
}

/// Le nombre de mesures par ligne pour une partition large de `largeur` px à
/// l'échelle `echelle`.
export function mesuresParLigne(score, largeur, echelle) {
  const n = score?.masterBars?.length ?? 0;
  if (!n || !(largeur > 0)) return MESURES_PAR_LIGNE_MAX;
  const besoins = Array.from({ length: n }, (_, i) => besoinMesure(score, i)).sort((a, b) => a - b);
  const besoin = besoins[Math.min(n - 1, Math.floor(QUANTILE * (n - 1)))] * echelle;
  const place = largeur - PX_DEBUT_LIGNE * echelle;
  return Math.max(1, Math.min(MESURES_PAR_LIGNE_MAX, Math.floor(place / besoin)));
}

/// Pose `parLigne` mesures par ligne, toutes de la même largeur
/// (`systemsLayoutMode: "useModelLayout"`, `displayScale` 1 partout).
export function mesuresEgales(score, parLigne) {
  score.defaultSystemsLayout = parLigne;
  score.systemsLayout = [];
  for (const t of score.tracks) {
    t.defaultSystemsLayout = parLigne;
    t.systemsLayout = [];
  }
}
