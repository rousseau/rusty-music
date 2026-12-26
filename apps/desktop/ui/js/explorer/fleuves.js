// SPDX-License-Identifier: GPL-3.0-or-later
// Explorer → Temps, forme « Fresque » : la grande fresque (26 déc. 2026).
//
// La fresque met le temps de gauche à droite et **le style** de haut en bas :
// une bande par famille musicale, et dans chaque bande les albums rangés par
// leur son. Elle relie les albums d'un même artiste : chaque artiste est un fleuve qui passe par ses albums,
// et dévie quand son style change. Un album survolé allume le fleuve de son
// artiste, avec ses entrées (les albums plus anciens d'autres artistes qui
// sonnaient déjà comme les siens) et ses sorties (ceux qui sonneront ainsi).
// C'est la fresque du Parcours (`js/fresque.js`), à l'échelle de la
// bibliothèque.
//
//  - Les bandes sont celles de la frise, dans le même ordre (`temps.bandes`).
//    Leur épaisseur n'est pas constante : à chaque époque, une famille
//    prend la place de ses albums d'alors. Dans une bande, la hauteur d'un album
//    est son rang sur l'axe du son : la direction où les albums s'étalent le
//    plus sur la carte (centre des morceaux de chaque album). Le nuage est
//    ainsi classé deux fois, par style puis par son.
//  - Le temps n'a pas une largeur constante : une décennie prend d'autant
//    plus de place qu'elle compte d'albums (`TASSE`), sinon les années
//    pleines s'écrasent et les années vides occupent le mur.
//  - Entrées et sorties sont les vrais voisins de son de chaque album de
//    l'artiste allumé (`album_ring`, demandés au survol et gardés) : des
//    parentés de son, pas des influences attestées. Le temps qu'ils
//    arrivent, ou sans empreinte, ce sont les liens de la frise
//    (`temps.arcs` : un seul voisin par album). Plus l'album ressemble, plus
//    le trait est épais.
//  - Trois réglages dans le rail (`temps.fresque`) : le nombre de liens par
//    album, « même famille seulement », et la présence du fond. Les familles
//    isolées dans la légende estompent les autres, comme sur la frise.
//  - Rien ne bouge de soi-même (Règle 5) : le survol allume, c'est tout.
//
// Le zoom, le glisser, le survol et le clic restent ceux de la frise
// (`temps.js`, `nuage.js`) : ce module remplit `temps.puces` et
// `temps.disposition` comme elle. Le zoom ne joue ici que sur le temps.
import { carte, ctx, temps } from "../carte.js";
import { invoke } from "../socle.js";
import { couleursFamilles } from "../familles.js";

const TOUR = 2 * Math.PI;
const cle = (artiste, album) => `${(artiste || "").trim().toLowerCase()}|${(album || "").trim().toLowerCase()}`;
const bruit = (x, k) => Math.sin(x * 1.7 + k * 12.9) * 0.6 + Math.sin(x * 4.3 + k * 7.1) * 0.4;

/// `#RRGGBB` avec l'opacité `a`.
function voile(hex, a) {
  const n = parseInt((hex || "#9A9284").replace("#", ""), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/// Les voisins de son d'un album, demandés une fois : id → liste, ou
/// `null` pendant la demande, ou `false` sans empreinte.
const voisins = new Map();
let redessiner = () => {};
/// `nuage.js` donne de quoi redessiner quand des voisins arrivent.
function surVoisins(f) {
  redessiner = f;
}
function demanderVoisins(id) {
  if (voisins.has(id)) return;
  voisins.set(id, null);
  invoke("album_ring", { albumId: String(id), k: 14 })
    .then((v) => voisins.set(id, (v?.voisins ?? []).map((q) => ({ id: q.id, avant: !!q.avant, distance: q.distance ?? 1 }))))
    .catch(() => voisins.set(id, false))
    .finally(() => redessiner());
}

let plan = null; // { de, points, albums, parArtiste, liens, bandes, u }

/// Part de la largeur donnée au nombre d'albums plutôt qu'au calendrier.
const TASSE = 0.7;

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
  // Une bande par famille, dans l'ordre de la frise ; ce qui n'a pas de
  // famille connue va dans une dernière bande. La hauteur suit le nombre
  // d'albums, avec un plancher pour qu'une petite famille reste lisible.
  const rang = (a) => {
    const i = a.album.famille == null ? undefined : temps.posFamille.get(a.album.famille);
    return i === undefined ? temps.bandes.length : i;
  };
  const groupes = new Map();
  for (const a of albums) {
    const i = rang(a);
    if (!groupes.has(i)) groupes.set(i, []);
    groupes.get(i).push(a);
  }
  const ordre = [...groupes.keys()].sort((a, b) => a - b);
  // L'épaisseur d'une bande suit le temps : à chaque année, la part des
  // albums de la famille autour de cette année (lissée sur quelques années),
  // avec un plancher pour qu'une famille ne disparaisse jamais.
  const minA = temps.minAnnee, nA = Math.max(1, temps.maxAnnee + 1 - minA);
  const LISSE = 4;
  const bords = []; // bords[j][i] : bas de la j-ième bande à l'année minA + i
  {
    const parts = ordre.map((i) => {
      const brut = new Float64Array(nA + 1), lisse = new Float64Array(nA + 1);
      for (const a of groupes.get(i)) brut[Math.min(nA, Math.max(0, a.album.annee - minA))]++;
      for (let x = 0; x <= nA; x++) {
        let t = 0;
        for (let d = -3 * LISSE; d <= 3 * LISSE; d++) {
          if (x + d >= 0 && x + d <= nA) t += brut[x + d] * Math.exp(-(d * d) / (2 * LISSE * LISSE));
        }
        lisse[x] = t;
      }
      return lisse;
    });
    for (let j = 0; j < ordre.length; j++) bords.push(new Float64Array(nA + 1));
    for (let x = 0; x <= nA; x++) {
      let somme = 0;
      for (const l of parts) somme += l[x];
      const plancher = Math.max(somme, 1e-6) * 0.03;
      const total = somme + plancher * parts.length;
      let haut = 0;
      parts.forEach((l, j) => {
        haut += (l[x] + plancher) / total;
        bords[j][x] = haut;
      });
    }
  }
  const bord = (j, t) => {
    if (j < 0) return 0;
    const x = Math.min(nA, Math.max(0, t - minA)), i = Math.min(nA - 1, Math.floor(x)), f = x - i;
    return bords[j][i] + (bords[j][i + 1] - bords[j][i]) * f;
  };
  const bandes = ordre.map((i, j) => {
    // Dans la bande : le rang de son, entre 0 et 1.
    const l = groupes.get(i).sort((a, b) => a.s - b.s);
    l.forEach((a, n) => { a.bande = j; a.dans = 0.12 + 0.76 * (l.length > 1 ? n / (l.length - 1) : 0.5); });
    return { famille: i < temps.bandes.length ? temps.bandes[i] : null, n: l.length };
  });
  // Le temps tassé : part du calendrier, part du nombre d'albums déjà sortis.
  const cumul = new Float64Array(nA + 1);
  for (const a of albums) cumul[Math.min(nA, Math.max(0, a.album.annee - minA)) + 1 > nA ? nA : a.album.annee - minA + 1]++;
  for (let i = 1; i <= nA; i++) cumul[i] += cumul[i - 1];
  const u = (t) => {
    const x = Math.min(nA, Math.max(0, t - minA)), i = Math.min(nA - 1, Math.floor(x)), f = x - i;
    const dense = (cumul[i] + (cumul[i + 1] - cumul[i]) * f) / (cumul[nA] || 1);
    return (1 - TASSE) * (x / nA) + TASSE * dense;
  };
  for (const a of albums) {
    // La même année, les albums se décalent un peu : ils ne s'empilent pas.
    let h = 0;
    for (const ch of String(a.album.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    a.t = a.album.annee + ((h % 997) / 997) * 0.86;
    a.k = h % 1000;
    a.s = bord(a.bande - 1, a.t) + (bord(a.bande, a.t) - bord(a.bande - 1, a.t)) * a.dans;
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
  plan = { de: temps.albums, points: carte.points.length, albums, parArtiste, liens, bandes, u, bord, parId };
  return plan;
}

/// Un coup de pinceau le long de `pts` : des poils. Seul un trait large a
/// des poils secs : sur un trait fin, les trous se liraient comme un pointillé.
function pinceau(pts, large, ton, k, tirets = false) {
  const poils = Math.max(2, Math.round(large / 2.2));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash(tirets ? [4, 6] : []);
  for (let p = 0; p < poils; p++) {
    const o = (p / (poils - 1) - 0.5) * large, sec = large > 5 && bruit(p * 3.1, k) > 0.45;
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
  const xDeb = 20, xFin = r.width - 30, yHaut = 34, yBas = r.height - 70, hauteur = Math.max(1, yBas - yHaut);
  const minA = temps.minAnnee, nAnnees = Math.max(1, temps.maxAnnee + 1 - minA);
  const xPasBase = (xFin - xDeb) / nAnnees, xPas = xPasBase * temps.vue.k;
  const total = nAnnees * xPas, dispo = xFin - xDeb;
  temps.vue.dx = total <= dispo ? (dispo - total) / 2 : Math.min(0, Math.max(dispo - total, temps.vue.dx));
  temps.vue.dy = 0; // le son ne zoome pas : il reste d'un bord à l'autre
  temps.disposition = { xDeb, xFin, xPasBase, n: nAnnees + 1, yHaut, hauteur };
  const brutPapier = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const fondPapier = /^#[0-9a-f]{6}$/i.test(brutPapier) ? brutPapier : "#16130F";
  const XT = (t) => xDeb + p.u(t) * total + temps.vue.dx;
  const X = (a) => XT(a.t), Y = (a) => yHaut + a.s * hauteur;
  const serre = temps.vue.k > 2.4; // assez zoomé pour épaissir

  // Les bandes de familles : un filet entre deux, le nom à gauche.
  const nomsFamilles = new Map(carte.familles.map(([c, nom]) => [c, nom]));
  ctx.textBaseline = "middle";
  const teinteDe = (b) => (b.famille != null && b.famille >= 0 ? teintes[b.famille % teintes.length] : encre);
  // Rien ne déborde des marges.
  ctx.save();
  ctx.beginPath();
  ctx.rect(xDeb - 6, 0, xFin - xDeb + 40, r.height);
  ctx.clip();
  // Le ruban de chaque famille, d'un bord à l'autre du temps.
  p.bandes.forEach((b, i) => {
    ctx.beginPath();
    for (let an = minA; an <= temps.maxAnnee + 1; an++) ctx.lineTo(XT(an), yHaut + p.bord(i - 1, an) * hauteur);
    for (let an = temps.maxAnnee + 1; an >= minA; an--) ctx.lineTo(XT(an), yHaut + p.bord(i, an) * hauteur);
    ctx.closePath();
    ctx.fillStyle = voile(teinteDe(b), i % 2 ? 0.06 : 0.1);
    ctx.fill();
  });
  // Les années.
  // Le pas des années suit la place : les décennies d'abord, puis les
  // années en 5, puis chaque année, tant qu'une étiquette ne touche pas une autre.
  ctx.font = "11px system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const ecrites = [];
  const annees = [];
  for (const pas of temps.vue.k >= 3 ? [10, 5, 1] : [10, 5]) {
    for (let an = Math.ceil(minA / pas) * pas; an <= temps.maxAnnee + 1; an += pas) {
      const x = XT(an);
      if (x < xDeb + 12 || x > xFin + 2 || ecrites.some((e) => Math.abs(e - x) < 38)) continue;
      ecrites.push(x);
      annees.push(an);
    }
  }
  for (const an of annees) {
    const x = XT(an);
    ctx.strokeStyle = voile(encre, an % 10 ? 0.05 : 0.11);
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
  const reglages = temps.fresque, isole = (a) => carte.isolees.size > 0 && !carte.isolees.has(a.album.famille);
  const fond = (allume ? 0.3 : 1) * reglages.fond;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const l of p.parArtiste.values()) {
    if (l.length < 2 || l === allume) continue;
    const x0 = X(l[0]), x1 = X(l.at(-1));
    if (x1 < xDeb - 20 || x0 > xFin + 20) continue;
    ctx.strokeStyle = voile(ton(l[0]), (serre ? 0.5 : 0.28) * fond * (isole(l[0]) ? 0.25 : 1));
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
    ctx.fillStyle = voile(ton(a), (serre ? 0.9 : 0.62) * Math.max(fond, allume ? 0.12 : 0.3) * (isole(a) ? 0.25 : 1));
    ctx.beginPath();
    ctx.arc(x, y, serre ? 3.2 : 1.9, 0, TOUR);
    ctx.fill();
  }
  // Le nom de chaque famille, écrit dans sa bande, là où elle est la plus
  // épaisse parmi les années visibles.
  const nomsPoses = [];
  p.bandes.forEach((b, i) => {
    const nom = b.famille == null ? "Sans famille" : nomsFamilles.get(b.famille) || `Famille ${b.famille + 1}`;
    // Les années visibles, de la plus épaisse à la plus mince : la première
    // où le nom tient en entier sans en toucher un autre.
    const essais = [];
    for (let an = minA; an <= temps.maxAnnee; an++) {
      const e = (p.bord(i, an + 0.5) - p.bord(i - 1, an + 0.5)) * hauteur;
      if (e >= 13) essais.push([an + 0.5, e]);
    }
    essais.sort((a, c) => c[1] - a[1]);
    let mieux = null, epais = 0, y = 0, large = 0;
    for (const [an, e] of essais) {
      ctx.font = `italic ${e > 60 ? 17 : 13}px Georgia, serif`;
      const w = ctx.measureText(nom).width, x = XT(an);
      const yy = yHaut + (p.bord(i - 1, an) + 0.07 * (p.bord(i, an) - p.bord(i - 1, an))) * hauteur + 8;
      if (x - w / 2 < xDeb + 6 || x + w / 2 > xFin - 6) continue;
      if (nomsPoses.some(([px, py, pw]) => Math.abs(py - yy) < 18 && Math.abs(px - x) < (pw + w) / 2 + 10)) continue;
      [mieux, epais, y, large] = [an, e, yy, w];
      break;
    }
    if (mieux == null) return;
    nomsPoses.push([XT(mieux), y, large]);
    ctx.font = `italic ${epais > 60 ? 17 : 13}px Georgia, serif`;
    ctx.textAlign = "center";
    ctx.lineWidth = 3;
    ctx.strokeStyle = voile(fondPapier, 0.7);
    ctx.strokeText(nom, XT(mieux), y);
    ctx.fillStyle = voile(teinteDe(b), allume ? 0.5 : 0.95);
    ctx.fillText(nom, XT(mieux), y);
  });
  ctx.fillStyle = voile(encre, 0.5);
  ctx.textAlign = "left";
  ctx.font = "10.5px system-ui";
  // La légende : ce que dit le mur, puis, un artiste allumé, ce que disent ses traits.
  ctx.fillText(allume
    ? "trait large : ses albums, d'année en année · plein : sonnait déjà ainsi · pointillé : sonnera ainsi · plus épais : plus proche"
    : "une bande par famille · dans la bande, les albums rangés par leur son · survoler un album pour suivre son artiste", xDeb, yHaut - 18);
  if (!allume) {
    ctx.restore();
    return;
  }

  // Le fleuve allumé : ses entrées (trait plein), ses sorties (pointillé).
  // Un voile de papier d'abord, pour qu'il se détache du fond.
  ctx.fillStyle = voile(fondPapier, 0.35);
  ctx.fillRect(xDeb - 6, yHaut - 4, xFin - xDeb + 40, hauteur + 8);
  const papier = fondPapier;
  const noms = [];
  const lien = (a, b) => {
    const x0 = X(a), y0 = Y(a), x1 = X(b), y1 = Y(b), dx = x1 - x0, pts = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, u = 1 - t;
      pts.push([u * u * u * x0 + 3 * u * u * t * (x0 + dx * 0.5) + 3 * u * t * t * (x1 - dx * 0.5) + t * t * t * x1, (u * u * u + 3 * u * u * t) * y0 + (3 * u * t * t + t * t * t) * y1]);
    }
    return pts;
  };
  // Les liens de chaque album : ses vrais voisins de son s'ils sont arrivés,
  // sinon ceux de la frise. Les plus proches d'abord, et les plus épais.
  const parId = p.parId, moi = (vu.album.artist || "").trim().toLowerCase();
  for (const d of allume.slice(0, 24)) {
    demanderVoisins(d.album.id);
    const recus = voisins.get(d.album.id);
    const tous = (recus
      ? recus.map((q) => ({ autre: parId.get(q.id), sens: q.avant ? -1 : 1, distance: q.distance })).filter((q) => q.autre && (q.autre.album.artist || "").trim().toLowerCase() !== moi)
      : p.liens.get(d) ?? []).filter((q) => !reglages.memeFamille || q.autre.album.famille === d.album.famille)
      .sort((a, b) => a.distance - b.distance);
    for (const sens of [-1, 1]) {
      tous.filter((x) => x.sens === sens).slice(0, reglages.liens).forEach((l, rang) => {
        const large = 3.6 - rang * (2.4 / Math.max(1, reglages.liens - 1 || 1));
        pinceau(sens < 0 ? lien(l.autre, d) : lien(d, l.autre), Math.max(1.2, large), ton(l.autre), l.autre.k, sens > 0);
        noms.push([l.autre, sens]);
      });
    }
  }
  if (allume.length > 1) pinceau(cours(allume), 9, ton(vu), vu.k + 900);
  const pris = [];
  const ecrire = (s, x, y, { taille = 11, alignement = "left", gras = false, a = 0.9, large = 150 } = {}) => {
    ctx.font = `${gras ? "600 " : ""}${taille}px system-ui`;
    while (s.length > 4 && ctx.measureText(s).width > large) s = `${s.slice(0, -2).trimEnd()}…`;
    const w = ctx.measureText(s).width + 8;
    // Près d'un bord, le nom se retourne ou se recale : jamais coupé.
    if (alignement === "left" && x + w > xFin + 26) [alignement, x] = ["right", x - 14];
    else if (alignement === "right" && x - w < xDeb) [alignement, x] = ["left", x + 14];
    else if (alignement === "center") x = Math.max(xDeb + w / 2, Math.min(xFin + 26 - w / 2, x));
    const gx = alignement === "right" ? x - w : alignement === "center" ? x - w / 2 : x;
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
  // Son nom, à droite au-dessus du mur, hors de la légende.
  ctx.font = "italic 20px Georgia, serif";
  ctx.textAlign = "right";
  ctx.fillStyle = voile(encre, 0.95);
  ctx.fillText(vu.album.artist, xFin - 250, yHaut - 16);
  ctx.restore();
}

export { dessinerFleuves, surVoisins };
