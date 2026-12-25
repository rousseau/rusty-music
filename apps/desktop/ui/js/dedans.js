// « Dedans » : comment le morceau en cours est construit (24 déc. 2026).
//
// Un affichage du Parcours (`parcours.js`). La courbe d'énergie qu'il remplace
// comparait les morceaux entre eux, et ne disait rien d'un album calme ; sa
// première version (arcs, lettres, réseau de notes) était juste mais peu
// claire. Ici, une seule image : un jardin qui pousse avec la musique.
//  - De gauche à droite, le temps du morceau ; la lune (ou l'astre du
//    décor) avance avec la tête de lecture. Une tige est haute où c'est fort.
//  - Une musique qui revient fleurit, toujours de la même fleur ; un passage
//    entendu une seule fois reste de l'herbe. Quand une fleur revient, toutes
//    ses semblables s'éclairent et des lucioles vont de la première à elle.
//  - Les étoiles (la neige, les bulles…) s'éveillent avec les notes qui
//    sonnent, un douzième chacune. L'accord n'est dit qu'au survol.
//  - Le décor vient du style et de l'énergie de l'album (`decors.js`).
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
import {
  FLEURIR, alea, borne, decorDe, decorSuivant, entre, ok, peindreAstre, peindreBrume, peindreFond, peindreGrains, point,
} from "./decors.js";

const NOTES = ["Do", "Do♯", "Ré", "Mi♭", "Mi", "Fa", "Fa♯", "Sol", "La♭", "La", "Si♭", "Si"];
const POLICE = "system-ui, sans-serif";
const M = 18; // marge du jardin, à gauche et à droite
const EXTRAIT_S = 8; // durée de chaque extrait comparé
const FONDU_MS = 1200; // d'un décor à l'autre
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
  decor: null, // celui de la dernière image dessinée
  fondu: null, // { toile, depuis } : le décor quitté, qui s'efface
};

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const doux = (x) => borne(x) ** 2 * (3 - 2 * borne(x));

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

/// La tête d'une herbe : épi, aigrette ou roseau.
function dessinerHerbe(g, x, y, genre, i, d) {
  g.globalAlpha = 0.75;
  g.fillStyle = g.strokeStyle = d.epi;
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

/// Le feuillage le long de la tige : des feuilles, ou des brindilles de givre.
function dessinerFeuilles(g, b, d, x, y0, haut, teinte) {
  const cristal = d.fleur === "cristal";
  const n = cristal ? 4 : b.fleurit ? 2 : [3, 2, 0][b.p.herbe];
  g.fillStyle = ok([teinte[0] - 0.04, teinte[1], teinte[2]], d.fleur === "encre" ? 0.62 : 1);
  g.lineWidth = 1.2;
  for (let j = 1; j <= n; j++) {
    const u = j / (n + 1.2), fx = entre(b.x, x, u * u), fy = y0 - haut * u;
    g.beginPath();
    if (cristal) {
      const A = haut * 0.1;
      g.moveTo(fx - A, fy - A * 0.8);
      g.lineTo(fx, fy);
      g.lineTo(fx + A, fy - A * 0.8);
      g.stroke();
      continue;
    }
    const L = (8 + haut * 0.09) * (j % 2 ? 1 : -1), A = Math.abs(L);
    g.moveTo(fx, fy);
    g.quadraticCurveTo(fx + L * 0.5, fy - A * 0.75, fx + L, fy - A * 0.55);
    g.quadraticCurveTo(fx + L * 0.6, fy + 1, fx, fy);
    g.fill();
  }
}

/// Le dernier argument est commun à toute l'image : `t` l'instant jusqu'où tout a poussé,
/// `ici` le passage en cours, `v` le volume, `h` l'horloge.
function dessinerPlante(g, H, sol, b, d, { t, ici, v, h }) {
  const pousse = doux((t - b.t) / 2.6 + 0.08);
  const vif = b.p.famille === ici.famille && pousse > 0;
  const algue = d.fleur === "anemone", houle = d.houle ?? 1;
  const e = Math.max(0, b.p.fleur) % d.fleurs.length;
  const y0 = sol + (1 - b.loin) * (H - sol) * 0.62;
  const haut = b.h * (0.16 + 0.84 * pousse);
  const vent = reduit.matches ? 0 : Math.sin(h / 1500 + b.x / 90) * 0.05 * houle + (vif ? Math.sin(h / (420 * houle) + b.i) * 0.075 * v : 0);
  const x = b.x + Math.sin(vent + (alea(b.i, 3) - 0.5) * 0.35) * haut, y = y0 - haut;
  const [l, chroma, angle] = b.fleurit ? d.tige : d.herbe;
  const teinte = [l - 0.1 * b.loin + (vif ? 0.05 : 0), chroma, b.fleurit ? angle : angle + (b.p.herbe - 1) * 12];

  const tige = (dx) => {
    const w = reduit.matches || !d.houle ? 0 : Math.sin(h / 1100 + b.i) * 7;
    g.beginPath();
    g.moveTo(b.x + dx, y0);
    if (d.houle) g.bezierCurveTo(b.x + w, y0 - haut * 0.35, b.x - w + (x - b.x) * 0.6, y0 - haut * 0.7, x, y);
    else g.quadraticCurveTo(b.x + dx, y0 - haut * 0.6, x + dx, y + dx);
    g.stroke();
  };
  g.lineCap = "round";
  g.globalAlpha = pousse ? 1 : 0.4;
  g.lineWidth = algue && !b.fleurit ? 4.5 : d.decoupe && b.fleurit ? 2.6 : b.fleurit ? 1.8 : 1.5;
  if (d.decoupe && pousse) {
    g.strokeStyle = "rgba(40, 30, 10, .16)";
    tige(2.5);
  }
  g.strokeStyle = ok(teinte);
  tige(0);
  if (pousse && haut > 26 && !algue) dessinerFeuilles(g, b, d, x, y0, haut, teinte);
  if (!b.fleurit) {
    if (pousse && b.i % 2 && !algue) dessinerHerbe(g, x, y, b.p.herbe, b.i, d);
    return;
  }
  const o = pousse ? doux((t - b.t - 0.8) / 2.2) : 0;
  if (o <= 0.02) {
    // Ce qui n'est pas encore venu : un bouton de la couleur qu'il prendra.
    const [fl, fc, ft] = d.fleurs[e];
    g.globalAlpha = 0.7;
    g.fillStyle = ok([fl - 0.05, fc * 0.8, ft]);
    g.beginPath();
    g.ellipse(x, y, 2.1, 3.4, 0, 0, TOUR);
    g.fill();
    return;
  }
  const r = borne(H * 0.027, 7, 24) * (0.75 + 0.5 * alea(b.i, 7)) * (vif ? 1.16 : 1);
  g.save();
  g.translate(x, y);
  if (!algue) g.rotate(e + alea(b.i, 8));
  g.globalAlpha = vif ? 1 : 0.82;
  FLEURIR[d.fleur](g, { r, o, e, vif, teinte: d.fleurs[e], i: b.i, h });
  g.restore();
}

/// Des lucioles vont du premier passage semblable à celui qui refleurit.
function dessinerLucioles(g, H, sol, xa, xb, [l, chroma, angle], h) {
  for (let i = 0; i < 16; i++) {
    const u = (h / 6500 + alea(i, 9)) % 1, a = Math.sin(u * Math.PI);
    const x = entre(xa + (alea(i, 11) - 0.5) * 40, xb, doux(u));
    const y = sol - H * (0.2 + 0.13 * alea(i, 12)) - a * H * 0.12 + Math.sin(h / 600 + i) * 7;
    g.globalAlpha = a * 0.3;
    g.fillStyle = ok([l, chroma, angle]);
    point(g, x, y, 7);
    g.globalAlpha = a;
    g.fillStyle = ok([Math.min(0.97, l + 0.12), chroma * 0.6, angle]);
    point(g, x, y, 2);
  }
}

/// Au survol : l'instant visé et son accord, sur le sol.
function dessinerSurvol(g, W, H, sol, d) {
  const x = borne(etat.survol, M, W - M);
  const t = ((x - M) / (W - 2 * M)) * etat.forme.duree_s;
  const a = accordA(t);
  const texte = a ? `${mmss(t)} · ${NOTES[a.fondamentale]} ${a.mineur ? "mineur" : "majeur"} (estimé)` : mmss(t);
  g.globalAlpha = 1;
  g.font = `13px ${POLICE}`;
  const w = g.measureText(texte).width + 18;
  const gx = borne(x - w / 2, 6, W - w - 6), gy = Math.min(H - 30, sol + H * 0.09);
  g.strokeStyle = d.fond;
  g.lineCap = "round";
  g.lineWidth = 24;
  g.beginPath();
  g.moveTo(gx + 12, gy + 12);
  g.lineTo(gx + w - 12, gy + 12);
  g.stroke();
  g.fillStyle = d.texte;
  g.textBaseline = "middle";
  g.fillText(texte, gx + 9, gy + 12.5);
  g.fillRect(x - 0.5, sol, 1, gy - sol);
}

/// Un changement de décor se fait en fondu : le dernier dessin s'efface.
function changerDecor(d) {
  if (etat.decor && etat.decor.nom !== d.nom && cv.width && !reduit.matches) {
    const toile = document.createElement("canvas");
    toile.width = cv.width;
    toile.height = cv.height;
    toile.getContext("2d").drawImage(cv, 0, 0);
    etat.fondu = { toile, depuis: performance.now() };
  }
  if (etat.decor?.nom !== d.nom || etat.decor?.texte !== d.texte) {
    const s = $("parcours-dedans").style;
    s.setProperty("--ciel-texte", d.texte);
    s.setProperty("--ciel-ombre", d.ombre);
    s.setProperty("--ciel-bouton", d.fond);
    etat.cle = "";
    $("dedans-decor").hidden = !d.nom;
    $("dedans-decor").textContent = d.nom ? `↻ ${d.nom} · image IA` : "";
  }
  etat.decor = d;
}

function dessinerFondu(g, W, H) {
  if (!etat.fondu) return;
  const reste = 1 - (performance.now() - etat.fondu.depuis) / FONDU_MS;
  if (reste <= 0) {
    etat.fondu = null;
    return;
  }
  g.globalAlpha = doux(reste);
  g.drawImage(etat.fondu.toile, 0, 0, W, H);
  g.globalAlpha = 1;
}

function dessinerJardin(t, d) {
  const z = toile();
  if (!z) return;
  const [g, W, H] = z;
  const h = performance.now(), sol = peindreFond(g, W, H, d, h);
  if (!etat.forme) {
    g.fillStyle = d.texte;
    g.font = `14px ${POLICE}`;
    g.textAlign = "center";
    g.fillText(etat.attente, W / 2, H / 3, W - 2 * M);
    g.textAlign = "left";
    dessinerFondu(g, W, H);
    return;
  }
  const { duree_s: duree, notes } = etat.forme;
  const X = (s) => M + (s / duree) * (W - 2 * M);
  const ici = passageA(t), v = volume(t);
  const k = borne(Math.floor(t * 2), 0, notes.length / 12 - 1) * 12;
  peindreAstre(g, W, H, sol, X(t), d, v, t / duree);
  peindreGrains(g, W, H, sol, d, (n) => (notes[k + n] ?? 0) / 255, h);
  peindreBrume(g, W, H, sol, d, h);
  // Pendant qu'on réentend la première fois, ce qui a poussé reste debout.
  const venu = etat.compare ? Math.max(t, etat.compare.a.debut_s) : t;
  for (const b of semer(W, H)) dessinerPlante(g, H, sol, b, d, { t: venu, ici, v, h });
  if (ici.n > 0 && !reduit.matches) {
    const de = premier(ici);
    dessinerLucioles(g, H, sol, X((de.debut_s + de.fin_s) / 2), X(t), d.fleurs[ici.fleur % d.fleurs.length], h);
  }
  if (etat.survol !== null) dessinerSurvol(g, W, H, sol, d);
  g.globalAlpha = 1;
  dessinerFondu(g, W, H);
}

/* ------------------------------------------------------------ la phrase */

/// Le titre et la ligne d'un passage.
function dire(p) {
  const c = etat.compare;
  if (c) return c.retour ? ["Et la voici qui revient", `À ${mmss(c.a.debut_s)}.`] : ["La première fois", `À ${mmss(c.de.debut_s)}.`];
  const [ouvre, revient, unique] = etat.decor.mots;
  if (p.n > 0) {
    const de = premier(p), v = p.volume / Math.max(1, de.volume);
    const force = v > 1.15 ? ", plus fort" : v < 0.87 ? ", plus doucement" : "";
    return [`${revient}${force}`, `Déjà entendue à ${mmss(de.debut_s)}.`];
  }
  if (p.fleur < 0) return [unique, ""];
  const suite = etat.passages.find((x) => x.famille === p.famille && x.i > p.i);
  return [ouvre, `Elle reviendra à ${mmss(suite.debut_s)}.`];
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

$("dedans-decor").addEventListener("click", decorSuivant);

/// Dessine la vue pour le morceau `piste` (`p` : son point de la carte, s'il y
/// en a) ; appelée à chaque image par la boucle du Parcours, tant que la vue
/// est ouverte. `points` et `familles` : la bibliothèque, pour le décor.
function dedans({ t: piste, p }, points, familles) {
  if (piste.path !== etat.chemin) charger(piste.path);
  const d = decorDe(piste, p, points, familles);
  if (d !== etat.decor) changerDecor(d);
  const t = position();
  if (etat.forme) suivreComparaison(t);
  majPhrase(t);
  dessinerJardin(t, d);
}

export { dedans };
