// L'état de la lecture : une seule copie de ce que joue le moteur, et, à part,
// ce que l'interface a demandé sans que le moteur l'ait encore confirmé.
//
// **Le moteur fait foi.** `lecture` n'est que son dernier relevé : seuls les
// sondages (`battement`, `battementStems`) et les fonctions qui chargent ou
// coupent les stems l'écrivent. Tenir ailleurs une copie de cet état, c'est
// le défaut du 28 oct. : l'interface croyait les stems partis, le moteur les
// tenait encore (`docs/journal.md`, phase 5).
//
// Ce module ne fait que déclarer : il peut être importé de partout sans
// entrer dans la chaîne d'exécution décrite dans `main.js`.
//
// Que des stems soient chargés, l'interface le sait avant le moteur (elle
// vient de les charger ou de les oublier) ; le moteur le sait mieux qu'elle
// ensuite (une commande a pu échouer en route). `poserStemsCharges` note le
// premier cas ; le sondage du lecteur (`playback_state`, champ `stems`)
// ramène l'autre, sauf si sa réponse date d'avant le dernier changement.

const lecture = {
  // Le lecteur ordinaire, relu par `battement` (`playback_state`).
  courant: null, // le chemin du morceau chargé
  fini: false, // la file est épuisée, plus rien à reprendre
  positionMs: 0,
  // `performance.now()` du relevé de `positionMs`, pour l'extrapoler entre
  // deux sondages (le pouls, `pouls.js`).
  lueA: undefined,
  // Le multipiste des stems, relu par `battementStems` (`stems_state`).
  // Les relevés (position, pause…) restent vides jusqu'au premier.
  stems: {
    charges: false, // un multipiste est-il chargé côté moteur ?
    version: 0, // compte les changements de `charges` faits par l'interface
    positionMs: undefined,
    lueA: undefined, // `performance.now()` du relevé, pour extrapoler
    ancreMs: undefined, // d'où la lecture est repartie
    enPause: undefined,
    dureeMs: undefined,
    deriveMs: undefined,
    latenceMs: undefined,
  },
};

const transport = {
  // Ce que l'utilisateur veut entendre, indépendamment de ce que le moteur a eu
  // le temps de faire. **Le DOM ne peut pas servir de mémoire ici** : le sondage
  // réécrit l'icône, et un second clic lisait alors l'état d'avant le premier —
  // il envoyait l'action inverse, et la lecture repartait au lieu de s'arrêter.
  veutJouer: false,
  // Le libellé bascule tout de suite, sans attendre l'aller-retour : sur un
  // clic, un décalage de quelques dizaines de millisecondes se voit.
  // `ignorerEtatJusqua` empêche un sondage déjà en vol de le remettre à l'ancien
  // état avec une réponse antérieure au clic.
  ignorerEtatJusqua: 0,
  // L'aperçu du transport : le morceau **sélectionné**, affiché quand rien n'est
  // chargé (voir `majApercuTransport`).
  apercu: false,
};

/// L'interface vient de charger (ou d'oublier) les stems.
function poserStemsCharges(v) {
  lecture.stems.charges = v;
  lecture.stems.version += 1;
}

export { lecture, poserStemsCharges, transport };
