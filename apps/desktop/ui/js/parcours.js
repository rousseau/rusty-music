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
// Quatre affichages de la même file, au choix (mémorisé par appareil) ; la
// troisième reprise (22 déc. 2026) les rend agissants — chacun change la
// file, et seulement après le morceau en cours :
//  - Courbe : l'arc d'énergie de la playlist ; on dessine celui qu'on veut
//    (ou on choisit une forme) et les morceaux à venir se réordonnent pour le
//    suivre. Un clic sur un point lit le morceau.
//  - Constellation : la bibliothèque estompée (positions t-SNE du Nuage,
//    Règle 2), les familles nommées, la route et une comète ; zoom, glisser,
//    double-clic recadre. Survol : la pochette ; clic sur une étape : la
//    lire ; les voisins sonores du morceau en cours, cerclés, s'ajoutent
//    d'un clic juste après lui (un détour).
//  - Artistes : une carte par artiste dans l'ordre d'écoute ; ▶ lit, ×
//    retire ses morceaux à venir, ▾ les montre un par un, on glisse une carte
//    pour le faire passer avant un autre.
//  - Pochette : la pochette repeinte en six couleurs, touche après touche,
//    pendant l'écoute ; elle se défait en carreaux au tempo à la fin, et
//    vole en éclats si l'on passe au suivant.
//
// Reprises esthétiques : 20 déc. (crête aléatoire du ruban, liens croisés des
// artistes, styles trame/mosaïque/traits/taches abandonnés) ; 22 déc. (le
// ruban, qui redisait la file, devient la courbe ; mur dessiné → cartes ;
// particules → peinture et destruction).
//
// Données : la file (`fileAttente.pistes`), les points de `map_view` (famille,
// position t-SNE, tempo, énergie, année) et les pochettes (`pochette`) — rien
// de neuf côté moteur. Un morceau pas encore analysé reste dessiné, en gris.
import {
  $, fileAttente, invoke, navigation, ouvrirLien, pochette, remonter, txt, vue,
} from "./socle.js";
import { carte } from "./carte.js";
import { couleursFamilles } from "./familles.js";
import { lecture } from "./etat-lecture.js";
import { ouvrirAlbumsArtiste, poser, scrollActuel, selectionner } from "./ecouter.js";
import { artistesDecouvrables, chargerArtistesDecouvrir, contactMb } from "./decouvrir.js";
import { ouvrirAlbumDePiste } from "./vues.js";
import { demarrerLecture, dessinerFile } from "./lecteur.js";
import { arbreInfluences } from "./racines.js";

const CLE_AFFICHAGE = "rusty-music.parcours-affichage";
const AFFICHAGES = ["courbe", "constellation", "artistes", "pochette", "autour"];
const memorise = localStorage.getItem(CLE_AFFICHAGE);

const parcours = {
  // « ruban » (avant le 22 déc.) est devenu « courbe ».
  affichage: AFFICHAGES.includes(memorise) ? memorise : "courbe",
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
  survol: null, // étape ou voisin sous la souris
  cibles: [],
  voisins: [],
  voisinsPour: "",
  centres: null,
  // Courbe : la forme voulue (u 0..1 sur la durée, énergie 0..1), le tracé
  // en cours, le plan du dessin, le point survolé.
  cible: null,
  trace: null,
  planCourbe: null,
  survolCourbe: null,
  // Pochette : la toile du morceau, son fond flou, les éclats qui tombent.
  toilePour: "",
  toile: null,
  fondPochette: null,
  eclats: [],
  tPrec: null,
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

/* ------------------------------------------------------------ agir sur la file
 *
 * Trois gestes du Parcours changent la file : réordonner (courbe, mur des
 * artistes), retirer (mur), insérer un détour (constellation). Le moteur ne
 * laisse toucher qu'à ce qui suit le morceau en cours et ce qu'il a déjà
 * confié à la sortie (`verrou`) : `premierLibre` le dit, chaque geste s'y
 * tient. Réordonner passe par `deplacer_file`, un déplacement à la fois, comme
 * le glisser-déposer du panneau de file ; retirer et insérer, par `set_queue`,
 * qui garde la lecture en cours sans coupure (même tête de file).
 */

async function premierLibre() {
  const rang = fileAttente.pistes.findIndex((t) => t.path === lecture.courant);
  let verrou = 0;
  try {
    verrou = (await invoke("playback_state"))?.verrou ?? 0;
  } catch {
    /* le verrou n'est qu'une précaution de plus */
  }
  return Math.max(rang + 1, verrou);
}

/// Réordonne la file pour qu'elle suive `ordre` (les mêmes objets piste).
async function reordonner(ordre) {
  const depart = await premierLibre();
  let file = fileAttente.pistes.slice();
  for (let k = depart; k < ordre.length; k++) {
    const de = file.indexOf(ordre[k]);
    if (de < depart || de === k) continue;
    const chemins = await invoke("deplacer_file", { de, a: k });
    const parChemin = new Map(file.map((t) => [t.path, t]));
    const suivie = (chemins ?? []).map((c) => parChemin.get(c)).filter(Boolean);
    if (suivie.length === file.length) file = suivie;
    else file.splice(k, 0, file.splice(de, 1)[0]);
  }
  fileAttente.pistes = file;
  dessinerFile();
  lancer();
}

async function envoyerFile(pistes) {
  await invoke("set_queue", { paths: pistes.map((t) => t.path) });
  fileAttente.pistes = pistes;
  dessinerFile();
  lancer();
}

/// Retire des morceaux à venir ; ceux qu'on ne peut plus toucher restent.
async function retirer(aRetirer) {
  const libre = await premierLibre();
  const garder = fileAttente.pistes.filter((t, i) => i < libre || !aRetirer.includes(t));
  if (garder.length !== fileAttente.pistes.length) await envoyerFile(garder);
}

/// Un détour : le morceau passe juste après celui qu'on écoute.
async function inserer(piste) {
  const libre = await premierLibre();
  const n = fileAttente.pistes.slice();
  n.splice(Math.min(libre, n.length), 0, piste);
  await envoyerFile(n);
}

async function lireRang(i) {
  const t = fileAttente.pistes[i];
  if (!t) return;
  selectionner(t);
  await demarrerLecture(() => invoke("jump_to", { index: i }));
}

/// Ce qu'un geste a fait, en une ligne dans la barre, quelques secondes.
let minuteurMessage = 0;
function signaler(texte) {
  const el = $("parcours-message");
  el.textContent = texte;
  el.hidden = false;
  clearTimeout(minuteurMessage);
  minuteurMessage = setTimeout(() => { el.hidden = true; }, 5000);
}

/* ------------------------------------------------------------ affichages */

/* ---- Courbe : l'arc d'énergie de la playlist, et celui qu'on veut ----
 *
 * 22 déc. 2026 : le ruban redisait la file en barres (« il ne se passe pas
 * grand-chose »). Il devient un outil : l'arc d'énergie de la playlist, un
 * point par morceau à son moment, et une cible que l'on dessine à la souris
 * (ou qu'on choisit : montée, vague, plateau, retombée). Au lâcher, les
 * morceaux à venir se réordonnent pour la suivre au mieux — un choix glouton,
 * créneau par créneau, du morceau dont l'énergie est la plus proche de la
 * cible à ce moment-là, en évitant deux fois de suite le même artiste. Rien
 * n'est ajouté ni retiré : seul l'ordre change, et seulement après ce qu'on
 * écoute.
 */

const FORMES = {
  montee: { nom: "Montée", f: (u) => 0.2 + 0.7 * u },
  vague: { nom: "Vague", f: (u) => 0.5 + 0.32 * Math.sin(u * 2 * Math.PI * 1.5 - Math.PI / 2) },
  sommet: { nom: "Sommet", f: (u) => 0.25 + 0.65 * Math.sin(Math.PI * u) },
  retombee: { nom: "Retombée", f: (u) => 0.85 - 0.65 * u },
};

/// La cible, fonction de u (0..1 sur la durée totale) ; `null` hors de son tracé.
function cibleEn(u) {
  const c = parcours.cible;
  if (!c || c.length < 2) return null;
  if (u < c[0].u || u > c[c.length - 1].u) return null;
  let k = 1;
  while (k < c.length - 1 && c[k].u < u) k++;
  const a = c[k - 1], b = c[k];
  const f = b.u === a.u ? 0 : (u - a.u) / (b.u - a.u);
  return a.e + (b.e - a.e) * f;
}

/// Le plan de la courbe : où va chaque chose, partagé avec les gestes.
function planCourbe(W, H, ms) {
  const total = ms.reduce((s, m) => s + m.duree, 0);
  const g0 = M + 44, g1 = W - M - 8;
  const haut = 34, bas = H - 108;
  const debuts = [];
  let s = 0;
  for (const m of ms) { debuts.push(s); s += m.duree; }
  return {
    total, debuts, haut, bas, g0, g1,
    X: (sec) => g0 + (sec / total) * (g1 - g0),
    U: (x) => borne((x - g0) / (g1 - g0)),
    Y: (e) => bas - borne(e) * (bas - haut),
    E: (y) => borne((bas - y) / (bas - haut)),
  };
}

function energieDe(m) {
  return m.p?.energy ?? 0.5;
}

/// Une courbe lisse par des points d'abscisses croissantes, sans dépasser
/// (cubique monotone de Fritsch-Carlson : pas de bosse inventée entre deux
/// morceaux).
function lisse(g, pts) {
  const n = pts.length;
  if (n < 2) return;
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    d.push(dx === 0 ? 0 : (pts[i + 1][1] - pts[i][1]) / dx);
  }
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
  }
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const dx = (pts[i + 1][0] - pts[i][0]) / 3;
    g.bezierCurveTo(pts[i][0] + dx, pts[i][1] + m[i] * dx, pts[i + 1][0] - dx, pts[i + 1][1] - m[i + 1] * dx, pts[i + 1][0], pts[i + 1][1]);
  }
}

function courbe(g, W, H, ms, ou, c, t) {
  const P = planCourbe(W, H, ms);
  parcours.planCourbe = P;
  const libre = ou.rang + 1;

  // Le fond : trois bandes (calme, entre-deux, intense), à peine marquées.
  [["intense", 0.67, 1], ["", 0.33, 0.67], ["calme", 0, 0.33]].forEach(([nom, a, b], k) => {
    g.fillStyle = alpha(c.txt, k === 1 ? 0.025 : 0.045);
    g.fillRect(P.g0, P.Y(b), P.g1 - P.g0, P.Y(a) - P.Y(b));
    if (nom) {
      g.font = `11px ${POLICE}`;
      g.fillStyle = c.mut;
      g.textAlign = "right";
      g.fillText(nom, P.g0 - 8, (P.Y(a) + P.Y(b)) / 2 + 4);
      g.textAlign = "left";
    }
  });

  // Ce qui est joué : un voile sur le passé.
  const xMaintenant = P.X(ou.depuis);
  g.fillStyle = alpha(c.panel, 0.55);
  g.fillRect(P.g0, P.haut, xMaintenant - P.g0, P.bas - P.haut);

  // La cible : ce qu'on a dessiné ou choisi.
  const cible = parcours.trace ?? parcours.cible;
  if (cible && cible.length > 1) {
    g.save();
    g.strokeStyle = alpha(c.accent, 0.5);
    g.lineWidth = 14;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.beginPath();
    lisse(g, cible.map((p) => [P.g0 + p.u * (P.g1 - P.g0), P.Y(p.e)]));
    g.stroke();
    g.restore();
  }

  // L'arc réel : un point par morceau, au milieu de sa durée.
  const pts = ms.map((m, i) => [P.X(P.debuts[i] + m.duree / 2), P.Y(energieDe(m))]);
  g.lineWidth = 2;
  g.strokeStyle = alpha(c.txt, 0.75);
  g.lineCap = "round";
  g.beginPath();
  lisse(g, pts);
  g.stroke();
  const pc = pouls(t, ms[ou.rang]?.p?.bpm);
  pts.forEach(([x, y], i) => {
    const m = ms[i];
    const col = m.p?.energy == null ? c.mut : couleurFamille(m.p, c.teintes, c.accent);
    const actif = i === ou.rang;
    const r = actif ? 7 + 2 * pc : parcours.survolCourbe === i ? 7 : 5;
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    g.fillStyle = i < ou.rang ? alpha(col, 0.45) : col;
    g.fill();
    g.strokeStyle = c.panel;
    g.lineWidth = 2;
    g.stroke();
  });

  // Maintenant.
  g.strokeStyle = c.txt;
  g.lineWidth = 1.5;
  g.setLineDash([2, 4]);
  g.beginPath();
  g.moveTo(xMaintenant, P.haut - 6);
  g.lineTo(xMaintenant, P.bas);
  g.stroke();
  g.setLineDash([]);
  g.font = `600 11px ${POLICE}`;
  g.fillStyle = c.txt;
  g.fillText(`${mmss(ou.depuis)} / ${mmss(P.total)}`, Math.min(xMaintenant + 6, W - M - 90), P.haut - 10);

  // Les pochettes, le long du temps ; le morceau survolé, en clair.
  const s = 26;
  ms.forEach((m, i) => {
    const xa = P.X(P.debuts[i]), xz = P.X(P.debuts[i] + m.duree);
    if (xz - xa < s * 0.6 && i !== ou.rang && i !== parcours.survolCourbe) return;
    const x = (xa + xz) / 2 - s / 2;
    g.globalAlpha = i < ou.rang ? 0.4 : 1;
    vignette(g, m.t.path, m.artiste, x, P.bas + 12, s, 4, couleurFamille(m.p, c.teintes, c.accent), c);
    g.globalAlpha = 1;
  });
  const i = parcours.survolCourbe ?? ou.rang;
  const m = ms[i];
  if (m) {
    g.font = `${i === ou.rang ? "600 " : ""}12px ${POLICE}`;
    g.fillStyle = c.txt;
    const texte = `${i + 1}. ${txt(m.t.title, "(sans titre)")} — ${m.artiste} · énergie ${m.p?.energy != null ? Math.round(m.p.energy * 100) + " %" : "inconnue"}`;
    const x = borne(pts[i][0] - g.measureText(texte).width / 2, M, W - M - g.measureText(texte).width);
    g.fillText(ajuster(g, texte, W - 2 * M), x, P.bas + 58);
  }

  legende(g, H, c, (libre < ms.length
      ? "dessine l'arc voulu sur la courbe, ou choisis une forme : les morceaux à venir se réordonnent pour le suivre · clic sur un point : le lire"
      : "plus rien à réordonner : c'est le dernier morceau"));
}

/// Réordonne les morceaux à venir pour suivre la cible.
async function suivreCible() {
  const ms = morceaux();
  if (!ms.length || !parcours.cible) return;
  const libre = await premierLibre();
  if (libre >= ms.length - 1) return signaler("trop peu de morceaux à venir pour réordonner");
  const total = ms.reduce((s, m) => s + m.duree, 0);
  let tps = ms.slice(0, libre).reduce((s, m) => s + m.duree, 0);
  const restants = ms.slice(libre);
  const ordre = ms.slice(0, libre);
  let precedent = ordre[ordre.length - 1]?.artiste;
  while (restants.length) {
    let meilleur = 0, cout = Infinity;
    restants.forEach((m, k) => {
      const u = (tps + m.duree / 2) / total;
      const voulu = cibleEn(u);
      const d = voulu == null ? 0 : Math.abs(energieDe(m) - voulu);
      const c = d + (m.artiste === precedent ? 0.08 : 0) + k * 1e-4;
      if (c < cout) { cout = c; meilleur = k; }
    });
    const [m] = restants.splice(meilleur, 1);
    ordre.push(m);
    tps += m.duree;
    precedent = m.artiste;
  }
  const avant = fileAttente.pistes.map((t) => t.path).join("|");
  await reordonner(ordre.map((m) => m.t));
  const apres = fileAttente.pistes.map((t) => t.path).join("|");
  signaler(avant === apres
    ? "la file suivait déjà cette forme au mieux"
    : `file réordonnée pour suivre la forme (${ms.length - libre} morceaux à venir)`);
}

function choisirForme(cle) {
  const ms = morceaux();
  if (!ms.length) return;
  const ou = ouEnEst(ms);
  const total = ms.reduce((s, m) => s + m.duree, 0);
  const u0 = (ou.depuis) / total;
  const f = FORMES[cle].f;
  parcours.cible = Array.from({ length: 41 }, (_, k) => {
    const v = k / 40;
    return { u: u0 + (1 - u0) * v, e: borne(f(v)) };
  });
  suivreCible().catch((e) => remonter(e, "parcours : forme"));
}

/* ---- Constellation : la route dans la bibliothèque, zoomable ----
 *
 * 22 déc. 2026 : on y agit. Survol d'une étape ou d'un voisin : sa pochette
 * et son nom. Clic sur une étape : la lire. Autour du morceau en cours, ses
 * huit plus proches voisins sur la carte (positions t-SNE, donc proches à
 * l'oreille) qui ne sont pas dans la file, cerclés : un clic en fait un
 * détour, joué juste après. Les familles sont nommées en fond.
 */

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

/// Les voisins du morceau en cours qui ne sont pas dans la file.
function voisins(m, n = 8) {
  if (!m?.p) return [];
  const cle = `${m.t.id}:${fileAttente.pistes.length}`;
  if (parcours.voisinsPour === cle) return parcours.voisins;
  const dans = new Set(fileAttente.pistes.map((t) => t.id));
  const meilleurs = [];
  for (const p of parcours.points.values()) {
    if (dans.has(p.id)) continue;
    const d = (p.x - m.p.x) ** 2 + (p.y - m.p.y) ** 2;
    if (meilleurs.length < n || d < meilleurs[meilleurs.length - 1].d) {
      meilleurs.push({ p, d });
      meilleurs.sort((a, b) => a.d - b.d);
      if (meilleurs.length > n) meilleurs.pop();
    }
  }
  parcours.voisinsPour = cle;
  parcours.voisins = meilleurs.map((x) => x.p);
  return parcours.voisins;
}

/// Le centre de chaque famille, pour la nommer en fond.
function centresFamilles() {
  if (parcours.centres?.source === parcours.points) return parcours.centres.liste;
  const somme = new Map();
  for (const p of parcours.points.values()) {
    if (p.cluster == null || p.cluster < 0) continue;
    const s = somme.get(p.cluster) ?? { x: 0, y: 0, n: 0 };
    s.x += p.x; s.y += p.y; s.n++;
    somme.set(p.cluster, s);
  }
  const liste = [...somme].filter(([, s]) => s.n >= 5)
    .map(([k, s]) => ({ cluster: k, x: s.x / s.n, y: s.y / s.n, n: s.n }));
  parcours.centres = { source: parcours.points, liste };
  return liste;
}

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
  const cibles = []; // ce que la souris peut viser : étapes et voisins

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
    // Les familles, nommées en grand et en pâle, là où elles vivent.
    gf.globalAlpha = 1;
    gf.textAlign = "center";
    gf.font = `600 ${Math.round(borne(13 + 2 * Math.log2(zoom + 1), 13, 22))}px ${POLICE}`;
    for (const f2 of centresFamilles()) {
      const nom = parcours.familles?.get(f2.cluster);
      if (!nom) continue;
      const [x, y] = versEcran(f2, v, W, H);
      if (x < 40 || y < 20 || x > W - 40 || y > H - 40) continue;
      gf.fillStyle = alpha(couleurFamille({ cluster: f2.cluster }, c.teintes, c.mut), 0.38);
      gf.fillText(nom, x, y);
    }
    gf.textAlign = "left";
    parcours.fond = f;
    parcours.cleFond = cle;
  }
  g.drawImage(parcours.fond, 0, 0, W, H);

  const etapes = ms.map((m) => (m.p ? versEcran(m.p, v, W, H) : null));
  const presentes = etapes.map((e, i) => [e, i]).filter(([e]) => e);

  // Les voisins du morceau en cours : des détours possibles.
  const ici = etapes[ou.rang];
  if (ici) {
    for (const p of voisins(ms[ou.rang])) {
      const [x, y] = versEcran(p, v, W, H);
      const col = couleurFamille(p, c.teintes, c.mut);
      const survol = parcours.survol?.type === "voisin" && parcours.survol.p === p;
      g.strokeStyle = alpha(c.txt, 0.16);
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(ici[0], ici[1]);
      g.lineTo(x, y);
      g.stroke();
      g.beginPath();
      g.arc(x, y, survol ? 8 : 6, 0, 2 * Math.PI);
      g.fillStyle = alpha(c.panel, 0.9);
      g.fill();
      g.strokeStyle = col;
      g.lineWidth = 1.8;
      g.stroke();
      g.strokeStyle = c.txt;
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(x - 3, y); g.lineTo(x + 3, y);
      g.moveTo(x, y - 3); g.lineTo(x, y + 3);
      g.stroke();
      cibles.push({ type: "voisin", p, x, y, r: 9 });
    }
  }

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
    const survol = parcours.survol?.type === "etape" && parcours.survol.i === i;
    const col = couleurFamille(ms[i].p, c.teintes, c.accent);
    const r = actif ? 7 : survol ? 7 : rel > 1.6 ? 6 : 4;
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    g.fillStyle = faite ? col : c.panel;
    g.fill();
    g.strokeStyle = faite ? c.panel : alpha(c.txt, 0.55);
    g.lineWidth = 1.5;
    g.stroke();
    cibles.push({ type: "etape", i, x, y, r: Math.max(r, 6) + 3 });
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

  // La bulle du survol : pochette, titre, artiste, et ce qu'un clic fera.
  const s = parcours.survol;
  if (s) {
    const piste = s.type === "etape" ? ms[s.i]?.t : s.p;
    if (piste) {
      const nom = txt(piste.album_artist || piste.artist, "(sans artiste)");
      const l1 = txt(piste.title, "(sans titre)");
      const l2 = [nom, piste.year].filter(Boolean).join(" · ");
      const l3 = s.type === "etape"
        ? (s.i === ou.rang ? "en cours" : `n° ${s.i + 1} · clic : le lire`)
        : "pas dans la file · clic : l'écouter juste après";
      g.font = `600 12px ${POLICE}`;
      const w = Math.min(320, Math.max(g.measureText(l1).width, 150) + 76);
      const h = 64;
      const bx = borne(s.x + 14, M, W - M - w), by = borne(s.y - h - 10, M, H - h - 30);
      g.save();
      g.shadowColor = "rgba(0,0,0,0.3)";
      g.shadowBlur = 16;
      g.fillStyle = c.panel2;
      arrondi(g, bx, by, w, h, 10);
      g.fill();
      g.restore();
      vignette(g, piste.path, nom, bx + 8, by + 8, 48, 6, couleurFamille(parcours.points.get(piste.id), c.teintes, c.accent), c);
      g.fillStyle = c.txt;
      g.fillText(ajuster(g, l1, w - 72), bx + 64, by + 22);
      g.font = `12px ${POLICE}`;
      g.fillStyle = c.mut;
      g.fillText(ajuster(g, l2, w - 72), bx + 64, by + 38);
      g.fillStyle = s.type === "voisin" ? c.accent : c.mut;
      g.font = `11px ${POLICE}`;
      g.fillText(ajuster(g, l3, w - 72), bx + 64, by + 54);
    }
  }
  parcours.cibles = cibles;
  legende(g, H, c, `cerclés (+) : des voisins sonores du morceau en cours, à ajouter d'un clic · clic sur une étape : la lire · molette : zoom (×${zoom.toFixed(1)}) · glisser : déplacer · double-clic : recadrer`);
}

/// La cible sous la souris, s'il y en a une.
function cibleSous(x, y) {
  let meilleure = null, d0 = Infinity;
  for (const k of parcours.cibles ?? []) {
    const d = Math.hypot(k.x - x, k.y - y);
    if (d <= k.r && d < d0) { d0 = d; meilleure = k; }
  }
  return meilleure;
}

/// Un point de la carte en piste de file (la forme de `TrackRow`).
function pisteDe(p) {
  return {
    id: p.id, path: p.path, title: p.title, artist: p.artist, album: p.album,
    track_no: p.track_no, year: p.year, duration_ms: p.duration_ms, artist_mbid: null,
  };
}

/* ---- Artistes : qui l'on va entendre, et ce qu'on en fait ----
 *
 * 22 déc. 2026 : le mur de pochettes dessiné ne se laissait pas toucher. Il
 * devient une grille de cartes (DOM, pas canevas : focus, clavier, lecteurs
 * d'écran), une par artiste dans l'ordre où on l'entend. Sur chaque carte :
 * ▶ lit son premier morceau à venir, × retire ses morceaux à venir, ▾ montre
 * ses morceaux (chacun avec ▶ et ×). On glisse une carte sur une autre pour
 * faire passer cet artiste avant elle. Une barre dit ce qu'on en a entendu.
 */

const mur = $("parcours-artistes");

/// Les artistes dans l'ordre d'écoute, chacun avec ses rangs dans la file.
function groupes(ms) {
  const parNom = new Map();
  ms.forEach((m, i) => {
    let a = parNom.get(m.artiste);
    if (!a) {
      a = { nom: m.artiste, rangs: [], duree: 0, p: m.p, path: m.t.path };
      parNom.set(m.artiste, a);
    }
    a.rangs.push(i);
    a.duree += m.duree;
  });
  return [...parNom.values()];
}

function bouton(texte, titre, action, cls = "") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `parcours-artiste__bouton ${cls}`.trim();
  b.textContent = texte;
  b.title = titre;
  b.setAttribute("aria-label", titre);
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    action().catch((err) => remonter(err, "parcours : artistes"));
  });
  return b;
}

let murPour = "";
const ouverts = new Set();
let glisseArtiste = null;

function artistes(ms, ou, c) {
  const libre = ou.rang + 1;
  const cle = `${fileAttente.pistes.map((t) => t.path).join("|")}:${ou.rang}:${[...ouverts].join("|")}:${c.txt}`;
  if (cle !== murPour) {
    murPour = cle;
    construireMur(ms, ou, c, libre);
  }
  // La barre de la carte en cours avance à chaque image.
  const actuel = mur.querySelector(".parcours-artiste--actuel");
  if (actuel) {
    const a = groupes(ms).find((x) => x.rangs.includes(ou.rang));
    const entendu = a.rangs.filter((i) => i < ou.rang).reduce((s, i) => s + ms[i].duree, 0) + ou.dans;
    actuel.querySelector(".parcours-artiste__barre > span").style.width = `${(100 * entendu) / a.duree}%`;
  }
}

function construireMur(ms, ou, c, libre) {
  const gs = groupes(ms);
  const total = ms.reduce((s, m) => s + m.duree, 0);
  mur.replaceChildren();
  gs.forEach((a) => {
    const avenir = a.rangs.filter((i) => i >= libre);
    const joue = a.rangs.every((i) => i < ou.rang);
    const actuel = a.rangs.includes(ou.rang);
    const carte = document.createElement("article");
    carte.className = "parcours-artiste";
    if (actuel) carte.classList.add("parcours-artiste--actuel");
    if (joue) carte.classList.add("parcours-artiste--joue");
    // La place d'un artiste dit son temps dans la playlist.
    const part = a.duree / total;
    carte.style.setProperty("--poids", part > 0.2 ? 2 : 1);
    carte.style.setProperty("--famille", couleurFamille(a.p, c.teintes, c.mut));
    carte.dataset.artiste = a.nom;
    carte.setAttribute("aria-label", `${a.nom}, ${a.rangs.length} morceau${a.rangs.length > 1 ? "x" : ""}`);

    const fig = document.createElement("div");
    fig.className = "parcours-artiste__pochette";
    const img = document.createElement("img");
    img.alt = "";
    img.draggable = false;
    pochette(a.path).then((src) => {
      if (src) img.src = src;
      else fig.dataset.initiales = a.nom.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    });
    fig.appendChild(img);
    const premier = avenir[0] ?? (actuel ? null : a.rangs[0]);
    if (premier != null) {
      fig.appendChild(bouton("▶", `Écouter ${a.nom} maintenant`, () => lireRang(premier), "parcours-artiste__lire"));
    }
    if (avenir.length) {
      fig.appendChild(bouton("×", `Retirer ${a.nom} de la suite (${avenir.length} morceau${avenir.length > 1 ? "x" : ""})`, async () => {
        await retirer(avenir.map((i) => ms[i].t));
        signaler(`${a.nom} retiré de la suite`);
      }, "parcours-artiste__retirer"));
    }
    carte.appendChild(fig);

    const ligne = document.createElement("div");
    ligne.className = "parcours-artiste__ligne";
    const nom = document.createElement("div");
    nom.className = "parcours-artiste__nom";
    nom.textContent = a.nom;
    ligne.appendChild(nom);
    carte.appendChild(ligne);
    const info = document.createElement("div");
    info.className = "parcours-artiste__info";
    const fam = nomFamille(a.p);
    info.textContent = [
      `${a.rangs.length} morceau${a.rangs.length > 1 ? "x" : ""} · ${mmss(a.duree)}`,
      fam,
    ].filter(Boolean).join(" · ");
    carte.appendChild(info);
    const barre = document.createElement("div");
    barre.className = "parcours-artiste__barre";
    const plein = document.createElement("span");
    const entendu = a.rangs.filter((i) => i < ou.rang).reduce((s, i) => s + ms[i].duree, 0);
    plein.style.width = `${(100 * entendu) / a.duree}%`;
    barre.appendChild(plein);
    carte.appendChild(barre);

    const deplier = bouton(ouverts.has(a.nom) ? "▴" : "▾", ouverts.has(a.nom) ? "Replier ses morceaux" : "Voir ses morceaux", async () => {
      if (ouverts.has(a.nom)) ouverts.delete(a.nom);
      else ouverts.add(a.nom);
      lancer();
    }, "parcours-artiste__deplier");
    ligne.appendChild(deplier);
    if (ouverts.has(a.nom)) {
      const liste = document.createElement("ol");
      liste.className = "parcours-artiste__morceaux";
      a.rangs.forEach((i) => {
        const li = document.createElement("li");
        if (i === ou.rang) li.className = "parcours-artiste__morceau--actuel";
        else if (i < ou.rang) li.className = "parcours-artiste__morceau--joue";
        const titre = document.createElement("span");
        titre.textContent = `${i + 1}. ${txt(ms[i].t.title, "(sans titre)")}`;
        li.appendChild(titre);
        if (i !== ou.rang) li.appendChild(bouton("▶", `Lire « ${txt(ms[i].t.title, "")} »`, () => lireRang(i)));
        if (i >= libre) {
          li.appendChild(bouton("×", `Retirer « ${txt(ms[i].t.title, "")} »`, async () => {
            await retirer([ms[i].t]);
            signaler(`« ${txt(ms[i].t.title, "(sans titre)")} » retiré de la suite`);
          }));
        }
        liste.appendChild(li);
      });
      carte.appendChild(liste);
    }

    // Glisser une carte sur une autre : cet artiste passe avant elle.
    if (avenir.length) {
      carte.draggable = true;
      carte.classList.add("parcours-artiste--mobile");
      carte.addEventListener("dragstart", (e) => {
        glisseArtiste = a.nom;
        carte.classList.add("parcours-artiste--glisse");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", a.nom);
      });
      carte.addEventListener("dragend", () => {
        glisseArtiste = null;
        carte.classList.remove("parcours-artiste--glisse");
        mur.querySelectorAll(".parcours-artiste--cible").forEach((x) => x.classList.remove("parcours-artiste--cible"));
      });
    }
    carte.addEventListener("dragover", (e) => {
      if (!glisseArtiste || glisseArtiste === a.nom) return;
      e.preventDefault();
      carte.classList.add("parcours-artiste--cible");
    });
    carte.addEventListener("dragleave", () => carte.classList.remove("parcours-artiste--cible"));
    carte.addEventListener("drop", (e) => {
      e.preventDefault();
      carte.classList.remove("parcours-artiste--cible");
      const qui = glisseArtiste ?? e.dataTransfer.getData("text/plain");
      if (qui && qui !== a.nom) avancerArtiste(qui, a.nom).catch((err) => remonter(err, "parcours : glisser"));
    });
    mur.appendChild(carte);
  });
}

/// Fait passer les morceaux à venir de `qui` juste avant ceux de `avant`
/// (avant le premier qu'on peut encore déplacer).
async function avancerArtiste(qui, avant) {
  const ms = morceaux();
  const libre = await premierLibre();
  const tete = ms.slice(0, libre);
  const suite = ms.slice(libre);
  const siens = suite.filter((m) => m.artiste === qui);
  const autres = suite.filter((m) => m.artiste !== qui);
  let k = autres.findIndex((m) => m.artiste === avant);
  if (k < 0) k = 0; // l'artiste visé n'a plus rien à venir : tout de suite
  if (!siens.length) return;
  const ordre = [...tete, ...autres.slice(0, k), ...siens, ...autres.slice(k)];
  await reordonner(ordre.map((m) => m.t));
  signaler(`${qui} passe avant ${avant}`);
}

/* ---- Autour : redécouvrir la bibliothèque à partir de ce qu'on écoute ----
 *
 * 22 déc. 2026 : « l'objectif de Rusty Music est de re-découvrir ma
 * bibliothèque ; quand on lance un album, on peut avoir envie d'avoir des
 * informations sur les albums proches musicalement, ce qui ont influencé
 * l'artiste ou les artistes influencés, ou les collaborations ». Un cinquième
 * affichage, ouvert de lui-même quand on lance un album, fait autour de
 * l'album du morceau en cours ce que le bandeau « autour de cet artiste »
 * fait sous une grille d'artiste — avec les mêmes sources, chacune nommée :
 *  - Sonne proche, sorti avant / après : les albums voisins par empreinte
 *    sonore (`album_ring`, centroïdes CLAP calculés en local, le voisinage de
 *    l'Anneau). « Avant » n'est pas « a influencé » : c'est dit tel quel.
 *  - Artistes qui sonnent proche (`artistes_proches`, même empreinte).
 *  - Liens d'artiste (`artist_links`, MusicBrainz, cache de Découvrir) :
 *    collaborations, groupes, professeurs et élèves… ceux de la bibliothèque
 *    sont cliquables.
 * (Les crédits du morceau restent dans l'inspecteur, à droite : pas de
 * doublon.)
 *  - Influences, dans les deux sens (`influences_artiste`, Wikidata, P737
 *    « influencé par ») : MusicBrainz n'en garde pas. Le nom de la source
 *    ouvre la page Wikidata de l'artiste, pour vérifier.
 *    En arbre autour de l'artiste (`racines.js`) : ce dont il vient en bas,
 *    ce qu'il a nourri en haut.
 *  - Aller vers un artiste (`path`, mode sonique) : la traversée, plus bas.
 * Rien n'est inventé : une source vide se tait.
 */

const autourEl = $("parcours-autour");
let autourPour = "";
let autourJeton = 0;

const RELATIONS = {
  "member of band": "membre", collaboration: "collaboration", "supporting musician": "musicien",
  "vocal supporting musician": "chant", "instrumental supporting musician": "musicien",
  teacher: "professeur / élève", founder: "fondateur", subgroup: "sous-groupe",
  "is person": "même personne", "conductor position": "chef", producer: "production",
  sibling: "famille", "parent": "famille", married: "famille", "involved with": "proche",
};

/// Une section ; `ordre` la place (les réponses arrivent dans le désordre de
/// leurs sources, l'écran les range : influences, albums, liens, artistes).
function section(titre, source, ordre = 0) {
  const s = document.createElement("section");
  s.className = "parcours-autour__section";
  s.style.order = String(ordre);
  const h = document.createElement("h3");
  h.textContent = titre;
  const src = document.createElement("span");
  src.className = "parcours-autour__source";
  src.textContent = source;
  h.appendChild(src);
  s.appendChild(h);
  const rang = document.createElement("div");
  rang.className = "parcours-autour__rangee";
  s.appendChild(rang);
  return [s, rang];
}

function vignetteDom(path, nom, cls) {
  const fig = document.createElement("div");
  fig.className = cls;
  fig.dataset.initiales = nom.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  if (path) {
    pochette(path).then((src) => {
      if (src) {
        fig.style.backgroundImage = `url("${src}")`;
        delete fig.dataset.initiales;
      }
    });
  }
  return fig;
}

/// Une carte d'album voisin : ouvrir l'album, ou l'écouter juste après.
function carteAlbumProche(a, ecart) {
  const el = document.createElement("article");
  el.className = "parcours-autour__album";
  el.style.setProperty("--proche", String(ecart));
  const fig = vignetteDom(a.path, a.artist || a.name, "parcours-autour__pochette");
  const apres = document.createElement("button");
  apres.type = "button";
  apres.className = "parcours-artiste__bouton parcours-autour__ensuite";
  apres.textContent = "＋";
  apres.title = `Écouter « ${a.name} » après ce morceau`;
  apres.setAttribute("aria-label", apres.title);
  apres.addEventListener("click", (e) => {
    e.stopPropagation();
    ecouterEnsuite(a).catch((err) => remonter(err, "parcours : autour"));
  });
  fig.appendChild(apres);
  el.appendChild(fig);
  const t = document.createElement("div");
  t.className = "parcours-autour__titre";
  t.textContent = a.name;
  const s = document.createElement("div");
  s.className = "parcours-autour__sous";
  s.textContent = [a.artist, a.annee].filter(Boolean).join(" · ");
  el.append(t, s);
  el.tabIndex = 0;
  el.title = `Ouvrir « ${a.name} »`;
  const ouvrir = () => ouvrirAlbumDePiste({ album: a.name, artist: a.artist }).catch((err) => remonter(err, "parcours : album"));
  el.addEventListener("click", ouvrir);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") ouvrir(); });
  return el;
}

async function ecouterEnsuite(a) {
  const pistes = await invoke("tracks_of_album", { album: a.name, artist: a.artist ?? null });
  if (!pistes.length) return;
  const libre = await premierLibre();
  const n = fileAttente.pistes.slice();
  n.splice(Math.min(libre, n.length), 0, ...pistes);
  await envoyerFile(n);
  signaler(`« ${a.name} » passera juste après ce morceau (${pistes.length} morceaux)`);
}

function pastilleArtiste(nom, mbid, detail, local, titre = "pas dans ta bibliothèque") {
  const b = document.createElement(local ? "button" : "span");
  b.className = `parcours-autour__artiste${local ? "" : " parcours-autour__artiste--ailleurs"}`;
  if (local) {
    b.type = "button";
    b.title = `Ouvrir les albums de ${nom}`;
    b.addEventListener("click", () => ouvrirAlbumsArtiste(nom, mbid).catch((err) => remonter(err, "parcours : artiste")));
  } else if (titre) b.title = titre;
  b.textContent = nom;
  if (detail) {
    const d = document.createElement("small");
    d.textContent = detail;
    b.appendChild(d);
  }
  return b;
}

async function idAlbum(nom, artiste) {
  const eq = (x, y) => (x || "").trim().toLowerCase() === (y || "").trim().toLowerCase();
  try {
    const hits = await invoke("search_albums", { query: nom, limit: 20 });
    return (hits.find((h) => eq(h.name, nom) && eq(h.artist, artiste)) ?? hits.find((h) => eq(h.name, nom)))?.id ?? null;
  } catch {
    return null;
  }
}

/* ---- La traversée : d'ici vers un artiste, entre voisins à l'oreille ----
 *
 * 25 déc. 2026. On nomme un artiste de la bibliothèque ; le moteur trace le
 * chemin sonore du morceau en cours jusqu'à lui (`path`, mode « sonique » :
 * le graphe des voisins d'Explorer, rien de nouveau) et ses étapes passent
 * juste après le morceau en cours. La Constellation et le Nuage d'Explorer
 * dessinent déjà la route de la file : le fil s'y voit sans rien ajouter.
 */

const ETAPES_TRAVERSEE = 10;

/// Le morceau qui représente un artiste : le plus central des siens sur la
/// carte, pour arriver au milieu de sa musique et pas sur un écart.
function morceauCentral(nom) {
  const siens = [...(parcours.points?.values() ?? [])].filter((p) => (p.album_artist || p.artist) === nom);
  if (!siens.length) return null;
  const cx = siens.reduce((s2, p) => s2 + p.x, 0) / siens.length;
  const cy = siens.reduce((s2, p) => s2 + p.y, 0) / siens.length;
  return siens.reduce((a, b) => ((a.x - cx) ** 2 + (a.y - cy) ** 2 <= (b.x - cx) ** 2 + (b.y - cy) ** 2 ? a : b));
}

function traversee(t, artiste) {
  const [s, rang] = section("Aller vers un artiste", "chemin sonore, calculé en local", 5);
  s.classList.add("parcours-traversee");
  const noms = [...new Set([...(parcours.points?.values() ?? [])].map((p) => p.album_artist || p.artist).filter((n) => n && n !== artiste))]
    .sort((a, b) => a.localeCompare(b));
  const liste = document.createElement("datalist");
  liste.id = "parcours-traversee-artistes";
  noms.forEach((n) => liste.appendChild(new Option(n)));
  const champ = document.createElement("input");
  champ.type = "text";
  champ.className = "parcours-traversee__champ";
  champ.setAttribute("list", liste.id);
  champ.placeholder = "un artiste de la bibliothèque";
  champ.setAttribute("aria-label", "Aller vers un artiste");
  const aller = document.createElement("button");
  aller.type = "button";
  aller.className = "parcours-autour__artiste";
  aller.textContent = "Tracer";
  const fil = document.createElement("div");
  fil.className = "parcours-autour__rangee parcours-traversee__fil";
  const partir = async () => {
    const nom = noms.find((n) => n.toLowerCase() === champ.value.trim().toLowerCase());
    fil.replaceChildren();
    if (!nom) {
      signaler(champ.value.trim() ? `« ${champ.value.trim()} » n'est pas dans la bibliothèque analysée` : "Écris le nom d'un artiste");
      return;
    }
    const cible = morceauCentral(nom);
    let pistes = [];
    try {
      pistes = await invoke("path", {
        from: t.id, to: cible.id, mode: "sonique", steps: ETAPES_TRAVERSEE, seed: 1, bruit: 0.15, reel: false, familles: [],
      });
    } catch (e) {
      signaler(`Pas de chemin vers ${nom} : ${e}`);
      return;
    }
    pistes = pistes.filter((p) => p.id !== t.id);
    if (!pistes.length) {
      signaler(`Pas de chemin vers ${nom} (l'empreinte de ce morceau n'est pas encore calculée ?)`);
      return;
    }
    const libre = await premierLibre();
    const n = fileAttente.pistes.slice();
    n.splice(Math.min(libre, n.length), 0, ...pistes);
    await envoyerFile(n);
    // Le fil : les artistes traversés, dans l'ordre.
    let avant = artiste;
    for (const p of pistes) {
      const a = p.album_artist || p.artist || "";
      if (!a || a === avant) continue;
      avant = a;
      const fleche = document.createElement("span");
      fleche.className = "parcours-traversee__pas";
      fleche.textContent = "→";
      fil.append(fleche, pastilleArtiste(a, null, "", true));
    }
    signaler(`${pistes.length} morceaux vers ${nom} passeront juste après ce morceau`);
  };
  aller.addEventListener("click", () => partir().catch((e) => remonter(e, "parcours : traversée")));
  champ.addEventListener("keydown", (e) => {
    if (e.key === "Enter") partir().catch((err) => remonter(err, "parcours : traversée"));
  });
  rang.append(champ, liste, aller);
  s.appendChild(fil);
  return s;
}

function autour(ms, ou) {
  const m = ms[ou.rang];
  const cle = `${m.t.album ?? ""}|${m.artiste}|${m.t.id}`;
  if (cle === autourPour) return;
  autourPour = cle;
  construireAutour(m).catch((e) => remonter(e, "parcours : autour"));
}

async function construireAutour(m) {
  const jeton = ++autourJeton;
  const t = m.t;
  autourEl.replaceChildren();

  // L'en-tête : l'album qu'on écoute.
  const tete = document.createElement("header");
  tete.className = "parcours-autour__tete";
  tete.appendChild(vignetteDom(t.path, m.artiste, "parcours-autour__une"));
  const id = document.createElement("div");
  const h = document.createElement("h2");
  h.textContent = txt(t.album, "(album inconnu)");
  const p = document.createElement("p");
  const fam = nomFamille(m.p);
  p.textContent = [m.artiste, m.annee, fam].filter(Boolean).join(" · ");
  const q = document.createElement("p");
  q.className = "parcours-autour__sous";
  q.textContent = `en cours : ${txt(t.title, "(sans titre)")}`;
  id.append(h, p, q);
  tete.appendChild(id);
  autourEl.appendChild(tete);
  const corps = document.createElement("div");
  corps.className = "parcours-autour__corps";
  autourEl.appendChild(corps);
  const encore = () => jeton === autourJeton;
  const rien = [];

  // Albums proches, avant et après.
  const albumId = t.album ? await idAlbum(t.album, m.artiste) : null;
  let anneauVue = null;
  if (albumId != null) {
    try {
      anneauVue = await invoke("album_ring", { albumId: String(albumId), k: 14 });
    } catch {
      anneauVue = null;
    }
  }
  if (!encore()) return;
  const voisins = (anneauVue?.voisins ?? []).filter((v) => v.artist !== m.artiste || v.name !== t.album);
  if (voisins.length) {
    const dmax = Math.max(...voisins.map((v) => v.distance)) || 1;
    for (const [titre, liste] of [
      ["Sonne proche, sorti avant", voisins.filter((v) => v.avant)],
      ["Sonne proche, sorti après", voisins.filter((v) => !v.avant)],
    ]) {
      if (!liste.length) continue;
      const [s, rang] = section(titre, "empreinte sonore, calculée en local", 1);
      rang.classList.add("parcours-autour__rangee--defile");
      liste.sort((a, b) => a.distance - b.distance)
        .forEach((v) => rang.appendChild(carteAlbumProche(v, 1 - v.distance / dmax)));
      corps.appendChild(s);
    }
  } else rien.push("albums proches (empreinte pas encore calculée pour cet album)");

  // Artistes proches.
  let proches = [];
  try {
    proches = await invoke("artistes_proches", { artiste: m.artiste, k: 8 });
  } catch {
    proches = [];
  }
  if (!encore()) return;
  if (proches.length) {
    const [s, rang] = section("Artistes qui sonnent proche", "empreinte sonore, calculée en local", 4);
    proches.forEach(([nom]) => rang.appendChild(pastilleArtiste(nom, null, "", true)));
    corps.appendChild(s);
  }

  // Liens MusicBrainz de l'artiste.
  let liens = [];
  if (t.artist_mbid) {
    try {
      liens = await invoke("artist_links", { mbid: t.artist_mbid, contact: contactMb() });
    } catch {
      liens = [];
    }
  }
  if (!encore()) return;
  if (liens.length) {
    await chargerArtistesDecouvrir();
    if (!encore()) return;
    const [s, rang] = section(`Liens de ${m.artiste}`, "MusicBrainz", 3);
    liens.forEach(([dst, nom, relation]) => {
      const local = artistesDecouvrables.find((a) => a.mbid === dst);
      rang.appendChild(pastilleArtiste(local?.name ?? nom, dst, RELATIONS[relation] ?? relation, !!local));
    });
    corps.appendChild(s);
  } else rien.push(t.artist_mbid ? "liens d'artiste (aucun connu de MusicBrainz)" : "liens d'artiste (artiste pas encore relié à MusicBrainz)");

  // Influences, d'après Wikidata.
  let inf = null;
  if (t.artist_mbid) {
    try {
      inf = await invoke("influences_artiste", { mbid: t.artist_mbid, contact: contactMb() });
    } catch {
      inf = null; // hors ligne : le bloc se tait
    }
  }
  if (!encore()) return;
  if (inf?.liste?.length) {
    await chargerArtistesDecouvrir();
    if (!encore()) return;
    const [s, rang] = section(`Influences de ${m.artiste}`, "Wikidata", 0);
    const src = s.querySelector(".parcours-autour__source");
    if (inf.qid) {
      src.classList.add("parcours-autour__source--lien");
      src.tabIndex = 0;
      src.title = "Voir la page Wikidata de l'artiste";
      src.addEventListener("click", () => ouvrirLien(`https://www.wikidata.org/wiki/${inf.qid}`));
    }
    rang.remove();
    // Ceux de la bibliothèque d'abord : c'est là qu'on peut aller.
    const cote = (sens) => inf.liste.filter((i) => i.sens === sens)
      .map((i) => ({ i, local: artistesDecouvrables.find((a) => i.mbid && a.mbid === i.mbid) }))
      .sort((a, b) => Number(!!b.local) - Number(!!a.local))
      .map(({ i, local }) => ({ el: pastilleArtiste(local?.name ?? i.nom, i.mbid, "", !!local), local: !!local }));
    s.appendChild(arbreInfluences(m.artiste, cote("a_influence"), cote("influence_par")));
    corps.appendChild(s);
  } else if (t.artist_mbid && inf) rien.push("influences (aucune dans Wikidata)");

  // La traversée : aller de ce morceau vers un autre artiste, par petits pas.
  corps.appendChild(traversee(t, m.artiste));

  if (rien.length) {
    const n = document.createElement("p");
    n.className = "parcours-autour__note";
    n.textContent = `Pas encore de données pour : ${rien.join(" ; ")}.`;
    autourEl.appendChild(n);
  }
}

/* ---- Pochette : elle se peint pendant le morceau, puis se défait ----
 *
 * 22 déc. 2026 : « une véritable construction ou destruction de la pochette,
 * avec un style visuel marqué ». La pochette est réduite à six couleurs
 * (k-moyennes sur un échantillon) puis repeinte touche par touche, des
 * grands aplats aux détails : chaque touche prend la couleur de la palette la
 * plus proche de la pochette à cet endroit, et suit les contours (orientée
 * perpendiculairement au gradient de luminance), cernée d'un trait plus
 * sombre — un rendu de papier découpé plutôt qu'une photo. La peinture
 * avance avec la lecture (finie aux trois cinquièmes du morceau, au plus
 * 75 s) ; dans les dernières secondes, la toile se défait en carreaux qui se
 * détachent au tempo et tombent. Passer au morceau suivant fait voler en
 * éclats ce qui reste, par-dessus la nouvelle toile. Sans mouvement : la
 * toile finie, d'un coup, et pas d'éclats.
 */

const TOUCHES = 2400;
const CARREAUX = 12;

function graineDe(id) {
  let graine = (id * 2246822519) >>> 0 || 1;
  return () => {
    graine ^= graine << 13; graine >>>= 0;
    graine ^= graine >>> 17;
    graine ^= graine << 5; graine >>>= 0;
    return graine / 4294967296;
  };
}

function echantillonner(img) {
  const n = 96;
  const c = document.createElement("canvas");
  c.width = n;
  c.height = n;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data;
  const lum = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) lum[k] = 0.299 * d[4 * k] + 0.587 * d[4 * k + 1] + 0.114 * d[4 * k + 2];
  return { n, d, lum };
}

function pixel(e, u, v) {
  const x = Math.max(0, Math.min(e.n - 1, Math.floor(u * e.n)));
  const y = Math.max(0, Math.min(e.n - 1, Math.floor(v * e.n)));
  const k = (y * e.n + x) * 4;
  return [e.d[k], e.d[k + 1], e.d[k + 2]];
}

/// Le gradient de luminance (Sobel) en (u, v) : direction et force.
function gradient(e, u, v) {
  const n = e.n;
  const x = Math.max(1, Math.min(n - 2, Math.floor(u * n)));
  const y = Math.max(1, Math.min(n - 2, Math.floor(v * n)));
  const L = (i, j) => e.lum[(y + j) * n + (x + i)];
  const gx = L(1, -1) + 2 * L(1, 0) + L(1, 1) - L(-1, -1) - 2 * L(-1, 0) - L(-1, 1);
  const gy = L(-1, 1) + 2 * L(0, 1) + L(1, 1) - L(-1, -1) - 2 * L(0, -1) - L(1, -1);
  return { a: Math.atan2(gy, gx), f: Math.hypot(gx, gy) / 1020 };
}

/// Six couleurs pour toute la pochette (k-moyennes, graine fixe).
function palette(e, al) {
  const px = [];
  for (let k = 0; k < e.n * e.n; k += 3) px.push([e.d[4 * k], e.d[4 * k + 1], e.d[4 * k + 2]]);
  let centres = Array.from({ length: 6 }, () => px[Math.floor(al() * px.length)].slice());
  for (let it = 0; it < 8; it++) {
    const s = centres.map(() => [0, 0, 0, 0]);
    for (const p of px) {
      const k = plusProche(centres, p);
      s[k][0] += p[0]; s[k][1] += p[1]; s[k][2] += p[2]; s[k][3]++;
    }
    centres = s.map((x, k) => (x[3] ? [x[0] / x[3], x[1] / x[3], x[2] / x[3]] : centres[k]));
  }
  // Un peu plus saturées : le style se voit.
  return centres.map(([r, g, b]) => {
    const m = (r + g + b) / 3;
    return [r, g, b].map((v) => Math.round(borne(m + (v - m) * 1.35, 0, 255)));
  });
}

function plusProche(centres, p) {
  let k0 = 0, d0 = Infinity;
  centres.forEach((c, k) => {
    const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2;
    if (d < d0) { d0 = d; k0 = k; }
  });
  return k0;
}

/// Les touches, des grandes aux petites ; tirées une fois par morceau.
function planTouches(e, pal, al) {
  const t = [];
  const phase = al() * 6.28;
  for (let k = 0; k < TOUCHES; k++) {
    const f = k / TOUCHES;
    const u = al(), v = al();
    const gr = gradient(e, u, v);
    // Les détails (fin de la liste) vont là où il y a des contours.
    if (f > 0.55 && gr.f < 0.05 && al() < 0.7) { k--; continue; }
    const larg = 0.16 * Math.pow(1 - f, 1.6) + 0.008;
    const coul = pal[plusProche(pal, pixel(e, u, v))];
    // Le long des contours ; dans les aplats, un champ de flux propre à la
    // pochette, pour que les touches aient une direction.
    const flux = Math.sin(u * 5.3 + phase) * 1.4 + Math.cos(v * 4.1 - phase) * 1.4;
    const poids = borne(gr.f * 6);
    t.push({
      u, v, larg, long: larg * (1.6 + 1.6 * al()),
      a: poids * (gr.a + Math.PI / 2) + (1 - poids) * flux + (al() - 0.5) * 0.35,
      coul, sombre: coul.map((x) => Math.round(x * 0.55)),
    });
  }
  return t;
}

function peindre(gt, S, touches, de, a) {
  gt.lineCap = "round";
  for (let k = de; k < a; k++) {
    const t = touches[k];
    const x = t.u * S, y = t.v * S, dx = Math.cos(t.a) * t.long * S / 2, dy = Math.sin(t.a) * t.long * S / 2;
    gt.beginPath();
    gt.moveTo(x - dx, y - dy);
    gt.lineTo(x + dx, y + dy);
    gt.strokeStyle = `rgba(${t.sombre},0.55)`;
    gt.lineWidth = t.larg * S + 2;
    gt.stroke();
    gt.strokeStyle = `rgb(${t.coul})`;
    gt.lineWidth = t.larg * S;
    gt.stroke();
  }
}

/// Une nouvelle toile pour le morceau `m`, et les éclats de l'ancienne.
function nouvelleToile(m, img, S, W, H, c) {
  const P = parcours;
  const ancienne = P.toile;
  if (ancienne && !reduit.matches && ancienne.S) {
    // Ce qui reste de l'ancienne vole en éclats.
    const n = CARREAUX, s = ancienne.S / n;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      if (ancienne.partis.has(j * n + i)) continue;
      P.eclats.push(eclat(ancienne, i, j, s, (Math.random() - 0.5) * 420, -120 - Math.random() * 260));
    }
  }
  const dpr = window.devicePixelRatio || 1;
  const al = graineDe(m.t.id);
  const e = echantillonner(img);
  const pal = palette(e, al);
  const toile = document.createElement("canvas");
  toile.width = toile.height = Math.round(S * dpr);
  const gt = toile.getContext("2d");
  gt.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Le fond de la toile : la couleur la plus sombre de la palette.
  const fond = pal.slice().sort((a, b) => a[0] + a[1] + a[2] - b[0] - b[1] - b[2])[0];
  gt.fillStyle = `rgb(${fond})`;
  gt.fillRect(0, 0, S, S);
  P.toile = {
    path: m.t.path, S, x0: (W - S) / 2, y0: (H - 24 - S) / 2, canvas: toile, peintes: 0,
    touches: planTouches(e, pal, al), partis: new Set(), pal, al,
    ordre: Array.from({ length: CARREAUX * CARREAUX }, (_, k) => k).sort(() => al() - 0.5),
  };
  P.fondPochette = fondFlou(img, W, H, c);
}

function eclat(toile, i, j, s, vx, vy) {
  const dpr = window.devicePixelRatio || 1;
  const morceau = document.createElement("canvas");
  morceau.width = morceau.height = Math.ceil(s * dpr);
  morceau.getContext("2d").drawImage(toile.canvas, i * s * dpr, j * s * dpr, s * dpr, s * dpr, 0, 0, s * dpr, s * dpr);
  return {
    c: morceau, s, x: toile.x0 + i * s, y: toile.y0 + j * s, vx, vy,
    r: 0, vr: (Math.random() - 0.5) * 6, vie: 0,
  };
}

function pochetteArt(g, W, H, ms, ou, c, t) {
  const m = ms[ou.rang];
  if (!m) return;
  const img = image(m.t.path);
  const S = Math.round(Math.max(80, Math.min(W * 0.5, H - 110, 520)));
  const P = parcours;
  if (!img) {
    const x0 = (W - S) / 2, y0 = (H - 24 - S) / 2;
    vignette(g, m.t.path, m.artiste, x0, y0, S, 12, couleurFamille(m.p, c.teintes, c.accent), c);
    legende(g, H, c, "pas de pochette pour ce morceau");
    return;
  }
  const cle = `${m.t.path}:${W}x${H}:${document.documentElement.dataset.theme ?? ""}`;
  if (P.toilePour !== cle) {
    // Un simple redimensionnement : pas d'éclats, on repeint où l'on en était.
    const memeMorceau = P.toile?.path === m.t.path;
    if (memeMorceau) P.toile = null;
    P.toilePour = cle;
    nouvelleToile(m, img, S, W, H, c);
  }
  const T = P.toile;
  const dt = P.tPrec == null ? 1 / 60 : borne(t - P.tPrec, 0, 0.05);
  P.tPrec = t;

  // Construction : la part des touches suit la lecture.
  const construction = Math.min(m.duree * 0.6, 75);
  const f = reduit.matches ? 1 : borne(ou.dans / construction);
  const voulu = Math.round(T.touches.length * (1 - Math.pow(1 - f, 1.4)));
  if (voulu > T.peintes) {
    // Au plus 160 touches par image : la toile se rattrape vite, sans à-coup.
    const a = Math.min(voulu, T.peintes + 160);
    peindre(T.canvas.getContext("2d"), S, T.touches, T.peintes, a);
    T.peintes = a;
  }

  // Destruction : les derniers instants, les carreaux partent au tempo.
  const fin = Math.min(12, m.duree * 0.15);
  const reste = m.duree - ou.dans;
  if (!reduit.matches && reste < fin && T.peintes >= T.touches.length) {
    const temps = 60 / (m.p?.bpm || 100);
    const battu = Math.floor((fin - reste) / temps);
    const totalBattus = Math.max(1, Math.floor(fin / temps));
    const voulus = Math.round(T.ordre.length * Math.min(1, (battu + 1) / totalBattus));
    const s = S / CARREAUX;
    while (T.partis.size < voulus) {
      const k = T.ordre[T.partis.size];
      const i = k % CARREAUX, j = Math.floor(k / CARREAUX);
      P.eclats.push(eclat(T, i, j, s, (T.al() - 0.5) * 60, -20 - 40 * T.al()));
      T.partis.add(k);
      T.canvas.getContext("2d").clearRect(i * s, j * s, s, s);
    }
  }

  g.drawImage(P.fondPochette, 0, 0, W, H);
  // La toile, sur une ombre colorée qui bat au tempo.
  const [r, gg, b] = T.pal[0];
  if (!T.partis.size) {
    g.save();
    g.shadowColor = `rgba(${r},${gg},${b},0.55)`;
    g.shadowBlur = 24 + 12 * pouls(t, m.p?.bpm);
    g.fillStyle = alpha(c.panel, 0.35);
    g.fillRect(T.x0, T.y0, S, S);
    g.restore();
  }
  g.drawImage(T.canvas, T.x0, T.y0, S, S);

  // Les éclats : ils tombent en tournant et s'effacent.
  P.eclats = P.eclats.filter((e) => {
    e.vie += dt;
    e.vy += 520 * dt;
    e.x += e.vx * dt;
    e.y += e.vy * dt;
    e.r += e.vr * dt;
    g.save();
    g.globalAlpha = borne(1 - e.vie / 2.5);
    g.translate(e.x + e.s / 2, e.y + e.s / 2);
    g.rotate(e.r);
    g.drawImage(e.c, -e.s / 2, -e.s / 2, e.s, e.s);
    g.restore();
    return e.vie < 2.5 && e.y < H + 40;
  });

  // La palette, en six pastilles sous la toile.
  T.pal.forEach((p, k) => {
    g.fillStyle = `rgb(${p})`;
    g.beginPath();
    g.arc(W / 2 + (k - 2.5) * 18, T.y0 + S + 16, 6, 0, 2 * Math.PI);
    g.fill();
  });
  const fam = nomFamille(m.p);
  const etat = T.partis.size ? "elle se défait au tempo"
    : T.peintes < T.touches.length ? `elle se peint pendant l'écoute (${Math.round((100 * T.peintes) / T.touches.length)} %)`
      : "peinte — elle se défera dans les dernières secondes";
  legende(g, H, c, `${fam ? `${fam} · ` : ""}la pochette en six couleurs, touche après touche : ${etat}`, true);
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
  gf.fillStyle = alpha(c.panel, 0.55);
  gf.fillRect(0, 0, W, H);
  return f;
}

function vide(g, W, H, c, texte) {
  g.fillStyle = c.mut;
  g.font = `13px ${POLICE}`;
  g.textAlign = "center";
  g.fillText(texte, W / 2, H / 2);
  g.textAlign = "left";
}

/* ------------------------------------------------------------ boucle */

function dessinerParcours(t) {
  const c = couleurs();
  const ms = morceaux();
  // Artistes et Autour sont des pages (DOM), les autres des dessins.
  const page = ms.length > 0 && ["artistes", "autour"].includes(parcours.affichage) ? parcours.affichage : null;
  cv.hidden = !!page;
  mur.hidden = page !== "artistes";
  autourEl.hidden = page !== "autour";
  if (page) {
    const ou = ouEnEst(ms);
    if (page === "artistes") artistes(ms, ou, c);
    else autour(ms, ou);
    majLegende(ms, ou);
    return;
  }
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
  if (!ms.length) {
    vide(g, r.width, r.height, c, "Rien en cours. Lance une playlist ou un album : son parcours s'affiche ici.");
    majLegende(null, null);
    return;
  }
  const ou = ouEnEst(ms);
  if (parcours.affichage === "courbe") courbe(g, r.width, r.height, ms, ou, c, t);
  else if (parcours.affichage === "constellation") constellation(g, r.width, r.height, ms, ou, c, t);
  else pochetteArt(g, r.width, r.height, ms, ou, c, t);
  majLegende(ms, ou);
}

let legendePour = "";
function majLegende(ms, ou) {
  const cle = ms ? `${ou.rang}:${ms.length}:${fileAttente.pistes[ou.rang + 1]?.path ?? ""}` : "";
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

/// `garder` : mémoriser le choix (un geste) ; pas quand c'est le lancement
/// d'un album qui ouvre « Autour ».
function choisirAffichage(a, garder = true) {
  parcours.affichage = a;
  if (garder) localStorage.setItem(CLE_AFFICHAGE, a);
  document.querySelectorAll("[data-parcours]").forEach((b) => {
    const actif = b.dataset.parcours === a;
    b.classList.toggle("segment--actif", actif);
    b.setAttribute("aria-pressed", String(actif));
  });
  $("parcours-outils").hidden = a !== "courbe";
  cv.style.cursor = a === "courbe" ? "crosshair" : a === "constellation" ? "grab" : "default";
  parcours.survol = null;
  parcours.survolCourbe = null;
  lancer();
}
document.querySelectorAll("[data-parcours]").forEach((b) =>
  b.addEventListener("click", () => choisirAffichage(b.dataset.parcours)),
);
document.querySelectorAll("[data-forme]").forEach((b) =>
  b.addEventListener("click", () => {
    if (b.dataset.forme === "effacer") {
      parcours.cible = null;
      lancer();
    } else choisirForme(b.dataset.forme);
  }),
);
choisirAffichage(parcours.affichage);

function pointCanevas(e) {
  const r = cv.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

/// Courbe : le morceau dont la durée couvre l'abscisse `x` (la colonne).
function pointCourbeSous(x, y) {
  const P = parcours.planCourbe;
  if (!P || y < P.haut - 10 || y > P.bas + 46) return null;
  const ms = morceaux();
  const i = P.debuts.findIndex((d, k) => x >= P.X(d) && x < P.X(d + ms[k].duree));
  return i < 0 ? null : i;
}

// Courbe : on dessine en glissant ; un clic (sans glisser) lit le morceau.
let dessin = null;
cv.addEventListener("pointerdown", (e) => {
  if (parcours.affichage !== "courbe" || e.button !== 0 || !parcours.planCourbe) return;
  const [x, y] = pointCanevas(e);
  const P = parcours.planCourbe;
  dessin = { x, y, bouge: false };
  parcours.trace = [{ u: P.U(x), e: P.E(y) }];
  cv.setPointerCapture(e.pointerId);
});
cv.addEventListener("pointermove", (e) => {
  if (parcours.affichage !== "courbe") return;
  const [x, y] = pointCanevas(e);
  if (!dessin) {
    const i = pointCourbeSous(x, y);
    if (i !== parcours.survolCourbe) {
      parcours.survolCourbe = i;
      lancer();
    }
    return;
  }
  const P = parcours.planCourbe;
  if (Math.hypot(x - dessin.x, y - dessin.y) > 6) dessin.bouge = true;
  const u = P.U(x);
  // Une cible est une fonction du temps : revenir en arrière efface.
  while (parcours.trace.length && parcours.trace[parcours.trace.length - 1].u >= u) parcours.trace.pop();
  parcours.trace.push({ u, e: P.E(y) });
  lancer();
});
const finDessin = async (e, annule = false) => {
  if (!dessin) return;
  const d = dessin;
  dessin = null;
  const trace = parcours.trace;
  parcours.trace = null;
  if (annule) return lancer();
  if (!d.bouge) {
    const [x, y] = pointCanevas(e);
    const i = pointCourbeSous(x, y);
    if (i != null) await lireRang(i);
    return lancer();
  }
  if (trace.length > 2) {
    parcours.cible = trace;
    await suivreCible();
  }
  lancer();
};
cv.addEventListener("pointerup", (e) => finDessin(e).catch((err) => remonter(err, "parcours : courbe")));
cv.addEventListener("pointercancel", (e) => finDessin(e, true));
cv.addEventListener("pointerleave", () => {
  if (parcours.affichage === "courbe" && parcours.survolCourbe != null && !dessin) {
    parcours.survolCourbe = null;
    lancer();
  }
});

// Constellation : la molette (ou le pincement du trackpad) zoome autour du
// curseur, glisser déplace, double-clic revient au cadrage sur la route ; un
// clic sur une étape la lit, sur un voisin en fait un détour.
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
  glisse = { x: e.clientX, y: e.clientY, cx: parcours.vue.cx, cy: parcours.vue.cy, bouge: false };
  cv.setPointerCapture(e.pointerId);
});
cv.addEventListener("pointermove", (e) => {
  if (parcours.affichage !== "constellation") return;
  if (!glisse) {
    const [x, y] = pointCanevas(e);
    const k = cibleSous(x, y);
    const avant = parcours.survol;
    parcours.survol = k;
    cv.style.cursor = k ? "pointer" : "grab";
    if (k?.p !== avant?.p || k?.i !== avant?.i) lancer();
    return;
  }
  if (!parcours.vue) return;
  const v = parcours.vue;
  if (Math.abs(e.clientX - glisse.x) + Math.abs(e.clientY - glisse.y) > 3) {
    glisse.bouge = true;
    parcours.vueAuto = false;
    parcours.survol = null;
    cv.style.cursor = "grabbing";
  }
  if (!glisse.bouge) return;
  v.cx = glisse.cx - (e.clientX - glisse.x) / v.sc;
  v.cy = glisse.cy - (e.clientY - glisse.y) / v.sc;
  lancer();
});
const lacher = async (e) => {
  if (!glisse) return;
  const g = glisse;
  glisse = null;
  if (parcours.affichage !== "constellation") return;
  cv.style.cursor = "grab";
  if (g.bouge || !e) return;
  const [x, y] = pointCanevas(e);
  const k = cibleSous(x, y);
  if (k?.type === "etape") await lireRang(k.i);
  else if (k?.type === "voisin") {
    await inserer(pisteDe(k.p));
    parcours.voisinsPour = "";
    parcours.survol = null;
    signaler(`« ${txt(k.p.title, "(sans titre)")} » passera juste après ce morceau`);
  }
};
cv.addEventListener("pointerup", (e) => lacher(e).catch((err) => remonter(err, "parcours : constellation")));
cv.addEventListener("pointercancel", () => lacher(null));
cv.addEventListener("pointerleave", () => {
  if (parcours.affichage === "constellation" && parcours.survol && !glisse) {
    parcours.survol = null;
    lancer();
  }
});
cv.addEventListener("dblclick", () => {
  if (parcours.affichage !== "constellation") return;
  parcours.vueAuto = true;
  lancer();
});

/// Ouvre le Parcours au centre d'Écouter. `depuis` : `true` pour garder la
/// vue d'où l'on vient comme retour (ouverture automatique au lancement d'une
/// playlist ou d'un album), `false` depuis le rail (vue de premier niveau).
/// `affichage` : en imposer un (« autour » quand on lance un album).
async function ouvrirParcours(depuis = false, affichage = null) {
  if (navigation.mode !== "ecoute") return;
  if (affichage && AFFICHAGES.includes(affichage)) choisirAffichage(affichage, false);
  else if (depuis) {
    const m = localStorage.getItem(CLE_AFFICHAGE);
    if (AFFICHAGES.includes(m) && m !== parcours.affichage) choisirAffichage(m, false);
  }
  const retour = depuis && vue.quoi !== "parcours" && vue.quoi
    ? { quoi: vue.quoi, titre: vue.titre, lignes: vue.lignes, scroll: scrollActuel(), retour: vue.retour }
    : depuis && vue.quoi === "parcours" ? vue.retour : null;
  poser("parcours", "Parcours", fileAttente.pistes, retour);
  await chargerDonnees();
  lancer();
}

export { ouvrirParcours };
