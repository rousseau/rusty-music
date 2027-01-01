import "./accueil.js"; // l'ordre d'exécution : voir main.js
// Le Parcours d'Écouter : la playlist en cours, au centre (19 déc. 2026).
//
// Avant lui, lancer une playlist (✦ d'un album ou de l'inspecteur, radio ou
// playlist d'un artiste, playlist enregistrée) ne changeait rien au centre :
// la grille ou la liste d'où l'on venait restait affichée, et la playlist
// n'existait que dans la file, à droite. En Explorer, la même playlist se
// voyait pourtant (route sur la carte, mini-nuage du Lama). Règle désormais :
// **une playlist lancée a sa vue au centre**. En Écouter, c'est le Parcours,
// ouvert de lui-même au lancement (« ← » ramène où l'on était) et toujours
// accessible par « Parcours » dans le rail ; en Explorer, la visualisation
// courante, qui trace déjà la route.
//
// Plusieurs affichages, au choix (mémorisé par appareil) :
//  - Dedans (`dedans.js`, 24 déc. 2026) : comment le morceau en cours est
//    construit — ses reprises, ses accords, de quoi les comparer à l'oreille.
//  - Autour (23 déc. 2026) : ce qui l'entoure dans la bibliothèque.
// On n'y change la file qu'après le morceau en cours.
//  - Constellation (`constellation.js`) : le morceau au centre, ce qui lui
//    ressemble autour ; un clic met un voisin au centre.
//  - Fresque (`fresque.js`) : l'univers de l'artiste, peint : ses influences,
//    ses albums, ses héritiers, ses voisins de son.
//  - Artistes : une carte par artiste dans l'ordre d'écoute ; ▶ lit, ×
//    retire ses morceaux à venir, ▾ les montre un par un, on glisse une carte
//    pour le faire passer avant un autre.
//  - Pochette (`ligne.js`) : la pochette redessinée d'un seul trait, à la main
//    de la musique, au fil du morceau.
//
// Abandonnés : le ruban, qui redisait la file (22 déc.), puis la courbe
// d'énergie à dessiner, plate sur un album calme (24 déc.), la route sur la
// carte et la pochette peinte par touches, trop immobiles (25 déc.), la
// pochette gravée en disque, qui redisait celui de l'inspecteur (26 déc.).
//
// Toutes prennent l'ambiance de l'album (`matieres.js`).
//
// Données : la file (`fileAttente.pistes`), les points de `map_view` (famille,
// position t-SNE, tempo, énergie, année) et les pochettes (`pochette`) — rien
// de neuf côté moteur. Un morceau pas encore analysé reste dessiné, en gris.
import {
  $, fileAttente, invoke, navigation, ouvrirLien, pochette, remonter, txt, vue,
} from "./socle.js";
import { carte } from "./carte.js";
import { couleursFamilles } from "./familles.js";
import { lecture, transport } from "./etat-lecture.js";
import { ouvrirAlbumsArtiste, poser, scrollActuel, selectionner } from "./ecouter.js";
import { artistesDecouvrables, chargerArtistesDecouvrir, contactMb } from "./decouvrir.js";
import { ouvrirAlbumDePiste } from "./vues.js";
import { accorderTransport, demarrerLecture, dessinerFile, spectreCourant } from "./lecteur.js";
import { deplacerLecture } from "./etabli-stems.js";
import { constellation } from "./constellation.js";
import { dedans } from "./dedans.js";
import { fresque } from "./fresque.js";
import { instantLigne, ligne, outilDe, viser } from "./ligne.js";
import { MATIERES, ambianceAlbum, choisirMatiere, decor, matiereDe } from "./matieres.js";
import { portrait } from "./portrait.js";
import { arbreInfluences } from "./racines.js";
import { toilePeinte } from "./toile-peinte.js";
import { versions } from "./versions.js";

const CLE_AFFICHAGE = "rusty-music.parcours-affichage";
const AFFICHAGES = ["dedans", "constellation", "fresque", "artistes", "pochette", "autour"];
const memorise = localStorage.getItem(CLE_AFFICHAGE);

const parcours = {
  affichage: AFFICHAGES.includes(memorise) ? memorise : "dedans",
  points: null, // Map id → MapPoint
  pointsSource: null, // le tableau d'où `points` a été construit
  familles: null, // Map rang → nom
  images: new Map(), // chemin → HTMLImageElement | null (pochettes)
  raf: 0,
};

const vueEl = $("parcours-vue");
const PAGES = {
  dedans: $("parcours-dedans"), constellation: $("parcours-ciel"), fresque: $("parcours-fresque"), artistes: $("parcours-artistes"),
  pochette: $("parcours-ligne"), autour: $("parcours-autour"),
};
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

/* ------------------------------------------------------------ données */

async function chargerDonnees() {
  const source = carte.points?.length ? carte.points : parcours.pointsSource;
  if (!source) {
    try {
      parcours.pointsSource = await invoke("map_view");
    } catch (e) {
      remonter(e, "parcours : map_view");
      parcours.pointsSource = [];
    }
  }
  const pts = carte.points?.length ? carte.points : parcours.pointsSource;
  if (pts !== parcours.points?.__source) {
    const m = new Map();
    for (const p of pts) m.set(p.id, p);
    m.__source = pts;
    parcours.points = m;
  }
  if (!parcours.familles) {
    try {
      const f = carte.familles ?? (await invoke("families"));
      parcours.familles = new Map((f ?? []).map(([rang, nom]) => [rang, nom]));
    } catch {
      parcours.familles = new Map();
    }
  }
}

/// La file enrichie de ce que la carte sait de chaque morceau.
function morceaux() {
  return fileAttente.pistes.map((t) => {
    const p = parcours.points?.get(t.id);
    return {
      t,
      p,
      duree: Math.max(1, (t.duration_ms ?? p?.duration_ms ?? 180_000) / 1000),
      artiste: txt(p?.album_artist || t.artist, "(sans artiste)"),
      annee: p?.year ?? t.year ?? null,
    };
  });
}

/// Où en est la lecture : le rang dans la file, la position dans le morceau
/// (secondes) et depuis le début de la playlist.
function ouEnEst(ms) {
  const rang = Math.max(0, fileAttente.pistes.findIndex((t) => t.path === lecture.courant));
  let debut = 0;
  for (let i = 0; i < rang; i++) debut += ms[i].duree;
  const dans = Math.min(ms[rang]?.duree ?? 0, (lecture.positionMs ?? 0) / 1000);
  return { rang, dans, depuis: debut + dans };
}

function couleurFamille(p, teintes, neutre) {
  if (!p || p.cluster == null || p.cluster < 0) return neutre;
  return teintes[p.cluster % teintes.length] ?? neutre;
}

function nomFamille(p) {
  if (!p) return "";
  return parcours.familles?.get(p.cluster) ?? "";
}

function image(path) {
  if (parcours.images.has(path)) return parcours.images.get(path);
  parcours.images.set(path, null);
  pochette(path).then((src) => {
    if (!src) return parcours.images.set(path, false);
    const img = new Image();
    img.onload = () => parcours.images.set(path, img);
    img.onerror = () => parcours.images.set(path, false);
    img.src = src;
  });
  return null;
}

/// Ce que le mur des artistes prend au thème ou à l'ambiance.
function couleurs() {
  const s = getComputedStyle(mur);
  const v = (n) => s.getPropertyValue(n).trim();
  return { txt: v("--txt"), mut: v("--mut"), teintes: couleursFamilles() };
}

function mmss(s) {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/* ------------------------------------------------------------ agir sur la file
 *
 * Trois gestes du Parcours changent la file : réordonner (mur des
 * artistes), retirer (mur), insérer un détour (constellation). Le moteur ne
 * laisse toucher qu'à ce qui suit le morceau en cours et ce qu'il a déjà
 * confié à la sortie (`verrou`) : `premierLibre` le dit, chaque geste s'y
 * tient. Réordonner passe par `deplacer_file`, un déplacement à la fois, comme
 * le glisser-déposer du panneau de file ; retirer et insérer, par `set_queue`,
 * qui garde la lecture en cours sans coupure (même tête de file).
 */

async function premierLibre() {
  const rang = fileAttente.pistes.findIndex((t) => t.path === lecture.courant);
  let verrou = 0;
  try {
    verrou = (await invoke("playback_state"))?.verrou ?? 0;
  } catch {
    /* le verrou n'est qu'une précaution de plus */
  }
  return Math.max(rang + 1, verrou);
}

/// Réordonne la file pour qu'elle suive `ordre` (les mêmes objets piste).
async function reordonner(ordre) {
  const depart = await premierLibre();
  let file = fileAttente.pistes.slice();
  for (let k = depart; k < ordre.length; k++) {
    const de = file.indexOf(ordre[k]);
    if (de < depart || de === k) continue;
    const chemins = await invoke("deplacer_file", { de, a: k });
    const parChemin = new Map(file.map((t) => [t.path, t]));
    const suivie = (chemins ?? []).map((c) => parChemin.get(c)).filter(Boolean);
    if (suivie.length === file.length) file = suivie;
    else file.splice(k, 0, file.splice(de, 1)[0]);
  }
  fileAttente.pistes = file;
  dessinerFile();
  lancer();
}

async function envoyerFile(pistes) {
  await invoke("set_queue", { paths: pistes.map((t) => t.path) });
  fileAttente.pistes = pistes;
  dessinerFile();
  lancer();
}

/// Retire des morceaux à venir ; ceux qu'on ne peut plus toucher restent.
async function retirer(aRetirer) {
  const libre = await premierLibre();
  const garder = fileAttente.pistes.filter((t, i) => i < libre || !aRetirer.includes(t));
  if (garder.length !== fileAttente.pistes.length) await envoyerFile(garder);
}

/// Un détour : des points de la carte ou des pistes, juste après le morceau en cours.
async function inserer(pistes) {
  const libre = await premierLibre();
  const n = fileAttente.pistes.slice();
  n.splice(Math.min(libre, n.length), 0, ...pistes.map(pisteDe));
  await envoyerFile(n);
}

async function lireRang(i) {
  const t = fileAttente.pistes[i];
  if (!t) return;
  selectionner(t);
  await demarrerLecture(() => invoke("jump_to", { index: i }));
}

/// Ce qu'un geste a fait, en une ligne dans la barre, quelques secondes.
let minuteurMessage = 0;
function signaler(texte) {
  const el = $("parcours-message");
  el.textContent = texte;
  el.hidden = false;
  clearTimeout(minuteurMessage);
  minuteurMessage = setTimeout(() => { el.hidden = true; }, 5000);
}

/* ------------------------------------------------------------ affichages */

/// Un point de la carte en piste de file (la forme de `TrackRow`).
function pisteDe(p) {
  return {
    id: p.id, path: p.path, title: p.title, artist: p.artist, album: p.album,
    track_no: p.track_no, year: p.year, duration_ms: p.duration_ms, artist_mbid: p.artist_mbid ?? null,
  };
}

/* ---- Artistes : qui l'on va entendre, et ce qu'on en fait ----
 *
 * 22 déc. 2026 : le mur de pochettes dessiné ne se laissait pas toucher. Il
 * devient une grille de cartes (DOM, pas canevas : focus, clavier, lecteurs
 * d'écran), une par artiste dans l'ordre où on l'entend. Sur chaque carte :
 * ▶ lit son premier morceau à venir, × retire ses morceaux à venir, ▾ montre
 * ses morceaux (chacun avec ▶ et ×). On glisse une carte sur une autre pour
 * faire passer cet artiste avant elle. Une barre dit ce qu'on en a entendu.
 */

const mur = PAGES.artistes;

/// Les artistes dans l'ordre d'écoute, chacun avec ses rangs dans la file.
function groupes(ms) {
  const parNom = new Map();
  ms.forEach((m, i) => {
    let a = parNom.get(m.artiste);
    if (!a) {
      a = { nom: m.artiste, rangs: [], duree: 0, p: m.p, path: m.t.path };
      parNom.set(m.artiste, a);
    }
    a.rangs.push(i);
    a.duree += m.duree;
  });
  return [...parNom.values()];
}

function bouton(texte, titre, action, cls = "") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `parcours-artiste__bouton ${cls}`.trim();
  b.textContent = texte;
  b.title = titre;
  b.setAttribute("aria-label", titre);
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    action().catch((err) => remonter(err, "parcours : artistes"));
  });
  return b;
}

let murPour = "";
const ouverts = new Set();
let glisseArtiste = null;

function artistes(ms, ou, c) {
  const libre = ou.rang + 1;
  const cle = `${fileAttente.pistes.map((t) => t.path).join("|")}:${ou.rang}:${[...ouverts].join("|")}:${parcours.points?.size ?? 0}:${c.txt}`;
  if (cle !== murPour) {
    murPour = cle;
    construireMur(ms, ou, c, libre);
  }
  // La barre de la carte en cours avance à chaque image.
  const actuel = mur.querySelector(".parcours-artiste--actuel");
  if (actuel) {
    const a = groupes(ms).find((x) => x.rangs.includes(ou.rang));
    const entendu = a.rangs.filter((i) => i < ou.rang).reduce((s, i) => s + ms[i].duree, 0) + ou.dans;
    actuel.querySelector(".parcours-artiste__barre > span").style.width = `${(100 * entendu) / a.duree}%`;
  }
}

function construireMur(ms, ou, c, libre) {
  const gs = groupes(ms);
  const total = ms.reduce((s, m) => s + m.duree, 0);
  mur.replaceChildren();
  gs.forEach((a) => {
    const avenir = a.rangs.filter((i) => i >= libre);
    const joue = a.rangs.every((i) => i < ou.rang);
    const actuel = a.rangs.includes(ou.rang);
    const carte = document.createElement("article");
    carte.className = "parcours-artiste";
    if (actuel) carte.classList.add("parcours-artiste--actuel");
    if (joue) carte.classList.add("parcours-artiste--joue");
    // La place d'un artiste dit son temps dans la playlist.
    const part = a.duree / total;
    carte.style.setProperty("--poids", part > 0.2 ? 2 : 1);
    carte.style.setProperty("--famille", couleurFamille(a.p, c.teintes, c.mut));
    carte.dataset.artiste = a.nom;
    carte.setAttribute("aria-label", `${a.nom}, ${a.rangs.length} morceau${a.rangs.length > 1 ? "x" : ""}`);

    const fig = document.createElement("div");
    fig.className = "parcours-artiste__pochette";
    const img = document.createElement("img");
    img.alt = "";
    img.draggable = false;
    pochette(a.path).then((src) => {
      if (src) img.src = src;
      else fig.dataset.initiales = a.nom.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    });
    fig.appendChild(img);
    const premier = avenir[0] ?? (actuel ? null : a.rangs[0]);
    if (premier != null) {
      fig.appendChild(bouton("▶", `Écouter ${a.nom} maintenant`, () => lireRang(premier), "parcours-artiste__lire"));
    }
    if (avenir.length) {
      fig.appendChild(bouton("×", `Retirer ${a.nom} de la suite (${avenir.length} morceau${avenir.length > 1 ? "x" : ""})`, async () => {
        await retirer(avenir.map((i) => ms[i].t));
        signaler(`${a.nom} retiré de la suite`);
      }, "parcours-artiste__retirer"));
    }
    carte.appendChild(fig);

    const ligne = document.createElement("div");
    ligne.className = "parcours-artiste__ligne";
    const nom = document.createElement("div");
    nom.className = "parcours-artiste__nom";
    nom.textContent = a.nom;
    ligne.appendChild(nom);
    carte.appendChild(ligne);
    const info = document.createElement("div");
    info.className = "parcours-artiste__info";
    const fam = nomFamille(a.p);
    info.textContent = [
      `${a.rangs.length} morceau${a.rangs.length > 1 ? "x" : ""} · ${mmss(a.duree)}`,
      fam,
    ].filter(Boolean).join(" · ");
    carte.appendChild(info);
    const barre = document.createElement("div");
    barre.className = "parcours-artiste__barre";
    const plein = document.createElement("span");
    const entendu = a.rangs.filter((i) => i < ou.rang).reduce((s, i) => s + ms[i].duree, 0);
    plein.style.width = `${(100 * entendu) / a.duree}%`;
    barre.appendChild(plein);
    carte.appendChild(barre);

    const deplier = bouton(ouverts.has(a.nom) ? "▴" : "▾", ouverts.has(a.nom) ? "Replier ses morceaux" : "Voir ses morceaux", async () => {
      if (ouverts.has(a.nom)) ouverts.delete(a.nom);
      else ouverts.add(a.nom);
      lancer();
    }, "parcours-artiste__deplier");
    ligne.appendChild(deplier);
    if (ouverts.has(a.nom)) {
      const liste = document.createElement("ol");
      liste.className = "parcours-artiste__morceaux";
      a.rangs.forEach((i) => {
        const li = document.createElement("li");
        if (i === ou.rang) li.className = "parcours-artiste__morceau--actuel";
        else if (i < ou.rang) li.className = "parcours-artiste__morceau--joue";
        const titre = document.createElement("span");
        titre.textContent = `${i + 1}. ${txt(ms[i].t.title, "(sans titre)")}`;
        li.appendChild(titre);
        if (i !== ou.rang) li.appendChild(bouton("▶", `Lire « ${txt(ms[i].t.title, "")} »`, () => lireRang(i)));
        if (i >= libre) {
          li.appendChild(bouton("×", `Retirer « ${txt(ms[i].t.title, "")} »`, async () => {
            await retirer([ms[i].t]);
            signaler(`« ${txt(ms[i].t.title, "(sans titre)")} » retiré de la suite`);
          }));
        }
        liste.appendChild(li);
      });
      carte.appendChild(liste);
    }

    // Glisser une carte sur une autre : cet artiste passe avant elle.
    if (avenir.length) {
      carte.draggable = true;
      carte.classList.add("parcours-artiste--mobile");
      carte.addEventListener("dragstart", (e) => {
        glisseArtiste = a.nom;
        carte.classList.add("parcours-artiste--glisse");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", a.nom);
      });
      carte.addEventListener("dragend", () => {
        glisseArtiste = null;
        carte.classList.remove("parcours-artiste--glisse");
        mur.querySelectorAll(".parcours-artiste--cible").forEach((x) => x.classList.remove("parcours-artiste--cible"));
      });
    }
    carte.addEventListener("dragover", (e) => {
      if (!glisseArtiste || glisseArtiste === a.nom) return;
      e.preventDefault();
      carte.classList.add("parcours-artiste--cible");
    });
    carte.addEventListener("dragleave", () => carte.classList.remove("parcours-artiste--cible"));
    carte.addEventListener("drop", (e) => {
      e.preventDefault();
      carte.classList.remove("parcours-artiste--cible");
      const qui = glisseArtiste ?? e.dataTransfer.getData("text/plain");
      if (qui && qui !== a.nom) avancerArtiste(qui, a.nom).catch((err) => remonter(err, "parcours : glisser"));
    });
    mur.appendChild(carte);
  });
  // Peu d'artistes, donc de la place : leurs autres albums, à redécouvrir.
  if (gs.length > 3) return;
  for (const a of gs) {
    const albums = autresAlbums(a.nom);
    if (!albums.length) continue;
    const [s, rang] = section(`${gs.length > 1 ? `${a.nom}, a` : "A"}ussi dans ta bibliothèque`, `${albums.length} album${albums.length > 1 ? "s" : ""}`);
    s.classList.add("parcours-artistes__aussi");
    albums.forEach((x) => rang.appendChild(carteAlbumProche(x, 1)));
    mur.appendChild(s);
  }
}

/// Les albums de `nom` qui ne sont pas dans la file, par année.
function autresAlbums(nom) {
  const albums = new Map(), file = new Set(fileAttente.pistes.map((t) => t.album));
  for (const p of parcours.points?.values() ?? []) {
    if ((p.album_artist || p.artist) !== nom || !p.album || file.has(p.album) || albums.has(p.album)) continue;
    albums.set(p.album, { name: p.album, artist: nom, path: p.path, annee: p.year });
  }
  return [...albums.values()].sort((a, b) => (a.annee ?? 9999) - (b.annee ?? 9999));
}

/// Fait passer les morceaux à venir de `qui` juste avant ceux de `avant`
/// (avant le premier qu'on peut encore déplacer).
async function avancerArtiste(qui, avant) {
  const ms = morceaux();
  const libre = await premierLibre();
  const tete = ms.slice(0, libre);
  const suite = ms.slice(libre);
  const siens = suite.filter((m) => m.artiste === qui);
  const autres = suite.filter((m) => m.artiste !== qui);
  let k = autres.findIndex((m) => m.artiste === avant);
  if (k < 0) k = 0; // l'artiste visé n'a plus rien à venir : tout de suite
  if (!siens.length) return;
  const ordre = [...tete, ...autres.slice(0, k), ...siens, ...autres.slice(k)];
  await reordonner(ordre.map((m) => m.t));
  signaler(`${qui} passe avant ${avant}`);
}

/* ---- Autour : redécouvrir la bibliothèque à partir de ce qu'on écoute ----
 *
 * 22 déc. 2026 : « l'objectif de Rusty Music est de re-découvrir ma
 * bibliothèque ; quand on lance un album, on peut avoir envie d'avoir des
 * informations sur les albums proches musicalement, ce qui ont influencé
 * l'artiste ou les artistes influencés, ou les collaborations ». Un cinquième
 * affichage, ouvert de lui-même quand on lance un album, fait autour de
 * l'album du morceau en cours ce que le bandeau « autour de cet artiste »
 * fait sous une grille d'artiste — avec les mêmes sources, chacune nommée :
 *  - Sonne proche, sorti avant / après : les albums voisins par empreinte
 *    sonore (`album_ring`, centroïdes CLAP calculés en local, le voisinage de
 *    l'Anneau). « Avant » n'est pas « a influencé » : c'est dit tel quel.
 *  - Artistes qui sonnent proche (`artistes_proches`, même empreinte).
 *  - Liens d'artiste (`artist_links`, MusicBrainz, cache de Découvrir) :
 *    collaborations, groupes, professeurs et élèves… ceux de la bibliothèque
 *    sont cliquables.
 * (Les crédits du morceau restent dans l'inspecteur, à droite : pas de
 * doublon.)
 *  - Influences, dans les deux sens (`influences_artiste`, Wikidata, P737
 *    « influencé par ») : MusicBrainz n'en garde pas. Le nom de la source
 *    ouvre la page Wikidata de l'artiste, pour vérifier.
 *    En arbre autour de l'artiste (`racines.js`) : ce dont il vient en bas,
 *    ce qu'il a nourri en haut.
 *  - Autres versions du morceau (`versions.js`) : live, acoustique, reprises…
 *  - Aller vers un artiste (`path`, mode sonique) : la traversée, plus bas.
 * Rien n'est inventé : une source vide se tait.
 */

const autourEl = PAGES.autour;
let autourPour = "";
let autourJeton = 0;

const RELATIONS = {
  "member of band": "membre", collaboration: "collaboration", "supporting musician": "musicien",
  "vocal supporting musician": "chant", "instrumental supporting musician": "musicien",
  teacher: "professeur / élève", founder: "fondateur", subgroup: "sous-groupe",
  "is person": "même personne", "conductor position": "chef", producer: "production",
  sibling: "famille", "parent": "famille", married: "famille", "involved with": "proche",
};

/// Une section ; `ordre` la place (les réponses arrivent dans le désordre de
/// leurs sources, l'écran les range : influences, albums, liens, artistes).
function section(titre, source, ordre = 0) {
  const s = document.createElement("section");
  s.className = "parcours-autour__section";
  s.style.order = String(ordre);
  const h = document.createElement("h3");
  h.textContent = titre;
  const src = document.createElement("span");
  src.className = "parcours-autour__source";
  src.textContent = source;
  h.appendChild(src);
  s.appendChild(h);
  const rang = document.createElement("div");
  rang.className = "parcours-autour__rangee";
  s.appendChild(rang);
  return [s, rang];
}

function vignetteDom(path, nom, cls) {
  const fig = document.createElement("div");
  fig.className = cls;
  fig.dataset.initiales = nom.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  if (path) {
    pochette(path).then((src) => {
      if (src) {
        fig.style.backgroundImage = `url("${src}")`;
        delete fig.dataset.initiales;
      }
    });
  }
  return fig;
}

/// Une carte d'album voisin : ouvrir l'album, ou l'écouter juste après.
function carteAlbumProche(a, ecart) {
  const el = document.createElement("article");
  el.className = "parcours-autour__album";
  el.style.setProperty("--proche", String(ecart));
  const fig = vignetteDom(a.path, a.artist || a.name, "parcours-autour__pochette");
  const apres = document.createElement("button");
  apres.type = "button";
  apres.className = "parcours-artiste__bouton parcours-autour__ensuite";
  apres.textContent = "＋";
  apres.title = `Écouter « ${a.name} » après ce morceau`;
  apres.setAttribute("aria-label", apres.title);
  apres.addEventListener("click", (e) => {
    e.stopPropagation();
    ecouterEnsuite(a).catch((err) => remonter(err, "parcours : autour"));
  });
  fig.appendChild(apres);
  el.appendChild(fig);
  const t = document.createElement("div");
  t.className = "parcours-autour__titre";
  t.textContent = a.name;
  const s = document.createElement("div");
  s.className = "parcours-autour__sous";
  s.textContent = [a.artist, a.annee].filter(Boolean).join(" · ");
  el.append(t, s);
  el.tabIndex = 0;
  el.title = `Ouvrir « ${a.name} »`;
  const ouvrir = () => ouvrirAlbumDePiste({ album: a.name, artist: a.artist }).catch((err) => remonter(err, "parcours : album"));
  el.addEventListener("click", ouvrir);
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") ouvrir(); });
  return el;
}

async function ecouterEnsuite(a) {
  const pistes = await invoke("tracks_of_album", { album: a.name, artist: a.artist ?? null });
  if (!pistes.length) return;
  const libre = await premierLibre();
  const n = fileAttente.pistes.slice();
  n.splice(Math.min(libre, n.length), 0, ...pistes);
  await envoyerFile(n);
  signaler(`« ${a.name} » passera juste après ce morceau (${pistes.length} morceaux)`);
}

function pastilleArtiste(nom, mbid, detail, local, titre = "pas dans ta bibliothèque") {
  const b = document.createElement(local ? "button" : "span");
  b.className = `parcours-autour__artiste${local ? "" : " parcours-autour__artiste--ailleurs"}`;
  if (local) {
    b.type = "button";
    b.title = `Ouvrir les albums de ${nom}`;
    b.addEventListener("click", () => ouvrirAlbumsArtiste(nom, mbid).catch((err) => remonter(err, "parcours : artiste")));
  } else if (titre) b.title = titre;
  b.textContent = nom;
  if (detail) {
    const d = document.createElement("small");
    d.textContent = detail;
    b.appendChild(d);
  }
  return b;
}

async function idAlbum(nom, artiste) {
  const eq = (x, y) => (x || "").trim().toLowerCase() === (y || "").trim().toLowerCase();
  try {
    const hits = await invoke("search_albums", { query: nom, limit: 20 });
    return (hits.find((h) => eq(h.name, nom) && eq(h.artist, artiste)) ?? hits.find((h) => eq(h.name, nom)))?.id ?? null;
  } catch {
    return null;
  }
}

/* ---- La traversée : d'ici vers un artiste, entre voisins à l'oreille ----
 *
 * 25 déc. 2026. On nomme un artiste de la bibliothèque ; le moteur trace le
 * chemin sonore du morceau en cours jusqu'à lui (`path`, mode « sonique » :
 * le graphe des voisins d'Explorer, rien de nouveau) et ses étapes passent
 * juste après le morceau en cours. La Constellation et le Nuage d'Explorer
 * dessinent déjà la route de la file : le fil s'y voit sans rien ajouter.
 */

const ETAPES_TRAVERSEE = 10;

/// Le morceau qui représente un artiste : le plus central des siens sur la
/// carte, pour arriver au milieu de sa musique et pas sur un écart.
function morceauCentral(nom) {
  const siens = [...(parcours.points?.values() ?? [])].filter((p) => (p.album_artist || p.artist) === nom);
  if (!siens.length) return null;
  const cx = siens.reduce((s2, p) => s2 + p.x, 0) / siens.length;
  const cy = siens.reduce((s2, p) => s2 + p.y, 0) / siens.length;
  return siens.reduce((a, b) => ((a.x - cx) ** 2 + (a.y - cy) ** 2 <= (b.x - cx) ** 2 + (b.y - cy) ** 2 ? a : b));
}

function traversee(t, artiste) {
  const [s, rang] = section("Aller vers un artiste", "chemin sonore, calculé en local", 5);
  s.classList.add("parcours-traversee");
  const noms = [...new Set([...(parcours.points?.values() ?? [])].map((p) => p.album_artist || p.artist).filter((n) => n && n !== artiste))]
    .sort((a, b) => a.localeCompare(b));
  const liste = document.createElement("datalist");
  liste.id = "parcours-traversee-artistes";
  noms.forEach((n) => liste.appendChild(new Option(n)));
  const champ = document.createElement("input");
  champ.type = "text";
  champ.className = "parcours-traversee__champ";
  champ.setAttribute("list", liste.id);
  champ.placeholder = "un artiste de la bibliothèque";
  champ.setAttribute("aria-label", "Aller vers un artiste");
  const aller = document.createElement("button");
  aller.type = "button";
  aller.className = "parcours-autour__artiste";
  aller.textContent = "Tracer";
  const fil = document.createElement("div");
  fil.className = "parcours-autour__rangee parcours-traversee__fil";
  const partir = async () => {
    const nom = noms.find((n) => n.toLowerCase() === champ.value.trim().toLowerCase());
    fil.replaceChildren();
    if (!nom) {
      signaler(champ.value.trim() ? `« ${champ.value.trim()} » n'est pas dans la bibliothèque analysée` : "Écris le nom d'un artiste");
      return;
    }
    const cible = morceauCentral(nom);
    let pistes = [];
    try {
      pistes = await invoke("path", {
        from: t.id, to: cible.id, mode: "sonique", steps: ETAPES_TRAVERSEE, seed: 1, bruit: 0.15, reel: false, familles: [],
      });
    } catch (e) {
      signaler(`Pas de chemin vers ${nom} : ${e}`);
      return;
    }
    pistes = pistes.filter((p) => p.id !== t.id);
    if (!pistes.length) {
      signaler(`Pas de chemin vers ${nom} (l'empreinte de ce morceau n'est pas encore calculée ?)`);
      return;
    }
    const libre = await premierLibre();
    const n = fileAttente.pistes.slice();
    n.splice(Math.min(libre, n.length), 0, ...pistes);
    await envoyerFile(n);
    // Le fil : les artistes traversés, dans l'ordre.
    let avant = artiste;
    for (const p of pistes) {
      const a = p.album_artist || p.artist || "";
      if (!a || a === avant) continue;
      avant = a;
      const fleche = document.createElement("span");
      fleche.className = "parcours-traversee__pas";
      fleche.textContent = "→";
      fil.append(fleche, pastilleArtiste(a, null, "", true));
    }
    signaler(`${pistes.length} morceaux vers ${nom} passeront juste après ce morceau`);
  };
  aller.addEventListener("click", () => partir().catch((e) => remonter(e, "parcours : traversée")));
  champ.addEventListener("keydown", (e) => {
    if (e.key === "Enter") partir().catch((err) => remonter(err, "parcours : traversée"));
  });
  rang.append(champ, liste, aller);
  s.appendChild(fil);
  return s;
}

function autour(ms, ou) {
  const m = ms[ou.rang];
  const cle = `${m.t.album ?? ""}|${m.artiste}|${m.t.id}`;
  if (cle === autourPour) return;
  autourPour = cle;
  construireAutour(m).catch((e) => remonter(e, "parcours : autour"));
}

async function construireAutour(m) {
  const jeton = ++autourJeton;
  const t = m.t;
  autourEl.replaceChildren();

  // L'en-tête : l'album qu'on écoute.
  const tete = document.createElement("header");
  tete.className = "parcours-autour__tete";
  tete.appendChild(vignetteDom(t.path, m.artiste, "parcours-autour__une"));
  const id = document.createElement("div");
  const h = document.createElement("h2");
  h.textContent = txt(t.album, "(album inconnu)");
  const p = document.createElement("p");
  const fam = nomFamille(m.p);
  p.textContent = [m.artiste, m.annee, fam].filter(Boolean).join(" · ");
  const q = document.createElement("p");
  q.className = "parcours-autour__sous";
  q.textContent = `en cours : ${txt(t.title, "(sans titre)")}`;
  id.append(h, p, q);
  tete.appendChild(id);
  autourEl.appendChild(tete);
  const corps = document.createElement("div");
  corps.className = "parcours-autour__corps";
  autourEl.appendChild(corps);
  const encore = () => jeton === autourJeton;
  const rien = [];

  // Les autres versions du morceau, d'abord : elles ne dépendent que des titres.
  const autres = versions(t, corps, encore, { section, vignetteDom, inserer, signaler, mmss });
  await autres.chercher().catch((e) => remonter(e, "parcours : versions"));
  if (!encore()) return;

  // Albums proches, avant et après.
  const albumId = t.album ? await idAlbum(t.album, m.artiste) : null;
  let anneauVue = null;
  if (albumId != null) {
    try {
      anneauVue = await invoke("album_ring", { albumId: String(albumId), k: 14 });
    } catch {
      anneauVue = null;
    }
  }
  if (!encore()) return;
  const voisins = (anneauVue?.voisins ?? []).filter((v) => v.artist !== m.artiste || v.name !== t.album);
  if (voisins.length) {
    const dmax = Math.max(...voisins.map((v) => v.distance)) || 1;
    for (const [titre, liste] of [
      ["Sonne proche, sorti avant", voisins.filter((v) => v.avant)],
      ["Sonne proche, sorti après", voisins.filter((v) => !v.avant)],
    ]) {
      if (!liste.length) continue;
      const [s, rang] = section(titre, "empreinte sonore, calculée en local", 1);
      rang.classList.add("parcours-autour__rangee--defile");
      liste.sort((a, b) => a.distance - b.distance)
        .forEach((v) => rang.appendChild(carteAlbumProche(v, 1 - v.distance / dmax)));
      corps.appendChild(s);
    }
  } else rien.push("albums proches (empreinte pas encore calculée pour cet album)");

  // Artistes proches.
  let proches = [];
  try {
    proches = await invoke("artistes_proches", { artiste: m.artiste, k: 8 });
  } catch {
    proches = [];
  }
  if (!encore()) return;
  if (proches.length) {
    const [s, rang] = section("Artistes qui sonnent proche", "empreinte sonore, calculée en local", 4);
    proches.forEach(([nom]) => rang.appendChild(pastilleArtiste(nom, null, "", true)));
    corps.appendChild(s);
  }

  // Liens MusicBrainz de l'artiste.
  let liens = [];
  if (t.artist_mbid) {
    try {
      liens = await invoke("artist_links", { mbid: t.artist_mbid, contact: contactMb() });
    } catch {
      liens = [];
    }
  }
  if (!encore()) return;
  if (liens.length) {
    await chargerArtistesDecouvrir();
    if (!encore()) return;
    const [s, rang] = section(`Liens de ${m.artiste}`, "MusicBrainz", 3);
    liens.forEach(([dst, nom, relation]) => {
      const local = artistesDecouvrables.find((a) => a.mbid === dst);
      rang.appendChild(pastilleArtiste(local?.name ?? nom, dst, RELATIONS[relation] ?? relation, !!local));
    });
    corps.appendChild(s);
  } else rien.push(t.artist_mbid ? "liens d'artiste (aucun connu de MusicBrainz)" : "liens d'artiste (artiste pas encore relié à MusicBrainz)");

  // Influences, d'après Wikidata.
  let inf = null;
  if (t.artist_mbid) {
    try {
      inf = await invoke("influences_artiste", { mbid: t.artist_mbid, contact: contactMb() });
    } catch {
      inf = null; // hors ligne : le bloc se tait
    }
  }
  if (!encore()) return;
  if (inf?.liste?.length) {
    await chargerArtistesDecouvrir();
    if (!encore()) return;
    const [s, rang] = section(`Influences de ${m.artiste}`, "Wikidata", 0);
    const src = s.querySelector(".parcours-autour__source");
    if (inf.qid) {
      src.classList.add("parcours-autour__source--lien");
      src.tabIndex = 0;
      src.title = "Voir la page Wikidata de l'artiste";
      src.addEventListener("click", () => ouvrirLien(`https://www.wikidata.org/wiki/${inf.qid}`));
    }
    rang.remove();
    // Ceux de la bibliothèque d'abord : c'est là qu'on peut aller.
    const cote = (sens) => inf.liste.filter((i) => i.sens === sens)
      .map((i) => ({ i, local: artistesDecouvrables.find((a) => i.mbid && a.mbid === i.mbid) }))
      .sort((a, b) => Number(!!b.local) - Number(!!a.local))
      .map(({ i, local }) => ({ el: pastilleArtiste(local?.name ?? i.nom, i.mbid, "", !!local), local: !!local }));
    s.appendChild(arbreInfluences(m.artiste, cote("a_influence"), cote("influence_par")));
    corps.appendChild(s);
  } else if (t.artist_mbid && inf) rien.push("influences (aucune dans Wikidata)");

  // La traversée : aller de ce morceau vers un autre artiste, par petits pas.
  corps.appendChild(traversee(t, m.artiste));

  // Les reprises, vérifiées sans retenir le reste ; hors ligne, rien ne change.
  autres.confirmer().catch(() => {});

  if (rien.length) {
    const n = document.createElement("p");
    n.className = "parcours-autour__note";
    n.textContent = `Pas encore de données pour : ${rien.join(" ; ")}.`;
    autourEl.appendChild(n);
  }
}

/* ---- Pochette : redessinée d'un seul trait (`ligne.js`) ---- */

const cv = $("ligne-canevas");

/// Sans pochette, c'est le nom de l'artiste que la plume dessine.
let enseigne = { cle: "", toile: null };
function nomEnImage(nom, matiere) {
  const cle = `${nom}:${matiere.id}`;
  if (enseigne.cle === cle) return enseigne.toile;
  const T = 480, toile = document.createElement("canvas"), g = toile.getContext("2d"), police = getComputedStyle($("ligne-titre")).fontFamily;
  toile.width = toile.height = T;
  g.fillStyle = matiere.fond;
  g.fillRect(0, 0, T, T);
  g.fillStyle = matiere.accent;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const mots = nom.split(/\s+/).slice(0, 5), pas = Math.min(150, (T * 0.94) / mots.length);
  mots.forEach((mot, i) => {
    g.font = `${pas}px ${police}`;
    g.font = `${Math.min(pas, (pas * T * 0.92) / g.measureText(mot).width)}px ${police}`;
    g.fillText(mot, T / 2, T / 2 + (i - (mots.length - 1) / 2) * pas);
  });
  enseigne = { cle, toile };
  return toile;
}

function trait(m, ou, matiere) {
  $("ligne-titre").textContent = txt(m.t.album, txt(m.t.title, "(sans titre)"));
  const sait = portrait(m.t, m.p), genre = nomFamille(m.p);
  $("ligne-artiste").textContent = m.artiste;
  $("ligne-cartel").textContent = [outilDe(genre).nom, sait.cartel].filter(Boolean).join(" · ");
  const r = cv.getBoundingClientRect();
  if (r.width < 10 || r.height < 10) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  // Entre deux relevés du lecteur, la position s'extrapole : la plume avance sans à-coup.
  const avance = transport.veutJouer && lecture.lueA !== undefined ? Math.max(0, performance.now() - lecture.lueA) / 1000 : 0;
  const img = image(m.t.path);
  ligne(g, r.width, r.height, {
    piste: m.t, f: (ou.dans + avance) / m.duree, img: img === false ? nomEnImage(m.artiste, matiere) : img, spectre: spectreCourant,
    portrait: sait, genre, m: matiere, calme: reduit.matches, joue: transport.veutJouer,
  });
}

const partSous = (e) => {
  const r = cv.getBoundingClientRect();
  return instantLigne(e.clientX - r.left, e.clientY - r.top);
};
cv.addEventListener("pointermove", (e) => {
  const f = partSous(e);
  viser(f);
  cv.style.cursor = f == null ? "default" : "pointer";
});
cv.addEventListener("pointerleave", () => viser(null));
cv.addEventListener("click", (e) => {
  const f = partSous(e);
  if (f != null) deplacerLecture(f).catch((err) => remonter(err, "parcours : pochette"));
});

/* ------------------------------------------------------------ boucle */

/// L'ambiance du morceau en cours : ses couleurs et sa police sur la vue, sa
/// matière sur la barre de lecture. `null` tant que la carte n'est pas lue.
/// Dans « Dedans » (`page`), un morceau peint d'avance montre sa toile, sauf si
/// l'on a choisi une ambiance pour l'album.
let ambianceDite = "";
function ambiance(m, page) {
  const album = m ? matiereDe(m.t, m.p, parcours.points, parcours.familles) : null;
  const peinte = album && page === "dedans" ? toilePeinte(m.t) : null;
  const matiere = peinte && !ambianceAlbum().choix ? peinte : album;
  accorderTransport(matiere);
  const choix = $("parcours-ambiance"), { auto, choix: mien } = ambianceAlbum(), cle = matiere ? `${matiere.id}:${matiere.fond}:${auto}:${mien}:${!!peinte}` : "";
  if (cle === ambianceDite) return matiere;
  ambianceDite = cle;
  choix.hidden = !matiere;
  if (!matiere) {
    delete vueEl.dataset.matiere;
    return null;
  }
  vueEl.dataset.matiere = matiere.id;
  for (const [nom, c] of [["fond", matiere.fond], ["texte", matiere.texte], ["accent", matiere.accent]]) vueEl.style.setProperty(`--matiere-${nom}`, c);
  choix.replaceChildren(new Option(peinte ? peinte.nom : `Selon l'album : ${MATIERES[auto].nom}`, ""), ...Object.values(MATIERES).map((x) => new Option(x.nom, x.id)));
  choix.value = mien ?? "";
  return matiere;
}
$("parcours-ambiance").addEventListener("change", (e) => {
  choisirMatiere(e.target.value || null);
  lancer();
});

let decorPour = "";
function dessinerParcours() {
  const ms = morceaux();
  const page = ms.length ? parcours.affichage : null;
  $("parcours-vide").hidden = !!page;
  for (const [nom, el] of Object.entries(PAGES)) el.hidden = nom !== page;
  const ou = page ? ouEnEst(ms) : null;
  const matiere = ambiance(page ? ms[ou.rang] : null, page);
  majLegende(page ? ms : null, ou);
  if (matiere && page !== "dedans" && decorPour !== matiere.id) {
    decorPour = matiere.id;
    const image = decor(matiere);
    vueEl.style.setProperty("--matiere-decor", image ? `url("${image}")` : "none");
  }
  if (page === "artistes") artistes(ms, ou, couleurs());
  else if (page === "autour") autour(ms, ou);
  if (!matiere) return; // la carte arrive
  const m = ms[ou.rang];
  if (page === "dedans") dedans(m.t, matiere, image(m.t.path) || null, m.p);
  else if (page === "pochette") trait(m, ou, matiere);
  else if (page === "fresque") {
    fresque(m, matiere, {
      points: parcours.points,
      teintes: couleurs().teintes,
      ouvrirArtiste: (nom, mbid) => ouvrirAlbumsArtiste(nom, mbid),
      ouvrirAlbum: (album, artist) => ouvrirAlbumDePiste({ album, artist }),
    });
  } else if (page === "constellation") constellation(m.t, matiere, { points: parcours.points, familles: parcours.familles, inserer, signaler });
}

let legendePour = "";
function majLegende(ms, ou) {
  const cle = ms ? `${ou.rang}:${ms.length}:${fileAttente.pistes[ou.rang + 1]?.path ?? ""}` : "";
  if (cle === legendePour) return;
  legendePour = cle;
  const el = $("parcours-legende");
  el.replaceChildren();
  if (!ms) return;
  const m = ms[ou.rang], s = ms[ou.rang + 1];
  const morceau = (cls, texte) => {
    const span = document.createElement("span");
    if (cls) span.className = cls;
    span.textContent = texte;
    el.appendChild(span);
  };
  morceau("parcours__rang", `${ou.rang + 1} / ${ms.length}`);
  morceau("parcours__titre", `${txt(m.t.title, "(sans titre)")} — ${m.artiste}${m.annee ? ` (${m.annee})` : ""}`);
  const fam = nomFamille(m.p);
  const details = [fam, m.p?.bpm ? `${Math.round(m.p.bpm)} bpm` : "", m.p?.energy != null ? `énergie ${Math.round(m.p.energy * 100)} %` : ""]
    .filter(Boolean).join(" · ");
  if (details) morceau("parcours__details", details);
  if (s) morceau("parcours__suivant", `Suivant : ${txt(s.t.title, "(sans titre)")} — ${s.artiste}`);
}

function boucle() {
  parcours.raf = 0;
  if (vueEl.hidden || document.hidden) return;
  dessinerParcours();
  // Sans mouvement, la position du lecteur suffit : un redessin par seconde.
  if (reduit.matches) setTimeout(() => lancer(), 1000);
  else parcours.raf = requestAnimationFrame(boucle);
}

function lancer() {
  if (!parcours.raf && !vueEl.hidden) parcours.raf = requestAnimationFrame(boucle);
}

document.addEventListener("visibilitychange", lancer);
new MutationObserver(() => {
  if (vueEl.hidden) accorderTransport(null); // la barre de lecture reprend ses couleurs
  lancer();
}).observe(vueEl, { attributes: true, attributeFilter: ["hidden"] });

/* ------------------------------------------------------------ gestes */

/// `garder` : mémoriser le choix (un geste) ; pas quand c'est le lancement
/// d'un album qui ouvre « Autour ».
function choisirAffichage(a, garder = true) {
  parcours.affichage = a;
  if (garder) localStorage.setItem(CLE_AFFICHAGE, a);
  document.querySelectorAll("[data-parcours]").forEach((b) => {
    const actif = b.dataset.parcours === a;
    b.classList.toggle("segment--actif", actif);
    b.setAttribute("aria-pressed", String(actif));
  });
  lancer();
}
document.querySelectorAll("[data-parcours]").forEach((b) =>
  b.addEventListener("click", () => choisirAffichage(b.dataset.parcours)),
);
choisirAffichage(parcours.affichage);

/// Ouvre le Parcours au centre d'Écouter. `depuis` : `true` pour garder la
/// vue d'où l'on vient comme retour (ouverture automatique au lancement d'une
/// playlist ou d'un album), `false` depuis le rail (vue de premier niveau).
/// `affichage` : en imposer un (« autour » quand on lance un album).
async function ouvrirParcours(depuis = false, affichage = null) {
  if (navigation.mode !== "ecoute") return;
  if (affichage && AFFICHAGES.includes(affichage)) choisirAffichage(affichage, false);
  else if (depuis) {
    const m = localStorage.getItem(CLE_AFFICHAGE);
    if (AFFICHAGES.includes(m) && m !== parcours.affichage) choisirAffichage(m, false);
  }
  const retour = depuis && vue.quoi !== "parcours" && vue.quoi
    ? { quoi: vue.quoi, titre: vue.titre, lignes: vue.lignes, scroll: scrollActuel(), retour: vue.retour }
    : depuis && vue.quoi === "parcours" ? vue.retour : null;
  poser("parcours", "Parcours", fileAttente.pistes, retour);
  await chargerDonnees();
  lancer();
}

export { ouvrirParcours };
