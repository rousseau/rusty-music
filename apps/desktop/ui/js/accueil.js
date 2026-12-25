import "./pratiquer-playlist.js"; // l'ordre d'exécution : voir main.js
// L'Accueil d'Écouter (`docs/plan-ecouter-accueil.md`, A2) : un album à la
// une, puis des rangées horizontales de pochettes, chacune titrée par la
// raison qui la fait exister. Le moteur compose la page (commande `accueil`,
// `crates/core/src/accueil.rs`) ; ici, on l'affiche et on relaie les « ↻ ».
//
// La vue s'insère dans la navigation d'Écouter comme Albums ou Playlists :
// `poser("accueil", …)`, un clic sur une pochette ouvre l'album avec retour à
// l'Accueil (`ouvrirAlbumDePiste`, qui prend l'instantané de `snapVue`).
import {
  $, ecoute, fileAttente, invoke, navigation, pochette, remonter, repondAuFiltre, txt, vue,
} from "./socle.js";
import { carteAlbum, lireAlbum, ouvrirAlbumDePiste } from "./vues.js";
import { poser, selectionner, texteCompte } from "./ecouter.js";
import { demarrerLecture } from "./lecteur.js";
import { tracerRouteSurCarte } from "./explorer/chemins.js";
import { ouvrirParcours } from "./parcours.js";
import { couleursPochette } from "./couleurs-album.js";

const vueAccueil = $("accueil-vue");

const accueil = {
  /// La dernière page reçue (`PageAccueil`), ou `null` avant la première.
  page: null,
  /// Le jour (AAAA-MM-JJ local) qui a servi de graine : la page reste la
  /// même toute la journée, et les « ↻ » repartent de zéro le lendemain.
  date: null,
  /// Nombre de « ↻ » par rangée, pour le jour courant.
  decalages: {},
  /// Numéro de la demande en cours : une réponse arrivée après une plus
  /// récente est ignorée.
  jeton: 0,
  /// Une page a été demandée au moins une fois.
  demandee: false,
  /// Cases affichées, avec l'album qu'elles portent : le filtre du rail les
  /// estompe sans les reconstruire.
  cases: [],
  /// Tous les albums de la bibliothèque, chargés au premier filtre : le filtre
  /// du rail cherche dans toute la bibliothèque, pas dans la seule page.
  tous: null,
  /// Le texte cherché au dernier rendu des résultats, et le numéro du rendu.
  cherche: null,
  jetonRecherche: 0,
};

/// Résultats montrés au plus : au-delà, un mot invite à préciser.
const RESULTATS_MAX = 120;

/// Le jour local, AAAA-MM-JJ : le moteur ne connaît pas le fuseau.
function dateLocale(d = new Date()) {
  const deux = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}`;
}

/// Ce que `vue.lignes` porte pour l'Accueil : les albums de la page, à la une
/// compris, sous la forme des cases de la grille (`name`, `artist`…). Sert au
/// compte du fil et au filtre du rail.
function albumsDe(page) {
  if (!page) return [];
  return [...(page.une ? [page.une.album] : []), ...page.rangees.flatMap((r) => r.albums)];
}

/// Ouvre l'Accueil : la vue s'affiche tout de suite (la page déjà reçue, ou un
/// mot d'attente), puis la page du jour arrive du moteur.
async function chargerAccueil() {
  const date = dateLocale();
  if (date !== accueil.date) {
    accueil.date = date;
    accueil.decalages = {};
  }
  accueil.demandee = true;
  accueil.tous = null; // la bibliothèque a pu changer (rechargement, scan)
  accueil.cherche = null;
  ++ecoute.jetonVue;
  poser("accueil", "Accueil", albumsDe(accueil.page));
  await demanderPage();
}

/// Demande la page au moteur. Le premier calcul d'une session peut prendre
/// quelques secondes (familles, empreintes : `docs/journal.md`, A1) ; les
/// suivants, quelques dizaines de millisecondes.
async function demanderPage() {
  const jeton = ++accueil.jeton;
  const attente = setTimeout(() => {
    if (jeton === accueil.jeton && !accueil.page) {
      $("accueil-etat").textContent = "Préparation de la page d'accueil…";
    }
  }, 300);
  let page;
  try {
    page = await invoke("accueil", { date: accueil.date, decalages: accueil.decalages });
  } catch (e) {
    clearTimeout(attente);
    if (jeton !== accueil.jeton) return;
    $("accueil-etat").textContent = "La page d'accueil n'a pas pu être préparée.";
    remonter(e, "accueil");
    return;
  }
  clearTimeout(attente);
  if (jeton !== accueil.jeton) return;
  accueil.page = page;
  rendre();
}

/// Reprend la page affichée sans rien redemander au moteur — le retour depuis
/// un album (`poser` avec la vue Accueil), un filtre qui change.
function reafficherAccueil(scroll = null) {
  if (!accueil.demandee) {
    chargerAccueil().catch((e) => remonter(e, "accueil"));
    return;
  }
  appliquerFiltreAccueil();
  if (scroll !== null) vueAccueil.scrollTop = scroll;
}

/* ---------------------------------------------------------------- rendu */

/// Les cases ne demandent leur pochette qu'une fois visibles, comme dans la
/// grille : une page porte plus d'une centaine d'albums.
const visibles = new IntersectionObserver(
  (entrees) => {
    for (const e of entrees) {
      if (!e.isIntersecting) continue;
      visibles.unobserve(e.target);
      const charger = chargeurs.get(e.target);
      chargeurs.delete(e.target);
      charger?.();
    }
  },
  { root: vueAccueil, rootMargin: "200px" },
);
const chargeurs = new WeakMap();
function differer(el, charger) {
  chargeurs.set(el, charger);
  visibles.observe(el);
}

function ouvrir(album) {
  return ouvrirAlbumDePiste({ album: album.name, artist: album.artist ?? null });
}

function rendre() {
  const page = accueil.page;
  accueil.cases = [];
  rendreUne(page.une);

  // Une rangée dont les albums n'ont pas changé garde ses cases et son
  // défilement : après un « ↻ », seule la rangée tirée de nouveau se refait.
  const avant = new Map(
    [...$("accueil-rangees").children].map((el) => [el.dataset.signature, el]),
  );
  const rangees = page.rangees.map((r) => {
    const signature = `${r.id}|${r.titre}|${r.albums.map((a) => `${a.name}\n${a.artist ?? ""}`).join("|")}`;
    const el = avant.get(signature) ?? rendreRangee(r);
    el.dataset.signature = signature;
    el._albums.forEach((a, i) => accueil.cases.push([el._cases[i], a]));
    return el;
  });
  if (page.oublies.length) {
    const signature = `${OUBLIES}|${page.oublies.map((o) => `${o.piste.id} ${o.jours} ${o.ecoutes}`).join("|")}`;
    const el = avant.get(signature) ?? rendreOublies(page.oublies);
    el.dataset.signature = signature;
    rangees.unshift(el);
  }
  $("accueil-rangees").replaceChildren(...rangees);

  const vide = !page.une && rangees.length === 0;
  $("accueil-etat").textContent = vide
    ? "Rien à proposer pour l'instant : la page se remplit quand la bibliothèque a des albums."
    : "";

  if (vue.quoi === "accueil") {
    vue.lignes = albumsDe(page);
    appliquerFiltreAccueil();
  }
}

function rendreUne(une) {
  const section = $("accueil-une");
  section.hidden = !une;
  if (!une) return;
  const a = une.album;
  accueil.cases.push([section, a]);
  // Le même album qu'au rendu précédent (un « ↻ » ne change pas la une) :
  // pochette, couleurs et photo sont déjà posées.
  const cle = `${a.name}\n${a.artist ?? ""}`;
  if (section.dataset.album === cle) return;
  section.dataset.album = cle;
  $("accueil-une-raison").textContent = une.raison;
  $("accueil-une-titre").textContent = a.name;
  $("accueil-une-artiste").textContent = [txt(a.artist, "(sans artiste)"), a.year].filter(Boolean).join(" · ");
  $("accueil-une-lire").onclick = () => lireAlbum(a).catch((e) => remonter(e, "lireAlbum"));
  $("accueil-une-ouvrir").onclick = () => ouvrir(a).catch((e) => remonter(e, "ouvrir l'album"));

  // Le fond : les deux couleurs de la pochette, recalées pour le thème
  // (`couleurs-album.js`) ; à défaut, les fonds du thème.
  const image = section.querySelector(".une__pochette");
  image.style.backgroundImage = "";
  section.style.removeProperty("--album-haut");
  section.style.removeProperty("--album-bas");
  const jeton = accueil.jeton;
  poserPhoto(section, a, jeton);
  pochette(a.path)
    .then(async (img) => {
      if (!img || jeton !== accueil.jeton) return;
      image.style.backgroundImage = `url("${img}")`;
      const c = await couleursPochette(img);
      if (!c || jeton !== accueil.jeton) return;
      section.style.setProperty("--album-haut", c.haut);
      section.style.setProperty("--album-bas", c.bas);
    })
    .catch((e) => remonter(e, "couleurs d'album"));
}

/// A3 : l'image large de l'artiste (TheAudioDB, par MBID) derrière l'album à
/// la une, sous un voile aux couleurs de la pochette (`style.css`, `.une__fond`).
/// Sans MBID, sans image ou sans réseau : le dégradé seul, sans message.
function poserPhoto(section, a, jeton) {
  const fond = section.querySelector(".une__fond");
  fond.style.backgroundImage = "";
  section.classList.remove("une--photo");
  $("accueil-une-credit").hidden = true;
  if (!a.artist_mbid) return;
  invoke("accueil_fond", { mbid: a.artist_mbid })
    .then((img) => {
      if (!img || jeton !== accueil.jeton) return;
      fond.style.backgroundImage = `url("${img}")`;
      section.classList.add("une--photo");
      $("accueil-une-credit").hidden = false;
    })
    // Une panne réseau n'a rien à dire à l'écran : le dégradé suffit.
    .catch(() => {});
}

function rendreRangee(r) {
  const cases = r.albums.map((a) => carteAlbum(a, { ouvrir, note: a.note, differer }));
  const section = cadreRangee(r, cases);
  section._albums = r.albums;
  section._cases = cases;
  return section;
}

/// L'enveloppe commune des rangées : le titre et sa raison, « ↻ », la bande
/// qui défile. `actions` : boutons posés avant « ↻ ».
function cadreRangee(r, cases, actions = []) {
  const section = document.createElement("section");
  section.className = "rangee";

  const tete = document.createElement("header");
  tete.className = "rangee__tete";
  const titre = document.createElement("h2");
  titre.className = "rangee__titre";
  titre.textContent = r.titre;
  titre.title = r.raison;
  const autre = document.createElement("button");
  autre.type = "button";
  autre.className = "rangee__autre";
  autre.textContent = "↻";
  autre.title = "Un autre tirage pour cette rangée";
  autre.setAttribute("aria-label", `Un autre tirage : ${r.titre}`);
  autre.addEventListener("click", () => {
    accueil.decalages[r.id] = (accueil.decalages[r.id] ?? 0) + 1;
    demanderPage().catch((e) => remonter(e, "accueil"));
  });
  tete.append(titre, ...actions, autre);

  const bande = document.createElement("div");
  bande.className = "rangee__bande";
  bande.tabIndex = 0;
  bande.setAttribute("aria-label", r.titre);
  bande.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    // Les flèches font défiler la rangée, pas avancer la lecture.
    e.preventDefault();
    e.stopPropagation();
    const pas = bande.clientWidth * 0.8;
    bande.scrollBy({ left: e.key === "ArrowLeft" ? -pas : pas, behavior: "smooth" });
  });
  bande.append(...cases);

  section.append(tete, bande);
  return section;
}

/* ---------------------------------------------------- morceaux oubliés */

/// La clé du décalage de la rangée (`accueil.rs`).
const OUBLIES = "morceaux-oublies";

/// « il y a 45 jours », puis en mois, puis en années.
function ilYA(jours) {
  if (jours < 60) return `il y a ${jours} jours`;
  if (jours < 730) return `il y a ${Math.floor(jours / 30.44)} mois`;
  return `il y a ${Math.floor(jours / 365.25)} ans`;
}

/// Les morceaux délaissés, le plus oublié d'abord : jours sans écoute ÷ nombre
/// d'écoutes (`Library::morceaux_oublies`). ▶ en tête lit la rangée ; ▶ sur une
/// case la lit à partir de ce morceau ; un clic sélectionne, sans jouer.
function rendreOublies(oublies) {
  const pistes = oublies.map((o) => o.piste);
  const lire = (i) => lireOublies([...pistes.slice(i), ...pistes.slice(0, i)])
    .catch((e) => remonter(e, "morceaux oubliés"));
  const tout = document.createElement("button");
  tout.type = "button";
  tout.className = "rangee__autre rangee__lire";
  tout.textContent = "▶ Lire";
  tout.title = "Lire ces morceaux, le plus oublié d'abord";
  tout.addEventListener("click", () => lire(0));
  return cadreRangee(
    {
      id: OUBLIES,
      titre: "Morceaux oubliés",
      raison: "Écoutés autrefois, puis laissés de côté : longtemps sans écoute, et peu d'écoutes",
    },
    oublies.map((o, i) => carteOublie(o, () => lire(i))),
    [tout],
  );
}

function carteOublie({ piste, jours, ecoutes }, lire) {
  const el = document.createElement("div");
  el.className = "album album--morceau";
  el.innerHTML = `<div class="album__pochette">
                    <button class="album__lecture" type="button">▶</button>
                  </div>
                  <div class="album__nom"></div>
                  <div class="album__sec"></div>
                  <div class="album__sec"></div>`;
  const [image, nom, artiste, note] = el.children;
  const titre = piste.title || piste.path.split(/[\\/]/).pop();
  nom.textContent = titre;
  nom.title = piste.album ? `${titre} — ${piste.album}` : titre;
  artiste.textContent = txt(piste.artist, "(sans artiste)");
  note.textContent = `${ilYA(jours)} · ${ecoutes} écoute${ecoutes > 1 ? "s" : ""}`;
  note.title = `Dernière écoute ${ilYA(jours)}`;
  const bouton = image.querySelector(".album__lecture");
  bouton.title = "Lire à partir de ce morceau";
  bouton.setAttribute("aria-label", `Lire à partir de ${titre}`);
  bouton.addEventListener("click", (e) => {
    e.stopPropagation();
    lire();
  });
  el.addEventListener("click", () => selectionner(piste).catch((e) => remonter(e, "sélectionner")));
  differer(el, () => pochette(piste.path).then((img) => {
    if (!img) return;
    image.style.backgroundImage = `url("${img}")`;
    image.classList.add("album__pochette--pleine");
  }));
  return el;
}

/// Lit `pistes` comme une playlist : son parcours au centre, et son nom
/// proposé si on l'enregistre.
async function lireOublies(pistes) {
  selectionner(pistes[0]);
  fileAttente.pistes = pistes;
  fileAttente.origine = { texte: "Morceaux oubliés", premier: pistes[0].path, n: pistes.length };
  tracerRouteSurCarte(pistes);
  await demarrerLecture(() => invoke("play", { paths: pistes.map((t) => t.path) }));
  await ouvrirParcours(true);
}

/// Le filtre du rail sur l'Accueil (décision du 23 nov. 2026) : la page
/// s'efface devant les albums de toute la bibliothèque qui y répondent ;
/// filtre vide, la page revient telle qu'elle était.
function appliquerFiltreAccueil() {
  const q = ecoute.filtre;
  vueAccueil.classList.toggle("accueil--recherche", !!q);
  $("accueil-resultats").hidden = !q;
  if (!q) {
    accueil.cherche = null;
    if (navigation.mode === "ecoute" && vue.quoi === "accueil") {
      $("fil-compte").textContent = texteCompte("accueil", vue.lignes);
    }
    return;
  }
  rendreResultats(q).catch((e) => remonter(e, "accueil"));
}

async function rendreResultats(q) {
  if (q === accueil.cherche) return;
  const jeton = ++accueil.jetonRecherche;
  if (!accueil.tous) {
    $("accueil-resultats-etat").textContent = "Recherche…";
    const tous = await invoke("albums", { artist: null, mbid: null });
    if (jeton !== accueil.jetonRecherche) return;
    accueil.tous = tous;
  }
  accueil.cherche = q;
  const trouves = accueil.tous.filter(repondAuFiltre);
  const montres = trouves.slice(0, RESULTATS_MAX);
  $("accueil-resultats-grille").replaceChildren(
    ...montres.map((a) => carteAlbum(a, { ouvrir, differer })),
  );
  const n = trouves.length;
  $("accueil-resultats-etat").textContent = !n
    ? "Aucun album ne répond à ce filtre."
    : n > RESULTATS_MAX
      ? `Les ${RESULTATS_MAX} premiers des ${n} albums trouvés : précisez le filtre.`
      : "";
  vueAccueil.scrollTop = 0;
  if (navigation.mode === "ecoute" && vue.quoi === "accueil") {
    $("fil-compte").textContent = `${n} album${n > 1 ? "s" : ""} trouvé${n > 1 ? "s" : ""}`;
  }
}

export {
  appliquerFiltreAccueil, chargerAccueil, reafficherAccueil, vueAccueil,
};
