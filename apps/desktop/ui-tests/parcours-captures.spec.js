// SPDX-License-Identifier: GPL-3.0-or-later
// Pas un test : captures du Parcours (`ui/js/parcours.js`) sur la collection
// fictive, une playlist ✦ à mi-parcours, chaque affichage et ses gestes, sur
// le portable.
//   PARCOURS=/dossier npx playwright test parcours-captures
const path = require("node:path");
const { test, expect } = require("@playwright/test");
const { ouvrir, versAlbums } = require("./outils");
const { fixturesCollection, donneesCollection, PISTES, ALBUMS } = require("./collection-fictive");

const DOSSIER = process.env.PARCOURS;
test.skip(!DOSSIER, "captures seulement (PARCOURS=dossier)");

// Une dérive qui passe d'une famille à l'autre, comme `path_album`. Les
// artistes ont un identifiant MusicBrainz fictif (pour « Autour »).
const mbid = (nom) => `mbid-${nom.toLowerCase().replace(/\W+/g, "-")}`;
const DERIVE = [0, 3, 9, 14, 20, 27, 31, 38, 44, 50, 57, 63, 70, 76, 82, 88]
  .map((i) => ({ ...PISTES[i % PISTES.length], artist_mbid: mbid(PISTES[i % PISTES.length].artist) }));
const NOMS = [...new Set(PISTES.map((p) => p.artist))];

// La tête de lecture se règle depuis le test (`window.__TETE__`).
const fx = {
  ...fixturesCollection,
  path_album: DERIVE,
  // La traversée : trois étapes, la dernière chez l'artiste visé.
  path: [2, 4, 0].map((k) => PISTES.find((p) => p.artist === NOMS[k])),
  prepare_graph: null,
  graph_progress: null,
  // « Autour » : des voisins, des liens et des crédits, fictifs.
  artists: NOMS.map((n) => ({ name: n, mbid: mbid(n), tracks: 5, albums: 2 })),
  // (Les fixtures passent dans la page en texte : des valeurs, pas de fermetures.)
  search_albums: ALBUMS.map((x, i) => ({ id: i + 1, name: x.name, artist: x.artist })),
  album_ring: {
    focal: null,
    // Autour du 4e album de la grille (celui que lance le test « autour »).
    voisins: ALBUMS.filter((x) => x !== ALBUMS[3]).slice(0, 11).map((x, i) => ({
      id: String(i + 100), name: x.name, artist: x.artist, famille: null, famille_secondaire: null,
      path: x.path, duree_ms: 2_400_000, annee: x.year, avant: x.year < ALBUMS[3].year, distance: 0.2 + i * 0.07,
    })),
  },
  // Les autres versions du morceau en cours : un live, une démo, deux chez d'autres.
  autres_versions: [
    [ALBUMS[6], ALBUMS[3].artist, " (Live)", ["live"], true, false],
    [ALBUMS[9], ALBUMS[3].artist, " (Demo)", ["demo"], true, false],
    [ALBUMS[1], ALBUMS[1].artist, "", [], false, true],
    [ALBUMS[12], NOMS[5], "", [], false, false],
  ].map(([x, artist, suffixe, natures, meme_artiste, confirmee], i) => ({
    piste: {
      id: 9000 + i, path: x.path, artist, title: `${PISTES.filter((p) => p.album === ALBUMS[3].name)[1].title}${suffixe}`,
      album: x.name, track_no: 1, year: x.year, duration_ms: 201_000 + i * 17_000, artist_mbid: null,
    },
    natures, meme_artiste, confirmee, enregistrement: null,
  })),
  artistes_proches: NOMS.filter((n) => n !== ALBUMS[3].artist).slice(3, 9).map((n, i) => [n, 0.1 * i]),
  artist_links: [
    [mbid(NOMS[2]), NOMS[2], "collaboration"],
    [mbid(NOMS[5]), NOMS[5], "member of band"],
    ["mbid-ailleurs", "Odile Marchetti", "teacher"],
    ["mbid-ailleurs-2", "Le Quintette du Port", "supporting musician"],
  ],
  influences_artiste: {
    qid: "Q0",
    liste: [
      { sens: "influence_par", qid: "Q1", nom: NOMS[7], mbid: mbid(NOMS[7]) },
      { sens: "influence_par", qid: "Q2", nom: "Nina Simone", mbid: null },
      { sens: "influence_par", qid: "Q3", nom: "Can", mbid: null },
      { sens: "a_influence", qid: "Q4", nom: NOMS[1], mbid: mbid(NOMS[1]) },
      { sens: "a_influence", qid: "Q5", nom: "Les Rivages Lents", mbid: null },
    ],
  },
  credits_piste: [
    { personne: "Anaïs Fournel", role: "Contrebasse", pistes: "", discogs_artist_id: null },
    { personne: "Théo Vasseur", role: "Producteur", pistes: "", discogs_artist_id: null },
  ],
  playback_state: (_, e) => {
    const t = window.__TETE__ ?? { rang: 6, ms: 150_000 };
    return {
      current: e.file?.[t.rang] ?? null, paused: !e.file, finished: false,
      position_ms: e.file ? t.ms : 0, remaining: e.file ? e.file.length - t.rang - 1 : 0,
      volume: 1, repetition: "aucune", alea: false, verrou: 0, ignorees: [],
      minuteur: null, stems: false, sortie_muette: false,
    };
  },
};

async function lancerDerive(page, theme) {
  await page.setViewportSize({ width: 1512, height: 912 });
  await page.addInitScript((t) => localStorage.setItem("rusty-music.theme", t), theme);
  await ouvrir(page, fx, donneesCollection);
  await versAlbums(page);
  await page.locator("#grille .album__pochette--pleine").first().waitFor();
  const carte = page.locator("#grille .album").first();
  await carte.hover();
  await carte.locator(".album__alchimie").click();
  await expect(page.locator("#parcours-vue")).toBeVisible({ timeout: 15000 });
}

const capture = (page, nom, theme) => page.screenshot({ path: path.join(DOSSIER, `${nom}-${theme}.png`) });

for (const theme of ["sombre", "clair"]) {
  test(`parcours, thème ${theme}`, async ({ page }) => {
    test.setTimeout(240_000);
    await lancerDerive(page, theme);

    // Dedans : la forme du morceau en cours.
    await page.click('[data-parcours="dedans"]');
    await page.waitForTimeout(900);
    await capture(page, "parcours-dedans", theme);

    // Constellation : les voisins, puis l'un d'eux au centre.
    await page.click('[data-parcours="constellation"]');
    await page.waitForTimeout(1500);
    await capture(page, "parcours-constellation", theme);
    await page.locator(".ciel__astre:not(.ciel__astre--centre)").first().click({ force: true });
    await page.waitForTimeout(1500);
    await capture(page, "parcours-constellation-clic", theme);

    // Artistes : les cartes, une carte dépliée, le survol (▶ et ×).
    await page.click('[data-parcours="artistes"]');
    await page.waitForTimeout(900);
    await page.locator(".parcours-artiste__deplier").nth(4).click();
    await page.locator(".parcours-artiste").nth(6).hover();
    await page.waitForTimeout(400);
    await capture(page, "parcours-artistes", theme);
    const cartes = page.locator(".parcours-artiste--mobile");
    const n = await cartes.count();
    await cartes.nth(n - 1).dragTo(cartes.nth(0));
    await expect(page.locator("#parcours-message")).toContainText("passe avant");
    await page.waitForTimeout(500);
    await capture(page, "parcours-artistes-glisse", theme);

    // Pochette : le disque, à peine gravé, à moitié, presque entier.
    await page.click('[data-parcours="pochette"]');
    const rang6 = await page.evaluate(() => 6);
    const duree = DERIVE[rang6].duration_ms;
    for (const [nom, ms] of [["debut", 8_000], ["milieu", 35_000], ["finie", Math.min(duree * 0.7, 100_000)], ["fin", duree - 4_000]]) {
      await page.evaluate((t) => { window.__TETE__ = t; }, { rang: 6, ms });
      await page.waitForTimeout(nom === "fin" ? 2600 : 1800);
      await capture(page, `parcours-pochette-${nom}`, theme);
    }
    await page.click("#retour");
    await expect(page.locator("#grille")).toBeVisible();
  });
}

// Autour : un album lancé depuis sa pochette.
for (const theme of ["sombre", "clair"]) test(`parcours, autour d'un album, thème ${theme}`, async ({ page }) => {
  await page.addInitScript((t) => localStorage.setItem("rusty-music.theme", t), theme);
  await page.setViewportSize({ width: 1512, height: 912 });
  const fx2 = {
    ...fx,
    playback_state: (_, e) => ({
      current: e.file?.[1] ?? null, paused: !e.file, finished: false, position_ms: 60_000,
      remaining: 3, volume: 1, repetition: "aucune", alea: false, verrou: 0, ignorees: [],
      minuteur: null, stems: false, sortie_muette: false,
    }),
  };
  fx2.tracks_of_album = (a) => window.__DONNEES__.PISTES.filter((p) => p.album === a.album)
    .map((p) => ({ ...p, artist_mbid: `mbid-${p.artist.toLowerCase().replace(/\W+/g, "-")}` }));
  await ouvrir(page, fx2, donneesCollection);
  await versAlbums(page);
  await page.locator("#grille .album__pochette--pleine").first().waitFor();
  await page.locator("#grille .album__lecture").nth(3).click({ force: true });
  await expect(page.locator("#parcours-autour")).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".parcours-autour__section")).toHaveCount(7);
  // Les racines : une branche par influence, les artistes de la bibliothèque cliquables.
  await expect(page.locator(".parcours-racines__branche")).toHaveCount(5);
  await expect(page.locator("button.parcours-racines__noeud")).toHaveCount(2);
  await expect(page.locator(".parcours-racines__sens--bas")).toHaveText("a été influencé par");
  await page.waitForTimeout(800);
  await page.locator(".parcours-version").first().hover();
  await page.waitForTimeout(200);
  await capture(page, "parcours-autour-versions", theme);
  await page.locator(".parcours-autour__album:not(.parcours-version)").nth(2).hover();
  await page.waitForTimeout(300);
  await capture(page, "parcours-autour", theme);
  await page.locator(".parcours-autour__album:not(.parcours-version)").nth(2).locator(".parcours-autour__ensuite").click();
  await expect(page.locator("#parcours-message")).toContainText("passera juste après");
  await page.waitForTimeout(300);
  await capture(page, "parcours-autour-ensuite", theme);
  // La traversée : un artiste nommé, son chemin passe après le morceau en cours.
  await page.locator(".parcours-traversee__champ").fill(NOMS[0]);
  await page.locator(".parcours-traversee__champ").press("Enter");
  await expect(page.locator("#parcours-message")).toContainText(`vers ${NOMS[0]}`);
  await expect(page.locator(".parcours-traversee__fil .parcours-autour__artiste").last()).toHaveText(NOMS[0]);
  await page.locator(".parcours-traversee").scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await capture(page, "parcours-autour-traversee", theme);
});
