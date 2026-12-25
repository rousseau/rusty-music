// Les décors du jardin de « Dedans » (25 déc. 2026).
//
// Un décor : une image de fond, et tout ce qui s'y accorde (l'astre, la façon
// de fleurir, les grains qui s'éveillent avec les notes, la phrase). L'image
// est posée par l'utilisateur dans le dossier `decors/` des données
// (`decors.rs`) ; sans elle, le jardin est entièrement dessiné, de nuit ou au
// petit matin selon le thème.
//
// Le décor se choisit d'après le style et l'énergie de l'album entier : il ne
// change donc pas d'un morceau à l'autre. Un clic passe au suivant, et ce choix
// est retenu pour cet album.
//
// Hors de la chaîne d'exécution (`main.js`), comme `dedans.js`.
import { invoke, remonter } from "./socle.js";

const TOUR = 2 * Math.PI;
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");
const borne = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const entre = (a, b, u) => a + (b - a) * u;
/// Un hasard stable : la même graine sème toujours la même plante.
const alea = (a, b = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const ok = ([l, c, t], a = 1) => `oklch(${l} ${c} ${t} / ${a})`;

/* ------------------------------------------------------------ les décors */

// Couleurs en [clarté, chroma, angle]. `sol` : la hauteur de l'horizon dans
// l'image. `astre` : couleur, rayon, halo, force du halo ; sans astre, un
// faisceau de lumière. `mots` : une fleur s'ouvre, revient, un passage unique.
const FLEURS_VIVES = [
  [0.8, 0.15, 62], [0.74, 0.16, 5], [0.8, 0.11, 300], [0.88, 0.13, 100], [0.78, 0.11, 225], [0.76, 0.16, 35],
];
const mots = (cette, meme, unique) => ({
  mots: [`${cette} s'ouvre pour la première fois`, `${meme} revient`, `${unique} : on ne passe ici qu'une fois`],
});

const DECORS = {
  lavis: {
    nom: "Lavis", sol: 0.865, astre: ["#C4472E", 0.034, "214, 110, 70", 0.28], grains: "encre", fleur: "encre",
    tige: [0.33, 0.045, 260], herbe: [0.38, 0.03, 255], epi: "oklch(.36 .04 260)", brume: "244, 226, 184",
    fleurs: [[0.55, 0.19, 30], [0.36, 0.09, 265], [0.62, 0.13, 60], [0.5, 0.12, 350], [0.45, 0.07, 200], [0.58, 0.14, 45]],
    texte: "#1F2433", ombre: "#F3DFB0", fond: "rgb(255 244 216 / .69)",
    ...mots("Cette fleur d'encre", "La même fleur", "Des herbes"),
  },
  abysses: {
    nom: "Abysses", sol: 0.8, astre: null, grains: "bulles", fleur: "anemone", houle: 2.6,
    tige: [0.5, 0.08, 175], herbe: [0.42, 0.07, 185], epi: "oklch(.66 .08 170)", brume: "120, 220, 205",
    fleurs: [[0.78, 0.15, 40], [0.74, 0.16, 350], [0.84, 0.13, 95], [0.76, 0.13, 300], [0.82, 0.11, 200], [0.76, 0.16, 20]],
    texte: "#E4FFF6", ombre: "#002222", fond: "rgb(0 37 43 / .6)",
    ...mots("Cette anémone", "La même anémone", "Des algues"),
  },
  givre: {
    nom: "Givre", sol: 0.875, astre: ["#FFF6EE", 0.026, "255, 214, 196", 0.5], grains: "neige", fleur: "cristal",
    tige: [0.58, 0.035, 250], herbe: [0.62, 0.025, 245], epi: "oklch(.9 .015 240)", brume: "255, 255, 255",
    fleurs: [[0.62, 0.15, 255], [0.64, 0.17, 0], [0.6, 0.14, 300], [0.62, 0.11, 205], [0.68, 0.14, 50], [0.58, 0.12, 275]],
    texte: "#26344C", ombre: "#FFFFFF", fond: "rgb(255 255 255 / .66)",
    ...mots("Cette fleur de givre", "La même fleur de givre", "Des herbes gelées"),
  },
  exoplanete: {
    nom: "Exoplanète", sol: 0.86, astre: ["#FFD9C2", 0.03, "255, 170, 150", 0.34], lune: "#C9A0D8", grains: "etoiles", fleur: "bulbe",
    tige: [0.5, 0.09, 300], herbe: [0.44, 0.07, 320], epi: "oklch(.78 .1 190)", brume: "255, 170, 170",
    fleurs: [[0.86, 0.14, 185], [0.78, 0.2, 340], [0.88, 0.16, 110], [0.76, 0.16, 290], [0.84, 0.14, 60], [0.8, 0.13, 235]],
    texte: "#FFEDE6", ombre: "#1A0B2A", fond: "rgb(26 11 42 / .6)", etoile: "255, 240, 235",
    ...mots("Cette lueur", "La même lueur", "Des tiges sombres"),
  },
  papier: {
    nom: "Papier", sol: 0.875, astre: ["#FFF3DC", 0.05, null, 0], decoupe: true, grains: "confettis", fleur: "papier",
    tige: [0.42, 0.06, 150], herbe: [0.5, 0.06, 140], epi: "oklch(.93 .05 85)", brume: null,
    fleurs: [[0.66, 0.17, 35], [0.97, 0.02, 90], [0.5, 0.11, 255], [0.8, 0.14, 80], [0.58, 0.15, 5], [0.55, 0.09, 190]],
    texte: "#24331F", ombre: "#C3D1A2", fond: "rgb(246 239 214 / .8)",
    ...mots("Cette fleur découpée", "La même fleur", "Des feuilles"),
  },
  serre: {
    nom: "Serre", sol: 0.86, astre: ["#FFE9B8", 0.02, "255, 214, 140", 0.34], grains: "lucioles", fleur: "petales",
    tige: [0.55, 0.09, 145], herbe: [0.42, 0.06, 155], epi: "oklch(.76 .06 110)", brume: "190, 220, 180",
    fleurs: [[0.8, 0.15, 62], [0.74, 0.17, 5], [0.8, 0.12, 305], [0.9, 0.1, 100], [0.78, 0.11, 225], [0.76, 0.16, 35]],
    texte: "#F1F3DE", ombre: "#06110C", fond: "rgb(6 17 12 / .6)",
    ...mots("Cette fleur", "La même fleur", "De l'herbe"),
  },
};

/// Sans image : le jardin dessiné, de nuit, et au petit matin en thème clair.
const NUIT = {
  ciel: ["#10202E", "#23414A", "#4E6A5C"], collines: ["#1E3A40", "#1B3435", "#182C2A"], terre: ["#14231C", "#0A1310"],
  sol: 0.86, astre: ["#FFF3D6", 0.022, "255, 240, 205", 0.34], grains: "etoiles", etoile: "255, 246, 224", fleur: "petales",
  tige: [0.6, 0.07, 145], herbe: [0.58, 0.07, 164], epi: "oklch(.8 .05 110)", brume: null, fleurs: FLEURS_VIVES,
  texte: "#F4EEDF", ombre: "transparent", fond: "rgb(8 16 16 / .6)",
  ...mots("Cette fleur", "La même fleur", "De l'herbe"),
};
const JOUR = {
  ...NUIT, ciel: ["#BFD9DC", "#DDE8DA", "#F7E9CB"], collines: ["#B9CFC0", "#A3C0A8", "#8DB091"], terre: ["#6F9470", "#547A5B"],
  astre: ["#FFF9E6", 0.022, "255, 250, 225", 0.34], etoile: "255, 255, 255",
  tige: [0.45, 0.07, 145], herbe: [0.43, 0.07, 164], epi: "oklch(.55 .08 80)", fleurs: FLEURS_VIVES.map(([l, c, t]) => [l - 0.1, c, t]),
  texte: "#1C2B24", fond: "rgb(255 253 246 / .8)",
};

/* ------------------------------------------------------------ le choix */

// Du style au décor : [calme, énergique]. Le premier motif reconnu dans le nom
// de la famille l'emporte ; l'ordre compte (« folk rock » est du folk). Réparti
// pour qu'aucun décor ne couvre plus d'un tiers d'une vraie bibliothèque calme.
const STYLES = [
  [/jazz|blues|soul|swing|bossa|bop/i, "serre", "lavis"],
  [/[ée]lectro|techno|\bhouse|trance|ambient|synth|trip.hop|downtempo|drone|new age/i, "abysses", "exoplanete"],
  [/classi(cal|que)|baro(que|ck)|orchest|op[ée]ra|piano|chamber|chambre|soundtrack|bande originale|score|choral/i, "givre", "lavis"],
  [/folk|chanson|acousti|celt|country|songwriter|breton/i, "lavis", "papier"],
  [/m[ée]tal|industri|hardcore/i, "abysses", "exoplanete"],
  [/rock|punk|grunge/i, "givre", "lavis"],
  [/reggae|\bska\b|\bdub\b/i, "abysses", "papier"],
  [/\brap\b|hip.hop|funk|disco|latin|afr[io]|world|monde|\bpop\b/i, "serre", "papier"],
];
const CALMES = ["givre", "lavis", "abysses"];
const VIFS = ["papier", "exoplanete", "serre"];

/// Le décor d'un album : `style`, le nom de sa famille ; `vif`, plus énergique
/// que la moitié de la bibliothèque. Un style inconnu tire au sort, toujours
/// pareil pour la même `cle`.
function decorSelon(style, vif, cle) {
  const s = STYLES.find(([motif]) => motif.test(style));
  if (s) return s[vif ? 2 : 1];
  let n = 0;
  for (const c of cle) n = (n * 31 + c.codePointAt(0)) >>> 0;
  return (vif ? VIFS : CALMES)[n % 3];
}

const CLE_CHOIX = "rusty-music.decors";
const lireChoix = () => {
  try {
    return JSON.parse(localStorage.getItem(CLE_CHOIX)) ?? {};
  } catch {
    return {};
  }
};

const etat = {
  presents: null, // les décors dont l'image est là ; null : pas encore demandés
  images: new Map(), // nom → HTMLImageElement | null (en route, ou absente)
  choix: lireChoix(), // album → décor choisi d'un clic
  source: null, // les points d'où viennent `mediane` et `auto`
  mediane: 0.5,
  auto: new Map(), // album → décor trouvé
  cle: "",
  montre: null, // le dernier décor montré : il reste pendant que le suivant charge
};

const cleAlbum = (p, piste) => {
  const album = p?.album ?? piste.album;
  return album ? `${p?.album_artist ?? piste.album_artist ?? piste.artist ?? ""}\u0001${album}` : piste.path;
};

/// Le décor que l'application donne à l'album de `piste`.
function automatique(cle, p, points, familles) {
  if (etat.source !== points) {
    const e = [...points.values()].map((x) => x.energy).filter((x) => x != null).sort((a, b) => a - b);
    Object.assign(etat, { source: points, mediane: e[e.length >> 1] ?? 0.5, auto: new Map() });
  }
  if (!etat.auto.has(cle)) {
    const album = p?.album ? [...points.values()].filter((x) => cleAlbum(x, x) === cle) : p ? [p] : [];
    const voix = new Map();
    for (const x of album) voix.set(x.cluster, (voix.get(x.cluster) ?? 0) + 1);
    const famille = [...voix].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
    const e = album.map((x) => x.energy).filter((x) => x != null);
    const vif = e.length > 0 && e.reduce((a, b) => a + b, 0) / e.length > etat.mediane;
    etat.auto.set(cle, decorSelon(familles.get(famille) ?? "", vif, cle));
  }
  return etat.auto.get(cle);
}

/// L'image du décor `nom`, demandée au premier appel ; `null` en attendant.
function image(nom) {
  if (!etat.images.has(nom)) {
    etat.images.set(nom, null);
    invoke("decor", { nom }).then((src) => {
      if (!src) return;
      const img = new Image();
      img.onload = () => etat.images.set(nom, img);
      img.src = src;
    }).catch((e) => remonter(e, "decors : decor"));
  }
  return etat.images.get(nom);
}

/// Le décor à montrer pour `piste` (et son point de la carte `p`, s'il y en a).
function decorDe(piste, p, points, familles) {
  if (!etat.presents) {
    etat.presents = [];
    invoke("decors").then((d) => { etat.presents = d ?? []; }).catch((e) => remonter(e, "decors : decors"));
  }
  const dessine = document.documentElement.dataset.theme === "clair" ? JOUR : NUIT;
  if (!etat.presents.length || !points || !familles) return dessine; // la carte arrive
  etat.cle = cleAlbum(p, piste);
  const auto = automatique(etat.cle, p, points, familles);
  const voulu = [etat.choix[etat.cle], auto].find((n) => etat.presents.includes(n)) ?? etat.presents[0];
  const img = image(voulu);
  if (img && etat.montre?.id !== voulu) etat.montre = { ...DECORS[voulu], id: voulu, img };
  return etat.montre ?? dessine;
}

/// Passe au décor suivant, et le retient pour cet album. Revenir à celui de
/// l'application oublie le choix.
function decorSuivant() {
  const { presents, montre, cle } = etat;
  if (!montre || !presents.length) return;
  const suivant = presents[(presents.indexOf(montre.id) + 1) % presents.length];
  if (suivant === etat.auto.get(cle)) delete etat.choix[cle];
  else etat.choix[cle] = suivant;
  localStorage.setItem(CLE_CHOIX, JSON.stringify(etat.choix));
}

/* ------------------------------------------------------------ peindre */

const point = (g, x, y, r) => {
  g.beginPath();
  g.arc(x, y, r, 0, TOUR);
  g.fill();
};

function halo(g, x, y, r, rvb, force) {
  const d = g.createRadialGradient(x, y, 0, x, y, r);
  d.addColorStop(0, `rgba(${rvb}, ${force})`);
  d.addColorStop(0.3, `rgba(${rvb}, ${force * 0.4})`);
  d.addColorStop(1, `rgba(${rvb}, 0)`);
  g.fillStyle = d;
  point(g, x, y, r);
}

function aura(g, r, teinte, force) {
  const d = g.createRadialGradient(0, 0, 0, 0, 0, r);
  d.addColorStop(0, ok(teinte, force));
  d.addColorStop(1, ok(teinte, 0));
  g.fillStyle = d;
  point(g, 0, 0, r);
}

/// Le fond, et la hauteur de l'horizon. L'image couvre la vue, calée en bas, et
/// dérive à peine.
function peindreFond(g, W, H, d, h) {
  if (!d.img) return dessinerFond(g, W, H, d);
  const { naturalWidth: iw, naturalHeight: ih } = d.img;
  const k = Math.max(W / iw, H / ih) * 1.035, l = iw * k, a = ih * k;
  const derive = reduit.matches ? 0 : Math.sin(h / 16000) * W * 0.012;
  const haut = H - a * 0.995;
  g.drawImage(d.img, (W - l) / 2 + derive, haut, l, a);
  return haut + a * d.sol;
}

function dessinerFond(g, W, H, d) {
  const sol = H * d.sol;
  const degrade = (y0, y1, teintes) => {
    const q = g.createLinearGradient(0, y0, 0, y1);
    teintes.forEach((c, i) => q.addColorStop(i / (teintes.length - 1), c));
    return q;
  };
  g.fillStyle = degrade(0, sol, d.ciel);
  g.fillRect(0, 0, W, sol + 1);
  d.collines.forEach((c, n) => {
    g.fillStyle = c;
    g.beginPath();
    g.moveTo(0, sol + 1);
    for (let u = 0; u <= W + 14; u += 14) {
      g.lineTo(u, sol - H * (0.2 - 0.055 * n) * (0.45 + 0.3 * Math.sin((u / W) * 7 + n * 2.1) + 0.18 * Math.sin((u / W) * 17 + n * 5)));
    }
    g.lineTo(W + 14, sol + 1);
    g.fill();
  });
  g.fillStyle = degrade(sol, H, d.terre);
  g.fillRect(0, sol, W, H - sol);
  return sol;
}

/// L'astre à l'abscisse `x`, sur sa course ; sans astre, un faisceau venu de la
/// surface. `v` : le volume, `u` : l'avancée dans le morceau.
function peindreAstre(g, W, H, sol, x, d, v, u) {
  if (!d.astre) {
    g.save();
    g.globalCompositeOperation = "screen";
    const q = g.createLinearGradient(0, 0, 0, sol + H * 0.04);
    q.addColorStop(0, `rgba(150, 255, 230, ${0.07 + 0.09 * v})`);
    q.addColorStop(0.6, `rgba(150, 255, 230, ${0.04 + 0.06 * v})`);
    q.addColorStop(1, "rgba(150, 255, 230, 0)");
    g.fillStyle = q;
    for (let k = 1; k < 7; k++) {
      const e = (W * k) / 6;
      g.beginPath();
      g.moveTo(x - 0.03 * e, 0);
      g.lineTo(x + 0.03 * e, 0);
      g.lineTo(x + 0.13 * e, sol + H * 0.04);
      g.lineTo(x - 0.13 * e, sol + H * 0.04);
      g.fill();
    }
    g.restore();
    return;
  }
  const [couleur, rayon, rvb, force] = d.astre;
  const y = H * (0.41 - 0.15 * Math.sin(Math.PI * u)), r = Math.max(9, H * rayon);
  if (rvb) halo(g, x, y, H * 0.45, rvb, force + 0.25 * v);
  if (d.decoupe) {
    g.fillStyle = "rgba(50, 40, 10, .2)";
    point(g, x + 3, y + 4, r);
  }
  g.fillStyle = couleur;
  point(g, x, y, r);
  if (d.lune) {
    g.fillStyle = d.lune;
    point(g, x + r * 1.9, y - r * 1.1, r * 0.36);
  }
}

/// Les grains qui s'éveillent avec leur note : `n` son intensité, `a` et `b`
/// ses deux hasards, `i` son rang ; `h` ne bouge pas en mouvement réduit.
const GRAINS = {
  etoiles(g, { x, y, n, a, i, h, d }) {
    const scintille = 0.85 + 0.15 * Math.sin(h / 700 + i * 2.4);
    g.fillStyle = `rgba(${d.etoile}, ${(0.16 + 0.76 * n) * scintille})`;
    point(g, x, y, 0.7 + 1.5 * n * (0.5 + a));
  },
  bulles(g, { x, n, a, b, i, h, sol }) {
    const y = sol - ((h / (9000 + 7000 * a) + b) % 1) * sol;
    g.strokeStyle = `rgba(205, 255, 245, ${0.1 + 0.65 * n})`;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(x + Math.sin(h / 900 + i) * 6, y, 1.5 + 5 * n * (0.4 + a), 0, TOUR);
    g.stroke();
  },
  neige(g, { x, n, a, b, i, h, sol }) {
    g.fillStyle = `rgba(255, 255, 255, ${0.35 + 0.65 * n})`;
    point(g, x + Math.sin(h / 1700 + i) * 14, ((h / (15000 + 9000 * a) + b) % 1) * sol, 1 + 2.6 * n * (0.4 + a));
  },
  lucioles(g, { x, n, b, i, h, H, sol }) {
    if (n < 0.25) return;
    const lx = x + Math.sin(h / 2300 + i) * 22, ly = sol - H * (0.04 + 0.42 * b) + Math.cos(h / 1900 + i * 2) * 9;
    halo(g, lx, ly, 9 * n + 3, "255, 220, 130", 0.5 * n);
    g.fillStyle = `rgba(255, 240, 190, ${n})`;
    point(g, lx, ly, 1.4);
  },
  confettis(g, { x, n, a, b, i, h, sol }) {
    if (n < 0.3) return;
    g.save();
    g.translate(x, ((h / (21000 + 9000 * a) + b) % 1) * sol);
    g.rotate(h / 1500 + i);
    g.fillStyle = ok([0.97, 0.03, 90], 0.85 * n);
    g.fillRect(-3, -2, 6 * n, 4 * n);
    g.restore();
  },
  encre(g, { x, y, n, a, b, i }) {
    if (n < 0.35 || i >= 48) return;
    g.fillStyle = `rgba(45, 52, 85, ${0.4 * (n - 0.2)})`;
    point(g, x, y, 1 + 3.2 * n * b);
    point(g, x + 5 * a, y + 4, 0.8 * n);
  },
};

/// `note(n)` : l'intensité (0 à 1) de la note `n` (0 à 11) à cet instant.
function peindreGrains(g, W, H, sol, d, note, h) {
  const fixes = d.grains === "etoiles" || d.grains === "encre";
  for (let i = 0; i < 84; i++) {
    const a = alea(i, 21), b = alea(i, 22), x = a * W, y = b * H * 0.55 + 6;
    if (fixes && x < 340 && y < 190) continue; // la phrase est là
    GRAINS[d.grains](g, { x, y, a, b, i, n: note(i % 12), h: reduit.matches ? 0 : h, H, sol, d });
  }
}

function peindreBrume(g, W, H, sol, d, h) {
  if (!d.brume || reduit.matches) return;
  for (let i = 0; i < 5; i++) {
    const u = (h / (52000 + i * 9000) + alea(i, 31)) % 1;
    g.save();
    g.translate(entre(-W * 0.35, W * 1.35, u), sol - H * (0.03 + 0.1 * alea(i, 33)));
    g.scale(1, 0.2);
    halo(g, 0, 0, W * (0.2 + 0.1 * alea(i, 32)), d.brume, 0.24 * Math.sin(u * Math.PI));
    g.restore();
  }
}

/* ------------------------------------------------------------ fleurir */

function petale(g, L, B) {
  g.beginPath();
  g.moveTo(0, 0);
  g.bezierCurveTo(L * 0.35, -B * 1.25, L * 0.95, -B, L, 0);
  g.bezierCurveTo(L * 0.95, B, L * 0.35, B * 1.25, 0, 0);
  g.fill();
}

/// Une façon de fleurir par décor, dessinée autour de l'origine. `r` : rayon,
/// `o` : ouverture (0 à 1), `e` : espèce (0 à 5), `vif` : la musique qu'on
/// entend est la sienne, `teinte` : sa couleur, `i` : le rang de la plante.
const FLEURIR = {
  petales(g, { r, o, e, vif, teinte }) {
    const [l, c, t] = teinte, n = [13, 5, 6, 8, 5, 4][e], large = [0.17, 0.52, 0.3, 0.24, 0.42, 0.5][e];
    if (vif) aura(g, r * 3, teinte, 0.42);
    for (let k = 0; k < n; k++) {
      g.fillStyle = ok([l - (k % 2) * 0.06, c, t]);
      petale(g, r * o, r * large * (0.4 + 0.6 * o));
      g.rotate(TOUR / n);
    }
    g.fillStyle = ok([0.42, 0.09, t + 30]);
    point(g, 0, 0, r * 0.2 * o);
  },
  encre(g, { r, o, e, vif, teinte, i }) {
    const [l, c, t] = teinte, n = [5, 6, 4, 7, 5, 6][e];
    if (vif) aura(g, r * 2.5, [l + 0.1, c, t], 0.3);
    for (let k = 0; k < 2 * n; k++) {
      const couche = k < n ? 0 : 1, j = k % n;
      g.fillStyle = ok([l + couche * 0.05, c, t], vif ? 0.5 : 0.36);
      petale(g, r * o * (1.05 + 0.4 * alea(i + j, couche)), r * (0.38 + 0.2 * alea(j, couche + i)) * o);
      g.rotate(TOUR / n + (alea(i, j + couche * 9) - 0.5) * 0.3);
    }
    g.fillStyle = "oklch(.2 .03 265 / .85)";
    for (let k = 0; k < 5; k++) point(g, (alea(i, k) - 0.5) * r * 0.4 * o, (alea(k, i) - 0.5) * r * 0.4 * o, r * 0.055);
  },
  anemone(g, { r, o, e, vif, teinte, i, h }) {
    const [l, c, t] = teinte, n = [17, 13, 21, 15, 11, 19][e];
    if (vif) aura(g, r * 3.2, teinte, 0.4);
    g.lineWidth = r * 0.15;
    for (let k = 0; k < n; k++) {
      const a = -Math.PI * (0.02 + (0.96 * k) / (n - 1));
      const L = r * 1.5 * (0.55 + 0.45 * o) * (0.8 + 0.2 * Math.sin(k * 2.3));
      const dx = Math.cos(a) * (o + (1 - o) * 0.25) * L, dy = Math.sin(a) * L;
      const x = dx + (reduit.matches ? 0 : Math.sin(h / 700 + k * 0.8 + i) * 0.18 * r);
      g.strokeStyle = ok([l - 0.1 * (k % 2), c, t]);
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(dx * 0.7, dy * 0.35, x, dy);
      g.stroke();
      g.fillStyle = ok([l + 0.1, c * 0.6, t]);
      point(g, x, dy, r * 0.12);
    }
    g.fillStyle = ok([l - 0.22, c, t]);
    g.beginPath();
    g.ellipse(0, r * 0.06, r * 0.5, r * 0.32, 0, 0, TOUR);
    g.fill();
  },
  cristal(g, { r, o, e, vif, teinte }) {
    const [l, c, t] = teinte, L = r * 1.35 * o;
    const branches = [[0.45, 0.7], [0.4, 0.62, 0.82], [0.7], [0.3, 0.55, 0.8], [0.55, 0.85], [0.5, 0.75]][e];
    if (vif) aura(g, r * 3, [l + 0.15, c, t], 0.4);
    g.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k * TOUR) / 6, C = Math.cos(a) * L, S = Math.sin(a) * L;
      g.moveTo(0, 0);
      g.lineTo(C, S);
      for (const u of branches) {
        for (const cote of [-1, 1]) {
          const q = a + cote * 1.05, long = L * (1.05 - u) * 0.62;
          g.moveTo(C * u, S * u);
          g.lineTo(C * u + Math.cos(q) * long, S * u + Math.sin(q) * long);
        }
      }
    }
    // Un trait clair dessous : le cristal se détache de la neige comme du ciel.
    for (const [large, couleur] of [[2.8, ok([0.99, 0.01, t], 0.95)], [1.3, ok(teinte)]]) {
      g.lineWidth = large;
      g.strokeStyle = couleur;
      g.stroke();
    }
    g.fillStyle = ok(teinte);
    point(g, 0, 0, r * 0.16);
  },
  bulbe(g, { r, o, e, vif, teinte, i, h }) {
    const [l, c, t] = teinte, n = [3, 5, 1, 4, 6, 2][e];
    aura(g, r * (vif ? 3 : 1.9), teinte, vif ? 0.26 : 0.18);
    const bat = vif && !reduit.matches ? 1 + 0.09 * Math.sin(h / 260 + i) : 1;
    for (let k = 0; k < n; k++) {
      const a = (k * TOUR) / n + e, ecart = n > 1 ? r * 0.62 * o : 0, R = r * (n > 1 ? 0.46 : 0.85) * o * bat;
      const x = Math.cos(a) * ecart, y = Math.sin(a) * ecart;
      const q = g.createRadialGradient(x - R * 0.3, y - R * 0.3, 0, x, y, R);
      q.addColorStop(0, ok([0.98, 0.04, t]));
      q.addColorStop(0.45, ok(teinte));
      q.addColorStop(1, ok([l - 0.3, c, t + 25], 0.75));
      g.fillStyle = q;
      point(g, x, y, R);
    }
  },
  papier(g, { r, o, e, vif, teinte }) {
    const [l, c, t] = teinte, n = [8, 6, 5, 10, 7, 4][e], B = r * [0.3, 0.4, 0.5, 0.22, 0.34, 0.6][e];
    // Deux couches découpées, chacune avec son ombre portée.
    for (const [k, taille] of [[0, 1], [1, 0.7]]) {
      const L = r * 1.1 * o * taille;
      g.save();
      g.rotate((k * Math.PI) / n);
      g.fillStyle = "rgba(40, 30, 10, .2)";
      for (let j = 0; j < n; j++) {
        const a = 1 - (j * TOUR) / n;
        g.save();
        g.translate(2.6 * Math.cos(a), 2.6 * Math.sin(a));
        petale(g, L, B * taille);
        g.restore();
        g.rotate(TOUR / n);
      }
      for (let j = 0; j < n; j++) {
        g.fillStyle = ok([Math.min(0.985, l + k * 0.07 - (j % 2) * 0.025 + (vif ? 0.02 : 0)), c, t]);
        petale(g, L, B * taille);
        g.rotate(TOUR / n);
      }
      g.restore();
    }
    g.fillStyle = "oklch(.86 .13 88)";
    point(g, 0, 0, r * 0.2 * o);
  },
};

export {
  FLEURIR, alea, borne, decorDe, decorSelon, decorSuivant, entre, ok, peindreAstre, peindreBrume, peindreFond, peindreGrains, point,
};
