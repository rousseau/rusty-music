# SPDX-License-Identifier: GPL-3.0-or-later
"""Réglage de l'analyse d'ensemble sans recompiler : la même logique que
`crates/transcription/src/ensemble.rs`, en Python, sur les notes gardées
par `banc_accords.py` (`notes-*.json`). On essaie des variantes ici, on porte
la meilleure en Rust, et `banc_accords.py --sans-calcul` confirme.

    uv run --with mir_eval --with numpy python regler.py
"""
import json, os, sys
import numpy as np
import mir_eval
from banc_accords import BANC, DEV, noter_accords, tonalite_ref
import re

MAJEUR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINEUR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
ARMURE_MAJ = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5]
DIESES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
BEMOLS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
ROLES = {"bass": "basse", "guitar": "harmonie", "piano": "harmonie", "vocals": "melodie"}


def charger(d):
    parties = {}
    for nom in ROLES:
        p = os.path.join(d, f"notes-{nom}.json")
        if os.path.exists(p):
            parties[nom] = [n for n in json.load(open(p)) if n["amplitude"] > 0 and n["fin_s"] > n["debut_s"]]
    return parties


def tonalite(parties, P):
    h = np.zeros(12)
    for nom, notes in parties.items():
        w = P["ton_poids"][ROLES[nom]]
        for n in notes:
            h[n["hauteur"] % 12] += w * (n["fin_s"] - n["debut_s"])
    best = max(((np.corrcoef(np.roll(prof, t), h)[0, 1], t, m) for prof, m in ((MAJEUR, False), (MINEUR, True)) for t in range(12)))
    r, t, m = best
    return {"tonique": t, "mineur": m, "armure": ARMURE_MAJ[(t + 3) % 12 if m else t], "confiance": r}


def qualites(P):
    return [
        ("", [(0, 1.0), (4, 1.0), (7, 0.8)], 0.0),
        ("m", [(0, 1.0), (3, 1.0), (7, 0.8)], 0.0),
        ("7", [(0, 1.0), (4, 1.0), (7, 0.7), (10, 0.8)], P["complexite"]),
        ("m7", [(0, 1.0), (3, 1.0), (7, 0.7), (10, 0.8)], P["complexite"]),
        ("5", [(0, 1.0), (7, 1.0)], P["penalite_5"]),
        ("sus4", [(0, 1.0), (5, 1.0), (7, 0.8)], P["penalite_sus"]),
        ("dim", [(0, 1.0), (3, 1.0), (6, 1.0)], P["penalite_dim"]),
    ]


def accords(parties, temps, premiers, armure, P, ton=None):
    T = np.array(temps)
    n = len(T) - 1
    chroma = np.zeros((n, 12))
    basse = np.zeros((n, 12))
    for nom, notes in parties.items():
        w = P["poids"][ROLES[nom]]
        for no in notes:
            a = max(np.searchsorted(T, no["debut_s"], "right") - 1, 0)
            for k in range(a, n):
                if T[k] >= no["fin_s"]:
                    break
                o = min(no["fin_s"], T[k + 1]) - max(no["debut_s"], T[k])
                if o > 0:
                    chroma[k, no["hauteur"] % 12] += o * w
                    if ROLES[nom] == "basse":
                        basse[k, no["hauteur"] % 12] += o
    Q = qualites(P)
    E = len(Q) * 12 + 1
    em = np.zeros((n, E))
    diat = None
    if ton is not None and P["prior_ton"]:
        t = ton["tonique"] if not ton["mineur"] else (ton["tonique"] + 3) % 12
        # Accords diatoniques de la gamme majeure de la relative : I ii iii IV V vi
        diat = {(t % 12, 0), ((t + 2) % 12, 1), ((t + 4) % 12, 1), ((t + 5) % 12, 0), ((t + 7) % 12, 0), ((t + 9) % 12, 1), ((t + 7) % 12, 2)}
    for k in range(n):
        c = chroma[k]
        nm = np.linalg.norm(c)
        if nm < 1e-6:
            em[k, -1] = 1.0
            continue
        c = c / nm
        tb = basse[k].sum()
        for f in range(12):
            for q, (_, iv, pen) in enumerate(Q):
                mod = np.zeros(12)
                for i, p in iv:
                    mod[(f + i) % 12] = p
                s = c @ mod / np.linalg.norm(mod) - pen
                if tb > 0:
                    s += P["bonus_basse"] * basse[k, f] / tb
                if diat is not None and (f, q) in diat:
                    s += P["prior_ton"]
                em[k, f * len(Q) + q] = s
        em[k, -1] = P["score_min"]
    cum = em[0].copy()
    ret = np.zeros((n, E), int)
    for k in range(1, n):
        arg = int(np.argmax(cum))
        changer = cum[arg] - P["changement"]
        rester = cum >= changer
        ret[k] = np.where(rester, np.arange(E), arg)
        cum = np.where(rester, cum, changer) + em[k]
    s = int(np.argmax(cum))
    chemin = np.zeros(n, int)
    for k in range(n - 1, -1, -1):
        chemin[k] = s
        s = ret[k, s]
    sortie = []
    noms = BEMOLS if armure < 0 else DIESES
    for k in range(n):
        e = chemin[k]
        if k > 0 and chemin[k - 1] == e:
            if sortie:
                sortie[-1]["fin_s"] = T[k + 1]
            continue
        if e == E - 1 or T[k] < premiers[0] - 0.01:
            continue
        f, q = divmod(e, len(Q))
        sortie.append({"debut_s": T[k], "fin_s": T[k + 1], "nom": noms[f] + Q[q][0]})
    return sortie


DEFAUT = {
    "poids": {"harmonie": 1.0, "basse": 0.6, "melodie": 0.25},
    "ton_poids": {"harmonie": 1.0, "basse": 1.0, "melodie": 1.0},
    # Les valeurs du Rust depuis le 6 déc. (avant : 0 pour 5, sus4, dim).
    "complexite": 0.04, "penalite_5": 0.15, "penalite_sus": 0.12, "penalite_dim": 0.05,
    "bonus_basse": 0.15, "changement": 0.25, "score_min": 0.45, "prior_ton": 0.0,
}


def evaluer(P, morceaux, detail=False):
    res = []
    for x, d in morceaux:
        parties = charger(d)
        p = json.load(open(os.path.join(d, "pulsation.json")))
        t = tonalite(parties, P)
        noms = BEMOLS if t["armure"] < 0 else DIESES
        est = f"{noms[t['tonique']]} {'minor' if t['mineur'] else 'major'}"
        ref = tonalite_ref(x["tonalites"])
        k = mir_eval.key.weighted_score(ref, est)
        c = noter_accords(x["accords"], accords(parties, p["temps"], p["premiers"], t["armure"], P, t))
        res.append((k, c["root"], c["majmin"], c["thirds"]))
        if detail:
            print(f"  {x['titre'][:34]:34} {ref:9} {est:9} {k:.1f} root {c['root']:.3f} majmin {c['majmin']:.3f}")
    return np.mean(res, axis=0), len(res)


def morceaux_prets():
    app = json.load(open(os.path.join(DEV, "jeux/annotations/appariement.json")))
    out = []
    for x in app:
        if x["jeu"] != "isophonics" or not x.get("accords"):
            continue
        d = os.path.join(BANC, re.sub(r"[^A-Za-z0-9]+", "_", x["id"]).strip("_"))
        if all(os.path.exists(os.path.join(d, f)) for f in ("notes-bass.json", "pulsation.json")):
            out.append((x, d))
    return out


if __name__ == "__main__":
    M = morceaux_prets()
    def essai(nom, **chg):
        P = json.loads(json.dumps(DEFAUT))
        for k, v in chg.items():
            if isinstance(v, dict):
                P[k].update(v)
            else:
                P[k] = v
        (k, r, mm, th), n = evaluer(P, M)
        print(f"{nom:38} n={n} ton {k:.3f} root {r:.3f} majmin {mm:.3f} thirds {th:.3f}", flush=True)
    essai("défaut (= Rust)")
    for v in sys.argv[1:]:
        essai(v, **json.loads(v))
