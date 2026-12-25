# Compagnon iOS du mode Écouter — plan

Établi le 18 oct. 2026, à partir du code (`crates/core`, `crates/player`,
`apps/desktop`, `crates/core/sql/schema.sql`) et de `plan-ecouter-v0.2.md`.
Même forme que les autres plans : état **constaté**, **options** comparées,
recommandation. Décidé : développement lancé le 18 oct. 2026, usage personnel seulement
(pas d'App Store). Le reste est une liste à trancher.

**Où on en est (19 oct. 2026)** : l'app « Rusty Valise » (`apps/mobile/`)
tourne sur l'iPhone. Étapes 0 (sauf les mesures), 2, 4A et 6 (sans les avis)
livrées ; étape 5 en version minimale (valises, albums, lecture) ; étapes 1,
3 (au-delà de « récents » et « peu écoutés »), et 7 restent ; 4B est faite, pas encore essayée sur l'iPhone. Le tableau
« Ordre et charge » porte l'état de chaque étape.

Légende d'effort : **S** < 1 jour · **M** 1 à 3 jours · **L** > 3 jours.

## L'idée

L'iPhone n'emporte pas la bibliothèque : il emporte une **valise**, c'est-à-dire
une sélection d'albums préparée par le Mac pour être découverte en mobilité.
Exemples : disques ajoutés récemment, albums peu écoutés, albums sur un thème.
La valise se renouvelle de temps en temps. Les écoutes faites sur le téléphone
reviennent au Mac.

Le Mac garde tout le calcul : CLAP, carte, Lama, enrichissement, loudness. Le
téléphone ne fait que **lire** : il lit une base SQLite réduite et des fichiers
audio, avec le même `player` que le bureau.

```
   Mac (rusty-music)                         iPhone (compagnon)
 ┌──────────────────────┐   valise/   ┌──────────────────────────┐
 │ sélection (règles)   │ ──────────▶ │ base réduite + audio     │
 │ réencodage Opus      │             │ lecture (crates/player)  │
 │ base réduite         │             │ journal d'écoutes, avis  │
 │ fusion du journal  ◀─┼──────────── │                          │
 └──────────────────────┘  journal    └──────────────────────────┘
```

## Constats dans le code

- **Tauri 2** (`Cargo.toml` du workspace), qui sait produire une app iOS
  (`tauri ios init`, projet Xcode généré, plugins natifs en Swift).
- **`crates/player`** ne dépend que de `core`, `wsola`, `rustfft`, `rubato`,
  `rodio` et `cpal`. `cpal` a un backend iOS (AudioUnit RemoteIO).
- **`crates/core`** est plus lourd qu'il ne faut pour un lecteur. Il embarque
  `notify`, `ureq`, `image`, `contour`, `geo-types`, `quick-xml`, `ebur128`
  ainsi que les modules d'enrichissement (MusicBrainz, Discogs, Last.fm,
  Deezer, Ollama…). Le lecteur n'en appelle que `decode`, `gapless`, `opus`
  et `loudness`. Il faudra des *features* (étape 1).
- **L'identité d'un morceau est son chemin absolu** : `tracks.path`,
  `ecoute.chemin`, `favori.chemin`, playlists. C'est commode : le journal
  du téléphone pourra porter le chemin d'origine, et la fusion se fait sans
  table de correspondance.
- **Critères de sélection déjà disponibles** :
  - récence : `tracks.added_at`, et la date d'ajout plus fine `ajoute_le` de
    `db.rs` ;
  - écoutes : table `ecoute` (journal), `jours_depuis_ecoute`, `favori` ;
  - popularité : `track_popularite`, `popularite` ;
  - thème : genres (`mb_genres`, `lastfm_tags`), familles de la carte
    (`features.cluster`), voisins (`decouvrir_voisins`), requête CLAP-texte,
    spec Lama ;
  - outils : `filtres_playlist.rs` (`selectionner`, `plafonner_par_artiste`,
    `ajuster_a_duree`) et `playlists.rs` (`ecrire_m3u8`).
- **Enrichissement à emporter** : biographies (`theaudiodb_artistes`),
  critiques (`critiques`, attribution CritiqueBrainz obligatoire), crédits
  (`credits_discogs`), loudness (`track_loudness`, `album_loudness`). Les
  pochettes sont dans un cache disque (`<données app>/pochettes/`, voir
  `cover` dans `apps/desktop/src/main.rs`).
- **« En cours de lecture »** passe par `souvlaki`, déclaré pour macOS
  seulement : il n'y a rien pour iOS.

## Étape 0 — Prototype qui lève les risques · **M**

**Avancement (18 oct. 2026)** — `apps/mobile/` (« Rusty Valise »,
`fm.rustymusic.compagnon`) :
- `crates/core` et `crates/player` **compilent pour `aarch64-apple-ios` sans
  modification**. Le découpage de l'étape 1 n'est donc plus un préalable : il
  ne sert plus qu'à alléger le binaire ;
- la session audio se règle **en Rust** (`src/session_audio.rs`, par
  `objc2-avf-audio`, déjà tiré par `cpal`) : pas de plugin Swift pour cette
  partie ;
- l'app lit les valises du dossier Documents (`$RUSTY_VALISES` sur le Mac),
  affiche les albums par règle, les pistes, et joue par `Player`.
  `set_resolveur` traduit chemin d'origine → fichier de la valise, et le gain
  d'album vient de la base ;
- `Info.ios.plist` : `UIBackgroundModes = audio`, partage de fichiers par le
  Finder ;
- projet Xcode généré (`cargo tauri ios init`, `gen/apple/`). Il a fallu
  `xcodegen`, `libimobiledevice` et `cocoapods` (Homebrew) ;
- **l'app tourne sur le simulateur** (iPhone 18 Pro, iOS 27.1) : la
  valise d'essai s'ouvre, les albums s'affichent par règle avec leurs
  pochettes ;
- « En cours de lecture » et les commandes à distance sont écrits en Rust
  (`src/en_cours.rs`, `objc2-media-player`) : **aucun plugin Swift** n'a été
  nécessaire (point à trancher n° 2) ;
- **l'app tourne sur l'iPhone** (iPhone 11 Pro, iOS 27.0.1, 18 oct. 2026) :
  lecture, arrière-plan écran verrouillé, « En cours de lecture » et
  commandes à distance vérifiés à la main ;
- la pochette sur l'écran verrouillé passe par `MPMediaItemArtwork`,
  appelé par `msg_send!` (`objc2-media-player` ne génère son constructeur
  que pour macOS), l'`UIImage` étant faite depuis le JPEG de la valise
  (`objc2-core-foundation`) ;
- interface (18 oct.) : pas d'en-tête, ▶ sur chaque pochette, lecteur
  toujours complet en bas (pochette, titre, curseur, précédente / pause /
  suivante) ; un toucher sur la piste en cours mène à son album. Icônes
  SVG ; icône de l'app : un vinyle dont l'étiquette est l'avatar GitHub
  (`apps/mobile/icons/icon.png`, déclinée dans `gen/apple/Assets.xcassets`) ;
- interface (25 déc.) : le lecteur n'est plus toujours complet. C'est une
  barre basse (pochette, titre, pause, suivante, l'avancement en filet) qui
  laisse l'écran aux pochettes ; un toucher sur le titre, ou glisser vers le
  haut, la déplie en lecteur complet (curseur, précédente, file, ✦, « Sur le
  Mac ») ; elle se replie par sa poignée, en glissant vers le bas, ou dès
  qu'on change d'écran ou qu'on fait défiler. La valise de l'iPhone a sa
  recherche (artiste, album), comme la vue A–Z d'un ordinateur. Les grilles
  demandent la vignette de 300 px (`pochette://localhost/petite/<id>`) ;
  le lecteur déplié porte l'aléatoire et la répétition (aucune, toute la
  file, le morceau), ceux du lecteur du bureau, retenus avec la session ;
  l'album qui joue est marqué dans les grilles, l'écran d'un album dit son
  nombre de morceaux et sa durée, et l'artiste d'un morceau quand ce n'est
  pas celui de l'album ;
- **reste** : les mesures (batterie, gapless).

**Installer sur l'iPhone** (compte Apple gratuit, « Personal Team ») :
1. Xcode → Settings → Accounts → Manage Certificates → « + » Apple
   Development. Si `security find-identity -v -p codesigning` ne voit pas
   le certificat, il manque l'intermédiaire Apple WWDR G3
   (apple.com/certificateauthority) dans le trousseau.
2. `cargo tauri ios build --debug --target aarch64 --export-method
   debugging` (`--debug` obligatoire, voir le piège 5) (équipe dans `tauri.conf.json`, `developmentTeam`), puis
   `xcrun devicectl device install app --device <UDID> "gen/apple/build/arm64/Rusty Valise.ipa"`.
3. L'option « Mode développeur » de l'iPhone (Réglages → Confidentialité
   et sécurité) n'apparaît qu'**après une première tentative
   d'installation**, refusée. L'activer, redémarrer, réinstaller.
4. Sur l'iPhone : Réglages → Général → VPN et gestion de l'appareil → se
   fier au développeur. L'app expire au bout de 7 jours (compte gratuit) :
   réinstaller, les Documents restent — `./scripts/reinstaller-valise.sh`
   fait les étapes 2 (ménage de `gen/apple/build/arm64`, construction,
   installation) et trouve seul l'iPhone appairé, en USB ou en Wi-Fi.
5. Déposer une valise : `xcrun devicectl device copy to --device <UDID>
   --domain-type appDataContainer --domain-identifier fr.rousseau.rustyvalise
   --source <valise> --destination Documents/<nom>` (ou le Finder).

L'identifiant `fm.rustymusic.compagnon` était déjà pris chez Apple : l'app
est `fr.rousseau.rustyvalise`.

**Pièges de construction (Xcode 27, Swift 6.4)** :
1. `swift-rs` 1.0.9 compile le paquet Swift de Tauri avec `--arch`, et le
   nouveau moteur de SwiftPM analyse alors les modules contre le SDK macOS
   (« clang dependency scanning failure … AppKit »). Corrigé en amont, mais
   pas encore publié : `[patch.crates-io]` dans `Cargo.toml` sur le commit
   corrigé, à retirer à la prochaine version.
2. Une bibliothèque statique ne déclare pas ses frameworks à l'édition de
   liens Xcode. AudioToolbox, CoreAudio, AVFAudio et MediaPlayer sont donc
   ajoutés à la main dans `gen/apple/project.yml` (puis `xcodegen
   generate`). La clé `bundle > iOS > frameworks` de Tauri n'a aucun effet
   ici. À reporter si `cargo tauri ios init` régénère le fichier.
3. iOS 27 arrête au lancement une app sans cycle de vie par scènes. `tao`
   ne branche son délégué de scène que si `Info.ios.plist` déclare
   `UIApplicationSceneManifest > UIApplicationSupportsMultipleScenes`.
4. `cargo tauri ios build` ne remplace pas un `.app` déjà présent dans
   `gen/apple/build/arm64-sim/` (« Directory not empty ») : le supprimer
   avant de reconstruire, sinon on réinstalle l'ancienne version sans le
   savoir.
5. Construction optimisée (sans `--debug`) : `swift-rs` compile alors le
   paquet Swift de Tauri en `release`, et Swift 6.4 y laisse
   `log_stdout`, `on_webview_created`, `run_plugin_command` en symboles
   locaux (« Undefined symbols »). `[profile.release.package.tauri] debug
   = 1` dans `Cargo.toml` le fait compiler en `debug`. Le `cdylib` a été
   retiré de `apps/mobile` (Android seulement). **Mais la construction
   optimisée plante au lancement** (iOS 27.0.1, iPhone 11 Pro) :
   `EXC_BAD_ACCESS` dans `objc_retain`, appelé par
   `-[UIApplication _connectUISceneFromFBSScene:transitionContext:]`.
   `tao` sans optimisation n'y change rien ; cause non trouvée. On construit
   donc avec `--debug` : les dépendances y sont déjà optimisées
   (`[profile.dev.package."*"] opt-level = 3`), seuls nos crates ne le sont
   pas.

**Préalable (levé le 18 oct. 2026)** : Xcode complet (SDK iOS, signature,
déploiement) et les cibles Rust `aarch64-apple-ios` et `aarch64-apple-ios-sim`.
Xcode et le simulateur prennent plusieurs dizaines de Go : il reste 28 Go
sur le SSD.

Toute la suite dépend de cette étape. Il faut construire le plus petit projet
Tauri iOS qui :

1. lit un FLAC, un M4A et un Opus embarqués dans l'app, par
   `rusty_music_player` (le chemin `ouvrir` réel, gapless compris) ;
2. **continue écran verrouillé** et application en arrière-plan ;
3. s'affiche dans « En cours de lecture » (écran verrouillé, centre de
   contrôle) et répond aux boutons des AirPods ;
4. se met en pause proprement sur un appel entrant ou un débranchement de
   casque, et reprend après l'appel.

**Ce qu'il faut en Swift** (petit plugin Tauri, environ 150 lignes) —
*prévision dépassée : tout a été écrit en Rust par `objc2` (`src/session_audio.rs`,
`src/en_cours.rs`) ; les interruptions et changements de route restent à
vérifier* :
- `AVAudioSession` en catégorie `.playback`, et `UIBackgroundModes = audio`
  dans `Info.plist` ;
- les notifications d'interruption et de changement de route, renvoyées au
  Rust comme des événements ;
- `MPNowPlayingInfoCenter` (titre, artiste, pochette, position) et
  `MPRemoteCommandCenter` (lecture, pause, suivant, précédent, position).

Le projet tient à « tout en Rust à l'exécution ». Ce plugin n'y déroge pas
vraiment : ce n'est ni Python ni un processus externe, mais l'accès à des API
système qui n'existent qu'en Objective-C/Swift. Il fait le pendant de
`souvlaki` sur macOS. La voie 100 % Rust (`objc2` + `objc2-av-foundation`,
`objc2-media-player`) existe aussi ; le prototype dira laquelle est la moins
fragile.

**Mesures à rapporter** :
- consommation sur une heure, écran éteint, contre Musique d'Apple sur les
  mêmes fichiers. `cpal` garde le processeur éveillé pour décoder, alors
  qu'`AVPlayer` profite du décodage matériel ;
- blanc aux raccords d'album (`verif_gapless` adapté) ;
- charge du bouton « E » (WSOLA + excitation) sur un iPhone récent.

**Option de repli si la consommation est mauvaise** : lire par `AVPlayer` (plugin
Swift), en Rust ne garder que la base et la logique de file. On perd le bouton
« E », le time-stretch et le décodage maison. Opus n'est lu par `AVPlayer` qu'en
conteneur CAF, ce qui imposerait AAC dans la valise (étape 2). À ne retenir que
si le prototype l'impose.

## Étape 1 — Découper le code · **M**

**Objectif** : un binaire iOS qui ne tire ni Burn, ni `ort`, ni la carte, ni
l'enrichissement réseau.

- `crates/core` : features Cargo. Par défaut `complet` (comportement actuel),
  plus une feature `lecteur` qui ne garde que `db` (lecture), `decode`,
  `gapless`, `opus`, `loudness` (lecture des valeurs, pas la mesure),
  `memoire`, `session` et `playlists`. `notify`, `ureq`, `image`, `contour`,
  `geo-types` et `quick-xml` deviennent optionnels.
  - Option A : features dans `core` — peu de déplacement, mais beaucoup de
    `#[cfg(feature)]` dans `db.rs` (317 Ko).
  - Option B : extraire un crate `crates/base` (schéma, `TrackRow`, requêtes
    de lecture, mémoire d'écoute) que `core` réexporte.
  - **Recommandation : B.** `db.rs` mélange lecture et passes
    d'enrichissement ; une frontière nette sert aussi le bureau.
- `crates/player` : vérifier qu'il compile pour `aarch64-apple-ios` sans
  autre changement que la dépendance à `base`.
- Nouvelle application `apps/mobile/` (Tauri, iOS seulement au départ) qui
  dépend de `base` et `player`, plus le plugin Swift de l'étape 0.
- `cargo deny check` sur le sous-ensemble mobile (voir « Distribution »).
- `scripts/verifier.sh` : `cargo check --target aarch64-apple-ios -p
  rusty-music-mobile` — fait le 8 nov. 2026 (étape `ios`, sautée sans la
  cible Rust ; pas dans la CI).

## Étape 2 — Le format de valise · **M** — **livrée (18 oct. 2026), sans réencodage**

**Fait** : `crates/valise/src/valise.rs` (alors dans `core`) + `rusty-music valise exporter`.
Essai sur la bibliothèque réelle : sélection de 26 albums pour 3 Go en
1,5 s ; un export de 600 Mo donne 8 albums, 79 pistes, une base de 456 Ko et
des pochettes de 17 à 130 Ko. La copie est quasi instantanée sur APFS
(`fs::copy` clone les fichiers). Écarts au plan ci-dessous :
- les fichiers de la valise sont nommés `audio/<id>/NN - Titre.<ext>`, avec
  l'extension d'origine ;
- la correspondance piste → fichier vit dans une table `valise_fichier`
  (`track_id`, `album_id`, `fichier`) plutôt que dans une colonne de
  `tracks` : `tracks` garde exactement le schéma du bureau ;
- `valise_album` (ordre, règle, pochette) et `valise_info` (format, date,
  règles) complètent la base ;
- **pas de réencodage Opus** : la bibliothèque est en MP3 à 98,5 %
  (27 321 MP3, 355 M4A, 22 FLAC sur 27 721 pistes), qui se copient tels
  quels de toute façon. Le réencodage des quelques sources sans perte attendra.
  Il demanderait libopus, donc `cmake` au build ;
- la pochette exportée passe par `Library::lire_pochette`, comme le bureau
  et la CLI : le choix « Image du dossier » fait dans les vérifications
  (table `pochette_choix`) voyage donc dans la valise.


Une valise est un **dossier** autonome, versionné et lisible sans le Mac :

```
<sortie>/
  valise.json        manifeste : version du format, id, date, règles qui
                     l'ont produite, budget, liste des albums
  base.sqlite        base réduite (schéma ci-dessous)
  pochettes/<id>.jpg 600 px, une par album
  vignettes/<id>.jpg 300 px, pour les grilles (25 déc. ; absente d'une
                     valise plus ancienne et du catalogue : le téléphone
                     prend alors la pochette)
  audio/<album-id>/NN - Titre.<ext>
```

**Base réduite** : le même schéma que le bureau, restreint aux pistes de la
valise. Le code de lecture de `base` reste ainsi le même des deux côtés.

| Table | Contenu |
|---|---|
| `tracks` | pistes de la valise ; `path` = chemin **d'origine** (identité) ; le fichier dans la valise est donné par `valise_fichier` |
| `track_loudness`, `album_loudness` | valeurs mesurées sur le Mac (pas de remesure sur l'iPhone) |
| `track_popularite`, `mb_genres` | jauge, genres affichés |
| `theaudiodb_artistes`, `critiques`, `credits_discogs` | textes ; l'attribution CritiqueBrainz voyage avec la critique |
| `favori` | état au moment de l'export |
| `ecoute` | **vide** à l'arrivée ; c'est le journal du téléphone |

Exclus : `features` (vecteurs CLAP, inutiles sans calcul), carte, `session`
du bureau, files de travail (`*_fetched`, `scan_failures`).

**Audio : réencoder ou non.**

| Option | Taille d'un album (≈ 45 min) | Pour | Contre |
|---|---|---|---|
| Fichiers d'origine | FLAC ≈ 300 Mo | aucun traitement, fidèle | 30 albums ≈ 9 Go |
| **Opus 160 kb/s** | ≈ 55 Mo | transparent à l'écoute pour l'immense majorité, déjà lu par le cœur (`opus-pure` depuis le 8 nov.), gapless déjà vérifié (granule de fin) | réencodage sur le Mac (≈ quelques s par album) |
| AAC 256 kb/s | ≈ 85 Mo | lu nativement par `AVPlayer` | encodeur AAC : Apple (AudioToolbox, macOS seulement) ou FDK (licence non libre) |

**Recommandation initiale : Opus 160 kb/s par défaut, avec une case
« garder les originaux »** — révisée : voir « Fait » ci-dessus, les
originaux suffisent tant que la bibliothèque reste en MP3. Les sources déjà avec perte (MP3, M4A) sont copiées telles
quelles plutôt que réencodées : réencoder une source avec perte dégrade sans
rien gagner.

Encodage : crate `opus` (liaison de libopus, BSD) et `ogg` (déjà au
workspace) pour le conteneur. Sur le Mac, à l'export seulement : le téléphone
n'encode jamais. Les tags sont recopiés par `lofty` (commentaires Vorbis) pour
que les fichiers restent lisibles hors de l'app.

**Livrable** : `rusty-music valise exporter --regles <...> --budget 4G
--sortie <dossier>` dans `crates/cli`, testé en écrivant une valise et en la
relisant avec `base` en mode lecture.

## Étape 3 — La sélection · **L** — **en partie livrée (19 oct. 2026) : mode Valise du bureau**

**Ce qui est fait.** Un mode **Valise** du rail, sous Découvrir (et non un
panneau de Bibliothèque comme prévu plus bas : la valise a ses propres gestes,
iPhone compris). Au centre, la composition :
- des **lignes** « règle + nombre d'albums », dans l'ordre, chacune prenant
  parmi ce que les précédentes ont laissé (`valise::Part`) : **Récents**,
  **Peu écoutés**, **Famille** (une famille de la carte, tirée au sort),
  **Au hasard** ;
- des **limites** : taille de la valise (Go), albums par artiste, pistes par
  album ;
- la **liste** de ce qui partira (famille, règle, taille, écoutes), où l'on
  **garde** un album (pris avant les règles, d'une valise à l'autre) ou
  l'**écarte** (aucune règle ne le reprend) ; « Nouveau tirage » change la
  graine.
Les réglages vivent dans la base (`valise_preparation`, un JSON) : l'aperçu
les enregistre, l'envoi les relit. La CLI garde le partage du budget à parts
égales (`Part::budget`).

**Reste** : oubliés, genre / décennie, autour d'un artiste, phrase libre,
playlist ; la mémoire des valises (table `valise`, verdicts).

L'unité est l'**album**, entier, dans l'ordre des pistes. La sélection
répond à un **budget** (en Go, ou en nombre d'albums) partagé entre une ou
plusieurs règles, chacune avec sa part.

| Règle | Source | Détail |
|---|---|---|
| Récents | `ajoute_le` (repli `added_at`) | albums ajoutés depuis N jours, ou les N derniers |
| Peu écoutés | `ecoute` agrégé par album | jamais écoutés, puis écoutés il y a longtemps (`jours_depuis_ecoute`), en excluant les favoris déjà connus |
| Oubliés | `ecoute` + `favori` | aimés, plus écoutés depuis plus d'un an |
| Thème : genre / décennie | `mb_genres`, `year` | choix dans une liste |
| Thème : famille / quartier | `features.cluster`, carte | « un quartier de Paris » |
| Thème : autour d'un artiste | `decouvrir_voisins`, voisinage CLAP | l'artiste plus ses voisins |
| Thème : phrase libre | CLAP-texte ou spec Lama | « jazz modal des années 60 » ; le Mac fait le travail |
| Playlist | `playlist_piste` | albums complets des pistes d'une playlist, ou la playlist seule |

**Diversité** : pas plus de 2 albums par artiste (réutiliser l'idée de
`plafonner_par_artiste`), et un mélange de popularités pour que la valise ne
soit pas faite que d'obscurités.

**Mémoire des valises** : une table `valise` (id, date, règles) et
`valise_album` (valise, album, verdict) côté Mac. On évite ainsi de reproposer
un album déjà emporté et refusé, et la rotation (étape 7) devient possible.

**Interface (bureau)** : dans l'écran Bibliothèque, un panneau « Préparer une
valise ». Il présente le budget, les règles et leurs parts, puis un aperçu en
grille de pochettes, avec la possibilité de retirer ou d'épingler un album
avant l'export. L'aperçu se met à jour à chaque changement. À construire selon
`interface-guidelines.md` (règle 10, jetons de gabarit).

## Étape 4 — Le transfert · **S** puis **M**

| Option | Effort | Pour | Contre |
|---|---|---|---|
| **A. Finder (câble ou Wi-Fi de synchro)** | S | aucun code réseau : `UIFileSharingEnabled` + `LSSupportsOpeningDocumentsInPlace`, la valise se glisse dans le dossier de l'app depuis le Finder | geste manuel ; le journal revient par le même chemin, à la main |
| **B. Wi-Fi local** | M | un bouton « Synchroniser » des deux côtés : le Mac sert la valise en HTTP, l'iPhone la découvre (Bonjour, crate `mdns-sd`), télécharge ce qui manque et renvoie son journal | autorisation « réseau local » d'iOS (`NSLocalNetworkUsageDescription`, `NSBonjourServices`) ; un serveur de plus dans l'app de bureau |
| C. Tailscale + Garage | M | marche hors de la maison | dépend de Tailscale actif sur l'iPhone ; Garage est pensé pour les données d'étude, pas pour ça |
| D. iCloud Drive | S | rien à écrire | occupe le quota iCloud ; synchronisation opaque |

**Recommandation : A pour la v1, B ensuite.** A permet de tester tout le
reste (format, lecture, retour d'écoutes) sans écrire de réseau. B est ce
qui rend l'usage agréable et doit transférer par **différence** : seuls les
albums ajoutés transitent, les retraits se font par le manifeste.

**Fait (19 oct. 2026) : A sans Finder, depuis le bureau.** Le bouton
« Envoyer sur l'iPhone » du mode Valise passe par `xcrun devicectl`
(`apps/desktop/src/iphone.rs`), en USB ou en Wi-Fi d'appairage (iPhone
déverrouillé, même réseau) :
1. rapatrie le `journal.json` de chaque valise du téléphone et l'importe ;
2. prépare la valise dans les données de l'app (`valise-envoi/`) ;
3. vide les anciennes valises (depuis le 23 déc. 2026, avant l'envoi et non
   après : l'iPhone n'avait pas la place des deux). `devicectl` ne sait pas
   supprimer : celles dont le journal est repris, ou qui n'en ont pas, et les
   envois interrompus (sans `valise.json`) sont listés dans
   `Documents/a-retirer.json` ; le Mac relance l'app, qui les supprime à son
   lancement (`retirer_valises_remplacees`) et écrit la place libre dans
   `Documents/place.json`. L'iPhone doit être déverrouillé ;
4. si la place suffit, dépose la valise dans
   `Documents/valise-AAAA-MM-JJ-HHMM` ;
5. efface la copie locale.
Un envoi interrompu laisse l'iPhone sans valise jusqu'au suivant (accepté).
Tout recopier à
chaque envoi : la différence ne passe que par le Wi-Fi (ci-dessous).

**Fait (3 nov. 2026) : B, par différence.** Tranché le même jour : le Mac
envoie, l'iPhone prend. « Envoyer sur l'iPhone » sans câble, iPhone appairé
(voir « Passage de la lecture », B), prépare la valise dans
`valise-wifi/<nom>` des données de l'app **sans recopier l'audio**
(`valise::preparer` : base, pochettes, manifeste, et la liste des fichiers
avec leur chemin d'origine et leur taille), décrite par `envoi.json` pour
survivre à un redémarrage. Le serveur Wi-Fi (`apps/desktop/src/wifi.rs`) sert
l'audio depuis la bibliothèque, et rien d'autre que les fichiers de cette
valise. Au lancement et à chaque retour au premier plan, l'app
(`apps/mobile/src/synchro.rs`), sur son propre fil :
1. renvoie au Mac le journal de chaque valise du téléphone ; un échec arrête
   tout, rien n'est remplacé ;
2. monte la nouvelle valise dans `.<nom>.partielle` : un fichier que le
   téléphone porte déjà (même chemin d'origine, même taille) est repris par
   **lien dur**, les autres sont téléchargés (fichier provisoire puis
   renommage) ; le manifeste arrive en dernier ;
3. la met à sa place, retire les anciennes (la valise ouverte attend, comme
   après le câble) et accuse réception ; le Mac efface sa copie.
iOS suspend l'app peu après sa sortie du premier plan : le fil s'arrête sur
une erreur réseau, la prochaine ouverture reprend où il en était. Une ligne
dit l'avancement (« 120 / 340 morceaux · 1,2 / 3,4 Go »), puis l'arrivée
(« dont 280 déjà sur l'iPhone »). Un envoi par le câble rend caduque la
valise qui attendait le Wi-Fi. À essayer pour de vrai : une valise de
plusieurs Go, l'app quittée puis rouverte en cours de route.

Le rail montre l'iPhone appairé, l'**échéance** de l'app (expiration du profil
de signature, `devicectl device profile list`) et les valises qu'il porte.
« Renouveler l'app » lance `scripts/reinstaller-valise.sh` (construction
`--debug` + installation), seulement si le dépôt et Xcode sont là. Xcode
réutilise le profil tant qu'il n'a pas expiré : réinstaller avant l'échéance
ne la repousse pas forcément.

Côté iPhone, marquer le dossier audio « exclu de la sauvegarde »
(`isExcludedFromBackup`) : sinon chaque valise gonfle la sauvegarde iCloud.

## Étape 5 — L'app Écouter mobile · **L**

**Version minimale livrée (18 oct. 2026)** : liste des valises, grille des
albums par règle (▶ sur chaque pochette pour lancer l'album), écran album
(pistes), lecteur complet toujours visible en bas, pochette sur l'écran
verrouillé. La piste suivante est préchargée (gapless). Interface volontairement
sobre : pas d'en-tête, un toucher pour lancer.

**File et reprise de session (22 oct. 2026)** :
- **file** : « À la suite » sur l'écran d'un album (lance l'album si rien ne
  joue) ; bouton file dans le lecteur → écran *File* : pistes passées
  estompées, piste en cours en couleur, un toucher pour y sauter, × pour
  retirer. La piste en cours et celle déjà préchargée ne se retirent pas
  (`Player::verrou` — même règle que le bureau) ;
- **session** : table `session` de la base de la valise, écrite toutes les
  5 s par le fil natif (`src/session.rs`, mêmes fonctions du cœur que le
  bureau, `retenir` déplacé dans `rusty_music_core::session`). Au lancement,
  la valise rouverte est celle dont la session est la plus récente, la file
  revient **en pause** à sa position ; une valise remplacée par le Mac repart
  de zéro ;
- gains de normalisation calculés une fois à l'ouverture de la valise (le
  lecteur les demande pour toute piste ajoutée) ;
- vérifié : test de bout en bout sur une vraie valise et la sortie audio du
  Mac (`la_file_revient_en_pause_a_sa_position`, `--ignored`, variable
  `RUSTY_VALISE_ESSAI`) ; interface déroulée dans un harnais Chrome
  (backend simulé). **Pas encore essayé sur l'iPhone.**

**Reste** : biographie, critique, crédits, jauge ; avis ; « N » / « E » ;
section mobile d'`interface-guidelines.md`.

Interface à part de `apps/desktop/ui/js/` (14 000 lignes, pensées pour le
rail et l'inspecteur). On en reprend les **jetons** (couleurs, typographie,
`--familles`) et la logique de jauge de popularité, pas la mise en page.

Écrans :
1. **Valise** : grille de pochettes, regroupée par règle d'origine
   (« Récents », « Peu écoutés », « Jazz modal… »), avec la date de la valise
   et la place occupée.
2. **Album** : pochette, pistes, durée, jauge, biographie de l'artiste,
   critique (avec attribution), crédits.
3. **Lecture** : plein écran, mini-lecteur en bas des autres écrans,
   position, normalisation « N » (valeurs de la base), « E » si le
   prototype le permet.
4. **File** : ordre, retrait. Pas de glisser-déposer en v1.

**Avis sur un album** (ce qui rend la valise utile au retour) : « garder »
(→ favori), « pas pour moi », « à réécouter ». Un album écouté en entier est
marqué automatiquement.

**Persistance** : la session (file, position) dans la base de la valise,
table `session`, comme le bureau. Reprise au relancement.

`interface-guidelines.md` ne couvre que le bureau ; y ajouter une section
mobile (cibles tactiles ≥ 44 pt, une colonne, zones sûres) avant de
construire.

## Étape 6 — Le retour des écoutes · **M**

**Livré (18 oct. 2026), version courte** : le suivi d'écoute du bureau
(`SuiviEcoute`, 30 s réellement jouées ou la moitié d'une piste courte) est
passé dans `crates/core/src/memoire.rs`, commun aux deux apps. L'iPhone note
chaque écoute dans la table `ecoute` de sa valise et réécrit
`journal.json` à la racine de la valise. `rusty-music valise importer
<valise ou journal.json>` verse les écoutes dans la base du Mac ; une écoute
déjà présente (même chemin, même instant) n'est pas recomptée, ce qui
remplace le numéro de séquence prévu ci-dessous. Les avis (table `avis`)
restent à faire.

L'iPhone écrit dans la table `ecoute` de sa valise (chemin **d'origine**,
horodatage) et ses avis dans une table `avis`. À la synchronisation :

- **Mac** : insère les écoutes dans sa table `ecoute`, applique les avis
  (`favori`, `valise_album.verdict`). Pour ne pas importer deux fois, chaque
  ligne du journal porte un numéro de séquence ; le Mac retient le dernier
  numéro importé par valise.
- **Même seuil d'écoute** que le bureau : une écoute compte au même moment
  dans la piste des deux côtés, pour que « peu écoutés » garde son sens.
- Les écoutes pourront ensuite alimenter ListenBrainz/Last.fm si le scrobble
  arrive un jour côté bureau : il suffira de les avoir horodatées
  correctement.

Avec l'option A (Finder), le journal est un `journal.json` que l'iPhone
dépose dans son dossier et que le Mac lit par `rusty-music valise importer`.

## Étape 7 — La rotation · **M**

« Renouveler la valise » sur le Mac :
1. importe le journal (étape 6) ;
2. retire les albums écoutés en entier, refusés ou gardés (les gardés
   rejoignent les favoris : ils sont « découverts ») ;
3. complète selon les mêmes règles jusqu'au budget ;
4. produit un **manifeste de différence** (ajouts, retraits) que le transfert
   applique sans tout recopier.

Option : une valise peut épingler des albums qui survivent à la rotation.
— **Fait en partie** : les albums gardés du mode Valise survivent aux
tirages, et l'envoi remplace l'ancienne valise après en avoir repris les
écoutes. Restent les points 2 (retirer ce qui est écouté en entier) et 4 (la
différence).

## Passage de la lecture Mac ↔ iPhone · **M** — **A et B faits** (2 et 3 nov. 2026)

**L'idée** : quitter le bureau en emportant ce qui joue — piste, position,
file — et le retrouver sur l'iPhone ; au retour, l'inverse. Idée et méthode
reprises du `handoff.ts` de [Disc Player](https://github.com/eudj1n/snowsky-disc-player)
(MIT, `MODELES.md`), qui fait passer la musique entre le baladeur et le
navigateur.

**Ce que Disc Player en enseigne.** Chaque pas est **confirmé par une
lecture** de l'autre côté, et rien n'est rejoué après une issue incertaine :
la source est mise en pause *avec confirmation* avant que la destination ne
sonne, depuis la position lue sur la source ; au retour, la file de la
destination reprend **au même rang si elle n'a pas changé**, sinon on rejoue
la source depuis la piste ; un geste fait à la main sur la source pendant ce
temps reprend la main (la destination se met en pause). Jamais deux appareils
qui jouent à la fois, jamais un morceau perdu sans le dire.

**Constaté chez nous.** Les deux côtés savent déjà ce qu'il faut transporter :
la session (file, position) est la même table `session`, écrite par les mêmes
fonctions du cœur (`rusty_music_core::session`) au bureau et dans la valise
(étape 5). Deux différences de fond avec Disc Player :
- **l'iPhone ne porte qu'une valise**, pas toute la bibliothèque : une piste
  du Mac n'y est que si son album est parti ; la file se réduit alors à ce que
  la valise contient (et le dit) ;
- **pas de canal en direct** aujourd'hui : l'envoi passe par `xcrun devicectl`
  (fichiers déposés, quelques secondes, iPhone déverrouillé) ; la
  synchronisation Wi-Fi (étape 4B) n'existe pas encore.

| Option | Effort | Pour | Contre |
|---|---|---|---|
| A. **Par fichier, avec l'envoi** : « Emporter la lecture » dépose une `session-passage.json` (chemins → identifiants de la valise, position, file) par `devicectl`, met le Mac en pause **après** le dépôt confirmé ; l'app la lit au lancement et revient en pause à la position | S | réutilise l'étape 4A et la reprise de session (22 oct.) ; aucun réseau | pas de retour iPhone → Mac en direct ; il faut le câble ou le Wi-Fi d'appairage ; quelques secondes |
| B. **Par le Wi-Fi local** (avec l'étape 4B) : le Mac sert sa session en HTTP, l'iPhone la découvre (Bonjour) ; dans les deux sens, chaque pas confirmé comme chez Disc Player | M | les deux sens, sans câble, en une seconde ; même serveur que la synchronisation par différence | dépend de 4B (autorisation « réseau local » d'iOS, un serveur de plus) |
| C. Handoff d'Apple (`NSUserActivity`) | M | le geste natif (icône dans le Dock, la barre des apps) | les deux apps doivent être signées par la même équipe, avec les droits Handoff : à vérifier avec un compte gratuit à 7 jours ; Tauri n'expose pas `NSUserActivity` (à écrire en `objc2`, comme « En cours de lecture ») |

Règles communes, quelle que soit l'option : la source se met en pause avant
que la destination ne joue ; la destination reprend **en pause** (un passage
ne doit jamais faire sonner un iPhone dans une poche) ; une piste absente de la
valise est dite (« 3 morceaux de la file ne sont pas dans la valise »), jamais
sautée en silence ; les écoutes suivent le journal existant (étape 6).

**Recommandation : A tout de suite, B avec l'étape 4B** ; C seulement si le
compte de signature le permet.

**A, fait le 2 nov. 2026** (pas encore essayé sur l'iPhone) :
- format : `rusty_music_valise::passage` (`session-passage.json`, version 1) —
  la file en **chemins d'origine**, que la base d'une valise garde dans
  `tracks.path` : rien à traduire côté téléphone ;
- Mac : « Emporter la lecture » dans le bloc iPhone du mode Valise, et la
  commande ⌘K du même nom (`emporter_lecture`, `apps/desktop/src/valise.rs`).
  Le dépôt passe par `devicectl` ; le Mac se met en pause **après** le dépôt
  confirmé, et seulement si la piste n'a pas changé entre-temps (un geste fait
  sur le Mac garde la main, comme chez Disc Player). La position est lue avant
  le dépôt : l'iPhone reprend quelques secondes plus tôt, jamais plus tard ;
- iPhone : `apps/mobile/src/passage.rs`. Le fichier est lu au lancement (avant
  la dernière session du téléphone) et à chaque retour au premier plan, puis
  effacé, qu'il serve ou non. La valise rouverte est celle qui porte le plus
  de morceaux de la file ; la file s'y réduit, la lecture revient **en pause**,
  et une ligne au-dessus de l'écran dit ce qui manque (« 3 morceaux de la file
  ne sont pas dans la valise », ou que le morceau en cours n'y est pas et qu'on
  part du suivant). Le volume reste celui du téléphone ;
- à essayer pour de vrai : branché en USB, puis en Wi-Fi d'appairage ; app
  ouverte au premier plan, en arrière-plan, fermée.

**B, fait le 3 nov. 2026** (pas encore essayé sur l'iPhone ; la valise par
différence, sur le même serveur, est décrite à l'étape 4). Tranché le même jour : appairage par un
jeton déposé au câble, le passage avant la synchronisation, serveur à
l'écoute tant que l'app est ouverte dès qu'un iPhone est appairé.
- appairage : `rusty_music_valise::appairage`. Le premier envoi de valise ou
  passage par le câble tire un jeton (24 octets de `/dev/urandom`) et dépose
  `appairage.json` dans les Documents de l'app : nom du Mac, jeton, port
  (47391), adresses. « Oublier l'iPhone » (bloc iPhone de Valise) efface le
  jeton et arrête le serveur. Depuis le 24 déc. 2026, le jeton ne circule
  plus : l'ordinateur prouve d'abord qu'il l'a (défi, HMAC-SHA-256), puis
  l'iPhone présente un accès de 12 h tiré du même échange. Un refus ne touche
  plus à l'appairage de l'iPhone, il peut venir d'une autre machine. Les
  données restent en clair (HTTP, sans TLS) ;
- **pas de Bonjour**, contrairement au plan : sur iOS, le multicast brut
  (`mdns-sd`) demande le droit `com.apple.developer.networking.multicast`,
  qu'Apple accorde au cas par cas. Le fichier porte les adresses où chercher
  le Mac, dans l'ordre : son nom `.local` (résolu par le système, sans ce
  droit), son adresse sur la route par défaut, son adresse Tailscale s'il en a
  une. Seule autorisation demandée : « réseau local »
  (`NSLocalNetworkUsageDescription`) ;
- Mac : `apps/desktop/src/wifi.rs`, un serveur `tiny_http` sur son fil.
  « Emporter la lecture » essaie le câble d'abord ; sans câble, ou s'il
  échoue, le passage **attend** l'iPhone (une demi-heure au plus) et le Mac
  continue de jouer ; il ne se met en pause qu'à l'**accusé** de l'iPhone, et
  seulement s'il joue encore ce qu'il a confié. Le bouton se montre aussi sans
  Xcode, dès qu'un iPhone est appairé ;
- iPhone : `apps/mobile/src/wifi.rs`. Au lancement et à chaque retour au
  premier plan, l'app demande au Mac s'il tient un passage (après le fichier
  du câble), le reprend comme en A, puis l'accuse ; un passage déjà reçu
  (même instant d'émission) n'est pas rejoué. Sans valise qui porte la file,
  rien n'est accusé : le Mac continue. Dans l'autre sens, l'icône « Reprendre
  sur le Mac » du lecteur (montrée seulement quand le Mac répond) envoie la
  lecture ; le Mac la charge **en pause**, à son propre volume, en omettant
  les morceaux introuvables chez lui, et répond ce qu'il a repris ; l'iPhone
  se met alors en pause, sauf si sa lecture a changé entre-temps ;
- à essayer pour de vrai : l'autorisation « réseau local » au premier
  lancement ; le nom `.local` sur le Wi-Fi de la maison ; Tailscale hors de
  la maison ; les deux sens, app au premier plan puis revenue d'arrière-plan.

## Bibliothèque distante · **L** — **catalogue et lecture par cache faits** (6 déc. 2026)

**L'idée** : depuis l'iPhone, parcourir et écouter **toute** la bibliothèque
d'un ordinateur qui fait tourner rusty_music : ce Mac, ou l'iMac, passé
**sous Linux** (sa propre bibliothèque, rusty_music installé), pas seulement
la valise. « Mac » ci-dessous veut dire l'ordinateur qui sert. La valise reste ce
qu'on emporte sans réseau ; la bibliothèque distante est ce qu'on atteint
quand le Mac répond, à la maison ou par Tailscale.

**Constaté dans le code.** L'essentiel du canal existe (étape 4B) :
- serveur HTTP `tiny_http` du bureau (`apps/desktop/src/wifi.rs`), jeton,
  routes passage, valise, fichier, journal ; client `ureq` côté iPhone
  (`rusty_music_valise::appairage::Client`), donc hors de l'ATS d'iOS : le
  HTTP en clair vers une adresse Tailscale passe ;
- adresses déjà essayées dans l'ordre : nom `.local`, route par défaut,
  Tailscale ;
- `valise::preparer` écrit une base réduite et des pochettes (600 px) pour
  une sélection d'albums, sans recopier l'audio ;
- le serveur ne sert que les fichiers **d'une valise** (`fichier_valise`) ;
  il vit dans l'app de bureau et ne tourne que fenêtre ouverte ;
- un seul Mac appairé (`appairage.json`), appairage déposé **au câble** par
  `devicectl` : il faut Xcode, donc macOS — **impossible depuis l'iMac sous
  Linux** ;
- nom et adresses de l'appairage lus par `scutil` (`nom_du_mac`,
  `adresses` dans `wifi.rs`) : propre à macOS ; la recherche des adresses
  par socket UDP, elle, marche partout ;
- le lecteur décode toute la piste avant de jouer (V8, `suite.md`) : un
  flux progressif n'apporterait rien tant que cela ne change pas.

### Ce qu'il faut faire

**1. Le catalogue · M.** Le Mac prépare une base réduite de toute la
bibliothèque, sans audio : `valise::preparer` sur une sélection « tout »,
avec des **vignettes** (200 px au lieu de 600 : 2 000 albums × 80 Ko
feraient 160 Mo ; à 200 px, une quinzaine). Servie par
`GET /catalogue`, avec une version (horodatage de la dernière
`bibliotheque-modifiee`) : l'iPhone ne la retélécharge que si elle a changé.
Préparée à la demande, gardée dans les données de l'app jusqu'au prochain
changement. Une première version recopie tout le catalogue ; la différence
(albums ajoutés, retirés) seulement si la taille ou la durée le demandent.

**2. Les écrans · M.** Sur l'iPhone, une entrée « Bibliothèque de <Mac> »
au-dessus des valises, montrée seulement quand le Mac répond (sinon grisée,
avec la date du dernier catalogue : on peut parcourir, pas jouer). Mêmes
écrans qu'une valise (albums, album, lecteur, file), plus une **recherche**
(artiste, album, titre), indispensable au-delà de quelques centaines
d'albums. Pas de carte, pas de Lama : le calcul reste au Mac.

**3. La lecture par cache · M.** Toucher un morceau le télécharge **en
entier** dans `Caches/distant/` (fichier provisoire puis renommage, comme la
valise), puis le joue ; le suivant de la file part dès que le premier sonne.
Route `POST /fichier` élargie : tout chemin **sous une racine de la
bibliothèque** (contrôle `chemin_sur` + appartenance à `roots`), plus
seulement ceux d'une valise. Cache borné (5 Go par défaut, réglable), les
plus anciennement joués partent d'abord ; marqué `isExcludedFromBackup`.
Un geste « Garder » met l'album dans la prochaine valise (règle « gardés »
du mode Valise, qui existe). Les écoutes suivent le journal existant
(étape 6), versé au Mac qui possède le morceau.

Ordres de grandeur à mesurer : MP3 de 8 Mo en Wi-Fi local, sous la seconde ;
par Tailscale en 4G (≈ 20 Mb/s), 3 à 4 s avant le premier son. Si c'est trop,
la piste suivante préchargée masque l'attente dès le deuxième morceau ; la
lecture progressive (V15) redeviendrait alors utile.

**4. Plusieurs Mac · S.** `appairage.json` devient une liste d'appairages
(un par Mac, chacun son jeton) ; le passage et la valise restent liés au Mac
qui les a envoyés. Lecture de l'ancien format au premier lancement.

**5. Appairer sans câble · M** — **obligatoire pour l'iMac.** Le Mac affiche un **QR code** (bloc iPhone
du mode Valise) qui porte nom, port, adresses et jeton ; l'iPhone le lit par
la caméra (`AVCaptureMetadataOutput` en `objc2`, ou le scanner de
`VisionKit` ; `NSCameraUsageDescription`). Seule voie depuis Linux
(ni Xcode ni `devicectl`) ; le câble reste possible depuis macOS.
Sous Linux, le nom vient de `hostname` (ou `/etc/hostname`), et le nom
`.local` n'est annoncé que si **avahi-daemon** tourne (`systemctl status
avahi-daemon`) ; sans lui, l'iPhone passe à l'adresse locale puis à
Tailscale (`tailscale ip -4`), qui suffisent. `nom_du_mac` et `adresses`
gagnent une branche `cfg(target_os = "linux")`.

**6. Servir sans fenêtre · S à M.** Pour l'iMac sous Linux allumé en permanence :
sortir le serveur de `apps/desktop/src/wifi.rs` vers `crates/valise`
(il ne dépend que du cœur, du jeton et de `tiny_http`), et l'exposer par
`rusty-music servir` dans la CLI, lancé au démarrage par un service
**systemd utilisateur** (`~/.config/systemd/user/rusty-music-servir.service`,
`loginctl enable-linger` pour tourner sans session ouverte) sous Linux, par
un agent launchd sur un Mac. Pare-feu de l'iMac (`ufw`) : ouvrir 47391 sur
l'interface locale et `tailscale0` seulement. L'app de bureau reprend le même serveur. Un seul
des deux à la fois sur le port 47391 : le second qui démarre le dit et
s'efface.

### Fait le 6 déc. 2026 : catalogue et lecture par cache (1, 2, 3)

Pas encore essayé de bout en bout : l'app de bureau installée doit être
reconstruite pour servir le catalogue.
- **Catalogue** : `valise::preparer_catalogue` (tous les albums par
  `selection_complete`, rangés par artiste puis année ; vignettes de 200 px)
  et `valise::empreinte_bibliotheque` (nombre de pistes, plus grand id,
  somme des `mtime`) pour la version. Mesuré sur la bibliothèque (2 266
  albums, 30 577 pistes) : **24 s** en debug, **71 Mo** (base 43 Mo, sans
  les empreintes CLAP ; vignettes 28 Mo, 77 albums sans pochette).
  `rusty-music valise catalogue <sortie>` le prépare à la main.
- **Protocole** (`appairage.rs`) : `GET /v1/catalogue` (202 le temps de le
  préparer), `POST /v1/catalogue/fichier`, `POST /v1/morceau` par chemin
  d'origine. Côté Mac (`apps/desktop/src/wifi.rs`), préparé sur son fil
  dans une connexion à part à la première demande, ou quand l'empreinte a
  changé ; gardé dans `catalogue-wifi/` (`catalogue.json`) d'un lancement à
  l'autre. Un morceau n'est servi que si la base connaît son chemin.
- **iPhone** (`apps/mobile/src/distant.rs`) : le catalogue vit dans
  `Documents/.bibliotheque` et s'ouvre comme une valise (même base, même
  mémoire d'écoute, journal renvoyé au Mac). Une version neuve arrive dans
  `.bibliotheque.neuve` et prend la place à la prochaine ouverture, en
  reprenant les écoutes de l'ancienne ; les vignettes inchangées passent par
  lien dur. Les morceaux vont dans le dossier des caches (`morceaux/`,
  5 Go, les moins récemment joués partent), la piste touchée d'abord, puis
  trois à l'avance sur un fil à part ; un morceau qu'une valise porte est
  joué depuis la valise. `Player::play_depuis` ouvre seulement la piste de
  départ (sinon une piste absente serait enjambée).
- **Écrans** : « Bibliothèque de <Mac> » en tête des valises (ouverte
  d'office si elle est seule), albums rangés par initiale d'artiste, champ de
  recherche (artiste, album, sans accents), vignettes demandées à l'approche
  de l'écran. « Le morceau arrive du Mac… » pendant l'attente.
- **Essayé sur l'iPhone le 6 déc.** : catalogue reçu, morceaux joués depuis
  le Mac. Retouches après l'essai : plus d'écran de choix des valises ;
  l'app ouvre la valise de l'iPhone (la dernière ouverte, sinon la plus
  récente), sinon la bibliothèque du Mac, et une bascule « iPhone · MacBook
  Pro » en tête des albums (un mot par source, de la taille d'une rubrique)
  passe de l'une à l'autre — l'iMac s'y ajoutera avec plusieurs
  ordinateurs. Un index A–Z au bord droit du catalogue, comme Contacts
  (toucher ou glisser).
- Choix de la v1 : le catalogue n'est **pas** repris au lancement ni choisi
  pour un passage du Mac (ses morceaux ne sont peut-être pas là) ; les
  commandes à distance (écran verrouillé) ne téléchargent pas la piste
  d'avant.

### Fait le 6 déc. 2026 : plusieurs ordinateurs, playlists et rangées

- **Plusieurs ordinateurs** : l'appairage au câble reste le premier
  ordinateur (`appairage.json` ↔ `.bibliotheque`) ; chaque autre a le sien
  dans `Documents/appairages/<id>.json` ↔ `.bibliotheque-<id>`, avec son
  adresse retenue. La bascule porte un mot par source (« iPhone · MacBook
  Pro · iMac »). Pour un ordinateur sans câble vers l'iPhone (l'iMac sous
  Linux) : `rusty-music valise appairer --nom iMac` y écrit l'appairage à
  côté de la base, que le Mac dépose ensuite sur l'iPhone par `devicectl`
  (`appairages/imac.json`). `appairage_local`, `nom_machine` et
  `adresses_locales` ont une branche Linux (`hostnamectl`, avahi).
- **Playlists et rangées** (`crates/valise/src/selections.rs`,
  `GET /v1/selections`) : l'ordinateur sert ses playlists enregistrées
  (demandes à Lama comprises), « Derniers ajouts » (20 albums, par
  `ajoute_le`) et les rangées de la page d'accueil d'Écouter du jour (date
  locale de l'ordinateur), tout par chemin d'origine. L'iPhone les demande à
  chaque actualisation, les garde dans `<catalogue>.selections.json`
  (lisibles hors de portée) et les rapporte à son catalogue
  (`apps/mobile/src/selections.rs`) : ce qu'il n'y trouve pas est laissé de
  côté.
- **Écran du catalogue** (retouché après l'essai : rangées, grille et index
  empilés faisaient désordre) : en tête, la source en pastilles sur une
  ligne (« iPhone · MacBook Pro · iMac »), puis trois vues en onglets —
  **Sélection** (Derniers ajouts, Au hasard — celui du Mac, sinon un tirage
  du jour fait par le téléphone —, puis quatre rangées d'accueil au plus,
  chacune défilant au doigt), **Playlists** (une liste : mosaïque des quatre
  premiers albums, nom, demande d'origine) et **A–Z** (recherche, grille de
  trois pochettes par ligne, index au bord droit, « É » rangé avec les E).
  Une playlist s'ouvre comme un album (nombre de morceaux, durée, « Lire »,
  un toucher sur un morceau joue à partir de lui) ; ses morceaux viennent de
  l'ordinateur comme ceux d'un album.

### Fait le 7 déc. 2026 : playlists « dans l'esprit de »

Les playlists calculées à partir d'un morceau, d'un album ou d'un artiste
(le ✦ du bureau, « Radio à partir de ») se demandent à l'ordinateur au
moment même : le graphe des voisins CLAP n'existe que là.
`POST /v1/esprit` (`DemandeEsprit` : départ `morceau`, `album` ou
`artiste`, désigné par le chemin d'origine d'un morceau — le téléphone n'a
ni identifiant MusicBrainz ni artiste d'album ; 20 pistes ; une graine)
rend un nom et des chemins (`Esprit`). L'ordinateur fait la même errance
que le bureau (`explorer::esprit`, au bruit par défaut) : depuis le
morceau, ou depuis le morceau le plus central de l'album ou de l'artiste.
Délai de réponse du client : deux minutes, le premier graphe des voisins
se construit à la demande.

Sur l'iPhone (catalogue d'un ordinateur seulement) : ✦ dans l'en-tête d'un
album déplie deux départs, « Dans l'esprit de cet album » et « Radio à
partir de <artiste> » ; ✦ dans le lecteur part du morceau en cours, qui
continue sans coupure (`rebrancher_file`), la playlist à sa suite. Les
morceaux que le catalogue ne porte pas sont laissés de côté. La playlist
n'est pas gardée : c'est une file, comme sur le bureau, que l'écran ouvre
aussitôt.

Pièges vus au premier essai : le serveur du bureau servait une requête à la
fois, et le premier ✦ (graphe à construire, une vingtaine de secondes)
faisait tomber en délai dépassé le morceau et le catalogue demandés
derrière lui (« catalogue interrompu : erreur d'entrée/sortie ») ; une
requête par fil depuis. Un album rangé deux fois sur l'ordinateur
(`Propellerheads/` et `Compilations/`) arrive en un seul album du catalogue,
chaque morceau deux fois : l'iPhone n'en garde qu'une copie (même titre,
même artiste, durée à 2 s près), et l'errance, qui sautait d'un morceau à
sa copie, ne rend plus deux fois le même morceau.

À essayer : le premier catalogue (une à deux minutes pour 2 266 vignettes
par le Wi-Fi), le délai avant le premier son en Wi-Fi et par Tailscale,
l'enchaînement quand le téléchargement est plus lent que la piste.

### Options écartées

| Option | Pourquoi pas |
|---|---|
| Flux progressif (HTTP Range, décodage au fil de l'eau) | le lecteur décode la piste entière avant de jouer ; à reprendre avec V15 |
| Partage SMB / Fichiers d'iOS | pas de métadonnées ni d'écoutes ; l'app ne lit pas un partage réseau sans le monter |
| Serveur Subsonic ou DLNA tiers | un autre catalogue que le nôtre ; les écoutes ne reviennent pas |
| Exposer le port hors de Tailscale | données en clair ; Tailscale chiffre déjà le trafic |

### Sécurité

Le jeton ouvre désormais **toute** la bibliothèque, plus une seule valise.
Il ne passe plus sur le réseau (24 déc. 2026), mais la musique, si ;
Tailscale la chiffre. « Oublier l'iPhone » révoque toujours le jeton. Les
chemins servis restent contrôlés (pas de `..`, sous une racine connue).

### Ordre

1, 3, 2 sans recherche (un Mac, appairé au câble) : c'est une première
version utilisable depuis ce Mac. Puis la recherche, 4 et 5 (l'iMac
appairé par QR code, branche Linux du nom et des adresses), et 6 pour que
l'iMac serve sans qu'on y ouvre l'app. À vérifier d'abord : que le serveur
Wi-Fi de l'app de bureau compile et démarre sous Linux tel quel.

## Distribution

- **Usage personnel** : compilation par Xcode sur son propre iPhone. Avec un
  compte Apple gratuit, l'app expire au bout de 7 jours et il faut la
  réinstaller. Avec l'Apple Developer Program (99 $/an), le profil dure un an
  et TestFlight devient possible.
- **Renouveler la signature sans câble** : les Raccourcis d'iOS ne savent
  pas re-signer une app ; l'action « Refresh Apps » vient d'AltStore ou de
  SideStore. **AltStore écarté (19 oct. 2026)** : AltServer 1.7 n'arrive
  pas à se connecter à l'identifiant Apple sous macOS 27 (« could not sign
  in », -80045 ; anisette vide, User-Agent périmé — seul un fork non
  officiel le corrige, auquel on ne confie pas un mot de passe Apple). On
  réinstalle chaque semaine par `scripts/reinstaller-valise.sh`.
- **CarPlay** : sans le droit `com.apple.developer.carplay-audio` (accordé par
  Apple sur demande, compte payant), l'app n'a pas d'icône sur l'écran de la
  voiture. Mais l'écran « En cours » de CarPlay et les boutons du volant
  passent par `MPNowPlayingInfoCenter` / `MPRemoteCommandCenter`, déjà
  branchés (`src/en_cours.rs`) : la lecture lancée sur l'iPhone s'y pilote.
  À vérifier dans une voiture ou avec le « CarPlay Simulator » d'Xcode.
- **App Store / TestFlight public : écarté (décidé le 18 oct. 2026).** Pas de
  publication prévue. La question de compatibilité GPL-3 / conditions de
  l'App Store ne se pose donc pas.

## Ordre et charge

| # | Étape | Effort | Dépend de | État (19 oct. 2026) |
|---|---|---|---|---|
| 0 | Prototype iOS (lecture, arrière-plan, « En cours ») | M | — | **fait** sur iPhone ; restent les mesures (batterie, gapless) et les interruptions |
| 1 | Découpage `base` / `player` / `apps/mobile` | M | 0 | à faire — plus un préalable (tout compile pour iOS), sert à alléger le binaire |
| 2 | Format de valise + `valise exporter` | M | 1 | **fait**, sans réencodage |
| 4A | Transfert par le Finder | S | 2 | **fait** : envoi depuis le mode Valise (`devicectl`) |
| 5 | App Écouter mobile (v1 : Valise, Album, Lecture, File) | L | 1, 2 | file et reprise de session (22 oct.) ; sans avis ni textes |
| 6 | Retour des écoutes (`valise importer`) | M | 5 | **fait**, sans les avis |
| 3 | Sélection complète + panneau « Préparer une valise » | L | 2 (une règle simple suffit avant) | **mode Valise** (19 oct.) : récents, peu écoutés, famille, hasard ; gardés / écartés |
| 7 | Rotation | M | 3, 6 | remplacement avec reprise des écoutes ; reste la différence |
| 4B | Synchronisation Wi-Fi | M | 6 | **faite** (3 nov.) : appairage, passage, valise par différence ; à essayer sur l'iPhone |
| — | Passage de la lecture Mac ↔ iPhone | S puis M | 4A (option A), 4B (option B) | A **fait** (2 nov.), B **fait** (3 nov.) ; les deux à essayer sur l'iPhone |
| — | Bibliothèque distante (catalogue, cache de lecture, plusieurs ordinateurs, QR code, serveur sans fenêtre) | L | 4B | catalogue et lecture par cache **faits** et essayés sur l'iPhone (6 déc.) ; plusieurs ordinateurs, playlists et rangées du Mac **faits** (6 déc.) ; playlists « dans l'esprit de » un morceau, un album, un artiste **faites** (7 déc.) ; restent la recherche côté Mac, le QR code et le serveur sans fenêtre |

Une **v1 utilisable** = 0, 1, 2, 4A, 5, 6, avec deux règles seulement
(« récents » et « peu écoutés ») réglées en ligne de commande. Les thèmes,
le panneau de préparation, la rotation et le Wi-Fi viennent ensuite.

## Points à trancher

1. Lecture par `cpal` (parité avec le bureau, « E ») ou par `AVPlayer`
   (batterie) — **décidé par les mesures de l'étape 0**.
2. ~~Plugin Swift ou `objc2`~~ — **`objc2`** : session audio, « En cours de
   lecture », commandes à distance et pochette, sans plugin Swift.
3. Crate `base` extrait (recommandé) ou features dans `core` — moins pressant :
   `core` compile tel quel pour iOS.
4. ~~Opus 160 kb/s par défaut ou originaux~~ — **originaux** tant que la
   bibliothèque reste en MP3 (étape 2).
5. Seuil d'une écoute : **celui du bureau** (`SuiviEcoute` : 30 s jouées, ou la
   moitié d'une piste courte). Reste : ce qui fait qu'un album est « écouté en
   entier ».
6. ~~Distribution au-delà de l'usage personnel~~ — écartée : usage personnel
   seulement (compte gratuit à 7 jours ou Developer Program à 1 an).
7. Bibliothèque distante : taille du cache de lecture (5 Go proposés) ;
   accès hors de la maison par Tailscale dès la première version ou plus
   tard ; vignettes du catalogue à 200 px suffisantes à l'écran ou non.
