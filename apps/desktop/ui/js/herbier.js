// SPDX-License-Identifier: GPL-3.0-or-later
// L'herbier : un artiste dessiné en fleur, un pétale par album. Les pétales
// tournent avec les années (le plus ancien en haut, puis dans le sens des
// aiguilles) et s'allongent avec le nombre de morceaux. Image fixe, en SVG :
// seule l'éclosion bouge, une fois, en CSS (`.herbier__petale`), et pas du
// tout sous `prefers-reduced-motion`.

const NS = "http://www.w3.org/2000/svg";
const R_MIN = 15;
const R_MAX = 44;

function noeud(nom, attrs) {
  const el = document.createElementNS(NS, nom);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/// Les albums d'un artiste, rangés pour la fleur : par année, les sans-année à
/// la fin, l'ordre alphabétique pour départager.
function rangerAlbums(albums) {
  return [...albums].sort((a, b) =>
    (a.year ?? 9999) - (b.year ?? 9999) || (a.name || "").localeCompare(b.name || "", "fr"));
}

/// La fleur d'un artiste. `albums` : ses lignes de la commande `albums`
/// (`name`, `year`, `tracks`) ; `teinte` : celle de son nom (0 à 359). Un seul
/// album donne un bouton droit sur sa tige, comme une tulipe.
function fleurArtiste(albums, teinte) {
  const svg = noeud("svg", { viewBox: "-50 -50 100 100", class: "herbier", "aria-hidden": "true" });
  const rangs = rangerAlbums(albums);
  const n = rangs.length;
  if (n === 0) return svg;
  const max = Math.max(...rangs.map((a) => a.tracks || 1), 12);
  svg.appendChild(noeud("path", { d: "M0 6 C -3 22, 4 34, 0 50", class: "herbier__tige" }));
  // Au-delà d'un tour serré, les pétales se chevauchent : on les affine.
  const large = Math.max(2.2, Math.min(9, (2 * Math.PI * 22) / n / 1.6));
  rangs.forEach((a, i) => {
    const r = R_MIN + (R_MAX - R_MIN) * Math.sqrt((a.tracks || 1) / max);
    const angle = n === 1 ? 0 : (360 * i) / n;
    // Les années éclaircissent : le premier album sombre, le dernier clair.
    const clair = n === 1 ? 58 : 40 + (30 * i) / (n - 1);
    const p = noeud("path", {
      d: `M0 0 C ${large} ${-r * 0.35}, ${large * 0.9} ${-r * 0.8}, 0 ${-r} C ${-large * 0.9} ${-r * 0.8}, ${-large} ${-r * 0.35}, 0 0 Z`,
      transform: `rotate(${angle.toFixed(1)})`,
      class: "herbier__petale",
      fill: `hsl(${teinte} 46% ${clair.toFixed(0)}%)`,
    });
    p.style.setProperty("--rang", i);
    const titre = noeud("title", {});
    titre.textContent = `${a.name}${a.year ? ` · ${a.year}` : ""} · ${a.tracks} morceau${a.tracks > 1 ? "x" : ""}`;
    p.appendChild(titre);
    svg.appendChild(p);
  });
  svg.appendChild(noeud("circle", { r: 3.2, class: "herbier__coeur" }));
  return svg;
}

export { fleurArtiste, rangerAlbums };
