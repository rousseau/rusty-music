// SPDX-License-Identifier: GPL-3.0-or-later
// La toile : la grille d'artistes en réseau d'influences. Un point par artiste
// de la bibliothèque relié à un autre (Wikidata, « influencé par », commande
// `toile_influences`), un trait par influence, plus clair du côté de celui qui
// a influencé. Survoler un artiste allume sa lignée : ceux qui l'ont nourri,
// ceux qu'il a nourris, de proche en proche. Un clic l'ouvre.
// Le réseau se pose une fois (les points glissent depuis le centre, pas sous
// `prefers-reduced-motion`), puis ne bouge plus : rien ne tourne en boucle.

const POSE_MS = 900;
const TOURS = 320;

/// Les artistes reliés et leurs liens, par indice. `artistes` : les lignes de
/// la grille (`name`, `mbid`) ; `liens` : `{ de, vers }` par MBID.
function reseau(artistes, liens) {
  const parMbid = new Map();
  for (const a of artistes) if (a.mbid && !parMbid.has(a.mbid)) parMbid.set(a.mbid, a);
  const indice = new Map();
  const noeuds = [];
  const noeud = (mbid) => {
    if (!indice.has(mbid)) {
      indice.set(mbid, noeuds.length);
      noeuds.push({ a: parMbid.get(mbid), amont: [], aval: [], x: 0, y: 0 });
    }
    return indice.get(mbid);
  };
  const aretes = [];
  const vus = new Set();
  for (const l of liens) {
    if (!parMbid.has(l.de) || !parMbid.has(l.vers) || l.de === l.vers) continue;
    if (vus.has(`${l.de}>${l.vers}`)) continue;
    vus.add(`${l.de}>${l.vers}`);
    const i = noeud(l.de);
    const j = noeud(l.vers);
    noeuds[i].aval.push(j);
    noeuds[j].amont.push(i);
    aretes.push([i, j]);
  }
  return { noeuds, aretes };
}

/// Pose les nœuds dans le carré [-1, 1]² : ressorts le long des liens,
/// répulsion entre tous, rappel vers le centre. Départ en spirale, sans hasard :
/// la même bibliothèque donne la même toile.
function poser({ noeuds, aretes }) {
  const n = noeuds.length;
  noeuds.forEach((p, i) => {
    const r = Math.sqrt((i + 0.5) / n);
    p.x = r * Math.cos(i * 2.39996);
    p.y = r * Math.sin(i * 2.39996);
  });
  const k = 1.1 / Math.sqrt(n || 1);
  for (let t = 0; t < TOURS; t++) {
    const pas = 0.08 * (1 - t / TOURS) + 0.004;
    const fx = new Float64Array(n);
    const fy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = noeuds[i].x - noeuds[j].x;
        const dy = noeuds[i].y - noeuds[j].y;
        const d2 = dx * dx + dy * dy + 1e-4;
        const f = (k * k) / d2;
        fx[i] += dx * f; fy[i] += dy * f;
        fx[j] -= dx * f; fy[j] -= dy * f;
      }
      fx[i] -= noeuds[i].x * 2.2 * k;
      fy[i] -= noeuds[i].y * 2.2 * k;
    }
    for (const [i, j] of aretes) {
      const dx = noeuds[i].x - noeuds[j].x;
      const dy = noeuds[i].y - noeuds[j].y;
      const d = Math.hypot(dx, dy) + 1e-6;
      const f = (d - k) / k * 0.5;
      fx[i] -= (dx / d) * f * k; fy[i] -= (dy / d) * f * k;
      fx[j] += (dx / d) * f * k; fy[j] += (dy / d) * f * k;
    }
    for (let i = 0; i < n; i++) {
      const l = Math.hypot(fx[i], fy[i]) + 1e-9;
      const m = Math.min(l, pas);
      noeuds[i].x += (fx[i] / l) * m;
      noeuds[i].y += (fy[i] / l) * m;
    }
  }
  // Ramené au carré unité, pour remplir le cadre quel que soit le tirage.
  // Le cœur du réseau est dense et ses bords clairsemés : on desserre le
  // centre (rayon à la puissance 0,6) avant de remplir le cadre.
  const rmax = Math.max(...noeuds.map((p) => Math.hypot(p.x, p.y)), 1e-6);
  for (const p of noeuds) {
    const d = Math.hypot(p.x, p.y) / rmax;
    const f = d > 0 ? d ** 0.6 / d / rmax : 0;
    p.x *= f;
    p.y *= f;
  }
  const mx = Math.max(...noeuds.map((p) => Math.abs(p.x)), 1e-6);
  const my = Math.max(...noeuds.map((p) => Math.abs(p.y)), 1e-6);
  for (const p of noeuds) { p.x /= mx; p.y /= my; }
}

/// La lignée de `i` : lui, ses ascendants (amont) et ses descendants (aval),
/// de proche en proche.
function lignee(noeuds, i) {
  const vus = new Set([i]);
  for (const sens of ["amont", "aval"]) {
    const pile = [i];
    while (pile.length) {
      for (const v of noeuds[pile.pop()][sens]) {
        if (!vus.has(v)) { vus.add(v); pile.push(v); }
      }
    }
  }
  return vus;
}

/// Dessine la toile dans `conteneur`. `teinte(nom)` ; `ouvrir(artiste)`.
/// Rend une fonction qui la défait (observateur, animation).
function dessinerToile(conteneur, artistes, liens, { teinte, ouvrir }) {
  const r = reseau(artistes, liens);
  conteneur.replaceChildren();
  const note = document.createElement("p");
  note.className = "toile__note";
  conteneur.appendChild(note);
  if (r.noeuds.length === 0) {
    note.textContent = "Wikidata ne connaît aucune influence entre les artistes de cette bibliothèque.";
    return () => {};
  }
  note.textContent = `${r.noeuds.length} artistes reliés par ${r.aretes.length} influences, d'après Wikidata · survoler : la lignée · clic : ouvrir`;
  poser(r);
  const canevas = document.createElement("canvas");
  canevas.className = "toile__canevas";
  canevas.setAttribute("role", "img");
  canevas.setAttribute("aria-label", "Réseau des influences entre les artistes de la bibliothèque");
  conteneur.appendChild(canevas);
  const ctx = canevas.getContext("2d");
  const reduit = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const debut = performance.now();
  let survol = -1;
  let allumes = null;
  let image = 0;
  let larg = 0;
  let haut = 0;

  const rayon = (p) => 3 + Math.min(7, Math.sqrt(p.amont.length + p.aval.length) * 1.6);
  const pos = (p, e) => [larg / 2 + p.x * e * (larg / 2 - 90), haut / 2 + p.y * e * (haut / 2 - 34)];

  function peindre() {
    const style = getComputedStyle(conteneur);
    const txt = style.getPropertyValue("--txt").trim() || "#ddd";
    const mut = style.getPropertyValue("--mut").trim() || "#888";
    const t = reduit ? 1 : Math.min(1, (performance.now() - debut) / POSE_MS);
    const e = 1 - (1 - t) ** 3;
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    ctx.clearRect(0, 0, larg, haut);
    const P = r.noeuds.map((p) => pos(p, e));
    for (const [i, j] of r.aretes) {
      const vif = allumes ? allumes.has(i) && allumes.has(j) : false;
      const [x1, y1] = P[i];
      const [x2, y2] = P[j];
      const g = ctx.createLinearGradient(x1, y1, x2, y2);
      const h = teinte(r.noeuds[i].a.name);
      const a = allumes ? (vif ? 0.95 : 0.05) : 0.38;
      g.addColorStop(0, `hsl(${h} 50% 62% / ${a})`);
      g.addColorStop(1, `hsl(${h} 30% 50% / ${a * 0.25})`);
      ctx.strokeStyle = g;
      ctx.lineWidth = vif ? 1.6 : 1;
      ctx.beginPath();
      // Une légère courbe : deux liens croisés se distinguent.
      const cx = (x1 + x2) / 2 + (y2 - y1) * 0.12;
      const cy = (y1 + y2) / 2 - (x2 - x1) * 0.12;
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(cx, cy, x2, y2);
      ctx.stroke();
    }
    ctx.font = `12px ${style.getPropertyValue("--sans").trim() || "sans-serif"}`;
    ctx.textBaseline = "middle";
    r.noeuds.forEach((p, i) => {
      const [x, y] = P[i];
      ctx.globalAlpha = allumes && !allumes.has(i) ? 0.15 : 1;
      ctx.fillStyle = `hsl(${teinte(p.a.name)} 46% 58%)`;
      ctx.beginPath();
      ctx.arc(x, y, rayon(p), 0, 2 * Math.PI);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    // Les noms, une fois le réseau posé : l'artiste survolé d'abord, puis les
    // plus reliés ; un nom qui en recouvrirait un autre se tait.
    if (e === 1) {
      const poses = [];
      const ordre = r.noeuds.map((_, i) => i)
        .filter((i) => (allumes ? allumes.has(i) : true))
        .sort((i, j) => (j === survol) - (i === survol) ||
          r.noeuds[j].amont.length + r.noeuds[j].aval.length - r.noeuds[i].amont.length - r.noeuds[i].aval.length);
      for (const i of ordre) {
        const p = r.noeuds[i];
        const [x, y] = P[i];
        const l = ctx.measureText(p.a.name).width;
        const droite = x + rayon(p) + 5 + l < larg;
        const x0 = droite ? x + rayon(p) + 5 : x - rayon(p) - 5 - l;
        const boite = [x0 - 3, y - 8, x0 + l + 3, y + 8];
        if (poses.some((b) => boite[0] < b[2] && boite[2] > b[0] && boite[1] < b[3] && boite[3] > b[1])) continue;
        poses.push(boite);
        ctx.fillStyle = i === survol ? txt : mut;
        ctx.textAlign = "left";
        ctx.fillText(p.a.name, x0, y);
      }
    }
    if (t < 1) image = requestAnimationFrame(peindre);
  }

  function tailler() {
    larg = conteneur.clientWidth;
    haut = Math.max(320, conteneur.clientHeight - note.offsetHeight - 8);
    canevas.style.height = `${haut}px`;
    canevas.width = Math.round(larg * devicePixelRatio);
    canevas.height = Math.round(haut * devicePixelRatio);
    cancelAnimationFrame(image);
    peindre();
  }

  function sous(ev) {
    const c = canevas.getBoundingClientRect();
    const x = ev.clientX - c.left;
    const y = ev.clientY - c.top;
    let mieux = -1;
    let dmin = 18 * 18;
    r.noeuds.forEach((p, i) => {
      const [px, py] = pos(p, 1);
      const d = (px - x) ** 2 + (py - y) ** 2;
      if (d < dmin) { dmin = d; mieux = i; }
    });
    return mieux;
  }
  canevas.addEventListener("mousemove", (ev) => {
    const i = sous(ev);
    if (i === survol) return;
    survol = i;
    allumes = i < 0 ? null : lignee(r.noeuds, i);
    canevas.style.cursor = i < 0 ? "" : "pointer";
    canevas.title = i < 0 ? "" : r.noeuds[i].a.name;
    cancelAnimationFrame(image);
    peindre();
  });
  canevas.addEventListener("mouseleave", () => {
    survol = -1;
    allumes = null;
    peindre();
  });
  canevas.addEventListener("click", (ev) => {
    const i = sous(ev);
    if (i >= 0) ouvrir(r.noeuds[i].a);
  });
  // Pour les tests et le clavier d'un lecteur d'écran : les nœuds, nommés.
  canevas.dataset.noeuds = String(r.noeuds.length);
  canevas.dataset.liens = String(r.aretes.length);

  const obs = new ResizeObserver(tailler);
  obs.observe(conteneur);
  tailler();
  return () => {
    obs.disconnect();
    cancelAnimationFrame(image);
  };
}

export { dessinerToile, lignee, reseau };
