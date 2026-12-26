// Interface du mode Écoute. Pas de framework ni de bundler : `CLAUDE.md`
// retient HTML/CSS/JS simple, la carte WebGL du module 2 n'impose rien ici.

import { isoler, observerEcritures } from "./ecritures.js";

const { invoke } = window.__TAURI__.core;
// Ouvre un lien dans le navigateur du système (tauri-plugin-opener) — la
// webview ne navigue pas vers l'extérieur, et c'est voulu.
const ouvrirLien = (url) =>
  window.__TAURI__.opener?.openUrl(url)?.catch((e) => remonter(e, "lien externe"));

// Un texte dont seuls les liens Markdown `[libellé](url)` sont interprétés
// (les critiques de CritiqueBrainz, V33) : rendu en nœuds de texte, jamais en
// HTML ; un lien http(s) devient un lien ouvert dans le navigateur du
// système, tout autre lien garde son seul libellé. Le reste du Markdown reste
// tel quel.
// Un niveau de parenthèses dans l'URL (Wikipédia : « …_(album) ») ; un titre
// facultatif (`[x](url "titre")`), ignoré.
const LIEN_MARKDOWN = /\[([^\]\n]+)\]\(((?:[^\s()]|\([^\s()]*\))*)(?:\s+"[^"\n]*")?\)/g;
function texteAvecLiens(texte) {
  const f = document.createDocumentFragment();
  let i = 0;
  for (const m of texte.matchAll(LIEN_MARKDOWN)) {
    f.append(texte.slice(i, m.index));
    const [, libelle, url] = m;
    if (/^https?:\/\//i.test(url)) {
      const a = document.createElement("a");
      a.href = url;
      a.textContent = libelle;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        ouvrirLien(url);
      });
      f.append(a);
    } else {
      f.append(libelle);
    }
    i = m.index + m[0].length;
  }
  f.append(texte.slice(i));
  return f;
}

// Une exception ici resterait dans la console de la vue web, invisible depuis
// le terminal : on la renvoie au journal du processus.
const remonter = (message, source) =>
  invoke("js_error", { message: String(message), source: source ?? null }).catch(() => {});

window.addEventListener("error", (e) =>
  remonter(e.error?.stack || e.message, `${e.filename}:${e.lineno}`),
);
window.addEventListener("unhandledrejection", (e) =>
  remonter(e.reason?.stack || e.reason, "promesse non traitée"),
);

/// Une ligne au journal du processus, sans rien montrer à l'écran.
const journal = (source, message, niveau = "info") =>
  invoke("journal_ui", { niveau, source, message: String(message) }).catch(() => {});

const $ = (id) => document.getElementById(id);

// Langue des noms en japonais et en coréen (`ecritures.js`, Règle 11) : dès le
// départ, avant que la première vue ne se peigne.
observerEcritures();

/// Affiche `texte` dans le petit slot de statut `idStatut` — la convention
/// déjà en place ailleurs dans l'appli (`#chemin-aide`, `#demix-etat`,
/// `#dock-aide`, tous en classe `.aide`/`.scan-etat`) — et journalise
/// `erreur` via `remonter`. `remonter` seul ne montre jamais rien à l'écran,
/// seulement au journal Rust : un appel resté sur `remonter` nu échoue en
/// silence du point de vue de l'utilisateur. Généralise le motif déjà écrit
/// une fois pour `appliquerUn` (dock des stems) plutôt que d'en inventer un
/// nouveau — pas de bandeau ni de toast, la sobriété du contrat d'interface
/// (`docs/interface-guidelines.md`) s'applique aussi aux erreurs.
function signalerErreur(idStatut, texte, erreur, source) {
  const el = $(idStatut);
  if (el) el.textContent = texte;
  remonter(erreur, source ?? idStatut);
}

const LIGNE = 44; // hauteur d'une ligne — doit rester égale à `.ligne { height }` dans style.css

/* ------------------------------------------------------------------ outils */

function duree(ms) {
  if (!ms || ms <= 0) return "—";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function horloge(ms) {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// Les titres viennent des tags : ils peuvent contenir n'importe quoi.
/// Un texte ramené à sa forme de comparaison : minuscules, sans diacritiques
/// (« Björk » → « bjork », « Kanañ » → « kanan »). La recherche du moteur replie
/// déjà ainsi (`tracks_fts`) ; le filtre du rail et la palette font de même côté
/// interface.
const plier = (texte) =>
  String(texte ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function txt(v, defaut = "") {
  return v === null || v === undefined || v === "" ? defaut : String(v);
}

/* -------------------------------------------------------- cache pochettes */

// Sans cache, chaque affichage relit le fichier : 50 à 210 ms sur la carte SD.
//
// Borné en octets, pas en nombre d'entrées : une pochette pèse de 50 à 600 Ko
// en `data:` URI, compter en entrées laisserait le poids varier d'un facteur
// douze. Sans plafond, une longue session de navigation accumule des centaines
// de mégaoctets.
const POCHETTES_MAX = 64 * 1024 * 1024;
const pochettes = new Map(); // chemin → { promesse, poids }
let pochettesPoids = 0;

async function pochette(path) {
  const connue = pochettes.get(path);
  if (connue) {
    // Remise en fin de Map : l'ordre d'insertion fait l'ordre d'éviction.
    pochettes.delete(path);
    pochettes.set(path, connue);
    return connue.promesse;
  }

  const entree = { promesse: null, poids: 0 };
  // Une erreur (disque réveillé trop lentement, base occupée) n'est pas une
  // absence de pochette : on ne la garde pas, la prochaine demande réessaie.
  entree.promesse = invoke("cover", { path }).catch(() => {
    if (pochettes.get(path) === entree) pochettes.delete(path);
    return null;
  });
  pochettes.set(path, entree);

  entree.promesse.then((img) => {
    // Oubliée entre-temps (échec, `viderPochettes`) : son poids ne compte pas.
    if (pochettes.get(path) !== entree) return;
    entree.poids = img ? img.length : 0;
    pochettesPoids += entree.poids;
    // Évince les plus anciennes jusqu'à repasser sous le plafond.
    for (const [cle, e] of pochettes) {
      if (pochettesPoids <= POCHETTES_MAX) break;
      if (cle === path) continue; // jamais celle qu'on vient de demander
      pochettes.delete(cle);
      pochettesPoids -= e.poids;
    }
  });
  return entree.promesse;
}

/// Oublie toutes les pochettes : une a changé de source (« Image du dossier »).
function viderPochettes() {
  pochettes.clear();
  pochettesPoids = 0;
  // L'étagère retient les couleurs qu'elle en a tirées (`vues.js`).
  document.dispatchEvent(new Event("pochettes-videes"));
}

/* ------------------------------------------------------------------- état */

const vue = {
  quoi: "albums", // artistes | albums | pistes | playlists
  lignes: [],
  titre: "Albums",
  retour: null, // état à restaurer en remontant
};

// Le mode ouvert dans le rail : ecoute | pratiquer | explorer | creer |
// bibliotheque | decouvrir | valise.
const navigation = { mode: "ecoute" };

// Pratiquer et Créer travaillent les stems du même morceau ouvert (`edition`) :
// deux modes du rail, un seul socle (démixage, grille, horloge). Séparés le
// 5 nov. 2026 — `docs/ui-spec-editeur.md`, décision 13.
function enStems(mode = navigation.mode) {
  return mode === "pratiquer" || mode === "creer";
}

// Ce qu'Écouter garde en dehors de la vue courante (`vue`).
const ecoute = {
  // Numéro de la dernière vue de premier niveau demandée (Accueil, Artistes,
  // Albums, Playlists) : une réponse arrivée après qu'on en a demandé une autre
  // ne la remplace pas — le premier Accueil d'une session met quelques
  // secondes à venir.
  jetonVue: 0,
  // Dernière vue de premier niveau posée (Artistes ou Albums, `retour === null`).
  // Sert de cible de retour à la recherche, qui ne connaît pas d'où l'on vient,
  // et de vue par défaut de `charger()` quand elle est appelée sans argument.
  sommet: { quoi: "albums", titre: "Albums", lignes: [] },
  // Ordre de la grille d'albums. `alpha` est l'ordre rendu par le moteur
  // (`ORDER BY … COLLATE NOCASE`) — on le laisse tel quel. `annee`, `ajoutes` et
  // `alea` retrient une copie côté interface.
  triAlbums: localStorage.getItem("rusty-music.etagere") === "1" ? "son" : "alpha",
  // Ordre de la grille d'artistes : `alpha` (celui du moteur) ou `alea` — pas
  // d'année, un artiste n'en a pas. Mémorisé à part de `ecoute.triAlbums`.
  triArtistes: "alpha",
  // La grille d'artistes en herbier (`js/herbier.js`) : une fleur par artiste
  // au lieu de la mosaïque de pochettes. Retenu par appareil.
  herbier: localStorage.getItem("rusty-music.herbier") === "1",
  // La grille d'artistes en frise (`js/fils.js`) ; l'un ou l'autre, pas les deux.
  fils: localStorage.getItem("rusty-music.fils") === "1",
  // La grille d'artistes en réseau d'influences (`js/toile.js`). Pas retenue
  // d'une session à l'autre : elle interroge Wikidata, ce doit être un geste.
  toile: false,
  // La grille d'albums en étagère (`js/etagere.js`). Retenue par appareil.
  etagere: localStorage.getItem("rusty-music.etagere") === "1",
  famillesParAlbum: null, // Map "nom\nartiste" → cluster dominant
  // Le filtre du rail (`#q`), plié (`plier`) : ce qui n'y répond pas s'estompe
  // dans la grille ou la liste affichée, rien n'est retiré (Règle 2). Vide =
  // aucun filtre.
  filtre: "",
  // L'album dont les pistes sont ouvertes au centre (`{ name, artist }`), pour
  // « Choisir l'édition… » (`editions.js`) ; `null` hors d'une liste de pistes.
  albumOuvert: null,
  // La bande de rangées de la grille dessinée en dernier (voir
  // `dessinerGrilleAuDefilement`) ; -1 force le prochain dessin.
  grilleDernierRang: -1,
};

// Artistes et Albums s'affichent tous deux dans la grille virtualisée
// (`dessinerGrille`) — une tuile carrée par entrée, pochette pour un album,
// mosaïque des pochettes de ses albums pour un artiste. Les pistes et la
// recherche restent en liste.
const vueEnGrille = (quoi = vue.quoi) => quoi === "albums" || quoi === "artistes";

/// L'étagère remplace la grille des albums de **toute** la bibliothèque, en
/// Écoute seulement : les quelques albums d'un artiste, ou le choix d'un
/// morceau à pratiquer, gardent leurs cases.
const etagerePossible = () => vue.quoi === "albums" && vue.retour === null && navigation.mode === "ecoute";
const enEtagere = () => ecoute.etagere && etagerePossible();

// Une liste de morceaux avec jauge de popularité : les pistes d'un album.
const estListePistes = (quoi = vue.quoi) => quoi === "pistes";

/// Vrai si `item` (album, artiste, piste ou playlist) répond au filtre du rail —
/// tous les mots du filtre se retrouvent dans ses noms, dans n'importe quel
/// ordre.
function repondAuFiltre(item) {
  if (!ecoute.filtre) return true;
  const texte = plier([item.name, item.title, item.artist, item.album, item.year].join(" "));
  return ecoute.filtre.split(/\s+/).every((mot) => texte.includes(mot));
}

// La file d'attente, telle que l'interface l'affiche.
const fileAttente = {
  pistes: [], // pistes envoyées au lecteur, pour l'affichage
  // D'où vient la file en cours, quand l'interface le sait — la demande faite à
  // Lama, « Dans l'esprit de … » : `{ texte, premier, n }`. `origineDeLaFile` ne
  // la croit que si la file n'a pas changé depuis (même longueur, même premier
  // morceau) : aucune remise à zéro à répartir sur tous les chemins de lecture.
  origine: null,
  // Un bouton ✦ à la fois (case d'album ou inspecteur) : les deux partagent le
  // graphe des voisins et le panneau de composition, deux lancements concurrents
  // se marcheraient dessus.
  alchimieEnCours: false,
  // Vrai pendant qu'une playlist ✦ se compose dans la file d'attente : `dessinerFile`
  // s'efface alors, pour ne pas écraser l'animation de remplissage avec un rendu
  // ordinaire au premier battement de sondage de la lecture.
  compositionActive: false,
};

// « ? » : une aide de plus d'une ligne attend ce geste (Règle 12). Le bouton
// nomme ce qu'il montre (`data-aide-pour`) ; un second clic le replie.
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-aide-pour]");
  if (!b) return;
  const aide = $(b.dataset.aidePour);
  aide.hidden = !aide.hidden;
  b.setAttribute("aria-expanded", String(!aide.hidden));
});

export {
  $, duree, ecoute, enStems, estListePistes, fileAttente, horloge, invoke, isoler, journal, LIGNE,
  navigation, ouvrirLien, plier, pochette, remonter, repondAuFiltre, signalerErreur, texteAvecLiens, txt,
  enEtagere, etagerePossible, viderPochettes, vue, vueEnGrille,
};
