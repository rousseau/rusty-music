// « Dedans » : comment le morceau en cours est construit (24 déc. 2026).
//
// Un affichage du Parcours (`parcours.js`), qui remplace la courbe d'énergie :
// elle comparait les morceaux entre eux, et ne disait rien d'un album calme.
// Ici, tout vient du morceau lui-même :
//  - ses passages, lettrés A, B, C ; un arc relie chaque passage à sa reprise
//    (d'après The Shape of Song, Martin Wattenberg, 2001). Clic sur un
//    passage : y aller. Clic sur un arc, ou « Comparer » : entendre le premier
//    puis son retour ;
//  - l'accord entendu, en ruban sous les passages et sur un réseau de notes où
//    deux voisines s'accordent (quintes à l'horizontale, tierces en biais) ;
//  - deux lignes de repères, pas plus : trop expliquer gâche l'écoute.
//
// Tout est calculé d'avance par le moteur (`forme_lecture`, `forme.rs`), lu à
// la tête de lecture : rien n'écoute le son. Lettres et accords sont des
// estimations, et la vue le dit.
//
// Hors de la chaîne d'exécution (`main.js`) : ce module déclare, et ne dessine
// qu'à l'appel de `dedans` par la boucle du Parcours.
import { $, fileAttente, invoke, remonter } from "./socle.js";
import { couleursFamilles } from "./familles.js";
import { lecture, transport } from "./etat-lecture.js";
import { deplacerLecture } from "./etabli-stems.js";

const NOTES = ["Do", "Do♯", "Ré", "Mi♭", "Mi", "Fa", "Fa♯", "Sol", "La♭", "La", "Si♭", "Si"];
const POLICE = "system-ui, sans-serif";
const M = 22; // marge intérieure du canevas
const PIED = 70; // hauteur des passages et des accords, sous les arcs
const EXTRAIT_S = 8; // durée de chaque extrait comparé

const cvForme = $("dedans-forme");
const cvNotes = $("dedans-notes");
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

const etat = {
  chemin: null, // le morceau dont on tient (ou attend) la forme
  forme: null,
  attente: "", // ce qu'on dit tant qu'il n'y a pas de forme à dessiner
  jeton: 0,
  arcs: [],
  survol: null,
  compare: null, // { arc, duree, retour, sautA } ; `sautA` : quand on y est allé, Infinity en route
  accord: null, // le triangle éclairé, pour choisir le suivant près de lui
  trace: [],
  taille: "",
  cle: "",
};

const lettre = (k) => (k < 26 ? String.fromCharCode(65 + k) : `${String.fromCharCode(65 + (k % 26))}′`);
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const nomAccord = (a) => `${NOTES[a.fondamentale]} ${a.mineur ? "mineur" : "majeur"}`;

/* ------------------------------------------------------------ données */

async function charger(chemin) {
  const jeton = ++etat.jeton;
  Object.assign(etat, {
    chemin, forme: null, arcs: [], survol: null, compare: null, accord: null, trace: [], cle: "",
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
  // Chaque passage, relié au précédent de même lettre. Les grands arcs d'abord :
  // les petits se dessinent, et se cliquent, par-dessus.
  const p = forme.passages;
  p.forEach((q, j) => {
    const i = p.findLastIndex((x, k) => k < j && x.famille === q.famille);
    if (i >= 0) etat.arcs.push({ de: p[i], a: q, i, j });
  });
  etat.arcs.sort((x, y) => (y.a.fin_s - y.de.debut_s) - (x.a.fin_s - x.de.debut_s));
}

/// Où en est la lecture, en secondes, extrapolé depuis le dernier relevé (du
/// lecteur, ou des pistes séparées quand ce sont elles qui jouent).
function position() {
  const l = lecture.stems.charges ? lecture.stems : lecture;
  const joue = transport.veutJouer && l.lueA !== undefined;
  const ms = (l.positionMs ?? 0) + (joue ? Math.max(0, performance.now() - l.lueA) : 0);
  return Math.min(ms / 1000, etat.forme?.duree_s ?? Infinity);
}

/// Va à `s` secondes. La position est notée sans attendre le sondage : l'arc et
/// les repères répondent au clic.
async function aller(s) {
  const duree = fileAttente.pistes.find((x) => x.path === etat.chemin)?.duration_ms;
  if (!duree) return;
  await deplacerLecture((s * 1000) / duree);
  const l = lecture.stems.charges ? lecture.stems : lecture;
  l.positionMs = s * 1000;
  l.lueA = performance.now();
}

const rangPassage = (t) => {
  const p = etat.forme.passages;
  const i = p.findIndex((x) => t < x.fin_s);
  return i < 0 ? p.length - 1 : i;
};
const rangAccord = (t) => Math.max(0, etat.forme.accords.findLastIndex((a) => a.debut_s <= t));

/* ------------------------------------------------------------ comparer */

/// Fait entendre le début d'un passage, puis celui de sa reprise.
async function comparer(arc) {
  const long = (p) => p.fin_s - p.debut_s;
  etat.compare = { arc, duree: Math.min(EXTRAIT_S, long(arc.de), long(arc.a)), retour: false, sautA: Infinity };
  await aller(arc.de.debut_s);
  if (etat.compare) etat.compare.sautA = performance.now();
}

/// Passe du premier extrait au second, puis laisse la lecture continuer. Un
/// saut fait ailleurs (barre de lecture, touches) met fin à la comparaison.
function suivreComparaison(t) {
  const c = etat.compare;
  // Un sondage parti avant le saut peut encore rapporter l'ancienne position.
  if (!c || !(performance.now() - c.sautA > 800)) return;
  const d = (c.retour ? c.arc.a : c.arc.de).debut_s;
  if (t < d - 1.5 || t > d + c.duree + 1.5) etat.compare = null;
  else if (t >= d + c.duree) {
    if (c.retour) etat.compare = null;
    else {
      c.retour = true;
      c.sautA = Infinity;
      aller(c.arc.a.debut_s)
        .catch((e) => {
          etat.compare = null;
          remonter(e, "dedans : comparer");
        })
        .finally(() => { c.sautA = performance.now(); });
    }
  }
}

/* ------------------------------------------------------------ dessin */

function couleurs() {
  const s = getComputedStyle(document.documentElement);
  const v = (n) => s.getPropertyValue(n).trim();
  const clair = document.documentElement.dataset.theme === "clair";
  return {
    panel: v("--panel"), panel2: v("--panel2"), line: v("--line"), txt: v("--txt"), mut: v("--mut"),
    sur: clair ? "#FFFFFF" : "#14120E", clair, teintes: couleursFamilles(),
  };
}

/// La couleur d'une note : le cercle des quintes sur le cercle des teintes, si
/// bien que deux notes qui s'accordent ont des couleurs proches.
const teinteNote = (n, c, a = 1, mineur = false) =>
  `oklch(${(c.clair ? 0.6 : 0.76) - (mineur ? 0.14 : 0)} 0.13 ${((n * 7) % 12) * 30 + 25} / ${a})`;

function toile(cv) {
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
  g.clearRect(0, 0, r.width, r.height);
  return [g, r.width, r.height];
}

function dessinerForme(t, c) {
  const z = toile(cvForme);
  if (!z) return;
  const [g, W, H] = z;
  g.textBaseline = "alphabetic";
  if (!etat.forme) {
    g.fillStyle = c.mut;
    g.font = `13px ${POLICE}`;
    g.textAlign = "center";
    g.fillText(etat.attente, W / 2, H / 2, W - 2 * M);
    g.textAlign = "left";
    return;
  }
  const f = etat.forme;
  const X = (s) => M + (s / f.duree_s) * (W - 2 * M);
  const base = H - PIED, haut = Math.max(20, base - 24);
  const ici = etat.compare ? (etat.compare.retour ? etat.compare.arc.j : etat.compare.arc.i) : rangPassage(t);
  const teinte = (p) => c.teintes[p.famille % c.teintes.length];
  const plusLong = Math.max(f.duree_s * 0.4, ...etat.arcs.map((a) => a.a.fin_s - a.de.debut_s));

  for (const a of etat.arcs) {
    const x1 = X(a.de.debut_s), x2 = X(a.de.fin_s), x3 = X(a.a.debut_s), x4 = X(a.a.fin_s);
    const ho = haut * ((a.a.fin_s - a.de.debut_s) / plusLong) ** 0.8;
    const ro = (x4 - x1) / 2, ri = Math.max(0, (x3 - x2) / 2), hi = ho * Math.min(0.96, ri / ro);
    const p = new Path2D();
    p.ellipse((x1 + x4) / 2, base, ro, ho, 0, Math.PI, 2 * Math.PI);
    p.ellipse((x2 + x3) / 2, base, ri, hi, 0, 2 * Math.PI, Math.PI, true);
    p.closePath();
    a.trace = p;
    const vif = etat.compare ? a === etat.compare.arc : a.i === ici || a.j === ici;
    g.globalAlpha = etat.survol === a ? 0.85 : vif ? 0.62 : t > a.a.debut_s ? 0.3 : 0.15;
    g.fillStyle = teinte(a.a);
    g.fill(p);
    // Un point file du premier passage vers son retour.
    if (vif && !reduit.matches && transport.veutJouer) {
      const an = Math.PI * (1 + ((performance.now() / 2600) % 1));
      const m1 = (x1 + x2) / 2, m2 = (x3 + x4) / 2;
      g.globalAlpha = 1;
      g.fillStyle = c.txt;
      g.beginPath();
      g.arc((m1 + m2) / 2 + (Math.cos(an) * (m2 - m1)) / 2, base + (Math.sin(an) * (ho + hi)) / 2, 3.5, 0, 2 * Math.PI);
      g.fill();
    }
  }
  g.globalAlpha = 1;
  if (!etat.arcs.length) {
    g.fillStyle = c.mut;
    g.font = `13px ${POLICE}`;
    g.textAlign = "center";
    g.fillText("Aucune reprise trouvée : ce morceau avance sans revenir en arrière.", W / 2, base / 2, W - 2 * M);
    g.textAlign = "left";
  }

  f.passages.forEach((p, i) => {
    const x = X(p.debut_s) + 1, w = Math.max(1, X(p.fin_s) - X(p.debut_s) - 2);
    g.globalAlpha = i === ici ? 1 : 0.55;
    g.fillStyle = teinte(p);
    g.fillRect(x, base + 2, w, 34);
    g.globalAlpha = 1;
    if (w > 16) {
      g.fillStyle = c.sur;
      g.font = `600 14px ${POLICE}`;
      g.fillText(lettre(p.famille), x + 6, base + 19);
    }
  });
  // Le volume, au pied des passages.
  g.globalAlpha = 0.35;
  g.fillStyle = c.txt;
  g.beginPath();
  g.moveTo(X(0), base + 36);
  f.energie.forEach((e, i) => g.lineTo(X(Math.min(f.duree_s, i / 2)), base + 36 - (e / 255) * 14));
  g.lineTo(X(f.duree_s), base + 36);
  g.fill();
  f.accords.forEach((a, i) => {
    const fin = f.accords[i + 1]?.debut_s ?? f.duree_s;
    g.globalAlpha = a.debut_s <= t ? 1 : 0.5;
    g.fillStyle = teinteNote(a.fondamentale, c, 1, a.mineur);
    g.fillRect(X(a.debut_s), base + 42, Math.max(1, X(fin) - X(a.debut_s) - 0.6), 12);
  });
  g.globalAlpha = 1;
  g.fillStyle = c.txt;
  g.fillRect(X(t) - 1, base - 8, 2, 66);
  g.beginPath();
  g.arc(X(t), base - 9, 4.5, 0, 2 * Math.PI);
  g.fill();
}

/// Le réseau des notes : une quinte vers la droite, une tierce majeure en
/// montant à droite. Un accord parfait y est un triangle, majeur pointe en
/// haut, mineur pointe en bas ; deux accords voisins ont deux notes communes.
function dessinerNotes(t, c) {
  const z = toile(cvNotes);
  if (!z || !etat.forme) return;
  const [g, W, H] = z;
  const f = etat.forme;
  const u = Math.max(34, Math.min(W / 7.2, H / 3.6));
  const P = (i, j) => [W / 2 + (i + j / 2) * u, H / 2 + 8 - j * u * 0.866];
  const taille = `${W}x${H}`;
  if (taille !== etat.taille) Object.assign(etat, { taille, accord: null, trace: [] });

  const noeuds = [];
  const J = Math.ceil(H / u), I = Math.ceil(W / u) + J;
  for (let j = -J; j <= J; j++) {
    for (let i = -I; i <= I; i++) {
      const [x, y] = P(i, j);
      if (x > -u && x < W + u && y > -u && y < H + u) noeuds.push({ i, j, x, y, n: (((7 * i + 4 * j + 2) % 12) + 12) % 12 });
    }
  }
  g.strokeStyle = c.line;
  g.lineWidth = 1;
  g.beginPath();
  for (const { i, j, x, y } of noeuds) {
    for (const [a, b] of [[1, 0], [0, 1], [-1, 1]]) {
      g.moveTo(x, y);
      g.lineTo(...P(i + a, j + b));
    }
  }
  g.stroke();

  const accord = f.accords[rangAccord(t)];
  if (accord) {
    const cle = `${accord.fondamentale}${accord.mineur}`;
    if (etat.accord?.cle !== cle) {
      const o = etat.accord ?? { x: W / 2, y: H / 2 };
      // Le même accord existe à plusieurs endroits du réseau : le plus proche
      // du précédent, sans s'éloigner du centre.
      const cout = (q) => Math.hypot(q.x - o.x, q.y - o.y) + 0.8 * Math.hypot(q.x - W / 2, q.y - H / 2);
      const [proche] = noeuds
        .filter((q) => q.n === accord.fondamentale)
        .map(({ i, j }) => {
          const s = [P(i, j), P(i + 1, j), accord.mineur ? P(i + 1, j - 1) : P(i, j + 1)];
          return { s, x: (s[0][0] + s[1][0] + s[2][0]) / 3, y: (s[0][1] + s[1][1] + s[2][1]) / 3, cle };
        })
        // Entier à l'écran, et pas sous le nom de l'accord (en haut à gauche).
        .filter((q) => q.s.every(([x, y]) => x > 8 && x < W - 8 && y > 8 && y < H - 8 && (x > 170 || y > 40)))
        .sort((a, b) => cout(a) - cout(b));
      if (proche) {
        etat.accord = proche;
        etat.trace.push(proche);
        if (etat.trace.length > 9) etat.trace.shift();
      }
    }
    if (etat.accord) {
      g.fillStyle = teinteNote(accord.fondamentale, c, 0.85, accord.mineur);
      g.beginPath();
      etat.accord.s.forEach((q) => g.lineTo(...q));
      g.fill();
    }
  }
  g.strokeStyle = c.txt;
  g.lineWidth = 2;
  etat.trace.forEach((q, k) => {
    if (!k) return;
    g.globalAlpha = (k / etat.trace.length) * 0.55;
    g.beginPath();
    g.moveTo(etat.trace[k - 1].x, etat.trace[k - 1].y);
    g.lineTo(q.x, q.y);
    g.stroke();
  });
  g.globalAlpha = 1;

  const k = Math.min(f.notes.length / 12 - 1, Math.floor(t * 2)) * 12;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = `600 12px ${POLICE}`;
  for (const { x, y, n } of noeuds) {
    const v = (f.notes[k + n] ?? 0) / 255;
    g.fillStyle = c.panel2;
    g.beginPath();
    g.arc(x, y, u * 0.23, 0, 2 * Math.PI);
    g.fill();
    g.fillStyle = teinteNote(n, c, v);
    g.beginPath();
    g.arc(x, y, u * (0.2 + 0.12 * v), 0, 2 * Math.PI);
    g.fill();
    g.fillStyle = v > 0.6 ? c.sur : c.mut;
    g.fillText(NOTES[n], x, y + 1);
  }
  g.textAlign = "left";
  g.textBaseline = "alphabetic";
}

/* ------------------------------------------------------------ repères */

function volumeMoyen(p) {
  const v = etat.forme.energie.slice(Math.floor(p.debut_s * 2), Math.max(1, Math.ceil(p.fin_s * 2)));
  return v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
}

/// L'accord qui dure le plus dans un passage.
function accordPrincipal(p) {
  const { accords, duree_s } = etat.forme;
  const durees = new Map();
  accords.forEach((a, i) => {
    const d = Math.min(accords[i + 1]?.debut_s ?? duree_s, p.fin_s) - Math.max(a.debut_s, p.debut_s);
    if (d > 0) durees.set(nomAccord(a), (durees.get(nomAccord(a)) ?? 0) + d);
  });
  return [...durees].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/// Le titre et la ligne du passage `i`.
function direPassage(i) {
  const p = etat.forme.passages[i];
  const memes = etat.forme.passages.filter((x) => x.famille === p.famille);
  const n = memes.indexOf(p) + 1, L = lettre(p.famille);
  const suite = memes.length - 1;
  if (n > 1) {
    const avant = memes[n - 2], v = volumeMoyen(p) / Math.max(1, volumeMoyen(avant));
    const force = v > 1.15 ? ", plus fort ici" : v < 0.87 ? ", plus doux ici" : "";
    return [`Le passage ${L} revient`, `${n}ᵉ fois sur ${memes.length}, déjà entendu à ${mmss(avant.debut_s)}${force}.`];
  }
  const titre = i === 0 ? "Le morceau s'ouvre sur A" : `Du nouveau : passage ${L}`;
  if (!suite) return [titre, "On ne l'entend qu'une fois."];
  return [titre, suite > 1 ? `Il reviendra ${suite} fois, d'abord à ${mmss(memes[1].debut_s)}.` : `Il reviendra à ${mmss(memes[1].debut_s)}.`];
}

function majReperes(t) {
  const f = etat.forme;
  $("dedans-bas").hidden = !f;
  if (!f) return;
  const accord = f.accords[rangAccord(t)];
  const nom = accord ? nomAccord(accord) : "";
  if ($("dedans-accord").textContent !== nom) $("dedans-accord").textContent = nom;

  const rang = rangPassage(t), suivant = f.passages[rang + 1];
  if (suivant) {
    const texte = `Passage ${lettre(suivant.famille)}, dans ${mmss(Math.max(0, suivant.debut_s - t))}`;
    if ($("dedans-suivant").textContent !== texte) $("dedans-suivant").textContent = texte;
  }
  const c = etat.compare;
  const i = c ? (c.retour ? c.arc.j : c.arc.i) : rang;
  const cle = `${etat.jeton}:${i}:${c ? c.retour : ""}`;
  if (cle === etat.cle) return;
  etat.cle = cle;
  const p = f.passages[i];
  const [titre, ligne] = c
    ? [c.retour ? "Maintenant, son retour" : "D'abord, la première fois", `Passage ${lettre(p.famille)}, à ${mmss(p.debut_s)}.`]
    : direPassage(i);
  $("dedans-titre").textContent = titre;
  $("dedans-ligne").textContent = ligne;
  const principal = accordPrincipal(p);
  $("dedans-harmonie").textContent = principal ? `Accord le plus présent : ${principal}.` : "";
  const reprise = etat.arcs.some((a) => a.j === i);
  $("dedans-comparer").hidden = !c && !reprise;
  $("dedans-comparer").textContent = c ? "Arrêter la comparaison" : "Comparer";
  $("dedans-suivant").hidden = !!c || !suivant;
}

/* ------------------------------------------------------------ gestes */

const proteger = (f) => (e) => Promise.resolve(f(e)).catch((err) => {
  etat.compare = null;
  remonter(err, "dedans");
});

function arcSous(e) {
  const r = cvForme.getBoundingClientRect(), dpr = cvForme.width / r.width;
  const x = e.clientX - r.left, y = e.clientY - r.top;
  const g = cvForme.getContext("2d");
  const pied = y > r.height - PIED;
  // `isPointInPath` attend des pixels du canevas, et le tracé suit l'échelle.
  const arc = pied ? null : etat.arcs.findLast((a) => a.trace && g.isPointInPath(a.trace, x * dpr, y * dpr));
  const t = ((x - M) / (r.width - 2 * M)) * (etat.forme?.duree_s ?? 0);
  return { arc: arc ?? null, pied, accords: y > r.height - PIED + 38, t };
}
cvForme.addEventListener("pointermove", (e) => {
  const s = arcSous(e);
  etat.survol = s.arc;
  cvForme.style.cursor = etat.forme && (s.arc || s.pied) ? "pointer" : "default";
});
cvForme.addEventListener("pointerleave", () => { etat.survol = null; });
cvForme.addEventListener("click", proteger(async (e) => {
  if (!etat.forme) return;
  const s = arcSous(e);
  if (s.arc) return comparer(s.arc);
  if (!s.pied) return;
  etat.compare = null;
  const t = Math.min(etat.forme.duree_s - 0.5, Math.max(0, s.t));
  await aller(s.accords ? t : etat.forme.passages[rangPassage(t)].debut_s);
}));
$("dedans-comparer").addEventListener("click", proteger(async () => {
  if (etat.compare) {
    etat.compare = null;
    return;
  }
  const i = rangPassage(position());
  const arc = etat.arcs.find((a) => a.j === i);
  if (arc) await comparer(arc);
}));
$("dedans-suivant").addEventListener("click", proteger(async () => {
  const p = etat.forme?.passages[rangPassage(position()) + 1];
  if (p) await aller(p.debut_s);
}));

/// Dessine la vue pour le morceau `chemin` ; appelée à chaque image par la
/// boucle du Parcours, tant que la vue est ouverte.
function dedans(chemin) {
  if (chemin !== etat.chemin) charger(chemin);
  const c = couleurs();
  const t = position();
  if (etat.forme) suivreComparaison(t);
  majReperes(t);
  dessinerForme(t, c);
  dessinerNotes(t, c);
}

export { dedans };
