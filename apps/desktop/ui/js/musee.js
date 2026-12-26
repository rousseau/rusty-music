// SPDX-License-Identifier: GPL-3.0-or-later
// Le petit musée : un artiste dessiné en créature. Sa famille musicale donne
// l'espèce (six, `ESPECES`) et la couleur ; chaque album ajoute un piquant, un
// filament, une feuille, une patte ou une plume ; une longue carrière fait un
// grand spécimen ; les débuts d'avant 1975 portent des lunettes. Le hasard est
// tiré du nom : la même créature à chaque visite.
//
// SVG fixe. Ce qui bouge, en CSS (`.musee`) : un clignement d'yeux, un petit
// saut au survol ; et les pupilles suivent le pointeur (`suivreRegards`). Rien
// de tout cela sous `prefers-reduced-motion`.

const NS = "http://www.w3.org/2000/svg";
const ALBUMS_MAX = 14;
const NOMS_ESPECES = ["hérisson", "méduse", "pousse", "bête à pattes", "échassier", "fantôme"];
const APPENDICES = ["piquant", "filament", "feuille", "patte", "plume", "feston"];

function graine(s) {
  let h = 2166136261;
  for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/// Un tirage reproductible (mulberry32) semé par le nom.
function hasard(s) {
  let a = graine(s);
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (v) => v.toFixed(1);

/// Un contour souple fermé : une ellipse cabossée.
function galet(cx, cy, rx, ry, R, force = 0.08) {
  const N = 12;
  const ph = [R() * 6.28, R() * 6.28, R() * 6.28];
  const am = [R() * force, R() * force * 0.7, R() * force * 0.5];
  const pts = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const k = 1 + am[0] * Math.sin(2 * a + ph[0]) + am[1] * Math.sin(3 * a + ph[1]) + am[2] * Math.sin(5 * a + ph[2]);
    pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  let d = `M${n(pts[0][0])} ${n(pts[0][1])}`;
  for (let i = 0; i < N; i++) {
    const p0 = pts[(i + N - 1) % N], p1 = pts[i], p2 = pts[(i + 1) % N], p3 = pts[(i + 2) % N];
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return `${d}Z`;
}

/// Le visage : un à trois yeux, une bouche (sauf `bec`), parfois des joues,
/// et des lunettes pour les anciens.
function visage(x, y, R, c, taille = 1, bec = false) {
  const nb = R() < 0.16 ? 1 : R() < 0.14 ? 3 : 2;
  const r = (nb === 1 ? 7.5 : nb === 3 ? 4.4 : 5.4) * taille;
  const ec = (nb === 3 ? 10.5 : 13) * taille;
  let yeux = "", lunettes = "";
  for (let i = 0; i < nb; i++) {
    const ex = x + (i - (nb - 1) / 2) * ec;
    const ey = y + (nb === 3 && i === 1 ? -3.5 : 0);
    yeux += `<circle class="musee__oeil" cx="${n(ex)}" cy="${n(ey)}" r="${n(r)}"/><circle class="musee__pupille" cx="${n(ex)}" cy="${n(ey)}" r="${n(r * 0.44)}" data-r="${n(r * 0.42)}"/>`;
    if (c.ancien) lunettes += `<circle class="musee__ligne" cx="${n(ex)}" cy="${n(ey)}" r="${n(r + 2.2)}"/>`;
  }
  if (lunettes && nb > 1) lunettes += `<path class="musee__ligne" d="M${n(x - ec / 2 + r + 2.2)} ${n(y)}h${n(ec - 2 * r - 4.4)}"/>`;
  const by = y + r + 5 * taille;
  const t = R();
  let bouche = "";
  if (bec) bouche = "";
  else if (t < 0.4) bouche = `<path class="musee__ligne" d="M${n(x - 5)} ${n(by)}q5 5 10 0"/>`;
  else if (t < 0.6) bouche = `<ellipse class="musee__gosier" cx="${n(x)}" cy="${n(by + 1)}" rx="2.6" ry="3.2"/>`;
  else if (t < 0.8) bouche = `<path class="musee__ligne" d="M${n(x - 6)} ${n(by)}h12"/><path class="musee__dent" d="M${n(x - 4)} ${n(by)}l2 3.6l2 -3.6zM${n(x + 1)} ${n(by)}l2 3.6l2 -3.6z"/>`;
  else bouche = `<path class="musee__ligne" d="M${n(x - 4)} ${n(by + 1)}q2 -2.5 4 0t4 0"/>`;
  const joues = !bec && R() < 0.5
    ? `<circle class="musee__joue" cx="${n(x - ec / 2 - r - 2)}" cy="${n(by - 1)}" r="3"/><circle class="musee__joue" cx="${n(x + ec / 2 + r + 2)}" cy="${n(by - 1)}" r="3"/>`
    : "";
  return `${joues}<g class="musee__yeux">${yeux}</g>${lunettes}${bouche}`;
}

const ombre = (rx) => `<ellipse class="musee__ombre" cx="60" cy="123" rx="${n(rx)}" ry="3.2"/>`;

/// Les six espèces. Chacune reçoit le tirage `R`, le nombre d'appendices `k`
/// et la créature `c` ; elle rend le dessin, dans un repère 120 × 130, pieds
/// sur la ligne y = 122.
const ESPECES = [
  function herisson(R, k, c) {
    const cy = 92, rx = 27 + R() * 6, ry = 22 + R() * 5;
    let p = "";
    for (let i = 0; i < k; i++) {
      const u = k === 1 ? 0.5 : i / (k - 1), an = Math.PI * (1.08 + 0.84 * u), L = 11 + R() * 9, w = 0.13;
      const b = (q) => `${n(60 + Math.cos(q) * rx * 0.9)} ${n(cy + Math.sin(q) * ry * 0.9)}`;
      p += `<path class="musee__ombree" d="M${b(an - w)}L${n(60 + Math.cos(an) * (rx + L))} ${n(cy + Math.sin(an) * (ry + L))}L${b(an + w)}Z"/>`;
    }
    return `${ombre(rx)}<g class="musee__saut">${p}
      <path class="musee__ligne" d="M48 ${n(cy + ry - 3)}v8h-4M72 ${n(cy + ry - 3)}v8h4"/>
      <path class="musee__corps" d="${galet(60, cy, rx, ry, R)}"/><ellipse class="musee__ventre" cx="60" cy="${n(cy + 9)}" rx="${n(rx * 0.55)}" ry="${n(ry * 0.42)}"/>
      ${visage(60, cy - 4, R, c)}</g>`;
  },
  function meduse(R, k, c) {
    const rx = 26 + R() * 6, top = 34 + R() * 6, by = 70;
    let p = "", feston = "";
    for (let i = 0; i < k; i++) {
      const x = 60 - rx + 5 + (2 * rx - 10) * (k === 1 ? 0.5 : i / (k - 1)), L = 26 + R() * 22, s = R() < 0.5 ? 1 : -1;
      p += `<path class="musee__brin" d="M${n(x)} ${by - 2}q${5 * s} ${n(L / 4)} 0 ${n(L / 2)}t0 ${n(L / 2)}"/>`;
    }
    const pas = (2 * rx) / 5;
    for (let i = 0; i < 5; i++) feston += `q${n(-pas / 2)} 6 ${n(-pas)} 0`;
    return `${ombre(rx * 0.7)}<g class="musee__saut">${p}
      <path class="musee__corps" d="M${n(60 - rx)} ${by}C${n(60 - rx)} ${n(top - 8)} ${n(60 + rx)} ${n(top - 8)} ${n(60 + rx)} ${by}${feston}Z"/>
      ${visage(60, 56, R, c, 0.92)}</g>`;
  },
  function pousse(R, k, c) {
    const hx = 60 + (R() - 0.5) * 14, hy = 40 + R() * 6, co = (R() - 0.5) * 30;
    const pt = (u) => { const v = 1 - u; return [v * v * 60 + 2 * v * u * (60 + co) + u * u * hx, v * v * 121 + 2 * v * u * 84 + u * u * (hy + 14)]; };
    let p = "";
    for (let i = 0; i < k; i++) {
      const u = 0.12 + 0.7 * (k === 1 ? 0.5 : i / (k - 1)), [x, y] = pt(u), s = i % 2 ? 1 : -1, L = 15 + R() * 7 - u * 5;
      p += `<path class="musee__ombree" d="M${n(x)} ${n(y)}q${n(s * L * 0.5)} ${n(-L * 0.75)} ${n(s * L)} ${n(-L * 0.3)}q${n(-s * L * 0.4)} ${n(L * 0.65)} ${n(-s * L)} ${n(L * 0.3)}Z"/>`;
    }
    const houppe = R() < 0.6
      ? `<path class="musee__ligne" d="M${n(hx)} ${n(hy - 17)}q-2 -7 -7 -9M${n(hx)} ${n(hy - 17)}q1 -8 6 -10"/>`
      : `<circle class="musee__ombree" cx="${n(hx + 3)}" cy="${n(hy - 19)}" r="3.4"/>`;
    return `${ombre(16)}<path class="musee__ombree" d="M50 122q10 -7 20 0z"/><g class="musee__saut">
      <path class="musee__tige" d="M60 121Q${n(60 + co)} 84 ${n(hx)} ${n(hy + 14)}"/>${p}${houppe}
      <path class="musee__corps" d="${galet(hx, hy, 18, 17, R, 0.06)}"/>${visage(hx, hy - 3, R, c, 0.86)}</g>`;
  },
  function pattes(R, k, c) {
    const cy = 86 - Math.min(k, 12) * 0.4, rx = 26 + k * 1.1, ry = 17 + R() * 5;
    let p = "";
    for (let i = 0; i < k; i++) {
      const u = k === 1 ? 0.5 : i / (k - 1), x = 60 - rx * 0.82 + rx * 1.64 * u, pied = (u < 0.5 ? -1 : 1) * 3.5, g = i % 2 ? 2.5 : 0;
      p += `<path class="musee__ligne" d="M${n(x)} ${n(cy + ry * 0.7)}L${n(x + pied * 0.4)} ${n(121 - g)}h${n(pied)}"/>`;
    }
    return `${ombre(rx)}<g class="musee__saut">${p}
      <path class="musee__ligne" d="M52 ${n(cy - ry + 2)}q-3 -12 -10 -13M68 ${n(cy - ry + 2)}q3 -12 10 -13"/>
      <circle class="musee__ombree" cx="42" cy="${n(cy - ry - 11)}" r="2.6"/><circle class="musee__ombree" cx="78" cy="${n(cy - ry - 11)}" r="2.6"/>
      <path class="musee__corps" d="${galet(60, cy, rx, ry, R, 0.05)}"/><ellipse class="musee__ventre" cx="60" cy="${n(cy + 7)}" rx="${n(rx * 0.6)}" ry="${n(ry * 0.4)}"/>
      ${visage(60, cy - 4, R, c, 0.95)}</g>`;
  },
  function echassier(R, k, c) {
    const s = R() < 0.5 ? 1 : -1, bx = 60 - s * 6, by = 88, hx = 60 + s * (10 + R() * 8), hy = 34 + R() * 8;
    let p = "";
    for (let i = 0; i < k; i++) {
      const u = k === 1 ? 0.5 : i / (k - 1), an = ((-70 + 100 * u) * Math.PI) / 180, L = 20 + R() * 9;
      const ax = bx - s * 12, tx = bx - s * (14 + Math.cos(an) * L), ty = by - 2 + Math.sin(an) * L;
      p += `<path class="musee__ombree" d="M${n(ax)} ${by - 3}Q${n((ax + tx) / 2)} ${n((by + ty) / 2 - 7)} ${n(tx)} ${n(ty)}Q${n((ax + tx) / 2)} ${n((by + ty) / 2 + 5)} ${n(ax)} ${by + 3}Z"/>`;
    }
    const cou = `M${n(bx + s * 10)} ${by - 10}C${n(bx + s * 26)} ${by - 30} ${n(hx - s * 16)} ${n(hy + 26)} ${n(hx)} ${n(hy + 8)}`;
    return `${ombre(18)}<g class="musee__saut">${p}
      <path class="musee__ligne" d="M${n(bx - 4)} ${by + 14}V121h${5 * s}M${n(bx + 5)} ${by + 14}V121h${5 * s}"/>
      <path class="musee__cou" d="${cou}"/><path class="musee__cou musee__cou--chair" d="${cou}"/>
      <path class="musee__corps" d="${galet(bx, by, 19, 16, R, 0.05)}"/><ellipse class="musee__ventre" cx="${n(bx)}" cy="${by + 6}" rx="10" ry="6"/>
      <path class="musee__bec" d="M${n(hx + s * 11)} ${n(hy + 1)}l${14 * s} 4l${-14 * s} 4z"/>
      <circle class="musee__corps" cx="${n(hx)}" cy="${n(hy)}" r="13.5"/>
      <path class="musee__ligne" d="M${n(hx - 2)} ${n(hy - 13)}q-1 -7 -6 -8M${n(hx + 1)} ${n(hy - 13.5)}q2 -7 7 -7"/>
      ${visage(hx, hy - 1, R, c, 0.7, true)}</g>`;
  },
  function fantome(R, k, c) {
    const rx = 24 + R() * 5, top = 30 + R() * 8, by = 110, f = Math.max(3, k), pas = (2 * rx) / f;
    let feston = "";
    for (let i = 0; i < f; i++) feston += `q${n(-pas / 2)} ${i % 2 ? 7 : -7} ${n(-pas)} 0`;
    return `${ombre(rx * 0.8)}<g class="musee__saut">
      <path class="musee__corps" d="M${n(60 - rx)} ${by}C${n(60 - rx - 2)} ${n(top - 12)} ${n(60 + rx + 2)} ${n(top - 12)} ${n(60 + rx)} ${by}${feston}Z"/>
      <path class="musee__ligne" d="M${n(60 - rx + 1)} 78q-9 2 -10 -6M${n(60 + rx - 1)} 78q9 2 10 -6"/>
      <ellipse class="musee__ventre" cx="60" cy="92" rx="${n(rx * 0.5)}" ry="10"/>
      ${visage(60, top + 22, R, c)}</g>`;
  },
];

/// Ce que le dessin lit d'un artiste. `albums` : ses lignes de la commande
/// `albums` (`year`) ; `famille` : son numéro de famille, ou `null` (l'espèce
/// vient alors du nom).
function lireArtiste(nom, albums, famille) {
  const annees = albums.map((a) => a.year).filter((y) => y > 0);
  const debut = annees.length ? Math.min(...annees) : null;
  const fin = annees.length ? Math.max(...annees) : null;
  const espece = (famille != null && famille >= 0 ? famille : graine(nom || "")) % ESPECES.length;
  return {
    espece,
    appendices: Math.max(1, Math.min(albums.length, ALBUMS_MAX)),
    debut,
    fin,
    ancien: debut != null && debut < 1975,
    // Une longue carrière (quarante ans et plus) fait un grand spécimen.
    echelle: 0.84 + 0.16 * Math.min(1, ((fin ?? 0) - (debut ?? 0)) / 40),
  };
}

/// La créature d'un artiste. `couleur` : celle de sa famille (CSS), ou `null`
/// pour la teinte de son nom, `teinte` (0 à 359).
function creatureArtiste(nom, albums, { famille = null, couleur = null, teinte = 220 } = {}) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "8 18 104 110");
  svg.setAttribute("class", "musee");
  svg.setAttribute("role", "img");
  if (albums.length === 0) return svg;
  const c = lireArtiste(nom, albums, famille);
  const R = hasard(nom || "");
  svg.dataset.espece = NOMS_ESPECES[c.espece];
  svg.dataset.appendices = String(c.appendices);
  svg.style.setProperty("--chair", couleur ?? `hsl(${teinte} 42% 62%)`);
  svg.style.setProperty("--cligne", `${n(3.5 + R() * 4)}s`);
  svg.style.setProperty("--retard", `${n(-R() * 6)}s`);
  // Que des nombres dans ce balisage : aucun texte de la bibliothèque n'y entre.
  svg.innerHTML = `<g transform="translate(60 122) scale(${c.echelle.toFixed(2)}) translate(-60 -122)">${ESPECES[c.espece](R, c.appendices, c)}</g>`;
  const titre = document.createElementNS(NS, "title");
  const app = APPENDICES[c.espece];
  const pluriel = c.appendices > 1 ? "s" : "";
  titre.textContent = `${nom} · ${NOMS_ESPECES[c.espece]} à ${c.appendices} ${app}${pluriel}`
    + `${c.debut ? ` · ${c.debut === c.fin ? c.debut : `${c.debut}–${c.fin}`}` : ""}${c.ancien ? " · porte des lunettes" : ""}`;
  svg.prepend(titre);
  return svg;
}

/// Les pupilles des créatures de `racine` suivent le pointeur. Une écoute, un
/// calcul par image au plus ; rien sous `prefers-reduced-motion`.
function suivreRegards(racine) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let attente = false;
  racine.addEventListener("pointermove", (e) => {
    if (attente) return;
    attente = true;
    requestAnimationFrame(() => {
      attente = false;
      for (const p of racine.querySelectorAll(".musee__pupille")) {
        const o = p.previousElementSibling.getBoundingClientRect();
        const dx = e.clientX - (o.left + o.width / 2), dy = e.clientY - (o.top + o.height / 2);
        const d = Math.hypot(dx, dy) || 1, r = Number(p.dataset.r) * Math.min(1, d / 60);
        p.setAttribute("transform", `translate(${n((dx / d) * r)} ${n((dy / d) * r)})`);
      }
    });
  }, { passive: true });
}

export { creatureArtiste, lireArtiste, suivreRegards };
