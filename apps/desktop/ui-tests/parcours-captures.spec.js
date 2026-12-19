// SPDX-License-Identifier: GPL-3.0-or-later
// Pas un test : captures du Parcours (`ui/js/parcours.js`) sur la collection
// fictive, une playlist ✦ à mi-parcours, chaque affichage, sur le portable.
//   PARCOURS=/dossier npx playwright test parcours-captures
const path = require("node:path");
const { test, expect } = require("@playwright/test");
const { ouvrir, versAlbums } = require("./outils");
const { fixturesCollection, donneesCollection, PISTES } = require("./collection-fictive");

const DOSSIER = process.env.PARCOURS;
test.skip(!DOSSIER, "captures seulement (PARCOURS=dossier)");

// Une dérive qui passe d'une famille à l'autre, comme `path_album`.
const DERIVE = [0, 3, 9, 14, 20, 27, 31, 38, 44, 50, 57, 63, 70, 76, 82, 88]
  .map((i) => PISTES[i % PISTES.length]);

for (const theme of ["sombre", "clair"]) {
  test(`parcours, thème ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1512, height: 912 });
    await page.addInitScript((t) => localStorage.setItem("rusty-music.theme", t), theme);
    const fx = {
      ...fixturesCollection,
      path_album: DERIVE,
      prepare_graph: null,
      graph_progress: null,
      playback_state: (_, e) => ({
        current: e.file?.[6] ?? null, paused: !e.file, finished: false,
        position_ms: e.file ? 150_000 : 0, remaining: e.file ? e.file.length - 7 : 0,
        volume: 1, repetition: "aucune", alea: false, verrou: 0, ignorees: [],
        minuteur: null, stems: false, sortie_muette: false,
      }),
    };
    await ouvrir(page, fx, donneesCollection);
    await versAlbums(page);
    await page.locator("#grille .album__pochette--pleine").first().waitFor();
    const carte = page.locator("#grille .album").first();
    await carte.hover();
    await carte.locator(".album__alchimie").click();
    await expect(page.locator("#parcours-vue")).toBeVisible({ timeout: 15000 });
    await expect(page.locator("#fil-titre")).toHaveText("Parcours");
    for (const a of ["ruban", "constellation", "artistes", "pochette"]) {
      await page.click(`[data-parcours="${a}"]`);
      await page.waitForTimeout(a === "pochette" ? 2500 : 1200);
      await page.screenshot({ path: path.join(DOSSIER, `parcours-${a}-${theme}.png`) });
    }
    // Constellation zoomée (molette) autour du centre.
    await page.click('[data-parcours="constellation"]');
    const b = await page.locator("#parcours-canevas").boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    for (let k = 0; k < 6; k++) await page.mouse.wheel(0, -120);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(DOSSIER, `parcours-constellation-zoom-${theme}.png`) });
    // « ← » ramène à la grille d'où l'on venait.
    await page.click("#retour");
    await expect(page.locator("#grille")).toBeVisible();
  });
}
