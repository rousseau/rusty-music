// « Pochette » : le son grave la pochette en disque (25 déc. 2026). Un
// affichage du Parcours (`parcours.js`).
//
// La version d'avant repeignait la pochette par touches, puis plus rien ne
// bougeait. Ici le disque tourne sous une aiguille fixe, et chaque tour grave un
// anneau de plus : quatre sillons (deux sur un petit disque) par tour, du grave (dehors) à l'aigu. Un
// sillon est épais où la pochette le demande et où le son est fort : l'image
// vient des deux. À la fin, chaque morceau laisse un disque qui n'est qu'à lui.
// Clic : aller à cet instant.
//
// Le son est lu dans le spectrogramme de la barre de lecture : rien de neuf
// côté moteur.
//
// Hors de la chaîne d'exécution (`main.js`), comme `dedans.js`.
import { borne, entre } from "./plantes.js";

const TOUR = 2 * Math.PI;
const TOURS = 22;
const DEDANS = 0.27; // le rond central, en part du rayon
const AIGUILLE = -0.42; // où l'aiguille se pose, en radians

const etat = { cle: "", grave: null, vierge: null, geo: null, survol: null, arrivee: 0, piste: "" };

/// Une couleur `#rrggbb` en trois nombres.
const rvb = (c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16));

/// Grave tout le disque d'avance, large de `n` pixels : `grave`, joué ;
/// `vierge`, ce qui reste à venir. L'angle 0 est le début de chaque tour.
function graver(img, spectre, m, n) {
  const SILLONS = n < 560 ? 2 : 4; // sur un petit disque, plus fins ils se brouillent
  const T = 180, petit = document.createElement("canvas");
  petit.width = petit.height = T;
  const gp = petit.getContext("2d", { willReadFrequently: true });
  if (img) {
    const c = Math.min(img.width, img.height);
    gp.drawImage(img, (img.width - c) / 2, (img.height - c) / 2, c, c, 0, 0, T, T);
  } else {
    // Sans pochette : les encres de l'ambiance.
    const d = gp.createConicGradient(0.6, T / 2, T / 2);
    [0, 1, 2, 0].forEach((k, i) => d.addColorStop(i / 3, m.encres[k]));
    gp.fillStyle = d;
    gp.fillRect(0, 0, T, T);
  }
  const px = gp.getImageData(0, 0, T, T).data;
  const fond = rvb(m.fond), texte = rvb(m.texte), sombre = fond[0] + fond[1] + fond[2] < 380;
  const papier = fond.map((v, k) => entre(v, texte[k], sombre ? 0.05 : 0.04));
  // Le spectre, une bande par sillon ; la première ligne est l'aigu.
  const bandes = Array.from({ length: SILLONS }, () => new Float32Array(spectre?.largeur ?? 1).fill(0.4));
  if (spectre) {
    const parBande = spectre.hauteur / SILLONS;
    bandes.forEach((b, k) => {
      let fort = 1e-6;
      for (let x = 0; x < spectre.largeur; x++) {
        let s = 0;
        const bas = Math.floor(spectre.hauteur - (k + 1) * parBande), haut = Math.floor(spectre.hauteur - k * parBande);
        for (let y = bas; y < haut; y++) s += spectre.pixels[y * spectre.largeur + x];
        b[x] = s / (haut - bas);
        fort = Math.max(fort, b[x]);
      }
      for (let x = 0; x < b.length; x++) b[x] /= fort;
    });
  }
  const A = new ImageData(n, n), B = new ImageData(n, n), R = n / 2, large = (1 - DEDANS) / TOURS;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (x + 0.5 - R) / R, dy = (y + 0.5 - R) / R, r = Math.hypot(dx, dy);
      if (r > 1 || r < DEDANS) continue;
      const i = (y * n + x) * 4, angle = (Math.atan2(dy, dx) / TOUR + 1) % 1, q = (1 - r) / large, tour = Math.floor(q);
      const s = (q - tour) * SILLONS, k = Math.min(SILLONS - 1, Math.floor(s)), b = bandes[k];
      const u = ((tour + angle) / TOURS) * (b.length - 1), a = Math.floor(u), son = entre(b[a], b[Math.min(b.length - 1, a + 1)], u - a);
      const j = (Math.min(T - 1, Math.floor((dy * 0.5 + 0.5) * T)) * T + Math.min(T - 1, Math.floor((dx * 0.5 + 0.5) * T))) * 4;
      const lum = (px[j] * 0.3 + px[j + 1] * 0.59 + px[j + 2] * 0.11) / 255, ton = sombre ? lum : 1 - lum;
      const epais = borne(0.16 + 0.5 * ton + 0.62 * (son - 0.35), 0.07, 0.96);
      // L'encre du sillon, bord adouci d'un pixel.
      const doux = Math.max(0.08, (SILLONS * 1.3) / (large * R)), encre = borne((epais - Math.abs(s - k - 0.5) * 2) / doux + 0.5);
      const fin = borne((0.14 + 0.3 * ton - Math.abs(s - k - 0.5) * 2) / doux + 0.5);
      const bord = borne((1 - r) * R) * 255;
      const moyen = (px[j] + px[j + 1] + px[j + 2]) / 3;
      for (let c = 0; c < 3; c++) {
        // La couleur de la pochette, un peu plus vive, tirée vers l'encre lisible.
        const vive = borne(entre(moyen + (px[j + c] - moyen) * 1.45, texte[c], sombre ? 0.22 : 0.16), 0, 255);
        A.data[i + c] = entre(papier[c], vive, encre);
        B.data[i + c] = entre(papier[c], texte[c], fin * 0.26);
      }
      A.data[i + 3] = B.data[i + 3] = bord;
    }
  }
  const toile = (d) => {
    const c = document.createElement("canvas");
    c.width = c.height = n;
    c.getContext("2d").putImageData(d, 0, 0);
    return c;
  };
  return [toile(A), toile(B)];
}

/// Dessine le disque : `piste`, le morceau ; `f`, la part jouée ; `img`, sa
/// pochette (ou `null`) ; `spectre`, celui de la barre de lecture.
function empreinte(g, W, H, { piste, f, img, spectre, m, calme }) {
  const dpr = window.devicePixelRatio || 1, etroit = W < 620;
  const R = etroit ? Math.min(W * 0.42, H * 0.34) : Math.min(H * 0.455, W * 0.33);
  const cx = etroit ? W / 2 : W - R - Math.max(46, W * 0.07), cy = etroit ? H - R - 34 : H / 2, n = Math.round(2 * R * Math.min(2, dpr));
  const cle = `${piste.path}:${n}:${m.id}:${!!img}:${spectre ? spectre.largeur : 0}`;
  if (etat.cle !== cle || etat.spectre !== spectre) {
    [etat.grave, etat.vierge] = graver(img, spectre, m, n);
    etat.cle = cle;
    etat.spectre = spectre;
  }
  const h = performance.now();
  if (etat.piste !== piste.path) {
    etat.piste = piste.path;
    etat.arrivee = h;
  }
  const vient = calme ? 1 : borne((h - etat.arrivee) / 900), pose = 1 - (1 - vient) ** 3;
  const place = borne(f) * TOURS, tour = Math.min(TOURS - 1, Math.floor(place)), angle = (place - tour) * TOUR;
  const large = (R * (1 - DEDANS)) / TOURS, tourne = AIGUILLE - angle;
  etat.geo = { cx, cy, R, tourne };

  g.save();
  g.translate(cx + (1 - pose) * W * 0.4, cy);
  g.globalAlpha = pose;
  // L'ombre du disque sur le papier.
  g.fillStyle = "#000";
  for (const [d, a] of [[1.022, 0.1], [1.01, 0.16]]) {
    g.globalAlpha = a * pose;
    g.beginPath();
    g.arc(R * 0.012, R * 0.022, R * d, 0, TOUR);
    g.fill();
  }
  g.globalAlpha = pose;
  g.rotate(tourne - (1 - pose) * 2);
  g.drawImage(etat.vierge, -R, -R, 2 * R, 2 * R);
  // Ce qui est gravé : les tours finis, et le début de celui-ci.
  g.save();
  g.beginPath();
  g.arc(0, 0, R + 1, 0, TOUR);
  g.arc(0, 0, R - tour * large, TOUR, 0, true);
  g.moveTo(R - tour * large, 0);
  g.arc(0, 0, R - tour * large, 0, angle);
  g.arc(0, 0, R - (tour + 1) * large, angle, 0, true);
  g.closePath();
  g.clip();
  g.drawImage(etat.grave, -R, -R, 2 * R, 2 * R);
  g.restore();
  // Le rond central : la pochette elle-même.
  const r = R * DEDANS * 0.94;
  g.save();
  g.beginPath();
  g.arc(0, 0, r, 0, TOUR);
  g.clip();
  if (img) {
    const c = Math.min(img.width, img.height);
    g.drawImage(img, (img.width - c) / 2, (img.height - c) / 2, c, c, -r, -r, 2 * r, 2 * r);
  } else {
    g.fillStyle = m.accent;
    g.fillRect(-r, -r, 2 * r, 2 * r);
  }
  g.restore();
  g.fillStyle = m.fond;
  g.beginPath();
  g.arc(0, 0, R * 0.018, 0, TOUR);
  g.fill();
  g.restore();

  // Le reflet, qui ne tourne pas : c'est la pièce qui l'éclaire.
  if (pose === 1) {
    const reflet = g.createConicGradient(-0.9, cx, cy);
    for (const [u, a] of [[0, 0], [0.06, 0.13], [0.13, 0], [0.5, 0], [0.56, 0.1], [0.63, 0], [1, 0]]) reflet.addColorStop(u, `rgba(255,255,255,${a})`);
    g.fillStyle = reflet;
    g.beginPath();
    g.arc(cx, cy, R, 0, TOUR);
    g.arc(cx, cy, R * DEDANS, 0, TOUR, true);
    g.fill();
  }
  // Le bras, qui avance vers le centre.
  const ra = R - (tour + 0.5) * large, ax = cx + Math.cos(AIGUILLE) * ra, ay = cy + Math.sin(AIGUILLE) * ra;
  const px = Math.min(W - 20, cx + R * 1.1), py = cy - R * 0.93;
  g.strokeStyle = g.fillStyle = m.texte;
  g.lineCap = g.lineJoin = "round";
  g.lineWidth = Math.max(2, R * 0.013);
  g.beginPath();
  g.moveTo(px, py);
  g.quadraticCurveTo(px + R * 0.02, entre(py, ay, 0.62), ax, ay);
  g.stroke();
  g.beginPath();
  g.arc(px, py, R * 0.036, 0, TOUR);
  g.fill();
  g.fillStyle = m.accent;
  g.beginPath();
  g.arc(ax, ay, Math.max(3.5, R * 0.018), 0, TOUR);
  g.fill();
  // L'instant visé par la souris.
  if (etat.survol != null) {
    const u = etat.survol * TOURS, k = Math.min(TOURS - 1, Math.floor(u)), b = (u - k) * TOUR + tourne, rr = R - (k + 0.5) * large;
    g.strokeStyle = m.accent;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx + Math.cos(b) * rr, cy + Math.sin(b) * rr, Math.max(5, large * 0.7), 0, TOUR);
    g.stroke();
  }
}

/// La part du morceau gravée au point (x, y) du disque ; `null` à côté.
function instantDisque(x, y) {
  if (!etat.geo) return null;
  const { cx, cy, R, tourne } = etat.geo, r = Math.hypot(x - cx, y - cy) / R;
  if (r > 1 || r < DEDANS) return null;
  const tour = Math.min(TOURS - 1, Math.floor((1 - r) / ((1 - DEDANS) / TOURS)));
  const a = (((Math.atan2(y - cy, x - cx) - tourne) / TOUR) % 1 + 1) % 1;
  return (tour + a) / TOURS;
}
const viser = (f) => { etat.survol = f; };

export { empreinte, instantDisque, viser };
