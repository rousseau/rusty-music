// Les mondes sans fleurs de « Dedans » (25 déc. 2026) : une ville la nuit, des
// méduses, la mer en estampe, des papiers découpés.
//
// Ils disent la même chose que le jardin, avec d'autres êtres : de gauche à
// droite le temps du morceau, haut où c'est fort, et une musique qui revient
// ramène toujours la même figure. Ce qui ne passe qu'une fois est neutre.
//
// Chaque monde a deux fonctions. `semer(o)` place une fois ses figures pour une
// taille de vue ; `dessiner(c, scene, o)` les peint, à chaque image. `o` : ce
// qu'il faut savoir du morceau et de l'instant (voir `contexte`, `dedans.js`).
// Les trois premiers peignent en encres codées (rouge, vert, bleu), que leur
// matière interprète (`matieres-shader.js`) ; les papiers, en vraies couleurs.
//
// Hors de la chaîne d'exécution (`main.js`), comme `dedans.js`.
import { alea, borne, doux, entre } from "./plantes.js";

const TOUR = 2 * Math.PI;
/// Sous la phrase, en haut à gauche, rien ne monte trop.
const plafond = (o, x) => (x < Math.max(o.W * 0.3, 270) ? 0.5 : 1);
const page = (c, o) => c.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);

/* ------------------------------------------------------------ la ville */

// Un immeuble par endroit du morceau, haut où c'est fort. Un passage qui
// revient ramène le même toit et les mêmes fenêtres colorées ; elles s'allument
// à son arrivée, et battent avec les notes quand cette musique est là.
const SOL = 0.8; // l'horizon, en part de la hauteur ; dessous, le reflet

const ALLUMEES = [
  (i, j) => (i + j) % 2 === 0, (i, j) => j % 3 !== 2, (i) => i % 2 === 0,
  (i, j) => (i * 2 + j) % 5 < 3, (i, j) => j % 2 === 0, (i, j) => (i + 2 * j) % 3 !== 0,
];

function semerVille(o) {
  const { W, H } = o, loin = [], pres = [];
  for (let x = -W * 0.02, i = 0; x < W; i++) {
    const w = H * entre(0.05, 0.12, alea(i, o.graine)), t = o.instant(x + w / 2);
    loin.push([x, w + 1, H * plafond(o, x) * (0.16 + 0.3 * o.volume(t) + 0.1 * alea(i, o.graine + 2))]);
    x += w;
  }
  for (let x = W * 0.01, i = 0; x < W * 0.985; i++) {
    const g = o.graine + i * 7.3, w = H * entre(0.075, 0.135, alea(g, 1)), t = o.instant(x + w / 2), p = o.passage(t);
    const h = H * plafond(o, x) * entre(0.2, 0.62, o.volume(t) ** 1.2) * entre(0.72, 1.08, alea(g, 2));
    const a = H * 0.0125, colonnes = Math.max(2, Math.floor((w - a) / (a * 1.25))), rangs = Math.floor((h - a * 2) / (a * 1.65));
    const marge = (w - colonnes * a * 1.25 + a * 0.45) / 2, fenetres = [];
    const allumee = p.fleur < 0 ? (k, j) => alea(g + k, j) > 0.86 : ALLUMEES[p.fleur % ALLUMEES.length];
    for (let k = 0; k < colonnes; k++) for (let j = 0; j < rangs; j++) {
      if (!allumee(k, j) || alea(g + k * 3, j + 5) < 0.16) continue;
      fenetres.push({ x: x + marge + k * a * 1.25, y: H * SOL - h + a * 1.4 + j * a * 1.65, a: a * 0.8, b: a * 1.05, n: (k * 5 + j * 7) % 12, retard: alea(g + k, j + 9) * 5 });
    }
    pres.push({ x, w, h, t, p, toit: p.fleur < 0 ? 5 : p.fleur % 5, fenetres });
    x += w + H * entre(0.004, 0.05, alea(g, 3) ** 2);
  }
  return { loin, pres };
}

function toit(c, b, y) {
  const { x, w, toit: t } = b, m = x + w / 2;
  if (t === 0) { // une flèche
    c.moveTo(m - w * 0.2, y); c.lineTo(m, y - w * 1.1); c.lineTo(m + w * 0.2, y);
  } else if (t === 1) { // des gradins
    c.rect(x + w * 0.15, y - w * 0.16, w * 0.7, w * 0.17); c.rect(x + w * 0.32, y - w * 0.34, w * 0.36, w * 0.19);
  } else if (t === 2) { // un château d'eau
    c.rect(m - w * 0.2, y - w * 0.52, w * 0.4, w * 0.32); c.rect(m - w * 0.15, y - w * 0.22, w * 0.05, w * 0.23); c.rect(m + w * 0.1, y - w * 0.22, w * 0.05, w * 0.23);
    c.moveTo(m - w * 0.24, y - w * 0.5); c.lineTo(m, y - w * 0.7); c.lineTo(m + w * 0.24, y - w * 0.5);
  } else if (t === 3) { // un pan coupé
    c.moveTo(x, y + 1); c.lineTo(x + w, y - w * 0.5); c.lineTo(x + w, y + 1);
  } else if (t === 4) { // un dôme
    c.moveTo(x + w * 0.88, y + 1); c.arc(m, y, w * 0.38, 0, Math.PI, true); c.rect(m - 1, y - w * 0.62, 2, w * 0.3);
  }
}

function dessinerVille(c, { loin, pres }, o) {
  const { W, H, h, v } = o, sol = H * SOL;
  page(c, o);
  c.globalCompositeOperation = "source-over";
  c.fillStyle = "rgb(80,0,0)";
  c.beginPath();
  for (const [x, w, b] of loin) c.rect(x, sol - b, w, b);
  c.fill();
  c.fillStyle = "rgb(170,0,0)";
  c.beginPath();
  for (const b of pres) {
    c.rect(b.x, sol - b.h, b.w, b.h);
    toit(c, b, sol - b.h);
  }
  c.fill();
  // Les fenêtres, par couleur et par force : peu de `fill`, beaucoup de carrés.
  const lots = new Map();
  for (const b of pres) {
    const age = o.venu - b.t, vif = b.p.famille === o.ici.famille && age > 0;
    if (age <= 0) continue;
    for (const f of b.fenetres) {
      if (age < f.retard) continue;
      const force = vif && b.p.fleur >= 0 ? Math.round(borne(0.35 + 0.8 * o.note(f.n)) * 5) / 5 : 0.4;
      const cle = `${b.p.fleur < 0 ? 2 : b.p.fleur % 2}:${force}`;
      if (!lots.has(cle)) lots.set(cle, []);
      lots.get(cle).push(f);
    }
  }
  for (const [cle, liste] of lots) {
    const [genre, force] = cle.split(":").map(Number), n = Math.round(255 * force);
    c.fillStyle = [`rgb(120,${n},0)`, `rgb(120,0,${n})`, `rgb(120,${n * 0.8},${n * 0.8})`][genre];
    c.beginPath();
    for (const f of liste) c.rect(f.x, f.y, f.a, f.b);
    c.fill();
  }
  // Le viaduc, et le train de nuit : c'est lui, la tête de lecture.
  c.fillStyle = "rgb(200,0,0)";
  c.fillRect(0, sol - H * 0.034, W, H * 0.008);
  for (let x = H * 0.03; x < W; x += H * 0.09) c.fillRect(x, sol - H * 0.03, H * 0.008, H * 0.032);
  const L = H * 0.072, tete = o.x(o.t), y = sol - H * 0.034 - H * 0.026 + (o.calme ? 0 : Math.sin(h / 90) * 0.3 * v);
  for (let k = 0; k < 5; k++) {
    const x = tete - (k + 1) * (L + H * 0.004);
    c.fillStyle = "rgb(255,0,0)";
    c.beginPath();
    c.moveTo(x, y); c.lineTo(x + L - (k ? 0 : H * 0.012), y); c.lineTo(x + L, y + H * 0.012); c.lineTo(x + L, y + H * 0.024); c.lineTo(x, y + H * 0.024);
    c.fill();
    c.fillStyle = "rgb(120,255,190)";
    for (let j = 0; j < 5; j++) c.fillRect(x + H * 0.005 + j * H * 0.0132, y + H * 0.006, H * 0.0088, H * 0.008);
  }
  c.beginPath();
  c.arc(tete, y + H * 0.018, H * 0.004, 0, TOUR);
  c.fill();
}

/* ------------------------------------------------------------ les abysses */

// Une musique qui revient ramène la même méduse, haut dans l'eau quand elle est
// forte. Ce qui ne passe qu'une fois est une algue. Un banc de poissons suit la
// tête de lecture.
const MEDUSES = [ // hauteur de l'ombrelle, tentacules, longueur, bras
  [0.78, 9, 3.1, 3], [0.5, 14, 1.5, 0], [1.1, 5, 4.2, 4], [0.62, 7, 2.2, 5], [0.9, 18, 2.6, 0], [0.42, 4, 3.6, 2],
];

function semerAbysses(o) {
  const { W, H } = o, meduses = [], algues = [];
  for (const p of o.passages) {
    const large = o.x(p.fin_s) - o.x(p.debut_s);
    if (p.fleur < 0) continue;
    const n = Math.max(1, Math.min(4, Math.round(large / (H * 0.24))));
    for (let k = 0; k < n; k++) {
      const g = o.graine + p.i * 41 + k * 13, t = entre(p.debut_s, p.fin_s, (k + entre(0.3, 0.7, alea(g, 1))) / n), x = o.x(t);
      const y = H * Math.max(plafond(o, x) < 1 ? 0.52 : 0.12, 0.62 - 0.44 * o.volume(t) + 0.16 * (alea(g, 2) - 0.5));
      meduses.push({ x, y, t, p, g, r: H * entre(0.042, 0.082, alea(g, 3)) * (k ? 0.72 : 1), genre: MEDUSES[p.fleur % MEDUSES.length] });
    }
  }
  for (let x = W * 0.01, i = 0; x < W; i++) {
    const g = o.graine + i * 5.7, t = o.instant(x), unique = o.passage(t).fleur < 0;
    algues.push({ x, t, g, p: o.passage(t), h: H * (unique ? entre(0.2, 0.55, o.volume(t)) * plafond(o, x) ** 0.4 : 0.1) * entre(0.6, 1.15, alea(g, 1)) });
    x += H * entre(0.02, unique ? 0.075 : 0.13, alea(g, 2));
  }
  return { meduses, algues };
}

function meduse(c, m, o, encre) {
  const [haut, brins, long, bras] = m.genre, age = o.venu - m.t, vif = m.p.famille === o.ici.famille && age > 0;
  const jour = age <= 0 ? 0.16 : entre(0.16, vif ? 1 : 0.6, doux(age / 2.5));
  const temps = o.calme ? 1 : o.h / 1000, bat = Math.sin(temps * (vif ? 2.6 : 1.3) + m.g), r = m.r * (vif ? 1.12 : 1);
  const large = r * (1 - 0.13 * bat), h = r * haut * (1 + 0.16 * bat), y = m.y - r * 0.18 * bat + Math.sin(temps * 0.35 + m.g) * r * 0.3;
  const x = m.x + Math.sin(temps * 0.21 + m.g * 2) * r * 0.25;
  c.strokeStyle = c.fillStyle = encre;
  c.lineCap = "round";
  // Les tentacules, à la traîne de l'ombrelle.
  c.lineWidth = Math.max(0.6, r * 0.022);
  c.globalAlpha = jour * 0.62;
  c.beginPath();
  for (let k = 0; k < brins; k++) {
    const u = (k + 0.5) / brins * 2 - 1, L = r * long * entre(0.6, 1, alea(m.g, k + 3)), x0 = x + u * large * 0.86;
    c.moveTo(x0, y);
    for (let j = 1; j <= 9; j++) {
      const q = j / 9;
      c.lineTo(x0 + Math.sin(temps * 1.5 - q * 5 + k * 1.3 + m.g) * r * 0.2 * q + u * r * 0.2 * q, y + L * q * (1 - 0.06 * bat));
    }
  }
  c.stroke();
  c.lineWidth = r * 0.1;
  c.globalAlpha = jour * 0.34;
  c.beginPath();
  for (let k = 0; k < bras; k++) {
    const u = (k + 0.5) / bras * 2 - 1, x0 = x + u * large * 0.32;
    c.moveTo(x0, y - h * 0.1);
    for (let j = 1; j <= 8; j++) c.lineTo(x0 + Math.sin(temps * 1.2 - j * 0.8 + k * 2) * r * 0.13 * (j / 5), y + (r * long * 0.5 * j) / 8);
  }
  c.stroke();
  // L'ombrelle, et son ourlet festonné.
  const cloche = () => {
    c.beginPath();
    c.moveTo(x - large, y);
    c.bezierCurveTo(x - large * 1.02, y - h * 1.3, x + large * 1.02, y - h * 1.3, x + large, y);
    for (let k = 0; k < 8; k++) c.quadraticCurveTo(x + large * (1 - (k + 0.5) / 4), y + r * 0.13, x + large * (1 - (k + 1) / 4), y);
  };
  cloche();
  c.globalAlpha = jour * 0.36;
  c.fill();
  c.globalAlpha = jour * 0.95;
  c.lineWidth = Math.max(0.8, r * 0.035);
  c.stroke();
  c.globalAlpha = jour * 0.42;
  c.lineWidth = Math.max(0.5, r * 0.02);
  c.beginPath();
  for (const u of [-0.6, -0.3, 0, 0.3, 0.6]) {
    c.moveTo(x + u * large * 1.2, y);
    c.quadraticCurveTo(x + u * large * 1.1, y - h * 0.7, x + u * large * 0.2, y - h * 0.93);
  }
  c.stroke();
  c.globalAlpha = jour * 0.7;
  c.beginPath();
  c.ellipse(x, y - h * 0.42, large * 0.3, h * 0.18, 0, 0, TOUR);
  c.fill();
}

function dessinerAbysses(c, { meduses, algues }, o) {
  const { W, H, v } = o, temps = o.calme ? 1 : o.h / 1000;
  page(c, o);
  c.lineCap = "round";
  c.strokeStyle = c.fillStyle = "#f00";
  for (const a of algues) {
    const vif = a.p.i === o.ici.i, pts = [[a.x, H * 1.01]];
    c.globalAlpha = (o.venu > a.t ? 0.75 : 0.36) * entre(0.55, 1, alea(a.g, 4));
    for (let k = 1; k <= 9; k++) {
      const q = k / 9;
      pts.push([a.x + Math.sin(temps * 0.7 + a.x / 90 - q * 2.4) * H * (vif ? 0.034 : 0.02) * q * (a.h / H) * 4, H * 1.01 - a.h * q]);
    }
    c.lineWidth = H * 0.003;
    c.beginPath();
    pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.stroke();
    c.beginPath();
    for (let k = 1; k < pts.length; k++) {
      const [x, y] = pts[k], s = (k + Math.floor(a.g)) % 2 ? 1 : -1, l = H * 0.034 * (1.15 - k / 11);
      c.moveTo(x, y);
      c.quadraticCurveTo(x + s * l * 0.7, y - l * 0.1, x + s * l, y - l * 0.95);
      c.quadraticCurveTo(x + s * l * 0.16, y - l * 0.8, x, y);
    }
    c.fill();
  }
  for (const m of meduses) meduse(c, m, o, m.p.fleur % 2 ? "#00f" : "#0f0");
  // Le banc : plus la musique est forte, plus il est dense.
  c.fillStyle = "rgb(0,120,100)";
  c.globalAlpha = 1;
  c.beginPath();
  const cx = o.x(o.t), cy = H * (0.6 - 0.26 * v), n = 10 + Math.round(34 * v);
  for (let k = 0; k < n; k++) {
    const a = alea(k, 3) * TOUR + temps * entre(0.1, 0.3, alea(k, 4)), d = Math.sqrt(alea(k, 5)) * H * 0.11, l = H * entre(0.008, 0.015, alea(k, 6));
    const x = cx + Math.cos(a) * d * 1.5, y = cy + Math.sin(a) * d * 0.62, b = Math.sin(temps * 7 + k) * l * 0.22;
    c.moveTo(x + l, y);
    c.quadraticCurveTo(x, y - l * 0.5, x - l * 0.8, y + b * 0.3);
    c.lineTo(x - l * 1.4, y - l * 0.35 + b); c.lineTo(x - l * 1.4, y + l * 0.35 + b); c.lineTo(x - l * 0.8, y + b * 0.3);
    c.quadraticCurveTo(x, y + l * 0.5, x + l, y);
  }
  c.fill();
}

/* ------------------------------------------------------------ la mer */

// La houle est le volume du morceau ; la barque, la tête de lecture. Une
// musique qui revient ramène le même vol d'oiseaux ; un passage unique, un
// rocher. Le trait est gravé d'avance, les couleurs s'impriment en jouant.
const COUCHES = [[0.6, 0.45, 70], [0.67, 0.7, 115], [0.755, 0.95, 160], [0.86, 1.15, 205], [0.97, 1.3, 245]];

function semerMer(o) {
  const { H } = o, vols = [], rochers = [];
  for (const p of o.passages) {
    const large = o.x(p.fin_s) - o.x(p.debut_s), g = o.graine + p.i * 29;
    if (p.fleur < 0) {
      const t = entre(p.debut_s, p.fin_s, entre(0.35, 0.65, alea(g, 1)));
      rochers.push({ x: o.x(t), t, g, h: H * entre(0.05, 0.13, alea(g, 2)), w: Math.min(large * 0.7, H * entre(0.12, 0.22, alea(g, 3))) });
      continue;
    }
    // Au moins trois : un vol, pas un oiseau perdu.
    const n = 3 + (p.fleur % 3) + Math.min(4, Math.floor(large / (H * 0.2)));
    const x0 = o.x((p.debut_s + p.fin_s) / 2), y0 = H * (plafond(o, x0 - large / 3) < 1 ? 0.47 : 0.4 - 0.22 * p.volume / (o.fort || 1));
    for (let k = 0; k < n; k++) {
      const rang = Math.ceil(k / 2) * (k % 2 ? 1 : -1), a = alea(g, k + 5);
      vols.push({ p, t: entre(p.debut_s, p.fin_s, k / n), g: g + k, x: x0 + rang * H * 0.056 + (a - 0.5) * H * 0.02, y: y0 + Math.abs(rang) * H * 0.027 * (p.fleur % 2 ? 1 : -0.7) + (a - 0.5) * H * 0.02, r: H * entre(0.024, 0.036, alea(g, k + 9)) });
    }
  }
  return { vols, rochers };
}

/// Un oiseau, ailes à `u` (-1 en bas, 1 en haut) ; `cou` : une grue.
function oiseau(c, x, y, r, u, cou) {
  const h = r * 0.62 * u;
  c.beginPath();
  c.moveTo(x - r, y - h);
  c.quadraticCurveTo(x - r * 0.42, y - h * 0.95 - r * 0.2, x, y - r * 0.08);
  c.quadraticCurveTo(x + r * 0.42, y - h * 0.95 - r * 0.2, x + r, y - h);
  c.quadraticCurveTo(x + r * 0.42, y - h * 0.4 + r * 0.03, x + r * 0.12, y + r * 0.14);
  c.lineTo(x - (cou ? r * 0.55 : r * 0.24), y + r * 0.22);
  c.lineTo(x - r * 0.1, y + r * 0.06);
  c.quadraticCurveTo(x - r * 0.42, y - h * 0.4 + r * 0.03, x - r, y - h);
  if (cou) {
    c.moveTo(x + r * 0.05, y - r * 0.05);
    c.lineTo(x + r * 0.62, y - r * 0.02); c.lineTo(x + r * 0.8, y + r * 0.05); c.lineTo(x + r * 0.05, y + r * 0.12);
  }
}

function dessinerMer(c, { vols, rochers }, o) {
  const { W, H, v } = o, temps = o.calme ? 1 : o.h / 1000, trait = Math.max(0.9, H * 0.0021);
  page(c, o);
  c.globalCompositeOperation = "source-over";
  c.lineJoin = c.lineCap = "round";
  // La houle : des crêtes pointues, plus hautes où le morceau est fort.
  const pas = Math.max(3, H * 0.007);
  const crete = (k, x) => {
    const [y, ampleur, ] = COUCHES[k], onde = H * (0.15 + 0.045 * k), force = o.volumeDoux(o.instant(x));
    const a = x / onde + temps * (0.05 + 0.03 * k) * (k % 2 ? 1 : -0.7) + k * 1.7, d = a - Math.floor(a);
    const forme = (d < 0.62 ? (d / 0.62) ** 2.1 : ((1 - d) / 0.38) ** 1.5) * entre(0.55, 1, alea(Math.floor(a), k));
    return H * y - H * (0.012 + 0.125 * force) * ampleur * forme;
  };
  const barque = () => {
    const x = o.x(o.t), y = Math.min(crete(1, x), crete(1, x + H * 0.02)) + H * 0.004, r = H * 0.05;
    c.save();
    c.translate(x, y);
    c.rotate(borne(Math.atan2(crete(1, x + r) - crete(1, x - r), 2 * r), -0.3, 0.3) + (o.calme ? 0 : Math.sin(temps * 1.4) * 0.05 * (0.4 + v)));
    c.strokeStyle = "rgb(255,0,0)";
    c.lineWidth = trait;
    c.fillStyle = "rgb(0,0,255)";
    c.beginPath(); // la voile
    c.moveTo(r * 0.06, -r * 2.25); c.quadraticCurveTo(r * (1 + 0.35 * v), -r * 1.3, r * 0.85, -r * 0.42); c.lineTo(r * 0.06, -r * 0.42); c.closePath();
    c.fill(); c.stroke();
    c.beginPath();
    for (const q of [0.25, 0.5, 0.75]) { c.moveTo(r * 0.06, -r * (0.42 + 1.83 * q)); c.lineTo(r * entre(0.95, 0.35, q), -r * (0.42 + 1.75 * q)); }
    c.stroke();
    c.fillStyle = "rgb(255,0,0)";
    c.fillRect(-r * 0.02, -r * 2.35, r * 0.06, r * 2.1);
    c.beginPath();
    c.moveTo(-r * 1.05, -r * 0.42); c.quadraticCurveTo(-r * 0.6, r * 0.1, 0, r * 0.1); c.quadraticCurveTo(r * 0.8, r * 0.1, r * 1.25, -r * 0.5); c.quadraticCurveTo(r * 0.5, -r * 0.18, -r * 1.05, -r * 0.42);
    c.fill();
    c.restore();
  };
  for (const r of rochers) {
    const y = H * 0.625, p = (u, q) => [r.x + u * r.w / 2, y - q * r.h];
    c.fillStyle = "rgb(0,110,0)";
    c.strokeStyle = "rgb(255,110,0)";
    c.lineWidth = trait;
    c.beginPath();
    [[-1, -0.4], [-0.8, 0.22], [-0.5, 0.4], [-0.3, 0.9], [-0.05, 1], [0.12, 0.62], [0.4, 0.72], [0.62, 0.3], [1, -0.4]]
      .forEach(([u, q], i) => (i ? c.lineTo(...p(u, q * entre(0.8, 1.1, alea(r.g, i)))) : c.moveTo(...p(u, q))));
    c.fill(); c.stroke();
    c.beginPath();
    for (let k = 0; k < 7; k++) { const u = entre(-0.6, 0.6, k / 6), q = 0.55 - Math.abs(u) * 0.5; c.moveTo(...p(u, q)); c.lineTo(...p(u + 0.05, q - 0.45)); }
    c.stroke();
  }
  COUCHES.forEach(([, , ton], k) => {
    const points = [];
    for (let x = -pas; x <= W + pas; x += pas) points.push([x, crete(k, x)]);
    c.beginPath();
    c.moveTo(-pas, H + 4);
    for (const [x, y] of points) c.lineTo(x, y);
    c.lineTo(W + pas, H + 4);
    c.fillStyle = `rgb(0,${ton},0)`;
    c.fill();
    // L'écume : du papier laissé blanc, juste sous la crête, où ça monte.
    c.fillStyle = "rgb(0,0,0)";
    c.beginPath();
    points.forEach(([x, y], i) => {
      const haut = (H * COUCHES[k][0] - y) / H, r = borne(haut * 26 - 0.55) * H * 0.0072 * (0.5 + 0.7 * alea(i, k));
      if (r > 0.4) { c.moveTo(x + r, y + r * 0.7); c.arc(x, y + r * 0.7, r, 0, TOUR); }
    });
    c.fill();
    c.strokeStyle = `rgb(255,${ton},0)`;
    for (const [bas, epais, saut] of [[0, 1.25, 0], [0.016, 0.6, 0.35], [0.031, 0.5, 0.55]]) {
      c.lineWidth = trait * epais;
      c.beginPath();
      let leve = true;
      points.forEach(([x, y], i) => {
        if (saut && alea(Math.floor(i / 9), k * 7 + bas * 900) < saut) { leve = true; return; }
        const Y = y + H * bas + (H * COUCHES[k][0] - y) * bas * 7;
        if (leve) c.moveTo(x, Y); else c.lineTo(x, Y);
        leve = false;
      });
      c.stroke();
    }
    if (k === 1) barque();
  });
  for (const b of vols) {
    const age = o.venu - b.t, vif = b.p.famille === o.ici.famille && age > 0, la = age > 0;
    const vol = o.calme ? 0.6 : Math.sin(temps * (vif ? 5 : 1.6) + b.g) * (vif ? 0.75 : 0.35) + 0.35;
    const arrive = la ? 1 - doux(age / 2.2) : 0; // ils viennent du large
    const x = b.x + arrive * H * 0.12 + (o.calme ? 0 : Math.sin(temps * 0.4 + b.g) * H * 0.008), y = b.y - arrive * H * 0.05 + (o.calme ? 0 : Math.sin(temps * 0.7 + b.g * 2) * H * 0.006);
    oiseau(c, x, y, b.r * (vif ? 1.14 : 1), vol, b.p.fleur % 3 === 1);
    c.lineWidth = trait * 0.7;
    c.strokeStyle = la ? "rgb(255,0,0)" : "rgb(110,0,0)";
    c.fillStyle = b.p.fleur % 2 ? "rgb(0,0,255)" : "rgb(215,0,0)";
    if (la) c.fill();
    c.stroke();
  }
}

/* ------------------------------------------------------------ les papiers */

// Une bande de papier par passage, haute où c'est fort. Une musique qui revient
// ramène la même couleur et la même découpe ; un passage unique reste nu. Les
// bandes montent quand la musique les atteint.
const PAPIERS = [ // la bande, la découpe
  ["#1F3F93", "#F3B8BF"], ["#DE4B2B", "#F6E7CC"], ["#EAAE2C", "#1B4F45"], ["#2C7A5C", "#F2C44B"], ["#EFA5AE", "#B5273A"], ["#2A2422", "#E9733C"],
];
const NUS = ["#C5D0CB", "#E6C6A0", "#D6CBE0", "#D9D2B4"];

/// Une découpe de la famille `n`, centrée en 0, large d'environ 2.
function decoupe(p, n, g) {
  if (n === 0) { // une algue
    const lobes = 5;
    for (const s of [1, -1]) for (let k = 0; k < lobes; k++) {
      const y = 0.95 - (k / lobes) * 1.8, l = 0.95 - 0.12 * k + 0.1 * alea(g, k);
      p.moveTo(0, y); p.bezierCurveTo(s * l * 0.5, y + 0.12, s * l * 1.1, y - 0.12, s * l * 0.92, y - 0.5); p.bezierCurveTo(s * l * 0.66, y - 0.34, s * l * 0.3, y - 0.3, 0, y - 0.22);
    }
    p.moveTo(-0.09, 1); p.lineTo(0.09, 1); p.lineTo(0.04, -1.05); p.lineTo(-0.04, -1.05);
  } else if (n === 1) { // des demi-disques empilés
    for (const y of [-0.42, 0.24, 0.9]) { p.moveTo(-0.72, y); p.arc(0, y, 0.72, Math.PI, 0); p.closePath(); }
  } else if (n === 2) { // un soleil
    for (let k = 0; k < 22; k++) { const a = (k / 22) * TOUR, r = k % 2 ? 0.58 : 0.98; p[k ? "lineTo" : "moveTo"](Math.cos(a) * r, Math.sin(a) * r); }
  } else if (n === 3) { // un peigne
    p.rect(-0.8, 0.45, 1.6, 0.34);
    for (let k = 0; k < 5; k++) { const x = -0.8 + k * 0.345; p.moveTo(x, 0.5); p.lineTo(x + 0.03, -0.75 - 0.15 * alea(g, k)); p.lineTo(x + 0.2, -0.75); p.lineTo(x + 0.22, 0.5); }
  } else if (n === 4) { // un oiseau plié
    p.moveTo(-1, 0.1); p.lineTo(-0.1, -0.15); p.lineTo(0.25, -0.95); p.lineTo(0.42, 0); p.lineTo(1, -0.28); p.lineTo(0.38, 0.55); p.lineTo(-0.2, 0.36); p.lineTo(-0.5, 0.75);
  } else { // une vague
    for (const y of [-0.5, 0.05, 0.6]) {
      p.moveTo(-0.9, y);
      p.bezierCurveTo(-0.5, y - 0.5, -0.2, y + 0.35, 0.1, y - 0.05); p.bezierCurveTo(0.4, y - 0.4, 0.6, y + 0.1, 0.9, y - 0.16);
      p.lineTo(0.9, y + 0.12); p.bezierCurveTo(0.6, y + 0.36, 0.4, y - 0.12, 0.1, y + 0.22); p.bezierCurveTo(-0.2, y + 0.6, -0.5, y - 0.2, -0.9, y + 0.26);
    }
  }
}

function semerPapiers(o) {
  const { H } = o;
  return o.passages.map((p) => {
    const g = o.graine + p.i * 17, x0 = o.x(p.debut_s) - H * 0.006, x1 = o.x(p.fin_s) + H * 0.006, w = x1 - x0;
    const h = H * plafond(o, x0) * entre(0.3, 0.8, borne(p.volume / (o.fort || 1)) ** 1.3) * entre(0.92, 1.06, alea(g, 1));
    // Une bande coupée à la main : les bords ne sont pas droits.
    const bande = new Path2D(), j = (k) => (alea(g, k) - 0.5) * H * 0.016;
    bande.moveTo(x0 + j(2), -h + j(3)); bande.lineTo((x0 + x1) / 2 + j(4), -h + j(5)); bande.lineTo(x1 + j(6), -h + j(7)); bande.lineTo(x1 + j(8), H * 0.1); bande.lineTo(x0 + j(9), H * 0.1); bande.closePath();
    const formes = [];
    if (p.fleur >= 0) {
      const cote = borne(w * 0.42, H * 0.03, H * 0.115), nx = Math.max(1, Math.floor(w / (cote * 2.25))), ny = Math.max(1, Math.floor((h - H * 0.03) / (cote * 2.35)));
      for (let a = 0; a < nx; a++) for (let b = 0; b < ny; b++) {
        const f = new Path2D();
        decoupe(f, p.fleur % PAPIERS.length, g + a * 3 + b);
        formes.push({ f, r: cote, x: x0 + (w * (a + 0.5)) / nx, y: -h + H * 0.02 + ((h - H * 0.02) * (b + 0.5)) / ny, a: (alea(g + a, b) - 0.5) * 0.24, k: a + b });
      }
    }
    return { p, g, h, bande, formes, couleurs: p.fleur < 0 ? [NUS[p.i % NUS.length]] : PAPIERS[p.fleur % PAPIERS.length] };
  });
}

function dessinerPapiers(c, bandes, o) {
  const { H, dpr, v } = o, temps = o.calme ? 0 : o.h / 1000;
  c.globalCompositeOperation = "source-over";
  /// Un papier posé : son ombre portée, puis lui.
  const poser = (f, couleur, matrice, haut, e) => {
    c.fillStyle = "#3a2415";
    for (const [d, a] of [[1, 0.13], [1.9, 0.08]]) {
      c.globalAlpha = a;
      c.setTransform(...matrice.slice(0, 4), matrice[4] + d * haut * dpr, matrice[5] + d * haut * 1.3 * dpr);
      c.fill(f);
    }
    c.globalAlpha = e;
    c.fillStyle = couleur;
    c.setTransform(...matrice);
    c.fill(f);
  };
  for (const b of bandes) {
    const age = o.venu - b.p.debut_s, monte = doux(age / 1.6), vif = b.p.famille === o.ici.famille && age > 0;
    // Pas encore venue : le tracé au crayon, là où elle se posera.
    if (monte < 1) {
      c.setTransform(dpr, 0, 0, dpr, 0, dpr * H);
      c.globalAlpha = 0.3;
      c.strokeStyle = "#7a6650";
      c.lineWidth = 1;
      c.setLineDash([5, 5]);
      c.stroke(b.bande);
      c.setLineDash([]);
    }
    if (monte <= 0) continue;
    const y = H + (1 - monte) * b.h * 1.05;
    poser(b.bande, b.couleurs[0], [dpr, 0, 0, dpr, 0, dpr * y], H * 0.004, 1);
    for (const f of b.formes) {
      const s = dpr * f.r * (vif ? 1 + 0.07 * v * Math.sin(temps * 4 + f.k) : 0.96), a = f.a + (vif ? Math.sin(temps * 1.8 + f.k * 1.1) * 0.16 : 0);
      const [co, si] = [Math.cos(a) * s, Math.sin(a) * s];
      poser(f.f, b.couleurs[1], [co, si, -si, co, dpr * f.x, dpr * (y + f.y)], H * (vif ? 0.0045 : 0.0025), 1);
    }
  }
  // Un disque au bout d'un fil : la tête de lecture.
  const x = o.x(o.t), bal = o.calme ? 0 : Math.sin(temps * 1.7) * (0.03 + 0.05 * v), L = H * (0.3 - 0.12 * v), disque = new Path2D();
  const px = x + Math.sin(bal) * L, py = Math.cos(bal) * L;
  page(c, o);
  c.globalAlpha = 0.8;
  c.strokeStyle = "#3a2a20";
  c.lineWidth = 1;
  c.beginPath(); c.moveTo(x, 0); c.lineTo(px, py); c.stroke();
  disque.arc(0, 0, H * (0.03 + 0.022 * v), 0, TOUR);
  poser(disque, "#E0402A", [dpr, 0, 0, dpr, dpr * px, dpr * (py + H * 0.03)], H * 0.008, 1);
}

const MONDES = {
  ville: { semer: semerVille, dessiner: dessinerVille },
  abysses: { semer: semerAbysses, dessiner: dessinerAbysses, graines: true },
  mer: { semer: semerMer, dessiner: dessinerMer },
  papiers: { semer: semerPapiers, dessiner: dessinerPapiers },
};

export { MONDES };
