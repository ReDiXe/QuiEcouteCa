# 🎧 Blind Test Social

Jeu multijoueur de **blind test social**, en français, 100 % statique (hébergeable sur GitHub Pages).

> Chaque joueur propose **5 musiques** (YouTube ou SoundCloud). Un extrait est joué, et tout le monde doit deviner **QUI** l'a proposé.

- **+1 point** à chaque joueur qui devine le bon proposeur.
- **+1 point au proposeur** si personne ne le trouve.
- Le proposeur ne vote pas sur sa propre musique (il est spectateur pendant ce tour).
- Chaque musique n'est jouée qu'une fois. Fin de partie : classement avec podium et stats rigolotes.

## Les trois modes

| Mode | Principe |
|---|---|
| 🌐 **À distance** | Chacun sur son appareil, chacun entend la musique chez soi. L'hôte choisit un timestamp unique et synchronise le départ de l'extrait chez tous les joueurs. |
| 📺 **Même pièce** | Un écran (TV/PC) joue le son et affiche la partie ; les joueurs rejoignent avec le code (ou le QR code) et votent depuis leur téléphone. |
| 📱 **Un seul appareil** | Aucun réseau : on se passe le téléphone pour déposer ses morceaux (en secret) puis pour voter, avec un « rideau » entre chaque joueur. |

## Déploiement sur GitHub Pages (pas à pas)

Aucun build n'est nécessaire : PeerJS et le générateur de QR code sont déjà dans `vendor/`.

1. **Crée un dépôt** GitHub (public, sinon Pages exige un plan payant) et pousse-y le contenu de ce dossier sur la branche `main` :
   ```bash
   git init && git add . && git commit -m "Blind Test Social"
   git branch -M main
   git remote add origin https://github.com/<ton-compte>/<ton-depot>.git
   git push -u origin main
   ```
2. Dans le dépôt : **Settings → Pages → Build and deployment → Source : « GitHub Actions »**.
3. Le workflow `.github/workflows/pages.yml` se lance au push (onglet **Actions**) : il exécute les tests puis publie le site.
4. Le jeu est en ligne sur `https://<ton-compte>.github.io/<ton-depot>/`. Partage ce lien : l'hôte crée une salle, les invités rejoignent via le code à 4 lettres, le lien d'invitation ou le QR code.

> **Variante sans Actions** : *Settings → Pages → Source : « Deploy from a branch » → `main` / `(root)`*. Le dossier est déjà servable tel quel (les liens d'invitation utilisent `#/join/CODE`, donc aucune réécriture d'URL n'est requise).

## Utilisation

1. L'hôte choisit un mode, saisit son pseudo, crée la salle et partage le code / lien / QR code.
2. **Salon** : pseudo + avatar + couleur, liste des joueurs (pastille de connexion). L'hôte règle : nombre de morceaux par joueur, durée de l'extrait (10/20/30 s), temps de vote, relectures, durée de révélation.
3. **Dépôt** : chacun colle ses liens en secret. Chaque lien est validé (format, vidéo disponible, intégration autorisée, test de chargement) et le titre/la miniature s'affichent **uniquement pour le proposeur**. Tout le monde voit « X/5 ajoutées » mais jamais le contenu. Chacun appuie sur **« Je suis prêt 🔊 »** (ce geste débloque l'audio du navigateur) ; quand tout le monde est prêt, la partie démarre après un compte à rebours.
4. **Manches** : ordre aléatoire → extrait synchronisé → vote (timer, relecture limitée) → révélation (titre, miniature, proposeur, qui a trouvé) → scores.
5. **Fin** : podium, classement, stats (meilleur détective, le plus insondable, livre ouvert, le plus rapide, le plus perdu, fantôme), liste des morceaux, bouton **Rejouer**.

### Liens acceptés

YouTube : `youtube.com/watch?v=…`, `youtu.be/…`, `music.youtube.com/watch?v=…`, `/shorts/…`, `/embed/…` (les paramètres `&t=`, `&list=`, `?si=` sont ignorés).
SoundCloud : `soundcloud.com/artiste/titre`, liens courts `on.soundcloud.com/…` (résolus via oEmbed), morceaux privés avec jeton `/s-XXXX`.
Tout autre lien (Spotify, Deezer…) est refusé avec un message listant les sources acceptées. Les playlists sont refusées.

## Architecture

```
index.html · css/style.css · vendor/ (peerjs.min.js, qrcode.js)
js/
├─ main.js · config.js · util.js
├─ core/            ← logique PURE (aucun DOM/réseau), testée avec node:test
│  ├─ game.js        machine à états + scoring + stats + vues filtrées + sauvegarde
│  ├─ parse.js       analyse des liens YouTube/SoundCloud
│  ├─ timing.js      choix du timestamp (évite début/fin, morceaux courts)
│  ├─ clock.js       synchronisation d'horloge client↔hôte (ping/pong, médiane des meilleurs RTT)
│  └─ protocol.js    messages P2P typés + validation/assainissement côté hôte
├─ audio/            ← une interface unique pour deux plateformes
│  ├─ youtube.js     IFrame Player API        ┐ load(url) · preSeek(s) · playFrom(s)
│  ├─ soundcloud.js  Widget API               ┘ pause() · getDuration() · getMetadata()
│  ├─ oembed.js      validation + titre/auteur/miniature (YouTube & SoundCloud)
│  ├─ engine.js      pool de lecteurs, préchargement, départ à heure fixe, autoplay, reprise
│  └─ mock.js        source simulée (?mock=1) pour le dev et les tests e2e
├─ net/
│  ├─ transport.js       PeerJS : HostTransport / ClientTransport (reconnexion avec backoff)
│  ├─ host-session.js   possède le Game, diffuse les vues, pilote chargement/lecture synchronisés
│  └─ client-session.js reflète la vue, relaie les actions, exécute les ordres audio
└─ ui/  app.js · sfx.js · components.js · screens/{home,lobby,deposit,round,end}.js
tests/  *.test.mjs (unitaires) · e2e/*.py (Chrome headless, serveur PeerJS local)
```

### Machine à états (hôte)

```
lobby ─startDeposit→ deposit ─startGame→ round ─(dernier morceau)→ end ─restart→ lobby
                                          │
                       loading ─beginPlay→ voting ─reveal→ reveal ─next→ (loading …)
```
Toute la logique vit dans `core/game.js` : horloge (`now`) et aléa (`rng`) sont injectables, d'où des tests déterministes.

### Protocole P2P (messages typés, JSON)

| Client → Hôte | Rôle | Hôte → Client | Rôle |
|---|---|---|---|
| `hello {pid, profile}` | (ré)identification | `welcome {pid, hostTime}` | accueil |
| `ping {t0}` | heartbeat + horloge | `pong {t0, th}` | réponse |
| `profile`, `ready`, `vote {target}`, `replay`, `leave` | actions | `state {view}` | **vue filtrée** du joueur |
| `track:add {track}` / `track:remove {id}` | dépôt | `ack {rid, ok, error}` | résultat du dépôt |
| `loaded {round, ok}` | morceau préchargé | `load {round, ref}` → `cue {start, dur}` → `play {at, start, dur}` | préchargement puis départ synchronisé |
| | | `kicked`, `toast` | divers |

L'hôte est **autoritaire** : il valide tout (`validateClientMessage`), et chaque joueur ne reçoit que sa vue (`Game.viewFor(pid)`) — jamais les morceaux des autres ni le proposeur avant la révélation.

### Synchronisation de l'extrait
1. L'hôte charge le morceau (en parallèle des clients), lit sa durée, tire `start` (≥ 10 s, loin de la fin) et envoie `cue`.
2. Chaque client précharge, se positionne (`preSeek`) puis répond `loaded`.
3. L'hôte envoie `play {at}` (heure **hôte**, ≈ +1,6 s). Le client la convertit en heure locale grâce à l'offset d'horloge mesuré par ping/pong, et déclenche la lecture à cet instant (avec une avance pour SoundCloud, plus lent à démarrer).
4. Pendant la **révélation**, l'hôte précharge déjà la manche suivante (second lecteur du pool).

## Réglages techniques (`js/config.js`)

- **Serveur de signalisation** : par défaut le broker public gratuit de PeerJS (`0.peerjs.com`). Pour un PeerServer auto-hébergé, passe `?peerhost=mon.serveur&peerport=443&peerpath=/` dans l'URL, ou fixe les valeurs dans `PEER_OPTIONS`.
- **TURN** : les relais publics de PeerJS sont configurés mais hors service au 29/12/2026 ; pour les réseaux qui bloquent le pair-à-pair, ajoute ton propre serveur TURN dans `iceServers` (voir le commentaire dans `config.js`).
- **Mode dev** : `?mock=1` remplace YouTube/SoundCloud par une source muette et sans réseau.

## Développement et tests

```bash
npm test                          # 35 tests unitaires (parse, timing, horloge, protocole, jeu, oEmbed)

# tests de bout en bout (Chrome headless + Playwright Python) :
npm run dev:serve &               # sert le site sur :8080
npm run dev:peer &                # PeerServer local sur :9000
python3 tests/e2e/e2e_remote.py   # partie complète à 3 joueurs, synchronisation vérifiée
python3 tests/e2e/e2e_modes.py    # mode même pièce, mode partagé, reconnexions, reprise de l'hôte
```
Les scénarios e2e utilisent `?mock=1` : ils valident toute la mécanique (P2P, phases, scores, synchronisation, reconnexions) mais pas la lecture réelle de YouTube/SoundCloud.

## Gestion des cas limites

- **Joueur qui quitte** (bouton ou absence > 2 min) : ses morceaux restants sont sautés, la partie continue ; s'il ne reste plus 2 joueurs, elle se termine.
- **Déconnexion/reconnexion** : le joueur garde son `pid` (stocké dans l'onglet) → il se ré-identifie, retrouve son score et est resynchronisé sur la manche en cours (préchargement + reprise de l'extrait à la bonne position). Un joueur déconnecté ne bloque pas le vote.
- **Perte de l'hôte** : bannière claire (« L'hôte est injoignable »), boutons *Réessayer / Quitter*. Si l'hôte recharge sa page, l'accueil propose **« Reprendre ta salle »** (état sauvegardé localement) : même code, les joueurs se reconnectent seuls.
- **Lien invalide / non intégrable / supprimé** : refus avec message explicite à l'ajout (le joueur doit le remplacer avant le début) ; si un morceau devient injouable en cours de partie, la manche est sautée.
- **Doublons** : détection par identifiant de piste (même vidéo via `youtu.be`, `music.youtube.com`, etc. ; même piste SoundCloud via lien long ou court).
- **Autoplay bloqué** (surtout iOS) : un overlay « Toucher pour écouter » relance l'extrait à la bonne position.
- **Onglet en arrière-plan sur mobile** : verrou d'écran (Wake Lock) pendant les manches, rappel au retour, relance automatique de l'extrait.
- **Arrivée tardive** : le joueur devient spectateur jusqu'à la prochaine partie.

## ⚠️ Limites connues

- **NAT / WebRTC** : sans serveur TURN fonctionnel, la connexion pair-à-pair échoue derrière certains NAT symétriques, réseaux d'entreprise ou 4G stricts. Les relais publics de PeerJS étant hors service (29/12/2026), il faut ajouter son propre TURN dans `config.js`.
- **Broker PeerJS public** : service gratuit sans garantie de disponibilité (si indisponible, créer/rejoindre est impossible ; les parties en cours continuent). Les codes à 4 lettres sont uniques *au sein de l'espace de noms* `btsoc1-` ; en cas de collision, un autre code est tiré. Auto-hébergement possible (PeerServer).
- **L'hôte est un point unique de défaillance** : s'il ferme définitivement son navigateur, la partie s'arrête (reprise possible s'il revient sur le même appareil, pas de migration d'hôte).
- **Intégrations YouTube/SoundCloud** : certaines vidéos refusent l'intégration (clips de labels, restrictions d'âge ou de région) ; les titres SoundCloud « Go+ » peuvent n'offrir qu'un extrait de 30 s. Les restrictions sont détectées à l'ajout par oEmbed + une sonde de chargement, mais certaines (géoblocage propre à un autre joueur) ne se révèlent qu'à la lecture : ce joueur reçoit alors un message et peut quand même voter.
- **Lecteur masqué** : l'iframe YouTube est conservée à 200×200 px (taille minimale exigée) mais rendue invisible ; c'est un usage à la limite des conditions d'utilisation de l'API YouTube, qui demandent un lecteur visible. À toi de juger pour un usage public.
- **Précision de synchronisation** : de l'ordre de 0,2 à 1 s selon l'appareil et la plateforme (latence de démarrage des iframes ; SoundCloud ne sait pas démarrer à un instant précis, on « seek » à volume 0).
- **Autoplay mobile** : sur iOS, la lecture programmatique dans une iframe peut être refusée malgré le geste « Je suis prêt » ; l'overlay de secours demande alors un appui.
- **Confidentialité partielle** : l'hôte détient tous les morceaux (et les sauvegarde en `localStorage`) ; un joueur technicien peut lire dans le trafic P2P l'URL du morceau en cours de chargement (cela ne révèle pas le proposeur, mais le titre avant la révélation).
- **Pas d'anti-triche complet** : un client modifié peut émettre des messages arbitraires ; l'hôte les valide (format, phase, droit de vote, pas de vote avant le début de l'extrait) mais ne peut pas empêcher l'usage d'outils externes (Shazam, console du navigateur…).
- **oEmbed et CORS** : l'accès navigateur aux endpoints oEmbed n'est pas garanti partout ; en cas d'échec, la piste est acceptée « non vérifiée » (titre inconnu) et testée à la lecture.
- **Non testé contre les vrais services dans l'environnement de développement** (pas d'accès réseau sortant) : la logique audio est couverte par des tests unitaires avec `fetch` simulé et des e2e avec sources simulées ; la lecture réelle YouTube/SoundCloud doit être essayée une fois après déploiement.

## Pistes d'amélioration

- TURN géré par l'app (credentials éphémères) et auto-hébergement du PeerServer via un petit conteneur.
- **Migration d'hôte** (élire un autre joueur et lui transférer l'état) pour supprimer le point unique de défaillance.
- Chiffrer/retarder l'envoi de l'URL du morceau (clé révélée au `play`) pour limiter la triche ; mode « équipes ».
- PWA installable + mode hors-ligne pour l'interface (le son nécessite de toute façon le réseau).
- Import de playlists (en piochant N morceaux au hasard), anti-spoil des titres, vote « confiance » (mise de points), historique des parties.
- Internationalisation (les chaînes sont regroupées dans les écrans, prêtes à être extraites).
- Mesure plus fine de la latence de démarrage par plateforme pour affiner la synchronisation.
