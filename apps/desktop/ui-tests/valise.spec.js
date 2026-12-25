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
  // Le deuxième morceau est d'un invité : son nom s'affiche sous le titre.
  const pistes = (albumId) => ["Ouverture", "Reprise", "Ouverture"].map((titre, k) => ({
    id: Number(albumId.slice(1)) * 10 + k, titre, artiste: k === 1 ? "Invité" : null, duree_ms: 180000 + k * 1000,
  }));
  const lecteur = { file: [], rang: null, pause: false, alea: false, repetition: "aucune" };
  const appels = [];
  window.__APPELS__ = appels;
  window.__LENTEURS__ = lenteurs || {};
  const lecture = () => {
    if (lecteur.rang == null) return null;
    const p = lecteur.file[lecteur.rang];
    return {
      titre: p.titre, artiste: "Artiste", album: p.album, album_id: p.album_id, piste_id: p.id,
      rang: lecteur.rang, position_ms: lecteur.position ?? 42000, duree_ms: p.duree_ms, pause: lecteur.pause,
      alea: lecteur.alea, repetition: lecteur.repetition,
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
    basculer_alea: () => { lecteur.alea = !lecteur.alea; return lecteur.alea; },
    changer_repetition: () => {
      lecteur.repetition = { aucune: "toutes", toutes: "une", une: "aucune" }[lecteur.repetition];
      return lecteur.repetition;
    },
    aller_a: ({ positionMs }) => { lecteur.position = positionMs; },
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

/** Déplie le lecteur (barre basse → lecteur complet). */
async function deplier(page) {
  await page.locator("#l-piste").click();
  await expect(page.locator("#lecteur")).toHaveClass(/lecteur--deplie/);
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
  // Ni ordinateur joignable ni catalogue ouvert : leurs boutons restent
  // cachés, même lecteur déplié.
  await deplier(page);
  await expect(page.locator("#vers-mac")).toBeHidden();
  await expect(page.locator("#esprit")).toBeHidden();
  await expect(page.locator("#file")).toBeVisible();
  expect(erreurs).toEqual([]);
});

test("pause répond au toucher, sans attendre le lecteur", async ({ page }) => {
  await ouvrir(page, { basculer_pause: 1500 });
  await page.locator(".album__lire").first().click();
  await expect(page.locator("#lecteur")).toBeVisible();
  expect(await icone(page, "c-pause")).toBe("#i-pause");

  await page.locator("#c-pause").click();
  // Le lecteur n'a pas encore répondu : l'icône a déjà changé, et l'état
  // relu entre-temps (encore « en lecture ») ne la fait pas revenir. Le
  // bouton du lecteur déplié suit celui de la barre.
  expect(await icone(page, "c-pause")).toBe("#i-lecture");
  await page.waitForTimeout(450);
  expect(await icone(page, "c-pause")).toBe("#i-lecture");
  expect(await icone(page, "pause")).toBe("#i-lecture");
  await expect(page.locator("#c-pause")).toHaveAttribute("aria-label", "Lecture");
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
  await page.locator("#c-suivante").click();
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
  await deplier(page);
  await page.locator("#file").click();
  await expect(page.locator(".piste-file")).toHaveCount(3);
  // Changer d'écran replie le lecteur.
  await expect(page.locator("#lecteur")).not.toHaveClass(/lecteur--deplie/);
  await deplier(page);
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

test("le lecteur est une barre basse, qui se déplie et se replie", async ({ page }) => {
  await ouvrir(page);
  await page.locator(".album__lire").first().click();
  const lecteur = page.locator("#lecteur");
  await expect(lecteur).toBeVisible();
  // Repliée : pochette, titre, pause et suivante ; ni curseur ni précédente.
  const barre = await lecteur.boundingBox();
  expect(barre.height).toBeLessThan(80);
  await expect(page.locator("#c-pause")).toBeVisible();
  await expect(page.locator("#c-suivante")).toBeVisible();
  await expect(page.locator("#l-curseur")).toBeHidden();
  await expect(page.locator("#precedente")).toBeHidden();
  // Le contenu ne réserve que la place de la barre.
  const marge = await page.evaluate(() => parseFloat(getComputedStyle(document.getElementById("contenu")).paddingBottom));
  expect(marge).toBeLessThan(120);

  await deplier(page);
  await expect(page.locator("#l-curseur")).toBeVisible();
  await expect(page.locator("#precedente")).toBeVisible();
  await expect(page.locator("#c-pause")).toBeHidden();
  await expect(page.locator("#l-piste")).toHaveAttribute("aria-expanded", "true");

  // La poignée le replie ; faire défiler la page aussi.
  await page.locator("#l-replier").click();
  await expect(lecteur).not.toHaveClass(/lecteur--deplie/);
  await deplier(page);
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect(lecteur).not.toHaveClass(/lecteur--deplie/);

  // Déplié, toucher le titre mène à l'album du morceau.
  await deplier(page);
  await page.locator("#l-piste").click();
  await expect(page.locator(".entete-album__nom")).toHaveText("Album 0");
  await expect(lecteur).not.toHaveClass(/lecteur--deplie/);
});

test("la valise de l'iPhone se cherche", async ({ page }) => {
  await ouvrir(page);
  const champ = page.locator(".recherche");
  await expect(champ).toBeVisible();
  await champ.fill("album 2");
  // « Album 2 » et « Album 20 » à « Album 29 ».
  await expect(page.locator(".album")).toHaveCount(11);
  await champ.fill("artiste z");
  await expect(page.locator(".album")).toHaveCount(1);
  await champ.fill("introuvable");
  await expect(page.locator(".album")).toHaveCount(0);
  await expect(page.locator(".vide")).toContainText("introuvable");
  await champ.fill("");
  await expect(page.locator(".album")).toHaveCount(30);
});

test("les grilles demandent la vignette, l'album la pochette entière", async ({ page }) => {
  await ouvrir(page);
  const grille = await page.locator(".album__pochette").first().evaluate((i) => i.dataset.album);
  expect(grille).toBe("a0");
  // L'adresse posée sur une vignette de la grille passe par `petite/`.
  const adresses = await page.evaluate(() => [pochette("a0", true), pochette("a0")]);
  expect(adresses).toEqual(["pochette://localhost/petite/a0", "pochette://localhost/a0"]);
});

test("aléatoire et répétition répondent au toucher et suivent le lecteur", async ({ page }) => {
  await ouvrir(page, { basculer_alea: 400, changer_repetition: 400 });
  await page.locator(".album__lire").first().click();
  await deplier(page);
  const alea = page.locator("#alea");
  const repetition = page.locator("#repetition");
  await expect(alea).toHaveAttribute("aria-pressed", "false");

  await alea.click();
  // Avant la réponse du lecteur.
  expect(await alea.getAttribute("aria-pressed")).toBe("true");
  await page.waitForTimeout(700);
  await expect(alea).toHaveAttribute("aria-pressed", "true");

  await repetition.click();
  expect(await icone(page, "repetition")).toBe("#i-repeter");
  expect(await repetition.getAttribute("aria-pressed")).toBe("true");
  await page.waitForTimeout(700);
  await repetition.click();
  expect(await icone(page, "repetition")).toBe("#i-repeter-une");
  await expect(repetition).toHaveAttribute("aria-label", "Répéter : ce morceau");
  await page.waitForTimeout(700);
  await repetition.click();
  await page.waitForTimeout(700);
  await expect(repetition).toHaveAttribute("aria-pressed", "false");
  const tours = await page.evaluate(() => window.__APPELS__.filter((a) => a.cmd === "changer_repetition").length);
  expect(tours).toBe(3);
});

test("le curseur reste où le doigt l'a laissé", async ({ page }) => {
  await ouvrir(page, { aller_a: 900 });
  await page.locator(".album__lire").first().click();
  await deplier(page);
  const curseur = page.locator("#l-curseur");
  await expect(curseur).toHaveValue("233"); // 42 s sur 180
  await curseur.evaluate((c) => {
    c.value = 800;
    c.dispatchEvent(new Event("input", { bubbles: true }));
    c.dispatchEvent(new Event("change", { bubbles: true }));
  });
  // Le lecteur n'y est pas encore : un état relu ne ramène pas le curseur.
  await page.waitForTimeout(600);
  await expect(curseur).toHaveValue("800");
  await page.waitForTimeout(900);
  await expect(curseur).toHaveValue("800");
});

test("l'album qui joue se voit dans la grille, l'album dit sa durée et ses invités", async ({ page }) => {
  await ouvrir(page);
  await expect(page.locator(".album--en-cours")).toHaveCount(0);
  await page.locator(".album__lire").nth(3).click();
  await expect(page.locator(".album--en-cours")).toHaveCount(1);
  await expect(page.locator(".album--en-cours .album__nom")).toHaveText("Album 3");

  await page.locator(".album__ouvrir").nth(3).click();
  await expect(page.locator(".entete-album__total")).toHaveText("3 morceaux · 9 min");
  await expect(page.locator(".piste").nth(1).locator(".piste__artiste")).toHaveText("Invité");
  await expect(page.locator(".piste").nth(0).locator(".piste__artiste")).toHaveCount(0);
  // De retour dans la grille, l'album est toujours marqué.
  await page.locator("#retour").click();
  await expect(page.locator(".album--en-cours .album__nom")).toHaveText("Album 3");
});
