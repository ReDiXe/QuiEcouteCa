// Messages P2P typés + validation côté hôte (on ne fait jamais confiance au client).

export const C2H = Object.freeze({
  HELLO: 'hello', // {pid, profile, rid}
  PING: 'ping', // {t0}
  PROFILE: 'profile', // {profile}
  TRACK_ADD: 'track:add', // {rid, track}
  TRACK_REMOVE: 'track:remove', // {id}
  READY: 'ready', // {ready}
  VOTE: 'vote', // {target}
  REPLAY: 'replay',
  LOADED: 'loaded', // {round, ok, duration}
  LEAVE: 'leave',
});

export const H2C = Object.freeze({
  WELCOME: 'welcome', // {pid, spectator, hostTime}
  STATE: 'state', // {view}
  LOAD: 'load', // {round, ref} : précharger (sans jouer)
  CUE: 'cue', // {round, start, dur} : positionner l'extrait
  PLAY: 'play', // {round, at, start, dur}
  PAUSE: 'pause',
  PONG: 'pong', // {t0, th}
  ACK: 'ack', // {rid, ok, error?, code?}
  KICKED: 'kicked', // {reason}
  TOAST: 'toast', // {text, kind}
});

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (Number.isFinite(v) ? v : null);

const HEX = /^#[0-9a-fA-F]{6}$/;

export function sanitizeProfile(p, { nameLength = 14 } = {}) {
  const name = str(p?.name, 40)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, nameLength);
  // un emoji peut compter plusieurs unités UTF-16 : on limite en caractères visibles
  const emoji = [...str(p?.emoji, 16)].slice(0, 2).join('') || '🙂';
  const color = HEX.test(p?.color ?? '') ? p.color : '#a29bfe';
  return { name: name || 'Joueur', emoji, color };
}

const TRACK_URL = /^https:\/\/(www\.youtube\.com\/watch\?v=[\w-]{11}|soundcloud\.com\/[\w.%-]+\/[\w.%-]+(\/s-[\w-]+)?|api\.soundcloud\.com\/tracks\/\d+)$/;
const TRACK_KEY = /^(yt:[\w-]{11}|sc:[\w.%/-]+|sc:\d+)$/;

export function sanitizeTrack(t) {
  if (!t || typeof t !== 'object') return null;
  const platform = t.platform === 'youtube' || t.platform === 'soundcloud' ? t.platform : null;
  const url = str(t.url, 300);
  const key = str(t.key, 120);
  if (!platform || !TRACK_URL.test(url) || !TRACK_KEY.test(key)) return null;
  if ((platform === 'youtube') !== key.startsWith('yt:')) return null;
  const thumb = /^https:\/\/[\w./%?=&_-]+$/.test(str(t.thumb, 400)) ? str(t.thumb, 400) : '';
  const clean = (s, n) => str(s, n).replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  return {
    platform,
    url,
    key,
    title: clean(t.title, 140) || 'Titre inconnu',
    author: clean(t.author, 100) || '',
    thumb,
    unverified: !!t.unverified,
  };
}

/** Valide un message client → renvoie une copie assainie, ou null si invalide. */
export function validateClientMessage(msg, limits) {
  if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return null;
  const rid = str(msg.rid, 24);
  switch (msg.t) {
    case C2H.HELLO: {
      const pid = str(msg.pid, 40);
      if (!/^[\w-]{6,40}$/.test(pid)) return null;
      return { t: msg.t, pid, profile: sanitizeProfile(msg.profile, limits), rid };
    }
    case C2H.PING:
      return num(msg.t0) == null ? null : { t: msg.t, t0: msg.t0 };
    case C2H.PROFILE:
      return { t: msg.t, profile: sanitizeProfile(msg.profile, limits) };
    case C2H.TRACK_ADD: {
      const track = sanitizeTrack(msg.track);
      return track ? { t: msg.t, rid, track } : null;
    }
    case C2H.TRACK_REMOVE:
      return { t: msg.t, rid, id: str(msg.id, 40) };
    case C2H.READY:
      return { t: msg.t, ready: !!msg.ready };
    case C2H.VOTE:
      return { t: msg.t, target: str(msg.target, 40) };
    case C2H.REPLAY:
    case C2H.LEAVE:
      return { t: msg.t };
    case C2H.LOADED:
      return { t: msg.t, round: Number.isInteger(msg.round) ? msg.round : -1, ok: !!msg.ok, duration: num(msg.duration) ?? 0 };
    default:
      return null;
  }
}
