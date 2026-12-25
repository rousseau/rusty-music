// « Constellation » : un morceau au centre, ce qui lui ressemble autour
// (25 déc. 2026). Un affichage du Parcours (`parcours.js`).
//
// La version d'avant montrait la file sur la carte entière : une image fixe, où
// l'on ne voyait pas ses voisins. Ici on se promène. Un clic sur un voisin le
// met au centre et ses propres voisins arrivent ; le chemin parcouru reste, et
// peut rejoindre la file. Sans rien toucher, le centre suit la lecture.
//  - Plus un morceau est près du centre, plus il lui ressemble : c'est le rang
//    donné par le moteur (`neighbours`, les empreintes sonores).
//  - Sa direction est celle de la carte ; ses étoiles en sont les morceaux.
//  - Un mot dit ce qui les rapproche, ou qu'on ne l'a jamais écouté.
//  - Molette : voir plus ou moins loin.
//
// Les voisins sont des boutons (clavier, lecteurs d'écran), posés sur un
// canevas qui ne dessine que le ciel et les liens.
//
// Hors de la chaîne d'exécution (`main.js`), comme `dedans.js`.
import { $, fileAttente, invoke, pochette, remonter, txt } from "./socle.js";
import { alea, borne, entre } from "./plantes.js";

const TOUR = 2 * Math.PI;
const PORTEES = [6, 10, 16, 24]; // combien de voisins, du plus près au plus loin
/// La place d'un voisin et de son nom, en points ; dans une vue étroite, le
/// titre seul.
const place = (W) => (W < 620 ? { etroit: true, LARGE: 84, HAUT: 68 } : { etroit: false, LARGE: 128, HAUT: 118 });

const vue = $("parcours-ciel"), cv = $("ciel-canevas"), couche = $("ciel-astres");
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

const etat = {
  centre: null, // la piste au centre
  suit: null, // le morceau en cours quand on l'a centré tout seul
  chemin: [], // les pistes passées au centre depuis lui
  voisins: [],
  portee: 1,
  jeton: 0,
  astres: new Map(), // id → { el, x, y, vx, vy, piste, rang }
  taille: "",
  entendus: null, // les morceaux déjà écoutés
  ciel: null, // { cle, etoiles }
  peinte: 0,
  molette: 0,
};
let outils = null; // { points, familles, inserer, signaler } : posés par le Parcours

const nom = (t) => txt(t.album_artist || t.artist, "(sans artiste)");
const point = (t) => outils.points?.get(t.id);
const estEntendu = (t) => !etat.entendus || etat.entendus.has(t.id);

/* ------------------------------------------------------------ données */

/// Les voisins de `t`, du plus proche au moins proche ; sans empreinte, ceux
/// de la carte.
async function trouverVoisins(t) {
  const n = PORTEES.at(-1);
  let liste = [];
  try {
    liste = await invoke("neighbours", { id: t.id, count: n });
  } catch {
    // Pas d'empreinte pour ce morceau : la carte répond.
  }
  const p = point(t);
  if (!liste?.length && p) {
    liste = [...outils.points.values()].filter((x) => x.id !== p.id)
      .map((x) => [x, (x.x - p.x) ** 2 + (x.y - p.y) ** 2]).sort((a, b) => a[1] - b[1]).slice(0, n).map(([x]) => x);
  }
  return (liste ?? []).filter((x) => x.id !== t.id);
}

async function centrer(t, geste) {
  const jeton = ++etat.jeton;
  if (geste) {
    const k = etat.chemin.findIndex((x) => x.id === t.id);
    if (k >= 0) etat.chemin.length = k + 1; // revenir sur ses pas
    else etat.chemin.push(t);
  } else etat.chemin = [t];
  etat.centre = t;
  dire();
  if (!etat.entendus) {
    try {
      etat.entendus = new Set(await invoke("morceaux_ecoutes"));
    } catch (e) {
      remonter(e, "constellation : morceaux_ecoutes");
      etat.entendus = null;
    }
  }
  const voisins = await trouverVoisins(t);
  if (jeton !== etat.jeton) return;
  etat.voisins = voisins;
  placer();
  dire();
}

/// Ce qui rapproche `t` du centre, ou ce qu'il a de notable. Un seul mot.
function raison(t) {
  if (!estEntendu(t)) return "jamais écouté";
  const a = point(etat.centre), b = point(t);
  if (nom(t) === nom(etat.centre)) return "du même artiste";
  if (a?.bpm && b?.bpm && Math.abs(a.bpm / b.bpm - 1) < 0.03) return "au même tempo";
  if (a?.year && b?.year && Math.abs(a.year - b.year) <= 1) return "de la même époque";
  if (a?.year && b?.year && Math.abs(a.year - b.year) >= 20) return `${Math.abs(a.year - b.year)} ans d'écart`;
  if (a && b && a.cluster !== b.cluster && outils.familles?.get(b.cluster)) return `côté ${outils.familles.get(b.cluster)}`;
  return "";
}

/* ------------------------------------------------------------ placer */

/// Pose le centre et ses voisins sans qu'ils se couvrent, ni couvrent la phrase.
function placer() {
  const W = vue.clientWidth, H = vue.clientHeight;
  if (!etat.centre || W < 10) return;
  etat.taille = `${W}x${H}`;
  const { etroit, LARGE, HAUT } = place(W);
  vue.classList.toggle("ciel--etroit", etroit);
  const cx = W * 0.54, cy = H * 0.52, p = point(etat.centre);
  const pris = [[cx, cy - 4, LARGE + (etroit ? 0 : 26), HAUT + (etroit ? 12 : 34)]];
  const libre = (x, y) => x > LARGE / 2 + 4 && x < W - LARGE / 2 - 4 && y > HAUT / 2 && y < H - HAUT / 2
    && !(x < (etroit ? W * 0.44 : Math.min(W * 0.42, 390)) + LARGE / 2 && y < (etroit ? 84 : 178) + HAUT / 2)
    && pris.every(([a, b, w, h]) => Math.abs(a - x) > (w + LARGE) / 2 || Math.abs(b - y) > (h + HAUT) / 2);
  const poses = [{ piste: etat.centre, x: cx, y: cy, rang: -1 }];
  const n = PORTEES[etat.portee];
  etat.voisins.slice(0, n).forEach((t, k) => {
    const q = point(t), a0 = p && q ? Math.atan2(q.y - p.y, q.x - p.x) : alea(t.id, 1) * TOUR;
    for (let e = 0; e < 14; e++) {
      const r = entre(0.5, 1, Math.min(1, k / n + e * 0.06));
      for (let d = 0; d < 24; d++) {
        const a = a0 + (d % 2 ? 1 : -1) * Math.ceil(d / 2) * (TOUR / 24);
        const x = cx + Math.cos(a) * r * W * 0.44, y = cy + Math.sin(a) * r * H * 0.44;
        if (!libre(x, y)) continue;
        pris.push([x, y, LARGE, HAUT]);
        poses.push({ piste: t, x, y, rang: k });
        return;
      }
    }
  });
  // Ceux qui restent glissent ; les nouveaux naissent au centre d'où l'on vient.
  const vus = new Set(poses.map((s) => s.piste.id));
  for (const [id, a] of etat.astres) {
    if (vus.has(id)) continue;
    a.el.classList.add("ciel__astre--part");
    a.el.tabIndex = -1;
    setTimeout(() => a.el.remove(), reduit.matches ? 0 : 500);
    etat.astres.delete(id);
  }
  const source = etat.astres.get(etat.centre.id) ?? { x: cx, y: cy };
  const depart = { x: source.x, y: source.y };
  for (const s of poses) {
    let a = etat.astres.get(s.piste.id);
    if (!a) {
      a = { el: creer(s.piste), x: reduit.matches ? s.x : depart.x, y: reduit.matches ? s.y : depart.y };
      etat.astres.set(s.piste.id, a);
    }
    Object.assign(a, { vx: s.x, vy: s.y, rang: s.rang, piste: s.piste });
    habillerAstre(a);
  }
}

function creer(t) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "ciel__astre";
  const img = document.createElement("span");
  img.className = "ciel__pochette";
  img.dataset.initiales = nom(t).split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  pochette(t.path).then((src) => {
    if (!src) return;
    img.style.backgroundImage = `url("${src}")`;
    delete img.dataset.initiales;
  });
  const titre = document.createElement("strong"), qui = document.createElement("span"), mot = document.createElement("em");
  titre.textContent = txt(t.title, "(sans titre)");
  qui.textContent = nom(t);
  el.append(img, titre, qui, mot);
  el.addEventListener("click", () => {
    if (t.id !== etat.centre?.id) centrer(t, true).catch((e) => remonter(e, "constellation"));
  });
  couche.appendChild(el);
  return el;
}

function habillerAstre(a) {
  const centre = a.rang < 0, mot = centre ? "" : raison(a.piste);
  a.el.classList.toggle("ciel__astre--centre", centre);
  a.el.classList.toggle("ciel__astre--neuf", !estEntendu(a.piste));
  a.el.style.setProperty("--r", `${Math.round((centre ? 96 : entre(66, 48, borne(a.rang / 14))) * (vue.clientWidth < 620 ? 0.64 : 1))}px`);
  a.el.querySelector("em").textContent = mot;
  a.el.setAttribute("aria-label", centre ? `Au centre : ${txt(a.piste.title, "")}, ${nom(a.piste)}` : `Mettre au centre : ${txt(a.piste.title, "")}, ${nom(a.piste)}${mot ? `, ${mot}` : ""}`);
}

/// La phrase, et ce qu'on peut faire du centre et du chemin.
function dire() {
  const t = etat.centre, ailleurs = etat.chemin.length > 1, p = point(t);
  $("ciel-titre").textContent = txt(t.title, "(sans titre)");
  $("ciel-ligne").textContent = [nom(t), p?.year ?? t.year, estEntendu(t) ? "" : "jamais écouté"].filter(Boolean).join(" · ");
  $("ciel-ensuite").hidden = !ailleurs;
  $("ciel-chemin").hidden = etat.chemin.length < 3;
  $("ciel-chemin").textContent = `Écouter tout le chemin (${etat.chemin.length - 1})`;
  $("ciel-retour").hidden = !ailleurs;
  $("ciel-vide").hidden = etat.voisins.length > 0 || etat.jeton === 0;
}

/* ------------------------------------------------------------ gestes */

const proteger = (f) => () => f().catch((e) => remonter(e, "constellation"));
$("ciel-ensuite").addEventListener("click", proteger(async () => {
  const t = etat.centre;
  await outils.inserer([t]);
  outils.signaler(`« ${txt(t.title, "(sans titre)")} » passera juste après ce morceau`);
}));
$("ciel-chemin").addEventListener("click", proteger(async () => {
  const pistes = etat.chemin.slice(1);
  await outils.inserer(pistes);
  outils.signaler(`${pistes.length} morceaux passeront juste après ce morceau`);
}));
$("ciel-retour").addEventListener("click", proteger(() => centrer(etat.chemin[0], false)));
vue.addEventListener("wheel", (e) => {
  e.preventDefault();
  etat.molette += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  if (Math.abs(etat.molette) < 60) return;
  const portee = borne(etat.portee + Math.sign(etat.molette), 0, PORTEES.length - 1);
  etat.molette = 0;
  if (portee === etat.portee) return;
  etat.portee = portee;
  placer();
}, { passive: false });

/* ------------------------------------------------------------ le ciel */

/// Les morceaux de la carte autour du centre, en étoiles.
function etoiles(W, H) {
  const cle = `${etat.centre.id}:${W}x${H}:${outils.points?.size}`;
  if (etat.ciel?.cle === cle) return etat.ciel.liste;
  const c = point(etat.centre), liste = [];
  if (c) {
    const proches = [...outils.points.values()].map((p) => [p, (p.x - c.x) ** 2 + (p.y - c.y) ** 2]).sort((a, b) => a[1] - b[1]).slice(0, 900);
    const loin = Math.sqrt(proches.at(-1)[1]) || 1;
    for (const [p, d2] of proches) {
      const r = Math.sqrt(Math.sqrt(d2) / loin), a = Math.atan2(p.y - c.y, p.x - c.x);
      liste.push([W * 0.54 + Math.cos(a) * r * W * 0.62, H * 0.52 + Math.sin(a) * r * H * 0.66, entre(0.5, 1.7, alea(p.id, 2) ** 3), p.cluster, alea(p.id, 3) * TOUR, r]);
    }
  }
  etat.ciel = { cle, liste };
  return liste;
}

function dessiner(m, bpm) {
  const h = performance.now(), W = vue.clientWidth, H = vue.clientHeight;
  if (W < 10 || h - etat.peinte < 30) return;
  // Au temps, pas à l'image : le glissement dure autant sur une machine lente.
  const glisse = reduit.matches ? 1 : 1 - Math.exp(-Math.min(500, h - etat.peinte) / 280);
  etat.peinte = h;
  const dpr = Math.min(2, window.devicePixelRatio || 1), temps = reduit.matches ? 0 : h / 1000;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
  }
  const g = cv.getContext("2d"), cx = W * 0.54, cy = H * 0.52;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  // Le ciel tourne lentement ; chaque famille garde son encre.
  const tour = temps * 0.004, cos = Math.cos(tour), sin = Math.sin(tour);
  for (const [x, y, r, famille, phase, d] of etoiles(W, H)) {
    const dx = x - cx, dy = (y - cy) * (W / H);
    g.globalAlpha = (0.32 + 0.3 * Math.sin(temps * 0.9 + phase)) * entre(1, 0.6, d) + 0.08;
    g.fillStyle = m.encres[Math.max(0, famille ?? 0) % 3];
    g.beginPath();
    g.arc(cx + dx * cos - dy * sin, cy + (dx * sin + dy * cos) * (H / W), r, 0, TOUR);
    g.fill();
  }
  // Les cercles : plus près, plus semblable.
  g.strokeStyle = m.texte;
  g.lineWidth = 1;
  g.setLineDash([1, 7]);
  g.lineCap = "round";
  g.globalAlpha = 0.32;
  for (const r of [0.56, 0.86]) {
    g.beginPath();
    g.ellipse(cx, cy, r * W * 0.44, r * H * 0.44, 0, 0, TOUR);
    g.stroke();
  }
  g.setLineDash([]);
  // Chacun glisse vers sa place, puis flotte à peine.
  const centre = etat.astres.get(etat.centre?.id);
  for (const a of etat.astres.values()) {
    a.x += (a.vx - a.x) * glisse;
    a.y += (a.vy - a.y) * glisse;
    const fx = a.x + (a.rang < 0 ? 0 : Math.sin(temps * 0.5 + a.rang * 2.1) * 3), fy = a.y + (a.rang < 0 ? 0 : Math.cos(temps * 0.43 + a.rang * 1.7) * 3);
    a.fx = fx;
    a.fy = fy;
    a.el.style.transform = `translate(${fx.toFixed(1)}px, ${fy.toFixed(1)}px) translate(-50%, -36%)`;
  }
  if (!centre) return;
  // Les liens ; une lueur y passe à chaque mesure du morceau.
  const mesure = 240 / (bpm || 90);
  for (const a of etat.astres.values()) {
    if (a === centre) continue;
    const mx = (centre.fx + a.fx) / 2 + (a.fy - centre.fy) * 0.12, my = (centre.fy + a.fy) / 2 - (a.fx - centre.fx) * 0.12;
    g.globalAlpha = entre(0.6, 0.22, borne(a.rang / 14));
    g.strokeStyle = estEntendu(a.piste) ? m.texte : m.accent;
    g.lineWidth = entre(2, 0.8, borne(a.rang / 10));
    g.beginPath();
    g.moveTo(centre.fx, centre.fy);
    g.quadraticCurveTo(mx, my, a.fx, a.fy);
    g.stroke();
    if (reduit.matches) continue;
    const u = (temps / mesure + a.rang * 0.13) % 1, v = 1 - u;
    g.globalAlpha = Math.sin(u * Math.PI) * 0.9;
    g.fillStyle = m.accent;
    g.beginPath();
    g.arc(v * v * centre.fx + 2 * u * v * mx + u * u * a.fx, v * v * centre.fy + 2 * u * v * my + u * u * a.fy, 2.4, 0, TOUR);
    g.fill();
  }
  g.globalAlpha = 1;
}

/// Dessine la vue autour du morceau `piste` ; appelée à chaque image par la
/// boucle du Parcours, tant que la vue est ouverte.
function constellation(piste, m, o) {
  outils = o;
  // Le centre suit la lecture, sauf si l'on se promène.
  if (etat.suit !== piste.id && (etat.chemin.length < 2 || !etat.centre)) {
    etat.suit = piste.id;
    centrer(piste, false).catch((e) => remonter(e, "constellation"));
  } else if (etat.taille !== `${vue.clientWidth}x${vue.clientHeight}`) placer();
  dessiner(m, point(piste)?.bpm);
}

export { constellation };
