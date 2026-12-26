// SPDX-License-Identifier: GPL-3.0-or-later
// Le portrait d'un morceau : tout ce que l'application sait déjà de lui au
// moment de l'écoute, rassemblé pour ce qui se dessine (26 déc. 2026).
//
// Les toiles de « Dedans » (`atelier.js`) le lisent : la tonalité tourne la
// palette, le mode l'assombrit, le tempo presse la main, le timbre la fait
// trembler, l'année patine le papier. Rien n'est demandé au réseau ici : la
// carte donne tempo, énergie, année et popularité tout de suite, la passe des
// descripteurs (commande `descripteurs`) la tonalité et le timbre un instant
// après. **Chaque champ est facultatif** : `null` tant qu'il n'est pas
// mesuré, jamais une valeur inventée, et le dessin n'attend pas.
//
// Hors de la chaîne d'exécution (`main.js`) : ce module déclare.
import { invoke } from "./socle.js";

const DEMI_TONS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NOTES = ["do", "do♯", "ré", "mi♭", "mi", "fa", "fa♯", "sol", "la♭", "la", "si♭", "si"];
const borne = (x) => Math.max(0, Math.min(1, x));
const portraits = new Map(); // id du morceau → son portrait
const GARDES = 64;

/// « F# min » → `{ note: 6, mineur: true }` ; `null` si la tonalité est illisible.
function lireTonalite(t) {
  const [nom, mode] = String(t ?? "").trim().split(/\s+/);
  const base = DEMI_TONS[nom?.[0]?.toUpperCase()];
  if (base == null) return null;
  const alteration = nom[1] === "#" || nom[1] === "♯" ? 1 : nom[1] === "b" || nom[1] === "♭" ? -1 : 0;
  return { note: (base + alteration + 12) % 12, mineur: /^(min|m$)/i.test(mode ?? "") };
}

/// Le portrait de la piste `t`, dont `p` est le point sur la carte (ou rien).
/// Rendu tout de suite, complété sur place quand les descripteurs arrivent :
/// `signe` change alors, pour qui veut savoir s'il faut redessiner.
function portrait(t, p = null) {
  let o = portraits.get(t.id);
  if (o) return o;
  o = {
    bpm: p?.bpm || null,
    energie: p?.energy ?? null,
    annee: p?.year ?? t.year ?? null,
    popularite: p?.popularite ?? null,
    note: null, // 0 = do … 11 = si
    mineur: null,
    eclat: null, // 0 sourd … 1 brillant (centroïde spectral)
    nervosite: null, // 0 lisse … 1 bruité (passages par zéro, aplatissement)
    signe: "",
    cartel: "",
  };
  const signer = () => {
    o.signe = [o.bpm && Math.round(o.bpm), o.note, o.mineur, o.annee, o.nervosite?.toFixed(1)].join(":");
    o.cartel = [
      o.note == null ? "" : `${NOTES[o.note]} ${o.mineur ? "mineur" : "majeur"}`,
      o.bpm ? `${Math.round(o.bpm)} bpm` : "",
      o.annee ? String(o.annee) : "",
    ].filter(Boolean).join(" · ");
  };
  signer();
  if (portraits.size >= GARDES) portraits.delete(portraits.keys().next().value);
  portraits.set(t.id, o);
  invoke("descripteurs", { id: t.id }).then((d) => {
    if (!d) return;
    o.bpm ??= d.bpm || null;
    o.energie ??= d.energie ?? null;
    const ton = lireTonalite(d.tonalite);
    if (ton) Object.assign(o, ton);
    if (d.centroide_moy) o.eclat = borne((d.centroide_moy - 800) / 3200);
    if (d.zcr != null || d.flatness_moy != null) o.nervosite = borne(((d.zcr ?? 0) / 0.15 + (d.flatness_moy ?? 0) / 0.3) / (d.zcr != null && d.flatness_moy != null ? 2 : 1));
    signer();
  }).catch(() => {}); // pas de descripteurs : le portrait reste ce que la carte en dit
  return o;
}

export { lireTonalite, portrait };
