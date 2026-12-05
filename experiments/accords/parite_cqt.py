"""Parité de `accords::cqt` (Rust) avec `librosa.cqt`, l'entrée de ChordNet.

    python parite_cqt.py SON.wav   # ou sans argument : accords synthétiques

Écrit le signal (22 050 Hz, moyenne des canaux comme `librosa.load`), lance
l'exemple `accords_parite`, compare `ln(|C| + 1e-6)` des deux côtés.
"""
import subprocess
import sys
import tempfile
from pathlib import Path

import librosa
import numpy as np

SR, HOP = 22050, 2048
RACINE = Path(__file__).resolve().parents[2]


def synthetique():
    t = np.arange(SR * 20) / SR
    y = np.zeros_like(t)
    for i, ch in enumerate([[48, 52, 55], [45, 48, 52], [41, 45, 48], [43, 47, 50]] * 3):
        seg = (t >= i * 1.6) & (t < (i + 1) * 1.6)
        for m in ch + [ch[0] - 12]:
            f = 440 * 2 ** ((m - 69) / 12)
            for h in range(1, 8):
                y[seg] += 0.1 / h * np.sin(2 * np.pi * f * h * t[seg])
    y += 0.01 * np.random.default_rng(0).standard_normal(len(y))
    return y.astype(np.float32)


def main():
    y = librosa.load(sys.argv[1], sr=SR)[0] if len(sys.argv) > 1 else synthetique()
    ref = np.log(np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=librosa.note_to_hz("C1"),
                                    n_bins=144, bins_per_octave=24)) + 1e-6).T
    with tempfile.TemporaryDirectory() as d:
        entree, sortie = Path(d) / "e.f32", Path(d) / "s.f32"
        y.astype("<f4").tofile(entree)
        subprocess.run(["cargo", "run", "--release", "-q", "-p", "rusty-music-transcription",
                        "--example", "accords_parite", "--", str(entree), str(sortie)],
                       cwd=RACINE, check=True)
        rust = np.fromfile(sortie, dtype="<f4").reshape(-1, 144)
    n = min(len(ref), len(rust))
    ref, rust = ref[:n], rust[:n]
    ecart = np.abs(ref - rust)
    print(f"trames : librosa {len(ref)}, Rust {len(rust)}")
    print(f"écart |Δ ln| : moyen {ecart.mean():.4f}, p99 {np.quantile(ecart, 0.99):.4f}, max {ecart.max():.4f}")
    # Après la normalisation du réseau (écart-type 1,719), ce qui compte.
    print(f"écart normalisé moyen {ecart.mean() / 1.719:.4f}")
    fort = ref > ref.max() - 8
    print(f"cases à moins de 8 néper du maximum : écart moyen {ecart[fort].mean():.4f}")
    print("par octave :", " ".join(f"{ecart[:, 24*o:24*(o+1)].mean():.4f}" for o in range(6)))


if __name__ == "__main__":
    main()
