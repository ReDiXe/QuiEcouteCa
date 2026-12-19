// Analyse des liens musicaux. Module PUR (aucun accès réseau ni DOM).
// Sources acceptées : YouTube (youtube.com, music.youtube.com, youtu.be) et SoundCloud.

export const ACCEPTED_SOURCES_MSG =
  'Seuls les liens YouTube (youtube.com, youtu.be, music.youtube.com) et SoundCloud (soundcloud.com, on.soundcloud.com) sont acceptés.';

const YT_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const SC_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const SC_SHORT_HOST = 'on.soundcloud.com';
const YT_ID = /^[A-Za-z0-9_-]{11}$/;

const fail = (code, error) => ({ ok: false, code, error });

/** Extrait la première URL d'un texte collé (tolère l'absence de protocole). */
function extractUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const token = raw.split(/\s+/).find((t) => /[.]/.test(t)) ?? raw.split(/\s+/)[0];
  const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(token) ? token : `https://${token}`;
  try {
    return new URL(withProto);
  } catch {
    return null;
  }
}

/**
 * @param {string} input lien collé par le joueur
 * @returns {{ok:true, platform:'youtube'|'soundcloud', key:string, url:string, id?:string, needsResolve?:boolean}
 *          | {ok:false, code:string, error:string}}
 */
export function parseMusicUrl(input) {
  const u = extractUrl(input);
  if (!u) return fail('invalid', `Ce lien n'est pas valide. ${ACCEPTED_SOURCES_MSG}`);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail('invalid', `Lien invalide. ${ACCEPTED_SOURCES_MSG}`);
  const host = u.hostname.toLowerCase();

  // ---------- YouTube ----------
  if (host === 'youtu.be' || host === 'www.youtu.be' || YT_HOSTS.has(host)) {
    let id = null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (host.endsWith('youtu.be')) id = parts[0] ?? null;
    else if (u.pathname === '/watch' || u.pathname === '/watch/') id = u.searchParams.get('v');
    else if (['embed', 'shorts', 'live', 'v'].includes(parts[0])) id = parts[1] ?? null;

    if (id && YT_ID.test(id)) {
      return { ok: true, platform: 'youtube', id, key: `yt:${id}`, url: `https://www.youtube.com/watch?v=${id}` };
    }
    if (u.searchParams.get('list') && !u.searchParams.get('v')) {
      return fail('playlist', 'Ce lien pointe vers une playlist. Colle le lien d\'un morceau précis.');
    }
    return fail('invalid', 'Impossible de trouver l\'identifiant de la vidéo YouTube dans ce lien.');
  }

  // ---------- SoundCloud (lien court) ----------
  if (host === SC_SHORT_HOST) {
    const code = u.pathname.split('/').filter(Boolean)[0];
    if (!code) return fail('invalid', 'Lien SoundCloud court incomplet.');
    return {
      ok: true,
      platform: 'soundcloud',
      key: `sc:short:${code}`, // remplacé par l'ID de piste après résolution oEmbed
      url: `https://on.soundcloud.com/${code}`,
      needsResolve: true,
    };
  }

  // ---------- SoundCloud ----------
  if (SC_HOSTS.has(host)) {
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return fail('invalid', 'Ce lien SoundCloud ne désigne pas un morceau (profil ou page d\'accueil).');
    const reserved = new Set(['discover', 'search', 'you', 'stream', 'upload', 'charts', 'pages', 'settings', 'messages']);
    if (reserved.has(parts[0])) return fail('invalid', 'Ce lien SoundCloud ne désigne pas un morceau.');
    if (parts[1] === 'sets' || parts.includes('sets')) return fail('playlist', 'Ce lien pointe vers une playlist SoundCloud. Colle le lien d\'un morceau.');
    if (['likes', 'tracks', 'albums', 'reposts', 'popular-tracks', 'followers', 'following'].includes(parts[1])) {
      return fail('invalid', 'Ce lien SoundCloud ne désigne pas un morceau précis.');
    }
    // morceau privé : /artiste/titre/s-TOKEN ; sinon exactement 2 segments
    const track = parts.slice(0, 2).map((s) => s.toLowerCase());
    const secret = parts[2] && /^s-[\w-]+$/.test(parts[2]) ? `/${parts[2]}` : '';
    if (parts.length > 2 && !secret) return fail('invalid', 'Lien SoundCloud non reconnu. Colle le lien d\'un morceau.');
    const path = `/${parts[0]}/${parts[1]}${secret}`;
    return {
      ok: true,
      platform: 'soundcloud',
      key: `sc:${track.join('/')}`,
      url: `https://soundcloud.com${path}`,
    };
  }

  // ---------- Autres sources : refus poli ----------
  const known = {
    'open.spotify.com': 'Spotify',
    'spotify.com': 'Spotify',
    'deezer.com': 'Deezer',
    'www.deezer.com': 'Deezer',
    'music.apple.com': 'Apple Music',
    'bandcamp.com': 'Bandcamp',
    'tidal.com': 'Tidal',
    'music.amazon.fr': 'Amazon Music',
  };
  const label = known[host] ?? known[host.replace(/^www\./, '')] ?? host.replace(/^www\./, '');
  return fail('unsupported', `Désolé, ${label} n'est pas pris en charge. ${ACCEPTED_SOURCES_MSG}`);
}

/** Extrait l'ID de piste SoundCloud d'un HTML oEmbed (iframe src=...api.soundcloud.com/tracks/ID). */
export function soundcloudIdFromOembedHtml(html) {
  const s = decodeURIComponent(String(html ?? '').replace(/&amp;/g, '&'));
  const m = s.match(/api\.soundcloud\.com\/(tracks|playlists)\/(\d+)/);
  if (!m) return null;
  return { kind: m[1], id: m[2] };
}

/** Nettoie un titre oEmbed SoundCloud ("Titre by Artiste"). */
export function cleanSoundcloudTitle(title, author) {
  let t = String(title ?? '').trim();
  if (author) {
    const suffix = ` by ${author}`;
    if (t.toLowerCase().endsWith(suffix.toLowerCase())) t = t.slice(0, -suffix.length);
  }
  return t || 'Titre inconnu';
}
