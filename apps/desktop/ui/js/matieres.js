// Les ambiances du Parcours (25 déc. 2026). Cinq sont des matières pour le
// jardin de « Dedans » : cyanotype, encre, manière noire, risographie,
// aquarelle. Quatre ont leur propre monde, sans fleurs (`mondes.js`) : une
// ville la nuit, des abysses, une mer en estampe, des papiers découpés.
//
// Des images de fond générées avaient été essayées : belles seules, elles
// juraient avec les plantes dessinées par-dessus. Ici une seule matière fait
// toute l'image, et c'est elle qui montre le temps : la musique développe
// l'épreuve, peint, éclaire, imprime ou colore. Les autres vues du Parcours en
// prennent les couleurs et la police, et le spectrogramme de la barre de
// lecture la matière, tant que le Parcours est ouvert (`lecteur.js`).
//
// L'ambiance se choisit d'après le style et l'énergie de l'album entier : elle
// ne change donc pas d'un morceau à l'autre. On peut en choisir une autre dans
// la barre du Parcours ; elle est retenue pour cet album.
//
// Hors de la chaîne d'exécution (`main.js`), comme `dedans.js`.
import { SOMMET, fragment } from "./matieres-shader.js";
import { alea, borne, entre } from "./plantes.js";
import { remonter } from "./socle.js";

// `haut` : la taille des plantes (part de la vue), `pas` : leur écart moyen,
// `gros` : la taille des fleurs. `presentes` : tout est là dès le début, la
// matière révèle ; sinon les plantes poussent. `mots` : un motif s'ouvre,
// revient, ne passe qu'une fois. `rampe` : le spectrogramme, du silence au
// plus fort ; `attente` : ce qui n'est pas encore joué, si ce n'est pas la
// même en plus pâle. `encres` : le corps et les deux fleurs, sans WebGL ; les
// autres vues s'en servent aussi. `monde` : ce qu'on y voit, si ce n'est pas le
// jardin.
const MATIERES = {
  cyanotype: {
    nom: "Cyanotype", haut: 0.74, pas: 38, presentes: true, fond: "#0B2447", texte: "#F3F6F2", accent: "#8FB7D9",
    encres: ["#C9D8E2", "#F3F6F2", "#E8E2C4"],
    mots: ["Une empreinte nouvelle", "La même empreinte revient", "Un passage unique"],
    rampe: [[0, 14, 42, 88], [0.35, 30, 78, 134], [0.7, 142, 180, 205], [1, 244, 246, 238]],
    attente: [[0, 198, 199, 160], [1, 232, 232, 206]],
  },
  encre: {
    nom: "Encre", haut: 0.74, pas: 46, fond: "#E9E1CF", texte: "#1B1A1C", accent: "#C23A22",
    encres: ["#1B1A1C", "#C23A22", "#2B3861"],
    mots: ["Un motif paraît", "Le motif revient", "Une herbe, une seule fois"],
    rampe: [[0, 233, 225, 207], [0.4, 190, 182, 168], [0.75, 74, 70, 72], [1, 20, 19, 22]],
  },
  noire: {
    nom: "Manière noire", haut: 0.74, pas: 33, presentes: true, fond: "#0C0A0A", texte: "#EBDDBF", accent: "#D99A4E",
    encres: ["#6B5F4C", "#C4604A", "#C9A45C"],
    mots: ["Une fleur sort de l'ombre", "Elle était déjà là", "On ne passe ici qu'une fois"],
    rampe: [[0, 12, 10, 10], [0.45, 52, 40, 32], [0.75, 160, 116, 70], [1, 246, 228, 190]],
  },
  riso: {
    nom: "Risographie", haut: 0.74, pas: 56, gros: 1.55, fond: "#F3EBD9", texte: "#1D3A8A", accent: "#FF4F5E",
    encres: ["#1D3A8A", "#FF4F5E", "#F2B51D"],
    mots: ["Nouveau motif !", "Encore lui !", "Un passage unique"],
    rampe: [[0, 243, 235, 217], [0.45, 255, 170, 150], [0.7, 255, 79, 94], [1, 29, 58, 138]],
  },
  aquarelle: {
    nom: "Aquarelle", haut: 0.72, pas: 42, crayon: true, fond: "#F6F2EA", texte: "#3A3547", accent: "#B0476A",
    encres: ["#4F7560", "#C93A5C", "#5C58B0"],
    mots: ["Une couleur nouvelle", "La même couleur revient", "De l'herbe, une seule fois"],
    rampe: [[0, 246, 242, 234], [0.35, 214, 206, 226], [0.65, 176, 110, 150], [1, 64, 48, 104]],
  },
  ville: {
    nom: "Ville, la nuit", monde: "ville", haut: 0.74, pas: 40, fond: "#0A0B1C", texte: "#F7E9D6", accent: "#FFB04A",
    encres: ["#8A86B8", "#FFB04A", "#FF5C94"],
    mots: ["Une rue s'allume", "On repasse par ici", "Une rue, une seule fois"],
    rampe: [[0, 10, 11, 28], [0.35, 62, 32, 84], [0.65, 232, 78, 112], [0.85, 255, 176, 74], [1, 255, 240, 206]],
  },
  abysses: {
    nom: "Abysses", monde: "abysses", haut: 0.74, pas: 40, fond: "#04202F", texte: "#DDF5EE", accent: "#7FE5CC",
    encres: ["#3E8C8C", "#7FE5CC", "#FF8A90"],
    mots: ["Une lueur monte", "La même lueur revient", "Rien qu'une algue qui passe"],
    rampe: [[0, 3, 20, 33], [0.4, 10, 78, 98], [0.75, 88, 206, 184], [1, 236, 255, 240]],
  },
  estampe: {
    nom: "Estampe", monde: "mer", haut: 0.74, pas: 46, fond: "#EFE6CF", texte: "#18203A", accent: "#C4402A",
    encres: ["#1F3A5C", "#C4402A", "#3F7F96"],
    mots: ["Un vol passe au large", "Le même vol revient", "Un rocher, puis plus rien"],
    rampe: [[0, 239, 230, 207], [0.35, 158, 190, 186], [0.7, 44, 96, 134], [1, 18, 32, 64]],
  },
  papiers: {
    nom: "Papiers découpés", monde: "papiers", haut: 0.74, pas: 50, fond: "#F6EDDD", texte: "#2A2422", accent: "#D8432A",
    encres: ["#1F3F93", "#DE4B2B", "#EAAE2C"],
    mots: ["Une nouvelle découpe", "La même découpe !", "Un papier nu, une fois"],
    rampe: [[0, 246, 237, 221], [0.3, 239, 165, 174], [0.55, 234, 174, 44], [0.78, 222, 75, 43], [1, 31, 63, 147]],
  },
  // Les toiles peintes par le morceau (`atelier.js`) : `peinture`, la manière.
  coulures: {
    nom: "Coulures", peinture: "coulures", fond: "#DDD3BF", texte: "#1E1A16", accent: "#B5532A",
    encres: ["#1E1A16", "#B5532A", "#3E607A"],
    mots: ["Un pot s'ouvre", "Le même pot revient", "Un geste, une seule fois"],
    rampe: [[0, 221, 211, 191], [0.4, 196, 160, 110], [0.75, 150, 70, 40], [1, 30, 26, 22]],
  },
  lavis: {
    nom: "Lavis", peinture: "lavis", fond: "#F4EFE4", texte: "#2A3140", accent: "#4C7FA6",
    encres: ["#2A3140", "#4C7FA6", "#C98A6A"],
    mots: ["Une couleur fuse", "La même couleur revient", "Une tache, une seule fois"],
    rampe: [[0, 244, 239, 228], [0.4, 190, 208, 220], [0.75, 96, 134, 170], [1, 34, 44, 66]],
  },
  signes: {
    nom: "Signes", peinture: "signes", fond: "#F0E8D2", texte: "#161616", accent: "#D8432A",
    encres: ["#161616", "#D8432A", "#2B4FA8"],
    mots: ["Un astre se lève", "Le même astre revient", "Un signe, une seule fois"],
    rampe: [[0, 240, 232, 210], [0.35, 240, 200, 80], [0.7, 216, 67, 42], [1, 22, 22, 22]],
  },
  couteau: {
    nom: "Couteau", peinture: "couteau", fond: "#C9D3DB", texte: "#1C2430", accent: "#C2432A",
    encres: ["#34506E", "#C2432A", "#8A7A5A"],
    mots: ["Un pan se pose", "Le même pan revient", "Une touche, une seule fois"],
    rampe: [[0, 201, 211, 219], [0.4, 120, 150, 170], [0.75, 52, 80, 110], [1, 24, 30, 44]],
  },
  croquis: {
    nom: "Croquis", peinture: "croquis", fond: "#E7D8B6", texte: "#4A2416", accent: "#A2452A",
    encres: ["#7A3320", "#A2452A", "#4A3A2A"],
    mots: ["Une étude commence", "La même étude, reprise", "Une note en marge"],
    rampe: [[0, 231, 216, 182], [0.4, 205, 160, 120], [0.75, 150, 74, 46], [1, 70, 32, 20]],
  },
  ecume: {
    nom: "Écume", peinture: "ecume", fond: "#E9DDBF", texte: "#16233F", accent: "#27508C",
    encres: ["#1D3A6B", "#27508C", "#C9785A"],
    mots: ["Une vague se lève", "La même vague revient", "Une écume, puis plus rien"],
    rampe: [[0, 233, 221, 191], [0.4, 150, 180, 190], [0.75, 39, 80, 140], [1, 18, 28, 60]],
  },
  impression: {
    nom: "Impression", peinture: "impression", fond: "#D9D4CC", texte: "#2B2A3A", accent: "#B4542E",
    encres: ["#4E6C8A", "#B4542E", "#5E7E50"],
    mots: ["Une lumière se pose", "La même lumière revient", "Un reflet, une seule fois"],
    rampe: [[0, 217, 212, 204], [0.4, 170, 180, 200], [0.75, 200, 120, 90], [1, 50, 48, 80]],
  },
  construction: {
    nom: "Construction", peinture: "construction", fond: "#E8E2D2", texte: "#1D1B18", accent: "#6B6457",
    encres: ["#1D1B18", "#6B6457", "#A39A88"],
    mots: ["Un chantier s'ouvre", "On revient sur ce chantier", "Un escalier, une seule fois"],
    rampe: [[0, 232, 226, 210], [0.4, 170, 164, 150], [0.75, 90, 84, 76], [1, 26, 24, 22]],
  },
  silhouettes: {
    nom: "Silhouettes", peinture: "silhouettes", fond: "#F2EEE4", texte: "#141210", accent: "#A3271C",
    encres: ["#141210", "#A3271C", "#5A5550"],
    mots: ["Quelque chose pousse", "Ça repousse au même endroit", "Une ombre, une seule fois"],
    rampe: [[0, 242, 238, 228], [0.5, 150, 146, 140], [1, 16, 14, 12]],
  },
};
for (const [id, m] of Object.entries(MATIERES)) m.id = id;

/* ------------------------------------------------------------ le choix */

// Du style à la matière : [calme, énergique]. Le premier motif reconnu dans le
// nom de la famille l'emporte ; l'ordre compte (« folk rock » est du folk).
//
// Depuis le 26 déc. 2026, l'application ne propose d'elle-même que les toiles
// peintes (`atelier.js`) : les mondes dessinés d'avance paraissaient
// synthétiques. Ils restent au menu.
const STYLES = [
  [/jazz|blues|soul|swing|bossa|bop/i, "impression", "signes"],
  [/[ée]lectro|techno|\bhouse|trance|ambient|synth|trip.hop|downtempo|drone|new age/i, "lavis", "construction"],
  [/classi(cal|que)|baro(que|ck)|orchest|op[ée]ra|piano|chamber|chambre|soundtrack|bande originale|score|choral/i, "croquis", "couteau"],
  [/folk|chanson|acousti|celt|country|songwriter|breton/i, "impression", "ecume"],
  [/m[ée]tal|industri|hardcore/i, "silhouettes", "coulures"],
  [/rock|punk|grunge/i, "couteau", "coulures"],
  [/latin|afr[io]|world|monde/i, "ecume", "signes"],
  [/reggae|\bska\b|\bdub\b/i, "couteau", "signes"],
  [/\bpop\b/i, "lavis", "signes"],
  [/\brap\b|hip.hop|funk|disco/i, "construction", "silhouettes"],
];
const CALMES = ["lavis", "impression", "croquis"];
const VIVES = ["coulures", "signes", "ecume"];

/// La matière d'un album : `style`, le nom de sa famille ; `vif`, plus
/// énergique que la moitié de la bibliothèque. Un style inconnu tire au sort,
/// toujours pareil pour la même `cle`.
function matiereSelon(style, vif, cle) {
  const s = STYLES.find(([motif]) => motif.test(style));
  if (s) return s[vif ? 2 : 1];
  let n = 0;
  for (const c of cle) n = (n * 31 + c.codePointAt(0)) >>> 0;
  return (vif ? VIVES : CALMES)[n % 3];
}

const CLE_CHOIX = "rusty-music.matieres";
const lireChoix = () => {
  try {
    return JSON.parse(localStorage.getItem(CLE_CHOIX)) ?? {};
  } catch {
    return {};
  }
};

const etat = {
  choix: lireChoix(), // album → matière choisie d'un clic
  source: null, // les points d'où viennent `mediane` et `auto`
  mediane: 0.5,
  auto: new Map(), // album → matière trouvée
  cle: "", // l'album en cours
};

const cleAlbum = (p, piste) => {
  const album = p?.album ?? piste.album;
  return album ? `${p?.album_artist ?? piste.album_artist ?? piste.artist ?? ""}\u0001${album}` : piste.path;
};

/// La matière que l'application donne à l'album de `piste`.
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
    etat.auto.set(cle, matiereSelon(familles.get(famille) ?? "", vif, cle));
  }
  return etat.auto.get(cle);
}

/// La matière à montrer pour `piste` (et son point de la carte `p`, s'il y en
/// a) ; `null` tant que la carte n'est pas lue.
function matiereDe(piste, p, points, familles) {
  if (!points || !familles) return null;
  etat.cle = cleAlbum(p, piste);
  const auto = automatique(etat.cle, p, points, familles);
  return MATIERES[etat.choix[etat.cle]] ?? MATIERES[auto];
}

/// L'ambiance que l'application donne à l'album en cours, et celle qu'on lui a
/// choisie (`null` : aucune).
const ambianceAlbum = () => ({ auto: etat.auto.get(etat.cle) ?? null, choix: MATIERES[etat.choix[etat.cle]] ? etat.choix[etat.cle] : null });

/// Retient l'ambiance `id` pour l'album en cours ; `null` : celle de l'application.
function choisirMatiere(id) {
  if (!etat.auto.has(etat.cle)) return;
  if (MATIERES[id]) etat.choix[etat.cle] = id;
  else delete etat.choix[etat.cle];
  localStorage.setItem(CLE_CHOIX, JSON.stringify(etat.choix));
}

/* ------------------------------------------------------------ la presse */

const TEXTURES = ["scene", "flou", "crayon"];
const VALEURS = ["taille", "temps", "tete", "front", "volume", "echelle", "vif"];

/// Ce qui passe la scène dans la matière, sur le canevas `cv` ; `null` si
/// WebGL manque. Une matière qui ne compile pas est dite une fois, et l'image
/// reste à la couleur du fond. WebKit peut reprendre le contexte (veille, mémoire) : tout se
/// refait alors au dessin suivant.
function presse(cv) {
  const gl = cv.getContext("webgl", { antialias: false, alpha: false });
  if (!gl) return null;
  let programmes = new Map(), textures = null;
  cv.addEventListener("webglcontextlost", (e) => e.preventDefault());
  cv.addEventListener("webglcontextrestored", () => {
    programmes = new Map();
    textures = null;
  });

  function preparer() {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    textures = TEXTURES.map((_, i) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(3));
      return t;
    });
  }

  function programme(id) {
    if (programmes.has(id)) return programmes.get(id);
    const pr = gl.createProgram();
    for (const [genre, source] of [[gl.VERTEX_SHADER, SOMMET], [gl.FRAGMENT_SHADER, fragment(id)]]) {
      const s = gl.createShader(genre);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(pr, s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) remonter(gl.getShaderInfoLog(s), `matière ${id}`);
    }
    gl.bindAttribLocation(pr, 0, "a");
    gl.linkProgram(pr);
    const lieux = Object.fromEntries([...TEXTURES, ...VALEURS].map((n) => [n, gl.getUniformLocation(pr, n)]));
    programmes.set(id, { pr, lieux });
    return programmes.get(id);
  }

  /// `images` : les canevas à reprendre, par nom de texture ; `v` : les valeurs.
  return function tirer(id, images, v) {
    if (gl.isContextLost()) return;
    if (!textures) preparer();
    const { pr, lieux } = programme(id);
    gl.useProgram(pr);
    TEXTURES.forEach((n, i) => {
      gl.uniform1i(lieux[n], i);
      if (!images[n]) return;
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, images[n]);
    });
    gl.viewport(0, 0, cv.width, cv.height);
    gl.uniform2f(lieux.taille, cv.width, cv.height);
    for (const n of VALEURS.slice(1)) gl.uniform1f(lieux[n], v[n]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

const decors = new Map(); // id → image, ou "" sans WebGL
let table = null;

/// Le lieu d'une matière sans personne dedans : ciel, lune, eau ou papier, en
/// image fixe, pour le fond des vues qui ne sont pas « Dedans ».
function decor(m) {
  if (decors.has(m.id)) return decors.get(m.id);
  // Une toile peinte n'a pas de lieu sans le morceau : son papier suffit.
  if (m.peinture) return decors.set(m.id, "").get(m.id);
  if (!table) {
    const toile = document.createElement("canvas"), vide = document.createElement("canvas");
    toile.width = 1280;
    toile.height = 880;
    vide.width = vide.height = 2;
    table = { toile, vide, tirer: presse(toile) };
  }
  let image = "";
  if (table.tirer) {
    const g = table.vide.getContext("2d");
    g.fillStyle = m.monde === "papiers" ? m.fond : "#000";
    g.fillRect(0, 0, 2, 2);
    table.tirer(m.id, { scene: table.vide, flou: table.vide, crayon: table.vide }, { temps: 40, tete: 0.54, front: 1.4, volume: 0.6, echelle: 1.3, vif: -1 });
    image = table.toile.toDataURL("image/jpeg", 0.9);
  }
  decors.set(m.id, image);
  return image;
}

/* ------------------------------------------------------------ le spectrogramme */

const teintes = (rampe) => Array.from({ length: 256 }, (_, n) => {
  const v = n / 255, i = Math.max(1, rampe.findIndex((r) => r[0] >= v)), a = rampe[i - 1], b = rampe[i];
  return [1, 2, 3].map((k) => entre(a[k], b[k], (v - a[0]) / (b[0] - a[0])));
});

/// Le spectrogramme `s` (`pixels`, `largeur`, `hauteur`) dans la matière `m`,
/// en `w` × `h` : `joue`, ce qui l'a été, et `attente`, ce qui vient.
function spectreEnMatiere(s, m, w, h) {
  const joue = teintes(m.rampe), papier = m.rampe[0];
  const pale = { noire: 0.3, riso: 0.45 }[m.id] ?? 0.3;
  const attente = m.attente ? teintes(m.attente) : joue.map((c) => c.map((x, k) => entre(papier[k + 1], x, pale)));
  const lire = (x, y) => {
    const i = borne((x / w) * s.largeur, 0, s.largeur - 1.01), j = borne((y / h) * s.hauteur, 0, s.hauteur - 1.01);
    const a = Math.floor(i), b = Math.floor(j), q = (X, Y) => s.pixels[Y * s.largeur + X];
    return entre(entre(q(a, b), q(a + 1, b), i - a), entre(q(a, b + 1), q(a + 1, b + 1), i - a), j - b) / 255;
  };
  const bave = ["encre", "aquarelle", "abysses"].includes(m.id) ? 1.6 : 0, contraste = m.id === "encre" ? 1.7 : 1.35, P = 5;
  const A = new ImageData(w, h), B = new ImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const grain = alea(x * 0.013 + y, y * 0.7 + x * 0.31) - 0.5;
      let v;
      if (m.id === "riso") {
        // Une trame en quinconce : des points gros où c'est fort.
        const rang = Math.floor(y / P), decale = (rang % 2) * (P / 2);
        const cx = (Math.floor((x + decale) / P) + 0.5) * P - decale, cy = (rang + 0.5) * P;
        const force = Math.max(0, lire(cx, cy) - 0.18) * 1.25;
        v = Math.hypot(x - cx, y - cy) / P < Math.sqrt(force) * 0.72 ? 0.5 + force * 0.6 : 0;
      } else {
        v = lire(x + grain * bave * 2, y + (alea(y, x) - 0.5) * bave) ** contraste;
        v += grain * 0.09 * (0.3 + v);
      }
      const n = Math.round(borne(v) * 255), i = (y * w + x) * 4;
      A.data.set([...joue[n], 255], i);
      B.data.set([...attente[n], 255], i);
    }
  }
  return { joue: A, attente: B };
}

export { MATIERES, ambianceAlbum, choisirMatiere, decor, matiereDe, matiereSelon, presse, spectreEnMatiere };
