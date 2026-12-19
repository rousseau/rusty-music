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
//  - Ruban : la forme de la playlist — une barre arrondie par morceau, de
//    largeur sa durée, de hauteur son énergie, dans la couleur de sa famille ;
//    le tempo en courbe lisse ; une vignette par morceau, l'artiste sous chaque
//    suite de ses morceaux ; le morceau en cours se remplit, un clic lit le
//    morceau visé.
//  - Constellation : la bibliothèque estompée (positions t-SNE du Nuage,
//    Règle 2), la route de la playlist et une comète à la lecture ; cadrée sur
//    la route, zoomable (molette, pincement), déplaçable, double-clic recadre.
//  - Artistes : un mur de pochettes dans l'ordre d'écoute, la taille selon le
//    temps de l'artiste dans la playlist, une barre d'écoute sous chacune.
//  - Pochette : la pochette nette sur son propre flou ; ses couleurs s'en
//    écoulent en particules le long d'un champ de flux (vitesse = tempo,
//    nombre = énergie).
//
// Reprise esthétique du 20 déc. 2026, après essai : la crête aléatoire du
// ruban (une fausse donnée), les liens croisés des artistes vers la frise des
// années et les quatre styles de la pochette (trame, mosaïque, traits,
// taches) jugés « étranges » sont abandonnés.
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
  // Constellation : la vue (centre t-SNE, pixels par unité), automatique
  // (cadrée sur la route) tant qu'on ne l'a pas zoomée ou déplacée.
  vue: null,
  vueAuto: true,
  vuePour: "",
  geoConst: null,
  // Pochette : le fond flou, les traînées, les particules du morceau.
  toilePour: "",
  fondPochette: null,
  trace: null,
  particules: [],
  tPrec: null,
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

/* ------------------------------------------------------------ outils de dessin */

const M = 22; // marge intérieure du canevas
const POLICE = "system-ui, sans-serif";
const borne = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

/// Le pouls du morceau en cours (0..1), au tempo ; immobile sans mouvement.
function pouls(t, bpm) {
  return reduit.matches ? 0.5 : 0.5 + 0.5 * Math.sin(t * 2 * Math.PI * ((bpm ?? 90) / 60));
}

/// Un rectangle aux coins arrondis (chemin seul).
function arrondi(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/// Une couleur CSS quelconque, avec une opacité : `rgba(…)`.
const cacheAlpha = new Map();
let gAlpha = null;
function alpha(col, a) {
  const cle = `${col}|${a}`;
  let v = cacheAlpha.get(cle);
  if (v) return v;
  gAlpha ??= document.createElement("canvas").getContext("2d");
  gAlpha.fillStyle = "#000";
  gAlpha.fillStyle = col;
  const s = gAlpha.fillStyle;
  const [r, gg, b] = s[0] === "#"
    ? [1, 3, 5].map((k) => parseInt(s.slice(k, k + 2), 16))
    : s.match(/[\d.]+/g).map(Number);
  v = `rgba(${r},${gg},${b},${a})`;
  if (cacheAlpha.size > 2000) cacheAlpha.clear();
  cacheAlpha.set(cle, v);
  return v;
}

/// Le texte s'il tient dans `w`, sinon raccourci ; "" si rien de lisible ne tient.
function ajuster(g, texte, w) {
  if (g.measureText(texte).width <= w) return texte;
  let n = texte.length - 1;
  while (n > 2 && g.measureText(`${texte.slice(0, n)}…`).width > w) n--;
  return n > 2 ? `${texte.slice(0, n)}…` : "";
}

/// Une image dessinée pour remplir le rectangle (recadrée au centre).
function remplir(g, img, x, y, w, h) {
  const k = Math.max(w / img.width, h / img.height);
  const sw = w / k, sh = h / k;
  g.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

/// La pochette dans un carré arrondi ; à défaut, les initiales sur la couleur.
function vignette(g, path, nom, x, y, s, r, col, c) {
  const img = image(path);
  g.save();
  arrondi(g, x, y, s, s, r);
  g.clip();
  if (img) remplir(g, img, x, y, s, s);
  else {
    g.fillStyle = c.panel2;
    g.fillRect(x, y, s, s);
    g.fillStyle = alpha(col, 0.35);
    g.fillRect(x, y, s, s);
    if (s >= 22) {
      g.fillStyle = c.txt;
      g.font = `600 ${Math.round(s * 0.34)}px ${POLICE}`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(nom.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase(), x + s / 2, y + s / 2);
      g.textBaseline = "alphabetic";
      g.textAlign = "left";
    }
  }
  g.restore();
}

/// La ligne d'explication, toujours au même endroit, en bas à gauche.
function legende(g, H, c, texte, surImage = false) {
  g.font = `11px ${POLICE}`;
  g.textAlign = "left";
  if (surImage) {
    // Sur une image : un cartouche, pour rester lisible.
    g.fillStyle = alpha(c.panel, 0.78);
    arrondi(g, M - 8, H - 28, g.measureText(texte).width + 16, 22, 11);
    g.fill();
  }
  g.fillStyle = c.mut;
  g.fillText(texte, M, H - 12);
}

/* ------------------------------------------------------------ affichages */

/* ---- Ruban : la forme de la playlist ---- */

function ruban(g, W, H, ms, ou, c, t) {
  const total = ms.reduce((s, m) => s + m.duree, 0);
  const L = W - 2 * M;
  const X = (s) => M + (s / total) * L;
  const debuts = [];
  let s = 0;
  for (const m of ms) { debuts.push(s); s += m.duree; }

  // De bas en haut : légende, années, artistes, vignettes, puis les barres.
  const tv = 34; // hauteur des vignettes
  const yAnnees = H - 34, yNoms = H - 50, yTrait = H - 64;
  const yb = yTrait - 8 - tv;
  const bas = yb - 14, haut = 46;
  const hMax = bas - haut;

  // Les barres : hauteur = énergie ; le morceau en cours se remplit.
  ms.forEach((m, i) => {
    const xa = X(debuts[i]), xz = X(debuts[i] + m.duree);
    const jeu = Math.min(3, (xz - xa) * 0.12);
    const x0 = xa + jeu / 2, w = Math.max(1, xz - xa - jeu);
    const e = m.p?.energy;
    const h = hMax * (0.14 + 0.86 * borne(e ?? 0.3));
    const col = e == null ? c.mut : couleurFamille(m.p, c.teintes, c.mut);
    const passe = i < ou.rang, actif = i === ou.rang;
    const fort = actif ? 0.42 : passe ? 0.62 : 0.2;
    const gr = g.createLinearGradient(0, bas - h, 0, bas);
    gr.addColorStop(0, alpha(col, fort));
    gr.addColorStop(1, alpha(col, fort * 0.25));
    g.fillStyle = gr;
    arrondi(g, x0, bas - h, w, h, Math.min(7, w / 3));
    g.fill();
    if (actif) {
      // La partie écoutée, pleine.
      const f = borne(ou.dans / m.duree);
      g.save();
      arrondi(g, x0, bas - h, w, h, Math.min(7, w / 3));
      g.clip();
      const gp = g.createLinearGradient(0, bas - h, 0, bas);
      gp.addColorStop(0, alpha(col, 1));
      gp.addColorStop(1, alpha(col, 0.45));
      g.fillStyle = gp;
      g.fillRect(x0, bas - h, w * f, h);
      g.restore();
      g.strokeStyle = alpha(col, 0.9);
      g.lineWidth = 1.5;
      arrondi(g, x0 + 0.75, bas - h + 0.75, w - 1.5, h - 1.5, Math.min(7, w / 3));
      g.stroke();
    } else if (!passe) {
      g.strokeStyle = alpha(col, 0.4);
      g.lineWidth = 1;
      arrondi(g, x0 + 0.5, bas - h + 0.5, w - 1, h - 1, Math.min(7, w / 3));
      g.stroke();
    }
  });

  // Le tempo : une courbe lisse par le milieu de chaque morceau.
  const pts = [];
  ms.forEach((m, i) => {
    const bpm = m.p?.bpm;
    if (bpm == null) return;
    pts.push([X(debuts[i] + m.duree / 2), bas - borne((bpm - 55) / 125) * hMax, i]);
  });
  if (pts.length > 1) {
    g.strokeStyle = alpha(c.txt, 0.55);
    g.lineWidth = 1.5;
    g.lineJoin = "round";
    // Catmull-Rom : la courbe passe par chaque point, sans boucle.
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let k = 0; k < pts.length - 1; k++) {
      const p0 = pts[Math.max(0, k - 1)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(pts.length - 1, k + 2)];
      g.bezierCurveTo(
        p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6,
        p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6,
        p2[0], p2[1],
      );
    }
    g.stroke();
  }
  for (const [x, y, i] of pts) {
    const actif = i === ou.rang;
    g.fillStyle = actif ? c.txt : c.panel;
    g.strokeStyle = alpha(c.txt, actif ? 1 : 0.6);
    g.lineWidth = 1.2;
    g.beginPath();
    g.arc(x, y, actif ? 3.5 + pouls(t, ms[i].p?.bpm) : 2.5, 0, 2 * Math.PI);
    g.fill();
    g.stroke();
  }

  // Les vignettes : une pochette par morceau, tant qu'elles ont la place.
  ms.forEach((m, i) => {
    const xa = X(debuts[i]), xz = X(debuts[i] + m.duree);
    const w = xz - xa - 2;
    if (w < 3) return;
    const actif = i === ou.rang;
    const col = couleurFamille(m.p, c.teintes, c.accent);
    g.globalAlpha = actif ? 1 : i < ou.rang ? 0.7 : 0.45;
    if (w >= 14) {
      g.save();
      arrondi(g, xa + 1, yb, w, tv, 5);
      g.clip();
      const img = image(m.t.path);
      if (img) remplir(g, img, xa + 1, yb, w, tv);
      else {
        g.fillStyle = alpha(col, 0.35);
        g.fillRect(xa + 1, yb, w, tv);
      }
      g.restore();
    } else {
      g.fillStyle = col;
      arrondi(g, xa + 1, yb, w, tv, 2);
      g.fill();
    }
    g.globalAlpha = 1;
    if (actif) {
      g.strokeStyle = col;
      g.lineWidth = 2;
      arrondi(g, xa, yb - 1, w + 2, tv + 2, 6);
      g.stroke();
    }
  });

  // Les artistes : un trait par suite de morceaux du même artiste, le nom s'il tient.
  const suites = [];
  ms.forEach((m, i) => {
    const der = suites[suites.length - 1];
    if (der && der.artiste === m.artiste) der.fin = i;
    else suites.push({ artiste: m.artiste, debut: i, fin: i, annee: m.annee });
  });
  let anneePrec = null, xLibre = -Infinity;
  for (const su of suites) {
    const xa = X(debuts[su.debut]) + 2, xz = X(debuts[su.fin] + ms[su.fin].duree) - 2;
    const actif = ou.rang >= su.debut && ou.rang <= su.fin;
    g.strokeStyle = actif ? c.txt : c.line;
    g.lineWidth = actif ? 1.5 : 1;
    g.beginPath();
    g.moveTo(xa, yTrait - 4);
    g.lineTo(xa, yTrait);
    g.lineTo(xz, yTrait);
    g.lineTo(xz, yTrait - 4);
    g.stroke();
    g.font = `${actif ? "600 " : ""}11px ${POLICE}`;
    const nom = ajuster(g, su.artiste, xz - xa);
    if (nom) {
      g.fillStyle = actif ? c.txt : c.mut;
      g.fillText(nom, xa, yNoms);
    }
    if (su.annee && su.annee !== anneePrec && xa > xLibre) {
      g.font = `10px ${POLICE}`;
      g.fillStyle = c.mut;
      g.fillText(String(su.annee), xa, yAnnees);
      xLibre = xa + 34;
      anneePrec = su.annee;
    }
  }

  // Le curseur de lecture et le temps.
  const xc = X(ou.depuis);
  g.strokeStyle = c.txt;
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(xc, haut - 4);
  g.lineTo(xc, yb + tv + 2);
  g.stroke();
  g.font = `600 11px ${POLICE}`;
  const lib = `${mmss(ou.depuis)} / ${mmss(total)}`;
  const lw = g.measureText(lib).width + 16;
  const lx = borne(xc - lw / 2, M, W - M - lw);
  g.fillStyle = c.txt;
  arrondi(g, lx, haut - 26, lw, 20, 10);
  g.fill();
  g.fillStyle = c.panel;
  g.fillText(lib, lx + 8, haut - 12);

  legende(g, H, c, "hauteur : énergie · courbe : tempo · un clic lit le morceau visé");
  return { X, debuts, yb };
}

/* ---- Constellation : la route dans la bibliothèque, zoomable ---- */

/// Le cadrage par défaut : la route de la playlist, avec de la marge.
function cadrage(ms, W, H) {
  const b = parcours.bornes;
  const pts = ms.map((m) => m.p).filter(Boolean);
  let x0 = b.x0, x1 = b.x1, y0 = b.y0, y1 = b.y1;
  if (pts.length) {
    x0 = Math.min(...pts.map((p) => p.x)); x1 = Math.max(...pts.map((p) => p.x));
    y0 = Math.min(...pts.map((p) => p.y)); y1 = Math.max(...pts.map((p) => p.y));
  }
  const w = Math.max(x1 - x0, (b.x1 - b.x0) * 0.18) * 1.35;
  const h = Math.max(y1 - y0, (b.y1 - b.y0) * 0.18) * 1.35;
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, sc: Math.min((W - 2 * M) / w, (H - 2 * M - 24) / h) };
}

/// L'échelle qui montre toute la bibliothèque (bornes du zoom).
function echelleBiblio(W, H) {
  const b = parcours.bornes;
  return Math.min((W - 2 * M) / Math.max(1e-6, b.x1 - b.x0), (H - 2 * M - 24) / Math.max(1e-6, b.y1 - b.y0));
}

const versEcran = (p, v, W, H) => [W / 2 + (p.x - v.cx) * v.sc, (H - 24) / 2 + (p.y - v.cy) * v.sc];

function constellation(g, W, H, ms, ou, c, t) {
  if (!parcours.bornes) return vide(g, W, H, c, "La carte n'est pas encore calculée : lance l'analyse depuis Bibliothèque.");
  const cleFile = `${ms.length}:${ms[0].t.id}:${ms[ms.length - 1].t.id}`;
  if (parcours.vuePour !== cleFile) {
    parcours.vuePour = cleFile;
    parcours.vueAuto = true;
  }
  if (parcours.vueAuto || !parcours.vue) parcours.vue = cadrage(ms, W, H);
  const v = parcours.vue;
  parcours.geoConst = { W, H, sc0: echelleBiblio(W, H) };
  const zoom = v.sc / parcours.geoConst.sc0;

  // Le fond : toute la bibliothèque, estompée ; refait quand la vue change.
  const cle = `${W}x${H}:${v.cx}:${v.cy}:${v.sc}:${parcours.points.size}:${document.documentElement.dataset.theme ?? ""}`;
  if (parcours.cleFond !== cle) {
    const f = parcours.fond ?? document.createElement("canvas");
    const dpr = window.devicePixelRatio || 1;
    f.width = Math.round(W * dpr);
    f.height = Math.round(H * dpr);
    const gf = f.getContext("2d");
    gf.setTransform(dpr, 0, 0, dpr, 0, 0);
    gf.clearRect(0, 0, W, H);
    const r = borne(0.9 + 0.45 * Math.sqrt(zoom), 1, 4);
    gf.globalAlpha = 0.3;
    for (const p of parcours.points.values()) {
      const [x, y] = versEcran(p, v, W, H);
      if (x < -4 || y < -4 || x > W + 4 || y > H + 4) continue;
      gf.fillStyle = couleurFamille(p, c.teintes, c.mut);
      if (r < 1.6) gf.fillRect(x - r, y - r, 2 * r, 2 * r);
      else {
        gf.beginPath();
        gf.arc(x, y, r, 0, 2 * Math.PI);
        gf.fill();
      }
    }
    parcours.fond = f;
    parcours.cleFond = cle;
  }
  g.drawImage(parcours.fond, 0, 0, W, H);

  const etapes = ms.map((m) => (m.p ? versEcran(m.p, v, W, H) : null));
  const presentes = etapes.map((e, i) => [e, i]).filter(([e]) => e);
  // La route : parcourue pleine, à venir en pointillés.
  g.lineCap = "round";
  for (let k = 1; k < presentes.length; k++) {
    const [a, ia] = presentes[k - 1], [b, ib] = presentes[k];
    const faite = ib <= ou.rang;
    g.strokeStyle = faite ? alpha(couleurFamille(ms[ia].p, c.teintes, c.accent), 0.9) : alpha(c.txt, 0.35);
    g.lineWidth = faite ? 2.5 : 1.3;
    g.setLineDash(faite ? [] : [3, 6]);
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  }
  g.setLineDash([]);

  // Les étapes ; le numéro dès qu'on a zoomé, l'artiste quand il change.
  const rel = v.sc / cadrage(ms, W, H).sc;
  const etiquettes = [];
  let artistePrec = null;
  presentes.forEach(([[x, y], i]) => {
    const actif = i === ou.rang, faite = i <= ou.rang;
    const col = couleurFamille(ms[i].p, c.teintes, c.accent);
    const r = actif ? 7 : rel > 1.6 ? 6 : 4;
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    g.fillStyle = faite ? col : c.panel;
    g.fill();
    g.strokeStyle = faite ? c.panel : alpha(c.txt, 0.55);
    g.lineWidth = 1.5;
    g.stroke();
    if (rel > 1.6) {
      g.font = `600 9px ${POLICE}`;
      g.textAlign = "center";
      g.fillStyle = faite ? c.panel : c.txt;
      g.fillText(String(i + 1), x, y + 3);
      g.textAlign = "left";
    }
    if (ms[i].artiste !== artistePrec || actif || rel > 2.5) {
      g.font = `${actif ? "600 " : ""}11px ${POLICE}`;
      const texte = rel > 2.5 ? `${ms[i].artiste} — ${txt(ms[i].t.title, "")}` : ms[i].artiste;
      const b = { x: x + 10, y: y - 20, w: g.measureText(texte).width, h: 14 };
      const libre = !etiquettes.some((o) => b.x < o.x + o.w && o.x < b.x + b.w && b.y < o.y + o.h && o.y < b.y + b.h);
      if (libre || actif) {
        g.fillStyle = actif ? c.txt : c.mut;
        g.fillText(texte, b.x, y - 9);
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
    const p = pouls(t, ms[ou.rang].p?.bpm);
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, 18 + 8 * p);
    gr.addColorStop(0, alpha(c.txt, 0.85));
    gr.addColorStop(1, alpha(c.txt, 0));
    g.fillStyle = gr;
    g.beginPath();
    g.arc(cx, cy, 28, 0, 2 * Math.PI);
    g.fill();
  }
  legende(g, H, c, `la bibliothèque estompée, la route de la playlist · molette ou pincement : zoom (×${zoom.toFixed(1)}) · glisser : déplacer · double-clic : recadrer`);
}

/* ---- Artistes : un mur de pochettes, dans l'ordre d'écoute ---- */

function artistes(g, W, H, ms, ou, c, t) {
  const parArtiste = new Map();
  ms.forEach((m, i) => {
    const a = parArtiste.get(m.artiste) ?? { nom: m.artiste, duree: 0, ecoute: 0, annees: [], n: 0, p: m.p, path: m.t.path };
    a.duree += m.duree;
    a.ecoute += i < ou.rang ? m.duree : i === ou.rang ? ou.dans : 0;
    if (m.annee) a.annees.push(m.annee);
    a.n++;
    parArtiste.set(m.artiste, a);
  });
  const A = [...parArtiste.values()];
  const maxD = Math.max(...A.map((a) => a.duree));
  const taille = (a) => 0.55 + 0.45 * Math.sqrt(a.duree / maxD);
  const ecartX = 22, ecartY = 18, texteH = 46;
  const zoneW = W - 2 * M, zoneH = H - 2 * M - 24;

  // Des rangées qui coulent ; la taille de base la plus grande qui tient.
  const disposer = (base) => {
    const rangees = [];
    let r = { items: [], w: 0, h: 0 };
    for (const a of A) {
      const s = base * taille(a);
      if (r.items.length && r.w + ecartX + s > zoneW) {
        rangees.push(r);
        r = { items: [], w: 0, h: 0 };
      }
      r.w += (r.items.length ? ecartX : 0) + s;
      r.h = Math.max(r.h, s);
      r.items.push({ a, s });
    }
    rangees.push(r);
    const h = rangees.reduce((x, rg) => x + rg.h + texteH, 0) + ecartY * (rangees.length - 1);
    return { rangees, h };
  };
  let lo = 16, hi = 230;
  for (let k = 0; k < 18; k++) {
    const mi = (lo + hi) / 2;
    if (disposer(mi).h <= zoneH) lo = mi;
    else hi = mi;
  }
  const { rangees, h } = disposer(lo);
  const actifNom = ms[ou.rang]?.artiste;
  let y = M + Math.max(0, (zoneH - h) / 2);
  for (const rg of rangees) {
    let x = (W - rg.w) / 2;
    for (const { a, s } of rg.items) {
      const actif = a.nom === actifNom;
      const fini = a.ecoute >= a.duree - 0.5;
      const col = couleurFamille(a.p, c.teintes, c.accent);
      const yc = y + rg.h - s;
      g.globalAlpha = actif || fini || a.ecoute > 0 ? 1 : 0.55;
      // Ombre douce, plus marquée pour l'artiste en cours.
      g.save();
      g.shadowColor = actif ? alpha(col, 0.55) : "rgba(0,0,0,0.35)";
      g.shadowBlur = actif ? 22 + 10 * pouls(t, ms[ou.rang].p?.bpm) : 14;
      g.shadowOffsetY = actif ? 0 : 5;
      g.fillStyle = c.panel2;
      arrondi(g, x, yc, s, s, Math.max(4, s * 0.06));
      g.fill();
      g.restore();
      vignette(g, a.path, a.nom, x, yc, s, Math.max(4, s * 0.06), col, c);
      if (actif) {
        g.strokeStyle = col;
        g.lineWidth = 2;
        arrondi(g, x - 1, yc - 1, s + 2, s + 2, Math.max(5, s * 0.06 + 1));
        g.stroke();
      }
      // La barre d'écoute : ce qu'on a entendu de cet artiste.
      const yBarre = y + rg.h + 8;
      if (a.ecoute > 0) {
        g.fillStyle = c.line;
        arrondi(g, x, yBarre, s, 3, 1.5);
        g.fill();
        g.fillStyle = col;
        arrondi(g, x, yBarre, Math.max(3, s * borne(a.ecoute / a.duree)), 3, 1.5);
        g.fill();
      }
      g.textAlign = "center";
      g.font = `${actif ? "600 " : ""}12px ${POLICE}`;
      g.fillStyle = actif ? c.txt : fini ? c.txt : c.mut;
      g.fillText(ajuster(g, a.nom, s + ecartX - 4), x + s / 2, yBarre + 19);
      const an = a.annees.length
        ? Math.min(...a.annees) === Math.max(...a.annees) ? `${a.annees[0]}` : `${Math.min(...a.annees)}–${Math.max(...a.annees)}`
        : "";
      g.font = `11px ${POLICE}`;
      g.fillStyle = c.mut;
      const sous = [an, `${a.n} titre${a.n > 1 ? "s" : ""}`, `${Math.max(1, Math.round(a.duree / 60))} min`].filter(Boolean).join(" · ");
      g.fillText(ajuster(g, sous, s + ecartX - 4), x + s / 2, yBarre + 34);
      g.textAlign = "left";
      g.globalAlpha = 1;
      x += s + ecartX;
    }
    y += rg.h + texteH + ecartY;
  }
  legende(g, H, c, "dans l'ordre d'écoute · taille : temps dans la playlist · la barre suit la lecture");
}

/* ---- Pochette : la pochette nette, et ses couleurs qui s'en écoulent ---- */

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

/// Le fond : la pochette réduite puis agrandie par paliers (un flou sans
/// `filter`, que WebKit ne garantit pas), voilée de la couleur du thème.
function fondFlou(img, W, H, c) {
  const dpr = window.devicePixelRatio || 1;
  let src = document.createElement("canvas");
  src.width = src.height = 8;
  src.getContext("2d").drawImage(img, 0, 0, 8, 8);
  for (const n of [24, 72]) {
    const d = document.createElement("canvas");
    d.width = d.height = n;
    const gd = d.getContext("2d");
    gd.imageSmoothingQuality = "high";
    gd.drawImage(src, 0, 0, n, n);
    src = d;
  }
  const f = document.createElement("canvas");
  f.width = Math.round(W * dpr);
  f.height = Math.round(H * dpr);
  const gf = f.getContext("2d");
  gf.setTransform(dpr, 0, 0, dpr, 0, 0);
  gf.imageSmoothingQuality = "high";
  const k = Math.max(W, H) * 1.25;
  gf.drawImage(src, (W - k) / 2, (H - k) / 2, k, k);
  gf.fillStyle = alpha(c.panel, 0.5);
  gf.fillRect(0, 0, W, H);
  return f;
}

function pochetteArt(g, W, H, ms, ou, c, t) {
  const m = ms[ou.rang];
  if (!m) return;
  const img = image(m.t.path);
  const S = Math.max(80, Math.min(W * 0.46, H - 130, 460));
  const x0 = (W - S) / 2, y0 = (H - 24 - S) / 2;
  if (!img) {
    vignette(g, m.t.path, m.artiste, x0, y0, S, 12, couleurFamille(m.p, c.teintes, c.accent), c);
    legende(g, H, c, "pas de pochette pour ce morceau");
    return;
  }
  const dpr = window.devicePixelRatio || 1;
  const cle = `${m.t.path}:${W}x${H}:${document.documentElement.dataset.theme ?? ""}`;
  const P = parcours;
  if (P.toilePour !== cle) {
    P.toilePour = cle;
    P.fondPochette = fondFlou(img, W, H, c);
    P.echantillon = echantillonner(img);
    P.trace = document.createElement("canvas");
    P.trace.width = Math.round(W * dpr);
    P.trace.height = Math.round(H * dpr);
    P.trace.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
    P.particules = [];
    P.tPrec = null;
    let graine = (m.t.id * 2246822519) >>> 0 || 1;
    P.alea = () => {
      graine ^= graine << 13; graine >>>= 0;
      graine ^= graine >>> 17;
      graine ^= graine << 5; graine >>>= 0;
      return graine / 4294967296;
    };
    // Sans mouvement : une image fixe, la même à chaque fois.
    if (reduit.matches) for (let k = 0; k < 240; k++) avancerParticules(m, W, H, S, x0, y0, k / 60, 1 / 60);
  }
  if (!reduit.matches) {
    const dt = P.tPrec == null ? 1 / 60 : borne(t - P.tPrec, 0, 0.05);
    P.tPrec = t;
    avancerParticules(m, W, H, S, x0, y0, t, dt);
  }
  g.drawImage(P.fondPochette, 0, 0, W, H);
  g.drawImage(P.trace, 0, 0, W, H);

  // La pochette, nette, avec une lueur au tempo.
  const [r, gg, b] = pixel(P.echantillon, 0.5, 0.5);
  g.save();
  g.shadowColor = `rgba(${r},${gg},${b},0.6)`;
  g.shadowBlur = 30 + 14 * pouls(t, m.p?.bpm);
  arrondi(g, x0, y0, S, S, 12);
  g.fillStyle = c.panel;
  g.fill();
  g.restore();
  g.save();
  arrondi(g, x0, y0, S, S, 12);
  g.clip();
  remplir(g, img, x0, y0, S, S);
  g.restore();
  const fam = nomFamille(m.p);
  const bpm = m.p?.bpm ? ` (${Math.round(m.p.bpm)} bpm)` : "";
  legende(g, H, c, `${fam ? `${fam} · ` : ""}les couleurs de la pochette s'en écoulent au tempo${bpm}, d'autant plus nombreuses que le morceau est énergique`, true);
}

/// Les particules : nées sur le bord de la pochette, de la couleur de ce bord,
/// elles s'en éloignent le long d'un champ de flux ; vitesse = tempo, nombre =
/// énergie. Leurs traînées s'effacent peu à peu (`destination-out`).
function avancerParticules(m, W, H, S, x0, y0, t, dt) {
  const P = parcours;
  const gt = P.trace.getContext("2d");
  gt.globalCompositeOperation = "destination-out";
  gt.fillStyle = `rgba(0,0,0,${borne(dt * 2.4, 0.01, 0.2)})`;
  gt.fillRect(0, 0, W, H);
  gt.globalCompositeOperation = "source-over";
  const energie = m.p?.energy ?? 0.5;
  const voulu = Math.round(90 + 420 * borne(energie));
  const vitesse = 28 + 70 * borne((m.p?.bpm ?? 100) / 140, 0.4, 1.4);
  const cx = x0 + S / 2, cy = y0 + S / 2;
  const al = P.alea;
  while (P.particules.length < voulu) {
    const cote = Math.floor(al() * 4), u = al();
    const [px, py, uu, vv] = cote === 0 ? [x0 + u * S, y0, u, 0.03]
      : cote === 1 ? [x0 + S, y0 + u * S, 0.97, u]
        : cote === 2 ? [x0 + u * S, y0 + S, u, 0.97]
          : [x0, y0 + u * S, 0.03, u];
    const [r, g, b] = pixel(P.echantillon, uu, vv);
    P.particules.push({ x: px, y: py, vie: 0, duree: 2 + 4 * al(), col: `${r},${g},${b}`, ep: 0.8 + 1.8 * al() });
  }
  const champ = (x, y) => Math.atan2(y - cy, x - cx)
    + 1.3 * Math.sin(x * 0.0065 + t * 0.35) * Math.cos(y * 0.0072 - t * 0.27);
  gt.lineCap = "round";
  P.particules = P.particules.filter((p) => {
    const a = champ(p.x, p.y);
    const nx = p.x + Math.cos(a) * vitesse * dt, ny = p.y + Math.sin(a) * vitesse * dt;
    p.vie += dt / p.duree;
    const o = Math.sin(Math.PI * borne(p.vie)) * 0.7;
    gt.strokeStyle = `rgba(${p.col},${o})`;
    gt.lineWidth = p.ep;
    gt.beginPath();
    gt.moveTo(p.x, p.y);
    gt.lineTo(nx, ny);
    gt.stroke();
    p.x = nx;
    p.y = ny;
    return p.vie < 1 && nx > -10 && ny > -10 && nx < W + 10 && ny < H + 10;
  });
}

function vide(g, W, H, c, texte) {
  g.fillStyle = c.mut;
  g.font = `13px ${POLICE}`;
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
  if (parcours.affichage === "ruban") geometrieRuban = ruban(g, r.width, r.height, ms, ou, c, t);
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
  cv.style.cursor = a === "ruban" ? "pointer" : a === "constellation" ? "grab" : "default";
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

// Constellation : la molette (ou le pincement du trackpad) zoome autour du
// curseur, glisser déplace, double-clic revient au cadrage sur la route.
function pointCanevas(e) {
  const r = cv.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}
function zoomer(mx, my, f) {
  const v = parcours.vue, geo = parcours.geoConst;
  if (!v || !geo) return;
  const sc = Math.min(geo.sc0 * 60, Math.max(geo.sc0 * 0.6, v.sc * f));
  const ox = mx - geo.W / 2, oy = my - (geo.H - 24) / 2;
  v.cx += ox / v.sc - ox / sc;
  v.cy += oy / v.sc - oy / sc;
  v.sc = sc;
  parcours.vueAuto = false;
  lancer();
}
cv.addEventListener("wheel", (e) => {
  if (parcours.affichage !== "constellation" || !parcours.vue) return;
  e.preventDefault();
  const [mx, my] = pointCanevas(e);
  const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  zoomer(mx, my, Math.exp(-d * (e.ctrlKey ? 0.012 : 0.0022)));
}, { passive: false });
let glisse = null;
cv.addEventListener("pointerdown", (e) => {
  if (parcours.affichage !== "constellation" || !parcours.vue || e.button !== 0) return;
  glisse = { x: e.clientX, y: e.clientY, cx: parcours.vue.cx, cy: parcours.vue.cy };
  cv.setPointerCapture(e.pointerId);
  cv.style.cursor = "grabbing";
});
cv.addEventListener("pointermove", (e) => {
  if (!glisse || !parcours.vue) return;
  const v = parcours.vue;
  v.cx = glisse.cx - (e.clientX - glisse.x) / v.sc;
  v.cy = glisse.cy - (e.clientY - glisse.y) / v.sc;
  if (Math.abs(e.clientX - glisse.x) + Math.abs(e.clientY - glisse.y) > 2) parcours.vueAuto = false;
  lancer();
});
const lacher = () => {
  if (!glisse) return;
  glisse = null;
  if (parcours.affichage === "constellation") cv.style.cursor = "grab";
};
cv.addEventListener("pointerup", lacher);
cv.addEventListener("pointercancel", lacher);
cv.addEventListener("dblclick", () => {
  if (parcours.affichage !== "constellation") return;
  parcours.vueAuto = true;
  lancer();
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
