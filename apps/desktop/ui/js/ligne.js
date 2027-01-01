// « Pochette » : la pochette redessinée d'un seul trait par la musique (26 déc.
// 2026). Un affichage du Parcours (`parcours.js`).
//
// La plume ne se lève jamais, et sa pointe est l'instant qu'on entend.
//  - Ce qu'elle dessine vient de la pochette : ses contours, reliés entre eux
//    au plus court. Chaque contour est parcouru deux fois, à l'encre à l'aller,
//    dans les couleurs de la pochette au retour.
//  - Comment elle le dessine vient du son : fort, le trait s'épaissit et le
//    retour hachure la forme à grands gestes ; doux, il ne fait que la doubler.
//    Un geste par temps (le tempo) ; aigu, il se casse, grave, il s'arrondit. Un
//    passage qui revient ramène le même geste.
//  - Avec quoi, c'est ce qu'on sait du morceau (`portrait.js`, tout facultatif) :
//    le genre choisit l'outil, l'année vieillit l'encre, la tonalité teinte le
//    fil entre les contours, le mode avive ou éteint les couleurs, un timbre
//    bruité fait trembler la main.
// Deux morceaux d'un même album donnent donc deux dessins de la même image.
//
// Au survol, la suite du trait se devine ; un clic sur le trait va à cet
// instant.
//
// Passages et énergie viennent de `forme_lecture`, comme pour « Dedans », le
// timbre du spectrogramme de la barre de lecture. Hors de la chaîne d'exécution
// (`main.js`), comme `dedans.js`.
import { invoke, remonter } from "./socle.js";
import { alea, borne, entre } from "./plantes.js";

const COTE = 300; // la pochette est lue à cette taille, en pixels
const ENCRE = 31; // longueur de contours gardée, en côtés de pochette
const GRAIN = 14; // un gradient plus faible est du grain de photo
const PRISE = 24; // à cette distance du trait, en pixels, on le vise encore
const FREMIT = 70; // points derrière la plume qui vibrent encore

const etat = {
  chemin: null, forme: null, attend: false,
  lue: null, // ce qu'on a tiré de la pochette : { img, contours, relief… }
  cle: "", dessin: null, // le trait complet, pour une taille, une ambiance et un son
  toile: null, pose: 0, // le trait déjà sec, et jusqu'où
  plume: 0, vue: 0, // où en est la plume, et quand on l'a vue pour la dernière fois
  survol: null, presence: 0,
};

/* ---------------------------------------------------- lire la pochette */

/// Un flou gaussien court, sur un canal.
function flouter(v, n) {
  const N = [0.06, 0.24, 0.4, 0.24, 0.06], a = new Float32Array(v.length), b = new Float32Array(v.length);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let s = 0;
    for (let k = -2; k <= 2; k++) s += N[k + 2] * v[y * n + borne(x + k, 0, n - 1)];
    a[y * n + x] = s;
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let s = 0;
    for (let k = -2; k <= 2; k++) s += N[k + 2] * a[borne(y + k, 0, n - 1) * n + x];
    b[y * n + x] = s;
  }
  return b;
}

/// Les contours de l'image (gradient, amincis, puis suivis), du plus marqué au
/// moins marqué, et sa saillance : ce qui n'a pas la couleur du bord.
function lire(img) {
  const n = COTE, c = document.createElement("canvas");
  c.width = c.height = n;
  const g = c.getContext("2d", { willReadFrequently: true }), t = Math.min(img.width, img.height);
  g.drawImage(img, (img.width - t) / 2, (img.height - t) / 2, t, t, 0, 0, n, n);
  const px = g.getImageData(0, 0, n, n).data;
  const canaux = [0, 1, 2].map((k) => flouter(flouter(Float32Array.from({ length: n * n }, (_, i) => px[i * 4 + k]), n), n));
  // Le gradient : le plus fort des trois canaux.
  const force = new Float32Array(n * n), sens = new Uint8Array(n * n);
  for (let y = 3; y < n - 3; y++) for (let x = 3; x < n - 3; x++) {
    const i = y * n + x;
    for (const v of canaux) {
      const dx = v[i + 1] - v[i - 1] + (v[i + 1 - n] - v[i - 1 - n] + v[i + 1 + n] - v[i - 1 + n]) / 2;
      const dy = v[i + n] - v[i - n] + (v[i + n - 1] - v[i - n - 1] + v[i + n + 1] - v[i - n + 1]) / 2, f = Math.hypot(dx, dy);
      if (f > force[i]) {
        force[i] = f;
        sens[i] = Math.round((Math.atan2(dy, dx) / Math.PI) * 4 + 8) % 4;
      }
    }
  }
  const pas = [1, n + 1, n, n - 1], crete = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) if (force[i] && force[i] >= force[i - pas[sens[i]]] && force[i] > force[i + pas[sens[i]]]) crete[i] = force[i];
  // Les seuils suivent l'image, au-dessus du grain ; une pochette pâle, qui n'a
  // presque rien au-dessus, garde ce qu'elle a.
  const tri = crete.filter((v) => v > 0).sort(), plus = tri[Math.floor(tri.length * 0.77)] ?? 0;
  const francs = tri.filter((v) => v > GRAIN).length, haut = francs > 5 * n ? Math.max(GRAIN, plus) : Math.max(4, tri.at(-5 * n) ?? 0, plus), bas = haut * 0.34;
  const vus = new Uint8Array(n * n), contours = [], voisins = [1, n, -1, -n, n + 1, n - 1, -n + 1, -n - 1];
  const suivre = (i) => {
    const L = [];
    for (;;) {
      const j = voisins.map((d) => i + d).filter((k) => !vus[k] && crete[k] > bas).sort((a, b) => crete[b] - crete[a])[0];
      if (j == null) return L;
      vus[i = j] = 1;
      L.push(i);
    }
  };
  for (const i of [...crete.keys()].filter((k) => crete[k] > haut).sort((a, b) => crete[b] - crete[a])) {
    if (vus[i]) continue;
    vus[i] = 1;
    const L = [...suivre(i).reverse(), i];
    L.push(...suivre(i));
    if (L.length < 16) continue;
    const pts = L.map((k) => [k % n, Math.floor(k / n)]), ferme = pts.length > 20 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 4;
    // Lissé le long du trait : la main ne suit pas les pixels.
    const S = pts.map((_, k) => {
      let x = 0, y = 0, s = 0;
      for (let d = -7; d <= 7; d++) {
        const q = ferme ? (k + d + pts.length) % pts.length : borne(k + d, 0, pts.length - 1), p = Math.exp(-d * d / 16);
        x += pts[q][0] * p; y += pts[q][1] * p; s += p;
      }
      return [x / s / n, y / s / n];
    });
    contours.push({ pts: S, ferme, poids: L.reduce((a, k) => a + crete[k], 0) / Math.sqrt(L.length) });
  }
  contours.sort((a, b) => b.poids - a.poids);
  let reste = ENCRE * n;
  const gardes = contours.filter((k) => (reste -= k.pts.length) > 0 || reste + k.pts.length > 0);
  // La couleur du bord, par canal au milieu du tri ; la saillance s'en écarte.
  const bord = [...Array(n * 4).keys()].map((k) => [k % n, n * (n - 1) + (k % n), (k % n) * n, (k % n) * n + n - 1][Math.floor(k / n)]);
  const fond = canaux.map((v) => bord.map((k) => v[k]).sort((a, b) => a - b)[2 * n]);
  const saille = Float32Array.from({ length: n * n }, (_, i) => borne(Math.hypot(...canaux.map((v, k) => v[i] - fond[k])) / 150));
  return { img, contours: gardes, saille, canaux };
}

/// Le chemin d'une seule plume par tous les contours : chacun s'accroche au
/// déjà-tracé par le lien le plus court, et on les visite de proche en proche.
/// Rend des étapes { x, y, sorte } : "lien", "encre" (l'aller) ou "retour".
function relier(contours) {
  const libres = contours.map((c, k) => ({ ...c, k, enfants: [], d: Infinity, de: null, ici: 0 }));
  if (!libres.length) return [];
  // On part du contour le plus à gauche.
  const gauche = (c) => Math.min(...c.pts.map((p) => p[0]));
  let c = libres.reduce((a, b) => (gauche(b) < gauche(a) ? b : a));
  const racine = c;
  c.ici = c.pts.reduce((m, p, i) => (p[0] < c.pts[m][0] ? i : m), 0);
  const reste = new Set(libres);
  for (;;) {
    reste.delete(c);
    if (!reste.size) break;
    let suivant = null;
    for (const o of reste) {
      for (let i = 0; i < o.pts.length; i += 3) for (let j = 0; j < c.pts.length; j += 3) {
        const d = (o.pts[i][0] - c.pts[j][0]) ** 2 + (o.pts[i][1] - c.pts[j][1]) ** 2;
        if (d < o.d) Object.assign(o, { d, de: [c, j], ici: i });
      }
      if (!suivant || o.d < suivant.d) suivant = o;
    }
    suivant.de[0].enfants.push([suivant.de[1], suivant]);
    c = suivant;
  }
  const P = [], pile = [];
  const pose = ([x, y], sorte) => P.push({ x, y, sorte });
  // Sans récursion : une pochette chargée a des centaines de contours.
  const etapes = (o) => {
    const n = o.pts.length, E = [], vus = new Set();
    const va = (i, sorte) => {
      E.push([i, sorte]);
      if (!vus.has(i)) {
        vus.add(i);
        for (const [j, e] of o.enfants) if (j === i) E.push([i, e]);
      }
    };
    if (o.ferme) {
      for (let k = 0; k <= n; k++) va((o.ici + k) % n, "encre");
      for (let k = n - 1; k >= 0; k--) va((o.ici + k) % n, "retour");
      return E;
    }
    const court = o.ici < n / 2 ? -1 : 1, bout = (s) => (s < 0 ? 0 : n - 1);
    for (const s of [court, -court]) {
      for (let i = o.ici; s < 0 ? i >= bout(s) : i <= bout(s); i += s) va(i, "encre");
      for (let i = bout(s); i !== o.ici; i -= s) va(i, "retour");
    }
    va(o.ici, "retour");
    return E;
  };
  pile.push({ o: racine, E: etapes(racine), k: 0 });
  while (pile.length) {
    const h = pile.at(-1);
    if (h.k >= h.E.length) {
      pile.pop();
      if (pile.length) pose(pile.at(-1).o.pts[h.o.de[1]], "lien");
      continue;
    }
    const [i, quoi] = h.E[h.k++];
    if (typeof quoi === "string") pose(h.o.pts[i], quoi);
    else {
      pose(quoi.pts[quoi.ici], "lien");
      pile.push({ o: quoi, E: etapes(quoi), k: 0 });
    }
  }
  return P;
}

/* -------------------------------------------------- écouter le morceau */

/// Un nombre par morceau : deux morceaux ne tirent pas les mêmes hasards.
const graineDe = (texte) => {
  let n = 7;
  for (const c of texte) n = (n * 31 + c.codePointAt(0)) % 99991;
  return n / 7;
};

/// Ce que la musique dit à la main, à l'instant `f` : `fort`, `aigu` (0 à 1),
/// `famille` du passage.
function oreille(forme, spectre) {
  const v = forme?.energie ?? [], haut = Math.max(1, ...v), n = spectre?.largeur ?? 0;
  const aigus = Array.from({ length: n }, (_, x) => {
    let s = 0, t = 1e-6;
    for (let y = 0; y < spectre.hauteur; y++) {
      const p = spectre.pixels[y * n + x];
      s += p * (1 - y / spectre.hauteur);
      t += p;
    }
    return s / t;
  });
  const tri = [...aigus].sort((a, b) => a - b), bas = tri[Math.floor(n * 0.1)] ?? 0, large = Math.max(0.02, (tri[Math.floor(n * 0.9)] ?? 1) - bas);
  const passages = forme?.passages ?? [];
  return (f) => {
    const i = Math.min(v.length - 1, Math.floor(f * v.length)), p = passages.find((q) => f * forme.duree_s < q.fin_s);
    // L'énergie lissée sur une seconde et demie, telle quelle : un morceau doux reste doux.
    const e = v.length ? (v[i] + (v[i - 1] ?? v[i]) + (v[i + 1] ?? v[i])) / 3 / haut : 0.45;
    return { fort: e, aigu: n ? borne((aigus[Math.min(n - 1, Math.floor(f * n))] - bas) / large) : 0.5, famille: p?.famille ?? Math.floor(f * 8) };
  };
}

/* ------------------------------------------------------------- le trait */

// L'outil, selon le genre. `plein` : ce que le sens du trait ajoute à sa
// largeur (pleins et déliés) ; `force` : ce que le son y ajoute.
const OUTILS = {
  plume: { nom: "à la plume", large: 0.85, plein: 0.7, force: 1 },
  pinceau: { nom: "au pinceau", large: 0.6, plein: 3.2, force: 0.8 },
  feutre: { nom: "au feutre", large: 1.9, plein: 0, force: 0.8 },
  stylo: { nom: "au stylo technique", large: 1.35, plein: 0, force: 0.25 },
};
const GENRES = [
  [/jazz|blues|soul|swing|bossa|bop|latin|afr[io]|world|monde|reggae|\bska\b|\bdub\b/i, "pinceau"],
  [/rock|punk|grunge|m[ée]tal|hardcore|\brap\b|hip.hop|funk|disco|\bpop\b/i, "feutre"],
  [/[ée]lectro|techno|\bhouse|trance|synth|trip.hop|downtempo|ambient|industri/i, "stylo"],
];
/// L'outil d'un genre ; la plume pour tous les autres, et sans genre connu.
const outilDe = (genre) => OUTILS[GENRES.find(([motif]) => motif.test(genre ?? ""))?.[1] ?? "plume"];

/// Une teinte en degrés, en trois nombres de 0 à 255.
const deTeinte = (h, s, l) => [0, 8, 4].map((n) => {
  const k = (n + h / 30) % 12;
  return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
});

/// Une couleur de la pochette, avivée de `vive`, et tenue assez loin du papier pour se
/// lire : plus sombre sur un papier clair, plus claire sur un papier sombre.
function lisible(c, fond, vive = 1.6) {
  const l = (v) => v[0] * 0.3 + v[1] * 0.59 + v[2] * 0.11, moyen = l(c), papier = l(fond), clair = papier > 127;
  c = c.map((v) => borne(moyen + (v - moyen) * vive, 0, 255));
  for (let k = 0; k < 12 && (clair ? l(c) > papier - 88 : l(c) < papier + 88); k++) c = c.map((v) => (clair ? v * 0.9 : v + (255 - v) * 0.1));
  return c;
}
const css = (c) => `rgb(${c.map(Math.round).join(" ")})`;
const rvb = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));

/// Le dessin entier, d'avance : `P`, les points du trait dans l'ordre, chacun
/// avec son instant, son épaisseur et sa couleur.
function tracer(W, H, { lue, forme, spectre, portrait, genre, m, graine }) {
  // Le dessin remplit sa place, même si l'image n'occupe qu'un coin de la pochette.
  const etroit = W < 620, xs = lue.contours.flatMap((c) => c.pts.map((p) => p[0])), ys = lue.contours.flatMap((c) => c.pts.map((p) => p[1]));
  const bornes = (v) => v.reduce(([a, b], x) => [Math.min(a, x), Math.max(b, x)], [1, 0]), [x0, x1] = bornes(xs), [y0, y1] = bornes(ys);
  const large = etroit ? W * 0.86 : W * 0.64, haut = etroit ? H * 0.64 : H * 0.86;
  const S = Math.min(large / Math.max(0.1, x1 - x0), haut / Math.max(0.1, y1 - y0), Math.min(large, haut) * 1.7);
  const X = (etroit ? W / 2 : W - Math.max(28, W * 0.045) - Math.max(large * 0.86, (x1 - x0) * S) / 2) - ((x0 + x1) / 2) * S;
  const Y = (etroit ? H - 22 - haut / 2 : H / 2) - ((y0 + y1) / 2) * S;
  const base = relier(lue.contours), entend = oreille(forme, spectre), fond = rvb(m.fond), n = COTE;
  if (!base.length) return null;
  // Un point par pixel, pour que les gestes restent ronds. `tour` : la longueur
  // faite d'une traite, à l'aller ou au retour ; un lien prend un peu de ventre.
  const L = [];
  let tour = -1, avant = null;
  for (const p of base) {
    if (!avant || p.sorte !== avant.sorte) tour++;
    const q = avant ?? p, d = Math.hypot(p.x - q.x, p.y - q.y), N = Math.max(1, Math.round(d * S));
    // Le ventre est du même côté à l'aller et au retour : le lien ne se dédouble pas.
    const ventre = p.sorte === "lien" ? Math.min(0.12, d) * 0.14 * (p.x + p.y > q.x + q.y ? 1 : -1) : 0;
    for (let k = 1; k <= N; k++) {
      const u = k / N, v = Math.sin(Math.PI * u) * ventre;
      L.push({ x: entre(q.x, p.x, u) - ((p.y - q.y) / (d || 1)) * v, y: entre(q.y, p.y, u) + ((p.x - q.x) / (d || 1)) * v, sorte: p.sorte, tour });
    }
    avant = p;
  }
  // L'instant de chaque point : la plume va d'un pas égal, plus vite sur les liens.
  let tout = 0;
  for (const p of L) p.t = tout += p.sorte === "lien" ? 0.4 : 1;
  const saille = (x, y) => (x < 0 || y < 0 || x >= 1 || y >= 1 ? 0 : lue.saille[Math.floor(y * n) * n + Math.floor(x * n)]);
  const tours = [];
  L.forEach((p, i) => {
    const a = L[Math.max(0, i - 6)], b = L[Math.min(L.length - 1, i + 6)], d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    p.tx = (b.x - a.x) / d;
    p.ty = (b.y - a.y) / d;
    const t = (tours[p.tour] ??= { a: i, b: i, cote: 0 });
    t.b = i;
    // Le côté où l'image a de la matière, le même pour toute la traite.
    t.cote += saille(p.x - p.ty * 0.02, p.y + p.tx * 0.02) - saille(p.x + p.ty * 0.02, p.y - p.tx * 0.02);
  });
  const { bpm, annee, note, mineur, nervosite } = portrait, vif = portrait.energie ?? 0.5, outil = outilDe(genre);
  // L'encre d'avant l'an 2000 brunit, et manque par endroits.
  const age = annee ? borne((2000 - annee) / 45) : 0, sombre = fond[0] * 0.3 + fond[1] * 0.59 + fond[2] * 0.11 < 128;
  const encre = css(rvb(m.texte).map((v, k) => entre(v, rvb(sombre ? "#D0A06A" : "#7A4520")[k], 0.85 * age)));
  // Le fil : la tonalité sur le cycle des quintes, comme dans l'atelier.
  const fil = note == null ? encre : css(lisible(deTeinte(((note * 7) % 12) * 30, mineur ? 0.45 : 0.8, 0.5), fond, 1));
  const vive = mineur == null ? 1.6 : mineur ? 1 : 1.9;
  // Un geste par temps, une fois le trait assez long pour ça ; doux, un par mesure.
  let temps = ((forme?.duree_s ?? 200) * (bpm > 30 ? bpm : 100)) / 60;
  while (L.length / temps < 7) temps /= 2;
  while (L.length / temps > 16) temps *= 2;
  const P = [{ x: -6, y: Y + base[0].y * S, f: 0, e: 2, c: fil }], grain = borne(Math.min(large, haut) / 430, 0.8, 1.6);
  let phase = 0, l = 0;
  L.forEach((p, i) => {
    const f = entre(0.012, 1, p.t / tout), { fort, aigu, famille } = entend(f), elan = borne(fort * entre(0.12, 1.2, vif));
    let { x, y } = p, c = fil, e = 1.6;
    if (p.sorte === "encre" && i) {
      const sec = Math.sin(i * 0.021 + graine) + Math.sin(i * 0.0473 + graine * 2) + Math.sin(i * 0.113);
      c = encre;
      // Le plein : le trait qui descend vers la gauche, comme pour un droitier.
      e = (outil.large + outil.plein * Math.abs(p.tx - p.ty) * 0.7 * entre(0.5, 1, fort) + 2.4 * outil.force * elan ** 1.7) * (sec < -2.6 + 2.1 * age ? 0.3 : 1);
      // Un tremblement sans période, qui va et vient : régulier, il ferait des perles.
      const v = (nervosite ?? 0) * 0.0022 * (Math.sin(i * 0.41 + 3 * Math.sin(i * 0.053)) + Math.sin(i * 0.173 + graine)) * (1 + Math.sin(i * 0.019 + graine));
      x -= p.ty * v;
      y += p.tx * v;
    }
    phase += (temps / L.length) * entre(0.3, 1, borne(elan * 2));
    if (p.sorte === "retour") {
      const t = tours[p.tour], cote = t.cote >= 0 ? 1 : -1, g = graine + famille * 17.3, geste = Math.floor(alea(g) * 3), u = phase % 1;
      const nx = -p.ty * cote, ny = p.tx * cote, portee = 0.006 + 0.15 * elan ** 1.7;
      // Le geste va jusqu'où l'image a de la matière, et s'éteint aux deux bouts.
      let loin = 0;
      while (loin < portee && saille(p.x + nx * (loin + 0.016), p.y + ny * (loin + 0.016)) > 0.2) loin += 0.005;
      l = entre(l, Math.max(loin, 0.004 + 0.016 * elan), 0.12);
      const tenu = Math.min(1, (i - t.a) / 14, (t.b - i) / 14);
      const h = entre((1 - Math.cos(2 * Math.PI * u)) / 2, 1 - Math.abs(2 * u - 1), aigu) * tenu;
      // Trois gestes : la hachure droite, la hachure penchée, la boucle.
      const penche = geste === 1 ? l * h * entre(-0.9, 0.9, alea(g, 3)) : geste === 2 ? Math.sin(2 * Math.PI * u) * Math.min(l, 0.045) * 0.55 * tenu : 0;
      x += nx * l * h + p.tx * penche;
      y += ny * l * h + p.ty * penche;
      const k = borne(Math.floor(y * n), 0, n - 1) * n + borne(Math.floor(x * n), 0, n - 1);
      c = `rgb(${lisible(lue.canaux.map((v) => v[k]), fond, vive).map((v) => Math.round(v / 16) * 16).join(" ")})`;
      e = entre(1, 1.9, elan) * entre(1, outil.large, 0.4);
    }
    P.push({ x: X + x * S, y: Y + y * S, f, e: e * grain, c });
  });
  return { P };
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

/// Trace les points de `a` à `b`, en changeant de plume quand il le faut.
function tirer(g, P, a, b, ou = (p) => [p.x, p.y]) {
  let i = Math.max(1, a);
  while (i <= b) {
    const { c, e } = P[i];
    g.strokeStyle = c;
    g.lineWidth = e;
    g.beginPath();
    g.moveTo(...ou(P[i - 1], i - 1));
    for (; i <= b && P[i].c === c && Math.abs(P[i].e - e) < 0.25; i++) g.lineTo(...ou(P[i], i));
    g.stroke();
  }
}

/// Dessine le trait jusqu'à `f`, la part jouée. `piste`, le morceau ; `img`, sa
/// pochette (ou `null`) ; `spectre`, celui de la barre de lecture ; `portrait`,
/// ce qu'on sait de lui (`portrait.js`) ; `genre`, le nom de sa famille ; `joue`, vrai si le son avance.
function ligne(g, W, H, { piste, f, img, spectre, portrait, genre, m, calme, joue }) {
  if (etat.chemin !== piste.path) charger(piste.path);
  const h = performance.now(), dt = Math.min(0.1, (h - etat.vue) / 1000);
  if (h - etat.vue > 1000) etat.plume = 0; // la vue s'ouvre : la plume rattrape le morceau
  etat.vue = h;
  if (etat.attend || !img) return false;
  if (etat.lue?.img !== img) etat.lue = lire(img);
  const dpr = g.canvas.width / W, cle = `${piste.path}:${W}:${H}:${m.id}:${!!etat.forme}:${spectre?.largeur ?? 0}:${portrait.signe}:${portrait.energie}:${genre}`;
  if (etat.cle !== cle || etat.dessin?.lue !== etat.lue) {
    etat.dessin = { lue: etat.lue, ...tracer(W, H, { lue: etat.lue, forme: etat.forme, spectre, portrait, genre, m, graine: graineDe(piste.path) }) };
    etat.cle = cle;
    etat.toile = document.createElement("canvas");
    etat.toile.width = g.canvas.width;
    etat.toile.height = g.canvas.height;
    etat.pose = 0;
  }
  const { P } = etat.dessin;
  if (!P) return false;
  f = borne(f || 0);
  // La plume court après l'instant entendu ; en temps normal elle y est.
  const ecart = f - etat.plume;
  etat.plume = calme || Math.abs(ecart) < 0.002 ? f : etat.plume + ecart * (1 - Math.exp(-dt * 3.2));
  etat.presence = borne(etat.presence + (etat.survol != null ? dt : -dt) * (calme ? 99 : 4));

  const au = etat.plume, k = rangDe(P, au), sec = Math.max(0, k - FREMIT), s = etat.toile.getContext("2d");
  s.setTransform(dpr, 0, 0, dpr, 0, 0);
  s.lineCap = s.lineJoin = g.lineCap = g.lineJoin = "round";
  if (sec < etat.pose) {
    s.clearRect(0, 0, W, H);
    etat.pose = 0;
  }
  if (sec > etat.pose) tirer(s, P, etat.pose + 1, sec);
  etat.pose = sec;
  // La suite, devinée au survol.
  if (etat.presence > 0) {
    g.globalAlpha = 0.2 * etat.presence;
    g.strokeStyle = m.texte;
    g.lineWidth = 1;
    g.beginPath();
    for (let i = k; i < P.length; i++) g.lineTo(P[i].x, P[i].y);
    g.stroke();
    g.globalAlpha = 1;
  }
  g.drawImage(etat.toile, 0, 0, W, H);
  // Près de la plume le trait vibre encore, comme une corde, puis se pose.
  const ampleur = calme || !joue ? 0 : P[k].e * 0.7;
  const p = P[Math.max(0, k - 1)], q = P[k], u = q.f > p.f ? borne((au - p.f) / (q.f - p.f)) : 1;
  const pointe = [entre(p.x, q.x, u), entre(p.y, q.y, u)];
  tirer(g, P, sec + 1, k, (r, i) => {
    if (i >= k) return pointe;
    const e = ampleur * Math.sin((Math.PI * (k - i)) / FREMIT) * Math.sin((k - i) * 0.5 + h * 0.021);
    return [r.x + e, r.y - e];
  });
  if (au < 0.999) {
    g.fillStyle = m.accent;
    g.beginPath();
    g.arc(...pointe, 4.5, 0, 2 * Math.PI);
    g.fill();
  }
  // L'instant visé.
  if (etat.survol != null) {
    const v = P[rangDe(P, etat.survol)];
    g.strokeStyle = m.accent;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(v.x, v.y, 7, 0, 2 * Math.PI);
    g.stroke();
  }
  return true;
}

/// La part du morceau dessinée au plus près de (x, y) ; `null` loin du trait.
function instantLigne(x, y) {
  if (!etat.dessin?.P || etat.attend) return null;
  let mieux = PRISE ** 2, f = null;
  for (const p of etat.dessin.P) {
    const d = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d < mieux) [mieux, f] = [d, p.f];
  }
  return f;
}
const viser = (f) => { etat.survol = f; };

export { instantLigne, ligne, outilDe, viser };
