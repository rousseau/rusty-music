# Rusty Music — suite musicale locale

[![Licence : GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue.svg)](LICENSE)

Logiciel de bureau autonome et local pour **écouter, explorer et éditer** une
bibliothèque musicale. Point d'entrée unique : un répertoire de musique, scanné
puis surveillé automatiquement.

**Tout le calcul est local** — décodage, empreintes, démixage, transcription,
carte. **L'enrichissement, lui, passe par le réseau**, toujours en tâche de
fond et sans jamais bloquer : genres MusicBrainz (seulement si une adresse de
contact est renseignée), popularité ListenBrainz + Deezer, pochettes de repli
Cover Art Archive + Deezer, biographies TheAudioDB, crédits Discogs (dumps
mensuels), critiques CritiqueBrainz, tags Last.fm (clé personnelle de
l'utilisateur, décochés par défaut). Biographies, critiques, Discogs et Last.fm
se décochent dans le mode Bibliothèque ; la popularité et les pochettes de
repli n'ont pas encore de case. Les modèles se téléchargent depuis GitHub ou
Hugging Face au premier usage. Aucune clé d'API n'est requise, sauf pour
Last.fm. Le champ d'intention « Lama » (texte → playlist, mode Explorer)
interprète la demande avec un modèle intégré (Gemma 4 E4B, par llama.cpp,
4,6 Go téléchargés au premier usage) dans les versions construites avec la
feature `lama-local` (`scripts/release.sh` l'active ; cmake requis) ; un
serveur [Ollama](https://ollama.com) local reste un choix. Sans modèle, le
reste de l'application fonctionne.

Notes sur le développement de ce logiciel et les réflexions associées : [https://rousseau.github.io/rusty-music](https://rousseau.github.io/rusty-music)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/ecouter-sombre.jpg">
  <img src="docs/images/ecouter-clair.jpg" alt="Écouter : la grille des albums" width="640">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/album-sombre.jpg">
  <img src="docs/images/album-clair.jpg" alt="Un album ouvert, une piste en lecture, l'inspecteur" width="640">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/palette-sombre.jpg">
  <img src="docs/images/palette-clair.jpg" alt="La palette de recherche (⌘K ou /) au-dessus de l'écran" width="640">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/en-cours-sombre.jpg">
  <img src="docs/images/en-cours-clair.jpg" alt="La vue « En cours » (bouton du transport ou touche F) : un vinyle, la pochette en macaron, la progression en anneau, le spectre autour" width="640">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/explorer-nuage-sombre.jpg">
  <img src="docs/images/explorer-nuage-clair.jpg" alt="Explorer : le nuage des morceaux, coloré par famille" width="640">
</picture>

*Captures sur une collection inventée (pochettes engendrées), dans le thème
clair ou sombre selon celui de votre navigateur ; refaites par
`npm run captures` dans `apps/desktop/ui-tests/`.*

En Rust de bout en bout à l'exécution. Les réseaux tournent sur
[Burn](https://github.com/tracel-ai/burn) (CLAP, démixage HTDemucs via
`demucs-core` et BS-RoFormer, all-in-one, MuScriptor), sauf trois qui passent
par ONNX Runtime (C++) via `ort` — AERO (super-résolution), Basic Pitch et
ADTOF (transcription) — et Beat This!, par `rten` (pur Rust). Voir
`docs/rust-audio-stack.md`.

Écrit intégralement par Claude. Contexte de travail : `CLAUDE.md`.
Spécifications : `docs/`.

## Installer

Deux systèmes pris en charge : **macOS** (paquet `.dmg` ou sources) et
**Linux** (sources). Dans tous les cas, la construction depuis les sources
suit les mêmes étapes : Rust, quelques bibliothèques système, les modèles,
puis `cargo`.

### Ce qu'il faut dans tous les cas

- **Rust 1.95 ou plus récent**, installé par [rustup](https://rustup.rs) :

  ```bash
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
  ```

  Le dépôt épingle `stable` (`rust-toolchain.toml`) : rustup installe la
  bonne version, avec rustfmt et clippy, au premier appel de `cargo`.
- **Un compilateur C et cmake** (SQLite, llama.cpp).
- **`curl` et `shasum`**, utilisés par les scripts de téléchargement pour
  vérifier chaque fichier.
- **~1 Go de téléchargements** : modèles et plan de Paris (GitHub,
  Hugging Face), et ONNX Runtime, que `cargo` va chercher pendant le build
  (`cdn.pyke.io`). Derrière un pare-feu, ces trois hôtes doivent passer.
- **~5 Go de disque** pour le dossier `target/` d'un build release.
- **Une carte graphique Vulkan (Linux) ou Metal (macOS)** : les réseaux
  tournent sur le GPU par `wgpu`.

### macOS

**Sans rien compiler** — télécharger le `.dmg` de la
[dernière release](https://github.com/rousseau/rusty-music/releases/latest)
(Mac Apple Silicon ; il suit le code avec du retard), l'ouvrir, glisser l'app
dans Applications. Le paquet n'est pas signé : au premier lancement,
**clic droit sur l'app → Ouvrir** (un double-clic est bloqué par Gatekeeper),
ou :

```bash
xattr -dr com.apple.quarantine "/Applications/Rusty Music.app"
```

**Depuis les sources, en une commande** — après les prérequis :

```bash
xcode-select --install        # compilateur C (une fois)
brew install cmake            # ou : pip install cmake
git clone https://github.com/rousseau/rusty-music && cd rusty-music
./scripts/release.sh          # Mac Intel et Apple Silicon : ./scripts/release.sh --universal
```

`release.sh` installe `tauri-cli` si besoin, télécharge les modèles
nécessaires au build et le plan de Paris (~0,9 Go, empreintes vérifiées),
puis construit `Rusty Music.app` et le `.dmg` dans
`target/release/bundle/` (avec Lama intégré, feature `lama-local`). Compter
15 à 30 minutes la première fois. Copier ensuite l'app dans Applications.

### Linux

Pas encore de paquet : l'application se construit depuis les sources et se
lance depuis le dépôt. Elle tourne au quotidien sur un iMac 5K de 2014
(Radeon R9 M295X, Vulkan par RADV) sous Bazzite : lecture, analyse de la
bibliothèque, carte, touches média et « En cours de lecture » du bureau
(MPRIS), serveur pour le compagnon iOS.

**1. Les bibliothèques système** (WebKitGTK 4.1 pour l'interface Tauri,
ALSA pour le son, D-Bus pour MPRIS, Vulkan pour le calcul).

Fedora (et Bazzite, Silverblue… dans une distrobox, voir plus bas) :

```bash
sudo dnf install gcc gcc-c++ clang cmake curl perl-Digest-SHA \
  webkit2gtk4.1-devel gtk3-devel libsoup3-devel librsvg2-devel \
  libappindicator-gtk3-devel openssl-devel alsa-lib-devel dbus-devel \
  vulkan-loader mesa-vulkan-drivers
```

Debian 13, Ubuntu 24.04 et dérivées :

```bash
sudo apt install build-essential pkg-config clang cmake curl \
  libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev librsvg2-dev \
  libayatana-appindicator3-dev libssl-dev libasound2-dev libdbus-1-dev \
  libxdo-dev mesa-vulkan-drivers
```

Arch, Manjaro (non essayé ; noms des paquets d'après la documentation de
Tauri) :

```bash
sudo pacman -S --needed base-devel clang cmake curl webkit2gtk-4.1 gtk3 \
  libsoup3 librsvg libappindicator-gtk3 openssl alsa-lib dbus \
  vulkan-icd-loader vulkan-radeon   # ou vulkan-intel, nvidia-utils
```

**2. Les sources, les modèles et le plan de Paris :**

```bash
git clone https://github.com/rousseau/rusty-music && cd rusty-music
./scripts/telecharger-modeles.sh    # CLAP (requis pour compiler), HTDemucs, AERO, Pratiquer
./scripts/telecharger-ville.sh      # le plan de Paris (~56 Mo)
```

**3. Construire et lancer**, depuis la racine du dépôt (l'application y
trouve `models/`) :

```bash
cargo build --release -p rusty-music-desktop     # ≈ 15-30 min la première fois
./target/release/rusty-music-desktop
```

Pour Lama sans Ollama (modèle de langue intégré, comme le paquet macOS),
ajouter `--features lama-local` à `cargo build`.

`scripts/release.sh` reste propre à macOS (`.app`, `.dmg`) : sous Linux,
pas de `.deb` ni d'AppImage pour l'instant.

**Fedora atomique (Bazzite, Silverblue, Kinoite)** — le système est en
lecture seule : on compile dans une
[distrobox](https://distrobox.it) Fedora, qui partage le dossier personnel,
l'affichage, le son et le GPU avec l'hôte. C'est la configuration de l'iMac.

```bash
distrobox create --name rusty --image registry.fedoraproject.org/fedora-toolbox:43
distrobox enter rusty
# dans la boîte : la commande dnf de Fedora ci-dessus, rustup, puis les étapes 2 et 3
```

L'application se lance ensuite depuis la boîte (`distrobox enter rusty --
./target/release/rusty-music-desktop`, depuis le dépôt).

### Premier lancement

L'application demande le dossier de musique, le scanne, puis le surveille.
Elle range tout ce qu'elle produit (base SQLite, empreintes, stems, tuiles
de la carte, modèles téléchargés au premier usage) dans son dossier de
données, affiché en tête du mode Bibliothèque :

| Système | Dossier de données |
|---|---|
| macOS | `~/Library/Application Support/fm.rustymusic.desktop/` |
| Linux | `~/.local/share/fm.rustymusic.desktop/` |

Les modèles optionnels (démixage de qualité, transcription, Lama…) se
téléchargent depuis le mode Bibliothèque → Modèles, ou au premier usage ;
voir la section « Modèles » plus bas. `RUSTY_MUSIC_MODELS` désigne un autre
dossier de modèles.

La vue « Dedans » (Écouter → Parcours) dessine le morceau en jardin. Pour lui
donner des décors, poser des images dans `decors/`, dans le dossier de données :
`lavis.jpg`, `abysses.jpg`, `givre.jpg`, `exoplanete.jpg`, `papier.jpg`,
`serre.jpg` (16:9, le sol vers 86 % de la hauteur, 80 % pour les abysses). Elles
ne sont pas livrées ; sans elles, le jardin est entièrement dessiné. L'interface
les présente comme des images générées par IA.

### Mettre à jour

```bash
git pull
./scripts/telecharger-modeles.sh      # ne retélécharge que ce qui a changé
cargo build --release -p rusty-music-desktop   # macOS : ./scripts/release.sh
```

### En cas de problème

- **`shasum: command not found`** (Fedora minimale) : installer
  `perl-Digest-SHA`.
- **`cmake` absent** : le build de `llama.cpp` (feature `lama-local`)
  échoue ; installer cmake, ou construire sans la feature.
- **Fenêtre blanche ou vide sous Linux** (souvent avec un pilote NVIDIA
  propriétaire ou sous Wayland) : relancer avec
  `WEBKIT_DISABLE_DMABUF_RENDERER=1 ./target/release/rusty-music-desktop`.
- **Aucun GPU trouvé, analyse impossible** : vérifier que Vulkan répond
  (`vulkaninfo --summary`, paquet `vulkan-tools`).
- **Pas de son sous Linux** : la sortie passe par ALSA ; avec PipeWire ou
  PulseAudio, le paquet `pipewire-alsa` (ou `alsa-plugins-pulseaudio`)
  doit être installé.
- **`target/` devient énorme** : voir « Garder `target/` sous contrôle »,
  section Développement.

## Modèles

Douze modèles, ≈ 3,3 Go si tout est téléchargé (≈ 2,0 Go sans MuScriptor).
Aucun n'est dans le dépôt Git. Remerciements, articles et licences :
`MODELES.md` ; empreintes et provenance : `models/README.md`.

| Modèle | Rôle | Taille | Exécuté par | Obtenu |
|---|---|---|---|---|
| CLAP, encodeur audio | empreintes, carte | 117 Mo | Burn (traduit d'ONNX au build) | `telecharger-modeles.sh` — **requis pour compiler** |
| CLAP, encodeur texte | Lama, recherche par description, noms de familles | 501 Mo | Burn (traduit d'ONNX au build) | `telecharger-modeles.sh` — **requis pour compiler** |
| HTDemucs 4 stems | démixage | 84 Mo | Burn (`demucs-core`) | `telecharger-modeles.sh` |
| HTDemucs 6 stems / affiné | démixage | 55 / 336 Mo | Burn (`demucs-core`) | au premier usage |
| BS-RoFormer « SW » | démixage de qualité | 699 Mo | Burn | au premier usage (licence non déclarée, jamais redistribué) |
| AERO | super-résolution « HD » | 156 Mo | ONNX Runtime | au premier usage, ou `telecharger-modeles.sh` |
| Beat This! | temps et mesures | 83 Mo | `rten` | au premier usage |
| all-in-one (8 plis) | sections | 10 Mo | Burn | au premier usage |
| Basic Pitch | transcription de la basse | 0,2 Mo | ONNX Runtime | au premier usage |
| MuScriptor medium | transcription de qualité | 1,2 Go | Burn | par l'utilisateur, après acceptation de ses conditions |
| ADTOF | transcription de la batterie | 1,8 Mo | ONNX Runtime | `scripts/preparer-adtof.sh` |
| Gemma 4 E4B (GGUF Q4_0) | interprétation des demandes (Lama) | 4,6 Go | llama.cpp (`llama-cpp-2`, feature `lama-local`) | au premier usage, ou Ollama à la place |

## État

| Brique | État |
|---|---|
| Cœur d'ingestion (dossier surveillé, tags, base SQLite, décodage Opus) | livré |
| Module 1 — Lecteur (mode Écouter) | livré (v0.1.0) ; file d'attente avec aléatoire, répétition et réordonnancement ; suite : `docs/plan-ecouter-v0.2.md` |
| Module 2 — Exploration (carte 2D, chemins, familles, filtres tempo/énergie) | livré ; carte sur plan de ville réel (Paris/OpenStreetMap) en cours |
| Module 3 — Éditeur (démixage, vitesse, hauteur, greffe calée sur les temps, export) | périmètre de `docs/ui-spec-editeur.md` couvert |
| Super-résolution audio hors ligne (bouton « HD ») | livré (`crates/superres`) |
| Compagnon iOS « Rusty Valise » (valise d'albums exportée par le Mac, écoutes rapatriées) | tourne sur iPhone, usage personnel ; `docs/plan-ios-compagnon.md` |
| Métadonnées enrichies | genres MusicBrainz + descripteurs audio + popularité + pochettes de repli (Cover Art Archive, Deezer) + bios (TheAudioDB) + crédits (Discogs) + critiques (CritiqueBrainz) livrés |

`docs/suite.md` tient le détail de ce qui reste et dans quel ordre.

## Structure

```
CLAUDE.md              contexte permanent (lu par Claude Code à chaque session)
docs/                  spécifications détaillées
crates/core/           cœur d'ingestion : scan, tags, surveillance, base SQLite
crates/enrichissement/ enrichissement en ligne : MusicBrainz, Discogs, Deezer, Last.fm, ListenBrainz…
crates/lama/           Lama : demande en texte libre interprétée en filtres de playlist (Ollama ou llama.cpp)
crates/valise/         la valise du compagnon iOS : sélection, export, passage, appairage Wi-Fi
crates/player/         module 1 — sortie audio, transport, file, amélioration
crates/analysis/       module 2 — empreintes CLAP (Burn), projection 2D, descripteurs
crates/carto/          module 2 — tuiles vectorielles de la carte (MVT / PMTiles)
crates/osm/            module 2 — import d'un plan de ville OpenStreetMap
crates/editor/         module 3 — démixage (HTDemucs via demucs-core, BS-RoFormer ; Burn), pulsation, greffe
crates/transcription/  module 3 — transcription basse et batterie, sections
crates/superres/       super-résolution audio hors ligne (AERO via ONNX Runtime)
crates/cli/            binaire `rusty-music` — pilote le moteur sans interface
apps/desktop/          application Tauri : interface HTML/CSS/JS + WebGL
apps/mobile/           compagnon iOS « Rusty Valise » (Tauri) : lit une valise
scripts/               téléchargement et préparation des modèles, vérification, paquet
ui/prototype/          maquette HTML du modèle de navigation retenu
experiments/           sondages jetables, hors du workspace
```

## Développement

Pour itérer sans repasser par `release.sh` à chaque fois : les deux tours
de CLAP sont nécessaires pour compiler `crates/analysis`, la carte affiche le
plan de Paris si `ville-paris.db` est présent.

```bash
./scripts/telecharger-modeles.sh        # CLAP audio + texte, HTDemucs, AERO (~0,86 Go)
./scripts/telecharger-ville.sh          # le plan de Paris (~56 Mo)
cargo run --release -p rusty-music-desktop
```

L'application tient sa propre base dans le dossier de données du système
(`app_data_dir()/rusty-music.db`) et propose un sélecteur de dossier au premier
lancement.

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo deny check                        # licences, avis de sécurité
```

`./scripts/verifier.sh` fait tout cela, comme la CI ; il ne lie pas les
exemples pendant les tests (`clippy --all-targets` les compile déjà), et le
profil `dev` ne garde que les tables de lignes (`debug = "line-tables-only"`).

**Garder `target/` sous contrôle.** Cargo n'efface jamais un artefact
périmé : chaque exemple relié laisse une copie `nom-<hash>` de plus dans
`target/debug/examples` (jusqu'à 170 par exemple, 45 Gio, avant novembre
2026), et chaque changement de dépendance ou de profil laisse l'ancienne
version dans `target/*/deps`. Routine conseillée, quand `du -sh target`
dépasse ~30 Gio :

```bash
cargo install cargo-sweep               # une fois
cargo sweep --time 3                    # retire ce qui n'a pas servi depuis 3 jours
# anciens binaires d'exemples : ne garder que celui que le nom sans hash désigne
find target -path '*/examples/*' -name '*-????????????????' -type f \
  -links 1 -delete
cargo clean --profile dev               # en dernier recours (tout recompile)
```

## Licence

**GPL-3.0-or-later** — le texte intégral est dans `LICENSE`.
Toute dépendance open source est acceptable, copyleft comprise ; le principe
directeur est de ne pas réécrire ce qui existe. Voir `docs/rust-audio-stack.md`
et `deny.toml`.

Le plan de ville affiché sur la carte (`crates/osm`, module 2) vient
d'OpenStreetMap et est sous **ODbL** : attribution obligatoire — « © les
contributeurs OpenStreetMap », affichée dans le coin de la carte
(`apps/desktop/ui/js/`, `attributionControl`) — et toute base dérivée
partagée à l'identique. Voir `docs/carto-ville.md`.

Les poids de modèles ont leur propre licence, distincte du code — certaines
non commerciales (AERO, ADTOF, MuScriptor), une non déclarée (BS-RoFormer
« SW »). Le détail, modèle par modèle : `MODELES.md`.
