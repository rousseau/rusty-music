// SPDX-License-Identifier: GPL-3.0-or-later
// L'atelier (26 déc. 2026) : la vue « Dedans » peint une toile avec le morceau.
//
// Les ambiances dessinées d'avance (jardin, ville, abysses…) paraissaient
// synthétiques. Ici rien n'est dessiné d'avance : chaque geste vient de la
// musique, et la toile se construit du début à la tête de lecture.
//  - l'énergie presse ou retient la main ;
//  - un temps fort (attaque du grave) pose un grand geste : un pot qui change,
//    un pan de pâte, une vague, un cube, un arbre ;
//  - une attaque pose un petit geste : une éclaboussure, une touche, un signe ;
//  - un passage qui change, ou qui revient, change le climat de la toile.
// Neuf manières (`MANIERES`), d'après des façons de peindre et non d'après des
// œuvres : coulures, lavis, signes, couteau, croquis, écume, impression,
// construction, silhouettes.
//
// Le hasard est semé par le morceau : la même toile revient à chaque écoute, et
// un saut en arrière la repeint depuis le début, en accéléré. Tout vient de
// `forme_lecture` (énergie, clarté, attaques, passages) : rien n'écoute le son.
import { borne, entre } from "./plantes.js";

const TOUR = 2 * Math.PI;
const PAS_S = 1 / 30; // le pas de la peinture, fixe : la toile ne dépend pas de l'écran
const RATTRAPAGE = 320; // pas au plus par image : dix secondes de musique

// La toile en cours : posée par `creerPeintre` avant chaque geste.
let ctx = null, W = 0, H = 0, M = 0, hasard = 1;
/// De combien la main tremble, de 0 à 1 : le timbre du morceau (`portrait.js`).
let tremble = 0;

function r() {
  hasard |= 0;
  hasard = (hasard + 0x6D2B79F5) | 0;
  let t = Math.imul(hasard ^ (hasard >>> 15), 1 | hasard);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const rr = (a, b) => a + (b - a) * r();
const tire = (l) => l[(r() * l.length) | 0];
/// Un hasard à part, rejouable, pour ce qui se redessine sans toucher à la
/// suite du morceau (`construction`).
function hasardLocal(g) {
  return () => {
    g = (g + 0x6D2B79F5) | 0;
    let t = Math.imul(g ^ (g >>> 15), 1 | g);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = () => (r() + r() + r() - 1.5) / 1.5;
const bruit = (x, k = 0) => (Math.sin(x * 1.3 + k * 7.1) + Math.sin(x * 2.9 + k * 3.3 + 1.7) * 0.6 + Math.sin(x * 6.7 + k * 1.9 + 4.2) * 0.3) / 1.9;
const hsl = (c, a = 1, dl = 0, ds = 0, dh = 0) => `hsla(${c[0] + dh} ${borne(c[1] + ds, 0, 100)}% ${borne(c[2] + dl, 0, 100)}% / ${a})`;

/// La phrase de « Dedans » est en haut à gauche : les grands gestes l'évitent.
const phrase = (x, y) => x < W * 0.38 && y < H * 0.42;
/// Un point tiré par `f`, hors de la phrase si quelques essais y suffisent.
function ailleurs(f) {
  let p = f();
  for (let i = 0; i < 6 && phrase(p[0], p[1]); i++) p = f();
  return p;
}

/// Le grain de la toile ou du papier.
function grain(force, sombre) {
  const n = (W * H) / 30;
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = r() < sombre ? `rgba(40,30,20,${force * r()})` : `rgba(255,250,240,${force * r()})`;
    ctx.fillRect(r() * W, r() * H, rr(0.6, 2.2), rr(0.6, 2.2));
  }
}

function fond(o) {
  ctx.fillStyle = o.fond;
  ctx.fillRect(0, 0, W, H);
}

/// Une tache ronde, un peu cabossée.
function tache(x, y, ray, c) {
  ctx.fillStyle = c;
  ctx.beginPath();
  const n = 22, a = r() * TOUR, b = r() * TOUR;
  for (let i = 0; i <= n; i++) {
    const an = (i / n) * TOUR, q = ray * (1 + (0.16 + 0.14 * tremble) * Math.sin(2 * an + a) + (0.1 + 0.12 * tremble) * Math.sin(5 * an + b));
    ctx[i ? "lineTo" : "moveTo"](x + Math.cos(an) * q, y + Math.sin(an) * q);
  }
  ctx.fill();
}

/// Un trait ; un timbre bruité le fait dévier un peu.
function trait(x0, y0, x1, y1) {
  const t = tremble * M * 0.0035;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  if (t > 0) ctx.lineTo(x1 + gauss() * t, y1 + gauss() * t);
  else ctx.lineTo(x1, y1);
  ctx.stroke();
}

/// L'abscisse du temps, pour les manières qui se lisent de gauche à droite :
/// la même que celle du jardin, pour que le clic vise juste.
const abscisse = (p) => W * (0.03 + 0.94 * p);

// Chaque manière : `palettes` (une par morceau, tirée de sa graine), `debut(o)`
// qui prépare la toile, `geste(o, s, dt)` qui peint un pas. `o` : `fond` (la
// couleur de l'ambiance), `pal`, `duree` (du morceau : les grands gestes sont
// comptés, pour qu'un long morceau ne noie pas sa toile) et `e`, l'état de la
// manière. `s` : voir
// `ecoute`.
const MANIERES = {
  // La main ne touche pas la toile : elle court, verse, éclabousse.
  coulures: {
    palettes: [
      [[30, 12, 9], [40, 30, 93], [34, 62, 46], [12, 60, 38], [205, 26, 36]],
      [[18, 20, 10], [40, 25, 94], [16, 70, 40], [44, 70, 56], [180, 25, 30]],
      [[230, 25, 14], [40, 30, 94], [200, 45, 42], [28, 78, 50], [350, 50, 44]],
    ],
    debut(o) {
      fond(o);
      grain(0.09, 0.55);
      const [x, y] = ailleurs(() => [W * rr(0.3, 0.7), H * rr(0.3, 0.7)]);
      o.e = { m: { x, y, a: r() * TOUR, pot: 0 }, f: { x: W / 2, y: H / 2, a: r() * TOUR }, k: r() * 100 };
    },
    geste(o, s, dt) {
      const { m, f, k } = o.e, pots = o.pal;
      if (s.fort > 0 || s.neuf) {
        // Temps fort : la main se lève et change de pot. Un passage qui revient reprend le sien.
        m.pot = s.neuf ? s.passage.famille % pots.length : (m.pot + 1 + ((r() * (pots.length - 1)) | 0)) % pots.length;
        if (r() < 0.4) {
          [m.x, m.y] = ailleurs(() => [W * rr(0.08, 0.92), H * rr(0.1, 0.9)]);
          m.a = r() * TOUR;
        }
        const c = hsl(pots[m.pot], 0.95, gauss() * 4);
        if (s.fort > 0.7) tache(m.x, m.y, M * (0.006 + 0.012 * s.fort * r()), c);
        for (let i = 0; i < 3 + s.fort * 7; i++) {
          const d = M * (0.02 + r() * r() * 0.12 * s.fort), an = r() * TOUR;
          tache(m.x + Math.cos(an) * d, m.y + Math.sin(an) * d, M * (0.001 + r() * r() * 0.006), c);
        }
      }
      // La coulée : rapide et mince quand le morceau pousse, lente et grasse quand il se pose.
      const v = M * (0.12 + s.energie * 1.5), px = m.x, py = m.y;
      m.a += (bruit(s.t * 0.8, k) * 3.2 + bruit(s.t * 3.1, k + 5) * 2.4 * s.energie) * dt;
      const loin = Math.hypot((W / 2 - m.x) / W, (H / 2 - m.y) / H) > 0.43;
      if (loin || phrase(m.x, m.y)) m.a += Math.sin(Math.atan2(H * 0.6 - m.y, W * 0.6 - m.x) - m.a) * 4 * dt;
      m.x += Math.cos(m.a) * v * dt;
      m.y += Math.sin(m.a) * v * dt;
      ctx.strokeStyle = hsl(pots[m.pot], 0.96);
      ctx.lineCap = "round";
      ctx.lineWidth = borne((M * 0.0075) / (0.25 + s.energie * 1.6) * (0.6 + s.grave * 0.9) * (1 + gauss() * 0.18), M * 0.0012, M * 0.02);
      trait(px, py, m.x, m.y);
      if (r() < dt * 1.4 * (1 - s.energie)) tache(m.x, m.y, ctx.lineWidth * rr(0.9, 1.7), ctx.strokeStyle);
      if (s.attaque > 0) {
        // L'éclaboussure part dans le sens du geste.
        const c = hsl(pots[m.pot], 0.95);
        for (let i = 0; i < 3 + s.attaque * 16; i++) {
          const d = M * (0.012 + r() * r() * 0.16 * s.attaque), an = m.a + gauss() * 0.7;
          tache(m.x + Math.cos(an) * d, m.y + Math.sin(an) * d, M * (0.0008 + r() * r() * r() * 0.009), c);
        }
      }
      if (s.aigu > 0.12) {
        // Les aigus tirent des fils.
        const fx = f.x, fy = f.y, fv = M * (0.5 + s.aigu * 2.2);
        f.a += (bruit(s.t * 2.3, k + 9) * 7 + gauss() * 2) * dt;
        if (Math.hypot((W / 2 - f.x) / W, (H / 2 - f.y) / H) > 0.46 || phrase(f.x, f.y)) f.a += Math.sin(Math.atan2(H * 0.6 - f.y, W * 0.6 - f.x) - f.a) * 6 * dt;
        f.x += Math.cos(f.a) * fv * dt;
        f.y += Math.sin(f.a) * fv * dt;
        ctx.strokeStyle = hsl(pots[1], 0.8);
        ctx.lineWidth = M * 0.0011 * (1 + s.aigu * 1.5);
        trait(fx, fy, f.x, f.y);
      }
    },
  },

  // De l'eau, puis de la couleur : des taches qui fusent, une ligne d'encre.
  lavis: {
    palettes: [
      { encre: [220, 25, 18], tons: [[205, 45, 62], [190, 30, 70], [230, 30, 55], [30, 50, 72]] },
      { encre: [150, 30, 16], tons: [[95, 40, 58], [50, 70, 64], [15, 60, 66], [165, 30, 52]] },
      { encre: [270, 25, 18], tons: [[340, 45, 66], [20, 70, 66], [265, 30, 58], [215, 40, 55]] },
    ],
    debut(o) {
      fond(o);
      grain(0.07, 0.7);
      o.e = { y: H * 0.5, px: null, py: 0, k: r() * 100 };
    },
    fuse(x, y, ray, c, force) {
      ctx.globalCompositeOperation = "multiply";
      const lobes = [r() * TOUR, r() * TOUR, r() * TOUR], n = 40;
      for (let q = 0; q < 9; q++) {
        const d0 = ray * (0.35 + (0.75 * q) / 8), ox = gauss() * ray * 0.08, oy = gauss() * ray * 0.08;
        ctx.fillStyle = hsl(c, 0.012 + 0.014 * force, gauss() * 5);
        ctx.beginPath();
        for (let i = 0; i <= n; i++) {
          const an = (i / n) * TOUR;
          const d = d0 * (1 + 0.22 * Math.sin(2 * an + lobes[0]) + 0.13 * Math.sin(3 * an + lobes[1]) + 0.08 * Math.sin(7 * an + lobes[2]) + gauss() * 0.03);
          ctx[i ? "lineTo" : "moveTo"](x + ox + Math.cos(an) * d, y + oy + Math.sin(an) * d * 0.82);
        }
        ctx.fill();
        if (q === 8) {
          ctx.strokeStyle = hsl(c, 0.1, -12);
          ctx.lineWidth = M * 0.0012;
          ctx.stroke();
        }
      }
      for (let i = 0; i < ray * 0.5; i++) {
        const an = r() * TOUR, d = ray * Math.sqrt(r());
        ctx.fillStyle = hsl(c, 0.1, -20);
        ctx.fillRect(x + Math.cos(an) * d, y + Math.sin(an) * d * 0.82, 1.2, 1.2);
      }
      ctx.globalCompositeOperation = "source-over";
    },
    geste(o, s, dt) {
      const e = o.e, a = o.pal, x = abscisse(s.p), cible = H * (0.72 - 0.5 * s.hauteur);
      e.y += (cible - e.y) * Math.min(1, dt * 0.9);
      // Un passage qui revient reprend son ton.
      const ton = () => (r() < 0.6 ? a.tons[s.passage.famille % a.tons.length] : tire(a.tons));
      if (s.fort > 0 && r() < 0.5) {
        const [bx, by] = ailleurs(() => [x + gauss() * W * 0.08, H * rr(0.25, 0.88)]);
        this.fuse(bx, by, M * (0.07 + 0.13 * s.fort), ton(), 0.3 + s.energie * 0.5);
      }
      if (s.attaque > 0) {
        const [bx, by] = ailleurs(() => [x + gauss() * W * 0.07, e.y + gauss() * H * 0.12]);
        this.fuse(bx, by, M * (0.025 + 0.09 * s.attaque), ton(), s.attaque);
      }
      const y = e.y + bruit(s.t * 0.9, e.k) * H * 0.02;
      if (e.px != null && x > e.px && s.energie > 0.06) {
        ctx.strokeStyle = hsl(a.encre, 0.82);
        ctx.lineCap = "round";
        ctx.lineWidth = M * (0.0009 + 0.006 * s.medium * s.medium) * (1 + gauss() * 0.15);
        trait(e.px, e.py, x, y);
      }
      e.px = x;
      e.py = y;
      if (s.aigu > 0.15 && r() < s.aigu * dt * 40) {
        ctx.fillStyle = hsl(a.encre, 0.7);
        ctx.beginPath();
        ctx.arc(x + gauss() * W * 0.04, y - H * rr(0.02, 0.3) * s.aigu * 2, M * rr(0.0006, 0.0028), 0, TOUR);
        ctx.fill();
      }
    },
  },

  // Une ligne traverse la toile avec le morceau ; des astres et des signes s'y accrochent.
  signes: {
    palettes: [
      { encre: [0, 0, 8], tons: [[8, 78, 52], [222, 68, 44], [46, 92, 56], [150, 40, 36]] },
      { encre: [20, 30, 10], tons: [[14, 72, 42], [40, 80, 50], [200, 38, 36], [330, 40, 50]] },
      { encre: [230, 30, 12], tons: [[200, 70, 46], [46, 92, 56], [8, 78, 52], [280, 30, 50]] },
    ],
    debut(o) {
      fond(o);
      grain(0.08, 0.5);
      o.e = { y: H * 0.55, px: null, py: 0, k: r() * 100 };
    },
    geste(o, s, dt) {
      const e = o.e, a = o.pal, x = abscisse(s.p), cible = H * (0.78 - 0.56 * s.hauteur);
      e.y += (cible - e.y) * Math.min(1, dt * 0.8);
      const y = e.y + bruit(s.t * 0.7, e.k) * H * 0.03;
      if (s.neuf && s.passage.i > 0) {
        // Un passage commence : une grande forme, de la couleur de sa famille.
        const c = a.tons[s.passage.famille % a.tons.length], R = M * rr(0.14, 0.26), g = r();
        ctx.globalCompositeOperation = "multiply";
        ctx.fillStyle = hsl(c, 0.72);
        ctx.beginPath();
        if (g < 0.4) ctx.arc(x, H * rr(0.5, 0.75), R, r() * TOUR, r() * TOUR + 3.6);
        else if (g < 0.7) {
          ctx.moveTo(x - R, H * 0.9);
          ctx.lineTo(x + R * rr(0.2, 1), H * 0.9);
          ctx.lineTo(x + gauss() * R * 0.5, H * rr(0.45, 0.6));
        } else ctx.rect(x - R * 0.3, H * rr(0.45, 0.55), R * rr(0.5, 0.9), H * rr(0.25, 0.4));
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
      }
      ctx.strokeStyle = hsl(a.encre);
      ctx.fillStyle = hsl(a.encre);
      ctx.lineCap = "round";
      if (e.px != null && x > e.px) {
        ctx.lineWidth = M * (0.0014 + 0.004 * s.grave);
        trait(e.px, e.py, x, y);
      }
      e.px = x;
      e.py = y;
      if (s.fort > 0 && s.t - (e.astre ?? -99) > o.duree / 70 && r() < 0.4 + s.fort * 0.4) {
        // Un astre, tenu à la ligne par un fil.
        e.astre = s.t;
        const R = M * (0.008 + 0.05 * s.fort * r() * r() * 1.6);
        const [cx, cy] = ailleurs(() => [x + gauss() * W * 0.012, borne(y + (r() < 0.5 ? -1 : 1) * H * rr(0.08, 0.3), R + 6, H - R - 6)]);
        ctx.lineWidth = M * 0.0012;
        trait(x, y, cx, cy);
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, TOUR);
        ctx.fillStyle = hsl(tire(a.tons));
        if (r() < 0.75) ctx.fill();
        else {
          ctx.lineWidth = M * 0.004;
          ctx.stroke();
        }
        if (r() < 0.3) {
          ctx.fillStyle = hsl(a.encre);
          ctx.beginPath();
          ctx.arc(cx, cy, R * 0.25, 0, TOUR);
          ctx.fill();
        }
      } else if (s.attaque > 0 && r() < 0.45) {
        // Un petit signe.
        const t = M * (0.008 + 0.02 * s.attaque), sx = x + gauss() * W * 0.01, sy = y - H * rr(0.03, 0.16) * (r() < 0.8 ? 1 : -1), g = r();
        if (phrase(sx, sy)) return;
        ctx.lineWidth = M * 0.0016;
        ctx.beginPath();
        if (g < 0.3) {
          for (let i = 0; i < 3; i++) {
            const an = i * 1.047 + r();
            ctx.moveTo(sx - Math.cos(an) * t, sy - Math.sin(an) * t);
            ctx.lineTo(sx + Math.cos(an) * t, sy + Math.sin(an) * t);
          }
          ctx.stroke();
        } else if (g < 0.55) {
          ctx.arc(sx, sy, t, r() * TOUR, r() * TOUR + 2.6);
          ctx.stroke();
        } else if (g < 0.8) {
          ctx.moveTo(sx - t, sy);
          ctx.quadraticCurveTo(sx - t / 2, sy - t, sx, sy);
          ctx.quadraticCurveTo(sx + t / 2, sy + t, sx + t, sy);
          ctx.stroke();
        } else {
          ctx.arc(sx, sy, t * 0.32, 0, TOUR);
          ctx.fill();
        }
      }
    },
  },

  // De la pâte posée au couteau : la terre en pans, le ciel en touches.
  couteau: {
    palettes: [
      { ciel: [205, 22, 72], sol: [215, 30, 30], pans: [[210, 34, 34], [200, 26, 50], [38, 30, 78], [24, 18, 22], [190, 24, 62]], vif: [8, 80, 52], clairs: [[40, 40, 92], [200, 30, 84], [46, 60, 80]] },
      { ciel: [44, 60, 78], sol: [18, 50, 40], pans: [[18, 62, 46], [34, 70, 56], [8, 50, 30], [48, 60, 70], [150, 22, 34]], vif: [212, 70, 44], clairs: [[46, 80, 88], [30, 70, 80], [0, 0, 97]] },
      { ciel: [20, 44, 78], sol: [262, 26, 24], pans: [[255, 28, 30], [280, 22, 40], [228, 30, 36], [20, 44, 44], [340, 24, 52]], vif: [28, 92, 56], clairs: [[30, 70, 86], [340, 50, 84], [44, 80, 84]] },
    ],
    pan(x, y, w, h, c, rot) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      const n = Math.max(3, (h / (M * 0.012)) | 0), e = h / n;
      for (let i = 0; i < n; i++) {
        ctx.fillStyle = hsl(c, 0.97, gauss() * 4.5, gauss() * 6);
        const g = gauss() * w * 0.035, d = gauss() * w * 0.035;
        ctx.fillRect(-w / 2 + g, -h / 2 + i * e - 0.5, w - g + d, e + 1);
      }
      ctx.fillStyle = "rgba(0,0,0,.16)";
      ctx.fillRect(-w / 2, h / 2 - 1.5, w, 2);
      ctx.fillStyle = "rgba(255,255,255,.14)";
      ctx.fillRect(-w / 2, -h / 2, w, 1.5);
      ctx.restore();
    },
    debut(o) {
      const a = o.pal, hz = H * rr(0.5, 0.64);
      o.e = { hz };
      ctx.fillStyle = hsl(a.ciel);
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = hsl(a.sol);
      ctx.fillRect(0, hz, W, H);
      for (let i = 0; i < 26; i++) this.pan(W * r(), hz * r() * 0.98, W * rr(0.25, 0.5), hz * rr(0.12, 0.3), [a.ciel[0] + gauss() * 5, a.ciel[1], a.ciel[2] + gauss() * 5], gauss() * 0.02);
      for (let i = 0; i < 18; i++) this.pan(W * r(), hz + (H - hz) * (0.1 + r()), W * rr(0.3, 0.6), (H - hz) * rr(0.2, 0.4), [a.sol[0] + gauss() * 5, a.sol[1], a.sol[2] + gauss() * 4], gauss() * 0.015);
    },
    geste(o, s) {
      const a = o.pal, { hz } = o.e;
      if (s.fort > 0) {
        // Un pan de terre ; plus le morceau avance, plus on bâtit haut.
        const vif = s.energie > 0.45 && r() < 0.07, w = W * rr(0.05, 0.13) * (0.6 + s.fort), h = H * rr(0.03, 0.1) * (0.6 + s.fort);
        const haut = hz - H * 0.2 * s.p * r(), y = haut + (H * 0.96 - haut) * r();
        const c = vif ? a.vif : r() < 0.6 ? a.pans[s.passage.famille % a.pans.length] : tire(a.pans);
        this.pan(W * rr(0.04, 0.96), y, w, h, c, gauss() * 0.05);
      } else if (s.attaque > 0) {
        // Une touche dans le ciel.
        const t = M * (0.012 + 0.04 * s.attaque);
        const [x, y] = ailleurs(() => [W * rr(0.05, 0.95), hz * (1 - s.hauteur * 0.9) * rr(0.6, 1.05)]);
        if (!phrase(x, y)) this.pan(x, y, t * rr(1, 2.6), t * rr(0.5, 0.9), tire(a.clairs), gauss() * 0.12);
      }
    },
  },

  // Une page de carnet : des études à la sanguine, hachurées, annotées.
  croquis: {
    palettes: [
      { trait: [14, 58, 32], fin: [22, 40, 26] },
      { trait: [28, 36, 24], fin: [30, 30, 20] },
      { trait: [8, 50, 28], fin: [215, 22, 26] },
    ],
    /// Une étude : un tourbillon, ou un nœud à `lobes` boucles, loin des précédentes.
    etude(faites) {
      let ou = null, mieux = -1;
      for (let i = 0; i < 8; i++) {
        const c = ailleurs(() => [W * rr(0.1, 0.9), H * rr(0.14, 0.86)]);
        const d = Math.min(1e9, ...faites.map((f) => Math.hypot(f[0] - c[0], f[1] - c[1])));
        if (d > mieux) [ou, mieux] = [c, d];
      }
      faites.push(ou);
      return { x: ou[0], y: ou[1], a: r() * TOUR, ray: M * 0.006, sens: r() < 0.5 ? 1 : -1, max: M * rr(0.07, 0.17), px: null, py: 0, plat: rr(0.7, 1), lobes: tire([0, 0, 3, 5, 7]), creux: rr(0.18, 0.34) };
    },
    debut(o) {
      fond(o);
      grain(0.1, 0.75);
      // Les taches du temps sur le papier.
      ctx.globalCompositeOperation = "multiply";
      for (let i = 0; i < 7; i++) tache(W * r(), H * r(), M * rr(0.08, 0.3), "rgba(150,110,60,.05)");
      ctx.globalCompositeOperation = "source-over";
      o.e = { faites: [] };
      o.e.u = this.etude(o.e.faites);
    },
    geste(o, s, dt) {
      const e = o.e, a = o.pal;
      ctx.lineCap = "round";
      if (s.neuf && s.passage.i > 0) {
        // Un passage commence : quelques lignes d'écriture, à côté.
        const [x, y] = ailleurs(() => [W * rr(0.08, 0.7), H * rr(0.12, 0.9)]);
        ctx.strokeStyle = hsl(a.fin, 0.6);
        ctx.lineWidth = M * 0.0011;
        for (let l = 0; l < 3 + ((r() * 3) | 0); l++) {
          ctx.beginPath();
          let px = x, py = y + l * M * 0.018;
          ctx.moveTo(px, py);
          const long = W * rr(0.08, 0.2);
          while (px < x + long) {
            px += M * rr(0.003, 0.009);
            ctx.lineTo(px, py + gauss() * M * 0.005);
            if (r() < 0.14) {
              px += M * 0.008;
              ctx.moveTo(px, py);
            }
          }
          ctx.stroke();
        }
      }
      if (s.fort > 0 && s.t - (e.figure ?? -99) > o.duree / 14) {
        // Un temps fort, de loin en loin : une figure de géométrie, cercle, polygone, rayons.
        e.figure = s.t;
        const [x, y] = ailleurs(() => [W * rr(0.1, 0.9), H * rr(0.15, 0.85)]);
        const R = M * (0.03 + 0.07 * s.fort * r()), n = 3 + ((r() * 5) | 0), a0 = r() * TOUR;
        ctx.strokeStyle = hsl(a.fin, 0.5);
        ctx.lineWidth = M * 0.001;
        ctx.beginPath();
        ctx.arc(x, y, R, 0, TOUR);
        ctx.stroke();
        ctx.beginPath();
        for (let i = 0; i <= n; i++) ctx[i ? "lineTo" : "moveTo"](x + Math.cos(a0 + (i / n) * TOUR) * R, y + Math.sin(a0 + (i / n) * TOUR) * R);
        for (let i = 0; i < n; i++) {
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(a0 + (i / n) * TOUR) * R * 1.12, y + Math.sin(a0 + (i / n) * TOUR) * R * 1.12);
        }
        ctx.stroke();
        if (e.u.ray > e.u.max * 0.6) e.u = this.etude(e.faites);
      }
      // L'étude en cours : un tourbillon qui se déroule, plus vite quand le morceau pousse.
      // Une vingtaine d'études par morceau : le tourbillon s'ouvre à cette allure.
      const u = e.u, v = 0.5 + s.energie * 5, ouvre = (u.max * 20) / Math.max(40, o.duree);
      u.a += u.sens * v * dt;
      u.ray += ouvre * dt * (0.4 + 1.2 * s.energie);
      const q = u.ray * (1 + 0.1 * bruit(s.t * 2, u.max) + (u.lobes ? u.creux * Math.sin(u.lobes * u.a) : 0));
      const x = u.x + Math.cos(u.a) * q, y = u.y + Math.sin(u.a) * q * u.plat;
      if (u.px != null) {
        ctx.strokeStyle = hsl(a.trait, 0.78);
        ctx.lineWidth = M * (0.0011 + 0.0016 * s.medium) * (1 + gauss() * 0.2);
        trait(u.px, u.py, x + gauss() * M * 0.0012, y + gauss() * M * 0.0012);
      }
      u.px = x;
      u.py = y;
      if (r() < dt * 26 * (0.15 + s.energie)) {
        // Les hachures, toutes du même biais : la main ne change pas.
        const l = M * rr(0.008, 0.026), hx = x + gauss() * M * 0.006, hy = y + gauss() * M * 0.006;
        ctx.strokeStyle = hsl(a.trait, 0.36);
        ctx.lineWidth = M * 0.0009;
        trait(hx - l * 0.5, hy - l * 0.42, hx + l * 0.5, hy + l * 0.42);
      }
      if (s.attaque > 0 && r() < 0.25) {
        // Une attaque : un arc de compas autour de l'étude.
        const R = u.ray + M * rr(0.01, 0.06), a0 = r() * TOUR;
        ctx.strokeStyle = hsl(a.fin, 0.45);
        ctx.lineWidth = M * 0.0009;
        ctx.beginPath();
        ctx.arc(u.x, u.y, R, a0, a0 + rr(0.3, 1.4) * (0.5 + s.attaque));
        ctx.stroke();
      }
      if (u.ray > u.max) e.u = this.etude(e.faites);
    },
  },

  // Une estampe de mer : des vagues à griffes d'écume, du fond vers le devant.
  ecume: {
    palettes: [
      { mer: [215, 62, 26], clair: [205, 38, 56], blanc: [44, 40, 95], trait: [220, 50, 14], nuage: [18, 34, 76] },
      { mer: [190, 50, 24], clair: [180, 30, 54], blanc: [50, 40, 95], trait: [200, 50, 12], nuage: [36, 40, 74] },
      { mer: [232, 44, 28], clair: [218, 30, 58], blanc: [40, 30, 96], trait: [236, 44, 14], nuage: [350, 28, 78] },
    ],
    debut(o) {
      const a = o.pal, hz = H * rr(0.4, 0.48), sens = r() < 0.5 ? 1 : -1;
      o.e = { hz, sens, crete: null };
      fond(o);
      // Un bandeau de nuage, la mer, une montagne au loin.
      const d = ctx.createLinearGradient(0, 0, 0, hz);
      d.addColorStop(0, hsl(a.nuage, 0.85));
      d.addColorStop(0.5, hsl(a.nuage, 0));
      ctx.fillStyle = d;
      ctx.fillRect(0, 0, W, hz);
      const mx = W * (sens > 0 ? rr(0.6, 0.8) : rr(0.5, 0.7)), mh = H * 0.11, ml = W * 0.1;
      ctx.fillStyle = hsl(a.mer, 0.85, 14);
      ctx.beginPath();
      ctx.moveTo(mx - ml, hz);
      ctx.quadraticCurveTo(mx - ml * 0.3, hz - mh * 0.5, mx, hz - mh);
      ctx.quadraticCurveTo(mx + ml * 0.3, hz - mh * 0.5, mx + ml, hz);
      ctx.fill();
      ctx.fillStyle = hsl(a.blanc);
      ctx.beginPath();
      ctx.moveTo(mx - ml * 0.2, hz - mh * 0.68);
      ctx.quadraticCurveTo(mx - ml * 0.08, hz - mh * 0.9, mx, hz - mh);
      ctx.quadraticCurveTo(mx + ml * 0.08, hz - mh * 0.9, mx + ml * 0.2, hz - mh * 0.68);
      ctx.lineTo(mx + ml * 0.08, hz - mh * 0.76);
      ctx.lineTo(mx, hz - mh * 0.64);
      ctx.lineTo(mx - ml * 0.1, hz - mh * 0.76);
      ctx.fill();
      ctx.fillStyle = hsl(a.clair);
      ctx.fillRect(0, hz, W, H - hz);
      grain(0.07, 0.6);
    },
    vague(a, x, y, t, d) {
      ctx.lineJoin = "round";
      ctx.fillStyle = hsl(a.mer, 1, gauss() * 3);
      ctx.strokeStyle = hsl(a.trait);
      ctx.lineWidth = M * 0.0022;
      ctx.beginPath();
      ctx.moveTo(x - 1.9 * t * d, y + 0.5 * t);
      ctx.quadraticCurveTo(x - 0.9 * t * d, y + 0.25 * t, x - 0.25 * t * d, y - 0.7 * t);
      ctx.quadraticCurveTo(x + 0.15 * t * d, y - 1.3 * t, x + 0.95 * t * d, y - 0.8 * t);
      ctx.quadraticCurveTo(x + 0.45 * t * d, y - 0.82 * t, x + 0.28 * t * d, y - 0.35 * t);
      ctx.quadraticCurveTo(x + 0.5 * t * d, y + 0.25 * t, x + 1.7 * t * d, y + 0.5 * t);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Les rayures du dos de la vague.
      ctx.strokeStyle = hsl(a.clair, 0.9);
      ctx.lineWidth = M * 0.0016;
      for (let i = 1; i <= 3; i++) {
        const q = i / 4;
        ctx.beginPath();
        ctx.moveTo(x - (1.7 - q * 0.5) * t * d, y + 0.45 * t);
        ctx.quadraticCurveTo(x - (0.8 - q * 0.3) * t * d, y + (0.25 - q * 0.2) * t, x - (0.2 - q * 0.25) * t * d, y - (0.62 - q * 0.5) * t);
        ctx.stroke();
      }
      // L'écume : des boules sur la crête, des griffes au bout.
      ctx.fillStyle = hsl(a.blanc);
      ctx.strokeStyle = hsl(a.trait);
      ctx.lineWidth = M * 0.0014;
      const n = 9 + ((r() * 4) | 0);
      for (let i = 0; i <= n; i++) {
        const u = i / n, v = 1 - u;
        const cx = v * v * (x - 0.25 * t * d) + 2 * v * u * (x + 0.15 * t * d) + u * u * (x + 0.95 * t * d);
        const cy = v * v * (y - 0.7 * t) + 2 * v * u * (y - 1.3 * t) + u * u * (y - 0.8 * t);
        ctx.beginPath();
        ctx.arc(cx, cy - t * 0.02, t * rr(0.05, 0.09), 0, TOUR);
        ctx.fill();
        ctx.stroke();
      }
      for (let i = 0; i < 4; i++) {
        const gx = x + (0.95 - i * 0.14) * t * d, gy = y - (0.8 - i * 0.02) * t;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.quadraticCurveTo(gx + 0.12 * t * d, gy + 0.05 * t, gx + 0.1 * t * d, gy + 0.2 * t);
        ctx.quadraticCurveTo(gx + 0.02 * t * d, gy + 0.1 * t, gx - 0.06 * t * d, gy + 0.06 * t);
        ctx.fill();
        ctx.stroke();
      }
    },
    geste(o, s, dt) {
      const e = o.e, a = o.pal;
      // Le rang avance avec le morceau : les premières vagues sont au loin.
      const y = e.hz + (H - e.hz) * (0.06 + 0.9 * s.p), t = M * (0.022 + 0.11 * s.p);
      if (s.fort > 0 && s.t - (e.derniere ?? -99) > o.duree / 46) {
        e.derniere = s.t;
        const x = W * rr(0.04, 0.96), taille = t * (0.6 + 0.9 * s.fort) * (0.7 + s.energie * 0.6);
        this.vague(a, x, y + gauss() * H * 0.012, taille, e.sens);
        e.crete = [x + 0.6 * taille * e.sens, y - 1.1 * taille, taille];
      } else if (s.attaque > 0 && e.crete) {
        // Les embruns, jetés par la dernière crête.
        const [cx, cy, taille] = e.crete;
        ctx.fillStyle = hsl(a.blanc);
        ctx.strokeStyle = hsl(a.trait);
        ctx.lineWidth = M * 0.001;
        for (let i = 0; i < 1 + s.attaque * 3; i++) {
          const px = cx + (r() * 1.4 - 0.2) * taille * e.sens, py = cy - r() * r() * taille * 1.4;
          if (phrase(px, py)) continue;
          ctx.beginPath();
          ctx.arc(px, py, M * rr(0.0012, 0.004), 0, TOUR);
          ctx.fill();
          ctx.stroke();
        }
      }
      if (r() < dt * (3 + 14 * s.energie)) {
        // Les lignes de l'eau.
        const x = W * r(), l = t * rr(0.6, 1.8);
        ctx.strokeStyle = hsl(a.mer, 0.55);
        ctx.lineWidth = M * 0.0013;
        ctx.beginPath();
        ctx.moveTo(x, y + t * 0.5);
        ctx.quadraticCurveTo(x + l / 2, y + t * 0.5 - t * 0.14, x + l, y + t * 0.5);
        ctx.stroke();
      }
    },
  },

  // Des touches brèves de couleur rompue : un étang, le ciel dedans.
  impression: {
    palettes: [
      { ciel: [[210, 40, 78], [280, 25, 80], [30, 60, 84]], eau: [[200, 35, 55], [170, 30, 48], [260, 25, 60]], vert: [[130, 35, 32], [100, 40, 42]], eclat: [[20, 90, 68], [340, 60, 78], [50, 90, 85]] },
      { ciel: [[24, 70, 76], [350, 50, 78], [44, 80, 82]], eau: [[215, 30, 50], [250, 26, 52], [20, 50, 60]], vert: [[160, 30, 28], [200, 30, 34]], eclat: [[18, 95, 58], [36, 95, 66], [0, 0, 96]] },
      { ciel: [[250, 30, 72], [200, 40, 76], [320, 30, 80]], eau: [[230, 34, 44], [190, 36, 42], [280, 26, 50]], vert: [[140, 34, 26], [80, 36, 38]], eclat: [[320, 60, 80], [50, 80, 84], [180, 50, 80]] },
    ],
    touche(x, y, long, ep, an, c) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(an);
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.ellipse(0, 0, long / 2, ep / 2, 0, 0, TOUR);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.12)";
      ctx.beginPath();
      ctx.ellipse(-long * 0.08, -ep * 0.18, long * 0.32, ep * 0.18, 0, 0, TOUR);
      ctx.fill();
      ctx.restore();
    },
    debut(o) {
      fond(o);
      grain(0.08, 0.6);
      o.e = { hz: H * rr(0.4, 0.55), k: r() * 100, reste: 0 };
    },
    geste(o, s, dt, duree) {
      const e = o.e, a = o.pal, long = M * 0.034, ep = M * 0.011;
      // Assez de touches pour couvrir la toile à la fin du morceau, plus quand il pousse.
      e.reste += ((1.5 * W * H) / (long * ep) / Math.max(30, duree)) * dt * (0.35 + 1.5 * s.energie);
      const fx = W * (0.5 + 0.42 * bruit(s.t * 0.13, e.k)), fy = H * (0.5 + 0.42 * bruit(s.t * 0.11, e.k + 3));
      const teinte = ((s.passage.famille * 47) % 50) - 25; // un passage qui revient ramène sa lumière
      while (e.reste >= 1) {
        e.reste -= 1;
        const pres = r() < 0.55, x = pres ? fx + gauss() * W * 0.16 : W * r(), y = pres ? fy + gauss() * H * 0.18 : H * r();
        if (y < e.hz) this.touche(x, y, long * rr(0.6, 1.2), ep * rr(0.8, 1.4), -0.5 + gauss() * 0.35, hsl(tire(a.ciel), 0.82, gauss() * 5, 0, teinte));
        else {
          // L'eau : des touches couchées, et parfois le ciel qui s'y reflète.
          const c = r() < 0.3 ? tire(a.ciel) : tire(a.eau);
          this.touche(x, y, long * rr(0.8, 1.6), ep * rr(0.6, 1.1), gauss() * 0.06, hsl(c, 0.82, gauss() * 5 - 4, 0, teinte));
        }
      }
      if (s.fort > 0) {
        // Un temps fort : des feuilles posées sur l'eau, une fleur.
        const x = W * rr(0.06, 0.94), y = e.hz + (H - e.hz) * rr(0.15, 0.95), n = 4 + ((s.fort * 6) | 0), l = long * (0.8 + s.fort);
        for (let i = 0; i < n; i++) this.touche(x + gauss() * l * 1.3, y + gauss() * ep * 1.6, l * rr(0.7, 1.2), ep * rr(0.9, 1.5), gauss() * 0.05, hsl(tire(a.vert), 0.9, gauss() * 5));
        if (r() < 0.6) this.touche(x + gauss() * l * 0.6, y - ep, l * 0.3, ep * 1.2, gauss(), hsl(tire(a.eclat), 0.95));
      } else if (s.attaque > 0) {
        // Une attaque : des éclats de lumière, empilés sur l'eau comme un reflet.
        const x = fx + gauss() * W * 0.05, c = tire(a.eclat);
        for (let i = 0; i < 1 + s.attaque * 4; i++) {
          const y = e.hz + (H - e.hz) * r() * r();
          this.touche(x + gauss() * long * 0.5, y, long * rr(0.5, 1.1) * (0.6 + s.attaque), ep * 0.8, gauss() * 0.04, hsl(c, 0.9, gauss() * 4));
        }
      }
    },
  },

  // Une architecture gravée, bâtie pièce à pièce par le morceau : tours,
  // passerelles sur colonnes, volées de marches, pavillons. Elle est
  // impossible pour de bon : en vue isométrique, monter de n étages ou
  // reculer de n cases en diagonale tombent au même point de la feuille. Le
  // bâtisseur, arrivé en haut, reprend donc au sol sans que le trait casse,
  // et l'escalier qui montait toujours revient à son départ. La scène est
  // redessinée entière, de l'arrière vers l'avant, à chaque pièce posée
  // (`fin`) : ce qui est devant cache ce qui est derrière, partout sauf là.
  construction: {
    palettes: [
      { clair: [40, 18, 90], moyen: [38, 10, 70], sombre: [34, 10, 46], trait: [30, 14, 11] },
      { clair: [205, 16, 90], moyen: [208, 12, 70], sombre: [214, 16, 44], trait: [220, 22, 11] },
      { clair: [30, 30, 88], moyen: [26, 22, 68], sombre: [20, 24, 42], trait: [16, 30, 11] },
    ],
    debut(o) {
      fond(o);
      grain(0.08, 0.6);
      o.e = {
        i: 0, j: 0, k: 0, d: 0, u: M * 0.04, cx: W * 0.56, cy: H * 0.72,
        liste: [], occ: new Map(), file: [], dernier: null, sale: false, papier: null,
        repos: 0, depuis: 9, cadence: Math.max(0.2, o.duree / 430), saut: false, gens: 0, n: 0,
      };
    },
    point(e, i, j, k) {
      return [e.cx + (i - j) * e.u * 0.866, e.cy + (i + j) * e.u * 0.5 - k * e.u];
    },
    dedans(e, i, j, k) {
      const [x, y] = this.point(e, i + 0.5, j + 0.5, k + 0.5);
      return k >= 0 && k <= 9 && x > W * 0.07 && x < W * 0.93 && y > H * 0.13 && y < H * 0.9 && !phrase(x, y - e.u);
    },

    /* ---- le chantier : ce que la musique décide ---- */

    geste(o, s, dt) {
      const e = o.e;
      e.repos += dt;
      e.depuis += dt;
      if (s.neuf && s.passage.i > 0) e.saut = true; // un passage commence : retour au sol
      // Une pièce par temps fort ; sans temps forts, le chantier avance quand même, lentement.
      if (e.depuis >= e.cadence && (s.fort > 0 || e.repos > 2.4 - 1.6 * s.energie)) {
        e.repos = 0;
        e.depuis = 0;
        for (let n = 0; n < 6; n++) {
          if (e.file.length === 0) this.prevoir(e, s);
          const piece = e.file.shift();
          if (piece && this.poser(e, piece)) break;
        }
      } else if (s.attaque > 0 && e.dernier && r() < 0.55) {
        this.orner(e, s);
      }
    },
    /// Pose une pièce si sa case est libre (une colonne cède la place).
    poser(e, piece) {
      const cle = `${piece.i},${piece.j},${piece.k}`, la = e.occ.get(cle);
      if (la && la.t !== "colonne") return false;
      if (la) e.liste.splice(e.liste.indexOf(la), 1);
      Object.assign(piece, { g: (r() * 1e9) | 0, n: e.n++ });
      e.occ.set(cle, piece);
      e.liste.push(piece);
      e.sale = true;
      if (piece.t !== "colonne") e.dernier = piece;
      // Une dalle sur deux porte sur une colonne, jusqu'au sol ou jusqu'à ce qui s'y trouve.
      if (piece.porte) {
        for (let k = piece.k - 1; k >= 0 && !e.occ.has(`${piece.i},${piece.j},${k}`); k--) {
          this.poser(e, { t: "colonne", i: piece.i, j: piece.j, k, tete: k === piece.k - 1, pied: k === 0 });
        }
        e.dernier = piece;
      }
      return true;
    },
    /// Le prochain morceau d'architecture, mis en file pièce par pièce.
    prevoir(e, s) {
      const PAS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
      if ((e.saut || e.k >= 6) && e.k > 0) {
        // Le pas impossible : même point de la feuille, n étages plus bas.
        for (let n = e.k; n > 0; n--) {
          if (this.dedans(e, e.i - n, e.j - n, e.k - n)) {
            Object.assign(e, { i: e.i - n, j: e.j - n, k: e.k - n });
            break;
          }
        }
      }
      e.saut = false;
      const libre = (d, long, dk = 0) => {
        for (let n = 1; n <= long; n++) {
          if (!this.dedans(e, e.i + PAS[d][0] * n, e.j + PAS[d][1] * n, Math.max(0, e.k + dk))) return false;
        }
        return true;
      };
      const vers = (long, dk = 0) => {
        const essais = r() < 0.5 ? [e.d, (e.d + 1) % 4, (e.d + 3) % 4, (e.d + 2) % 4] : [(e.d + (r() < 0.5 ? 1 : 3)) % 4, e.d, (e.d + 2) % 4, (e.d + 1) % 4];
        return essais.find((d) => libre(d, long, dk));
      };
      // Sur une tour déjà faite, ou au sol sur une case prise : on s'écarte.
      if (e.k === 0 && e.occ.has(`${e.i},${e.j},0`)) {
        for (let n = 0; n < 12; n++) {
          const i = e.i + Math.round(gauss() * 6), j = e.j + Math.round(gauss() * 6);
          if (this.dedans(e, i, j, 0) && this.dedans(e, i, j, 4) && !e.occ.has(`${i},${j},0`)) {
            Object.assign(e, { i, j });
            break;
          }
        }
      }
      const tirage = r();
      if (e.k > 0 && tirage < 0.26 + 0.3 * s.energie && e.k < 8) {
        // Une volée de marches qui monte, puis un palier.
        const n = 1 + ((r() * 2.4) | 0), d = vers(n + 1, n);
        if (d !== undefined) {
          const [di, dj] = PAS[d];
          for (let q = 0; q < n; q++) {
            e.i += di; e.j += dj;
            e.file.push({ t: "marches", i: e.i, j: e.j, k: e.k, d, porte: q === 0 });
            e.k++;
          }
          e.i += di; e.j += dj; e.d = d;
          e.file.push({ t: "dalle", i: e.i, j: e.j, k: e.k - 1, porte: true });
          return;
        }
      } else if (e.k > 1 && tirage > 0.9) {
        // Une volée qui descend.
        const d = vers(2, -1);
        if (d !== undefined) {
          const [di, dj] = PAS[d];
          e.i += di; e.j += dj; e.k--;
          e.file.push({ t: "marches", i: e.i, j: e.j, k: e.k, d: (d + 2) % 4, porte: true });
          e.i += di; e.j += dj; e.d = d;
          e.file.push({ t: "dalle", i: e.i, j: e.j, k: e.k - 1, porte: true });
          return;
        }
      } else if (e.k > 0 && (tirage < 0.86 || e.occ.has(`${e.i},${e.j},${e.k}`))) {
        // Une passerelle.
        const long = 3 + ((r() * 5) | 0), d = vers(long) ?? vers(2);
        if (d !== undefined) {
          const [di, dj] = PAS[d];
          for (let q = 1; q <= long && this.dedans(e, e.i + di, e.j + dj, e.k); q++) {
            e.i += di; e.j += dj;
            e.file.push({ t: "dalle", i: e.i, j: e.j, k: e.k - 1, porte: q % 2 === 0 });
          }
          e.d = d;
          return;
        }
      }
      // Une tour : du sol jusqu'ici (ou plus haut si l'on est au sol), un
      // pavillon percé d'arches, un étage peut-être, un toit.
      if (e.occ.get(`${e.i},${e.j},${e.k}`)?.t === "arche") {
        e.saut = true; // déjà une tour ici : au prochain tour, le pas impossible
        if (e.k === 0) return;
      }
      if (e.k === 0) {
        e.k = Math.min(5, 2 + Math.round(s.energie * 2.4 + r() * 1.2));
        while (e.k > 1 && !this.dedans(e, e.i, e.j, e.k + 1)) e.k--;
        for (let k = 0; k < e.k; k++) e.file.push({ t: "bloc", i: e.i, j: e.j, k });
      } else {
        // La tour vient sous la passerelle d'un coup : seul le pavillon prend un temps.
        for (let k = 0; k < e.k; k++) this.poser(e, { t: "bloc", i: e.i, j: e.j, k });
      }
      e.file.push({ t: "arche", i: e.i, j: e.j, k: e.k });
      let etages = r() < 0.25 + 0.5 * s.energie ? 1 + (r() < 0.3 ? 1 : 0) : 0;
      while (etages > 0 && !this.dedans(e, e.i, e.j, e.k + etages + 1)) etages--;
      for (let q = 1; q <= etages; q++) e.file.push({ t: "bloc", i: e.i, j: e.j, k: e.k + q, haut: true });
      e.file.push({ t: s.hauteur > 0.55 ? "fleche" : "dome", i: e.i, j: e.j, k: e.k + etages + 1 });
    },
    /// Une attaque : un détail sur la dernière pièce.
    orner(e) {
      const p = e.dernier;
      if (p.t === "bloc" && (p.fen ?? 0) < 3) p.fen = (p.fen ?? 0) + 1 + (r() < 0.4 ? 2 : 0);
      else if ((p.t === "dalle" || p.t === "marches") && !p.gens && e.gens < 16) {
        p.gens = 1 + ((r() * 3) | 0);
        e.gens++;
      } else if ((p.t === "fleche" || p.t === "dome") && !p.drapeau) p.drapeau = true;
      else return;
      e.sale = true;
    },

    /* ---- la gravure : ce qui se voit ---- */

    /// La face A, B, C (trois coins en cases, le quatrième s'en déduit),
    /// teintée puis hachurée : `tailles` = [sens, pas en pixels, opacité].
    pan(o, A, B, C, ton, tailles, h) {
      const e = o.e, a = this.point(e, ...A), b = this.point(e, ...B), c = this.point(e, ...C);
      const P = (u, v) => [a[0] + (b[0] - a[0]) * u + (c[0] - a[0]) * v, a[1] + (b[1] - a[1]) * u + (c[1] - a[1]) * v];
      ctx.fillStyle = ton;
      ctx.beginPath();
      [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], n) => ctx[n ? "lineTo" : "moveTo"](...P(u, v)));
      ctx.closePath();
      ctx.fill();
      const lu = Math.hypot(b[0] - a[0], b[1] - a[1]), lv = Math.hypot(c[0] - a[0], c[1] - a[1]);
      for (const [sens, pas, alpha] of tailles) {
        ctx.strokeStyle = hsl(o.pal.trait, alpha);
        ctx.lineWidth = M * 0.00075;
        const n = Math.max(1, Math.round((sens === "u" ? lu : sens === "v" ? lv : lu + lv) / pas));
        ctx.beginPath();
        for (let q = 0; q < n; q++) {
          const t = (q + 0.5 + (h() - 0.5) * 0.3) / n, f = h() * 0.12, g = 1 - h() * 0.12;
          let p0, p1;
          if (sens === "u") [p0, p1] = [[t, 0], [t, 1]];
          else if (sens === "v") [p0, p1] = [[0, t], [1, t]];
          else if (sens === "d") {
            const c2 = t * 2;
            [p0, p1] = c2 <= 1 ? [[c2, 0], [0, c2]] : [[1, c2 - 1], [c2 - 1, 1]];
          } else {
            const c2 = t * 2 - 1;
            [p0, p1] = c2 >= 0 ? [[c2, 0], [1, 1 - c2]] : [[0, -c2], [1 + c2, 1]];
          }
          const m0 = [entre(p0[0], p1[0], f), entre(p0[1], p1[1], f)], m1 = [entre(p0[0], p1[0], g), entre(p0[1], p1[1], g)];
          ctx.moveTo(...P(...m0));
          ctx.lineTo(...P(...m1));
        }
        ctx.stroke();
      }
      ctx.strokeStyle = hsl(o.pal.trait);
      ctx.lineWidth = M * 0.0013;
      ctx.lineJoin = "round";
      ctx.beginPath();
      [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([u, v], n) => ctx[n ? "lineTo" : "moveTo"](...P(u, v)));
      ctx.closePath();
      ctx.stroke();
      return P;
    },
    /// Une boîte : trois faces, la lumière vient d'en haut à gauche.
    boite(o, h, i0, j0, k0, i1, j1, k1, { pierre = false, dessus = [] } = {}) {
      const a = o.pal, fin = M * 0.0052;
      const assises = pierre ? [["v", fin * 2.6, 0.32]] : [];
      const gauche = this.pan(o, [i0, j1, k0], [i1, j1, k0], [i0, j1, k1], hsl(a.moyen), [["d", fin * 1.5, 0.3], ...assises], h);
      const droite = this.pan(o, [i1, j1, k0], [i1, j0, k0], [i1, j1, k1], hsl(a.sombre), [["d", fin, 0.55], ["a", fin * 1.25, 0.42], ...assises], h);
      this.pan(o, [i0, j0, k1], [i1, j0, k1], [i0, j1, k1], hsl(a.clair), dessus, h);
      return [gauche, droite];
    },
    /// Une ouverture en plein cintre dans une face (`P` : la face rendue par `pan`).
    baie(o, P, x0, x1, y0, y1) {
      const mx = (x0 + x1) / 2, ry = Math.min((x1 - x0) / 2, (y1 - y0) * 0.5), pts = [[x0, y0], [x0, y1 - ry]];
      for (let q = 1; q < 8; q++) {
        const an = Math.PI * (1 - q / 8);
        pts.push([mx + Math.cos(an) * (x1 - x0) / 2, y1 - ry + Math.sin(an) * ry]);
      }
      pts.push([x1, y1 - ry], [x1, y0]);
      ctx.fillStyle = hsl(o.pal.trait, 0.92);
      ctx.beginPath();
      pts.forEach(([u, v], n) => ctx[n ? "lineTo" : "moveTo"](...P(u, v)));
      ctx.closePath();
      ctx.fill();
      // Le jour au fond de l'ouverture : un liseré clair d'un côté.
      ctx.strokeStyle = hsl(o.pal.clair, 0.55);
      ctx.lineWidth = M * 0.0011;
      ctx.beginPath();
      pts.slice(0, 5).forEach(([u, v], n) => ctx[n ? "lineTo" : "moveTo"](...P(u + (x1 - x0) * 0.09, v)));
      ctx.stroke();
    },
    /// Un passant : une robe, une tête, son ombre.
    passant(o, x, y) {
      const u = o.e.u;
      ctx.fillStyle = hsl(o.pal.trait, 0.22);
      ctx.beginPath();
      ctx.ellipse(x + u * 0.1, y + u * 0.02, u * 0.16, u * 0.05, 0, 0, TOUR);
      ctx.fill();
      ctx.fillStyle = hsl(o.pal.trait, 0.95);
      ctx.beginPath();
      ctx.moveTo(x - u * 0.1, y);
      ctx.lineTo(x + u * 0.1, y);
      ctx.lineTo(x + u * 0.045, y - u * 0.33);
      ctx.lineTo(x - u * 0.045, y - u * 0.33);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y - u * 0.4, u * 0.065, 0, TOUR);
      ctx.fill();
    },
    piece(o, p) {
      const e = o.e, a = o.pal, { i, j, k } = p, h = hasardLocal(p.g), fin = M * 0.0052;
      if (p.t === "bloc") {
        // Un bandeau sous chaque étage.
        if (p.haut) this.boite(o, h, i - 0.06, j - 0.06, k - 0.08, i + 1.06, j + 1.06, k);
        const [g, d] = this.boite(o, h, i, j, k, i + 1, j + 1, k + 1, { pierre: true });
        const n = p.fen ?? 0;
        if (n & 1) this.baie(o, g, 0.4, 0.6, 0.3, 0.74);
        if (n & 2) this.baie(o, d, 0.4, 0.6, 0.3, 0.74);
      } else if (p.t === "arche") {
        // Un pavillon : le sol, quatre piles, le linteau, et le jour au travers.
        this.boite(o, h, i, j, k - 0.12, i + 1, j + 1, k, { dessus: [["u", fin * 2.2, 0.25], ["v", fin * 2.2, 0.25]] });
        const [g, d] = this.boite(o, h, i + 0.04, j + 0.04, k, i + 0.96, j + 0.96, k + 1, { pierre: true });
        this.baie(o, g, 0.2, 0.8, 0, 0.82);
        this.baie(o, d, 0.2, 0.8, 0, 0.82);
        this.boite(o, h, i - 0.06, j - 0.06, k + 1, i + 1.06, j + 1.06, k + 1.1);
      } else if (p.t === "dalle") {
        this.boite(o, h, i, j, k + 0.8, i + 1, j + 1, k + 1, { dessus: [["u", fin * 3, 0.22], ["v", fin * 3, 0.22]] });
      } else if (p.t === "colonne") {
        if (p.pied) this.boite(o, h, i + 0.26, j + 0.26, k, i + 0.74, j + 0.74, k + 0.12);
        this.boite(o, h, i + 0.36, j + 0.36, k + (p.pied ? 0.12 : 0), i + 0.64, j + 0.64, k + (p.tete ? 0.84 : 1));
        if (p.tete) this.boite(o, h, i + 0.22, j + 0.22, k + 0.84, i + 0.78, j + 0.78, k + 1);
      } else if (p.t === "marches") {
        // Quatre marches, dessinées de la plus lointaine à la plus proche.
        const N = 4, [di, dj] = [[1, 0], [0, 1], [-1, 0], [0, -1]][p.d];
        const ordre = di + dj > 0 ? [0, 1, 2, 3] : [3, 2, 1, 0];
        for (const q of ordre) {
          const t0 = q / N, t1 = (q + 1) / N, haut = k + (q + 1) / N;
          if (di > 0) this.boite(o, h, i + t0, j, k, i + t1, j + 1, haut);
          else if (di < 0) this.boite(o, h, i + 1 - t1, j, k, i + 1 - t0, j + 1, haut);
          else if (dj > 0) this.boite(o, h, i, j + t0, k, i + 1, j + t1, haut);
          else this.boite(o, h, i, j + 1 - t1, k, i + 1, j + 1 - t0, haut);
        }
      } else if (p.t === "fleche") {
        // Un toit en pointe : deux pans visibles, hachurés depuis le faîte.
        const s = this.point(e, i + 0.5, j + 0.5, k + 1.25);
        for (const [A, B, ton, n, alpha] of [[[i, j + 1, k], [i + 1, j + 1, k], a.moyen, 7, 0.4], [[i + 1, j + 1, k], [i + 1, j, k], a.sombre, 13, 0.6]]) {
          const pa = this.point(e, ...A), pb = this.point(e, ...B);
          ctx.fillStyle = hsl(ton);
          ctx.beginPath();
          ctx.moveTo(...pa);
          ctx.lineTo(...pb);
          ctx.lineTo(...s);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = hsl(a.trait, alpha);
          ctx.lineWidth = M * 0.00075;
          ctx.beginPath();
          for (let q = 1; q < n; q++) {
            const t = q / n, f = 0.08 + h() * 0.2;
            ctx.moveTo(entre(pa[0], pb[0], t), entre(pa[1], pb[1], t));
            ctx.lineTo(entre(entre(pa[0], pb[0], t), s[0], 1 - f), entre(entre(pa[1], pb[1], t), s[1], 1 - f));
          }
          ctx.stroke();
          ctx.strokeStyle = hsl(a.trait);
          ctx.lineWidth = M * 0.0013;
          ctx.beginPath();
          ctx.moveTo(...pa);
          ctx.lineTo(...pb);
          ctx.lineTo(...s);
          ctx.closePath();
          ctx.stroke();
        }
        if (p.drapeau) this.drapeau(o, s, h);
      } else if (p.t === "dome") {
        const [x, y] = this.point(e, i + 0.5, j + 0.5, k), ray = e.u * 0.52;
        ctx.fillStyle = hsl(a.clair);
        ctx.strokeStyle = hsl(a.trait);
        ctx.lineWidth = M * 0.0013;
        ctx.beginPath();
        ctx.ellipse(x, y, ray * 0.866 * 1.15, ray * 0.5 * 1.15, 0, 0, Math.PI);
        ctx.ellipse(x, y, ray, ray, 0, Math.PI, TOUR);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // L'ombre du dôme : des méridiens, serrés du côté sans lumière.
        ctx.lineWidth = M * 0.00075;
        ctx.strokeStyle = hsl(a.trait, 0.5);
        ctx.beginPath();
        for (let q = 0; q < 9; q++) {
          const t = 0.12 + (q / 9) * 0.86, l = ray * t;
          ctx.moveTo(x + l, y + ray * 0.5 * Math.sqrt(1 - t * t));
          ctx.ellipse(x, y, l, ray, 0, 0.0, -Math.PI * (0.18 + 0.3 * t), true);
        }
        ctx.stroke();
        if (p.drapeau) this.drapeau(o, [x, y - ray], h);
      }
      if (p.gens) {
        for (let q = 0; q < p.gens; q++) {
          const u = 0.2 + h() * 0.6, v = 0.2 + h() * 0.6;
          let z = k + 1;
          if (p.t === "marches") {
            const [di, dj] = [[1, 0], [0, 1], [-1, 0], [0, -1]][p.d], t = di > 0 ? u : di < 0 ? 1 - u : dj > 0 ? v : 1 - v;
            z = k + Math.ceil(t * 4) / 4;
          }
          this.passant(o, ...this.point(e, i + u, j + v, z));
        }
      }
    },
    drapeau(o, [x, y], h) {
      const u = o.e.u, sens = h() < 0.5 ? 1 : -1;
      ctx.strokeStyle = hsl(o.pal.trait);
      ctx.lineWidth = M * 0.0011;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - u * 0.55);
      ctx.stroke();
      ctx.fillStyle = hsl(o.pal.trait, 0.9);
      ctx.beginPath();
      ctx.moveTo(x, y - u * 0.55);
      ctx.quadraticCurveTo(x + sens * u * 0.2, y - u * 0.6, x + sens * u * 0.38, y - u * 0.46);
      ctx.lineTo(x, y - u * 0.36);
      ctx.closePath();
      ctx.fill();
    },
    /// Le papier sous l'architecture : un ciel taillé de lignes, un sol de
    /// carreaux qui s'efface vers les bords. Dessiné une fois, puis gardé.
    papier(o) {
      const e = o.e, a = o.pal, h = hasardLocal(7 + ((e.cadence * 1000) | 0));
      ctx.strokeStyle = hsl(a.trait, 0.2);
      ctx.lineWidth = M * 0.0007;
      for (let y = H * 0.05, pas = M * 0.006; y < H * 0.4; y += pas, pas *= 1.06) {
        ctx.beginPath();
        let leve = true;
        for (let x = W * 0.04; x < W * 0.96; x += M * 0.012) {
          const nuage = bruit(x / M * 5 + y / M * 2, 2) + bruit(y / M * 14, 5) * 0.6 > 0.35 + (y / H) * 0.9;
          if (nuage || phrase(x, y) || h() < 0.03) {
            leve = true;
            continue;
          }
          ctx[leve ? "moveTo" : "lineTo"](x, y + bruit(x / M * 9, 1) * M * 0.0012);
          leve = false;
        }
        ctx.stroke();
      }
      // Le sol : des carreaux, qui pâlissent vers nous et, au loin, se
      // déforment peu à peu en oiseaux qui s'envolent.
      const R = 15;
      for (let i = -R - 6; i <= R; i++) {
        for (let j = -R - 6; j <= R; j++) {
          const loin = Math.hypot(i, j) / R, fond = i + j < 0;
          if (loin > (fond ? 1.45 : 1)) continue;
          const vol = fond ? borne((loin - 0.72) / 0.6) : 0;
          const [mx, my] = this.point(e, i + 0.5, j + 0.5, vol * vol * 9);
          const taille = 1 - 0.45 * vol;
          const pts = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([x, y]) => {
            const [px, py] = this.point(e, x, y, 0), [ox, oy] = this.point(e, i + 0.5, j + 0.5, 0);
            return [mx + (px - ox) * taille, my + (py - oy) * taille];
          });
          // Le coin du bas remonte : le losange devient un oiseau.
          pts[2][1] -= (pts[2][1] - pts[0][1]) * 0.8 * vol;
          const aile = (pts[2][1] - pts[0][1]) * 0.9 * vol;
          pts[1][1] += aile;
          pts[3][1] += aile;
          if (pts.some(([x, y]) => x < W * 0.03 || x > W * 0.97 || y > H * 0.96 || y < H * 0.04 || phrase(x, y))) continue;
          if (vol > 0.5 && h() < (vol - 0.5) * 1.5) continue; // la volée s'éclaircit
          const force = fond ? 1 - 0.5 * vol : (1 - loin) ** 1.3;
          ctx.beginPath();
          pts.forEach((q, n) => ctx[n ? "lineTo" : "moveTo"](...q));
          ctx.closePath();
          if ((i + j) & 1) {
            ctx.fillStyle = hsl(vol > 0.3 ? a.trait : a.moyen, (vol > 0.3 ? 0.75 : 0.5) * force);
            ctx.fill();
          }
          ctx.strokeStyle = hsl(a.trait, 0.3 * force);
          ctx.stroke();
        }
      }
    },
    /// Après les pas d'une image : si le chantier a changé, tout regraver.
    fin(o) {
      const e = o.e;
      if (!e.sale) return;
      e.sale = false;
      if (!e.papier) {
        this.papier(o);
        e.papier = document.createElement("canvas");
        e.papier.width = W;
        e.papier.height = H;
        e.papier.getContext("2d").drawImage(ctx.canvas, 0, 0);
      }
      ctx.drawImage(e.papier, 0, 0);
      e.liste.sort((p, q) => p.i + p.j + p.k - (q.i + q.j + q.k) || p.k - q.k || p.n - q.n);
      for (const p of e.liste) this.piece(o, p);
    },
  },

  // De l'encre noire sur du blanc : des arbres qui poussent, des gouttes qui tombent.
  silhouettes: {
    palettes: [{ noir: [30, 8, 6] }, { noir: [230, 14, 7] }, { noir: [0, 0, 5] }],
    debut(o) {
      const a = o.pal, sol = H * 0.87;
      fond(o);
      grain(0.05, 0.8);
      ctx.fillStyle = hsl(a.noir);
      // Le haut, déchiré, d'où tomberont les gouttes ; le sol et son herbe en épines.
      ctx.beginPath();
      ctx.moveTo(0, 0);
      for (let x = 0; x <= W; x += M * 0.02) ctx.lineTo(x, H * 0.035 + r() * H * 0.03);
      ctx.lineTo(W, 0);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let x = 0; x <= W; x += M * rr(0.006, 0.014)) {
        ctx.lineTo(x, sol + bruit(x / M * 3, 2) * H * 0.02);
        if (r() < 0.6) ctx.lineTo(x + gauss() * M * 0.005, sol - r() * r() * H * 0.05);
      }
      ctx.lineTo(W, H);
      ctx.fill();
      // Un astre noir.
      const [ax, ay] = [W * rr(0.6, 0.86), H * rr(0.2, 0.34)];
      ctx.beginPath();
      ctx.arc(ax, ay, M * rr(0.05, 0.085), 0, TOUR);
      if (a.astre) ctx.fillStyle = hsl(a.astre);
      ctx.fill();
      o.e = { sol, pointes: [], gouttes: [], k: r() * 100 };
    },
    geste(o, s, dt) {
      const e = o.e, a = o.pal, noir = hsl(a.noir);
      ctx.strokeStyle = noir;
      ctx.fillStyle = noir;
      ctx.lineCap = "round";
      if (s.neuf && s.passage.i > 0) {
        // Un passage commence : une maison de travers, une fenêtre allumée.
        const x = W * rr(0.08, 0.9), l = M * rr(0.05, 0.09), h = M * rr(0.08, 0.2), penche = gauss() * 0.12;
        ctx.save();
        ctx.translate(x, e.sol + H * 0.01);
        ctx.transform(1, 0, penche, 1, 0, 0);
        ctx.beginPath();
        ctx.moveTo(-l / 2, 0);
        ctx.lineTo(-l / 2, -h);
        ctx.lineTo(0, -h - l * 0.6);
        ctx.lineTo(l / 2, -h);
        ctx.lineTo(l / 2, 0);
        ctx.fill();
        ctx.fillRect(l * 0.15, -h - l * 0.75, l * 0.14, l * 0.5);
        ctx.fillStyle = o.fond;
        ctx.fillRect(-l * 0.22, -h * rr(0.45, 0.8), l * 0.2, l * 0.26);
        ctx.restore();
        ctx.fillStyle = noir;
      }
      if (s.fort > 0 && s.t - (e.arbre ?? -99) > o.duree / 13) {
        // Un temps fort, de loin en loin : un arbre sort du sol. Sous la phrase, il reste bas.
        e.arbre = s.t;
        const x = W * rr(0.04, 0.96);
        e.pointes.push({ x, y: e.sol, a: -Math.PI / 2 + gauss() * 0.25, w: M * (0.007 + 0.012 * s.fort), vie: H * rr(0.25, 0.55) * (x < W * 0.38 ? 0.55 : 1), k: r() * 100 });
      }
      if (s.attaque > 0) {
        const vives = e.pointes.filter((p) => p.w > M * 0.003);
        if (vives.length > 0 && e.pointes.length < 26 && r() < 0.5) {
          // Une attaque : une branche fourche.
          const p = tire(vives);
          e.pointes.push({ ...p, a: p.a + (r() < 0.5 ? -1 : 1) * rr(0.35, 0.85), w: p.w * 0.62, vie: p.vie * 0.75, k: r() * 100 });
        } else if (r() < 0.05) {
          // Sinon, parfois, un oiseau noir dans le blanc, ou deux yeux dans le noir.
          const [x, y] = ailleurs(() => [W * rr(0.05, 0.95), H * rr(0.12, 0.6)]);
          if (!phrase(x, y)) {
            const t = M * rr(0.008, 0.018);
            ctx.lineWidth = M * 0.0026;
            ctx.beginPath();
            ctx.moveTo(x - t, y - t * 0.3);
            ctx.quadraticCurveTo(x - t * 0.4, y - t * 0.7, x, y);
            ctx.quadraticCurveTo(x + t * 0.4, y - t * 0.7, x + t, y - t * 0.3);
            ctx.stroke();
          }
        } else if (r() < 0.04) {
          const x = W * rr(0.04, 0.96), y = e.sol + H * rr(0.04, 0.1), t = M * 0.004;
          ctx.fillStyle = o.fond;
          for (const d of [-1, 1]) {
            ctx.beginPath();
            ctx.arc(x + d * t * 1.6, y, t, 0, TOUR);
            ctx.fill();
          }
          ctx.fillStyle = noir;
        }
      }
      // Les arbres poussent, tordus, plus vite quand le morceau pousse.
      const v = M * (0.02 + 0.16 * s.energie) * dt;
      for (const p of e.pointes) {
        const px = p.x, py = p.y;
        // Des branches noueuses, qui montent quand même.
        p.a += (bruit(s.t * 1.3, p.k) * 1.6 + gauss() * 2.2) * dt * 2 + Math.sin(-Math.PI / 2 - p.a) * 0.5 * dt;
        if (phrase(p.x, p.y)) p.a += Math.sin(Math.PI / 2 - p.a) * 6 * dt;
        p.x += Math.cos(p.a) * v;
        p.y += Math.sin(p.a) * v;
        ctx.lineWidth = p.w;
        trait(px, py, p.x, p.y);
        p.w *= 1 - 0.2 * dt * (0.4 + s.energie);
        p.vie -= v;
      }
      e.pointes = e.pointes.filter((p) => p.vie > 0 && p.w > M * 0.0011 && p.y > H * 0.1);
      // Les gouttes : l'encre coule du haut.
      if (e.gouttes.length < 6 && r() < (dt * 22 * (0.3 + s.energie)) / Math.max(40, o.duree)) {
        const x = W * rr(0.02, 0.98);
        e.gouttes.push({ x, y: H * 0.05, w: M * rr(0.002, 0.006), vie: H * rr(0.04, 0.3) * (x < W * 0.38 ? 0.3 : 1) });
      }
      for (const g of e.gouttes) {
        const d = M * (0.02 + 0.1 * s.energie) * dt;
        ctx.lineWidth = g.w;
        trait(g.x, g.y, g.x, g.y + d);
        g.y += d;
        g.vie -= d;
        if (g.vie <= 0) {
          ctx.beginPath();
          ctx.arc(g.x, g.y, g.w * 1.1, 0, TOUR);
          ctx.fill();
        }
      }
      e.gouttes = e.gouttes.filter((g) => g.vie > 0);
    },
  },
};

/* ------------------------------------------------------------ la pochette */

const versHsl = ([R, G, B]) => {
  const rouge = R / 255, vert = G / 255, bleu = B / 255, max = Math.max(rouge, vert, bleu), min = Math.min(rouge, vert, bleu), l = (max + min) / 2, d = max - min;
  if (d < 1e-4) return [0, 0, l * 100];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === rouge ? ((vert - bleu) / d + 6) % 6 : max === vert ? (bleu - rouge) / d + 2 : (rouge - vert) / d + 4;
  return [Math.round(h * 60), Math.min(100, s * 100), l * 100];
};
const pochettes = new WeakMap();

/// Les couleurs d'une pochette (une image chargée), les plus présentes d'abord
/// et distinctes entre elles ; `null` sans image, ou si elle n'en a pas trois.
function couleursPochette(img) {
  if (!img) return null;
  if (pochettes.has(img)) return pochettes.get(img);
  let liste = null;
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, 32, 32);
    const px = g.getImageData(0, 0, 32, 32).data, cases = new Map();
    for (let i = 0; i < px.length; i += 4) {
      const cle = ((px[i] >> 4) << 8) | ((px[i + 1] >> 4) << 4) | (px[i + 2] >> 4), v = cases.get(cle) ?? [0, 0, 0, 0];
      v[0] += px[i];
      v[1] += px[i + 1];
      v[2] += px[i + 2];
      v[3]++;
      cases.set(cle, v);
    }
    const choisies = [];
    for (const v of [...cases.values()].sort((a, b) => b[3] - a[3])) {
      const rvb = [v[0] / v[3], v[1] / v[3], v[2] / v[3]];
      if (choisies.every((x) => Math.hypot(x[0] - rvb[0], x[1] - rvb[1], x[2] - rvb[2]) > 52)) choisies.push(rvb);
      if (choisies.length === 6) break;
    }
    if (choisies.length >= 3) liste = choisies.map(versHsl);
  } catch {
    liste = null; // image illisible : les couleurs de la manière
  }
  pochettes.set(img, liste);
  return liste;
}

/// La couleur `c`, ramenée dans les bornes `[min, max]` de saturation et de clarté.
const borner = (c, s, l) => [c[0], borne(c[1], s[0], s[1]), borne(c[2], l[0], l[1])];
const parClarte = (c) => [...c].sort((a, b) => a[2] - b[2]);
const parEclat = (c) => [...c].sort((a, b) => b[1] * (50 - Math.abs(b[2] - 50)) - a[1] * (50 - Math.abs(a[2] - 50)));

// Ce que chaque manière prend à la pochette : `(sa palette, les couleurs)` → sa palette teintée.
const TEINDRE = {
  // Les pots sont ceux de la pochette, avec un noir et un blanc pour que le dessin tienne.
  coulures: (pal, c) => [borner(parClarte(c)[0], [0, 40], [6, 14]), borner(parClarte(c).at(-1), [0, 35], [90, 95]), ...parEclat(c).slice(0, 4).map((x) => borner(x, [30, 80], [30, 58]))],
  lavis: (pal, c) => ({ encre: borner(parClarte(c)[0], [10, 40], [12, 20]), tons: parEclat(c).slice(0, 4).map((x) => borner(x, [25, 62], [52, 72])) }),
  signes: (pal, c) => ({ encre: pal.encre, tons: parEclat(c).slice(0, 4).map((x) => borner(x, [55, 92], [38, 58])) }),
  couteau: (pal, c) => ({
    ciel: borner(parClarte(c).at(-1), [12, 50], [72, 82]), sol: borner(parClarte(c)[0], [15, 45], [20, 32]),
    pans: c.slice(0, 5).map((x) => borner(x, [15, 70], [22, 74])), vif: borner(parEclat(c)[0], [70, 92], [46, 58]),
    clairs: parEclat(c).slice(0, 3).map((x) => borner(x, [30, 80], [80, 92])),
  }),
  croquis: (pal, c) => ({ trait: borner(parEclat(c)[0], [35, 60], [24, 34]), fin: pal.fin }),
  ecume: (pal, c) => {
    const h = parEclat(c)[0][0];
    return { ...pal, mer: [h, 55, 26], clair: [h, 34, 56], trait: [h, 45, 13], nuage: borner(parEclat(c)[1] ?? pal.nuage, [25, 45], [72, 80]) };
  },
  impression: (pal, c) => ({
    ciel: c.slice(0, 3).map((x) => borner(x, [20, 65], [74, 86])), eau: c.slice(0, 3).map((x) => borner(x, [20, 45], [42, 60])),
    vert: parClarte(c).slice(0, 2).map((x) => borner(x, [25, 45], [24, 40])), eclat: parEclat(c).slice(0, 3).map((x) => borner(x, [60, 95], [62, 86])),
  }),
  construction: (pal, c) => {
    const h = c[0][0];
    return { clair: [h, 18, 90], moyen: [h, 12, 70], sombre: [h, 14, 45], trait: [h, 18, 11] };
  },
  // L'encre reste noire ; l'astre prend la couleur la plus vive de la pochette.
  silhouettes: (pal, c) => ({ ...pal, astre: borner(parEclat(c)[0], [60, 90], [40, 54]) }),
};

/* ------------------------------------------------------------ le portrait */

/// Applique `f` à chaque couleur `[teinte, saturation, clarté]` d'une palette,
/// quelle que soit sa forme.
function repeindre(pal, f) {
  if (Array.isArray(pal)) return pal.length === 3 && pal.every((x) => typeof x === "number") ? f(pal) : pal.map((x) => repeindre(x, f));
  if (pal && typeof pal === "object") return Object.fromEntries(Object.entries(pal).map(([k, v]) => [k, repeindre(v, f)]));
  return pal;
}

/// Les manières dont la couleur est libre : sans pochette, la tonalité du
/// morceau tourne leur palette (le cycle des quintes, un douzième de tour par
/// quinte : deux tonalités voisines donnent deux toiles voisines). Les autres
/// tiennent à leurs tons (la mer, la sanguine, l'encre).
const LIBRES = new Set(["coulures", "lavis", "signes", "couteau", "impression"]);

/// La palette du morceau : celle de la manière, teinte par la pochette ou
/// tournée par la tonalité, et assombrie en mineur.
function accorder(id, pal, pochette, portrait) {
  if (pochette) pal = TEINDRE[id](pal, pochette);
  else if (portrait?.note != null && LIBRES.has(id)) {
    const tour = ((portrait.note * 7) % 12) * 30;
    pal = repeindre(pal, ([h, s, l]) => (s < 16 ? [h, s, l] : [(h + tour) % 360, s, l]));
  }
  if (portrait?.mineur) pal = repeindre(pal, ([h, s, l]) => [h, s * 0.86, l > 80 ? l - 3 : l * 0.9]);
  return pal;
}

/// La patine : plus le morceau est ancien, plus le papier a jauni et pris du grain.
function patiner(annee) {
  const age = annee ? borne((2000 - annee) / 50) : 0;
  if (age <= 0) return;
  ctx.fillStyle = `rgba(150,110,60,${0.15 * age})`;
  ctx.fillRect(0, 0, W, H);
  grain(0.06 * age, 0.7);
}

/* ------------------------------------------------------------ l'écoute */

/// Ce que la peinture lit de la forme, prêt à être interrogé pas à pas.
function preparer(forme) {
  const max = (t) => Math.max(1, ...t), min = (t) => Math.min(255, ...t);
  const clarte = forme.clarte?.length ? forme.clarte : null;
  let attaques = forme.attaques ?? [];
  if (attaques.length === 0) {
    // Pas d'attaques relevées : une pulsation de secours, toutes les demi-secondes.
    attaques = Array.from({ length: Math.floor(forme.duree_s * 2) }, (_, i) => ({ t_s: i / 2, force: 130, grave: i % 2 === 0 }));
  }
  return {
    fort: max(forme.energie), clarte, bas: clarte ? min(clarte) : 0, haut: clarte ? max(clarte) : 255, attaques,
  };
}

const lire = (tab, s) => {
  const i = borne(s * 2, 0, tab.length - 1), k = Math.floor(i);
  return entre(tab[k], tab[k + 1] ?? tab[k], i - k);
};

/* ------------------------------------------------------------ le peintre */

/// Le peintre de la toile `cv`. Rend `peindre(quoi)`, à appeler à chaque
/// image : `id` (la manière), `forme` (celle de `forme_lecture`), `passages`
/// (décrits par `dedans.js` : `i`, `famille`, `fin_s`), `graine` (du morceau),
/// `fond` (la couleur de l'ambiance), `t` (la tête de lecture, en secondes),
/// `taille` (`[largeur, hauteur, densité]`), `pochette` (ses couleurs, de
/// `couleursPochette`, ou `null` : la manière peint alors avec les siennes). La toile est peinte jusqu'à `t` ;
/// un saut en arrière, une autre taille ou un autre morceau la recommencent.
function creerPeintre(cv) {
  const g = cv.getContext("2d");
  const p = { cle: "", T: 0, hasard: 1, o: null, lu: null, i: 0, passage: -1, fort: [-9, 0], attaque: [-9, 0] };

  function pas(m, forme, passages) {
    const t = p.T, { lu } = p;
    let fort = 0, attaque = 0;
    for (; p.i < lu.attaques.length && lu.attaques[p.i].t_s <= t; p.i++) {
      const a = lu.attaques[p.i], f = a.force / 255;
      if (a.grave) fort = Math.max(fort, 0.25 + 0.75 * f);
      else attaque = Math.max(attaque, 0.15 + 0.85 * f);
    }
    if (fort > 0) p.fort = [t, fort];
    if (attaque > 0) p.attaque = [t, attaque];
    const passage = passages.find((x) => t < x.fin_s) ?? passages.at(-1), neuf = passage.i !== p.passage;
    p.passage = passage.i;
    const energie = lire(forme.energie, t) / lu.fort;
    const hauteur = lu.clarte ? borne((lire(lu.clarte, t) - lu.bas) / Math.max(12, lu.haut - lu.bas)) : 0.5 + 0.3 * bruit(t * 0.35, 3);
    m.geste(p.o, {
      t, p: t / forme.duree_s, energie, medium: energie, hauteur, passage, neuf, fort, attaque: fort > 0 ? 0 : attaque,
      grave: p.fort[1] * Math.exp(-(t - p.fort[0]) * 6),
      aigu: borne(hauteur * energie * 0.5 + p.attaque[1] * Math.exp(-(t - p.attaque[0]) * 5) * 0.6),
    }, PAS_S * p.allure, forme.duree_s);
    p.T += PAS_S;
  }

  // `portrait` (`portrait.js`), facultatif : ce que l'application sait du
  // morceau hors de sa forme. Quand il se complète, la toile est reprise.
  return function peindre({ id, forme, passages, graine, fond: couleur, t, taille: [w, h, dpr], pochette = null, portrait = null }) {
    const m = MANIERES[id], large = Math.round(w * dpr), haut = Math.round(h * dpr);
    const cle = `${id}:${graine}:${forme.duree_s}:${large}x${haut}:${pochette ? "pochette" : ""}:${portrait?.signe ?? ""}`;
    ctx = g;
    tremble = portrait?.nervosite ?? 0;
    if (cle !== p.cle || t < p.T - 0.5) {
      cv.width = large;
      cv.height = haut;
      [W, H, M] = [large, haut, Math.min(large, haut)];
      hasard = (graine * 2654435761) >>> 0 || 1;
      Object.assign(p, { cle, T: 0, lu: preparer(forme), i: 0, passage: -1, fort: [-9, 0], attaque: [-9, 0] });
      p.o = { fond: couleur, pal: null, e: null, duree: forme.duree_s };
      p.o.pal = accorder(id, m.palettes[graine % m.palettes.length], pochette, portrait);
      // Le tempo presse ou retient la main, entre trois quarts et quatre tiers de son allure.
      p.allure = portrait?.bpm ? Math.max(0.75, Math.min(1.35, portrait.bpm / 110)) : 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      m.debut(p.o);
      patiner(portrait?.annee);
    } else {
      [W, H, M] = [large, haut, Math.min(large, haut)];
      hasard = p.hasard;
    }
    for (let n = 0; n < RATTRAPAGE && p.T < Math.min(t, forme.duree_s); n++) pas(m, forme, passages);
    m.fin?.(p.o);
    p.hasard = hasard;
    cv.dataset.peint = p.T.toFixed(1);
    cv.dataset.maniere = id;
  };
}

export { MANIERES, couleursPochette, creerPeintre };
