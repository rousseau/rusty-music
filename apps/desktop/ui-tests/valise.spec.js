// SPDX-License-Identifier: GPL-3.0-or-later
// Fumée du compagnon iOS « Rusty Valise » (`apps/mobile/ui/`) : la même page
// que sur l'iPhone, à sa taille, avec un Tauri simulé. Ce qui est contrôlé
// ici est ce qui fait la réactivité au doigt : l'écran répond avant le
// lecteur, un écran quitté ne reçoit plus rien, un message se voit toujours.
const { test, expect } = require("@playwright/test");
const path = require("path");

const PAGE = "file://" + path.resolve(__dirname, "../../mobile/ui/index.html");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

/** Un Tauri simulé : une valise de 30 albums, le catalogue d'un ordinateur,
 *  un lecteur qui retient ce qu'on lui demande. `lenteurs` (ms par commande)
 *  retarde une réponse, comme un lecteur occupé ou un ordinateur lointain. */
function fauxTauri(lenteurs) {
  const albums = Array.from({ length: 30 }, (_, i) => ({
    id: `a${i}`, album: `Album ${i}`, artiste: `Artiste ${String.fromCharCode(65 + (i % 26))}`,
    annee: 1990 + i, regle: i < 12 ? "recents" : "peu-ecoutes", pistes: 3,
  }));
  // Deux morceaux du même titre : seul celui qui joue est surligné.
  const pistes = (albumId) => ["Ouverture", "Reprise", "Ouverture"].map((titre, k) => ({
    id: Number(albumId.slice(1)) * 10 + k, titre, artiste: null, duree_ms: 180000 + k * 1000,
  }));
  const lecteur = { file: [], rang: null, pause: false };
  const appels = [];
  window.__APPELS__ = appels;
  window.__LENTEURS__ = lenteurs || {};
  const lecture = () => {
    if (lecteur.rang == null) return null;
    const p = lecteur.file[lecteur.rang];
    return {
      titre: p.titre, artiste: "Artiste", album: p.album, album_id: p.album_id, piste_id: p.id,
      rang: lecteur.rang, position_ms: 42000, duree_ms: p.duree_ms, pause: lecteur.pause,
    };
  };
  const reponses = {
    recevoir_passage: () => null,
    reprendre: () => ({ nom: "valise-2026-12-24", albums }),
    valises: () => [{ nom: "valise-2026-12-24", albums: albums.length, cree_le: 1 }],
    bibliotheque: () => [{ nom: ".bibliotheque", mac: "MacBook Pro de Test", albums: 30 }],
    ouvrir_valise: () => albums,
    selections: () => ({ rangees: [], playlists: [] }),
    pistes: ({ albumId }) => pistes(albumId),
    jouer: ({ albumId, rang }) => {
      lecteur.file = pistes(albumId).map((p) => ({ ...p, album_id: albumId, album: `Album ${albumId.slice(1)}` }));
      lecteur.rang = rang;
      lecteur.pause = false;
    },
    basculer_pause: () => { lecteur.pause = !lecteur.pause; },
    suivante: () => { if (lecteur.rang + 1 < lecteur.file.length) lecteur.rang += 1; },
    etat_lecture: lecture,
    file_lecture: () => ({ pistes: lecteur.file, rang: lecteur.rang, retirable: 2 }),
    mac_wifi: () => null,
    synchro_lancer: () => false,
    bibliotheque_lancer: () => false,
  };
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args = {}) => {
        appels.push({ cmd, args });
        const attente = window.__LENTEURS__[cmd];
        if (attente) await new Promise((r) => setTimeout(r, attente));
        const f = reponses[cmd];
        if (!f) throw `commande inconnue : ${cmd}`;
        return structuredClone(f(args) ?? null);
      },
    },
  };
}

async function ouvrir(page, lenteurs) {
  const erreurs = [];
  page.on("pageerror", (e) => erreurs.push(String(e)));
  await page.addInitScript(fauxTauri, lenteurs || {});
  await page.goto(PAGE);
  await expect(page.locator(".album").first()).toBeVisible();
  return erreurs;
}

/** Glisse un doigt de (x0, y) à (x1, y). */
async function glisser(page, x0, x1, y) {
  await page.evaluate(([a, b, yy]) => {
    const doigt = (x) => new Touch({ identifier: 1, target: document.body, clientX: x, clientY: yy });
    document.body.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [doigt(a)], changedTouches: [doigt(a)] }));
    document.body.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [doigt(b)] }));
  }, [x0, x1, y]);
}

const icone = (page, id) => page.locator(`#${id} use`).getAttribute("href");

test("la valise s'ouvre, un toucher lance l'album", async ({ page }) => {
  const erreurs = await ouvrir(page);
  await expect(page.locator(".album")).toHaveCount(30);
  await expect(page.locator(".bascule__choix")).toHaveText(["iPhone", "MacBook Pro"]);
  await expect(page.locator("#lecteur")).toBeHidden();

  await page.locator(".album__lire").first().click();
  await expect(page.locator("#lecteur")).toBeVisible();
  await expect(page.locator("#l-titre")).toHaveText("Ouverture");
  await expect(page.locator("body")).toHaveClass(/avec-lecteur/);
  // Ni ordinateur joignable ni catalogue ouvert : leurs boutons restent cachés.
  await expect(page.locator("#vers-mac")).toBeHidden();
  await expect(page.locator("#esprit")).toBeHidden();
  await expect(page.locator("#file")).toBeVisible();
  expect(erreurs).toEqual([]);
});

test("pause répond au toucher, sans attendre le lecteur", async ({ page }) => {
  await ouvrir(page, { basculer_pause: 1500 });
  await page.locator(".album__lire").first().click();
  await expect(page.locator("#lecteur")).toBeVisible();
  expect(await icone(page, "pause")).toBe("#i-pause");

  await page.locator("#pause").click();
  // Le lecteur n'a pas encore répondu : l'icône a déjà changé, et l'état
  // relu entre-temps (encore « en lecture ») ne la fait pas revenir.
  expect(await icone(page, "pause")).toBe("#i-lecture");
  await page.waitForTimeout(450);
  expect(await icone(page, "pause")).toBe("#i-lecture");
  await expect(page.locator("#pause")).toHaveAttribute("aria-label", "Lecture");
});

test("un bouton touché est occupé : un second toucher n'empile rien", async ({ page }) => {
  await ouvrir(page, { jouer: 600 });
  const lire = page.locator(".album__lire").first();
  await lire.click();
  await expect(lire).toHaveClass(/occupe/);
  await lire.dispatchEvent("click");
  await expect(lire).not.toHaveClass(/occupe/);
  const lances = await page.evaluate(() => window.__APPELS__.filter((a) => a.cmd === "jouer").length);
  expect(lances).toBe(1);
});

test("le morceau en cours est surligné par son identifiant", async ({ page }) => {
  await ouvrir(page);
  await page.locator(".album__ouvrir").first().click();
  await expect(page.locator(".piste")).toHaveCount(3);
  await page.locator(".piste").nth(2).click();
  // « Ouverture » est deux fois dans l'album : seule la troisième ligne joue.
  await expect(page.locator(".piste--en-cours")).toHaveCount(1);
  await expect(page.locator(".piste").nth(2)).toHaveClass(/piste--en-cours/);
  await page.locator("#suivante").click();
  await expect(page.locator(".piste--en-cours")).toHaveCount(1);
});

test("un écran quitté ne reçoit plus ses lignes", async ({ page }) => {
  await ouvrir(page, { pistes: 500 });
  await page.locator(".album__ouvrir").first().click();
  await expect(page.locator(".entete-album")).toBeVisible();
  await page.locator("#retour").click();
  await expect(page.locator(".album")).toHaveCount(30);
  await page.waitForTimeout(700);
  await expect(page.locator(".piste")).toHaveCount(0);
});

test("glisser depuis le bord gauche revient en arrière", async ({ page }) => {
  await ouvrir(page);
  // Sur la grille, pas de retour : le geste ne fait rien.
  await glisser(page, 5, 200, 400);
  await expect(page.locator(".album")).toHaveCount(30);

  await page.locator(".album__ouvrir").first().click();
  await expect(page.locator(".piste")).toHaveCount(3);
  // Parti du milieu de l'écran : ce n'est pas un retour.
  await glisser(page, 150, 350, 400);
  await expect(page.locator(".piste")).toHaveCount(3);
  await glisser(page, 5, 200, 400);
  await expect(page.locator(".album")).toHaveCount(30);
});

test("la file s'ouvre et se referme du même bouton", async ({ page }) => {
  await ouvrir(page);
  await page.locator(".album__lire").first().click();
  await page.locator("#file").click();
  await expect(page.locator(".piste-file")).toHaveCount(3);
  await page.locator("#file").click();
  await expect(page.locator(".album")).toHaveCount(30);
});

test("un message se voit où que soit le défilement", async ({ page }) => {
  await ouvrir(page);
  await page.locator(".album__lire").first().click();
  await expect(page.locator("#lecteur")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.evaluate(() => dire("Morceau indisponible"));
  const message = page.locator("#passage");
  await expect(message).toBeInViewport({ ratio: 1 });
  // Au-dessus du lecteur, pas dessous.
  const [m, l] = [await message.boundingBox(), await page.locator("#lecteur").boundingBox()];
  expect(m.y + m.height).toBeLessThanOrEqual(l.y);
  await message.click();
  await expect(message).toBeHidden();
});
