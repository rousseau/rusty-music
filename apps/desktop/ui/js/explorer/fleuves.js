// SPDX-License-Identifier: GPL-3.0-or-later
// Explorer → Temps, forme « Fresque » : la grande fresque (26 déc. 2026).
//
// La frise range les albums par bandes de familles. La fresque garde le temps
// de gauche à droite mais met **le son** de haut en bas, et relie les albums
// d'un même artiste : chaque artiste est un fleuve qui passe par ses albums,
// et dévie quand son style change. Un album survolé allume le fleuve de son
// artiste, avec ses entrées (les albums plus anciens d'autres artistes qui
// sonnaient déjà comme les siens) et ses sorties (ceux qui sonneront ainsi).
// C'est la fresque du Parcours (`js/fresque.js`), à l'échelle de la
// bibliothèque.
//
//  - L'axe du son est la direction où les albums s'étalent le plus sur la
//    carte (centre des morceaux de chaque album), mise en rangs pour que le
//    mur soit rempli d'un bord à l'autre. Un album sans morceau placé prend
//    la hauteur moyenne de sa famille.
//  - Entrées et sorties viennent des liens de plus proche voisinage déjà
//    chargés pour la frise (`temps.arcs`, `reseau_albums`) : des parentés de
//    son, pas des influences attestées.
//  - Rien ne bouge de soi-même (Règle 5) : le survol allume, c'est tout.
//
// Le zoom, le glisser, le survol et le clic restent ceux de la frise
// (`temps.js`, `nuage.js`) : ce module remplit `temps.puces` et
// `temps.disposition` comme elle. Le zoom ne joue ici que sur le temps.
import { carte, ctx, temps } from "../carte.js";
import { couleursFamilles } from "../familles.js";

const TOUR = 2 * Math.PI;
const cle = (artiste, album) => `${(artiste || "").trim().toLowerCase()}|${(album || "").trim().toLowerCase()}`;
const bruit = (x, k) => Math.sin(x * 1.7 + k * 12.9) * 0.6 + Math.sin(x * 4.3 + k * 7.1) * 0.4;

/// `#RRGGBB` avec l'opacité `a`.
function voile(hex, a) {
  const n = parseInt((hex || "#9A9284").replace("#", ""), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

let plan = null; // { de, points, albums, parArtiste, liens }

/// Place chaque album daté sur l'axe du son, range les albums par artiste et
/// les liens par album. Refait quand le réseau ou la carte changent.
function preparer() {
  if (plan && plan.de === temps.albums && plan.points === carte.points.length) return plan;
  // Le centre de chaque album sur la carte.
  const centres = new Map();
  for (const p of carte.points) {
    if (!p.album || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const k = cle(p.album_artist || p.artist, p.album);
    let c = centres.get(k);
    if (!c) centres.set(k, (c = { n: 0, x: 0, y: 0 }));
    c.n++; c.x += p.x; c.y += p.y;
  }
  const albums = temps.albums.filter((a) => a.annee != null).map((a) => {
    const c = centres.get(cle(a.artist, a.name));
    return { album: a, cx: c ? c.x / c.n : null, cy: c ? c.y / c.n : null, s: 0.5, t: 0 };
  });
  const places = albums.filter((a) => a.cx != null);
  if (places.length > 2) {
    const mx = places.reduce((t, a) => t + a.cx, 0) / places.length, my = places.reduce((t, a) => t + a.cy, 0) / places.length;
    let xx = 0, yy = 0, xy = 0;
    for (const a of places) {
      xx += (a.cx - mx) ** 2; yy += (a.cy - my) ** 2; xy += (a.cx - mx) * (a.cy - my);
    }
    const angle = 0.5 * Math.atan2(2 * xy, xx - yy), ux = Math.cos(angle), uy = Math.sin(angle);
    const rangs = [...places].sort((a, b) => ((a.cx - mx) * ux + (a.cy - my) * uy) - ((b.cx - mx) * ux + (b.cy - my) * uy));
    rangs.forEach((a, i) => { a.s = i / (rangs.length - 1); });
  }
  // Sans place sur la carte : la hauteur moyenne de la famille, ou le milieu.
  const parFamille = new Map();
  for (const a of places) {
    const f = parFamille.get(a.album.famille) ?? [0, 0];
    f[0] += a.s; f[1]++;
    parFamille.set(a.album.famille, f);
  }
  for (const a of albums) {
    if (a.cx == null) {
      const f = parFamille.get(a.album.famille);
      a.s = f ? f[0] / f[1] : 0.5;
    }
    // La même année, les albums se décalent un peu : ils ne s'empilent pas.
    let h = 0;
    for (const ch of String(a.album.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    a.t = a.album.annee + ((h % 997) / 997) * 0.86;
    a.k = h % 1000;
  }
  const parId = new Map(albums.map((a) => [a.album.id, a]));
  const parArtiste = new Map();
  for (const a of albums) {
    const k = (a.album.artist || "").trim().toLowerCase();
    if (!parArtiste.has(k)) parArtiste.set(k, []);
    parArtiste.get(k).push(a);
  }
  for (const l of parArtiste.values()) l.sort((a, b) => a.t - b.t);
  // Les liens de chaque album vers d'autres artistes : avant lui, après lui.
  const liens = new Map();
  for (const arc of temps.arcs) {
    const a = parId.get(arc.a), b = parId.get(arc.b);
    if (!a || !b || a.album.artist === b.album.artist) continue;
    const [vieux, jeune] = a.t <= b.t ? [a, b] : [b, a];
    for (const [d, autre, sens] of [[jeune, vieux, -1], [vieux, jeune, 1]]) {
      if (!liens.has(d)) liens.set(d, []);
      liens.get(d).push({ autre, sens, distance: arc.distance ?? 0 });
    }
  }
  plan = { de: temps.albums, points: carte.points.length, albums, parArtiste, liens };
  return plan;
}

/// Un coup de pinceau le long de `pts` : des poils, certains secs.
function pinceau(pts, large, ton, k, tirets = false) {
  const poils = Math.max(2, Math.round(large / 2.2));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash(tirets ? [4, 6] : []);
  for (let p = 0; p < poils; p++) {
    const o = (p / (poils - 1) - 0.5) * large, sec = bruit(p * 3.1, k) > 0.45;
    ctx.strokeStyle = voile(ton, 0.36 + 0.4 * Math.abs(bruit(p * 1.3, k + 2)));
    ctx.lineWidth = Math.max(1, (large / poils) * 1.5);
    ctx.beginPath();
    let leve = true;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, d = o + bruit(i * 0.35, k + p) * 1.1;
      if (sec && bruit(i * 0.9, k + p * 5) > 0.5) {
        leve = true;
        continue;
      }
      const x = pts[i][0] - (dy / l) * d, y = pts[i][1] + (dx / l) * d;
      if (leve) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      leve = false;
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

/// La fresque, à la place de la frise. Mêmes arguments que `dessinerTemps`.
function dessinerFleuves(r, encre, accent) {
  const p = preparer(), teintes = couleursFamilles();
  const ton = (a) => (a.album.famille != null && a.album.famille >= 0 ? teintes[a.album.famille % teintes.length] : null) ?? accent;
  const xDeb = 20, xFin = r.width - 30, yHaut = 34, yBas = r.height - 30, hauteur = Math.max(1, yBas - yHaut);
  const minA = temps.minAnnee, nAnnees = Math.max(1, temps.maxAnnee + 1 - minA);
  const xPasBase = (xFin - xDeb) / nAnnees, xPas = xPasBase * temps.vue.k;
  const total = nAnnees * xPas, dispo = xFin - xDeb;
  temps.vue.dx = total <= dispo ? (dispo - total) / 2 : Math.min(0, Math.max(dispo - total, temps.vue.dx));
  temps.vue.dy = 0; // le son ne zoome pas : il reste d'un bord à l'autre
  temps.disposition = { xDeb, xFin, xPasBase, n: nAnnees + 1, yHaut, hauteur };
  const X = (a) => xDeb + (a.t - minA) * xPas + temps.vue.dx, Y = (a) => yHaut + a.s * hauteur;
  const serre = xPas > 26; // assez zoomé pour épaissir

  // Les années.
  const visibles = dispo / xPas, pas = visibles > 34 ? 10 : visibles > 12 ? 5 : 1;
  ctx.font = "11px system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let an = Math.ceil(minA / pas) * pas; an <= temps.maxAnnee + 1; an += pas) {
    const x = xDeb + (an - minA) * xPas + temps.vue.dx;
    if (x < xDeb - 2 || x > xFin + 2) continue;
    ctx.strokeStyle = voile(encre, 0.09);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, yHaut - 6);
    ctx.lineTo(x, yBas + 4);
    ctx.stroke();
    ctx.fillStyle = voile(encre, 0.55);
    ctx.fillText(String(an), x, yBas + 16);
  }

  const vu = temps.survole?.album ? p.albums.find((a) => a.album === temps.survole.album) : null;
  const allume = vu ? p.parArtiste.get((vu.album.artist || "").trim().toLowerCase()) : null;
  const cours = (l) => {
    const pts = [];
    for (let i = 0; i < l.length - 1; i++) {
      const x0 = X(l[i]), y0 = Y(l[i]), x1 = X(l[i + 1]), y1 = Y(l[i + 1]);
      const n = Math.max(2, Math.round(Math.abs(x1 - x0) / 10) + Math.round(Math.abs(y1 - y0) / 14));
      for (let j = i ? 1 : 0; j <= n; j++) {
        const t = j / n;
        pts.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t * t * (3 - 2 * t)]);
      }
    }
    return pts;
  };

  // Tous les fleuves, pâles ; plus pâles encore quand l'un d'eux est allumé.
  const fond = allume ? 0.35 : 1;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const l of p.parArtiste.values()) {
    if (l.length < 2 || l === allume) continue;
    const x0 = X(l[0]), x1 = X(l.at(-1));
    if (x1 < xDeb - 20 || x0 > xFin + 20) continue;
    ctx.strokeStyle = voile(ton(l[0]), (serre ? 0.5 : 0.28) * fond);
    ctx.lineWidth = serre ? 2.2 : 1.2;
    ctx.beginPath();
    cours(l).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  }
  temps.puces = [];
  for (const a of p.albums) {
    const x = X(a);
    if (x < xDeb - 6 || x > xFin + 6) continue;
    const y = Y(a);
    temps.puces.push({ x, y, album: a.album });
    ctx.fillStyle = voile(ton(a), (serre ? 0.9 : 0.62) * fond);
    ctx.beginPath();
    ctx.arc(x, y, serre ? 3.2 : 1.9, 0, TOUR);
    ctx.fill();
  }
  ctx.fillStyle = voile(encre, 0.45);
  ctx.textAlign = "left";
  ctx.font = "10.5px system-ui";
  ctx.fillText("le son, d'un bord à l'autre de la carte", xDeb, yHaut - 18);
  if (!allume) return;

  // Le fleuve allumé : ses entrées (trait plein), ses sorties (pointillé).
  const style = getComputedStyle(document.documentElement), papier = style.getPropertyValue("--bg").trim() || "#16130F";
  const noms = [];
  const lien = (a, b) => {
    const x0 = X(a), y0 = Y(a), x1 = X(b), y1 = Y(b), dx = x1 - x0, pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, u = 1 - t;
      pts.push([u * u * u * x0 + 3 * u * u * t * (x0 + dx * 0.5) + 3 * u * t * t * (x1 - dx * 0.5) + t * t * t * x1, (u * u * u + 3 * u * u * t) * y0 + (3 * u * t * t + t * t * t) * y1]);
    }
    return pts;
  };
  for (const d of allume) {
    const tous = (p.liens.get(d) ?? []).sort((a, b) => a.distance - b.distance);
    for (const sens of [-1, 1]) {
      for (const l of tous.filter((x) => x.sens === sens).slice(0, 3)) {
        pinceau(sens < 0 ? lien(l.autre, d) : lien(d, l.autre), 2.2, ton(l.autre), l.autre.k, sens > 0);
        noms.push([l.autre, sens]);
      }
    }
  }
  if (allume.length > 1) pinceau(cours(allume), 9, ton(vu), vu.k + 900);
  const pris = [];
  const ecrire = (s, x, y, { taille = 11, alignement = "left", gras = false, a = 0.9, large = 150 } = {}) => {
    ctx.font = `${gras ? "600 " : ""}${taille}px system-ui`;
    while (s.length > 4 && ctx.measureText(s).width > large) s = `${s.slice(0, -2).trimEnd()}…`;
    const w = ctx.measureText(s).width + 8, gx = alignement === "right" ? x - w : alignement === "center" ? x - w / 2 : x;
    if (pris.some(([px, py, pw]) => Math.abs(py - y) < 13 && gx < px + pw && gx + w > px)) return;
    pris.push([gx, y, w]);
    ctx.textAlign = alignement;
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = voile(papier.length === 7 ? papier : "#16130F", 0.85);
    ctx.strokeText(s, x, y);
    ctx.fillStyle = voile(encre, a);
    ctx.fillText(s, x, y);
  };
  for (const d of allume) {
    ctx.fillStyle = papier;
    ctx.beginPath();
    ctx.arc(X(d), Y(d), 6, 0, TOUR);
    ctx.fill();
    ctx.strokeStyle = ton(d);
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  allume.forEach((d, i) => ecrire(`${d.album.name} · ${d.album.annee}`, X(d), Y(d) + (i % 2 ? 16 : -16), { taille: 11.5, alignement: "center", gras: d === vu, large: 170 }));
  const vus = new Set();
  for (const [q, sens] of noms) {
    if (vus.has(q)) continue;
    vus.add(q);
    ctx.fillStyle = ton(q);
    ctx.beginPath();
    ctx.arc(X(q), Y(q), 3.4, 0, TOUR);
    ctx.fill();
    ecrire(q.album.artist, X(q) + sens * 7, Y(q), { alignement: sens < 0 ? "right" : "left", a: 0.8, large: 130 });
  }
  ctx.font = "italic 20px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillStyle = voile(encre, 0.95);
  ctx.fillText(vu.album.artist, (xDeb + xFin) / 2, yHaut - 16);
}

export { dessinerFleuves };
