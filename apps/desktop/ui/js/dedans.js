// « Dedans » : comment le morceau en cours est construit (24 déc. 2026).
//
// Un affichage du Parcours (`parcours.js`). La courbe d'énergie qu'il remplace
// comparait les morceaux entre eux, et ne disait rien d'un album calme ; sa
// première version (arcs, lettres, réseau de notes) était juste mais peu
// claire. Ici, une seule image : un jardin qui pousse avec la musique.
//  - De gauche à droite, le temps du morceau ; la lune (le soleil en thème
//    clair) avance avec la tête de lecture. Une tige est haute où c'est fort.
//  - Une musique qui revient fleurit, toujours de la même fleur ; un passage
//    entendu une seule fois reste de l'herbe. Quand une fleur revient, toutes
//    ses semblables s'éclairent et des lucioles vont de la première à elle.
//  - Les étoiles brillent avec les notes qui sonnent (un douzième du ciel
//    chacune). L'accord n'est dit qu'au survol.
//  - Une phrase à la fois : trop expliquer gâche l'écoute.
// Clic : aller à ce passage. « Réentendre la première fois » joue le premier
// passage semblable, puis revient à celui-ci.
//
// Tout est calculé d'avance par le moteur (`forme_lecture`, `forme.rs`), lu à
// la tête de lecture : rien n'écoute le son. Passages et accords sont des
// estimations.
//
// Hors de la chaîne d'exécution (`main.js`) : ce module déclare, et ne dessine
// qu'à l'appel de `dedans` par la boucle du Parcours.
import { $, fileAttente, invoke, remonter } from "./socle.js";
import { lecture, transport } from "./etat-lecture.js";
import { deplacerLecture } from "./etabli-stems.js";

const NOTES = ["Do", "Do♯", "Ré", "Mi♭", "Mi", "Fa", "Fa♯", "Sol", "La♭", "La", "Si♭", "Si"];
const POLICE = "system-ui, sans-serif";
const M = 18; // marge du jardin, à gauche et à droite
const EXTRAIT_S = 8; // durée de chaque extrait comparé
const TOUR = 2 * Math.PI;

const cv = $("dedans-jardin");
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

const etat = {
  chemin: null, // le morceau dont on tient (ou attend) la forme
  forme: null,
  passages: [], // ceux de `forme`, décrits par `decrire`
  attente: "", // ce qu'on dit tant qu'il n'y a pas de forme à dessiner
  jeton: 0,
  plantes: null, // { taille, liste } : semées une fois par taille de fenêtre
  survol: null, // abscisse de la souris
  compare: null, // { de, a, duree, retour, sautA } ; `sautA` : quand on y est allé, Infinity en route
  cle: "",
};

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const borne = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const entre = (a, b, u) => a + (b - a) * u;
const doux = (x) => borne(x) ** 2 * (3 - 2 * borne(x));
/// Un hasard stable : la même graine sème toujours la même plante.
const alea = (a, b = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/* ------------------------------------------------------------ données */

async function charger(chemin) {
  const jeton = ++etat.jeton;
  Object.assign(etat, {
    chemin, forme: null, passages: [], plantes: null, survol: null, compare: null, cle: "",
    attente: "Recherche des passages du morceau…",
  });
  let forme = null;
  try {
    forme = await invoke("forme_lecture", { path: chemin });
  } catch (e) {
    remonter(e, "dedans : forme_lecture");
    if (jeton === etat.jeton) etat.attente = "Ce morceau n'a pas pu être analysé.";
    return;
  }
  if (jeton !== etat.jeton) return;
  if (!forme?.passages?.length) {
    etat.attente = "Pas de forme à montrer : morceau trop court, trop long ou muet.";
    return;
  }
  etat.forme = forme;
  etat.passages = decrire(forme);
}

/// Les passages, chacun avec ses semblables et sa plante. `fleur` : le rang de
/// son espèce parmi les musiques qui reviennent, -1 si on ne l'entend qu'une
/// fois ; `herbe` : son feuillage, pour que deux passages uniques qui se
/// suivent se distinguent.
function decrire(forme) {
  const semblables = (p) => forme.passages.filter((x) => x.famille === p.famille);
  const reviennent = [...new Set(forme.passages.filter((p) => semblables(p).length > 1).map((p) => p.famille))];
  return forme.passages.map((p, i) => {
    const memes = semblables(p);
    const v = forme.energie.slice(Math.floor(p.debut_s * 2), Math.max(1, Math.ceil(p.fin_s * 2)));
    return {
      ...p, i, n: memes.indexOf(p), total: memes.length, fleur: reviennent.indexOf(p.famille), herbe: i % 3,
      volume: v.reduce((x, y) => x + y, 0) / Math.max(1, v.length),
    };
  });
}

/// Où en est la lecture, en secondes, extrapolé depuis le dernier relevé (du
/// lecteur, ou des pistes séparées quand ce sont elles qui jouent).
function position() {
  const l = lecture.stems.charges ? lecture.stems : lecture;
  const joue = transport.veutJouer && l.lueA !== undefined;
  const ms = (l.positionMs ?? 0) + (joue ? Math.max(0, performance.now() - l.lueA) : 0);
  return Math.min(ms / 1000, etat.forme?.duree_s ?? Infinity);
}

/// Va à `s` secondes. La position est notée sans attendre le sondage : le
/// jardin répond au clic.
async function aller(s) {
  const duree = fileAttente.pistes.find((x) => x.path === etat.chemin)?.duration_ms;
  if (!duree) return;
  await deplacerLecture((s * 1000) / duree);
  const l = lecture.stems.charges ? lecture.stems : lecture;
  l.positionMs = s * 1000;
  l.lueA = performance.now();
}

const passageA = (t) => etat.passages.find((x) => t < x.fin_s) ?? etat.passages.at(-1);
const premier = (p) => etat.passages.find((x) => x.famille === p.famille);
const accordA = (t) => etat.forme.accords.findLast((a) => a.debut_s <= t) ?? etat.forme.accords[0];

/* ------------------------------------------------------------ comparer */

/// Fait entendre le début du premier passage semblable, puis celui de `a`.
async function comparer(a) {
  const de = premier(a), long = (p) => p.fin_s - p.debut_s;
  etat.compare = { de, a, duree: Math.min(EXTRAIT_S, long(de), long(a)), retour: false, sautA: Infinity };
  await aller(de.debut_s);
  if (etat.compare) etat.compare.sautA = performance.now();
}

/// Passe du premier extrait au second, puis laisse la lecture continuer. Un
/// saut fait ailleurs (barre de lecture, touches) met fin à la comparaison.
function suivreComparaison(t) {
  const c = etat.compare;
  // Un sondage parti avant le saut peut encore rapporter l'ancienne position.
  if (!c || !(performance.now() - c.sautA > 800)) return;
  const d = (c.retour ? c.a : c.de).debut_s;
  if (t < d - 1.5 || t > d + c.duree + 1.5) etat.compare = null;
  else if (t >= d + c.duree) {
    if (c.retour) etat.compare = null;
    else {
      c.retour = true;
      c.sautA = Infinity;
      aller(c.a.debut_s)
        .catch((e) => {
          etat.compare = null;
          remonter(e, "dedans : comparer");
        })
        .finally(() => { c.sautA = performance.now(); });
    }
  }
}

/* ------------------------------------------------------------ jardin */

/// Le jardin de nuit, et le même au petit matin pour le thème clair.
const NUIT = {
  ciel: ["#10202E", "#23414A", "#4E6A5C"], collines: ["#1E3A40", "#1B3435", "#182C2A"],
  sol: ["#14231C", "#0A1310"], astre: "#FFF3D6", halo: "255, 240, 205", etoile: "255, 246, 224",
  tige: 0.6, graine: 0.38, epi: "oklch(0.8 0.05 110)", clair: 0, texte: "#F4EEDF", fond: "rgb(8 16 16 / .72)",
};
const JOUR = {
  ciel: ["#BFD9DC", "#DDE8DA", "#F7E9CB"], collines: ["#B9CFC0", "#A3C0A8", "#8DB091"],
  sol: ["#6F9470", "#547A5B"], astre: "#FFF9E6", halo: "255, 250, 225", etoile: "255, 255, 255",
  tige: 0.45, graine: 0.4, epi: "oklch(0.55 0.08 80)", clair: 0.1, texte: "#1C2B24", fond: "rgb(255 253 246 / .8)",
};

/// Les espèces : teinte (clarté, chroma, angle), pétales, largeur d'un pétale.
const FLEURS = [
  [0.8, 0.15, 62, 13, 0.17], [0.74, 0.16, 5, 5, 0.52], [0.8, 0.11, 300, 6, 0.3],
  [0.88, 0.13, 100, 8, 0.24], [0.78, 0.11, 225, 5, 0.42], [0.76, 0.16, 35, 4, 0.5],
];
const espece = (k) => FLEURS[k % FLEURS.length];

function toile() {
  const r = cv.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return null;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.globalAlpha = 1;
  return [g, r.width, r.height];
}

function halo(g, x, y, r, teintes) {
  const d = g.createRadialGradient(x, y, 0, x, y, r);
  teintes.forEach(([u, c]) => d.addColorStop(u, c));
  g.fillStyle = d;
  g.beginPath();
  g.arc(x, y, r, 0, TOUR);
  g.fill();
}

const point = (g, x, y, r) => {
  g.beginPath();
  g.arc(x, y, r, 0, TOUR);
  g.fill();
};

/// Le volume à l'instant `s`, 0 à 1 (1 : le plus fort du morceau).
function volume(s) {
  const { energie } = etat.forme;
  etat.forme.fort ??= Math.max(1, ...energie);
  const i = borne(s * 2, 0, energie.length - 1), k = Math.floor(i);
  return entre(energie[k], energie[k + 1] ?? energie[k], i - k) / etat.forme.fort;
}

/// Sème : une plante tous les quelques pixels, haute où la musique est forte.
function semer(W, H) {
  const taille = `${W}x${H}`;
  if (etat.plantes?.taille === taille) return etat.plantes.liste;
  const liste = [], pas = borne(W / 125, 6, 11);
  for (let x = M + 2, i = 0; x < W - M; x += pas, i++) {
    const px = x + (alea(i, 1) - 0.5) * pas * 0.9;
    const t = borne((px - M) / (W - 2 * M)) * etat.forme.duree_s;
    const p = passageA(t);
    const fleurit = p.fleur >= 0 && i % 3 !== 1;
    const part = fleurit ? 0.85 + 0.4 * alea(i, 2) : 0.55 + 0.5 * alea(i, 2);
    liste.push({ x: px, t, p, i, fleurit, h: H * (0.05 + 0.36 * volume(t)) * part, loin: alea(i, 5) });
  }
  liste.sort((a, b) => b.loin - a.loin);
  etat.plantes = { taille, liste };
  return liste;
}

function dessinerCiel(g, W, H, sol, x, t, c, h) {
  const d = g.createLinearGradient(0, 0, 0, sol);
  c.ciel.forEach((q, i) => d.addColorStop(i / 2, q));
  g.fillStyle = d;
  g.fillRect(0, 0, W, sol + 1);
  // Les étoiles : chacune a sa note, et brille quand elle sonne.
  const { notes } = etat.forme;
  const k = borne(Math.floor(t * 2), 0, notes.length / 12 - 1) * 12;
  for (let i = 0; i < 84; i++) {
    const ex = alea(i, 21) * W, ey = alea(i, 22) * H * 0.55;
    if (ex < 250 && ey < 170) continue; // la phrase est là
    const v = (notes[k + (i % 12)] ?? 0) / 255;
    const scintille = reduit.matches ? 1 : 0.8 + 0.2 * Math.sin(h / 700 + i * 2.4);
    g.fillStyle = `rgba(${c.etoile}, ${(0.16 + 0.74 * v) * scintille})`;
    point(g, ex, ey, 0.7 + 1.3 * v * (0.5 + alea(i, 23)));
  }
  const y = H * (0.42 - 0.14 * Math.sin((Math.PI * t) / etat.forme.duree_s));
  halo(g, x, y, H * 0.6, [[0, `rgba(${c.halo}, ${0.34 + 0.25 * volume(t)})`], [0.25, `rgba(${c.halo}, .12)`], [1, `rgba(${c.halo}, 0)`]]);
  g.fillStyle = c.astre;
  point(g, x, y, Math.max(9, H * 0.022));
  c.collines.forEach((q, n) => {
    g.fillStyle = q;
    g.beginPath();
    g.moveTo(0, sol + 1);
    for (let u = 0; u <= W + 14; u += 14) {
      g.lineTo(u, sol - H * (0.2 - 0.055 * n) * (0.45 + 0.3 * Math.sin((u / W) * 7 + n * 2.1) + 0.18 * Math.sin((u / W) * 17 + n * 5)));
    }
    g.lineTo(W + 14, sol + 1);
    g.fill();
  });
  const s = g.createLinearGradient(0, sol, 0, H);
  s.addColorStop(0, c.sol[0]);
  s.addColorStop(1, c.sol[1]);
  g.fillStyle = s;
  g.fillRect(0, sol, W, H - sol);
}

/// Une fleur ouverte à `o` (0 à 1) ; `vif` : la musique qu'on entend est la sienne.
function dessinerFleur(g, x, y, r, k, o, vif, c) {
  const [l, chroma, teinte, petales, large] = espece(k);
  const clarte = l - c.clair;
  g.save();
  g.translate(x, y);
  if (vif) {
    g.globalAlpha = 0.5;
    halo(g, 0, 0, r * 3, [[0, `oklch(${l} ${chroma} ${teinte} / .8)`], [1, `oklch(${l} ${chroma} ${teinte} / 0)`]]);
  }
  g.globalAlpha = vif ? 1 : 0.78;
  const L = r * o, B = r * large * (0.4 + 0.6 * o);
  g.rotate(k);
  for (let i = 0; i < petales; i++) {
    g.fillStyle = `oklch(${clarte - (i % 2) * 0.06} ${chroma} ${teinte})`;
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(L * 0.35, -B * 1.25, L * 0.95, -B, L, 0);
    g.bezierCurveTo(L * 0.95, B, L * 0.35, B * 1.25, 0, 0);
    g.fill();
    g.rotate(TOUR / petales);
  }
  g.fillStyle = `oklch(.42 .09 ${teinte + 30})`;
  point(g, 0, 0, r * 0.2 * o);
  g.restore();
}

/// La tête d'une herbe : épi, aigrette ou roseau.
function dessinerHerbe(g, x, y, genre, i, c) {
  g.globalAlpha = 0.7;
  g.fillStyle = g.strokeStyle = c.epi;
  if (genre === 0) {
    for (let j = 0; j < 6; j++) {
      const cote = j % 2 ? 1 : -1;
      g.beginPath();
      g.ellipse(x + cote * 2.4, y + j * 3.4, 1.4, 2.6, cote * 0.5, 0, TOUR);
      g.fill();
    }
  } else if (genre === 1) {
    g.lineWidth = 0.8;
    g.beginPath();
    for (let j = 0; j < 11; j++) {
      const a = (j * TOUR) / 11 + i, r = 6.5;
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    g.stroke();
    for (let j = 0; j < 11; j++) point(g, x + Math.cos((j * TOUR) / 11 + i) * 6.5, y + Math.sin((j * TOUR) / 11 + i) * 6.5, 1);
  } else {
    g.beginPath();
    g.ellipse(x, y + 5, 2.3, 8, 0, 0, TOUR);
    g.fill();
  }
}

function dessinerPlante(g, H, sol, b, t, ici, c, h) {
  const pousse = doux((t - b.t) / 2.6 + 0.08);
  const vif = b.p.famille === ici.famille && pousse > 0;
  const y0 = sol + (1 - b.loin) * H * 0.085;
  const haut = b.h * (0.16 + 0.84 * pousse);
  const vent = reduit.matches ? 0 : Math.sin(h / 1500 + b.x / 90) * 0.05 + (vif ? Math.sin(h / 420 + b.i) * 0.075 * volume(t) : 0);
  const x = b.x + Math.sin(vent + (alea(b.i, 3) - 0.5) * 0.35) * haut, y = y0 - haut;
  const vert = b.fleurit ? 145 : 150 + b.p.herbe * 14;
  const l = pousse ? c.tige - 0.12 * b.loin + (vif ? 0.06 : 0) : c.graine;

  g.lineCap = "round";
  g.globalAlpha = pousse ? 1 : 0.5;
  g.strokeStyle = `oklch(${l} .07 ${vert})`;
  g.lineWidth = b.fleurit ? 1.8 : 1.5;
  g.beginPath();
  g.moveTo(b.x, y0);
  g.quadraticCurveTo(b.x, y0 - haut * 0.6, x, y);
  g.stroke();
  if (!pousse) {
    // Ce qui n'est pas encore venu : un bouton de la couleur qu'il prendra.
    if (b.fleurit) {
      g.globalAlpha = 0.65;
      g.fillStyle = `oklch(.6 .09 ${espece(b.p.fleur)[2]})`;
      g.beginPath();
      g.ellipse(x, y, 2.1, 3.4, 0, 0, TOUR);
      g.fill();
    }
    return;
  }
  const feuilles = haut > 26 ? (b.fleurit ? 2 : [3, 2, 0][b.p.herbe]) : 0;
  g.fillStyle = `oklch(${l - 0.04} .07 ${vert})`;
  for (let j = 1; j <= feuilles; j++) {
    const u = j / (feuilles + 1.2), fx = entre(b.x, x, u * u), fy = y0 - haut * u;
    const L = (8 + haut * 0.09) * (j % 2 ? 1 : -1), A = Math.abs(L);
    g.beginPath();
    g.moveTo(fx, fy);
    g.quadraticCurveTo(fx + L * 0.5, fy - A * 0.75, fx + L, fy - A * 0.55);
    g.quadraticCurveTo(fx + L * 0.6, fy + 1, fx, fy);
    g.fill();
  }
  if (b.fleurit) {
    const o = doux((t - b.t - 0.8) / 2.2);
    const r = borne(H * 0.027, 7, 24) * (0.75 + 0.5 * alea(b.i, 7));
    if (o > 0.02) dessinerFleur(g, x, y, r * (vif ? 1.18 : 1), b.p.fleur, o, vif, c);
  } else if (b.i % 2) dessinerHerbe(g, x, y, b.p.herbe, b.i, c);
}

/// Des lucioles vont du premier passage semblable à celui qui refleurit.
function dessinerLucioles(g, H, sol, xa, xb, k, h) {
  const [l, chroma, teinte] = espece(k);
  for (let i = 0; i < 16; i++) {
    const u = (h / 6500 + alea(i, 9)) % 1, a = Math.sin(u * Math.PI);
    const x = entre(xa + (alea(i, 11) - 0.5) * 40, xb, doux(u));
    const y = sol - H * (0.2 + 0.13 * alea(i, 12)) - a * H * 0.12 + Math.sin(h / 600 + i) * 7;
    g.globalAlpha = a * 0.3;
    g.fillStyle = `oklch(${l} ${chroma} ${teinte})`;
    point(g, x, y, 7);
    g.globalAlpha = a;
    g.fillStyle = `oklch(.95 .06 ${teinte})`;
    point(g, x, y, 2);
  }
}

/// Au survol : l'instant visé et son accord, sur le sol.
function dessinerSurvol(g, W, H, sol, c) {
  const x = borne(etat.survol, M, W - M);
  const t = ((x - M) / (W - 2 * M)) * etat.forme.duree_s;
  const a = accordA(t);
  const texte = a ? `${mmss(t)} · ${NOTES[a.fondamentale]} ${a.mineur ? "mineur" : "majeur"} (estimé)` : mmss(t);
  g.globalAlpha = 1;
  g.font = `13px ${POLICE}`;
  const w = g.measureText(texte).width + 18;
  const gx = borne(x - w / 2, 6, W - w - 6), gy = Math.min(H - 30, sol + H * 0.09);
  g.strokeStyle = c.fond;
  g.lineCap = "round";
  g.lineWidth = 24;
  g.beginPath();
  g.moveTo(gx + 12, gy + 12);
  g.lineTo(gx + w - 12, gy + 12);
  g.stroke();
  g.fillStyle = c.texte;
  g.textBaseline = "middle";
  g.fillText(texte, gx + 9, gy + 12.5);
  g.fillRect(x - 0.5, sol, 1, gy - sol);
}

function dessinerJardin(t) {
  const z = toile();
  if (!z) return;
  const [g, W, H] = z;
  const c = document.documentElement.dataset.theme === "clair" ? JOUR : NUIT;
  if (!etat.forme) {
    g.fillStyle = c.ciel[1];
    g.fillRect(0, 0, W, H);
    g.fillStyle = c.texte;
    g.font = `14px ${POLICE}`;
    g.textAlign = "center";
    g.fillText(etat.attente, W / 2, H / 2, W - 2 * M);
    g.textAlign = "left";
    return;
  }
  const h = performance.now(), sol = H * 0.86;
  const X = (s) => M + (s / etat.forme.duree_s) * (W - 2 * M);
  const ici = passageA(t);
  // Pendant qu'on réentend la première fois, ce qui a poussé reste debout.
  const venu = etat.compare ? Math.max(t, etat.compare.a.debut_s) : t;
  dessinerCiel(g, W, H, sol, X(t), t, c, h);
  for (const b of semer(W, H)) dessinerPlante(g, H, sol, b, venu, ici, c, h);
  if (ici.n > 0 && !reduit.matches) {
    const de = premier(ici);
    dessinerLucioles(g, H, sol, X((de.debut_s + de.fin_s) / 2), X(t), ici.fleur, h);
  }
  if (etat.survol !== null) dessinerSurvol(g, W, H, sol, c);
  g.globalAlpha = 1;
}

/* ------------------------------------------------------------ la phrase */

/// Le titre et la ligne d'un passage.
function dire(p) {
  const c = etat.compare;
  if (c) return c.retour ? ["Et la voici qui revient", `À ${mmss(c.a.debut_s)}.`] : ["La première fois", `À ${mmss(c.de.debut_s)}.`];
  if (p.n > 0) {
    const de = premier(p), v = p.volume / Math.max(1, de.volume);
    const force = v > 1.15 ? ", plus fort" : v < 0.87 ? ", plus doucement" : "";
    return [`La même fleur revient${force}`, `Déjà entendue à ${mmss(de.debut_s)}.`];
  }
  if (p.fleur < 0) return ["De l'herbe : on ne passe ici qu'une fois", ""];
  const suite = etat.passages.find((x) => x.famille === p.famille && x.i > p.i);
  return ["Cette fleur s'ouvre pour la première fois", `Elle reviendra à ${mmss(suite.debut_s)}.`];
}

function majPhrase(t) {
  $("dedans-phrase").hidden = !etat.forme;
  if (!etat.forme) return;
  const p = passageA(t);
  const cle = `${etat.jeton}:${p.i}:${etat.compare?.retour ?? ""}`;
  if (cle === etat.cle) return;
  etat.cle = cle;
  [$("dedans-titre").textContent, $("dedans-ligne").textContent] = dire(p);
  $("dedans-comparer").hidden = !etat.compare && p.n < 1;
  $("dedans-comparer").textContent = etat.compare ? "Arrêter" : "Réentendre la première fois";
}

/* ------------------------------------------------------------ gestes */

const proteger = (f) => (e) => Promise.resolve(f(e)).catch((err) => {
  etat.compare = null;
  remonter(err, "dedans");
});

cv.addEventListener("pointermove", (e) => {
  etat.survol = e.clientX - cv.getBoundingClientRect().left;
});
cv.addEventListener("pointerleave", () => { etat.survol = null; });
cv.addEventListener("click", proteger(async (e) => {
  if (!etat.forme) return;
  const r = cv.getBoundingClientRect();
  etat.compare = null;
  await aller(passageA(borne((e.clientX - r.left - M) / (r.width - 2 * M)) * etat.forme.duree_s).debut_s);
}));
$("dedans-comparer").addEventListener("click", proteger(async () => {
  if (etat.compare) etat.compare = null;
  else if (etat.forme) await comparer(passageA(position()));
}));

/// Dessine la vue pour le morceau `chemin` ; appelée à chaque image par la
/// boucle du Parcours, tant que la vue est ouverte.
function dedans(chemin) {
  if (chemin !== etat.chemin) charger(chemin);
  const t = position();
  if (etat.forme) suivreComparaison(t);
  majPhrase(t);
  dessinerJardin(t);
}

export { dedans };
