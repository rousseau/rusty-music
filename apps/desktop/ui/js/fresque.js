// SPDX-License-Identifier: GPL-3.0-or-later
// « Fresque » : l'univers de l'artiste en cours, peint sur un mur (26 déc.
// 2026). Un affichage du Parcours (`parcours.js`), à côté de Constellation.
//
// Constellation part du morceau ; la fresque part de l'artiste, et se lit de
// gauche à droite :
//  - à gauche, d'où il vient : ceux qui l'ont influencé (Wikidata) ;
//  - au milieu, un fleuve : ses albums de la bibliothèque, dans l'ordre des
//    années, celui qu'on écoute cerclé. Le fleuve dévie quand le style change :
//    un album qui s'écarte du reste de la discographie, sur la carte du son,
//    s'écarte d'autant de la ligne ;
//  - chaque album a ses entrées, au-dessus (les albums d'autres artistes qui
//    sonnaient déjà comme lui) et ses sorties, au-dessous (ceux qui sonneront
//    comme lui ensuite). C'est une parenté de son (`album_ring`), pas une
//    influence attestée : les influences, elles, ne sont connues que par
//    artiste ;
//  - à droite, ce qu'il a fait naître : ceux qu'il a influencés ;
//  - en bas, la prédelle : ceux qui sonnent comme lui (empreintes sonores).
// Trait plein et nom cliquable : l'artiste est dans la bibliothèque. Pointillé :
// il n'y est pas.
//
// Le canevas ne porte que la peinture ; les noms sont des éléments (clavier,
// lecteurs d'écran), comme dans Constellation. La fresque se peint une fois,
// à l'arrivée de chaque partie, puis ne bouge plus : aucun redessin tant que
// rien ne change (Règle 5, `docs/interface-guidelines.md`).
//
// Hors de la chaîne d'exécution (`main.js`), comme `dedans.js`.
import { $, invoke, remonter, txt } from "./socle.js";
import { artistesDecouvrables, chargerArtistesDecouvrir, contactMb } from "./decouvrir.js";

const TOUR = 2 * Math.PI;
const POUSSE_MS = 1400; // le temps que met une partie à se peindre
const vue = $("parcours-fresque"), cv = $("fresque-canevas"), couche = $("fresque-noms");
const c = cv.getContext("2d");
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

const etat = {
  cle: "", // l'artiste montré
  jeton: 0,
  albums: [], // { nom, annee, path }
  avant: [], // ceux qui l'ont influencé : { nom, mbid, local }
  apres: [],
  voisins: [], // noms des artistes au son proche
  liens: new Map(), // album → { entrees, sorties } : ses parents de son, avant et après
  version: 0, // change à chaque arrivée de données
  note: "",
  nes: { fleuve: 0, flux: 0, voisins: 0, liens: 0 }, // l'instant où chaque partie est arrivée
  plan: null,
  taille: "",
  survol: null,
  peinte: "", // ce qui est à l'écran : rien à redessiner tant que ça ne change pas
  mur: null, // { cle, image }
};
let outils = null; // { points, teintes, ouvrirArtiste, ouvrirAlbum } : posés par le Parcours

/// Combien d'albums interrogés, et de parents montrés par album et par côté.
const ALBUMS_MAX = 16, PARENTS = 2;

/// Un bruit sans hasard : la même fresque à chaque fois.
const bruit = (x, k) => Math.sin(x * 1.7 + k * 12.9) * 0.6 + Math.sin(x * 4.3 + k * 7.1) * 0.4;

/// `#RRGGBB` avec l'opacité `a`.
function voile(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
}

/* ------------------------------------------------------------ données */

/// L'étendue de la bibliothèque sur la carte du son : l'unité des écarts.
let etendue = null;
function etendueCarte() {
  const pts = outils.points;
  if (etendue?.de === pts) return etendue.v;
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0;
  for (const p of pts?.values() ?? []) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    n++; sx += p.x; sy += p.y; sxx += p.x * p.x; syy += p.y * p.y;
  }
  const v = n > 1 ? Math.sqrt(Math.max(0, sxx / n - (sx / n) ** 2) + Math.max(0, syy / n - (sy / n) ** 2)) : 0;
  etendue = { de: pts, v };
  return v;
}

/// Les albums de `nom` dans la bibliothèque, par année ; sans année, à la fin.
/// Chacun avec sa famille (celle de la plupart de ses morceaux) et son
/// `ecart`, de -1 à 1 : de combien son centre, sur la carte du son, s'éloigne
/// de celui de la discographie, le long de l'axe où elle s'étale le plus.
function albumsDe(nom) {
  const albums = new Map();
  for (const p of outils.points?.values() ?? []) {
    if ((p.album_artist || p.artist) !== nom || !p.album) continue;
    let a = albums.get(p.album);
    if (!a) albums.set(p.album, (a = { nom: p.album, annee: p.year || null, path: p.path, n: 0, sx: 0, sy: 0, familles: new Map(), ecart: 0 }));
    else if (!a.annee && p.year) a.annee = p.year;
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) { a.n++; a.sx += p.x; a.sy += p.y; }
    if (p.cluster != null && p.cluster >= 0) a.familles.set(p.cluster, (a.familles.get(p.cluster) ?? 0) + 1);
  }
  const liste = [...albums.values()].sort((a, b) => (a.annee ?? 9999) - (b.annee ?? 9999) || a.nom.localeCompare(b.nom));
  for (const a of liste) a.famille = [...a.familles].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
  const places = liste.filter((a) => a.n > 0), unite = etendueCarte();
  if (places.length > 1 && unite > 0) {
    const cx = places.reduce((t, a) => t + a.sx / a.n, 0) / places.length, cy = places.reduce((t, a) => t + a.sy / a.n, 0) / places.length;
    let xx = 0, yy = 0, xy = 0;
    for (const a of places) {
      const dx = a.sx / a.n - cx, dy = a.sy / a.n - cy;
      xx += dx * dx; yy += dy * dy; xy += dx * dy;
    }
    // L'axe principal du nuage des albums ; son sens est fixé par le premier album.
    const angle = 0.5 * Math.atan2(2 * xy, xx - yy), ux = Math.cos(angle), uy = Math.sin(angle);
    const sur = (a) => (a.sx / a.n - cx) * ux + (a.sy / a.n - cy) * uy;
    const sens = sur(places[0]) > 0 ? -1 : 1;
    // Un quart de l'étendue de la bibliothèque : l'écart plein.
    for (const a of places) a.ecart = Math.max(-1, Math.min(1, (sens * sur(a)) / (unite * 0.25)));
  }
  return liste;
}

/// Les parents de son de chaque album : ce qui sonnait déjà comme lui chez
/// d'autres artistes, et ce qui sonnera comme lui ensuite. L'album en cours
/// d'abord.
async function chargerLiens(m, encore) {
  const eq = (x, y) => (x || "").trim().toLowerCase() === (y || "").trim().toLowerCase();
  const ordre = [...etat.albums].sort((a, b) => Number(b.nom === m.t.album) - Number(a.nom === m.t.album)).slice(0, ALBUMS_MAX);
  for (const [i, a] of ordre.entries()) {
    let vue = null;
    try {
      const hits = await invoke("search_albums", { query: a.nom, limit: 20 });
      const id = (hits.find((h) => eq(h.name, a.nom) && eq(h.artist, m.artiste)) ?? hits.find((h) => eq(h.name, a.nom)))?.id;
      if (id != null) vue = await invoke("album_ring", { albumId: String(id), k: 12 });
    } catch {
      vue = null; // pas d'empreinte pour cet album : il reste sans parents
    }
    if (!encore()) return;
    const autres = (vue?.voisins ?? []).filter((v) => !eq(v.artist, m.artiste)).sort((x, y) => x.distance - y.distance);
    const cote = (avant) => autres.filter((v) => !!v.avant === avant).slice(0, PARENTS)
      .map((v) => ({ nom: v.name, artiste: v.artist, annee: v.annee || null, famille: v.famille ?? null, distance: v.distance }));
    etat.liens.set(a.nom, { entrees: cote(true), sorties: cote(false) });
    // L'album en cours se montre tout de suite ; les autres, ensemble.
    if (i === 0 || i === ordre.length - 1) {
      etat.nes.liens ||= performance.now();
      etat.plan = null;
      etat.version++;
    }
  }
}

async function charger(m) {
  const jeton = ++etat.jeton, nom = m.artiste, encore = () => jeton === etat.jeton;
  Object.assign(etat, { albums: albumsDe(nom), avant: [], apres: [], voisins: [], liens: new Map(), note: "", plan: null, survol: null });
  etat.nes = { fleuve: performance.now(), flux: 0, voisins: 0, liens: 0 };
  etat.version++;
  $("fresque-titre").textContent = nom;
  dire();

  let proches = [];
  try {
    proches = await invoke("artistes_proches", { artiste: nom, k: 8 });
  } catch {
    proches = []; // pas d'empreinte : la prédelle reste vide
  }
  if (!encore()) return;
  etat.voisins = proches.map(([n]) => n).filter(Boolean);
  etat.nes.voisins = performance.now();
  etat.plan = null;
  etat.version++;
  const parents = chargerLiens(m, encore).catch((e) => remonter(e, "parcours : fresque"));

  const mbid = m.t.artist_mbid;
  if (!mbid) {
    etat.note = "Artiste pas encore relié à MusicBrainz : ses influences manquent.";
    dire();
    await parents;
    return;
  }
  let inf = null;
  try {
    inf = await invoke("influences_artiste", { mbid, contact: contactMb() });
  } catch {
    inf = null; // hors ligne
  }
  if (!encore()) return;
  if (!inf) etat.note = "Influences indisponibles (hors ligne).";
  else if (!inf.liste?.length) etat.note = "Wikidata ne lui connaît pas d'influences.";
  else {
    await chargerArtistesDecouvrir();
    if (!encore()) return;
    // Ceux de la bibliothèque d'abord : ce sont eux qu'on peut ouvrir.
    const cote = (sens) => inf.liste.filter((i) => i.sens === sens)
      .map((i) => {
        const local = artistesDecouvrables.find((a) => i.mbid && a.mbid === i.mbid);
        return { nom: local?.name ?? i.nom, mbid: i.mbid, local: !!local };
      })
      .sort((a, b) => Number(b.local) - Number(a.local));
    etat.avant = cote("influence_par");
    etat.apres = cote("a_influence");
    etat.nes.flux = performance.now();
    etat.plan = null;
    etat.version++;
  }
  dire();
  await parents;
}

function dire() {
  const ans = etat.albums.map((a) => a.annee).filter(Boolean), n = etat.albums.length;
  const dates = ans.length ? (ans[0] === ans.at(-1) ? String(ans[0]) : `${ans[0]} – ${ans.at(-1)}`) : "";
  $("fresque-ligne").textContent = [dates, n ? `${n} album${n > 1 ? "s" : ""} chez toi` : "", etat.note].filter(Boolean).join(" · ");
}

/* ------------------------------------------------------------ composition */

/// Une courbe de (x0, y0) à (x1, y1), qui part et arrive à plat.
function courbe(x0, y0, x1, y1, n = 32) {
  const dx = x1 - x0, ax = x0 + dx * 0.55, bx = x1 - dx * 0.45, pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([u * u * u * x0 + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * x1, (u * u * u + 3 * u * u * t) * y0 + (3 * u * t * t + t * t * t) * y1]);
  }
  return pts;
}

/// La même, qui part et arrive debout : d'un nom à son album.
function chute(x0, y0, x1, y1, n = 24) {
  const dy = y1 - y0, pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    pts.push([(u * u * u + 3 * u * u * t) * x0 + (3 * u * t * t + t * t * t) * x1, u * u * u * y0 + 3 * u * u * t * (y0 + dy * 0.5) + 3 * u * t * t * (y1 - dy * 0.5) + t * t * t * y1]);
  }
  return pts;
}

function element(nom, classe, local, titre, action) {
  const el = document.createElement(local ? "button" : "span");
  el.className = `fresque__nom ${classe}${local ? "" : " fresque__nom--ailleurs"}`;
  el.textContent = nom;
  el.title = titre;
  if (local) {
    el.type = "button";
    el.addEventListener("click", () => action().catch((e) => remonter(e, "parcours : fresque")));
  }
  return el;
}

/// Pose tout ce qui sera peint, et les noms par-dessus.
function composer(W, H, m) {
  const etroit = W < 620, marge = etroit ? 86 : 150;
  const predelle = etat.voisins.length ? (etroit ? 64 : 92) : 0;
  const Y0 = etroit ? 64 : 92, Y1 = H - predelle - 14, yr = (Y0 + Y1) / 2;
  // Le fleuve tient le milieu ; il s'étend du côté où personne ne vient.
  // Les influences de l'artiste se serrent sur les bords : le milieu est aux albums.
  const parCote = Math.max(1, Math.min(etroit ? 3 : 5, Math.floor((yr - Y0 - 34) / 21)));
  const avant = etat.avant.slice(0, parCote * 2), apres = etat.apres.slice(0, parCote * 2);
  const serre = (n) => 0.2 + 0.08 * Math.min(1, n / 6);
  const xg = W * (avant.length ? serre(avant.length) : 0.12), xd = W * (1 - (apres.length ? serre(apres.length) : 0.12));
  const ampleur = Math.min(64, (Y1 - Y0) * 0.13);

  couche.replaceChildren();
  const survoler = (el, o) => {
    for (const [quand, v] of [["pointerenter", o], ["pointerleave", null], ["focus", o], ["blur", null]]) {
      el.addEventListener(quand, () => { etat.survol = v; });
    }
  };
  const poser = (el, x, y) => {
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    couche.appendChild(el);
  };

  // Les albums, par année le long du fleuve ; serrés, ils se partagent la place.
  const ans = etat.albums.map((a) => a.annee).filter(Boolean);
  const an0 = ans[0] ?? 0, an1 = ans.at(-1) ?? 0, g = xg + 22, d = xd - 22;
  const disques = etat.albums.map((a) => ({
    ...a, y: yr + a.ecart * ampleur, x: an1 > an0 ? g + (d - g) * (((a.annee ?? an1) - an0) / (an1 - an0)) : (g + d) / 2,
    courant: a.nom === m.t.album,
  }));
  const pasMin = Math.min(24, (d - g) / Math.max(1, disques.length - 1));
  for (let i = 1; i < disques.length; i++) disques[i].x = Math.max(disques[i].x, disques[i - 1].x + pasMin);
  const trop = (disques.at(-1)?.x ?? d) - d;
  if (trop > 0) disques.forEach((k, i) => { k.x -= trop * (i / Math.max(1, disques.length - 1)); });
  // Le fleuve passe par chaque album : il dévie quand le style change.
  const gues = [[xg, disques[0]?.y ?? yr], ...disques.map((k) => [k.x, k.y]), [xd, disques.at(-1)?.y ?? yr]];
  const fleuve = [];
  for (let i = 0; i < gues.length - 1; i++) {
    const [x0, y0] = gues[i], [x1, y1] = gues[i + 1], n = Math.max(2, Math.round((x1 - x0) / 9));
    for (let j = i ? 1 : 0; j <= n; j++) {
      const t = j / n, doux = t * t * (3 - 2 * t);
      fleuve.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * doux + Math.sin((x0 + (x1 - x0) * t) * 0.05) * 2.2]);
    }
  }
  let finHaut = -1e9, finBas = -1e9;
  c.font = "11.5px system-ui, sans-serif";
  disques.forEach((k, i) => {
    const el = element(k.nom, "fresque__album", true, k.nom, () => outils.ouvrirAlbum(k.nom, m.artiste));
    if (Math.abs(k.ecart) > 0.6) el.title = `${k.nom} : s'écarte du reste de la discographie`;
    el.dataset.ecart = k.ecart.toFixed(2);
    el.dataset.titre = k.nom;
    // Le titre s'écrit s'il a la place, en haut et en bas tour à tour ; sinon
    // le disque seul répond (titre au survol).
    const large = Math.min(128, c.measureText(k.nom).width) + 12, haut = i % 2 === 0;
    const libre = k.x - large / 2 > (haut ? finHaut : finBas);
    if (libre || k.courant) {
      if (haut) finHaut = k.x + large / 2; else finBas = k.x + large / 2;
      el.classList.add(haut ? "fresque__album--haut" : "fresque__album--bas");
      if (k.annee) el.dataset.annee = k.annee;
    } else el.classList.add("fresque__album--muet");
    k.titre = libre || k.courant ? (haut ? -1 : 1) : 0;
    if (k.courant) el.classList.add("fresque__album--courant");
    survoler(el, k);
    poser(el, k.x, k.y);
  });

  // Les influences : la plus proche du fleuve d'abord, les courbes s'emboîtent.
  const flux = [];
  const eventail = (liste, sens) => {
    const pas = Math.min(26, (yr - Y0 - 34) / Math.max(1, Math.ceil(liste.length / 2)));
    const bord = sens < 0 ? xg : xd, loin = sens < 0 ? marge : W - marge;
    const recul = Math.min(22, Math.abs(bord - loin) * 0.55 / Math.max(1, Math.ceil(liste.length / 2)));
    liste.forEach((q, i) => {
      const rang = Math.floor(i / 2), cote = i % 2 ? 1 : -1;
      const x = bord + sens * (Math.abs(bord - loin) * 0.42 + rang * recul), y = yr + cote * (38 + rang * pas);
      const rive = (sens < 0 ? disques[0]?.y : disques.at(-1)?.y) ?? yr;
      const pts = sens < 0 ? courbe(x, y, bord + 8, rive + cote * 5) : courbe(bord - 8, rive + cote * 5, x, y);
      const f = { ...q, sens, x, y, pts, k: i * 3 + (sens < 0 ? 1 : 200) };
      flux.push(f);
      const titre = q.local ? `Ouvrir les albums de ${q.nom}` : "pas dans ta bibliothèque";
      const el = element(q.nom, sens < 0 ? "fresque__nom--gauche" : "fresque__nom--droite", q.local, titre, () => outils.ouvrirArtiste(q.nom, q.mbid));
      el.style.maxWidth = `${Math.max(60, (sens < 0 ? x : W - x) - 16)}px`;
      survoler(el, f);
      poser(el, x + sens * 9, y);
    });
  };
  eventail(avant, -1);
  eventail(apres, 1);
  // Les parents de son de chaque album : entrées au-dessus, sorties au-dessous,
  // rangés sur des lignes où ils ne se recouvrent pas ; l'album en cours d'abord.
  const parents = [];
  const haut0 = yr - ampleur - 66, bas0 = yr + ampleur + 66, PAS_LIGNE = 19;
  const lignes = { [-1]: [], 1: [] };
  const nLignes = Math.max(1, Math.floor((haut0 - Y0 - 8) / PAS_LIGNE) + 1);
  c.font = "11px system-ui, sans-serif";
  const ranger = (k, q, cote, j) => {
    const texteNom = q.artiste, large = Math.min(etroit ? 84 : 118, c.measureText(texteNom).width) + 14;
    const x = Math.max(xg + large / 2, Math.min(xd - large / 2, k.x + (j - (PARENTS - 1) / 2) * (large * 0.7) + cote * 14));
    for (let l = 0; l < nLignes; l++) {
      const prises = (lignes[cote][l] ??= []);
      if (prises.some(([a, b]) => x - large / 2 < b && x + large / 2 > a)) continue;
      prises.push([x - large / 2, x + large / 2]);
      const y = cote < 0 ? haut0 - l * PAS_LIGNE : bas0 + l * PAS_LIGNE;
      const f = { ...q, cote, x, y, album: k, k: parents.length * 7 + 400,
        pts: cote < 0 ? chute(x, y + 9, k.x - 3, k.y - 11) : chute(k.x + 3, k.y + 11, x, y - 9) };
      parents.push(f);
      const quand = q.annee ? ` (${q.annee})` : "";
      const el = element(texteNom, "fresque__parent", true, cote < 0
        ? `${q.nom}${quand} sonnait déjà comme ${k.nom} : ouvrir l'album`
        : `${q.nom}${quand} sonne comme ${k.nom}, après lui : ouvrir l'album`, () => outils.ouvrirAlbum(q.nom, q.artiste));
      el.style.maxWidth = `${large - 6}px`;
      el.dataset.album = k.nom;
      survoler(el, f);
      poser(el, x, y);
      return;
    }
  };
  for (const k of [...disques].sort((a, b) => Number(b.courant) - Number(a.courant))) {
    const l = etat.liens.get(k.nom);
    if (!l) continue;
    l.entrees.forEach((q, j) => ranger(k, q, -1, j));
    l.sorties.forEach((q, j) => ranger(k, q, 1, j));
  }

  const legende = (texteL, classe, x, y) => {
    const el = document.createElement("span");
    el.className = `fresque__legende ${classe}`;
    el.textContent = texteL;
    poser(el, x, y);
  };
  if (parents.some((f) => f.cote < 0)) legende("Sonnaient déjà ainsi", "fresque__legende--milieu", (xg + xd) / 2, Y0 - 6);
  if (parents.some((f) => f.cote > 0)) legende("Sonneront ainsi", "fresque__legende--milieu", (xg + xd) / 2, Y1 - 4);
  if (avant.length) legende("D'où il vient", "", 16, Y0 - 6);
  if (apres.length) legende("Ce qu'il a fait naître", "fresque__legende--droite", W - 16, Y0 - 6);
  if (etat.avant.length > avant.length) legende(`et ${etat.avant.length - avant.length} autres`, "", 16, Y1 - 4);
  if (etat.apres.length > apres.length) legende(`et ${etat.apres.length - apres.length} autres`, "fresque__legende--droite", W - 16, Y1 - 4);

  // La prédelle.
  const voisins = etat.voisins.slice(0, etroit ? 5 : 8).map((nom, i, l) => {
    const v = { nom, x: (W * (i + 1)) / (l.length + 1), y: H - predelle + (etroit ? 22 : 30), ray: etroit ? 11 : 15, k: i };
    const el = element(nom, "fresque__voisin", true, `Sonne comme ${m.artiste} : ouvrir ses albums`, () => outils.ouvrirArtiste(nom, null));
    el.style.maxWidth = `${W / (l.length + 1) - 8}px`;
    survoler(el, v);
    poser(el, v.x, v.y + v.ray + 8);
    return v;
  });
  if (voisins.length) legende("Même son", "", 16, H - predelle + 2);

  return { W, H, yr, fleuve, disques, flux, parents, voisins, predelle };
}

/* ------------------------------------------------------------ peinture */

/// Le mur : des taches et un grain dans les tons de l'ambiance, peints une
/// fois par taille et par ambiance.
function enduit(W, H, dpr, m) {
  const cle = `${m.id}:${cv.width}x${cv.height}`;
  if (etat.mur?.cle === cle) return etat.mur.image;
  const image = document.createElement("canvas");
  image.width = cv.width;
  image.height = cv.height;
  const g = image.getContext("2d");
  g.scale(dpr, dpr);
  let graine = 77;
  const r = () => (graine = (graine * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < 34; i++) {
    const x = r() * W, y = r() * H, t = 70 + r() * 240, v = g.createRadialGradient(x, y, 0, x, y, t);
    const ton = r() < 0.5 ? m.texte : m.accent, a = 0.035 + r() * 0.05;
    v.addColorStop(0, voile(ton, a));
    v.addColorStop(1, voile(ton, 0));
    g.fillStyle = v;
    g.fillRect(x - t, y - t, t * 2, t * 2);
  }
  g.fillStyle = voile(m.texte, 0.06);
  for (let i = 0; i < (W * H) / 90; i++) g.fillRect(r() * W, r() * H, 1 + r() * 1.3, 1 + r() * 1.3);
  etat.mur = { cle, image };
  return image;
}

/// Un coup de pinceau le long de `pts`, jusqu'à la part `part` : des poils,
/// certains secs. `tirets` : l'artiste n'est pas dans la bibliothèque.
function pinceau(pts, large, ton, k, part, tirets, force) {
  const n = Math.max(2, Math.round((pts.length - 1) * part)), poils = Math.max(2, Math.round(large / 2.2));
  c.lineCap = "round";
  c.lineJoin = "round";
  c.setLineDash(tirets ? [5, 7] : []);
  for (let p = 0; p < poils; p++) {
    const o = (p / (poils - 1) - 0.5) * large, sec = bruit(p * 3.1, k) > 0.45;
    c.strokeStyle = voile(ton, (0.34 + 0.4 * Math.abs(bruit(p * 1.3, k + 2))) * force);
    c.lineWidth = Math.max(1, (large / poils) * 1.5);
    c.beginPath();
    let leve = true;
    for (let i = 0; i <= n && i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const ecart = o + bruit(i * 0.35, k + p) * 1.3;
      if (sec && bruit(i * 0.9, k + p * 5) > 0.5) {
        leve = true;
        continue;
      }
      const x = pts[i][0] - (dy / l) * ecart, y = pts[i][1] + (dx / l) * ecart;
      if (leve) c.moveTo(x, y);
      else c.lineTo(x, y);
      leve = false;
    }
    c.stroke();
  }
  c.setLineDash([]);
}

function peindre(m, h) {
  const p = etat.plan, { W, H } = p, dpr = cv.width / W;
  const part = (ne) => (!ne ? 0 : reduit.matches ? 1 : Math.min(1, (h - ne) / POUSSE_MS));
  const pf = part(etat.nes.fleuve), px = part(etat.nes.flux), pv = part(etat.nes.voisins), pl = part(etat.nes.liens);
  const teinte = (fam) => (fam != null && fam >= 0 && outils.teintes?.length ? outils.teintes[fam % outils.teintes.length] : null);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  c.drawImage(enduit(W, H, dpr, m), 0, 0, W, H);
  const efface = (o) => (etat.survol && etat.survol !== o ? 0.3 : 1);
  const lavis = (x, y, t, ton, a) => {
    const v = c.createRadialGradient(x, y, 0, x, y, t);
    v.addColorStop(0, voile(ton, a));
    v.addColorStop(1, voile(ton, 0));
    c.fillStyle = v;
    c.fillRect(x - t, y - t, t * 2, t * 2);
  };
  for (let i = 0; i < p.fleuve.length; i += 6) lavis(p.fleuve[i][0], p.fleuve[i][1], 110, m.accent, 0.09 * pf);
  // Ce qui vient à lui, ce qui part de lui.
  for (const f of p.flux) {
    if (px <= 0) break;
    const fo = efface(f) * (etat.survol === f ? 1.5 : 1);
    if (f.local) lavis(f.x, f.y, 54, m.accent, 0.14 * px);
    pinceau(f.pts, f.local ? 5 : 2.4, f.local ? m.accent : m.texte, f.k, px, !f.local, f.local ? fo : fo * 0.75);
    if (f.sens < 0 || px > 0.95) {
      c.fillStyle = voile(f.local ? m.accent : m.texte, (f.local ? 1 : 0.6) * efface(f));
      c.beginPath();
      c.arc(f.x, f.y, f.local ? 4.2 : 2.4, 0, TOUR);
      c.fill();
    }
  }
  // Les parents de son de chaque album, dans la couleur de leur famille.
  for (const f of p.parents) {
    if (pl <= 0) break;
    const vif = etat.survol === f || etat.survol === f.album, ton = teinte(f.famille);
    const fo = (etat.survol && !vif ? 0.3 : 1) * (vif ? 1.5 : 1) * (1 - 0.4 * Math.min(1, f.distance ?? 0));
    if (ton?.startsWith("#") && ton.length === 7) pinceau(f.pts, 2.6, ton, f.k, pl, false, fo);
    else pinceau(f.pts, 2.6, m.texte, f.k, pl, false, fo * 0.7);
  }
  // Le fleuve et ses albums.
  if (pf > 0) {
    pinceau(p.fleuve, Math.min(28, H * 0.06), m.accent, 900, pf, false, 1);
    const x0 = p.fleuve[0][0], x1 = p.fleuve.at(-1)[0];
    for (const d of p.disques) {
      if ((d.x - x0) / (x1 - x0) > pf) continue;
      const vif = etat.survol === d;
      if (d.courant) {
        c.strokeStyle = voile(m.texte, 0.8);
        c.lineWidth = 1.4;
        c.beginPath();
        c.arc(d.x, d.y, 15.5, 0, TOUR);
        c.stroke();
      }
      c.fillStyle = m.fond;
      c.beginPath();
      c.arc(d.x, d.y, vif ? 11 : 9.5, 0, TOUR);
      c.fill();
      // Le bord du disque prend la couleur de la famille de l'album.
      const ton = teinte(d.famille);
      c.strokeStyle = ton?.startsWith("#") ? ton : m.accent;
      c.lineWidth = 2.4;
      c.stroke();
      c.fillStyle = m.accent;
      c.beginPath();
      c.arc(d.x, d.y, 2.2, 0, TOUR);
      c.fill();
    }
  }
  // La prédelle : un médaillon par voisin de son.
  if (p.voisins.length && pv > 0) {
    c.fillStyle = voile(m.accent, 0.4);
    for (let x = 16; x < W - 10; x += 20) {
      c.beginPath();
      c.arc(x, H - p.predelle - 8, 1.6, 0, TOUR);
      c.fill();
    }
    p.voisins.forEach((v, i) => {
      if (i / p.voisins.length > pv) return;
      const ton = m.encres[i % m.encres.length], fo = efface(v);
      for (let k = 0; k < 4; k++) {
        c.fillStyle = voile(ton, 0.3 * fo);
        c.beginPath();
        c.ellipse(v.x + bruit(k, v.k) * 2.5, v.y + bruit(k + 5, v.k) * 2.5, v.ray * (1 + 0.14 * bruit(k * 2, v.k)), v.ray * (1 + 0.14 * bruit(k * 3, v.k + 1)), k, 0, TOUR);
        c.fill();
      }
      c.strokeStyle = voile(m.texte, (etat.survol === v ? 0.9 : 0.4) * fo);
      c.lineWidth = etat.survol === v ? 1.6 : 1;
      c.beginPath();
      c.arc(v.x, v.y, v.ray + 3, 0, TOUR);
      c.stroke();
    });
  }
  return pf >= 1 && (px >= 1 || !etat.nes.flux) && (pv >= 1 || !etat.nes.voisins) && (pl >= 1 || !etat.nes.liens);
}

/// Dessine la fresque de l'artiste du morceau `m`, dans la matière `matiere` ;
/// appelée à chaque image par la boucle du Parcours, tant que la vue est
/// ouverte. Ne repeint que si quelque chose a changé.
function fresque(m, matiere, o) {
  outils = o;
  if (m.artiste !== etat.cle) {
    etat.cle = m.artiste;
    charger(m).catch((e) => remonter(e, "parcours : fresque"));
  }
  const W = vue.clientWidth, H = vue.clientHeight;
  if (W < 10 || H < 10) return;
  const taille = `${W}x${H}:${txt(m.t.album, "")}`;
  if (!etat.plan || taille !== etat.taille) {
    etat.taille = taille;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    vue.classList.toggle("fresque--etroit", W < 620);
    etat.plan = composer(W, H, m);
    etat.peinte = "";
  }
  const p = etat.plan, s = etat.survol;
  const quoi = `${matiere.id}:${taille}:${s ? `${s.nom}:${s.x}:${s.y}` : ""}:${etat.version}`;
  if (quoi === etat.peinte) return;
  const finie = peindre(matiere, performance.now());
  if (finie) etat.peinte = quoi;
  cv.dataset.peinte = finie ? "1" : "0";
  cv.dataset.traits = String(p.flux.length + p.disques.length + p.voisins.length + p.parents.length);
}

export { fresque };
