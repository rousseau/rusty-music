// SPDX-License-Identifier: GPL-3.0-or-later
// Les autres versions du morceau en cours, en tête d'« Autour » (25 déc. 2026).
//
// Le moteur les cherche dans la bibliothèque (`autres_versions` : live,
// acoustique, remix, démo… et le même titre chez un autre artiste), sans les
// doublons du même enregistrement. Puis, si une adresse de contact MusicBrainz
// est posée, `versions_confirmees` demande si c'est bien la même chanson : une
// reprise est alors dite « reprise », un homonyme s'en va. Sans réponse, la
// carte dit seulement « même titre ».
//
// Un clic sélectionne (Règle 1 : choisir n'est pas écouter) ; ＋ fait passer
// la version juste après le morceau en cours, pour comparer à l'oreille.
import { invoke, remonter, txt } from "./socle.js";
import { selectionner } from "./ecouter.js";
import { contactMb } from "./decouvrir.js";

const NATURES = {
  live: "live", session: "session", acoustique: "acoustique", remix: "remix", demo: "démo",
  instrumental: "instrumental", a_cappella: "a cappella", prise: "autre prise",
  courte: "version courte", longue: "version longue", reprise: "reprise", autre: "autre version",
};

/// Ce qui la distingue, en un mot ou deux.
function dire(v) {
  const n = v.natures.map((x) => NATURES[x] ?? x);
  if (v.meme_artiste) return n.join(", ") || "autre enregistrement";
  if (v.confirmee) return ["reprise", ...n.filter((x) => x !== "reprise")].join(", ");
  return ["même titre", ...n].join(", ");
}

/// `outils` : ce que le Parcours prête (`section`, `vignetteDom`, `inserer`,
/// `signaler`, `mmss`).
function carteVersion(v, outils) {
  const t = v.piste;
  const titre = txt(t.title, "(sans titre)"), artiste = txt(t.artist, "(sans artiste)");
  const el = document.createElement("article");
  el.className = "parcours-autour__album parcours-version";
  el.dataset.id = t.id;
  // Rien ne dit que c'est la même chanson : en retrait.
  el.classList.toggle("parcours-version--incertaine", !v.meme_artiste && !v.confirmee);
  const fig = outils.vignetteDom(t.path, artiste, "parcours-autour__pochette");
  const apres = document.createElement("button");
  apres.type = "button";
  apres.className = "parcours-artiste__bouton parcours-autour__ensuite";
  apres.textContent = "＋";
  apres.title = `Écouter « ${titre} » (${artiste}) après ce morceau`;
  apres.setAttribute("aria-label", apres.title);
  apres.addEventListener("click", (e) => {
    e.stopPropagation();
    outils.inserer([t])
      .then(() => outils.signaler(`« ${titre} » (${artiste}) passera juste après ce morceau`))
      .catch((err) => remonter(err, "parcours : versions"));
  });
  fig.appendChild(apres);
  el.appendChild(fig);
  const ligne = (cls, texte) => {
    const d = document.createElement("div");
    d.className = cls;
    d.textContent = texte;
    d.title = texte;
    el.appendChild(d);
  };
  ligne("parcours-version__nature", dire(v));
  ligne("parcours-autour__titre", v.meme_artiste ? titre : artiste);
  ligne("parcours-autour__sous", [v.meme_artiste ? t.album : titre, t.year].filter(Boolean).join(" · "));
  if (t.duration_ms) ligne("parcours-autour__sous", outils.mmss(t.duration_ms / 1000));
  el.tabIndex = 0;
  el.addEventListener("click", () => selectionner(t));
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) selectionner(t); });
  return el;
}

/// La section des versions de `t`, tenue à jour dans `corps`. `encore` : ce
/// morceau est toujours celui qu'on montre.
function versions(t, corps, encore, outils) {
  let s = null;
  let montre = "";
  const dessiner = (liste) => {
    const cle = JSON.stringify(liste.map((v) => [v.piste.id, v.confirmee]));
    if (cle === montre) return;
    montre = cle;
    s?.remove();
    s = null;
    if (!liste.length) return;
    const sources = liste.some((v) => v.confirmee) ? "ta bibliothèque, reprises d'après MusicBrainz" : "ta bibliothèque, d'après les titres";
    const [el, rang] = outils.section("Autres versions de ce morceau", sources, -1);
    s = el;
    s.classList.add("parcours-versions");
    rang.classList.add("parcours-autour__rangee--defile");
    liste.forEach((v) => rang.appendChild(carteVersion(v, outils)));
    // Les écouter toutes : seulement celles dont on sait que c'est la chanson.
    const sures = liste.filter((v) => v.meme_artiste || v.confirmee).map((v) => v.piste);
    if (sures.length > 1) {
      const tout = document.createElement("button");
      tout.type = "button";
      tout.className = "parcours-autour__artiste parcours-versions__tout";
      tout.textContent = `Écouter ces ${sures.length} versions à la suite`;
      tout.addEventListener("click", () => outils.inserer(sures)
        .then(() => outils.signaler(`${sures.length} versions passeront juste après ce morceau`))
        .catch((err) => remonter(err, "parcours : versions")));
      s.appendChild(tout);
    }
    corps.appendChild(s);
  };
  return {
    async chercher() {
      const liste = await invoke("autres_versions", { id: t.id });
      if (encore()) dessiner(liste);
    },
    /// En dernier : une requête par seconde chez MusicBrainz.
    async confirmer() {
      const contact = contactMb();
      if (!contact.includes("@")) return;
      const liste = await invoke("versions_confirmees", { id: t.id, contact });
      if (encore()) dessiner(liste);
    },
  };
}

export { versions };
