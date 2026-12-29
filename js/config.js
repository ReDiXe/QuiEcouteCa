// Configuration globale. Aucun secret ici : tout est public (site statique).

const q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();

/** Serveur de signalisation PeerJS. Par défaut : le broker public gratuit de PeerJS.
 *  Surchargeable via l'URL (utile pour un PeerServer auto-hébergé ou pour les tests) :
 *  ?peerhost=localhost&peerport=9000&peerpath=/&peersecure=0 */
function peerOptions() {
  const opts = {
    debug: 1,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:global.stun.twilio.com:3478' },
        // Relais TURN par défaut de PeerJS. ⚠️ Hors service au 29/12/2026 (plus d'adresse DNS) :
        // ils ne servent que s'ils sont remis en ligne.
        {
          urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
          username: 'peerjs',
          credential: 'peerjsp',
        },
        // ➜ Pour passer les NAT symétriques / réseaux d'entreprise, ajoutez votre serveur TURN :
        // { urls: 'turn:mon-turn.example.org:3478', username: '...', credential: '...' },
      ],
    },
  };
  if (q.get('peerhost')) {
    opts.host = q.get('peerhost');
    opts.port = Number(q.get('peerport') || 443);
    opts.path = q.get('peerpath') || '/';
    opts.secure = q.get('peersecure') !== '0';
  }
  return opts;
}

export const CONFIG = {
  /** Préfixe des IDs PeerJS (espace de noms global sur le broker public). */
  PEER_PREFIX: 'btsoc1-',
  PEER_OPTIONS: peerOptions(),
  /** 24 lettres, sans I ni O (évite les confusions avec 1 et 0). */
  CODE_ALPHABET: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  CODE_LENGTH: 4,

  /** Mode de développement : sources audio simulées, pas de YouTube/SoundCloud. */
  MOCK: q.get('mock') === '1',

  DEFAULTS: {
    tracksPerPlayer: 5,
    clipSeconds: 20,
    voteSeconds: 30,
    replayLimit: 1,
    revealSeconds: 12, // 0 = manuel (l'hôte clique sur « Suivant »)
  },
  LIMITS: {
    tracksPerPlayer: [1, 10],
    clipSeconds: [10, 20, 30],
    voteSeconds: [15, 30, 45, 60],
    replayLimit: [0, 1, 2, 3],
    revealSeconds: [0, 8, 12, 20],
    maxPlayers: 12,
    nameLength: 14,
  },

  TIMING: {
    skipStart: 10, // on évite les 10 premières secondes
    skipEnd: 8, // et la fin du morceau
    playLeadMs: 1600, // délai entre l'ordre PLAY et le début réel (laisse arriver le message)
    loadTimeoutMs: 12000,
    heartbeatMs: 4000,
    deadAfterMs: 14000, // l'hôte considère un joueur déconnecté après ce silence
    hostLostAfterMs: 40000, // un client abandonne la reconnexion après ce délai
    absentKickMs: 120000, // joueur absent trop longtemps en partie → ses morceaux sont sautés
  },

  AVATARS: ['😎', '🦊', '🐼', '🐸', '🦄', '🐙', '🦖', '🐵', '🐱', '🐶', '🦉', '🐧', '🍕', '👾', '🤖', '👻'],
  COLORS: ['#ff5d8f', '#ff9f43', '#feca57', '#1dd1a1', '#48dbfb', '#54a0ff', '#a29bfe', '#d980fa', '#ff6b6b', '#00d2d3'],

  STORAGE: {
    profile: 'btsoc.profile',
    pid: 'btsoc.pid',
    clientSession: 'btsoc.client',
    hostSave: 'btsoc.hostgame',
  },
};
