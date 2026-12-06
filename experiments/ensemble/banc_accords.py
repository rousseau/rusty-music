# SPDX-License-Identifier: GPL-3.0-or-later
"""Banc de l'analyse d'ensemble (tonalité et accords, `transcription::ensemble`)
contre Isophonics, sur les morceaux de la bibliothèque appariés par
`experiments/annotations/apparier.py`.

Par morceau, dans `$RUSTY_DEV/banc-ensemble/<id>/` (jamais sur le SSD) :
1. démixage BS-RoFormer « SW » (`rusty-music demix --modele bsrofo_sw`) ;
2. pulsation Beat This! (`verif_pulsation`) ;
3. transcription et ensemble (`banc_ensemble`) : notes gardées, un second
   passage ne retranscrit rien.

Notation `mir_eval` : tonalité (score MIREX pondéré), accords à la durée
(root, majmin, thirds). Nos fichiers sont souvent des remasters décalés :
le décalage constant est cherché à ±3 s sur la fondamentale (un peu
optimiste, comme le calage de `annotations/pulsation.py`).

    uv run --with mir_eval --with numpy python banc_accords.py [N] [--sans-calcul]

`--sans-calcul` : seulement les morceaux déjà transcrits (réglage rapide).
"""
import json, os, re, subprocess, sys
import numpy as np
import mir_eval

RACINE = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
DEV = os.environ.get("RUSTY_DEV", "/Volumes/LaCieDock/rusty_music-dev")
BANC = os.path.join(DEV, "banc-ensemble")
CLI = os.path.join(RACINE, "target/release/rusty-music")
PULS = os.path.join(RACINE, "target/release/examples/verif_pulsation")
ENS = os.path.join(RACINE, "target/release/examples/banc_ensemble")
# Le démixeur cherche ses poids dans `models/` relatif au dossier courant :
# celui du dépôt, sinon celui de l'application.
for _m in (os.path.join(RACINE, "models"),
           os.path.expanduser("~/Library/Application Support/fm.rustymusic.desktop/models")):
    if os.path.exists(os.path.join(_m, "BS-Rofo-SW-Fixed.ckpt")):
        os.environ.setdefault("RUSTY_MUSIC_MODELS", _m)
        break

HARTE = {"": "maj", "m": "min", "7": "7", "m7": "min7", "5": "(1,5)", "sus4": "sus4", "dim": "dim"}


def harte(nom):
    m = re.match(r"^([A-G][#b]?)(.*)$", nom)
    return f"{m.group(1)}:{HARTE[m.group(2)]}"


def tonalite_ref(chemin):
    """La tonalité la plus longue de keylab, en notation mir_eval."""
    meilleure, duree = None, 0
    for l in open(chemin):
        p = l.strip().split("\t")
        if len(p) >= 4 and p[2] == "Key":
            d = float(p[1]) - float(p[0])
            if d > duree:
                meilleure, duree = p[3], d
    if meilleure is None:
        return None
    t, _, mode = meilleure.partition(":")
    return f"{t} {'minor' if mode.startswith('min') else 'major'}"


def tonalite_est(t):
    noms = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"] if t["armure"] < 0 else \
        ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    return f"{noms[t['tonique']]} {'minor' if t['mineur'] else 'major'}"


def noter_accords(ref_lab, accords):
    ri, rl = mir_eval.io.load_labeled_intervals(ref_lab)
    if not accords:
        return None
    ei = np.array([[a["debut_s"], a["fin_s"]] for a in accords])
    el = [harte(a["nom"]) for a in accords]
    # Les trous (pas d'accord) : « N ».
    def score(decalage, metrique):
        e = ei + decalage
        e2, l2 = mir_eval.util.adjust_intervals(e, el, ri.min(), ri.max(), mir_eval.chord.NO_CHORD, mir_eval.chord.NO_CHORD)
        inter, r, s = mir_eval.util.merge_labeled_intervals(ri, rl, e2, l2)
        return mir_eval.chord.weighted_accuracy(metrique(r, s), mir_eval.util.intervals_to_durations(inter))
    pas = np.arange(-3.0, 3.0001, 0.05)
    d = max(pas, key=lambda x: score(x, mir_eval.chord.root))
    return {"decalage": round(float(d), 2), **{m: round(score(d, getattr(mir_eval.chord, m)), 3) for m in ("root", "majmin", "thirds")}}


def preparer(x, calculer):
    d = os.path.join(BANC, re.sub(r"[^A-Za-z0-9]+", "_", x["id"]).strip("_"))
    os.makedirs(d, exist_ok=True)
    stems = [f for f in os.listdir(d) if f.endswith(".wav") and not f.startswith("._")]
    if not stems:
        if not calculer:
            return None
        r = subprocess.run([CLI, "demix", x["chemin"], "--out", d, "--modele", "bsrofo_sw"],
                           capture_output=True, text=True)
        if r.returncode != 0:
            print(f"démixage manqué : {x['titre']} : {r.stderr.strip()[-300:]}", flush=True)
            for f in os.listdir(d):
                os.remove(os.path.join(d, f))
            return None
    puls = os.path.join(d, "pulsation.json")
    if not os.path.exists(puls):
        l = subprocess.run([PULS, x["chemin"], "complet"], check=True, capture_output=True, text=True).stdout.strip().splitlines()[-1]
        p = json.loads(l)
        json.dump({"temps": p["temps"], "premiers": p["premiers"]}, open(puls, "w"))
    if not calculer and not os.path.exists(os.path.join(d, "notes-bass.json")):
        return None
    sortie = os.path.join(d, "ensemble.json")
    r = subprocess.run([ENS, d, puls, sortie], capture_output=True, text=True)
    if r.returncode != 0:
        print(f"transcription manquée : {x['titre']} : {r.stderr.strip()[-300:]}", flush=True)
        return None
    return json.load(open(sortie))


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    calculer = "--sans-calcul" not in sys.argv
    n = int(args[0]) if args else None
    app = json.load(open(os.path.join(DEV, "jeux/annotations/appariement.json")))
    iso = [x for x in app if x["jeu"] == "isophonics" and x.get("accords")][:n]
    lignes = []
    for x in iso:
        e = preparer(x, calculer)
        if e is None:
            continue
        ref = tonalite_ref(x["tonalites"]) if x.get("tonalites") else None
        est = tonalite_est(e["tonalite"]) if e["tonalite"] else None
        k = mir_eval.key.weighted_score(ref, est) if ref and est else None
        c = noter_accords(x["accords"], e["accords"])
        lignes.append({"morceau": f"{x['artiste']} — {x['titre']}", "ton_ref": ref, "ton_est": est, "ton": k, **(c or {})})
        l = lignes[-1]
        print(f"{l['morceau'][:42]:42} {ref or '?':10} {est or '?':10} {k if k is not None else '-':>4} "
              f"root {l.get('root', '-')}  majmin {l.get('majmin', '-')}  ({l.get('decalage', '-')} s)", flush=True)
    if lignes:
        moy = lambda k: np.mean([l[k] for l in lignes if l.get(k) is not None])
        print(f"\n{len(lignes)} morceaux : tonalité {moy('ton'):.3f}, root {moy('root'):.3f}, majmin {moy('majmin'):.3f}, thirds {moy('thirds'):.3f}")
    json.dump(lignes, open(os.path.join(BANC, "resultats.json"), "w"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
