// SPDX-License-Identifier: GPL-3.0-or-later
// Le trait : un petit personnage dessiné d'un seul trait continu, qui habite la
// barre de lecture quand rien ne joue, et l'attente d'un démixage. La bande du spectre est vide ; il n'y a
// qu'un trait. De loin en loin le trait se soulève : c'est lui. Il s'étire,
// marche, danse ou trébuche sur une note, puis redevient le trait.
//
// Léger par construction : aucune image, une pose = neuf nombres
// (`bonhomme`), une scène = ces nombres en fonction du temps. La boucle de
// dessin ne tourne que pendant une scène (quelques secondes), jamais au repos,
// jamais fenêtre cachée, jamais sous `prefers-reduced-motion` (le trait reste
// plat), jamais quand un morceau est chargé. Un double-clic sur la bande vide
// le réveille.

const lerp = (a, b, t) => a + (b - a) * t;
const borne = (t) => Math.max(0, Math.min(1, t));
const doux = (t) => { t = borne(t); return t * t * (3 - 2 * t); };
const rebond = (t) => { t = borne(t); return 1 + Math.sin(t * Math.PI) * 0.12 * (1 - t) - (1 - t) ** 3; };
const entre = (t, a, b) => borne((t - a) / (b - a));

/// Le personnage, du sol au sol, en une suite de points. `U` : l'unité (il fait
/// un peu plus de 3 U de haut). `p` : `x`, `h` (0 = trait plat, 1 = debout),
/// `penche`, `tete`, `bras`, `coude`, `pas` (phase de marche), `plie`, `saut`.
function bonhomme(p, U) {
  const P = [];
  const s = Math.sin(p.pas || 0);
  const c = Math.cos(p.pas || 0);
  const saut = (p.saut || 0) * U;
  const hx = p.x;
  const hy = -(1.25 * U * (1 - 0.45 * (p.plie || 0)) + saut);
  const piedA = [p.x - 0.42 * U * s - 0.12 * U, -Math.max(0, -c) * 0.22 * U - saut];
  const piedB = [p.x + 0.42 * U * s + 0.12 * U, -Math.max(0, c) * 0.22 * U - saut];
  const a = p.penche || 0;
  const ep = [hx + 1.15 * U * Math.sin(a), hy - 1.15 * U * Math.cos(a)];
  const at = a + (p.tete || 0);
  const R = 0.36 * U;
  const tc = [ep[0] + (0.2 * U + R) * Math.sin(at), ep[1] - (0.2 * U + R) * Math.cos(at)];
  P.push(piedA);
  P.push([lerp(piedA[0], hx, 0.5) + 0.1 * U * (p.plie || 0) + 0.05 * U, lerp(piedA[1], hy, 0.5)]);
  P.push([hx - 0.06 * U, hy]);
  P.push([lerp(hx, ep[0], 0.5) - 0.13 * U * Math.cos(a), lerp(hy, ep[1], 0.5) - 0.13 * U * Math.sin(a)]);
  P.push([ep[0] - 0.05 * U, ep[1]]);
  // La tête : une boucle, de la nuque à la nuque, avec un nez.
  const bas = Math.atan2(ep[1] - tc[1], ep[0] - tc[0]);
  for (let k = 0; k <= 14; k++) {
    const an = bas + (k / 14) * 2 * Math.PI;
    const nez = Math.exp(-(((an - bas - Math.PI * 1.42) / 0.22) ** 2)) * 0.34 * U;
    P.push([tc[0] + (R + nez) * Math.cos(an), tc[1] + (R + nez) * Math.sin(an)]);
  }
  P.push([ep[0] + 0.05 * U, ep[1] + 0.02 * U]);
  // Le bras : aller et retour, le trait ne se lève pas.
  const b1 = p.bras || 0;
  const b2 = b1 + (p.coude || 0);
  const co = [ep[0] + 0.55 * U * Math.sin(b1), ep[1] + 0.12 * U + 0.55 * U * Math.cos(b1)];
  const ma = [co[0] + 0.55 * U * Math.sin(b2), co[1] + 0.55 * U * Math.cos(b2)];
  P.push(co, ma, [ma[0] + 0.07 * U, ma[1] + 0.05 * U], [co[0] + 0.05 * U, co[1] + 0.06 * U]);
  P.push([lerp(hx, ep[0], 0.45) + 0.2 * U * Math.cos(a), lerp(hy, ep[1], 0.45) + 0.2 * U * Math.sin(a)]);
  P.push([hx + 0.1 * U, hy + 0.02 * U]);
  P.push([lerp(piedB[0], hx, 0.5) + 0.16 * U * (p.plie || 0) + 0.1 * U, lerp(piedB[1], hy, 0.5)]);
  P.push(piedB, [piedB[0] + 0.3 * U, piedB[1]]);
  const g = P[0][0];
  const d = P[P.length - 1][0];
  const milieu = lerp(g, d, 0.5);
  return { g, d, pts: P.map(([x, y]) => [lerp(milieu, x, 0.35 + 0.65 * p.h), y * p.h]) };
}

/// Une note qui pousse du trait : hampe, crochet, tête ronde, retour au sol.
function note(x, n, U) {
  const P = [[x - 0.5 * U, 0], [x - 0.1 * U, 0], [x - 0.1 * U, -1.5 * U], [x + 0.45 * U, -1.15 * U], [x - 0.1 * U, -1.2 * U]];
  for (let k = 0; k <= 10; k++) {
    const an = -Math.PI / 2 + (k / 10) * 2 * Math.PI;
    P.push([x - 0.38 * U + 0.345 * U * Math.cos(an), -0.26 * U + 0.26 * U * Math.sin(an)]);
  }
  P.push([x - 0.1 * U, -0.3 * U], [x - 0.06 * U, 0], [x + 0.5 * U, 0]);
  return { g: x - 0.7 * U, d: x + 0.7 * U, pts: P.map(([px, py]) => [x + (px - x) * 1.4, py * n * 1.4]) };
}

const marche = (t) => ({
  pas: t * 7, bras: Math.sin(t * 7) * 0.7, coude: 0.35, penche: 0.07, saut: Math.abs(Math.sin(t * 7)) * 0.05,
});

/// Les scènes : `dessin(t, L, U)` rend les formes à poser sur le trait (et
/// l'onde du sol s'il y en a une), pour une bande large de `L`.
const SCENES = {
  lever: { duree: 9, dessin(t, L, U) {
    const h = rebond(entre(t, 0.4, 1.8)) * (1 - doux(entre(t, 7.4, 8.8)));
    const etire = doux(entre(t, 2, 2.8)) * (1 - doux(entre(t, 3.6, 4.4)));
    const regard = Math.sin(entre(t, 4.4, 6.8) * Math.PI * 2) * 0.5 * doux(entre(t, 4.4, 4.8));
    return { formes: [bonhomme({
      x: L * 0.5, h, plie: 0.5 * (1 - doux(entre(t, 1, 2))) + 0.9 * doux(entre(t, 7.2, 8.4)),
      bras: lerp(0.15, 2.9, etire), coude: lerp(0.2, 0.1, etire), tete: regard - 0.25 * etire,
      penche: -0.12 * etire, saut: 0.08 * etire, pas: 0.4,
    }, U)] };
  } },
  marcher: { duree: 10, dessin(t, L, U) {
    const h = rebond(entre(t, 0.2, 1.4)) * (1 - doux(entre(t, 8.6, 9.8)));
    const x = lerp(L * 0.15, L * 0.85, entre(t, 1.4, 8.4));
    const va = t > 1.4 && t < 8.4;
    return { formes: [bonhomme({ x, h, ...(va ? marche(t) : { pas: 0.4, bras: 0.15 }) }, U)] };
  } },
  danser: { duree: 10, dessin(t, L, U) {
    const h = rebond(entre(t, 0.2, 1.4)) * (1 - doux(entre(t, 8.8, 9.9)));
    const k = doux(entre(t, 1.6, 2.6)) * (1 - doux(entre(t, 7.8, 8.6)));
    const b = t * Math.PI * 2.1;
    return {
      formes: [bonhomme({
        x: L * 0.5 + Math.sin(b / 2) * U * 0.9 * k, h, penche: Math.sin(b / 2) * 0.28 * k, tete: Math.sin(b) * 0.3 * k,
        bras: lerp(0.2, 2.5 + Math.sin(b) * 0.6, k), coude: lerp(0.3, Math.sin(b * 2) * 0.9, k),
        pas: lerp(0.4, Math.sin(b / 2) * 1.2, k), plie: (0.25 + 0.25 * Math.sin(b * 2)) * k,
        saut: Math.max(0, Math.sin(b)) * 0.3 * k,
      }, U)],
      onde: { ou: L * 0.5, ampleur: 0.7 * k, large: U * 9 },
    };
  } },
  trebucher: { duree: 11, dessin(t, L, U) {
    const xn = L * 0.58;
    const n = rebond(entre(t, 2, 2.8)) * (1 - doux(entre(t, 8.2, 9)));
    const choc = xn - 1.35 * U;
    const h = rebond(entre(t, 0.2, 1.2)) * (1 - doux(entre(t, 9.4, 10.6)));
    const x = t < 4 ? lerp(L * 0.3, choc, entre(t, 1.2, 4)) : choc + doux(entre(t, 4, 4.5)) * 0.25 * U;
    const tombe = doux(entre(t, 4, 4.35)) * (1 - doux(entre(t, 5.3, 6.2)));
    const moulin = Math.sin(t * 26) * tombe;
    const vexe = doux(entre(t, 6.3, 6.8)) * (1 - doux(entre(t, 8, 8.6)));
    const m = t > 1.2 && t < 4 ? marche(t) : { pas: 0.4 };
    return { formes: [bonhomme({
      x, h, ...m, penche: (m.penche || 0) + 0.85 * tombe,
      bras: (m.bras ?? 0.2) + (2.4 + moulin) * tombe + 0.9 * vexe, coude: 0.3 + 0.6 * moulin - 1.5 * vexe,
      tete: -0.3 * tombe + 0.35 * vexe, plie: 0.3 * tombe,
    }, U), note(xn, n, U)] };
  } },
};
// Deux scènes de plus (25 déc., soir) : il tend l'oreille, il s'assoit.
SCENES.ecouter = { duree: 11, dessin(t, L, U) {
  const h = rebond(entre(t, 0.2, 1.4)) * (1 - doux(entre(t, 9.6, 10.8)));
  const am = doux(entre(t, 1.6, 3.2)) * (1 - doux(entre(t, 8.4, 9.4)));
  const o = doux(entre(t, 2.6, 3.6)) * (1 - doux(entre(t, 8.6, 9.4)));
  const bat = Math.abs(Math.sin(t * Math.PI * 1.7)) ** 3 * doux(entre(t, 4.4, 5)) * (1 - doux(entre(t, 8.2, 8.8)));
  const x = L * 0.4;
  return {
    formes: [bonhomme({
      x, h, penche: 0.16 * o, tete: 0.25 * o + 0.22 * bat, bras: lerp(0.2, 2.2, o), coude: lerp(0.3, 1.9, o),
      plie: 0.12 * bat, pas: 0.5,
    }, U)],
    onde: { ou: x + lerp(L * 0.6, U * 6, doux(entre(t, 1.4, 4))), ampleur: am, large: U * 4.5 },
  };
} };
SCENES.asseoir = { duree: 12, dessin(t, L, U) {
  const h = rebond(entre(t, 0.2, 1.4)) * (1 - doux(entre(t, 10.6, 11.8)));
  const assis = doux(entre(t, 2, 3)) * (1 - doux(entre(t, 9.4, 10.4)));
  const reve = doux(entre(t, 4, 5)) * (1 - doux(entre(t, 8.6, 9.2)));
  const balance = Math.sin(t * 2.2) * reve;
  return { formes: [bonhomme({
    x: L * 0.5, h, plie: 0.95 * assis, pas: lerp(0.4, 1.35 + 0.18 * balance, assis),
    penche: -0.1 * assis + 0.05 * balance, tete: -0.35 * reve + 0.12 * balance,
    bras: lerp(0.2, 0.9, assis), coude: lerp(0.3, 0.5, assis),
  }, U)] };
} };
const NOMS = Object.keys(SCENES);

/// Trace le trait d'un bord à l'autre, en passant par les formes.
function tracer(ctx, L, sol, U, t, { formes = [], onde = null } = {}, couleur) {
  const y0 = (x) => {
    if (!onde) return 0;
    const e = Math.exp(-(((x - onde.ou) / onde.large) ** 2));
    return -onde.ampleur * e * (Math.sin(x * 0.12 - t * 5) * 0.6 + Math.sin(x * 0.29 + t * 7.3) * 0.4) * U * 0.5;
  };
  const pts = [];
  let x = -4;
  const avancer = (fin) => { for (; x < fin; x += 4) pts.push([x, sol + y0(x)]); };
  for (const f of [...formes].sort((a, b) => a.g - b.g)) {
    avancer(f.g);
    for (const [px, py] of f.pts) pts.push([px, sol + py + y0(px) * (py === 0 ? 1 : 0.4)]);
    x = f.d + 2;
  }
  avancer(L + 8);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
  }
  ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  ctx.strokeStyle = couleur;
  ctx.lineWidth = 1.25;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();
}

/* ---------------------------------------------------------- un lieu du trait */

const reduit = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/// Installe le trait dans `hote` (un canevas y est ajouté, sans capter les
/// clics). `attente` : [min, max] en secondes entre deux scènes ; `premiere` :
/// délai de la toute première. Rend `reposer(oui)` : le trait n'existe que
/// tant que le lieu est « au repos ».
function creerTrait(hote, { attente = [45, 150], premiere = 6, reveil = true } = {}) {
  const canevas = document.createElement("canvas");
  canevas.className = "trait";
  canevas.setAttribute("aria-hidden", "true");
  canevas.hidden = true;
  hote.appendChild(canevas);
  const ctx = canevas.getContext("2d");
  let auRepos = false;
  let minuteur = 0;
  let image = 0;
  let scene = null; // { nom, debut }
  let rang = 0;

  function peindre() {
    const L = canevas.clientWidth;
    const H = canevas.clientHeight;
    if (!L || !H) return;
    const d = devicePixelRatio || 1;
    if (canevas.width !== Math.round(L * d) || canevas.height !== Math.round(H * d)) {
      canevas.width = Math.round(L * d);
      canevas.height = Math.round(H * d);
    }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, L, H);
    const U = Math.min(26, (H - 7) / 3.9);
    const couleur = getComputedStyle(hote).getPropertyValue("--mut").trim() || "#888";
    let t = 0;
    let quoi = {};
    if (scene) {
      t = (performance.now() - scene.debut) / 1000;
      if (t >= SCENES[scene.nom].duree) {
        scene = null;
        delete canevas.dataset.scene;
        attendre();
      } else {
        quoi = SCENES[scene.nom].dessin(t, L, U);
      }
    }
    tracer(ctx, L, H - 5.5, U, t, quoi, couleur);
    if (scene) image = requestAnimationFrame(peindre);
  }

  function jouer() {
    // Lieu caché (largeur nulle), fenêtre cachée ou mouvement réduit : pas de scène.
    if (!auRepos || scene || reduit() || document.hidden || !canevas.clientWidth) return attendre();
    clearTimeout(minuteur);
    const nom = NOMS[rang++ % NOMS.length];
    scene = { nom, debut: performance.now() };
    canevas.dataset.scene = nom;
    peindre();
  }

  function attendre(tout_debut = false) {
    clearTimeout(minuteur);
    if (!auRepos || reduit()) return;
    const s = tout_debut ? premiere : lerp(attente[0], attente[1], Math.random());
    // Les scènes tournent dans l'ordre : jamais deux fois la même de suite.
    minuteur = setTimeout(jouer, s * 1000);
  }

  if (reveil) hote.addEventListener("dblclick", () => { if (!scene) jouer(); });
  new ResizeObserver(() => { if (auRepos && !scene) peindre(); }).observe(hote);

  return function reposer(oui) {
    if (oui === auRepos) return;
    auRepos = oui;
    canevas.hidden = !oui;
    cancelAnimationFrame(image);
    clearTimeout(minuteur);
    scene = null;
    delete canevas.dataset.scene;
    if (oui) {
      peindre();
      attendre(true);
    }
  };
}

/* ------------------------------------------------------------------ ses lieux */

let transportAuTrait = null;
/// La barre de lecture. À appeler à chaque relevé du lecteur : `repos` vrai
/// quand rien n'est chargé dans le transport.
function suivreTrait(repos) {
  transportAuTrait ??= creerTrait(document.getElementById("wave"));
  transportAuTrait(repos);
}

let separerAuTrait = null;
/// L'attente d'un démixage (Pratiquer, Créer, état « séparer ») : il tient
/// compagnie sous la carte, plus grand et plus souvent.
function suivreTraitSeparer(visible) {
  separerAuTrait ??= creerTrait(document.getElementById("editer-separer"), { attente: [14, 40], premiere: 3 });
  separerAuTrait(visible);
}

export { SCENES, bonhomme, creerTrait, suivreTrait, suivreTraitSeparer };
