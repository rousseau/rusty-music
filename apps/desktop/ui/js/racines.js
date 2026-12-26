// SPDX-License-Identifier: GPL-3.0-or-later
// Les racines : les influences d'un artiste, en arbre qui pousse (25 déc. 2026).
//
// Dans « Autour » (`parcours.js`), les influences Wikidata tenaient en deux
// rangées de pastilles. Elles deviennent un arbre autour de l'artiste en
// cours : vers le bas, ce dont sa musique vient ; vers le haut, ce qu'elle a
// nourri. Les branches poussent une fois, à l'arrivée ; ensuite une goutte
// de sève par branche va lentement de l'aîné vers l'héritier. Les pastilles
// restent celles d'Autour : pleines et cliquables pour les artistes de la
// bibliothèque, en pointillé pour les autres.
//
// **Aucune boucle de dessin.** Les branches sont des tracés SVG, leur pousse
// une animation CSS, la sève un `animateMotion` ; le script ne fait que
// poser les positions, à l'arrivée et quand la largeur change. La sève
// s'arrête hors de vue, et rien ne bouge avec `prefers-reduced-motion`
// (Règle 5, `docs/interface-guidelines.md`).
//
// Hors de la chaîne d'exécution (`main.js`) : ce module déclare.

const SVG = "http://www.w3.org/2000/svg";
const reduit = window.matchMedia("(prefers-reduced-motion: reduce)");

/// Demi-ouverture de l'éventail, en radians, de part et d'autre de la verticale.
const OUVERTURE = 1.02;
/// Largeur comptée par pastille : ce qui borne le nombre de branches par côté.
const PAS = 96;

function svg(nom, attributs = {}) {
  const e = document.createElementNS(SVG, nom);
  for (const [k, v] of Object.entries(attributs)) e.setAttribute(k, String(v));
  return e;
}

/// L'arbre de `nom`. `haut` (a influencé) et `bas` (a été influencé par) sont
/// des listes `{ el, local }` : la pastille déjà faite, et si l'artiste est
/// dans la bibliothèque. Rend l'élément à poser dans la section.
function arbreInfluences(nom, haut, bas) {
  const el = document.createElement("div");
  el.className = "parcours-racines";
  const dessin = svg("svg", { "aria-hidden": "true" });
  const sol = document.createElement("div");
  sol.className = "parcours-racines__sol";
  const coeur = document.createElement("div");
  coeur.className = "parcours-racines__coeur";
  coeur.textContent = nom;
  el.append(dessin, sol, coeur);

  const cotes = [
    { liste: haut, sens: -1, libelle: "a influencé" },
    { liste: bas, sens: 1, libelle: "a été influencé par" },
  ].filter((c) => c.liste.length);
  for (const c of cotes) {
    c.note = document.createElement("span");
    c.note.className = `parcours-autour__sens parcours-racines__sens parcours-racines__sens--${c.sens < 0 ? "haut" : "bas"}`;
    el.appendChild(c.note);
    c.liste.forEach((n) => {
      n.el.classList.add("parcours-racines__noeud");
      el.appendChild(n.el);
    });
  }

  let premiere = true;
  function poser() {
    const L = el.clientWidth;
    if (!L) return;
    const max = Math.max(3, Math.min(12, Math.floor(L / PAS)));
    const hauteur = (c) => (!c ? 30 : Math.min(c.liste.length, max) > 3 ? 190 : 120);
    const hH = hauteur(cotes.find((c) => c.sens < 0));
    const hB = hauteur(cotes.find((c) => c.sens > 0));
    const cx = L / 2;
    const cy = hH;
    const rx = Math.max(80, Math.min(L / 2 - 90, 520));
    el.style.height = `${hH + hB}px`;
    dessin.setAttribute("viewBox", `0 0 ${L} ${hH + hB}`);
    sol.style.top = `${cy}px`;
    coeur.style.left = `${cx}px`;
    coeur.style.top = `${cy}px`;
    dessin.replaceChildren();
    el.classList.toggle("parcours-racines--pousse", premiere && !reduit.matches);

    let rang = 0;
    for (const c of cotes) {
      const m = Math.min(c.liste.length, max);
      const reste = c.liste.length - m;
      c.note.textContent = reste > 0 ? `${c.libelle} · ${m} sur ${c.liste.length}` : c.libelle;
      const ry = (c.sens < 0 ? hH : hB) - 22;
      c.liste.forEach((n, i) => {
        n.el.hidden = i >= m;
        if (i >= m) return;
        // Peu de branches : un éventail étroit, qui monte au lieu de s'étaler.
        const angle = m === 1 ? 0 : (-1 + (2 * i) / (m - 1)) * Math.min(OUVERTURE, 0.36 * (m - 1));
        // Un sur deux plus près du cœur : les pastilles ne se chevauchent pas.
        const loin = m <= 3 || i % 2 === 0;
        const x = cx + Math.sin(angle) * rx * (loin ? 1 : 0.74);
        const y = cy + c.sens * Math.cos(angle) * ry * (loin ? 1 : 0.6);
        const retard = `${(rang++ * 0.07).toFixed(2)}s`;
        n.el.style.left = `${x}px`;
        n.el.style.top = `${y}px`;
        n.el.style.setProperty("--retard", retard);
        const bout = y - c.sens * 14; // le bord de la pastille, côté cœur
        const dy = bout - cy;
        const d = `M${cx} ${cy}C${cx} ${cy + dy * 0.55} ${x - (x - cx) * 0.2} ${bout - dy * 0.5} ${x} ${bout}`;
        const branche = svg("path", {
          d, pathLength: 1,
          class: `parcours-racines__branche${n.local ? "" : " parcours-racines__branche--ailleurs"}`,
        });
        branche.style.setProperty("--retard", retard);
        dessin.appendChild(branche);
        if (reduit.matches) return;
        // La sève : de l'aîné vers l'héritier, donc vers le cœur par en bas.
        const duree = 6 + (i % 4);
        const goutte = svg("circle", { r: 1.8, class: "parcours-racines__seve", opacity: 0 });
        const trajet = svg("animateMotion", {
          path: d, dur: `${duree}s`, begin: `${1.6 - i * 0.9}s`, repeatCount: "indefinite",
          calcMode: "linear", keyTimes: "0;1", keyPoints: c.sens < 0 ? "0;1" : "1;0",
        });
        const eclat = svg("animate", {
          attributeName: "opacity", values: "0;0.9;0", dur: `${duree}s`, begin: `${1.6 - i * 0.9}s`,
          repeatCount: "indefinite",
        });
        goutte.append(trajet, eclat);
        dessin.appendChild(goutte);
      });
    }
    premiere = false;
  }

  // `poser` change la hauteur de l'élément observé : seule une largeur neuve
  // compte, et la pose attend l'image suivante (sinon le navigateur signale
  // une boucle d'observation).
  let largeur = -1;
  new ResizeObserver(() => {
    if (el.clientWidth === largeur) return;
    largeur = el.clientWidth;
    requestAnimationFrame(poser);
  }).observe(el);
  // Hors de vue, la sève s'arrête.
  new IntersectionObserver(([vu]) => {
    if (vu.isIntersecting) dessin.unpauseAnimations();
    else dessin.pauseAnimations();
  }).observe(el);
  return el;
}

export { arbreInfluences };
