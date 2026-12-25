// SPDX-License-Identifier: GPL-3.0-or-later
// Compagnon iOS : valises → albums → pistes, et le lecteur en bas.
// Au plus simple : un toucher sur ▶ d'une pochette lance l'album.
'use strict';

const invoke = window.__TAURI__.core.invoke;
const $ = (id) => document.getElementById(id);

const LIBELLES_REGLES = { 'recents': 'Récents', 'peu-ecoutes': 'Peu écoutés' };

// Le catalogue de la bibliothèque du Mac (`distant.rs`), ouvert comme une valise.
// Celui du premier ordinateur ; les suivants : `.bibliotheque-<id>`.
const BIBLIOTHEQUE = '.bibliotheque';
const estCatalogue = (nom) => nom === BIBLIOTHEQUE || nom.startsWith(`${BIBLIOTHEQUE}-`);

const etat = {
  ecran: 'valises',     // valises | albums | album | playlist | file
  nbValises: 0,         // valises de l'iPhone, catalogue du Mac compris
  locale: null,         // dernière valise de l'iPhone ouverte
  bibs: [],             // catalogues des ordinateurs : { nom, mac, albums }
  ouverte: null,        // nom de la valise ou du catalogue ouvert
  albums: [],
  album: null,          // album affiché dans l'écran « album »
  distante: false,      // le catalogue du Mac est ouvert
  recherche: '',        // filtre des albums du catalogue
  selections: null,     // playlists et rangées de l'ordinateur ouvert
  playlist: null,       // playlist affichée dans l'écran « playlist »
  vue: 'selection',     // vue du catalogue : selection | playlists | az
};

function el(balise, classe, texte) {
  const n = document.createElement(balise);
  if (classe) n.className = classe;
  if (texte != null) n.textContent = texte;
  return n;
}

function duree(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Une durée d'album ou de playlist : « 47 min », « 1 h 05 ». */
function dureeLongue(ms) {
  const minutes = Math.round(ms / 60000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}` : `${minutes} min`;
}

/** L'adresse de la pochette d'un album, servie par le protocole `pochette`
 *  (`src/pochettes.rs`) : WebKit la lit, la décode et la garde en cache
 *  lui-même, sans passer par le fil de l'interface. */
const pochette = (id, petite) => (id
  ? `pochette://localhost/${petite ? 'petite/' : ''}${encodeURIComponent(id)}`
  : null);

/** Pose la pochette `id` sur `img` ; un album sans pochette garde le fond
 *  de l'image vide, sans icône d'image cassée. `petite` : la vignette
 *  (grilles, rangées, listes), bien plus légère à décoder que la pochette
 *  entière, gardée pour l'en-tête d'un album et le lecteur déplié. */
function poserPochette(img, id, petite) {
  const url = pochette(id, petite);
  if (!url) { img.removeAttribute('src'); return; }
  img.onerror = () => { img.onerror = null; img.removeAttribute('src'); };
  img.src = url;
}

// Les vignettes ne sont demandées qu'à l'approche de l'écran : le catalogue
// porte des milliers d'albums.
const visibles = new IntersectionObserver((entrees) => {
  for (const e of entrees) {
    if (!e.isIntersecting) continue;
    visibles.unobserve(e.target);
    poserPochette(e.target, e.target.dataset.album, true);
  }
}, { rootMargin: '600px 0px' });

function imagePochette(id, classe, paresseuse) {
  const img = el('img', classe);
  img.alt = '';
  img.decoding = 'async';
  if (paresseuse) {
    img.dataset.album = id;
    visibles.observe(img);
  } else {
    poserPochette(img, id);
  }
  return img;
}

function icone(id, classe) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', `icone ${classe || ''}`);
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

/** Remplace l'icône d'un bouton (lecture ↔ pause). */
function changerIcone(bouton, id) {
  const use = bouton.querySelector('use');
  if (use.getAttribute('href') !== `#${id}`) use.setAttribute('href', `#${id}`);
}

/** Le bouton retour flottant : affiché seulement s'il mène quelque part. */
function retour(action) {
  $('retour').hidden = !action;
  $('retour').onclick = action || null;
}

/** Dans le catalogue, le morceau vient de l'ordinateur avant de jouer : on le
 *  dit. Rend `true` si la demande a abouti. */
async function attendreMac(promesse) {
  let dit = false;
  const minuterie = etat.distante
    ? setTimeout(() => { dit = true; dire('Le morceau arrive de l’ordinateur…'); }, 400)
    : null;
  let fait = true;
  try {
    await promesse;
    clearTimeout(minuterie);
    if (dit) effacerPassage();
  } catch (e) {
    clearTimeout(minuterie);
    fait = false;
    dire(etat.distante ? `Morceau indisponible : ${e}` : String(e));
  }
  rafraichir();
  return fait;
}

/** Marque `bouton` occupé tant que `action` court : le toucher se voit tout
 *  de suite, et un second toucher n'empile pas une seconde demande. */
function occuper(bouton, action) {
  if (bouton.classList.contains('occupe')) return;
  bouton.classList.add('occupe');
  Promise.resolve().then(action).finally(() => bouton.classList.remove('occupe'));
}

/** Le contenu, vidé pour un nouvel écran, qui entre en fondu : le changement
 *  d'écran se lit, sans retarder le toucher. */
const sobre = window.matchMedia('(prefers-reduced-motion: reduce)');
function nouvelEcran() {
  deplierLecteur(false);
  const contenu = $('contenu');
  contenu.replaceChildren();
  if (!sobre.matches && contenu.animate) {
    contenu.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  }
  return contenu;
}

const jouer = (albumId, rang) => attendreMac(invoke('jouer', { albumId, rang }));
const jouerPlaylist = (id, rang) => attendreMac(invoke('jouer_playlist', { id, rang }));
const aLaSuite = (albumId) => attendreMac(invoke('ajouter_album', { albumId }));

/** Une playlist « dans l'esprit de » l'album `albumId` (`depart` : album ou
 *  artiste) ou, sans album, du morceau en cours : l'ordinateur la calcule
 *  (une vingtaine de secondes au premier calcul), le téléphone la joue. */
async function jouerEsprit(depart, albumId) {
  const minuterie = setTimeout(() => dire('L’ordinateur compose la playlist…'), 300);
  try {
    const e = await invoke('jouer_esprit', { depart, albumId: albumId ?? null });
    clearTimeout(minuterie);
    dire(`${e.nom} · ${e.pistes} morceaux`, true);
    // La file est la playlist : on la montre, le morceau en cours au centre.
    if (etat.ecran === 'file') afficherFile(true); else ouvrirFile();
  } catch (err) {
    clearTimeout(minuterie);
    dire(String(err));
  }
  rafraichir();
}

/* ------------------------------------------------------------ valises */

/** Le nom court d'un ordinateur : « MacBook Pro de François » → « MacBook Pro ». */
const nomCourt = (n) => (n || 'Mac').replace(/\s+(de|d’|d')\s*\S.*$/i, '').replace(/\.local$/, '');

/** La valise de l'iPhone à ouvrir : la dernière ouverte, sinon la plus récente
 *  (les noms portent leur date). */
function valiseLocale(liste) {
  if (etat.locale && liste.some((v) => v.nom === etat.locale)) return etat.locale;
  return liste.length ? liste.map((v) => v.nom).sort().at(-1) : null;
}

/** Pas d'écran de choix : on ouvre la valise de l'iPhone, sinon la
 *  bibliothèque du Mac ; la bascule en tête des albums passe de l'une à l'autre. */
async function afficherValises() {
  etat.ecran = 'valises';
  montrerIndex(null);
  retour(null);
  const liste = await invoke('valises').catch(() => []);
  etat.bibs = await invoke('bibliotheque').catch(() => []);
  etat.nbValises = liste.length + etat.bibs.length;
  const locale = valiseLocale(liste);
  const bib = etat.bibs.find((b) => b.nom === etat.ouverte) || etat.bibs[0];
  // La valise choisie, puis les autres de l'iPhone de la plus récente à la
  // plus ancienne, puis les catalogues des ordinateurs : une valise arrivée à
  // moitié (envoi interrompu, iPhone plein) ne doit pas laisser l'écran vide.
  const essais = [];
  if (etat.distante && bib) essais.push(bib.nom);
  if (locale) essais.push(locale);
  essais.push(...liste.map((v) => v.nom).sort().reverse());
  if (bib) essais.push(bib.nom);
  essais.push(...etat.bibs.map((b) => b.nom));
  const illisibles = [];
  for (const nom of new Set(essais)) {
    try {
      await ouvrirValise(nom);
      if (illisibles.length) dire(`Illisible, laissée de côté : ${illisibles.join(', ')}.`, true);
      return;
    } catch (e) {
      console.warn(`valise ${nom} illisible`, e);
      illisibles.push(estCatalogue(nom) ? 'la bibliothèque d’un ordinateur' : `« ${nom} »`);
    }
  }
  const contenu = nouvelEcran();
  const p = el('p', 'vide');
  if (illisibles.length) {
    p.append(`Aucune valise lisible sur l’iPhone (${illisibles.join(', ')}). `,
      'Un envoi interrompu, ou un iPhone plein, peut en être la cause : renvoyer la valise depuis le Mac.');
  } else {
    p.append('Rien sur l’iPhone pour l’instant. Sur le Mac, mode Valise : appairer l’iPhone, ',
      'puis sa bibliothèque arrive ici d’elle-même ; ou préparer une valise.');
  }
  contenu.append(p);
}

/* ------------------------------------------------------------- albums */

async function ouvrirValise(nom) {
  etat.albums = await invoke('ouvrir_valise', { nom });
  etat.distante = estCatalogue(nom);
  etat.selections = etat.distante ? await invoke('selections').catch(() => null) : null;
  etat.ouverte = nom;
  if (!etat.distante) etat.locale = nom;
  etat.recherche = '';
  etat.defilement = 0;
  afficherAlbums();
}

/** Sans accents ni majuscules, pour la recherche. */
const plat = (t) => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** La rubrique d'un album : sa règle dans une valise, l'initiale de
 *  l'artiste dans le catalogue (rangé par artiste). */
function rubrique(a) {
  if (!etat.distante) return LIBELLES_REGLES[a.regle] || a.regle;
  const i = plat(a.artiste).trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(i) ? i : '#';
}

/** « iPhone · MacBook Pro · iMac » en tête des albums : une pastille par
 *  source, sur une ligne ; un toucher passe de l'une à l'autre. */
function bascule() {
  const b = el('div', 'bascule');
  const choix = (texte, actif, aller) => {
    const c = el('button', 'bascule__choix', texte);
    if (actif) {
      c.classList.add('bascule__choix--actif');
      c.setAttribute('aria-current', 'true');
    } else {
      c.onclick = aller;
    }
    b.append(c);
    return c;
  };
  // Pas de valise sur l'iPhone : seuls les ordinateurs restent.
  if (etat.nbValises > etat.bibs.length) {
    choix('iPhone', !etat.distante, async () => {
      const locale = valiseLocale(await invoke('valises'));
      if (locale) ouvrirValise(locale);
      else dire('Aucune valise sur l’iPhone : le Mac en prépare une dans son mode Valise.');
    });
  }
  for (const bib of etat.bibs) {
    const c = choix(nomCourt(bib.mac), etat.ouverte === bib.nom, () => ouvrirValise(bib.nom));
    c.setAttribute('aria-label', `Bibliothèque de ${bib.mac}`);
  }
  return b;
}

/** Les vues du catalogue d'un ordinateur, sous la bascule : la sélection
 *  (derniers ajouts, au hasard, rangées du Mac), ses playlists, tout de A à Z. */
function vues() {
  const s = etat.selections;
  const liste = [['selection', 'Sélection']];
  if (s && s.playlists.length) liste.push(['playlists', 'Playlists']);
  liste.push(['az', 'A–Z']);
  if (!liste.some(([id]) => id === etat.vue)) etat.vue = 'selection';
  const b = el('div', 'vues');
  for (const [id, texte] of liste) {
    const c = el('button', 'vues__choix', texte);
    if (id === etat.vue) {
      c.classList.add('vues__choix--actif');
      c.setAttribute('aria-current', 'true');
    } else {
      c.onclick = () => { etat.vue = id; etat.defilement = 0; afficherAlbums(); };
    }
    b.append(c);
  }
  return b;
}

function afficherAlbums() {
  etat.ecran = 'albums';
  retour(null);
  montrerIndex(null);
  const contenu = nouvelEcran();
  const tete = el('div', 'tete');
  if (etat.bibs.length) tete.append(bascule());
  contenu.append(tete);
  // Dans un conteneur à part : remplirAlbums vide ce qu'il remplit, pas l'en-tête.
  const liste = el('div');
  if (!etat.distante) {
    // La valise se cherche aussi, dès qu'elle ne tient plus sur un écran.
    if (etat.albums.length > 9) contenu.append(champRecherche(liste));
    contenu.append(liste);
    remplirAlbums(liste);
  } else {
    tete.append(vues());
    contenu.append(liste);
    if (etat.vue === 'selection') {
      remplirRangees(liste);
    } else if (etat.vue === 'playlists') {
      remplirPlaylists(liste);
    } else {
      liste.before(champRecherche(liste));
      remplirAlbums(liste);
    }
  }
  window.scrollTo(0, etat.defilement || 0);
}

/* Index A–Z du catalogue, au bord droit comme dans Contacts : toucher ou
 * glisser le doigt sur une lettre mène à sa rubrique. */
const index = $('index');
function montrerIndex(lettres) {
  index.replaceChildren();
  index.hidden = !lettres || lettres.length < 2;
  document.body.classList.toggle('avec-index', !index.hidden);
  if (index.hidden) return;
  for (const l of lettres) {
    const b = el('span', 'index__lettre', l);
    b.dataset.lettre = l;
    index.append(b);
  }
}
let derniereLettre = null;
function allerALettre(x, y) {
  const c = document.elementFromPoint(x, y);
  const l = c && c.dataset && c.dataset.lettre;
  if (!l || l === derniereLettre) return;
  derniereLettre = l;
  const titre = document.getElementById(`rubrique-${l}`);
  if (titre) window.scrollTo(0, titre.getBoundingClientRect().top + window.scrollY - 8);
}
index.addEventListener('touchstart', (e) => {
  e.preventDefault();
  derniereLettre = null;
  allerALettre(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: false });
index.addEventListener('touchmove', (e) => {
  e.preventDefault();
  allerALettre(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: false });
index.addEventListener('click', (e) => { derniereLettre = null; allerALettre(e.clientX, e.clientY); });

/** Le champ de recherche au-dessus d'une grille d'albums (valise de l'iPhone
 *  ou vue A–Z d'un ordinateur) : il filtre `liste` pendant la frappe. */
function champRecherche(liste) {
  const champ = el('input', 'recherche');
  champ.type = 'search';
  champ.placeholder = 'Artiste, album';
  champ.enterKeyHint = 'search';
  champ.autocapitalize = 'off';
  champ.spellcheck = false;
  champ.setAttribute('autocorrect', 'off');
  champ.setAttribute('aria-label', 'Chercher un artiste ou un album');
  // « Rechercher » du clavier le range : la grille reprend l'écran.
  champ.onkeydown = (e) => { if (e.key === 'Enter') champ.blur(); };
  champ.value = etat.recherche;
  let attente = null;
  champ.oninput = () => {
    clearTimeout(attente);
    attente = setTimeout(() => {
      etat.recherche = champ.value;
      remplirAlbums(liste);
    }, 200);
  };
  return champ;
}

/** Une pochette : un toucher ouvre l'album, ▶ le lance. */
function carteAlbum(a) {
  const carte = el('div', 'album');
  carte.dataset.album = a.id;
  if (lecteur.derniere && lecteur.derniere.album_id === a.id) carte.classList.add('album--en-cours');
  const image = el('div', 'album__image');
  const ouvrir = el('button', 'album__ouvrir');
  ouvrir.setAttribute('aria-label', `${a.album}, ${a.artiste}`);
  ouvrir.append(imagePochette(a.id, 'album__pochette', true));
  ouvrir.onclick = () => afficherAlbum(a);
  const lire = el('button', 'album__lire');
  lire.setAttribute('aria-label', `Lire ${a.album}`);
  lire.append(icone('i-lecture'));
  lire.onclick = () => occuper(lire, () => jouer(a.id, 0));
  image.append(ouvrir, lire);
  carte.append(image, el('div', 'album__nom', a.album), el('div', 'album__artiste', a.artiste));
  return carte;
}

/* ------------------------------------------------------------ rangées */

/** Rangées de la page d'accueil du Mac après Derniers ajouts et Au hasard. */
const AUTRES = 4;

/** Tirage du jour : le même toute la journée (graine = date locale). */
function auHasard(albums, n) {
  const d = new Date();
  let g = d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  const alea = () => { g = (g * 1103515245 + 12345) % 2147483648; return g / 2147483648; };
  const v = albums.slice();
  for (let i = v.length - 1; i > 0; i--) {
    const j = Math.floor(alea() * (i + 1));
    [v[i], v[j]] = [v[j], v[i]];
  }
  return v.slice(0, n);
}

/** Une rangée horizontale titrée, qui défile au doigt. */
function rangee(titre, elements) {
  const bloc = el('section', 'rangee');
  bloc.append(el('h2', 'rangee__titre', titre));
  const piste = el('div', 'rangee__defile');
  piste.append(...elements);
  bloc.append(piste);
  return bloc;
}

/** La mosaïque d'une playlist : ses quatre premiers albums (un seul s'il n'y
 *  en a qu'un). */
function mosaique(albums, classe) {
  const m = el('div', `mosaique ${classe}`);
  if (albums.length < 4) m.classList.add('mosaique--une');
  for (const id of albums.slice(0, albums.length < 4 ? 1 : 4)) {
    m.append(imagePochette(id, 'mosaique__image', true));
  }
  return m;
}

/** La vue « Sélection » du catalogue : les rangées de l'ordinateur
 *  (derniers ajouts, page d'accueil d'Écouter) et un tirage au hasard. */
function remplirRangees(conteneur) {
  conteneur.replaceChildren();
  const s = etat.selections || { rangees: [], playlists: [] };
  const parId = new Map(etat.albums.map((a) => [a.id, a]));
  // Derniers ajouts et Au hasard d'abord, puis au plus AUTRES rangées du Mac :
  // l'écran est petit, la grille A–Z suit.
  const parRangee = new Map(s.rangees.map((r) => [r.id, r]));
  // Sans tirage du Mac (page d'accueil pas calculée), celui du téléphone.
  if (!parRangee.has('hasard') && etat.albums.length > 8) {
    parRangee.set('hasard', { id: 'hasard', titre: 'Au hasard', albums: auHasard(etat.albums, 20).map((a) => a.id) });
  }
  const rangees = ['derniers', 'hasard'].map((id) => parRangee.get(id)).filter(Boolean)
    .concat(s.rangees.filter((r) => r.id !== 'derniers' && r.id !== 'hasard').slice(0, AUTRES));
  for (const r of rangees) {
    const albums = r.albums.map((id) => parId.get(id)).filter(Boolean);
    if (albums.length) conteneur.append(rangee(r.titre, albums.map(carteAlbum)));
  }
  if (!conteneur.childElementCount) conteneur.append(el('p', 'vide', 'Rien à proposer pour l’instant.'));
}

/** Les playlists de l'ordinateur, en liste : mosaïque, nom, d'où elle vient. */
function remplirPlaylists(conteneur) {
  conteneur.replaceChildren();
  for (const p of (etat.selections || { playlists: [] }).playlists) {
    const b = el('button', 'ligne-playlist');
    b.setAttribute('aria-label', `Playlist ${p.nom}`);
    const textes = el('span', 'piste__textes');
    textes.append(el('span', 'piste__titre', p.nom),
      el('span', 'piste__artiste', p.origine ? `« ${p.origine} » · ${p.pistes} morceaux` : `${p.pistes} morceaux`));
    b.append(mosaique(p.albums, 'ligne-playlist__mosaique'), textes);
    b.onclick = () => afficherPlaylist(p);
    conteneur.append(b);
  }
}

/* ----------------------------------------------------------- playlist */

async function afficherPlaylist(p) {
  if (etat.ecran === 'albums') etat.defilement = window.scrollY;
  etat.ecran = 'playlist';
  etat.playlist = p;
  montrerIndex(null);
  retour(afficherAlbums);
  const contenu = nouvelEcran();
  window.scrollTo(0, 0);
  const tete = el('div', 'entete-album');
  const textes = el('div');
  const longueur = dureeLongue(p.duree_ms);
  textes.append(el('div', 'entete-album__nom', p.nom),
    el('div', 'entete-album__artiste', p.origine ? `« ${p.origine} »` : ''),
    el('div', 'entete-album__annee', `${p.pistes} morceaux · ${longueur}`));
  const lire = el('button', 'lire');
  lire.append(icone('i-lecture'), el('span', null, 'Lire'));
  lire.onclick = () => occuper(lire, () => jouerPlaylist(p.id, 0));
  const actions = el('div', 'entete-album__actions');
  actions.append(lire);
  tete.append(mosaique(p.albums, 'entete-album__pochette'), textes, actions);
  contenu.append(tete);

  const pistes = await invoke('pistes_playlist', { id: p.id }).catch((e) => { dire(String(e)); return []; });
  if (etat.ecran !== 'playlist' || etat.playlist !== p) return;
  pistes.forEach((t, rang) => {
    const b = el('button', 'piste');
    b.dataset.piste = t.id;
    const textes = el('span', 'piste__textes');
    textes.append(el('span', 'piste__titre', t.titre), el('span', 'piste__artiste', t.artiste || ''));
    b.append(imagePochette(t.album_id, 'piste__pochette', true), textes,
      el('span', 'piste__duree', duree(t.duree_ms)));
    b.onclick = () => occuper(b, () => jouerPlaylist(p.id, rang));
    contenu.append(b);
  });
  lecteur.marquee = undefined;
  rafraichir();
}

/* Le catalogue porte des milliers d'albums : la grille d'une rubrique n'est
 * remplie qu'à l'approche de l'écran. D'ici là elle garde la hauteur qu'elle
 * aura, pour que le défilement et l'index A–Z tombent juste. */
const grillesAVenir = new IntersectionObserver((entrees) => {
  for (const e of entrees) {
    if (e.isIntersecting) remplirGrille(e.target);
  }
}, { rootMargin: '1200px 0px' });

function remplirGrille(grille) {
  grillesAVenir.unobserve(grille);
  const albums = grille.albumsAVenir;
  if (!albums) return;
  grille.albumsAVenir = null;
  grille.append(...albums.map(carteAlbum));
  grille.style.minHeight = '';
}

/** Hauteur d'une grille de `n` albums (`.grille` : colonnes de 96 px au
 *  moins, 10 px entre elles, 14 px entre les rangs ; nom et artiste sous la
 *  pochette carrée). */
function hauteurGrille(largeur) {
  const colonnes = Math.max(1, Math.floor((largeur + 10) / 106));
  const cote = (largeur - 10 * (colonnes - 1)) / colonnes;
  return (n) => {
    const rangs = Math.ceil(n / colonnes);
    return rangs * (cote + 40) + Math.max(0, rangs - 1) * 14;
  };
}

function remplirAlbums(contenu) {
  grillesAVenir.disconnect();
  contenu.replaceChildren();
  const lettres = [];
  const cherche = plat(etat.recherche).trim();
  let albums = cherche
    ? etat.albums.filter((a) => plat(`${a.artiste} ${a.album}`).includes(cherche))
    : etat.albums;
  // Une rubrique par lettre : « É » avec les E, « # » d'abord (le Mac range
  // les accents et les chiffres à part).
  if (etat.distante) {
    const cle = (a) => (rubrique(a) === '#' ? ' ' : rubrique(a));
    albums = albums.map((a, i) => [cle(a), i, a]).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1])).map((x) => x[2]);
  }
  if (!albums.length) {
    contenu.append(el('p', 'vide', cherche ? `Aucun album pour « ${etat.recherche.trim()} ».` : 'Aucun album.'));
  }
  const groupes = [];
  for (const a of albums) {
    const r = rubrique(a);
    if (!groupes.length || groupes.at(-1).regle !== r) groupes.push({ regle: r, albums: [] });
    groupes.at(-1).albums.push(a);
  }
  const hauteur = hauteurGrille(contenu.clientWidth || window.innerWidth - 32);
  // Ce qui tient dans les deux premiers écrans est rempli tout de suite.
  let avant = contenu.getBoundingClientRect().top;
  const premiers = 2 * window.innerHeight;
  for (const g of groupes) {
    const titre = el('h2', 'rubrique', g.regle);
    if (etat.distante) { titre.id = `rubrique-${g.regle}`; lettres.push(g.regle); }
    const grille = el('div', 'grille');
    contenu.append(titre, grille);
    const h = hauteur(g.albums.length);
    if (avant < premiers) {
      grille.append(...g.albums.map(carteAlbum));
    } else {
      grille.albumsAVenir = g.albums;
      grille.style.minHeight = `${h}px`;
      grillesAVenir.observe(grille);
    }
    avant += h + 60;
  }
  montrerIndex(etat.distante && etat.ecran === 'albums' ? lettres : null);
}

/* -------------------------------------------------------------- album */

async function afficherAlbum(a) {
  if (etat.ecran === 'albums') etat.defilement = window.scrollY;
  etat.ecran = 'album';
  montrerIndex(null);
  etat.album = a;
  retour(afficherAlbums);
  const contenu = nouvelEcran();
  window.scrollTo(0, 0);
  const tete = el('div', 'entete-album');
  const textes = el('div');
  const total = el('div', 'entete-album__total');
  textes.append(el('div', 'entete-album__nom', a.album),
    el('div', 'entete-album__artiste', a.artiste),
    el('div', 'entete-album__annee', a.annee ? String(a.annee) : ''),
    total);
  const lire = el('button', 'lire');
  lire.append(icone('i-lecture'), el('span', null, 'Lire'));
  lire.onclick = () => occuper(lire, () => jouer(a.id, 0));
  const suite = el('button', 'lire lire--second');
  suite.append(icone('i-a-la-suite'), el('span', null, 'À la suite'));
  // « Ajouté » seulement si l'album est bien entré dans la file.
  suite.onclick = () => occuper(suite, async () => {
    if (!await aLaSuite(a.id)) return;
    suite.lastChild.textContent = 'Ajouté';
    setTimeout(() => { suite.lastChild.textContent = 'À la suite'; }, 1500);
  });
  const actions = el('div', 'entete-album__actions');
  actions.append(lire, suite);
  tete.append(imagePochette(a.id, 'entete-album__pochette'), textes, actions);
  contenu.append(tete);
  if (etat.distante) {
    // ✦ : deux départs, l'album ou son artiste, dépliés sous l'en-tête.
    actions.classList.add('entete-album__actions--trois');
    const choix = el('div', 'esprit');
    choix.hidden = true;
    const depart = (depart, texte) => {
      const b = el('button', 'lire lire--second');
      b.append(icone('i-esprit'), el('span', null, texte));
      b.onclick = () => {
        choix.hidden = true;
        esprit.classList.remove('lire--actif');
        occuper(esprit, () => jouerEsprit(depart, a.id));
      };
      return b;
    };
    choix.append(depart('album', 'Dans l’esprit de cet album'),
      depart('artiste', `Radio à partir de ${a.artiste}`));
    const esprit = el('button', 'lire lire--second lire--rond');
    esprit.setAttribute('aria-label', 'Playlist dans l’esprit de cet album');
    esprit.append(icone('i-esprit'));
    esprit.onclick = () => { choix.hidden = !choix.hidden; esprit.classList.toggle('lire--actif', !choix.hidden); };
    actions.append(esprit);
    contenu.append(choix);
  }

  const pistes = await invoke('pistes', { albumId: a.id }).catch((e) => { dire(String(e)); return []; });
  // Un autre écran a pu s'ouvrir entre-temps : ses lignes ne sont pas à nous.
  if (etat.ecran !== 'album' || etat.album !== a) return;
  if (pistes.length) {
    const ms = pistes.reduce((t, p) => t + (p.duree_ms || 0), 0);
    total.textContent = `${pistes.length} morceau${pistes.length > 1 ? 'x' : ''}${ms ? ` · ${dureeLongue(ms)}` : ''}`;
  }
  // Une compilation : l'artiste de chaque morceau sous son titre, quand ce
  // n'est pas celui de l'album.
  const autre = (p) => p.artiste && plat(p.artiste).trim() !== plat(a.artiste).trim();
  pistes.forEach((p, rang) => {
    const b = el('button', 'piste');
    b.dataset.piste = p.id;
    let titre = el('span', 'piste__titre', p.titre);
    if (autre(p)) {
      const textes = el('span', 'piste__textes');
      textes.append(titre, el('span', 'piste__artiste', p.artiste));
      titre = textes;
    }
    b.append(el('span', 'piste__no', String(rang + 1)), titre,
      el('span', 'piste__duree', duree(p.duree_ms)));
    b.onclick = () => occuper(b, () => jouer(a.id, rang));
    contenu.append(b);
  });
  lecteur.marquee = undefined;
  rafraichir();
}

/* --------------------------------------------------------------- file */

// L'écran d'où l'on est venu, pour que « retour » y ramène.
let avantFile = null;

function ouvrirFile() {
  if (etat.ecran === 'file') return;
  if (etat.ecran === 'albums') etat.defilement = window.scrollY;
  const ecran = etat.ecran;
  const album = etat.album;
  const playlist = etat.playlist;
  avantFile = () => {
    if (ecran === 'album' && album) afficherAlbum(album);
    else if (ecran === 'playlist' && playlist) afficherPlaylist(playlist);
    else if (ecran === 'albums') afficherAlbums();
    else afficherValises();
  };
  etat.ecran = 'file';
  montrerIndex(null);
  retour(avantFile);
  nouvelEcran();
  window.scrollTo(0, 0);
  afficherFile(true);
}

async function afficherFile(centrer) {
  const f = await invoke('file_lecture').catch((e) => { dire(String(e)); return null; });
  if (!f || etat.ecran !== 'file') return;
  lecteur.rangFile = f.rang;
  const contenu = $('contenu');
  contenu.replaceChildren(el('h2', 'regle regle--sous-retour', 'File'));
  if (!f.pistes.length) {
    contenu.append(el('p', 'vide', 'La file est vide.'));
    return;
  }
  let enCours = null;
  f.pistes.forEach((p, rang) => {
    const ligne = el('div', 'piste-file');
    if (f.rang != null && rang < f.rang) ligne.classList.add('piste-file--passee');
    const b = el('button', 'piste');
    if (rang === f.rang) { b.classList.add('piste--en-cours'); enCours = ligne; }
    const textes = el('span', 'piste__textes');
    textes.append(el('span', 'piste__titre', p.titre), el('span', 'piste__artiste', p.artiste || ''));
    b.append(textes, el('span', 'piste__duree', duree(p.duree_ms)));
    b.onclick = () => occuper(b, () => attendreMac(invoke('sauter_a', { rang })));
    ligne.append(b);
    if (rang >= f.retirable) {
      const x = el('button', 'piste-file__retirer');
      x.setAttribute('aria-label', `Retirer ${p.titre}`);
      x.append(icone('i-retirer'));
      // Refusé (la piste vient d'être confiée à la sortie) : la file se
      // réaffiche quand même, à jour.
      x.onclick = () => invoke('retirer_de_la_file', { rang })
        .catch((e) => dire(String(e), true))
        .then(() => afficherFile(false));
      ligne.append(x);
    }
    contenu.append(ligne);
  });
  if (centrer && enCours) enCours.scrollIntoView({ block: 'center' });
}

/* ------------------------------------------------------------ lecteur */

const lecteur = {
  derniere: null,      // dernier état lu
  albumPochette: null, // album dont la pochette est affichée
  glisse: false,       // le doigt est sur le curseur : ne pas le bouger
  rangFile: null,      // rang en cours au dernier affichage de la file
  marquee: undefined,  // morceau surligné dans l'écran affiché (undefined : à refaire)
  gelPause: 0,         // jusqu'à cet instant, le bouton pause garde ce qu'on vient de toucher
  gelCurseur: false,   // une position vient d'être demandée : le curseur l'attend
  albumMarque: undefined, // album surligné dans les grilles (undefined : à refaire)
};

/** Aléatoire et répétition du lecteur déplié, tels que le lecteur les dit. */
function montrerModes(alea, repetition) {
  const a = $('alea');
  if (a.getAttribute('aria-pressed') !== String(alea)) a.setAttribute('aria-pressed', String(alea));
  const r = $('repetition');
  const actif = repetition !== 'aucune';
  if (r.getAttribute('aria-pressed') !== String(actif)) r.setAttribute('aria-pressed', String(actif));
  changerIcone(r, repetition === 'une' ? 'i-repeter-une' : 'i-repeter');
  const nom = { aucune: 'Répéter', toutes: 'Répéter : toute la file', une: 'Répéter : ce morceau' }[repetition] || 'Répéter';
  if (r.getAttribute('aria-label') !== nom) r.setAttribute('aria-label', nom);
}

/** Surligne l'album qui joue dans la grille ou les rangées affichées. */
function marquerAlbum(l) {
  if (etat.ecran !== 'albums') return;
  const id = l && l.album_id ? l.album_id : null;
  if (lecteur.albumMarque === id) return;
  lecteur.albumMarque = id;
  for (const c of document.querySelectorAll('.album--en-cours')) c.classList.remove('album--en-cours');
  if (id == null) return;
  for (const c of document.querySelectorAll('.album')) {
    if (c.dataset.album === id) c.classList.add('album--en-cours');
  }
}

/** Écrit `texte` dans `n` s'il a changé : l'état est relu deux fois par
 *  seconde, l'écran n'est retouché que pour ce qui bouge. */
function ecrire(n, texte) {
  if (n.textContent !== texte) n.textContent = texte;
}

function montrerPause(pause) {
  for (const b of [$('pause'), $('c-pause')]) {
    changerIcone(b, pause ? 'i-lecture' : 'i-pause');
    b.setAttribute('aria-label', pause ? 'Lecture' : 'Pause');
  }
}

/** Surligne le morceau en cours dans l'album ou la playlist affichés. */
function marquerEnCours(l) {
  if (etat.ecran !== 'album' && etat.ecran !== 'playlist') return;
  const id = l && l.piste_id != null ? String(l.piste_id) : null;
  if (lecteur.marquee === id) return;
  lecteur.marquee = id;
  for (const b of document.querySelectorAll('.piste')) {
    b.classList.toggle('piste--en-cours', id != null && b.dataset.piste === id);
  }
}

function afficherPochetteLecteur(albumId) {
  if (lecteur.albumPochette === albumId) return;
  lecteur.albumPochette = albumId;
  poserPochette($('l-pochette'), albumId, true);
}

/* Le lecteur est une barre basse (pochette, titre, pause, suivante) qui
 * laisse l'écran aux pochettes ; un toucher sur le titre, ou un glissement
 * vers le haut, la déplie en lecteur complet (curseur, précédente, file…).
 * Elle se replie par sa poignée, un glissement vers le bas, ou dès qu'on
 * change d'écran ou qu'on fait défiler. */
function deplierLecteur(deplie) {
  const l = $('lecteur');
  if (l.classList.contains('lecteur--deplie') === deplie) return;
  l.classList.toggle('lecteur--deplie', deplie);
  document.body.classList.toggle('lecteur-deplie', deplie);
  $('l-piste').setAttribute('aria-label', deplie ? 'Voir l’album' : 'Ouvrir le lecteur');
  $('l-piste').setAttribute('aria-expanded', String(deplie));
}
const lecteurDeplie = () => $('lecteur').classList.contains('lecteur--deplie');

// Une seule demande d'état à la fois : si le lecteur tarde, les sondages ne
// s'empilent pas ; un rafraîchissement demandé entre-temps est fait après.
let rafraichissement = null;
let rafraichirEncore = false;
function rafraichir() {
  if (rafraichissement) { rafraichirEncore = true; return rafraichissement; }
  rafraichissement = lireEtatLecture().finally(() => {
    rafraichissement = null;
    if (rafraichirEncore) { rafraichirEncore = false; rafraichir(); }
  });
  return rafraichissement;
}

async function lireEtatLecture() {
  const l = await invoke('etat_lecture').catch(() => null);
  lecteur.derniere = l;
  if ($('lecteur').hidden !== !l) {
    $('lecteur').hidden = !l;
    document.body.classList.toggle('avec-lecteur', !!l);
    if (!l) deplierLecteur(false);
  }
  marquerEnCours(l);
  marquerAlbum(l);
  if (!l) return;
  montrerModes(l.alea, l.repetition);
  $('esprit').hidden = !etat.distante;
  afficherPochetteLecteur(l.album_id);
  ecrire($('l-titre'), l.titre || '');
  ecrire($('l-artiste'), [l.artiste, l.album].filter(Boolean).join(' — '));
  if (Date.now() >= lecteur.gelPause) montrerPause(l.pause);
  const part = l.duree_ms ? Math.min(1, l.position_ms / l.duree_ms) : 0;
  if (!lecteur.glisse && !lecteur.gelCurseur) placerCurseur(part, l.position_ms, l.duree_ms);

  if (etat.ecran === 'file' && l.rang !== lecteur.rangFile) afficherFile(false);
}

function placerCurseur(part, position_ms, duree_ms) {
  const c = $('l-curseur');
  c.value = Math.round(part * 1000);
  const pourcent = `${(part * 100).toFixed(2)}%`;
  c.style.setProperty('--part', pourcent);
  $('l-fil').style.setProperty('--part', pourcent);
  ecrire($('l-ecoule'), duree(position_ms || 0));
  ecrire($('l-reste'), duree_ms ? `−${duree(Math.max(0, duree_ms - position_ms))}` : '');
}

/* ------------------------------------------------------------ passage */

/** Dit ce qu'un passage du Mac a repris, et ce qui manque : un morceau
 *  absent de la valise n'est jamais sauté en silence. */
function annoncerPassage(p) {
  const n = (k, mot) => `${k} ${mot}${k > 1 ? 's' : ''}`;
  let texte;
  if (!p.nom) {
    texte = `Lecture reçue du Mac, mais aucun de ses ${n(p.absents, 'morceau')} n'est dans les valises.`;
  } else {
    texte = 'Reprise depuis le Mac, en pause.';
    if (!p.courante_presente) texte += ' Le morceau en cours n’est pas dans la valise : on part du suivant.';
    if (p.absents) {
      texte += p.absents > 1
        ? ` ${p.absents} morceaux de la file ne sont pas dans la valise.`
        : ' 1 morceau de la file n’est pas dans la valise.';
    }
  }
  dire(texte);
}

let finDire = null;
/** Un message en tête ; `fugace` : il s'efface seul après quelques secondes. */
function dire(texte, fugace) {
  clearTimeout(finDire);
  $('passage').textContent = texte;
  $('passage').hidden = false;
  if (fugace) finDire = setTimeout(effacerPassage, 5000);
}

const effacerPassage = () => { $('passage').hidden = true; };
$('passage').onclick = effacerPassage;

/** Un passage du Mac, déposé au câble ou en attente sur le Wi-Fi, arrivé
 *  pendant que l'app était en arrière-plan. */
async function recevoirPassage() {
  const p = await invoke('recevoir_passage').catch(() => null);
  if (p) {
    annoncerPassage(p);
    if (p.nom) {
      etat.albums = p.albums;
      etat.distante = false;
      etat.locale = p.nom;
      afficherAlbums();
      rafraichir();
    }
  }
  majMac();
  prendreValise();
  prendreBibliotheque();
}

/* ------------------------------------------------------- valise Wi-Fi */

const go = (o) => (o / 1024 ** 3).toLocaleString('fr-FR', { maximumFractionDigits: 1 });

/** La valise que le Mac tient prête, prise par différence (`synchro.rs`) :
 *  une ligne dit l'avancement, puis l'arrivée ou l'interruption. */
let suiviValise = null;
async function prendreValise() {
  if (suiviValise) return;
  const lancee = await invoke('synchro_lancer').catch(() => false);
  if (!lancee) return;
  suiviValise = setInterval(async () => {
    const s = await invoke('synchro_etat').catch(() => null);
    if (!s) return;
    if (s.en_cours) {
      if (s.nom && s.total) {
        dire(`Valise « ${s.nom} » en route : ${s.faits} / ${s.total} morceaux · ${go(s.octets)} / ${go(s.octets_total)} Go.`);
      }
      return;
    }
    clearInterval(suiviValise);
    suiviValise = null;
    if (s.issue) dire(s.issue);
    // Une valise neuve prend la place de l'ancienne, sauf dans le catalogue.
    if (s.arrivee && s.nom) etat.locale = s.nom;
    if (s.arrivee && (etat.ecran === 'valises' || (etat.ecran === 'albums' && !etat.distante))) {
      afficherValises();
    }
  }, 1000);
}

/** Le catalogue du Mac, mis à jour s'il a changé (`distant.rs`). */
let suiviBibliotheque = null;
async function prendreBibliotheque() {
  if (suiviBibliotheque) return;
  const lancee = await invoke('bibliotheque_lancer').catch(() => false);
  if (!lancee) return;
  let dit = false;
  suiviBibliotheque = setInterval(async () => {
    const s = await invoke('bibliotheque_etat').catch(() => null);
    if (!s) return;
    if (s.en_cours) {
      if (s.preparation) { dire('L’ordinateur prépare le catalogue de sa bibliothèque…'); dit = true; }
      else if (s.total) { dire(`Catalogue : ${s.faits} / ${s.total} fichiers.`); dit = true; }
      return;
    }
    clearInterval(suiviBibliotheque);
    suiviBibliotheque = null;
    if (s.selections && etat.distante) {
      etat.selections = await invoke('selections').catch(() => etat.selections);
      if (etat.ecran === 'albums') {
        etat.defilement = window.scrollY;
        afficherAlbums();
      }
    }
    if (s.issue) dire(s.issue);
    else if (s.arrive) {
      // Le premier catalogue fait deux « valises » : l'écran des albums
      // ouvert au lancement doit gagner sa flèche de retour vers la liste.
      etat.nbValises = await compterValises();
      if (etat.ecran === 'albums') {
        etat.defilement = window.scrollY;
        afficherAlbums();
      }
      dire(etat.distante
        ? 'Nouveau catalogue : il sera là à la prochaine ouverture de la bibliothèque.'
        : 'Catalogue à jour : touchez le nom de l’ordinateur, en haut, pour l’ouvrir.', true);
      if (etat.ecran === 'valises') afficherValises();
    } else if (dit) effacerPassage();
  }, 1000);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  recevoirPassage();
  // Un ordinateur injoignable au lancement (Wi-Fi, app fermée) l'est
  // peut-être devenu : catalogues et playlists se reprennent au retour.
  prendreBibliotheque();
});

/** « Sur le Mac » : seulement quand le Mac appairé répond sur le Wi-Fi. */
async function majMac() {
  const mac = await invoke('mac_wifi').catch(() => null);
  const b = $('vers-mac');
  b.hidden = !mac;
  if (mac) b.setAttribute('aria-label', `Reprendre sur ${mac}`);
}

$('esprit').onclick = () => occuper($('esprit'), () => jouerEsprit('morceau', null));

/** Rend la lecture au Mac : il la charge en pause, l'iPhone se tait ensuite. */
$('vers-mac').onclick = async () => {
  const b = $('vers-mac');
  b.disabled = true;
  try {
    const r = await invoke('rendre_au_mac');
    let texte = `Reprise sur ${r.mac}, en pause.`;
    if (!r.courante_presente) texte += ' Le morceau en cours n’y est pas : il part du suivant.';
    if (r.absents) {
      texte += r.absents > 1
        ? ` ${r.absents} morceaux de la file n’y sont pas.`
        : ' 1 morceau de la file n’y est pas.';
    }
    if (!r.en_pause) texte += ' La lecture a changé ici entre-temps : l’iPhone continue.';
    dire(texte);
    rafraichir();
  } catch (e) {
    dire(`Le Mac n’a rien repris : ${e}`);
    majMac();
  } finally {
    b.disabled = false;
  }
};

// Le bouton de la file l'ouvre, et la referme si elle est déjà à l'écran.
$('file').onclick = () => (etat.ecran === 'file' && avantFile ? avantFile() : ouvrirFile());
// Pause : l'icône change au toucher, sans attendre la réponse du lecteur ;
// l'état relu juste après la confirme (ou la corrige).
const basculerPause = () => {
  effacerPassage();
  const l = lecteur.derniere;
  if (l) {
    l.pause = !l.pause;
    montrerPause(l.pause);
    lecteur.gelPause = Date.now() + 600;
  }
  invoke('basculer_pause').catch((e) => dire(String(e), true)).then(() => {
    lecteur.gelPause = 0;
    rafraichir();
  });
};
$('pause').onclick = basculerPause;
$('c-pause').onclick = basculerPause;
for (const b of [$('suivante'), $('c-suivante')]) {
  b.onclick = () => occuper(b,
    () => invoke('suivante').catch((e) => dire(String(e), true)).then(rafraichir));
}
$('precedente').onclick = () => occuper($('precedente'), () => attendreMac(invoke('precedente')));

// Aléatoire et répétition : le bouton change au toucher, le lecteur confirme.
$('alea').onclick = () => {
  const b = $('alea');
  b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  invoke('basculer_alea').catch((e) => dire(String(e), true)).then(() => {
    rafraichir();
    // La file a changé d'ordre : si elle est à l'écran, elle se réaffiche.
    if (etat.ecran === 'file') afficherFile(false);
  });
};
$('repetition').onclick = () => {
  const l = lecteur.derniere;
  const suivante = { aucune: 'toutes', toutes: 'une', une: 'aucune' }[l ? l.repetition : 'aucune'];
  if (l) l.repetition = suivante;
  montrerModes(l ? l.alea : false, suivante);
  invoke('changer_repetition').catch((e) => dire(String(e), true)).then(rafraichir);
};

/* Retour au doigt, comme dans les apps d'iOS : glisser depuis le bord gauche
 * de l'écran fait ce que fait le bouton retour. L'écouteur de toucher sert
 * aussi à WebKit, qui sans lui n'applique pas `:active` (l'appui visible
 * des boutons). */
let bord = null;
document.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  bord = e.touches.length === 1 && t.clientX < 28 && !$('retour').hidden
    ? { x: t.clientX, y: t.clientY }
    : null;
}, { passive: true });
document.addEventListener('touchend', (e) => {
  if (!bord) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - bord.x;
  const dy = Math.abs(t.clientY - bord.y);
  bord = null;
  if (dx > 70 && dy < dx / 2 && !$('retour').hidden) $('retour').click();
}, { passive: true });
document.addEventListener('touchcancel', () => { bord = null; }, { passive: true });

// Toucher la piste en cours déplie le lecteur ; déplié, mène à son album.
$('l-piste').onclick = () => {
  if (!lecteurDeplie()) { deplierLecteur(true); return; }
  const l = lecteur.derniere;
  const a = l && etat.albums.find((x) => x.id === l.album_id);
  if (a) afficherAlbum(a); else deplierLecteur(false);
};
$('l-replier').onclick = () => deplierLecteur(false);

// Glisser sur le lecteur : vers le haut le déplie, vers le bas le replie
// (pas depuis le curseur, qui a son propre geste).
let prise = null;
$('lecteur').addEventListener('touchstart', (e) => {
  prise = e.touches.length === 1 && e.target !== $('l-curseur') ? e.touches[0].clientY : null;
}, { passive: true });
$('lecteur').addEventListener('touchend', (e) => {
  if (prise == null) return;
  const dy = e.changedTouches[0].clientY - prise;
  prise = null;
  if (dy < -30) deplierLecteur(true);
  else if (dy > 30) deplierLecteur(false);
}, { passive: true });
// Faire défiler la page, c'est retourner au contenu : le lecteur se replie.
window.addEventListener('scroll', () => { if (lecteurDeplie()) deplierLecteur(false); }, { passive: true });

// Curseur : suit le doigt, et ne cherche dans la piste qu'au relâcher.
const curseur = $('l-curseur');
curseur.addEventListener('input', () => {
  lecteur.glisse = true;
  const d = lecteur.derniere && lecteur.derniere.duree_ms;
  const part = curseur.value / 1000;
  placerCurseur(part, d ? part * d : 0, d);
});
curseur.addEventListener('change', () => {
  const l = lecteur.derniere;
  lecteur.glisse = false;
  if (!l || !l.duree_ms) return;
  // Le curseur reste où le doigt l'a laissé jusqu'à ce que le lecteur y
  // soit : un état lu juste avant ne le ramène pas en arrière.
  lecteur.gelCurseur = true;
  invoke('aller_a', { positionMs: Math.round((curseur.value / 1000) * l.duree_ms) })
    .catch((e) => dire(String(e), true))
    .then(() => { lecteur.gelCurseur = false; rafraichir(); });
});

/** Les valises, et le catalogue du Mac s'il y en a un. */
async function compterValises() {
  etat.bibs = await invoke('bibliotheque').catch(() => []);
  return (await invoke('valises').catch(() => [])).length + etat.bibs.length;
}

/** Au lancement : un passage du Mac déposé au câble s'il y en a un, sinon la
 *  valise de la dernière session, sa file reprise en pause ; sinon la liste
 *  des valises. Le Mac n'est cherché sur le Wi-Fi (passage en attente,
 *  valise, catalogue) qu'une fois l'écran affiché : loin de lui, chaque
 *  adresse essayée coûte jusqu'à quelques secondes. */
async function demarrer() {
  try {
    const p = await invoke('recevoir_passage', { wifi: false }).catch(() => null);
    if (p) annoncerPassage(p);
    if (p && p.nom) {
      etat.nbValises = await compterValises();
      etat.albums = p.albums;
      etat.locale = p.nom;
      afficherAlbums();
      rafraichir();
    } else {
      const r = await invoke('reprendre').catch(() => null);
      if (!r) {
        await afficherValises();
      } else {
        etat.nbValises = await compterValises();
        etat.albums = r.albums;
        etat.distante = false;
        etat.locale = r.nom;
        afficherAlbums();
        rafraichir();
      }
    }
  } catch (e) {
    // Jamais d'écran vide : on dit ce qui a échoué.
    console.error('démarrage', e);
    const p = el('p', 'vide', `L’ouverture a échoué : ${e}`);
    $('contenu').replaceChildren(p);
  }
  // Le passage en attente sur le Wi-Fi, puis « Sur le Mac », la valise et le
  // catalogue : tout se fait derrière l'écran déjà affiché.
  recevoirPassage();
}

setInterval(rafraichir, 500);
demarrer();
