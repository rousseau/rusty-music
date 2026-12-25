// Les plantes du jardin de « Dedans » : des tracés botaniques, sans couleur
// (25 déc. 2026). La matière (`matieres.js`) leur donne encre, lumière ou eau.
//
// Chaque plante est préparée une fois, en `Path2D`, dans un repère où la tige
// mesure 100 et où le haut est négatif. La dessiner ne coûte qu'un `fill`.
//
// Hors de la chaîne d'exécution (`main.js`), comme `dedans.js`.

const TOUR = 2 * Math.PI;
const HAUT = -Math.PI / 2; // la direction du ciel

const borne = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const entre = (a, b, u) => a + (b - a) * u;
const doux = (x) => borne(x) ** 2 * (3 - 2 * borne(x));
/// Un hasard stable : la même graine sème toujours la même plante.
const alea = (a, b = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
/// Une suite de hasards tirée d'une graine : `r(a, b)` rend un nombre de a à b.
const suite = (graine) => {
  let k = 0;
  return (a = 0, b = 1) => entre(a, b, alea(graine + 0.37, ++k * 1.7));
};

/* ------------------------------------------------------------ les traits */

/// Une lame le long de `points`, large de `largeur(u)` (u de 0 à 1).
function lame(p, points, largeur) {
  const n = points.length - 1, gauche = [], droite = [];
  for (let i = 0; i <= n; i++) {
    const a = points[Math.max(0, i - 1)], b = points[Math.min(n, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, d = largeur(i / n) / 2;
    gauche.push([points[i][0] - (dy / l) * d, points[i][1] + (dx / l) * d]);
    droite.unshift([points[i][0] + (dy / l) * d, points[i][1] - (dx / l) * d]);
  }
  [...gauche, ...droite].forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
  p.closePath();
}

/// Les points d'une courbe partie de (x, y) vers `angle`, qui tourne de `tour`.
function courbe(x, y, angle, long, tour, n = 12) {
  const points = [[x, y]];
  for (let i = 1; i <= n; i++) {
    const a = angle + tour * (i / n);
    x += (Math.cos(a) * long) / n;
    y += (Math.sin(a) * long) / n;
    points.push([x, y]);
  }
  return points;
}

const feuille = (p, x, y, angle, long, large, tour = 0.5) =>
  lame(p, courbe(x, y, angle, long, tour, 14), (u) => large * Math.sin(Math.PI * u ** 0.72) ** 1.15 + 0.25);

const rond = (p, x, y, r) => {
  p.moveTo(x + r, y);
  p.arc(x, y, r, 0, TOUR);
};

const le = (tige, u) => tige[Math.floor(u * (tige.length - 1))]; // le point de la tige à la hauteur u

/* ------------------------------------------------------------ les herbes */

const HERBES = [
  function fougere(p, tige) {
    for (let i = 2; i < 17; i++) {
      const u = i / 17, [x, y] = le(tige, u), long = 27 * (1 - u) ** 0.8 * Math.min(1, 0.45 + u * 2.4);
      for (const cote of [-1, 1]) {
        const a = HAUT + cote * (1.28 - 0.35 * u), fronde = courbe(x, y, a, long, cote * 0.45, 9);
        lame(p, fronde, (v) => 0.7 * (1 - v) + 0.2);
        for (let k = 1; k < 9; k++) {
          const l = long * 0.17 * Math.sin(Math.PI * (k / 9.5) ** 0.6);
          for (const f of [-1, 1]) feuille(p, ...fronde[k], a + (cote * 0.3 * k) / 9 + f * 1.15, l, l * 0.62, 0);
        }
      }
    }
  },
  function graminee(p, tige, r) {
    for (let i = 0; i < 3; i++) {
      lame(p, courbe(r(-2, 2), 0, HAUT + r(-0.35, 0.35), r(45, 75), r(-0.9, 0.9), 16), (u) => 1.7 * (1 - u) + 0.15);
    }
    for (let i = 0; i < 15; i++) {
      const cote = i % 2 ? 1 : -1, a = HAUT + cote * r(0.35, 0.75);
      const brin = courbe(...le(tige, 1 - i * 0.022), a, r(5, 10) * (0.5 + i / 15), cote * r(0.8, 1.6), 7);
      lame(p, brin, () => 0.28);
      feuille(p, ...brin.at(-1), a + cote * 1.3, r(4, 6), 1.7, 0.2);
    }
  },
  function eucalyptus(p, tige, r) {
    for (let i = 2; i < 13; i++) {
      const u = i / 13, q = le(tige, u), a = HAUT + (i % 2 ? 1 : -1) * r(0.8, 1.25), rayon = entre(7.6, 3, u);
      const x = q[0] + Math.cos(a) * rayon * 1.35, y = q[1] + Math.sin(a) * rayon * 1.35;
      lame(p, [q, [x, y]], () => 0.5);
      const limbe = new Path2D();
      limbe.ellipse(x, y, rayon, rayon * r(0.7, 0.92), a, 0, TOUR);
      p.addPath(limbe);
    }
  },
  function prele(p, tige) {
    for (let i = 2; i < 11; i++) {
      const u = i / 11, q = le(tige, u);
      for (let k = 0; k < 9; k++) {
        const a = entre(-Math.PI - 0.25, 0.25, k / 8), long = entre(15, 3, u) * (1 - 0.3 * Math.abs(Math.sin(a)));
        lame(p, courbe(...q, a, long, a < HAUT ? 0.75 : -0.75, 7), (v) => 0.62 * (1 - v) + 0.12);
      }
    }
  },
];

/* ------------------------------------------------------------ les fleurs */

// Autour de l'origine, d'un rayon d'environ 10. Une fleur est une liste de
// `{ p, corps, voile }` : le tracé, s'il est de la couleur du corps (cœur,
// rayons) plutôt que de la fleur, et son opacité ; les pétales se superposent.
const FLEURS = [
  function pavot(r) {
    const a = r(0, 6), couches = [];
    const petale = (angle, long, large, voile) => {
      const p = new Path2D(), n = 26;
      p.moveTo(0, 0);
      for (let i = 0; i <= n; i++) {
        const u = i / n, b = angle + (u - 0.5) * large;
        const R = long * (0.93 + 0.07 * Math.sin(u * 19 + angle * 7) + 0.05 * r(-1, 1)) * Math.sin(Math.PI * entre(0.13, 0.87, u)) ** 0.38;
        p.lineTo(Math.cos(b) * R, Math.sin(b) * R * 0.74);
      }
      p.closePath();
      couches.push({ p, voile });
    };
    for (let i = 0; i < 3; i++) petale(a + (i * TOUR) / 3, 12, 2.5, 0.5);
    for (let i = 0; i < 3; i++) petale(a + 1 + (i * TOUR) / 3, 9.6, 2.3, 0.42);
    const p = new Path2D();
    rond(p, 0, 0, 2);
    for (let i = 0; i < 22; i++) {
      const b = (i * TOUR) / 22, l = r(3, 4.6), x = Math.cos(b) * l, y = Math.sin(b) * l * 0.74;
      lame(p, [[0, 0], [x, y]], () => 0.16);
      rond(p, x, y, 0.42);
    }
    return [...couches, { p, corps: true, voile: 1 }];
  },
  function ombelle(r) {
    const rayons = new Path2D(), grains = new Path2D();
    for (let i = 0; i < 17; i++) {
      const u = (i / 16) * 2 - 1, long = entre(12, 14.5, 1 - Math.abs(u)) * r(0.86, 1.04);
      const rayon = courbe(0, 7, HAUT + u * 1.12, long, u * 0.35, 8), z = rayon.at(-1);
      lame(rayons, rayon, () => 0.26);
      for (let k = 0; k < 13; k++) {
        const a = HAUT + ((k / 12) * 2 - 1) * 1.5 + u * 0.4, l = r(1.7, 3);
        const x = z[0] + Math.cos(a) * l, y = z[1] + Math.sin(a) * l * 0.8;
        lame(rayons, [z, [x, y]], () => 0.1);
        for (let j = 0; j < 4; j++) rond(grains, x + r(-0.42, 0.42), y + r(-0.42, 0.42), r(0.24, 0.46));
      }
    }
    return [{ p: rayons, corps: true, voile: 0.9 }, { p: grains, voile: 1 }];
  },
  function magnolia() {
    const petales = [[-0.62, 13, 7, 0.42], [0.62, 13, 7, 0.42], [-1.05, 11, 5.6, 0.5], [1.05, 11, 5.6, 0.5], [-0.24, 14.5, 7.5, 0.5], [0.3, 14, 7.5, 0.46]];
    const couches = petales.map(([d, long, large, voile]) => {
      const p = new Path2D();
      feuille(p, 0, 6, HAUT + d * 0.95, long * 1.15, large, -d * 0.75);
      return { p, voile };
    });
    const p = new Path2D();
    for (const c of [-1, 1]) feuille(p, 0, 8, HAUT + c * 0.5, 5, 2.4, -c * 0.3);
    return [...couches, { p, corps: true, voile: 0.9 }];
  },
  function cosmos(r) {
    const incline = r(0.5, 0.78), a0 = r(0, 1), couches = [];
    for (let i = 0; i < 8; i++) {
      const a = a0 + (i * TOUR) / 8, p = new Path2D();
      p.moveTo(Math.cos(a) * 1.4, Math.sin(a) * 1.4 * incline);
      for (let k = 0; k <= 12; k++) {
        const u = (k / 12) * 2 - 1, R = 11.4 * (1 - 0.1 * u * u) - (k % 4 === 2 ? 0.75 : 0), b = a + u * 0.36;
        p.lineTo(Math.cos(b) * R, Math.sin(b) * R * incline);
      }
      p.closePath();
      couches.push({ p, voile: i % 2 ? 0.62 : 0.78 });
    }
    const p = new Path2D();
    for (let i = 0; i < 34; i++) {
      const l = 2.5 * Math.sqrt(i / 34);
      rond(p, Math.cos(i * 2.4) * l, Math.sin(i * 2.4) * l * incline, 0.44);
    }
    return [...couches, { p, corps: true, voile: 1 }];
  },
  function campanule(r) {
    const c = r() > 0.5 ? 1 : -1, tige = new Path2D(), arc = courbe(0, 0, HAUT + c * 0.05, 38, c * 2.2, 20), couches = [];
    lame(tige, arc, (u) => 1 - 0.6 * u);
    [4, 8, 12, 16, 20].forEach((n, i) => {
      const q = arc[n], s = entre(1.05, 0.5, i / 4), x = q[0] + c * 0.3, y = q[1] + 1.4;
      lame(tige, [q, [x, y]], () => 0.35);
      const p = new Path2D(), X = (v) => x + v * s, Y = (v) => y + v * s;
      p.moveTo(X(-0.9), y);
      p.bezierCurveTo(X(-3.4), Y(1.6), X(-2.2), Y(5.6), X(-3.9), Y(9));
      p.quadraticCurveTo(X(-2.6), Y(8), X(-1.4), Y(9.9));
      p.quadraticCurveTo(x, Y(8.2), X(1.4), Y(9.9));
      p.quadraticCurveTo(X(2.6), Y(8), X(3.9), Y(9));
      p.bezierCurveTo(X(2.2), Y(5.6), X(3.4), Y(1.6), X(0.9), y);
      p.closePath();
      const nervures = new Path2D();
      for (const k of [-1, 0, 1]) lame(nervures, [[X(k * 0.4), Y(1.4)], [X(k * 1.7), Y(8)]], () => 0.22);
      couches.push({ p, voile: 0.72 }, { p: nervures, voile: 0.4 });
    });
    return [{ p: tige, corps: true, voile: 1 }, ...couches];
  },
  function aigrette() {
    const rayons = new Path2D(), soies = new Path2D();
    for (let i = 0; i < 54; i++) {
      const b = i * 2.39996, l = 10.8 * (0.35 + 0.65 * Math.sqrt((i + 0.5) / 54)), x = Math.cos(b) * l, y = Math.sin(b) * l;
      lame(rayons, [[0, 0], [x, y]], () => 0.13);
      for (let k = 0; k < 7; k++) {
        const a = b + ((k / 6) * 2 - 1) * 1.25;
        lame(soies, [[x, y], [x + Math.cos(a) * 2.5, y + Math.sin(a) * 2.5]], () => 0.15);
      }
      rond(soies, x, y, 0.2);
    }
    rond(rayons, 0, 0, 1.5);
    return [{ p: rayons, corps: true, voile: 0.75 }, { p: soies, voile: 0.95 }];
  },
];
const CAMPANULE = 4; // elle pend d'elle-même : on ne l'incline pas

/* ------------------------------------------------------------ une plante */

/// Les feuilles d'une tige fleurie, selon l'espèce.
function feuillir(p, tige, espece, r) {
  const n = [5, 4, 4, 6, 7, 0][espece];
  for (let k = 0; k < n; k++) {
    const u = entre(0.06, 0.68, (k + r(0, 0.6)) / n), q = le(tige, u), cote = k % 2 ? 1 : -1, long = entre(30, 13, u) * r(0.8, 1.15);
    if (espece === 0 || espece === 3) {
      // Découpée : des folioles de part et d'autre d'une nervure.
      const nervure = courbe(...q, HAUT + cote * r(0.55, 0.9), long, cote * 0.5, 10);
      lame(p, nervure, (v) => 0.8 * (1 - v) + 0.2);
      for (let j = 2; j < 10; j++) {
        for (const f of [-1, 1]) feuille(p, ...nervure[j], HAUT + cote * 0.8 + f * 0.85, long * 0.26 * (1 - j / 14), espece ? 0.7 : 1.9, f * 0.2);
      }
    } else if (espece === 1) {
      // Deux fois découpée, comme la carotte sauvage.
      const nervure = courbe(...q, HAUT + cote * r(0.7, 1), long, cote * 0.4, 9);
      lame(p, nervure, (v) => 0.6 * (1 - v) + 0.2);
      for (let j = 2; j < 9; j++) {
        for (const f of [-1, 1]) {
          const a = HAUT + cote * 0.85 + f * 0.9, brin = courbe(...nervure[j], a, long * 0.3 * (1 - j / 12), 0, 5);
          lame(p, brin, () => 0.3);
          for (let m = 1; m < 5; m++) for (const h of [-1, 1]) feuille(p, ...brin[m], a + h * 0.7, 1.9, 0.5, 0);
        }
      }
    } else {
      feuille(p, ...q, HAUT + cote * r(0.35, 0.75), long * 1.15, espece === 2 ? 6.5 : 4.2, cote * r(0.3, 0.9));
    }
  }
  if (espece === 5) {
    for (let k = 0; k < 6; k++) feuille(p, 0, 0, HAUT + ((k / 5) * 2 - 1) * 1.05, r(20, 34), 4.6, (k < 3 ? -1 : 1) * r(0.2, 0.6));
  }
}

/// La plante de graine `graine` : son `corps`, sa `fleur` (`null` pour une
/// herbe) et le `bout` de la tige, où elle s'ouvre. `espece` : -1 pour une herbe.
function planter(graine, espece, herbe) {
  const r = suite(graine), penche = r(-1, 1), corps = new Path2D();
  const tige = courbe(0, 0, HAUT + penche * 0.1, 100, penche * r(0.15, 0.5), 24);
  lame(corps, tige, (u) => entre(1.7, 0.7, u));
  let fleur = null;
  if (espece < 0) HERBES[herbe](corps, tige, r);
  else {
    fleur = FLEURS[espece](r);
    feuillir(corps, tige, espece, r);
  }
  for (let k = 0; k < 2; k++) {
    lame(corps, courbe(r(-5, 5), 0, HAUT + r(-0.4, 0.4), r(14, 34), r(-0.9, 0.9), 9), (u) => 1.1 * (1 - u) + 0.1);
  }
  return { corps, fleur, bout: tige.at(-1), pend: espece === CAMPANULE };
}

const ESPECES = FLEURS.length, SORTES_D_HERBE = HERBES.length;

export { ESPECES, SORTES_D_HERBE, alea, borne, doux, entre, planter };
