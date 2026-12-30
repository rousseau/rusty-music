// « Dedans » : comment le morceau en cours est construit (24 déc. 2026).
//
// Un affichage du Parcours (`parcours.js`). La courbe d'énergie qu'il remplace
// comparait les morceaux entre eux, et ne disait rien d'un album calme ; sa
// première version (arcs, lettres, réseau de notes) était juste mais peu
// claire. Ici, une seule image : un jardin qui vient avec la musique.
//  - De gauche à droite, le temps du morceau. Une tige est haute où c'est fort.
//  - Une musique qui revient fleurit, toujours de la même fleur ; un passage
//    entendu une seule fois reste de l'herbe. Quand une fleur revient, toutes
//    ses semblables se ravivent.
//  - Des graines volent avec les notes qui sonnent, un douzième chacune.
//    L'accord n'est dit qu'au survol.
//  - L'image entière est d'une seule matière (`matieres.js`), qui montre où en
//    est la musique ; les plantes sont dans `plantes.js`.
//  - Quatre ambiances remplacent le jardin par un autre monde, qui dit la même
//    chose : ville, abysses, mer, papiers (`mondes.js`).
//  - Neuf ambiances ne dessinent rien d'avance : le morceau peint une toile
//    (`atelier.js`), avec les couleurs de sa pochette.
//  - Un morceau peint d'avance montre sa toile (`toile-peinte.js`) ; elle n'est
//    pas une frise : ni survol, ni clic.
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
import { couleursPochette, creerPeintre } from "./atelier.js";
import { portrait } from "./portrait.js";
import { montrerToile } from "./toile-peinte.js";
import { deplacerLecture } from "./etabli-stems.js";
import { presse } from "./matieres.js";
import { MONDES } from "./mondes.js";
import { ESPECES, SORTES_D_HERBE, alea, borne, doux, entre, planter } from "./plantes.js";

const NOTES = ["Do", "Do♯", "Ré", "Mi♭", "Mi", "Fa", "Fa♯", "Sol", "La♭", "La", "Si♭", "Si"];
const EXTRAIT_S = 8; // durée de chaque extrait comparé
const MARGE = 0.03; // du jardin, à gauche et à droite, en part de sa largeur
const TOUR = 2 * Math.PI;

const cv = $("dedans-jardin");
// La toile des ambiances peintes (`atelier.js`) : à la place du jardin.
const toile = $("dedans-toile");
let peintre = null;
const cartelEl = $("dedans-cartel");
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

const etat = {
  chemin: null, // le morceau dont on tient (ou attend) la forme
  forme: null,
  passages: [], // ceux de `forme`, décrits par `decrire`
  attente: "", // ce qu'on dit tant qu'il n'y a pas de forme à dessiner
  jeton: 0,
  graine: 0, // tirée du morceau : ses fleurs ne sont pas celles du voisin
  plantes: null, // { cle, liste, esquisse } : semées une fois par taille et par matière
  pochette: null, // l'image de la pochette du morceau, quand elle est lue
  survol: null, // abscisse de la souris
  compare: null, // { de, a, duree, retour, sautA } ; `sautA` : quand on y est allé, Infinity en route
  cle: "",
  matiere: null, // celle de la dernière image
  peinte: 0, // quand la dernière image a été peinte
};

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/* ------------------------------------------------------------ données */

async function charger(chemin) {
  const jeton = ++etat.jeton;
  Object.assign(etat, {
    chemin, graine: [...chemin].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 9973, 7), forme: null, passages: [], plantes: null, survol: null, compare: null, cle: "",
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
  // La graine vient de la musique elle-même, pas du nom du fichier : deux
  // copies du même morceau donnent la même image, deux morceaux jamais.
  let graine = Math.round((forme.duree_s ?? 0) * 10) + (forme.attaques?.length ?? 0) * 131;
  for (const [i, e] of (forme.energie ?? []).entries()) graine = (graine * 31 + e * (1 + (i % 7))) % 999983;
  etat.graine = graine || etat.graine;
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

/// L'instant du morceau à l'abscisse `x` d'une vue large de `W`.
const instantA = (x, W) => borne((x / W - MARGE) / (1 - 2 * MARGE)) * etat.forme.duree_s;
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

// La scène : trois encres sur du noir, que la matière interprète. Rouge, le
// corps des plantes ; vert et bleu, les fleurs. Elles s'ajoutent.
const ENCRES = ["#f00", "#0f0", "#00f"];
const scene = document.createElement("canvas"), flou = document.createElement("canvas"), crayon = document.createElement("canvas");
const g = scene.getContext("2d"), gFlou = flou.getContext("2d"), gCrayon = crayon.getContext("2d");
let atelier = null; // ouvert au premier dessin : { tirer, g2d }

/// La presse, ou une simple toile si WebGL manque : les plantes, sans matière.
function ouvrirAtelier() {
  let tirer = null;
  try {
    tirer = presse(cv);
  } catch (e) {
    remonter(e, "dedans : WebGL");
  }
  return { tirer, g2d: tirer ? null : cv.getContext("2d") };
}

/// La taille de la vue, `[largeur, hauteur, densité]` ; `null` si elle est
/// cachée. La matière est douce : au-delà de 1,5 pixel par point, rien à voir.
function taille() {
  // Celui des deux canevas qui est montré : le jardin, ou la toile peinte.
  const r = (cv.hidden ? toile : cv).getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return null;
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  if (cv.hidden) return [r.width, r.height, dpr];
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (cv.width !== w || cv.height !== h) {
    for (const c of [cv, scene, crayon]) {
      c.width = w;
      c.height = h;
    }
    flou.width = Math.ceil(r.width / 7);
    flou.height = Math.ceil(r.height / 7);
  }
  return [r.width, r.height, dpr];
}

/// Le volume à l'instant `s`, 0 à 1 (1 : le plus fort du morceau).
function volume(s) {
  const { energie } = etat.forme;
  etat.forme.fort ??= Math.max(1, ...energie);
  const i = borne(s * 2, 0, energie.length - 1), k = Math.floor(i);
  return entre(energie[k], energie[k + 1] ?? energie[k], i - k) / etat.forme.fort;
}

/// Sème le jardin : des touffes inégales, hautes où la musique est forte, un
/// tiers au loin. Sous la phrase, elles restent basses.
function semer(W, H, m) {
  const cle = `${W}x${H}:${m.id}`;
  if (etat.plantes?.cle === cle) return etat.plantes.liste;
  const liste = [], bord = W * MARGE, pas = m.pas * borne(H / 640, 0.62, 1.5), phrase = Math.max(W * 0.27, 250);
  for (let x = bord, i = 0; ; i++) {
    // La graine tient au passage : une plante ne change pas avec la fenêtre.
    const graine = etat.graine + passageA(instantA(x, W)).i * 97 + i;
    x += pas * entre(0.45, 1.7, alea(graine, 1));
    if (x > W - bord) break;
    const t = instantA(x, W), p = passageA(t), fleurit = p.fleur >= 0 && alea(graine, 4) < 0.74;
    const recul = alea(graine, 5), loin = recul > 0.66;
    const haut = (x < phrase ? 0.52 : m.haut) * entre(0.34, 1, volume(t) ** 0.8) * entre(0.55, 1.08, alea(graine, 2));
    const herbe = (p.i + (alea(graine, 8) > 0.8 ? 1 : 0)) % SORTES_D_HERBE;
    liste.push({
      x, t, p, i: graine, fleurit, recul, loin, h: H * haut * (loin ? 0.62 : 1) * (fleurit ? 1 : 0.86),
      r: H * 0.0034 * entre(0.8, 1.35, alea(graine, 7)) * (loin ? 0.6 : 1) * (m.gros ?? 1),
      plante: planter(graine, fleurit ? (p.fleur + etat.graine) % ESPECES : -1, herbe),
    });
  }
  liste.sort((a, b) => b.recul - a.recul);
  etat.plantes = { cle, liste, esquisse: false };
  return liste;
}

/// Une plante sur la toile `c`. `trait` : au crayon, entière. `venu` :
/// l'instant jusqu'où l'image est venue, `ici` le passage en cours, `v` le
/// volume, `h` l'horloge.
function dessinerPlante(c, b, m, encres, { H, dpr, venu, ici, v, h, trait }) {
  const age = venu - b.t, entiere = m.presentes || trait;
  const pousse = entiere ? 1 : doux(age / 3.2 + 0.02);
  if (pousse <= 0) return;
  const vif = b.p.famille === ici.famille && age > 0;
  const vent = reduit.matches || trait ? 0 : Math.sin(h / 1900 + b.x / 140) * 0.022 + (vif ? Math.sin(h / 620 + b.i) * 0.03 * v : 0);
  // L'encre d'imprimerie et l'eau prennent leur place d'un coup : rien ne grandit.
  const grandit = m.id !== "riso" && !m.crayon;
  const s = b.h / 100, sy = s * (grandit ? 0.25 + 0.75 * pousse : 1), penche = vent * s * 1.4;
  const y = H * 1.03 + (1 - b.recul) * H * 0.05, fond = b.loin ? 0.42 : 1;
  const { corps, fleur, bout, pend } = b.plante;

  c.setTransform(dpr * s, 0, -dpr * penche, dpr * sy, dpr * b.x, dpr * y);
  if (trait) {
    c.strokeStyle = "#fff";
    c.lineWidth = 1 / s;
    c.globalAlpha = 0.75 * fond;
    c.stroke(corps);
  } else {
    c.fillStyle = encres[0];
    c.globalAlpha = fond * pousse;
    c.fill(corps);
  }
  const ouvre = entiere ? 1 : doux((age - 0.7) / 2.4);
  if (!fleur || ouvre < 0.02) return;
  const r = b.r * (vif && !m.crayon ? 1.1 : 1) * (grandit ? 0.35 + 0.65 * ouvre : 1);
  c.setTransform(dpr * r, 0, 0, dpr * r, dpr * (b.x + bout[0] * s - bout[1] * penche), dpr * (y + bout[1] * sy));
  if (!pend) c.rotate((alea(b.i, 9) - 0.5) * 0.7);
  c.lineWidth = 1 / r;
  for (const couche of fleur) {
    c.globalAlpha = trait ? 0.7 * fond : couche.voile * fond * ouvre * (vif || m.id !== "noire" ? 1 : 0.62);
    if (trait) c.stroke(couche.p);
    else {
      c.fillStyle = encres[couche.corps ? 0 : 1 + (b.p.fleur % 2)];
      c.fill(couche.p);
    }
  }
}

/// Des graines en vol, chacune éveillée par sa note.
function dessinerGraines(c, W, H, dpr, m, encres, t, h) {
  const { notes } = etat.forme, k = borne(Math.floor(t * 2), 0, notes.length / 12 - 1) * 12;
  for (let i = 0; i < 60; i++) {
    const n = (notes[k + (i % 12)] ?? 0) / 255;
    if (n < 0.3) continue;
    const a = alea(i, 21), u = ((reduit.matches ? 0 : h / (26000 + 16000 * a)) + alea(i, 22)) % 1;
    const x = ((a + u * 0.22) % 1) * W, y = H * (0.92 - u * 0.86);
    if (x < W * 0.34 && y < H * 0.48) continue; // la phrase est là
    c.setTransform(dpr, 0, 0, dpr, dpr * x, dpr * y);
    c.globalAlpha = Math.min(1, (n - 0.3) * 1.2) * Math.sin(u * Math.PI);
    c.fillStyle = encres[i % 3];
    c.beginPath();
    c.arc(0, 0, H * 0.0013 * (1 + 2.4 * n) * (m.id === "riso" ? 3 : 1), 0, TOUR);
    c.fill();
  }
}

/// Ce qu'un monde (`mondes.js`) sait du morceau et de l'instant.
function contexte(W, vue, t) {
  const { energie, notes, duree_s } = etat.forme;
  const k = borne(Math.floor(t * 2), 0, notes.length / 12 - 1) * 12;
  return {
    ...vue, W, t, graine: etat.graine, passages: etat.passages, calme: reduit.matches,
    fort: Math.max(1, ...etat.passages.map((p) => p.volume)),
    x: (s) => W * entre(MARGE, 1 - MARGE, s / duree_s), instant: (x) => instantA(x, W), passage: passageA, volume,
    /// Le volume, lissé sur quelques secondes : une houle, pas un tremblement.
    volumeDoux: (s) => {
      if (!etat.forme.douce) {
        const r = Math.max(4, Math.round(energie.length / 60));
        let somme = 0;
        const cumul = [0, ...energie.map((e) => (somme += e))];
        etat.forme.douce = energie.map((_, i) => {
          const a = Math.max(0, i - r), b = Math.min(energie.length, i + r + 1);
          return (cumul[b] - cumul[a]) / (b - a);
        });
        etat.forme.douceFort = Math.max(1, ...etat.forme.douce);
      }
      const d = etat.forme.douce, i = borne(s * 2, 0, d.length - 1), q = Math.floor(i);
      return entre(d[q], d[q + 1] ?? d[q], i - q) / etat.forme.douceFort;
    },
    note: (n) => (notes[k + n] ?? 0) / 255,
  };
}

/// Vide la toile, puis y met tout le jardin, ou le `monde`.
function composer(c, fond, encres, W, m, vue, t, monde = null) {
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = 1;
  c.globalCompositeOperation = "source-over";
  c.fillStyle = fond;
  c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  if (fond === "#000") c.globalCompositeOperation = "lighter";
  if (monde) {
    const o = contexte(W, vue, t), cle = `${W}x${vue.H}:${m.id}`;
    if (etat.plantes?.cle !== cle) etat.plantes = { cle, liste: monde.semer(o) };
    monde.dessiner(c, etat.plantes.liste, o);
  } else for (const b of semer(W, vue.H, m)) dessinerPlante(c, b, m, encres, vue);
  if (!vue.trait && (!monde || monde.graines)) dessinerGraines(c, W, vue.H, vue.dpr, m, encres, t, vue.h);
}

function dessinerJardin(t, m) {
  const h = performance.now();
  // Trente images par seconde suffisent à ce mouvement ; en pause, dix.
  if (h - etat.peinte < (transport.veutJouer ? 30 : 95)) return;
  const z = taille();
  if (!z || !etat.forme) return;
  etat.peinte = h;
  const [W, H, dpr] = z, ici = passageA(t), v = volume(t);
  // Pendant qu'on réentend la première fois, ce qui est venu reste.
  const venu = etat.compare ? Math.max(t, etat.compare.a.debut_s) : t;
  if (m.peinture) {
    peintre ??= creerPeintre(toile);
    peintre({ id: m.peinture, forme: etat.forme, passages: etat.passages, graine: etat.graine, fond: m.fond, t: venu, taille: z, pochette: couleursPochette(etat.pochette), portrait: etat.portrait });
    return;
  }
  const vue = { H, dpr, venu, ici, v, h, trait: false };
  atelier ??= ouvrirAtelier();
  if (!atelier.tirer) return composer(atelier.g2d, m.fond, m.encres, W, m, vue, t);
  composer(g, m.monde === "papiers" ? m.fond : "#000", ENCRES, W, m, vue, t, MONDES[m.monde]);
  gFlou.drawImage(scene, 0, 0, flou.width, flou.height);
  const neuve = m.crayon && !etat.plantes.esquisse;
  if (neuve) {
    composer(gCrayon, "#000", ENCRES, W, m, { ...vue, trait: true }, t);
    etat.plantes.esquisse = true;
  }
  const part = (s) => entre(MARGE, 1 - MARGE, s / etat.forme.duree_s);
  atelier.tirer(m.id, { scene, flou, crayon: neuve ? crayon : null }, {
    temps: reduit.matches ? 0 : (h / 1000) % 4000, tete: part(t), front: part(venu), volume: v, echelle: dpr,
    vif: ici.fleur < 0 ? -1 : ici.fleur % 2,
  });
}

/// Change de matière. L'image d'avant ne se mêle pas à la nouvelle : celle-ci
/// monte. Les couleurs et la police sont posées par le Parcours.
function changer(m) {
  if (m === etat.matiere) return;
  if (etat.matiere && !reduit.matches) (m.peinture ? toile : cv).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900, easing: "ease-out" });
  Object.assign(etat, { matiere: m, peinte: 0, cle: "" });
}

/// Au survol : l'instant visé et son accord.
function majSurvol() {
  const bulle = $("dedans-survol");
  bulle.hidden = etat.survol === null || !etat.forme;
  if (bulle.hidden) return;
  const W = (etat.matiere?.peinture ? toile : cv).clientWidth, x = borne(etat.survol, W * MARGE, W * (1 - MARGE)), t = instantA(x, W), a = accordA(t);
  bulle.textContent = a ? `${mmss(t)} · ${NOTES[a.fondamentale]} ${a.mineur ? "mineur" : "majeur"} (estimé)` : mmss(t);
  bulle.style.left = `${borne(x, bulle.offsetWidth / 2 + 6, W - bulle.offsetWidth / 2 - 6)}px`;
}

/* ------------------------------------------------------------ la phrase */

/// Le titre et la ligne d'un passage, dans les mots de la matière.
function dire(p) {
  const c = etat.compare, [ouvre, revient, unique] = etat.matiere.mots;
  if (c) return c.retour ? ["Et la voici qui revient", `À ${mmss(c.a.debut_s)}.`] : ["La première fois", `À ${mmss(c.de.debut_s)}.`];
  if (p.n > 0) {
    const de = premier(p), v = p.volume / Math.max(1, de.volume);
    const force = v > 1.15 ? ", plus fort cette fois" : v < 0.87 ? ", plus doux cette fois" : "";
    return [revient, `Déjà entendu à ${mmss(de.debut_s)}${force}.`];
  }
  if (p.fleur < 0) return [unique, ""];
  const suite = etat.passages.find((x) => x.famille === p.famille && x.i > p.i);
  return [ouvre, `Retour à ${mmss(suite.debut_s)}.`];
}

function majPhrase(t) {
  const p = etat.forme ? passageA(t) : null;
  const cle = p ? `${etat.jeton}:${p.i}:${etat.compare?.retour ?? ""}` : etat.attente;
  if (cle === etat.cle) return;
  etat.cle = cle;
  cv.hidden = !p || !!etat.matiere?.peinture;
  toile.hidden = !p || !etat.matiere?.peinture;
  [$("dedans-titre").textContent, $("dedans-ligne").textContent] = p ? dire(p) : ["", etat.attente];
  $("dedans-comparer").hidden = !etat.compare && !(p?.n > 0);
  $("dedans-comparer").textContent = etat.compare ? "Arrêter" : "Réentendre la première fois";
}

/* ------------------------------------------------------------ gestes */

const proteger = (f) => (e) => Promise.resolve(f(e)).catch((err) => {
  etat.compare = null;
  remonter(err, "dedans");
});

for (const c of [cv, toile]) {
  c.addEventListener("pointermove", (e) => {
    etat.survol = e.clientX - c.getBoundingClientRect().left;
  });
  c.addEventListener("pointerleave", () => { etat.survol = null; });
  c.addEventListener("click", proteger(async (e) => {
    if (!etat.forme || etat.matiere?.toile) return;
    const r = c.getBoundingClientRect();
    etat.compare = null;
    await aller(passageA(instantA(e.clientX - r.left, r.width)).debut_s);
  }));
}
$("dedans-comparer").addEventListener("click", proteger(async () => {
  if (etat.compare) etat.compare = null;
  else if (etat.forme) await comparer(passageA(position()));
}));

/// La toile peinte d'avance n'attend pas la forme du morceau, et se passe de
/// la phrase et du survol, qui supposent le temps de gauche à droite.
function dessinerToilePeinte(piste, t) {
  if (etat.cle !== "toile-peinte") {
    etat.cle = "toile-peinte";
    etat.compare = null;
    cv.hidden = true;
    toile.hidden = false;
    $("dedans-titre").textContent = $("dedans-ligne").textContent = "";
    $("dedans-comparer").hidden = $("dedans-survol").hidden = true;
  }
  montrerToile(toile, (t * 1000) / Math.max(1, piste.duration_ms ?? 1));
}

/// Dessine la vue pour le morceau `piste`, dans la matière `m` ; appelée à
/// chaque image par la boucle du Parcours, tant que la vue est ouverte.
/// `pochette` : son image, si elle est lue (les toiles peintes y prennent
/// leurs couleurs).
function dedans(piste, m, pochette = null, point = null) {
  if (piste.path !== etat.chemin) charger(piste.path);
  etat.pochette = pochette;
  etat.portrait = portrait(piste, point);
  const cartel = m.toile ? m.toile.cartel : m.peinture ? etat.portrait.cartel : "";
  if (cartelEl.textContent !== cartel) cartelEl.textContent = cartel;
  changer(m);
  const t = position();
  if (m.toile) return dessinerToilePeinte(piste, t);
  if (etat.forme) suivreComparaison(t);
  majPhrase(t);
  majSurvol();
  dessinerJardin(t, m);
}

export { dedans };
