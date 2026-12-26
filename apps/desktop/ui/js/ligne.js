// « Pochette » : un paysage dessiné d'un seul trait, qui se forme avec le
// morceau (26 déc. 2026). Un affichage du Parcours (`parcours.js`).
//
// La plume ne se lève jamais, et sa pointe est l'instant qu'on entend. Elle
// part du bord gauche et tire la crête : un relief par grand passage, haut où le son
// est fort ; un passage qui revient ramène le même relief. Le plus fort est le
// sommet, devant une tache de la couleur de la pochette. Arrivée à droite,
// elle revient par le sol et ouvre, au pied du sommet, une rivière (en ville,
// une rue ; en mer, un reflet) : c'est la fin du morceau. Chaque morceau
// laisse donc un dessin qui n'est qu'à lui.
//
// Au survol, la suite du trait se devine ; un clic sur le trait va à cet
// instant.
//
// Les passages viennent de `forme_lecture`, comme pour « Dedans ». Hors de la
// chaîne d'exécution (`main.js`), comme `dedans.js`.
import { invoke, remonter } from "./socle.js";
import { alea, borne, doux, entre } from "./plantes.js";

const CRETE = 0.78; // part du morceau que dure la crête ; le reste est le sol et la rivière
const RELIEFS = 7; // au plus, sommet compris : au-delà, la crête se tasse et griffonne
const PRISE = 24; // à cette distance du trait, en pixels, on le vise encore

const etat = {
  chemin: null, forme: null, attend: false,
  cle: "", dessin: null, // le trait complet, pour une taille et une ambiance
  teinte: "", teinteDe: null, teinteM: null,
  plume: 0, vue: 0, // où en est la plume, et quand on l'a vue pour la dernière fois
  survol: null, presence: 0,
};

/* ------------------------------------------------------------ les reliefs */

// Un relief est une suite de points : en largeur, 0 et 1 sont les bords de sa
// place (il peut en déborder, pour passer devant son voisin) ; en hauteur, 1
// est son sommet. Un troisième terme vrai fait un angle vif. Il finit au-dessus
// du sol : la plume enchaîne. `r(k)` : ses hasards, de 0 à 1.

const colline = (r) => {
  const s = entre(0.42, 0.56, r(1));
  return [[s * 0.5, 0.6], [s * 0.82, 0.94], [s, 1], [s + 0.13, 0.92], [s + 0.28, 0.6], [1, entre(0.2, 0.36, r(2))]];
};
/// La descente se noue en bas, puis repart devant.
const nouee = (r) => {
  const s = entre(0.36, 0.44, r(1)), l = entre(0.14, 0.2, r(2)), y = entre(0.04, 0.14, r(3));
  return [[s * 0.5, 0.58], [s * 0.82, 0.94], [s, 1], [s + 0.13, 0.92], [s + 0.31, 0.62], [0.95, y + 0.26], [0.965, y + 0.1], [0.965 - l * 0.4, y], [0.965 - l, y + 0.1], [0.965 - l * 0.8, y + 0.28], [0.98, y + 0.4]];
};
/// Le haut s'enroule avant de redescendre.
const crochet = (r) => {
  const s = entre(0.4, 0.5, r(1)), y = entre(0.5, 0.62, r(2));
  return [[s * 0.45, 0.5], [s * 0.8, 0.9], [s + 0.04, 1], [s + 0.17, 0.9], [s + 0.18, y + 0.1], [s + 0.09, y], [s + 0.015, y + 0.08], [s + 0.07, y + 0.22], [s + 0.24, y + 0.16], [s + 0.38, 0.36], [1, 0.22]];
};
/// Deux bosses, la seconde passe devant la première.
const double = (r) => {
  const c = entre(0.55, 0.78, r(1));
  return [[0.12, 0.55], [0.27, 0.96], [0.35, 1], [0.44, 0.88], [0.53, 0.5], [0.52, 0.2], [0.42, 0.1], [0.36, 0.24], [0.46, c * 0.72], [0.62, c], [0.74, c * 0.94], [0.88, c * 0.5], [1, 0.2]];
};
/// Le sommet : un épaulement qui se replie, puis l'arête, puis le long versant.
const epaule = (r) => {
  const s = entre(0.46, 0.54, r(1)), e = entre(0.52, 0.72, r(2));
  return [[0.1, 0.3], [0.19, e * 0.86], [0.26, e], [0.325, e * 0.9], [0.34, e * 0.62], [0.29, e * 0.44], [0.235, e * 0.5], [0.24, e * 0.7], [0.33, e * 1.06], [s, 1, true],
    [s + 0.07, 0.83], [s + 0.13, 0.74], [s + 0.17, 0.6], [s + 0.27, 0.36], [s + 0.38, 0.15], [1, 0.07]];
};
/// Le même massif, vu de l'autre versant.
const versant = (r) => epaule(r).map(([u, v, vif]) => [1 - u, v, vif]).reverse();
/// Deux cimes, un col entre elles où la plume fait un tour.
const cimes = (r) => {
  const c = entre(0.62, 0.8, r(1));
  return [[0.1, 0.2], [0.2, 0.5], [0.26, 0.58], [0.38, 1, true], [0.45, 0.8], [0.52, 0.52], [0.53, 0.36], [0.47, 0.28], [0.41, 0.36], [0.45, 0.5], [0.56, 0.58], [0.68, c, true],
    [0.75, c * 0.72], [0.8, c * 0.6], [0.9, 0.2], [1, 0.07]];
};
const SOMMETS = [epaule, versant, cimes];
const sommet = (r) => SOMMETS[Math.floor(r(11) * SOMMETS.length)](r);
/// Une vague : sa crête s'enroule, puis le creux.
const vague = (r) => {
  const d = entre(-0.05, 0.04, r(1));
  return [[0.2, 0.16], [0.37 + d, 0.5], [0.5 + d, 0.86], [0.64 + d, 1], [0.79 + d, 0.94], [0.86 + d, 0.75], [0.79 + d, 0.6], [0.69 + d, 0.64], [0.7 + d, 0.77], [0.78 + d, 0.76], [0.75 + d, 0.5], [0.78 + d, 0.22], [0.9, 0.08], [1, 0.1]];
};
/// Une houle qui roule sans se briser.
const houle = (r) => {
  const c = entre(0.7, 0.95, r(1));
  return [[0.13, 0.55], [0.26, 1], [0.38, 0.92], [0.42, 0.55], [0.34, 0.3], [0.27, 0.42], [0.36, 0.62], [0.52, 0.3], [0.62, 0.5], [0.72, c], [0.83, c * 0.8], [0.9, 0.35], [1, 0.12]];
};
/// Des toits serrés, comme on longe une rue.
const toits = (r) => {
  const P = [], h = [0, 1, 2].map((k) => entre(0.5, 1, r(k + 3))), l = [0, entre(0.28, 0.4, r(1)), entre(0.6, 0.72, r(2)), 1];
  for (let k = 0; k < 3; k++) P.push([l[k], h[k] * 0.72, true], [(l[k] + l[k + 1]) / 2, h[k], true], [l[k + 1], h[k] * 0.72, true]);
  return P;
};
const immeubles = (r) => {
  const a = entre(0.36, 0.5, r(1)), b = entre(0.72, 0.8, r(2)), h = entre(0.5, 0.72, r(3));
  return [[0, 0.86, true], [a * 0.3, 0.86, true], [a * 0.3, 1, true], [a * 0.7, 1, true], [a * 0.7, 0.86, true], [a, 0.86, true], [a, h, true], [b, h, true], [b, h * 0.72, true], [1, h * 0.72, true]];
};
const dome = (r) => {
  const h = entre(0.42, 0.52, r(1));
  return [[0, h, true], [0.18, h, true], [0.2, h + 0.18], [0.36, h + 0.34], [0.48, 0.86, true], [0.5, 1, true], [0.52, 0.86, true], [0.64, h + 0.34], [0.8, h + 0.18], [0.82, h, true], [1, h, true]];
};
/// Le sommet d'une ville : une tour à étages, une boucle pour l'horloge.
const tour = () =>
  [[0, 0.3, true], [0.24, 0.3, true], [0.24, 0.46, true], [0.33, 0.46, true], [0.33, 0.74, true], [0.29, 0.74, true], [0.5, 1, true], [0.71, 0.74, true], [0.67, 0.74, true],
    [0.67, 0.66], [0.58, 0.67], [0.46, 0.685], [0.41, 0.64], [0.46, 0.585], [0.56, 0.59], [0.585, 0.64], [0.54, 0.685], [0.6, 0.67], [0.67, 0.6], [0.67, 0.46, true], [0.76, 0.46, true], [0.76, 0.3, true], [1, 0.3, true]];

// Un lieu par ambiance (`monde`) : ses reliefs et son sommet. `ampleur` : la
// largeur de la place du sommet, en part de sa hauteur.
const LIEUX = {
  montagne: { reliefs: [nouee, colline, crochet, double], sommet, ampleur: 1.35 },
  ville: { reliefs: [toits, immeubles, dome], sommet: tour, ampleur: 0.62, droit: true },
  mer: { reliefs: [vague, houle, vague, colline], sommet: vague, ampleur: 1.5, reflet: true },
};
const lieuDe = (m) => LIEUX[{ ville: "ville", papiers: "ville", mer: "mer", abysses: "mer" }[m.monde] ?? "montagne"];

/* -------------------------------------------------------------- le trait */

/// Une courbe souple par les points, un tous les 3 pixels environ. Un point
/// marqué coupe la courbe : l'angle y reste vif. `avant` et `apres` : les points
/// voisins, pour que deux tronçons se suivent sans cassure.
function courbe(pts, avant, apres) {
  const S = [];
  let debut = 0;
  for (let i = 1; i < pts.length; i++) {
    if (!pts[i][2] && i < pts.length - 1) continue;
    const Q = pts.slice(debut, i + 1);
    for (let k = 0; k < Q.length - 1; k++) {
      const p1 = Q[k], p2 = Q[k + 1], p0 = Q[k - 1] ?? (debut || Q[0][2] ? p1 : avant ?? p1), p3 = Q[k + 2] ?? (i < pts.length - 1 || p2[2] ? p2 : apres ?? p2);
      const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), n = Math.max(1, Math.ceil(d / 3));
      // Tangentes bornées par la longueur du tronçon : pas de dépassement.
      const tan = (a, b, da, db) => {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, f = Math.min(d, (da + db) / 2) / l;
        return [(b[0] - a[0]) * f, (b[1] - a[1]) * f];
      };
      const da = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || d, db = Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) || d;
      const t1 = tan(p0, p2, da, d), t2 = tan(p1, p3, d, db);
      for (let j = 0; j < n; j++) {
        const u = j / n, u2 = u * u, u3 = u2 * u;
        const a = 2 * u3 - 3 * u2 + 1, b = u3 - 2 * u2 + u, c = 3 * u2 - 2 * u3, e = u3 - u2;
        S.push([a * p1[0] + b * t1[0] + c * p2[0] + e * t2[0], a * p1[1] + b * t1[1] + c * p2[1] + e * t2[1]]);
      }
    }
    debut = i;
  }
  S.push(pts.at(-1).slice(0, 2));
  return S;
}

/// Une ville tirée à la règle serait froide : les droites flottent un peu, les
/// angles s'arrondissent. Les bouts ne bougent pas, les tronçons se suivent.
function alaMain(S, g) {
  const n = S.length - 1, R = 1;
  return S.map(([x, y], i) => {
    const r = Math.min(R, i, n - i), tenu = Math.min(1, i / 12, (n - i) / 12);
    let sx = 0, sy = 0;
    for (let k = i - r; k <= i + r; k++) [sx, sy] = [sx + S[k][0], sy + S[k][1]];
    const flotte = (d) => (Math.sin(x * 0.045 + y * 0.06 + g + d) + 0.6 * Math.sin(x * 0.11 - y * 0.13 + g * 2 + d)) * 1.2 * tenu;
    return [sx / (2 * r + 1) + flotte(0), sy / (2 * r + 1) + flotte(2)];
  });
}

/// Un nombre par morceau : deux morceaux ne tirent pas les mêmes hasards.
const graineDe = (texte) => {
  let n = 7;
  for (const c of texte) n = (n * 31 + c.codePointAt(0)) % 99991;
  return n / 7;
};

/// Les passages, avec leur force (0 à 1). Sans forme, dix passages réguliers.
function passagesDe(forme, graine) {
  const L = forme?.passages?.length
    ? forme.passages.map((p) => ({ a: p.debut_s / forme.duree_s, b: Math.min(1, p.fin_s / forme.duree_s), famille: p.famille }))
    : Array.from({ length: 10 }, (_, k) => ({ a: k / 10, b: (k + 1) / 10, famille: Math.floor(alea(graine, k) * 6) }));
  const v = forme?.energie ?? [];
  for (const [i, p] of L.entries()) {
    const son = v.slice(Math.floor(p.a * v.length), Math.max(1, Math.ceil(p.b * v.length)));
    p.force = son.length ? son.reduce((a, b) => a + b, 0) / son.length : alea(graine, i + 40);
  }
  const f = L.map((p) => p.force), bas = Math.min(...f), haut = Math.max(...f);
  for (const p of L) p.force = haut - bas > 1e-6 ? (p.force - bas) / (haut - bas) : 0.5;
  return L;
}

/// Réunit les passages voisins les plus courts jusqu'à n'en garder que `n` ;
/// un groupe garde la musique du plus long.
function reunir(L, n) {
  L = L.map((p) => ({ ...p }));
  while (L.length > n) {
    let k = 0;
    const duree = (i) => L[i + 1].b - L[i].a - (L[i].famille === L[i + 1].famille ? 0.04 : 0);
    for (let i = 1; i < L.length - 1; i++) if (duree(i) < duree(k)) k = i;
    const [p, q] = [L[k], L[k + 1]], a = p.b - p.a, b = q.b - q.a;
    L.splice(k, 2, { a: p.a, b: q.b, famille: a >= b ? p.famille : q.famille, force: (p.force * a + q.force * b) / (a + b) });
  }
  return L;
}

/// Le dessin entier, d'avance : les points du trait, l'instant de chacun, et
/// la tache de couleur derrière le sommet.
function tracer(W, H, forme, m, graine) {
  const etroit = W < 620, sol = H * (etroit ? 0.68 : 0.66), haut = Math.min(H * 0.46, W * 0.62), lieu = lieuDe(m);
  const L = reunir(passagesDe(forme, graine).filter((p) => p.a < CRETE - 0.02).map((p) => ({ ...p, b: Math.min(CRETE, p.b) })), etroit ? RELIEFS - 2 : RELIEFS);
  // Le sommet : le plus fort, loin des bords.
  const milieu = (p) => (p.a + p.b) / 2 / CRETE;
  const roi = L.reduce((x, p) => (p.force - Math.abs(milieu(p) - 0.55) * 1.6 > x.force - Math.abs(milieu(x) - 0.55) * 1.6 ? p : x));
  // Le sommet prend ses aises ; le reste se partage selon la durée, adoucie.
  const marge = W * 0.06, place = Math.min(haut * lieu.ampleur, W * 0.36);
  const poids = L.map((p) => (p === roi ? 0 : 0.25 + Math.sqrt(p.b - p.a))), total = poids.reduce((a, b) => a + b, 0) || 1;
  const T = []; // les tronçons : { pts, a, b }
  const especes = new Map();
  let x = marge, pied = W / 2;
  T.push({ pts: [[-6, sol], [marge * 0.4, sol - 1], [marge * (lieu.droit ? 1 : 0.8), sol - (lieu.droit ? 0 : 3), lieu.droit]], a: 0, b: Math.min(0.012, L[0].b / 3) });
  const crete = [];
  L.forEach((p, i) => {
    const l = p === roi ? place : (poids[i] / total) * (W - 2 * marge - place), g = graine + p.famille * 13.7;
    if (!especes.has(p.famille)) especes.set(p.famille, lieu.reliefs[(especes.size + Math.floor(graine)) % lieu.reliefs.length]);
    const bord = Math.sin(Math.PI * borne((x + l / 2) / W)) ** 0.8;
    const h = p === roi ? haut : Math.min(haut * entre(0.26, 0.68, p.force) * entre(0.55, 1, bord), l * (lieu.droit ? 1.7 : 0.92));
    // Au bord droit, pas de nœud : la plume descend rejoindre le sol.
    const suite = especes.get(p.famille), relief = p === roi ? lieu.sommet : suite === nouee && i === L.length - 1 ? colline : suite;
    crete.push({ p, pts: relief((k) => alea(g, k)).map(([u, v, vif]) => [x + u * l, sol - v * h, vif]) });
    if (p === roi) pied = x + l * 0.5;
    x += l;
  });
  // Une seule courbe pour toute la crête, partagée ensuite par passage : les
  // raccords sont aussi souples que le reste.
  crete.forEach(({ p, pts }, i) => {
    const avant = i ? crete[i - 1].pts : T[0].pts, apres = crete[i + 1]?.pts[0] ?? [x + marge * 0.2, sol];
    if (i === crete.length - 1) pts.push(...(lieu.droit ? [[x, sol, true]] : [[x + marge * 0.35, sol - 3], [x + marge * 0.6, sol]]));
    T.push({ pts: [avant.at(-1), ...pts], avant: avant.at(-2), apres, a: Math.max(p.a, T.at(-1).b), b: p.b });
  });
  // Le retour : à droite, puis par le sol jusqu'au pied du sommet.
  const fin = Math.max(T.at(-1).b, CRETE - 0.001), t = (u) => entre(fin, 1, u), bas = H - sol, r = (k) => alea(graine, k + 70);
  T.push({ pts: [lieu.droit ? [x, sol] : [x + marge * 0.6, sol], [W - marge * 0.25, sol + 1], [W - marge * 0.12, sol + bas * 0.025], [W - marge * 0.45, sol + bas * 0.055], [entre(W, pied, 0.4), sol + bas * 0.045], [pied + W * 0.03, sol + bas * 0.04]], a: t(0), b: t(0.18) });
  const eau = [];
  const depart = T.at(-1).pts.at(-1);
  if (!lieu.reflet) {
    // Une rivière : la rive droite descend, la rive gauche remonte.
    const n = 5, A = Math.min(W * 0.13, bas * 0.75), sens = r(1) < 0.5 ? 1 : -1, rive = (k, cote) => {
      const u = k / n, v = u ** 1.45;
      return [pied + sens * A * entre(0.35, 1, u) * (k % 2 ? 1 : -1) * entre(0.7, 1.1, r(k)) * (k ? 1 : 0.1) + cote * entre(W * 0.006, Math.min(W * 0.075, bas * 0.42), v), sol + bas * entre(0.05, 0.9, v)];
    };
    eau.push(depart);
    for (let k = 0; k <= n; k++) eau.push(rive(k, 1));
    const [dx, dy] = rive(n, 1), [gx, gy] = rive(n, -1);
    // En bas, deux rides la traversent.
    eau.push([entre(dx, gx, 0.2), dy + bas * 0.03], [entre(dx, gx, 0.62), dy - bas * 0.035], [entre(dx, gx, 0.36), dy - bas * 0.06], [entre(dx, gx, 0.6), dy + bas * 0.015], [gx, gy]);
    for (let k = n - 1; k >= 0; k--) eau.push(rive(k, -1));
  } else {
    // Un reflet : des lacets qui s'élargissent, puis la plume remonte au milieu.
    const n = 7;
    eau.push(depart);
    for (let k = 0; k < n; k++) {
      const v = ((k + 0.6) / n) ** 1.2, l = W * entre(0.035, 0.12, Math.sin(Math.PI * borne(v * 0.9 + 0.08))) * entre(0.7, 1.15, r(k)), cote = k % 2 ? 1 : -1;
      eau.push([pied + cote * l, sol + bas * entre(0.08, 0.82, v)], [pied + cote * l * 0.86, sol + bas * (entre(0.08, 0.82, v) + 0.035)]);
    }
    eau.pop(); // le dernier lacet file vers la rive
    eau.push([pied - W * 0.15, sol + bas * 0.84], [pied - W * 0.2, sol + bas * 0.6], [pied - W * 0.13, sol + bas * 0.34], [pied - W * 0.17, sol + bas * 0.14]);
  }
  T.push({ pts: eau, a: t(0.18), b: t(0.86) });
  const f = eau.at(-1);
  T.push({ pts: [f, [f[0] - W * 0.02, sol + bas * 0.03], [entre(f[0], 0, 0.35), sol + bas * 0.045], [entre(f[0], 0, 0.75), sol + bas * 0.03], [-6, sol + bas * 0.035]], a: t(0.86), b: 1 });

  // Le trait échantillonné ; dans un tronçon, la plume va d'un pas égal.
  const P = [];
  for (const { pts, avant, apres, a, b } of T) {
    const S = lieu.droit && pts !== eau ? alaMain(courbe(pts, avant, apres), graine) : courbe(pts, avant, apres), cumul = [0];
    for (let i = 1; i < S.length; i++) cumul.push(cumul[i - 1] + Math.hypot(S[i][0] - S[i - 1][0], S[i][1] - S[i - 1][1]));
    S.forEach(([px, py], i) => (i || !P.length) && P.push({ x: px, y: py, f: entre(a, b, cumul[i] / (cumul.at(-1) || 1)) }));
  }
  return { P, tache: { x: pied + place * 0.1, y: sol - haut * 0.5, l: Math.max(place, haut * 0.8) * 0.46, h: haut * 0.46, a: roi.a, b: roi.b, g: graine } };
}

/* ------------------------------------------------------------ la couleur */

/// La couleur qui marque la pochette : répandue, vive, et loin du papier. Sans
/// pochette, l'accent de l'ambiance.
function couleurDe(img, m) {
  if (!img) return m.accent;
  const T = 24, c = document.createElement("canvas");
  c.width = c.height = T;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, T, T);
  const px = g.getImageData(0, 0, T, T).data, tas = new Map();
  for (let i = 0; i < px.length; i += 4) {
    const [r, v, b] = [px[i], px[i + 1], px[i + 2]], cle = `${r >> 6}:${v >> 6}:${b >> 6}`, vif = (Math.max(r, v, b) - Math.min(r, v, b)) / 255;
    const s = tas.get(cle) ?? { r: 0, v: 0, b: 0, n: 0, poids: 0 };
    s.r += r; s.v += v; s.b += b; s.n++; s.poids += 0.15 + vif;
    tas.set(cle, s);
  }
  const fond = [1, 3, 5].map((k) => parseInt(m.fond.slice(k, k + 2), 16));
  const note = (s) => s.poids * (0.15 + Math.hypot(s.r / s.n - fond[0], s.v / s.n - fond[1], s.b / s.n - fond[2]) / 441);
  const s = [...tas.values()].reduce((a, b) => (note(b) > note(a) ? b : a));
  return `rgb(${Math.round(s.r / s.n)} ${Math.round(s.v / s.n)} ${Math.round(s.b / s.n)})`;
}

/// Une tache de couleur, posée un peu à côté du trait, comme un lavis.
function tacher(g, t, teinte, venu) {
  if (venu <= 0) return;
  const n = 9, R = [];
  for (let k = 0; k < n; k++) {
    const a = (k / n) * 2 * Math.PI, d = entre(0.78, 1.14, alea(t.g, k + 20)) * entre(0.6, 1, venu);
    R.push([t.x + t.l * 0.12 + Math.cos(a) * t.l * d, t.y + Math.sin(a) * t.h * d]);
  }
  g.globalAlpha = 0.42 * venu;
  g.fillStyle = teinte;
  g.beginPath();
  for (let k = 0; k <= n; k++) {
    const p = R[k % n], q = R[(k + 1) % n], c = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    if (k) g.quadraticCurveTo(p[0], p[1], c[0], c[1]);
    else g.moveTo(c[0], c[1]);
  }
  g.fill();
  g.globalAlpha = 1;
}

/* --------------------------------------------------------------- l'image */

async function charger(chemin) {
  Object.assign(etat, { chemin, forme: null, attend: true, plume: 0 });
  let forme = null;
  try {
    forme = await invoke("forme_lecture", { path: chemin });
  } catch (e) {
    remonter(e, "pochette : forme_lecture");
  }
  if (etat.chemin !== chemin) return;
  etat.forme = forme;
  etat.attend = false;
}

/// Le premier point du trait après l'instant `f`.
function rangDe(P, f) {
  let a = 0, b = P.length - 1;
  while (a < b) {
    const c = (a + b) >> 1;
    if (P[c].f < f) a = c + 1;
    else b = c;
  }
  return a;
}

/// Dessine le trait jusqu'à `f`, la part jouée. `piste`, le morceau ; `img`, sa
/// pochette (ou `null`) ; `joue`, vrai si le son avance.
function ligne(g, W, H, { piste, f, img, m, calme, joue }) {
  if (etat.chemin !== piste.path) charger(piste.path);
  const h = performance.now(), dt = Math.min(0.1, (h - etat.vue) / 1000);
  if (h - etat.vue > 1000) etat.plume = 0; // la vue s'ouvre : la plume rattrape le morceau
  etat.vue = h;
  if (etat.attend) return;
  const cle = `${piste.path}:${W}:${H}:${m.id}:${!!etat.forme}`;
  if (etat.cle !== cle) {
    etat.dessin = tracer(W, H, etat.forme, m, graineDe(piste.path));
    etat.cle = cle;
  }
  if (etat.teinteDe !== img || etat.teinteM !== m) {
    etat.teinte = couleurDe(img, m);
    [etat.teinteDe, etat.teinteM] = [img, m];
  }
  f = borne(f || 0);
  // La plume court après l'instant entendu ; en temps normal elle y est.
  const ecart = f - etat.plume;
  etat.plume = calme || Math.abs(ecart) < 0.002 ? f : etat.plume + ecart * (1 - Math.exp(-dt * 3.2));
  etat.presence = borne(etat.presence + (etat.survol != null ? dt : -dt) * (calme ? 99 : 4));

  const { P, tache } = etat.dessin, au = etat.plume, k = rangDe(P, au), epais = borne(W / 460, 1.7, 2.6);
  tacher(g, tache, etat.teinte, doux((au - tache.a) / Math.max(0.01, tache.b - tache.a)));
  g.lineCap = g.lineJoin = "round";
  g.lineWidth = epais;
  g.strokeStyle = m.texte;
  // La suite, devinée au survol.
  if (etat.presence > 0) {
    g.globalAlpha = 0.24 * etat.presence;
    g.beginPath();
    for (let i = k; i < P.length; i++) g.lineTo(P[i].x, P[i].y);
    g.stroke();
    g.globalAlpha = 1;
  }
  // Le trait. Près de la plume il vibre encore, comme une corde, puis se pose.
  const v = etat.forme?.energie, force = v?.length ? v[Math.min(v.length - 1, Math.floor(au * v.length))] / Math.max(1, ...v) : 0.4;
  const N = 46, ampleur = calme || !joue ? 0 : 0.6 + 2.4 * force;
  g.beginPath();
  for (let i = 0; i < k; i++) {
    const p = P[i], q = k - i;
    if (q >= N || !ampleur) {
      g.lineTo(p.x, p.y);
      continue;
    }
    const a = P[Math.max(0, i - 1)], b = P[i + 1], d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const e = ampleur * Math.sin((Math.PI * q) / N) * Math.sin(q * 0.42 + h * 0.021);
    g.lineTo(p.x - ((b.y - a.y) / d) * e, p.y + ((b.x - a.x) / d) * e);
  }
  const p = P[Math.max(0, k - 1)], q = P[k], u = q.f > p.f ? borne((au - p.f) / (q.f - p.f)) : 1;
  const x = entre(p.x, q.x, u), y = entre(p.y, q.y, u);
  g.lineTo(x, y);
  g.stroke();
  if (au < 0.999) {
    g.fillStyle = m.accent;
    g.beginPath();
    g.arc(x, y, epais * 1.9, 0, 2 * Math.PI);
    g.fill();
  }
  // L'instant visé.
  if (etat.survol != null) {
    const s = P[rangDe(P, etat.survol)];
    g.strokeStyle = m.accent;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(s.x, s.y, 7, 0, 2 * Math.PI);
    g.stroke();
  }
}

/// La part du morceau dessinée au plus près de (x, y) ; `null` loin du trait.
function instantLigne(x, y) {
  if (!etat.dessin || etat.attend) return null;
  let mieux = PRISE ** 2, f = null;
  for (const p of etat.dessin.P) {
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < mieux) [mieux, f] = [d, p.f];
  }
  return f;
}
const viser = (f) => { etat.survol = f; };

export { instantLigne, ligne, viser };
