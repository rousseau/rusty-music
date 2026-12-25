// SPDX-License-Identifier: GPL-3.0-or-later
// Les fils du temps : la grille d'artistes en frise. Un fil par artiste, tendu
// de son premier à son dernier album ; une perle par album, grosse comme son
// nombre de morceaux. Les artistes sont rangés par premier album : la
// bibliothèque se lit en diagonale, des plus anciens aux derniers venus.
// HTML et CSS seulement : le fil se tend une fois à l'arrivée
// (`.fils__fil`), et pas du tout sous `prefers-reduced-motion`.

/// Les bornes de l'axe : de la décennie du 2ᵉ centile (une réédition datée 1920
/// n'écrase pas toute la frise) à l'année la plus récente.
function bornes(annees) {
  const tri = [...annees].sort((a, b) => a - b);
  if (tri.length === 0) return [1960, new Date().getFullYear()];
  const bas = Math.floor(tri[Math.floor(tri.length * 0.02)] / 10) * 10;
  const haut = tri[tri.length - 1] + 1;
  return [Math.min(bas, haut - 10), haut];
}

function el(classe, parent) {
  const d = document.createElement("div");
  d.className = classe;
  parent?.appendChild(d);
  return d;
}

/// Dessine la frise dans `conteneur`. `artistes` : les lignes de la grille ;
/// `albumsDe(artiste)` : ses albums (`name`, `year`, `tracks`) ; `teinte(nom)` ;
/// `estompe(artiste)` : hors filtre (Règle 2 : estompé, jamais retiré) ;
/// `ouvrir(artiste)` : le clic.
function dessinerFils(conteneur, artistes, { albumsDe, teinte, estompe, ouvrir }) {
  const rangs = artistes.map((a) => {
    const albums = albumsDe(a).filter((x) => x.year).sort((x, y) => x.year - y.year);
    return { a, albums, debut: albums[0]?.year ?? null };
  });
  const [min, max] = bornes(rangs.flatMap((r) => r.albums.map((x) => x.year)));
  const x = (an) => (100 * (Math.max(min, Math.min(max, an)) - min)) / (max - min);
  rangs.sort((p, q) =>
    (p.debut ?? 9999) - (q.debut ?? 9999) || p.a.name.localeCompare(q.a.name, "fr"));

  conteneur.replaceChildren();
  const axe = el("fils__axe", conteneur);
  const regles = el("fils__regles", conteneur);
  for (let an = Math.ceil(min / 10) * 10; an < max; an += 10) {
    const t = el("fils__decennie", axe);
    t.style.left = `${x(an)}%`;
    t.textContent = an;
    el("fils__regle", regles).style.left = `${x(an)}%`;
  }

  const corps = el("fils__corps", conteneur);
  rangs.forEach((r, i) => {
    const rang = el("fils__rang", corps);
    rang.classList.toggle("fils__rang--estompe", estompe(r.a));
    rang.style.setProperty("--teinte", teinte(r.a.name));
    rang.style.setProperty("--rang", Math.min(i, 60));
    rang.addEventListener("click", () => ouvrir(r.a));
    const nom = el("fils__nom", rang);
    nom.textContent = r.a.name;
    if (r.debut == null) {
      // Aucun album daté : le nom seul, au bout de la frise.
      rang.classList.add("fils__rang--sans-date");
      nom.style.right = "0";
      return;
    }
    const g = x(r.debut);
    const d = x(r.albums[r.albums.length - 1].year);
    nom.style.right = `${100 - g}%`;
    const fil = el("fils__fil", rang);
    fil.style.left = `${g}%`;
    fil.style.width = `${d - g}%`;
    for (const alb of r.albums) {
      const p = el("fils__perle", rang);
      p.style.left = `${x(alb.year)}%`;
      p.style.setProperty("--d", `${Math.min(12, 4 + Math.sqrt(alb.tracks || 1) * 1.6).toFixed(1)}px`);
      p.title = `${alb.name} · ${alb.year} · ${alb.tracks} morceau${alb.tracks > 1 ? "x" : ""}`;
    }
  });
}

export { bornes, dessinerFils };
