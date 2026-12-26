// SPDX-License-Identifier: GPL-3.0-or-later
// L'étagère : la grille d'albums en tranches de disques, debout côte à côte.
// Une tranche prend les couleurs de sa pochette ; son épaisseur dit le nombre
// de morceaux. Un clic ouvre l'album sur place, entre ses voisins ; la bande du
// bas montre toute la bibliothèque, en couleurs de familles, et y emmène. L'idée
// de l'album ouvert dans le rayon vient de MASS
// (https://github.com/MrEcosse/MASS, AGPL-3.0) : rien de son code n'est repris.
//
// L'ordre est celui de la barre de tri (`lignesCourantes`) ; « Son » est
// calculé par le moteur (`etagere_son`). Virtualisée : seules les tranches
// proches de l'écran sont dans le DOM. Rien ne bouge en boucle : le rayon ne
// glisse que sous un geste.
import { couleursTranche } from "./couleurs-album.js";

const MARGE = 600; // px dessinés de part et d'autre de l'écran
const BORD = 24; // vide aux deux bouts du rayon
const GLISSE_MS = 550;
const SAUT_MAX = 1500; // au-delà, on part de là plutôt que de traverser tout le rayon
const ATTENTE_POCHETTE = 140; // une tranche seulement traversée ne lit pas son image
const CLE_COULEURS = "rusty-music.tranches";

const largeurTranche = (a) => Math.round(Math.min(50, 20 + (a.tracks || 1) * 0.75));

/* ------------------------------------------------- couleurs des pochettes */

// Chemin → `[fond, encre]`, retenu d'une session à l'autre : tirer une couleur
// demande de lire la pochette (50 à 210 ms sur une carte SD).
let couleurs = null;
let sauvegarde = 0;

function couleursConnues() {
  if (couleurs) return couleurs;
  try {
    couleurs = new Map(Object.entries(JSON.parse(localStorage.getItem(CLE_COULEURS)) ?? {}));
  } catch {
    couleurs = new Map();
  }
  return couleurs;
}

function retenirCouleurs(path, paire) {
  couleursConnues().set(path, paire);
  clearTimeout(sauvegarde);
  sauvegarde = setTimeout(() => {
    try {
      localStorage.setItem(CLE_COULEURS, JSON.stringify(Object.fromEntries(couleurs)));
    } catch {
      // Place épuisée : les couleurs se retrouvent à la prochaine lecture.
    }
  }, 800);
}

/// Une pochette a changé de source (`viderPochettes`) : ses couleurs aussi.
function oublierCouleurs() {
  couleurs = new Map();
  clearTimeout(sauvegarde);
  localStorage.removeItem(CLE_COULEURS);
}

/* --------------------------------------------------------------- l'étagère */

function noeud(balise, classe, parent, texte) {
  const e = document.createElement(balise);
  if (classe) e.className = classe;
  if (texte != null) e.textContent = texte;
  parent?.appendChild(e);
  return e;
}

/// Construit l'étagère dans `hote`. `actions` : `cle(album)`, `pochette(path)`,
/// `pistes(album)` (promesse de ses morceaux), `lire(album)`,
/// `lireDepuis(pistes, rang)`, `ouvrir(album)`, `ouvrirArtiste(nom)`,
/// `duree(ms)`, `erreur(e, quoi)`.
/// Rend `{ maj }`, à appeler quand l'ordre, le filtre ou la taille change.
function creerEtagere(hote, actions) {
  const rayon = noeud("div", "etagere__rayon", hote);
  rayon.tabIndex = 0;
  rayon.setAttribute("role", "group");
  rayon.setAttribute("aria-label", "Étagère d'albums : flèches gauche et droite pour passer d'un album à l'autre, Échap pour ranger");
  const long = noeud("div", "etagere__long", rayon);
  const bande = noeud("canvas", "etagere__bande", hote);
  bande.setAttribute("aria-hidden", "true"); // le rayon et les repères font le même travail au clavier
  const reperes = noeud("div", "etagere__reperes", hote);
  const vide = noeud("p", "etagere__vide", hote, "Aucun album ne répond au filtre.");
  const calme = matchMedia("(prefers-reduced-motion: reduce)");

  let etat = null; // ce que `maj` a reçu en dernier
  let lignes = [];
  let rangs = new Map(); // clé → rang
  let X = []; // rang → abscisse
  let total = 0;
  let ouvert = null; // { cle, el, item }
  let fondBande = null;
  let vol = 0;
  let trame = 0;
  const tranches = new Map(); // clé → élément

  // Le rayon reste visible de part et d'autre : c'est entre ses voisins qu'on l'ouvre.
  const largeurOuvert = () => Math.max(300, Math.min(720, rayon.clientWidth - 260));
  const rangOuvert = () => (ouvert ? (rangs.get(ouvert.cle) ?? -1) : -1);

  function placer() {
    const o = rangOuvert();
    let x = BORD;
    X = lignes.map((a, r) => {
      const ici = x;
      x += largeurTranche(a) + 1 + (r === o ? largeurOuvert() + 1 : 0);
      return ici;
    });
    total = x + BORD;
    long.style.width = `${total}px`;
  }

  /// Le rang de la tranche posée à l'abscisse `x`.
  function rangA(x) {
    let a = 0;
    let b = lignes.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (X[m] <= x) a = m;
      else b = m - 1;
    }
    return a;
  }

  function dessiner() {
    if (!etat || rayon.clientWidth === 0) return;
    const gardees = new Set();
    const droite = rayon.scrollLeft + rayon.clientWidth + MARGE;
    for (let r = rangA(rayon.scrollLeft - MARGE); r < lignes.length && X[r] < droite; r++) {
      const cle = actions.cle(lignes[r]);
      gardees.add(cle);
      let el = tranches.get(cle);
      if (!el) {
        el = tranche(lignes[r], cle);
        tranches.set(cle, el);
        long.appendChild(el);
      }
      el.style.transform = `translateX(${X[r]}px)`;
      el.classList.toggle("etagere__dos--estompe", etat.estompe(lignes[r]));
      el.setAttribute("aria-expanded", String(ouvert?.cle === cle));
    }
    for (const [cle, el] of tranches) {
      if (gardees.has(cle)) continue;
      clearTimeout(el.attente);
      el.remove();
      tranches.delete(cle);
    }
    const o = rangOuvert();
    if (o >= 0) ouvert.el.style.transform = `translateX(${X[o] + largeurTranche(lignes[o])}px)`;
    curseur();
  }

  function dessinerBientot() {
    trame ||= requestAnimationFrame(() => {
      trame = 0;
      dessiner();
    });
  }

  function tranche(a, cle) {
    const el = noeud("button", "etagere__dos");
    el.type = "button";
    el.tabIndex = -1; // une seule étape de tabulation pour le rayon : les flèches font le reste
    el.dataset.cle = cle;
    const large = largeurTranche(a);
    el.style.width = `${large}px`;
    el.style.fontSize = `${(12 + (large - 20) * 0.2).toFixed(1)}px`;
    const texte = noeud("span", "etagere__texte", el);
    // Isolés : un nom en arabe ne retourne pas le titre voisin (Règle 11).
    noeud("bdi", "etagere__artiste", texte, a.artist ?? "(sans artiste)");
    texte.append("  ");
    noeud("bdi", "etagere__titre", texte, a.name);
    noeud("span", "etagere__annee", el, a.year ?? "");
    el.title = `${a.name} · ${a.artist ?? "(sans artiste)"}${a.year ? ` · ${a.year}` : ""}`;
    el.setAttribute("aria-label", el.title);
    const peindre = ([fond, encre]) => {
      el.style.background = fond;
      el.style.color = encre;
      if (ouvert?.cle === cle) ouvert.el?.style.setProperty("--tranche", fond);
    };
    const connues = couleursConnues().get(a.path);
    if (connues) peindre(connues);
    else {
      el.attente = setTimeout(async () => {
        const paire = await couleursTranche(await actions.pochette(a.path));
        if (!paire) return;
        retenirCouleurs(a.path, paire);
        peindre(paire);
      }, ATTENTE_POCHETTE);
    }
    return el;
  }

  /* ---------------------------------------------------------- l'album ouvert */

  /// Les albums les plus proches sur la carte du son, d'autres artistes. Par le
  /// son, les voisins de rang sont déjà à côté : on montre ceux qu'une étagère,
  /// qui n'a qu'une dimension, a dû ranger plus loin.
  function proches(a, combien) {
    const ici = etat.positions?.get(actions.cle(a));
    if (!ici) return [];
    const r0 = rangs.get(actions.cle(a));
    const ecart = etat.parLeSon ? 12 : 0;
    return lignes
      .map((b, r) => ({ b, r, p: etat.positions.get(actions.cle(b)) }))
      .filter(({ b, r, p }) => p && b.artist !== a.artist && Math.abs(r - r0) > ecart)
      .map(({ b, p }) => ({ b, d: Math.hypot(p.x - ici.x, p.y - ici.y) }))
      .sort((u, v) => u.d - v.d)
      .slice(0, combien)
      .map(({ b }) => b);
  }

  function panneau(a) {
    const el = noeud("section", "etagere__ouvert");
    el.style.width = `${largeurOuvert()}px`;
    el.setAttribute("aria-label", `${a.name}, ${a.artist ?? "(sans artiste)"}`);
    // Autour de la pochette carrée, la couleur de sa tranche.
    const connues = couleursConnues().get(a.path);
    if (connues) el.style.setProperty("--tranche", connues[0]);
    const face = noeud("button", "etagere__face", el);
    face.type = "button";
    face.title = "Lire l'album";
    face.setAttribute("aria-label", "Lire l'album");
    const jouer = () => Promise.resolve(actions.lire(a)).catch((e) => actions.erreur(e, "lireAlbum"));
    face.addEventListener("click", jouer);
    actions.pochette(a.path).then((img) => {
      if (img) face.style.backgroundImage = `url("${img}")`;
    });

    const infos = noeud("div", "etagere__infos", el);
    const titre = noeud("button", "etagere__nom", infos);
    titre.type = "button";
    titre.title = "Ouvrir la page de l'album";
    noeud("bdi", "", titre, a.name);
    titre.addEventListener("click", () => actions.ouvrir(a));
    if (a.artist) {
      const artiste = noeud("button", "etagere__par", infos);
      artiste.type = "button";
      artiste.title = "Tous ses albums";
      noeud("bdi", "", artiste, a.artist);
      artiste.addEventListener("click", () => actions.ouvrirArtiste(a.artist));
    }
    noeud("p", "etagere__meta", infos,
      [a.year, `${a.tracks} morceau${a.tracks > 1 ? "x" : ""}`].filter(Boolean).join(" · "));
    const lire = noeud("button", "etagere__lire", infos, "▶ Lire l'album");
    lire.type = "button";
    lire.addEventListener("click", jouer);

    const liste = noeud("ol", "etagere__pistes", infos);
    actions.pistes(a).then((pistes) => {
      pistes.forEach((t, i) => {
        const b = noeud("button", "etagere__piste", noeud("li", "", liste));
        b.type = "button";
        b.title = "Lire à partir d'ici";
        noeud("span", "etagere__no", b, t.track_no ?? i + 1);
        noeud("bdi", "etagere__piste-titre", b, t.title ?? "(sans titre)");
        noeud("span", "etagere__no", b, t.duration_ms ? actions.duree(t.duration_ms) : "");
        b.addEventListener("click", () =>
          Promise.resolve(actions.lireDepuis(pistes, i)).catch((e) => actions.erreur(e, "lire depuis l'étagère")));
      });
    }, (e) => actions.erreur(e, "tracks_of_album"));

    const voisins = proches(a, 5);
    if (voisins.length) {
      noeud("h3", "etagere__sous", infos, etat.parLeSon ? "Proches aussi, rangés plus loin" : "Les plus proches à l'oreille");
      const ul = noeud("ul", "etagere__proches", infos);
      for (const v of voisins) {
        const b = noeud("button", "etagere__proche", noeud("li", "", ul));
        b.type = "button";
        noeud("bdi", "", b, v.name);
        noeud("bdi", "etagere__proche-artiste", b, v.artist ?? "");
        b.addEventListener("click", () => ouvrirAlbum(rangs.get(actions.cle(v))));
      }
    }
    const ranger = noeud("button", "etagere__ranger", el, "×");
    ranger.type = "button";
    ranger.title = "Ranger l'album";
    ranger.setAttribute("aria-label", "Ranger l'album");
    ranger.addEventListener("click", fermer);
    return el;
  }

  function ouvrirAlbum(r, { glisser = true } = {}) {
    const item = lignes[r];
    if (!item) return;
    ouvert?.el.remove();
    ouvert = { cle: actions.cle(item), item, el: null };
    placer();
    ouvert.el = panneau(item);
    long.appendChild(ouvert.el);
    aller(centreDe(r), glisser);
    // Le bouton qui avait le focus vient de partir avec l'ancien album.
    rayon.focus({ preventScroll: true });
  }

  const centreDe = (r) =>
    X[r] + (largeurTranche(lignes[r]) + (r === rangOuvert() ? largeurOuvert() : 0)) / 2 - rayon.clientWidth / 2;

  function fermer() {
    if (!ouvert) return;
    const r = rangOuvert();
    ouvert.el.remove();
    ouvert = null;
    placer();
    if (r >= 0) aller(centreDe(r));
    rayon.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------ se déplacer */

  function aller(x, glisser = true) {
    cancelAnimationFrame(vol);
    const but = Math.max(0, Math.min(total - rayon.clientWidth, x));
    if (!glisser || calme.matches) {
      rayon.scrollLeft = but;
      dessiner();
      return;
    }
    let depart = rayon.scrollLeft;
    if (Math.abs(but - depart) > SAUT_MAX) depart = but - Math.sign(but - depart) * SAUT_MAX;
    const debut = performance.now();
    const pas = (t) => {
      const k = Math.min(1, Math.max(0, (t - debut) / GLISSE_MS));
      rayon.scrollLeft = depart + (but - depart) * (1 - (1 - k) ** 3);
      dessiner();
      if (k < 1) vol = requestAnimationFrame(pas);
    };
    pas(debut);
  }

  rayon.addEventListener("scroll", dessinerBientot, { passive: true });
  rayon.addEventListener("wheel", (e) => {
    cancelAnimationFrame(vol);
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return; // le trackpad défile déjà de côté
    if (e.target.closest(".etagere__infos")) return; // la liste des morceaux défile pour elle
    e.preventDefault();
    rayon.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 30 : 1);
  }, { passive: false });

  // Tirer le rayon à la souris. Au-delà de quelques pixels, ce n'est plus un clic.
  let tire = null;
  let glisse = false;
  rayon.addEventListener("pointerdown", (e) => {
    cancelAnimationFrame(vol);
    glisse = false;
    if (e.pointerType === "mouse" && e.button === 0 && !e.target.closest(".etagere__ouvert")) {
      tire = { x: e.clientX, depart: rayon.scrollLeft };
    }
  });
  rayon.addEventListener("pointermove", (e) => {
    if (!tire) return;
    const d = e.clientX - tire.x;
    if (!glisse && Math.abs(d) > 5) {
      glisse = true;
      rayon.setPointerCapture(e.pointerId);
      rayon.classList.add("etagere__rayon--tire");
    }
    if (glisse) rayon.scrollLeft = tire.depart - d;
  });
  const lacher = () => {
    tire = null;
    rayon.classList.remove("etagere__rayon--tire");
  };
  rayon.addEventListener("pointerup", lacher);
  rayon.addEventListener("pointercancel", lacher);
  rayon.addEventListener("click", (e) => {
    if (glisse) {
      glisse = false;
      return;
    }
    const dos = e.target.closest(".etagere__dos");
    if (!dos) return;
    if (dos.dataset.cle === ouvert?.cle) fermer();
    else ouvrirAlbum(rangs.get(dos.dataset.cle));
  });
  rayon.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && ouvert) {
      e.stopPropagation();
      fermer();
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const o = rangOuvert();
      const r = o >= 0 ? o + (e.key === "ArrowRight" ? 1 : -1) : rangA(rayon.scrollLeft + rayon.clientWidth / 2);
      if (r >= 0 && r < lignes.length) ouvrirAlbum(r);
    }
  });

  /* ------------------------------------------ la bande : toute la collection */

  function peindreBande() {
    const l = bande.clientWidth;
    const h = bande.clientHeight;
    fondBande = null;
    if (!l || !h || lignes.length === 0) return;
    const k = Math.min(2, window.devicePixelRatio || 1);
    bande.width = Math.round(l * k);
    bande.height = Math.round(h * k);
    const g = bande.getContext("2d", { willReadFrequently: true });
    for (let x = 0; x < bande.width; x++) {
      const a = lignes[Math.floor((x / bande.width) * lignes.length)];
      g.globalAlpha = etat.estompe(a) ? 0.15 : 0.85;
      g.fillStyle = etat.couleurFamille(a);
      g.fillRect(x, 0, 1, bande.height);
    }
    g.globalAlpha = 1;
    fondBande = g.getImageData(0, 0, bande.width, bande.height);
  }

  function curseur() {
    if (!fondBande) return;
    const g = bande.getContext("2d");
    const k = bande.width / bande.clientWidth;
    const n = lignes.length;
    const a = rangA(rayon.scrollLeft) / n;
    const b = (rangA(rayon.scrollLeft + rayon.clientWidth) + 1) / n;
    const large = Math.max((b - a) * bande.width, 9 * k);
    const gauche = Math.max(k, Math.min(bande.width - large - k, ((a + b) / 2) * bande.width - large / 2));
    g.putImageData(fondBande, 0, 0);
    g.strokeStyle = getComputedStyle(hote).color;
    g.lineWidth = 2 * k;
    g.strokeRect(gauche, k, large, bande.height - 2 * k);
  }

  const viser = (e) => {
    const r = bande.getBoundingClientRect();
    const rang = Math.floor(((e.clientX - r.left) / r.width) * lignes.length);
    if (lignes.length) aller(centreDe(Math.max(0, Math.min(lignes.length - 1, rang))), false);
  };
  bande.addEventListener("pointerdown", (e) => {
    bande.setPointerCapture(e.pointerId);
    viser(e);
  });
  bande.addEventListener("pointermove", (e) => {
    if (e.buttons) viser(e);
  });

  /// Les repères sous la bande, `{ texte, rang, poids }` : les plus lourds
  /// d'abord, tant qu'ils ne se touchent pas.
  function poserReperes() {
    reperes.replaceChildren();
    const l = bande.clientWidth;
    if (!l || lignes.length === 0) return;
    const pris = [];
    for (const { texte, rang } of [...etat.reperes].sort((a, b) => b.poids - a.poids)) {
      const b = noeud("button", "etagere__repere", reperes, texte);
      b.type = "button";
      const demi = b.offsetWidth / 2 + 4;
      const x = Math.max(demi, Math.min(l - demi, (rang / lignes.length) * l));
      if (pris.some(([g, d]) => x - demi < d && x + demi > g)) {
        b.remove();
        continue;
      }
      pris.push([x - demi, x + demi]);
      b.style.left = `${x}px`;
      b.addEventListener("click", () => aller(centreDe(rang)));
    }
  }

  /* ---------------------------------------------------------------- entrées */

  /// `lignes` dans l'ordre affiché, `estompe(album)`, `couleurFamille(album)`,
  /// `positions` (clé → `{ x, y }`, ou `null`), `parLeSon`, `reperes`.
  function maj(nouvel) {
    // L'album ouvert, sinon celui du milieu, reste sous les yeux quand l'ordre change.
    const milieu = lignes.length
      ? actions.cle(lignes[rangA(rayon.scrollLeft + rayon.clientWidth / 2)])
      : null;
    etat = nouvel;
    lignes = etat.lignes;
    rangs = new Map(lignes.map((a, r) => [actions.cle(a), r]));
    vide.hidden = lignes.length > 0;
    if (ouvert && !rangs.has(ouvert.cle)) {
      ouvert.el.remove();
      ouvert = null;
    }
    placer();
    if (ouvert) ouvert.el.style.width = `${largeurOuvert()}px`;
    peindreBande();
    poserReperes();
    const r = rangs.get(ouvert?.cle ?? milieu);
    if (r !== undefined) aller(centreDe(r), false);
    else aller(0, false);
  }

  // La fenêtre, un panneau qu'on élargit, ou l'étagère qui redevient visible.
  let largeur = 0;
  const taille = new ResizeObserver(() => {
    if (!etat || rayon.clientWidth === 0 || rayon.clientWidth === largeur) return;
    largeur = rayon.clientWidth;
    maj(etat);
  });
  taille.observe(rayon);
  return { maj };
}

/* ---------------------------------------------------------------- repères */

/// Repères d'un ordre par valeur (lettre, décennie) : un par changement, d'autant
/// plus lourd que sa plage est longue.
function reperesParValeur(lignes, valeur) {
  const liste = [];
  let derniere = null;
  lignes.forEach((a, rang) => {
    const texte = valeur(a);
    if (texte === derniere) return;
    derniere = texte;
    liste.push({ texte, rang, poids: 0 });
  });
  liste.forEach((r, i) => { r.poids = (liste[i + 1]?.rang ?? lignes.length) - r.rang; });
  return liste;
}

/// Repères de l'ordre par le son : les artistes qui ont le plus d'albums au
/// même endroit servent d'enseignes.
function reperesParArtiste(lignes) {
  const rangs = new Map();
  lignes.forEach((a, r) => {
    if (!a.artist || a.artist.length > 24 || a.artist === "Various Artists") return;
    if (!rangs.has(a.artist)) rangs.set(a.artist, []);
    rangs.get(a.artist).push(r);
  });
  return [...rangs].map(([texte, l]) => {
    const rang = l[l.length >> 1];
    return { texte, rang, poids: l.filter((r) => Math.abs(r - rang) < 60).length };
  });
}

export { creerEtagere, largeurTranche, oublierCouleurs, reperesParArtiste, reperesParValeur };
