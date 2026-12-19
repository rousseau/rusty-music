import "./accueil.js"; // l'ordre d'exécution : voir main.js
// Le Parcours d'Écouter : la playlist en cours, au centre (19 déc. 2026).
//
// Avant lui, lancer une playlist (✦ d'un album ou de l'inspecteur, radio ou
// playlist d'un artiste, playlist enregistrée) ne changeait rien au centre :
// la grille ou la liste d'où l'on venait restait affichée, et la playlist
// n'existait que dans la file, à droite. En Explorer, la même playlist se
// voyait pourtant (route sur la carte, mini-nuage du Lama). Règle désormais :
// **une playlist lancée a sa vue au centre**. En Écouter, c'est le Parcours,
// ouvert de lui-même au lancement (« ← » ramène où l'on était) et toujours
// accessible par « Parcours » dans le rail ; en Explorer, la visualisation
// courante, qui trace déjà la route.
//
// Quatre affichages de la même file, au choix (mémorisé par appareil) :
//  - Ruban : la forme de la playlist — une longueur par morceau au prorata de
//    sa durée, dans la couleur de sa famille ; l'énergie en aire, le tempo en
//    pointillés ; le curseur suit la lecture, un clic lit le morceau visé.
//  - Constellation : la bibliothèque entière, estompée (positions t-SNE du
//    Nuage, Règle 2), la route de la playlist et une comète à la lecture.
//  - Artistes : un disque par artiste (sa pochette), dans l'ordre d'écoute,
//    d'aire proportionnelle à son temps dans la playlist, relié à son année ;
//    l'anneau se remplit à mesure qu'on l'écoute.
//  - Pochette : la pochette du morceau redessinée pendant qu'il joue, d'une
//    manière qui dépend de sa famille (trame, mosaïque, traits, taches).
//
// Données : la file (`fileAttente.pistes`), les points de `map_view` (famille,
// position t-SNE, tempo, énergie, année) et les pochettes (`pochette`) — rien
// de neuf côté moteur. Un morceau pas encore analysé reste dessiné, en gris.
import {
  $, fileAttente, invoke, navigation, pochette, remonter, txt, vue,
} from "./socle.js";
import { carte } from "./carte.js";
import { couleursFamilles } from "./familles.js";
import { lecture } from "./etat-lecture.js";
import { poser, scrollActuel, selectionner } from "./ecouter.js";
import { demarrerLecture } from "./lecteur.js";

const CLE_AFFICHAGE = "rusty-music.parcours-affichage";
const AFFICHAGES = ["ruban", "constellation", "artistes", "pochette"];

const parcours = {
  affichage: AFFICHAGES.includes(localStorage.getItem(CLE_AFFICHAGE))
    ? localStorage.getItem(CLE_AFFICHAGE)
    : "ruban",
  points: null, // Map id → MapPoint
  pointsSource: null, // le tableau d'où `points` a été construit
  bornes: null, // étendue t-SNE de toute la bibliothèque
  familles: null, // Map rang → nom
  fond: null, // canevas hors écran : la bibliothèque estompée (constellation)
  cleFond: "",
  images: new Map(), // chemin → HTMLImageElement | null (pochettes)
  raf: 0,
  // Pochette : ce qui est déjà dessiné, pour reprendre sans tout refaire.
  toile: null,
  toilePour: "",
  toileFaits: 0,
  echantillon: null,
};

const vueEl = $("parcours-vue");
const cv = $("parcours-canevas");
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

/* ------------------------------------------------------------ données */

async function chargerDonnees() {
  const source = carte.points?.length ? carte.points : parcours.pointsSource;
  if (!source) {
    try {
      parcours.pointsSource = await invoke("map_view");
    } catch (e) {
      remonter(e, "parcours : map_view");
      parcours.pointsSource = [];
    }
  }
  const pts = carte.points?.length ? carte.points : parcours.pointsSource;
  if (pts !== parcours.points?.__source) {
    const m = new Map();
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      m.set(p.id, p);
      if (p.x < x0) x0 = p.x;
      if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.y > y1) y1 = p.y;
    }
    m.__source = pts;
    parcours.points = m;
    parcours.bornes = pts.length ? { x0, x1, y0, y1 } : null;
    parcours.cleFond = "";
  }
  if (!parcours.familles) {
    try {
      const f = carte.familles ?? (await invoke("families"));
      parcours.familles = new Map((f ?? []).map(([rang, nom]) => [rang, nom]));
    } catch {
      parcours.familles = new Map();
    }
  }
}

/// La file enrichie de ce que la carte sait de chaque morceau.
function morceaux() {
  return fileAttente.pistes.map((t) => {
    const p = parcours.points?.get(t.id);
    return {
      t,
      p,
      duree: Math.max(1, (t.duration_ms ?? p?.duration_ms ?? 180_000) / 1000),
      artiste: txt(p?.album_artist || t.artist, "(sans artiste)"),
      annee: p?.year ?? t.year ?? null,
    };
  });
}

/// Où en est la lecture : le rang dans la file, la position dans le morceau
/// (secondes) et depuis le début de la playlist.
function ouEnEst(ms) {
  const rang = Math.max(0, fileAttente.pistes.findIndex((t) => t.path === lecture.courant));
  let debut = 0;
  for (let i = 0; i < rang; i++) debut += ms[i].duree;
  const dans = Math.min(ms[rang]?.duree ?? 0, (lecture.positionMs ?? 0) / 1000);
  return { rang, dans, depuis: debut + dans };
}

function couleurFamille(p, teintes, neutre) {
  if (!p || p.cluster == null || p.cluster < 0) return neutre;
  return teintes[p.cluster % teintes.length] ?? neutre;
}

function nomFamille(p) {
  if (!p) return "";
  return parcours.familles?.get(p.cluster) ?? "";
}

function image(path) {
  if (parcours.images.has(path)) return parcours.images.get(path);
  parcours.images.set(path, null);
  pochette(path).then((src) => {
    if (!src) return;
    const img = new Image();
    img.onload = () => parcours.images.set(path, img);
    img.src = src;
  });
  return null;
}

function couleurs() {
  const s = getComputedStyle(document.documentElement);
  const v = (n) => s.getPropertyValue(n).trim();
  return {
    bg: v("--bg"), panel: v("--panel"), panel2: v("--panel2"), line: v("--line"),
    txt: v("--txt"), mut: v("--mut"), accent: v("--accent"), teintes: couleursFamilles(),
  };
}

function mmss(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/* ------------------------------------------------------------ affichages */

const M = 22; // marge intérieure du canevas

function ruban(g, W, H, ms, ou, c) {
  const total = ms.reduce((s, m) => s + m.duree, 0);
  const L = W - 2 * M;
  const X = (s) => M + (s / total) * L;
  const haut = 44, bas = H - 112;
  const debuts = [];
  let s = 0;
  for (const m of ms) { debuts.push(s); s += m.duree; }

  g.font = "11px system-ui, sans-serif";
  g.fillStyle = c.mut;
  g.fillText("énergie (aire) · tempo (pointillés)", M, 24);

  ms.forEach((m, i) => {
    const x0 = X(debuts[i]), x1 = X(debuts[i] + m.duree);
    const e = m.p?.energy;
    const h = (bas - haut) * Math.min(1, (e ?? 0.25) / 0.7);
    g.globalAlpha = i === ou.rang ? 0.95 : i < ou.rang ? 0.6 : 0.32;
    g.fillStyle = e == null ? c.line : couleurFamille(m.p, c.teintes, c.mut);
    // Une crête légère, propre au morceau (son id), pour que l'aire ne soit
    // pas un simple rectangle — l'enveloppe réelle reste à brancher.
    let graine = (m.t.id * 2654435761) >>> 0;
    const alea = () => ((graine = (graine * 1664525 + 1013904223) >>> 0) / 4294967296);
    g.beginPath();
    g.moveTo(x0 + 1, bas);
    for (let x = x0 + 1; x <= x1 - 1; x += 2) g.lineTo(x, bas - h * (0.72 + 0.28 * alea()));
    g.lineTo(x1 - 1, bas);
    g.closePath();
    g.fill();
  });
  g.globalAlpha = 1;

  g.setLineDash([3, 4]);
  g.strokeStyle = c.txt;
  g.lineWidth = 1.2;
  ms.forEach((m, i) => {
    const bpm = m.p?.bpm;
    if (bpm == null) return;
    const y = bas - Math.min(1, Math.max(0, (bpm - 55) / 125)) * (bas - haut);
    g.beginPath();
    g.moveTo(X(debuts[i]) + 2, y);
    g.lineTo(X(debuts[i] + m.duree) - 2, y);
    g.stroke();
  });
  g.setLineDash([]);

  const yb = bas + 12;
  ms.forEach((m, i) => {
    const x0 = X(debuts[i]), x1 = X(debuts[i] + m.duree);
    const actif = i === ou.rang;
    g.fillStyle = actif ? couleurFamille(m.p, c.teintes, c.accent) : c.panel2;
    g.fillRect(x0 + 1, yb, x1 - x0 - 2, 30);
    g.save();
    g.beginPath();
    g.rect(x0 + 4, yb, x1 - x0 - 8, 30);
    g.clip();
    g.fillStyle = actif ? c.bg : c.txt;
    g.font = `${actif ? "600 " : ""}11px system-ui, sans-serif`;
    g.fillText(m.artiste, x0 + 5, yb + 19);
    g.restore();
  });

  // Les années, sous le ruban, quand elles changent.
  g.fillStyle = c.mut;
  g.font = "11px system-ui, sans-serif";
  let derniere = null, xLibre = -Infinity;
  ms.forEach((m, i) => {
    const x = X(debuts[i]) + 4;
    if (m.annee && m.annee !== derniere && x > xLibre) {
      g.fillText(String(m.annee), x, yb + 50);
      xLibre = x + 40;
      derniere = m.annee;
    }
  });

  const xc = X(ou.depuis);
  g.strokeStyle = c.txt;
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(xc, haut - 6);
  g.lineTo(xc, yb + 34);
  g.stroke();
  g.fillStyle = c.txt;
  g.font = "600 11px system-ui, sans-serif";
  g.fillText(`${mmss(ou.depuis)} / ${mmss(total)}`, Math.min(xc + 6, W - M - 80), haut - 10);
  return { X, debuts, yb };
}

function versEcran(p, W, H) {
  const b = parcours.bornes;
  const sx = (W - 2 * M) / Math.max(1e-6, b.x1 - b.x0);
  const sy = (H - 2 * M - 16) / Math.max(1e-6, b.y1 - b.y0);
  const sc = Math.min(sx, sy);
  const ox = (W - (b.x1 - b.x0) * sc) / 2, oy = (H - 16 - (b.y1 - b.y0) * sc) / 2;
  return [ox + (p.x - b.x0) * sc, oy + (p.y - b.y0) * sc];
}

function constellation(g, W, H, ms, ou, c, t) {
  if (!parcours.bornes) return vide(g, W, H, c, "La carte n'est pas encore calculée : lance l'analyse depuis Bibliothèque.");
  const cle = `${W}x${H}:${parcours.points.size}:${document.documentElement.dataset.theme ?? ""}`;
  if (parcours.cleFond !== cle) {
    const f = document.createElement("canvas");
    const dpr = window.devicePixelRatio || 1;
    f.width = Math.round(W * dpr);
    f.height = Math.round(H * dpr);
    const gf = f.getContext("2d");
    gf.setTransform(dpr, 0, 0, dpr, 0, 0);
    gf.globalAlpha = 0.22;
    for (const p of parcours.points.values()) {
      const [x, y] = versEcran(p, W, H);
      gf.fillStyle = couleurFamille(p, c.teintes, c.mut);
      gf.fillRect(x, y, 2, 2);
    }
    parcours.fond = f;
    parcours.cleFond = cle;
  }
  g.drawImage(parcours.fond, 0, 0, W, H);

  const etapes = ms.map((m) => (m.p ? versEcran(m.p, W, H) : null));
  const presentes = etapes.map((e, i) => [e, i]).filter(([e]) => e);
  // La route : parcourue pleine, à venir en pointillés.
  g.lineCap = "round";
  for (let k = 1; k < presentes.length; k++) {
    const [a, ia] = presentes[k - 1], [b, ib] = presentes[k];
    const faite = ib <= ou.rang;
    g.strokeStyle = faite ? couleurFamille(ms[ia].p, c.teintes, c.accent) : c.mut;
    g.lineWidth = faite ? 2.4 : 1.2;
    g.setLineDash(faite ? [] : [2, 5]);
    g.globalAlpha = faite ? 0.9 : 0.6;
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  }
  g.setLineDash([]);
  g.globalAlpha = 1;
  g.font = "11px system-ui, sans-serif";
  let artistePrec = null;
  const etiquettes = []; // boîtes déjà posées : une étiquette ne couvre pas l'autre
  presentes.forEach(([[x, y], i]) => {
    const actif = i === ou.rang;
    g.fillStyle = i <= ou.rang ? couleurFamille(ms[i].p, c.teintes, c.accent) : c.line;
    g.beginPath();
    g.arc(x, y, actif ? 6 : 4, 0, 7);
    g.fill();
    if (ms[i].artiste !== artistePrec || actif) {
      g.font = `${actif ? "600 " : ""}11px system-ui, sans-serif`;
      const b = { x: x + 9, y: y - 19, w: g.measureText(ms[i].artiste).width, h: 14 };
      const libre = !etiquettes.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h);
      if (libre || actif) {
        g.fillStyle = actif ? c.txt : c.mut;
        g.fillText(ms[i].artiste, b.x, y - 8);
        etiquettes.push(b);
      }
    }
    artistePrec = ms[i].artiste;
  });
  // La comète : entre le morceau en cours et le suivant, au prorata.
  const ici = etapes[ou.rang];
  if (ici) {
    const la = etapes[ou.rang + 1] ?? ici;
    const f = Math.min(1, ou.dans / (ms[ou.rang]?.duree || 1));
    const cx = ici[0] + (la[0] - ici[0]) * f, cy = ici[1] + (la[1] - ici[1]) * f;
    const bpm = ms[ou.rang].p?.bpm ?? 90;
    const pouls = reduit.matches ? 0.5 : 0.5 + 0.5 * Math.sin(t * 6.283 * (bpm / 60));
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, 20 + 8 * pouls);
    gr.addColorStop(0, c.txt);
    gr.addColorStop(1, "transparent");
    g.globalAlpha = 0.85;
    g.fillStyle = gr;
    g.beginPath();
    g.arc(cx, cy, 30, 0, 7);
    g.fill();
    g.globalAlpha = 1;
  }
  g.fillStyle = c.mut;
  g.fillText("Toute la bibliothèque, estompée · la route de la playlist · la lueur suit la lecture", M, H - 10);
}

function artistes(g, W, H, ms, ou, c, t) {
  const parArtiste = new Map();
  let debut = 0;
  ms.forEach((m, i) => {
    const a = parArtiste.get(m.artiste) ?? { nom: m.artiste, duree: 0, ecoute: 0, annees: [], idx: [], p: m.p, path: m.t.path };
    a.duree += m.duree;
    a.ecoute += i < ou.rang ? m.duree : i === ou.rang ? ou.dans : 0;
    if (m.annee) a.annees.push(m.annee);
    a.idx.push(i);
    parArtiste.set(m.artiste, a);
    debut += m.duree;
  });
  const A = [...parArtiste.values()];
  const annees = A.flatMap((a) => a.annees);
  const y0 = annees.length ? Math.min(...annees) - 1 : 1990;
  const y1 = annees.length ? Math.max(...annees) + 1 : 2000;
  const base = H - 40;
  const Xa = (y) => M + 20 + ((y - y0) / Math.max(1, y1 - y0)) * (W - 2 * M - 40);

  g.strokeStyle = c.line;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(M + 20, base);
  g.lineTo(W - M - 20, base);
  g.stroke();
  g.fillStyle = c.mut;
  g.font = "11px system-ui, sans-serif";
  g.textAlign = "center";
  const pasAn = Math.max(1, Math.ceil((y1 - y0) / 10));
  for (let y = Math.ceil(y0 / pasAn) * pasAn; y <= y1; y += pasAn) g.fillText(String(y), Xa(y), base + 18);

  const pas = (W - 2 * M) / Math.max(1, A.length);
  const maxD = Math.max(...A.map((a) => a.duree));
  const rMax = Math.min(pas * 0.42, (H - 170) / 4, 54);
  const cy = Math.max(80, (H - 120) * 0.42);
  const actifNom = ms[ou.rang]?.artiste;
  A.forEach((a, k) => {
    const r = Math.max(10, rMax * Math.sqrt(a.duree / maxD));
    const cx = M + pas * (k + 0.5);
    const actif = a.nom === actifNom;
    const pouls = actif && !reduit.matches ? 0.5 + 0.5 * Math.sin(t * 6.283 * ((ms[ou.rang].p?.bpm ?? 90) / 60)) : 0;
    const coul = couleurFamille(a.p, c.teintes, c.accent);
    const decal = k % 2 ? 26 : 0; // libellés en quinconce quand ils sont serrés
    const an = a.annees.length ? a.annees.reduce((s, x) => s + x, 0) / a.annees.length : null;
    if (an) {
      g.globalAlpha = actif ? 0.9 : 0.35;
      g.strokeStyle = coul;
      g.beginPath();
      g.moveTo(cx, cy + r + 36 + (pas < 90 ? decal : 0));
      g.lineTo(Xa(an), base - 4);
      g.stroke();
      g.fillStyle = coul;
      g.beginPath();
      g.arc(Xa(an), base, actif ? 4 : 3, 0, 7);
      g.fill();
    }
    g.globalAlpha = actif ? 1 : a.ecoute > 0 ? 0.85 : 0.5;
    const R = r + pouls * 3;
    const img = image(a.path);
    g.save();
    g.beginPath();
    g.arc(cx, cy, R, 0, 7);
    g.clip();
    if (img) g.drawImage(img, cx - R, cy - R, 2 * R, 2 * R);
    else {
      g.fillStyle = c.panel2;
      g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
      g.fillStyle = c.txt;
      g.font = `600 ${Math.round(R * 0.6)}px system-ui, sans-serif`;
      g.fillText(a.nom.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase(), cx, cy + R * 0.22);
    }
    g.restore();
    g.strokeStyle = coul;
    g.lineWidth = 4;
    g.beginPath();
    g.arc(cx, cy, R + 3, -Math.PI / 2, -Math.PI / 2 + (a.ecoute / a.duree) * 2 * Math.PI);
    g.stroke();
    const yl = cy + r + 18 + (pas < 90 ? decal : 0);
    g.save();
    g.font = `${actif ? "600 " : ""}11px system-ui, sans-serif`;
    g.fillStyle = actif ? c.txt : c.mut;
    const nom = a.nom.length > 22 ? `${a.nom.slice(0, 21)}…` : a.nom;
    g.fillText(nom, cx, yl);
    g.fillStyle = c.mut;
    g.fillText(`${a.idx.length} titre${a.idx.length > 1 ? "s" : ""} · ${Math.max(1, Math.round(a.duree / 60))} min`, cx, yl + 13);
    g.restore();
    g.globalAlpha = 1;
  });
  g.textAlign = "left";
}

/* ---- Pochette : la pochette redessinée selon la famille ---- */

/// Le style d'après le nom de la famille ; à défaut, d'après l'énergie.
function styleDe(p) {
  const n = nomFamille(p).toLowerCase();
  if (/rock|metal|punk|grunge|hardcore|noise/.test(n)) return "trame";
  if (/electro|électro|techno|house|dance|edm|trance|synth|drum|dub|idm|hip|rap|trip/.test(n)) return "mosaique";
  if (/jazz|blues|soul|funk|swing|bop|r&b|gospel/.test(n)) return "traits";
  if (/classique|classical|ambient|folk|acoust|baroque|piano|néo|neo|calme|chill|world/.test(n)) return "taches";
  const e = p?.energy;
  if (e == null) return "traits";
  return e > 0.6 ? "trame" : e < 0.35 ? "taches" : "traits";
}

const NOM_STYLE = { trame: "trame", mosaique: "mosaïque", traits: "traits d'encre", taches: "taches" };

function echantillonner(img) {
  const n = 96;
  const c = document.createElement("canvas");
  c.width = n;
  c.height = n;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, n, n);
  return { n, d: g.getImageData(0, 0, n, n).data };
}

function pixel(e, u, v) {
  const x = Math.max(0, Math.min(e.n - 1, Math.floor(u * e.n)));
  const y = Math.max(0, Math.min(e.n - 1, Math.floor(v * e.n)));
  const k = (y * e.n + x) * 4;
  return [e.d[k], e.d[k + 1], e.d[k + 2]];
}
const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/// Pose `n` marques de plus sur la toile ; `alea` est la suite du morceau, pour
/// que deux passages sur le même morceau donnent la même image.
function poserMarques(g, S, e, style, n, alea, bpm) {
  for (let k = 0; k < n; k++) {
    const u = alea(), v = alea();
    const px = pixel(e, u, v);
    const l = lum(px);
    const x = u * S, y = v * S;
    if (style === "trame") {
      // Trame de demi-ton : une grille tournée, le point d'autant plus gros
      // que l'image est sombre.
      const pas = S / 48;
      const a = 0.26;
      const gx = Math.round((x * Math.cos(a) + y * Math.sin(a)) / pas) * pas;
      const gy = Math.round((-x * Math.sin(a) + y * Math.cos(a)) / pas) * pas;
      const X = gx * Math.cos(a) - gy * Math.sin(a), Y = gx * Math.sin(a) + gy * Math.cos(a);
      g.fillStyle = `rgb(${px[0]},${px[1]},${px[2]})`;
      g.beginPath();
      g.arc(X, Y, (pas / 2) * (1.15 - l), 0, 7);
      g.fill();
    } else if (style === "mosaique") {
      // Pavés, et de temps en temps une bande décalée, au tempo.
      const tailles = [S / 12, S / 24, S / 48];
      const t = tailles[Math.floor(alea() * 3)];
      const X = Math.floor(x / t) * t, Y = Math.floor(y / t) * t;
      const c = pixel(e, (X + t / 2) / S, (Y + t / 2) / S);
      g.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
      g.fillRect(X, Y, t, t);
      if (alea() < 0.012 * ((bpm ?? 110) / 110)) {
        const h = S / 64 * (1 + Math.floor(alea() * 3));
        const dx = (alea() - 0.5) * S * 0.08;
        g.globalCompositeOperation = "lighter";
        g.globalAlpha = 0.35;
        g.drawImage(g.canvas, 0, Y, g.canvas.width, h * (g.canvas.width / S), dx, Y, S, h);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }
    } else if (style === "traits") {
      // Traits d'encre le long des contours : perpendiculaires au gradient de
      // luminance, d'autant plus longs que la zone est sombre.
      const d = 1 / e.n;
      const gx = lum(pixel(e, u + d, v)) - lum(pixel(e, u - d, v));
      const gy = lum(pixel(e, u, v + d)) - lum(pixel(e, u, v - d));
      const ang = Math.atan2(gy, gx) + Math.PI / 2;
      const len = S * (0.012 + 0.03 * (1 - l));
      g.strokeStyle = `rgba(${px[0]},${px[1]},${px[2]},0.75)`;
      g.lineWidth = 0.6 + 1.6 * (1 - l);
      g.beginPath();
      g.moveTo(x - Math.cos(ang) * len, y - Math.sin(ang) * len);
      g.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
      g.stroke();
    } else {
      // Taches translucides, comme une aquarelle posée à petits coups.
      const r = S * (0.006 + 0.03 * alea());
      g.fillStyle = `rgba(${px[0]},${px[1]},${px[2]},0.22)`;
      g.beginPath();
      g.ellipse(x, y, r * (1 + alea()), r, alea() * Math.PI, 0, 7);
      g.fill();
    }
  }
}

function pochetteArt(g, W, H, ms, ou, c, t) {
  const m = ms[ou.rang];
  if (!m) return;
  const img = image(m.t.path);
  const S = Math.min(W - 2 * M, H - 70);
  const x0 = (W - S) / 2, y0 = 16;
  const style = styleDe(m.p);
  if (!img) {
    g.fillStyle = c.panel2;
    g.fillRect(x0, y0, S, S);
    g.fillStyle = c.mut;
    g.font = "12px system-ui, sans-serif";
    g.textAlign = "center";
    g.fillText("pas de pochette pour ce morceau", W / 2, y0 + S / 2);
    g.textAlign = "left";
    return;
  }
  const dpr = window.devicePixelRatio || 1;
  const cle = `${m.t.path}:${Math.round(S)}:${style}`;
  if (parcours.toilePour !== cle) {
    const toile = document.createElement("canvas");
    toile.width = Math.round(S * dpr);
    toile.height = Math.round(S * dpr);
    const gt = toile.getContext("2d");
    gt.setTransform(dpr, 0, 0, dpr, 0, 0);
    gt.fillStyle = style === "taches" || style === "traits" ? "#f3eee4" : "#111111";
    gt.fillRect(0, 0, S, S);
    parcours.toile = toile;
    parcours.toilePour = cle;
    parcours.toileFaits = 0;
    parcours.echantillon = echantillonner(img);
    let graine = (m.t.id * 2246822519) >>> 0 || 1;
    parcours.alea = () => {
      graine ^= graine << 13; graine >>>= 0;
      graine ^= graine >>> 17;
      graine ^= graine << 5; graine >>>= 0;
      return graine / 4294967296;
    };
  }
  // Les marques s'accumulent à mesure que le morceau avance : un quart d'emblée,
  // tout à la fin. Sans mouvement : tout d'un coup.
  const cible = { trame: 9000, mosaique: 6000, traits: 14000, taches: 9000 }[style];
  const frac = reduit.matches ? 1 : 0.25 + 0.75 * Math.min(1, ou.dans / m.duree);
  const voulu = Math.round(cible * frac);
  const n = Math.min(voulu - parcours.toileFaits, 1500);
  if (n > 0) {
    const gt = parcours.toile.getContext("2d");
    poserMarques(gt, S, parcours.echantillon, style, n, parcours.alea, m.p?.bpm);
    parcours.toileFaits += n;
  }
  g.drawImage(parcours.toile, x0, y0, S, S);
  g.fillStyle = c.mut;
  g.font = "11px system-ui, sans-serif";
  g.textAlign = "center";
  const fam = nomFamille(m.p);
  g.fillText(
    `${fam ? `${fam} → ` : ""}${NOM_STYLE[style]} · l'image se complète pendant le morceau`,
    W / 2, y0 + S + 22,
  );
  g.textAlign = "left";
}

function vide(g, W, H, c, texte) {
  g.fillStyle = c.mut;
  g.font = "13px system-ui, sans-serif";
  g.textAlign = "center";
  g.fillText(texte, W / 2, H / 2);
  g.textAlign = "left";
}

/* ------------------------------------------------------------ boucle */

let geometrieRuban = null;

function dessinerParcours(t) {
  const r = cv.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  const c = couleurs();
  const ms = morceaux();
  if (!ms.length) {
    vide(g, r.width, r.height, c, "Rien en cours. Lance une playlist (✦ sur un album, radio d'un artiste, playlist enregistrée) : son parcours s'affiche ici.");
    majLegende(null, null);
    return;
  }
  const ou = ouEnEst(ms);
  geometrieRuban = null;
  if (parcours.affichage === "ruban") geometrieRuban = ruban(g, r.width, r.height, ms, ou, c);
  else if (parcours.affichage === "constellation") constellation(g, r.width, r.height, ms, ou, c, t);
  else if (parcours.affichage === "artistes") artistes(g, r.width, r.height, ms, ou, c, t);
  else pochetteArt(g, r.width, r.height, ms, ou, c, t);
  majLegende(ms, ou);
}

let legendePour = "";
function majLegende(ms, ou) {
  const cle = ms ? `${ou.rang}:${ms.length}:${fileAttente.origine?.texte ?? ""}` : "";
  if (cle === legendePour) return;
  legendePour = cle;
  const el = $("parcours-legende");
  el.replaceChildren();
  if (!ms) return;
  const m = ms[ou.rang], s = ms[ou.rang + 1];
  const morceau = (cls, texte) => {
    const span = document.createElement("span");
    if (cls) span.className = cls;
    span.textContent = texte;
    el.appendChild(span);
  };
  morceau("parcours__rang", `${ou.rang + 1} / ${ms.length}`);
  morceau("parcours__titre", `${txt(m.t.title, "(sans titre)")} — ${m.artiste}${m.annee ? ` (${m.annee})` : ""}`);
  const fam = nomFamille(m.p);
  const details = [fam, m.p?.bpm ? `${Math.round(m.p.bpm)} bpm` : "", m.p?.energy != null ? `énergie ${Math.round(m.p.energy * 100)} %` : ""]
    .filter(Boolean).join(" · ");
  if (details) morceau("parcours__details", details);
  if (s) morceau("parcours__suivant", `Suivant : ${txt(s.t.title, "(sans titre)")} — ${s.artiste}`);
}

function boucle(t) {
  parcours.raf = 0;
  if (vueEl.hidden || document.hidden) return;
  dessinerParcours(t / 1000);
  // Sans mouvement, la position du lecteur suffit : un redessin par seconde.
  if (reduit.matches) setTimeout(() => lancer(), 1000);
  else parcours.raf = requestAnimationFrame(boucle);
}

function lancer() {
  if (!parcours.raf && !vueEl.hidden) parcours.raf = requestAnimationFrame(boucle);
}

document.addEventListener("visibilitychange", lancer);
new MutationObserver(lancer).observe(vueEl, { attributes: true, attributeFilter: ["hidden"] });

/* ------------------------------------------------------------ gestes */

function choisirAffichage(a) {
  parcours.affichage = a;
  localStorage.setItem(CLE_AFFICHAGE, a);
  document.querySelectorAll("[data-parcours]").forEach((b) => {
    const actif = b.dataset.parcours === a;
    b.classList.toggle("segment--actif", actif);
    b.setAttribute("aria-pressed", String(actif));
  });
  cv.style.cursor = a === "ruban" ? "pointer" : "default";
  lancer();
}
document.querySelectorAll("[data-parcours]").forEach((b) =>
  b.addEventListener("click", () => choisirAffichage(b.dataset.parcours)),
);
choisirAffichage(parcours.affichage);

// Ruban : un clic lit le morceau visé.
cv.addEventListener("click", async (e) => {
  if (parcours.affichage !== "ruban" || !geometrieRuban) return;
  const r = cv.getBoundingClientRect();
  const x = e.clientX - r.left;
  const ms = morceaux();
  const { X, debuts } = geometrieRuban;
  const i = debuts.findIndex((d, k) => x >= X(d) && x < X(d + ms[k].duree));
  if (i < 0) return;
  selectionner(ms[i].t);
  await demarrerLecture(() => invoke("jump_to", { index: i }));
});

/// Ouvre le Parcours au centre d'Écouter. `depuis` : `true` pour garder la
/// vue d'où l'on vient comme retour (ouverture automatique au lancement d'une
/// playlist), `false` depuis le rail (vue de premier niveau).
async function ouvrirParcours(depuis = false) {
  if (navigation.mode !== "ecoute") return;
  const retour = depuis && vue.quoi !== "parcours" && vue.quoi
    ? { quoi: vue.quoi, titre: vue.titre, lignes: vue.lignes, scroll: scrollActuel(), retour: vue.retour }
    : depuis && vue.quoi === "parcours" ? vue.retour : null;
  poser("parcours", "Parcours", fileAttente.pistes, retour);
  await chargerDonnees();
  lancer();
}

export { ouvrirParcours };
