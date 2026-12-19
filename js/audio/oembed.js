// Validation d'un lien à l'ajout + récupération des métadonnées (titre, auteur, miniature) via oEmbed.
// YouTube et SoundCloud exposent tous deux un endpoint oEmbed ; on dégrade proprement si le réseau ou
// le CORS bloque (la piste est alors acceptée « non vérifiée » et testée à la lecture).

import { CONFIG } from '../config.js';
import { parseMusicUrl, soundcloudIdFromOembedHtml, cleanSoundcloudTitle } from '../core/parse.js';

export class MetaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function getJson(url, ms = 8000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal, credentials: 'omit' });
    let json = null;
    try {
      json = await res.json();
    } catch {
      /* corps vide ou non JSON */
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

const enc = encodeURIComponent;

/** Version « développement » (?mock=1) : aucune requête réseau. */
function mockMeta(p) {
  const id = p.id ?? p.key.replace(/\W+/g, '').slice(-8);
  if (/^DEAD/i.test(id)) throw new MetaError('unavailable', 'Cette vidéo est introuvable ou privée (simulation).');
  if (/^NOEM/i.test(id)) throw new MetaError('not-embeddable', 'L\'intégration est désactivée pour cette vidéo (simulation).');
  return {
    platform: p.platform,
    url: p.url,
    key: p.key.startsWith('sc:short:') ? `sc:${id}` : p.key,
    title: `Morceau ${id}`,
    author: `Artiste ${id.slice(0, 3)}`,
    thumb: '',
    unverified: false,
  };
}

async function youtubeMeta(p) {
  const base = { platform: 'youtube', url: p.url, key: p.key, thumb: `https://i.ytimg.com/vi/${p.id}/hqdefault.jpg` };
  let r = null;
  try {
    r = await getJson(`https://www.youtube.com/oembed?format=json&url=${enc(p.url)}`);
  } catch {
    /* CORS / réseau : on tente un relais */
  }
  if (r) {
    if (r.status === 200 && r.json) return { ...base, title: r.json.title || 'Titre inconnu', author: r.json.author_name || '', unverified: false };
    if (r.status === 401 || r.status === 403) throw new MetaError('not-embeddable', 'L\'auteur de cette vidéo a désactivé son intégration dans d\'autres sites : choisis-en une autre.');
    if (r.status === 404) throw new MetaError('unavailable', 'Cette vidéo est introuvable, privée ou supprimée.');
    if (r.status === 400) throw new MetaError('invalid', 'YouTube ne reconnaît pas ce lien.');
  }
  try {
    const n = await getJson(`https://noembed.com/embed?url=${enc(p.url)}`);
    if (n.json?.title && !n.json.error) return { ...base, title: n.json.title, author: n.json.author_name || '', unverified: false };
    if (n.json?.error && /40[134]|not found|unauthorized/i.test(String(n.json.error))) {
      throw new MetaError('unavailable', 'Cette vidéo semble indisponible ou non intégrable.');
    }
  } catch (e) {
    if (e instanceof MetaError) throw e;
  }
  return { ...base, title: 'Titre inconnu', author: '', unverified: true };
}

async function soundcloudMeta(p) {
  let r;
  try {
    r = await getJson(`https://soundcloud.com/oembed?format=json&url=${enc(p.url)}`);
  } catch {
    if (p.needsResolve) throw new MetaError('network', 'Impossible de résoudre ce lien court SoundCloud pour le moment. Colle plutôt le lien complet (soundcloud.com/artiste/titre).');
    return { platform: 'soundcloud', url: p.url, key: p.key, title: 'Titre inconnu', author: '', thumb: '', unverified: true };
  }
  if (r.status === 404) throw new MetaError('unavailable', 'Ce morceau SoundCloud est introuvable, privé ou supprimé.');
  if (r.status === 403 || r.status === 401) throw new MetaError('not-embeddable', 'Ce morceau SoundCloud ne peut pas être intégré dans un autre site.');
  if (r.status !== 200 || !r.json) throw new MetaError('network', 'SoundCloud n\'a pas répondu. Réessaie dans un instant.');
  const found = soundcloudIdFromOembedHtml(r.json.html);
  if (found?.kind === 'playlists') throw new MetaError('playlist', 'Ce lien pointe vers une playlist SoundCloud. Colle le lien d\'un morceau.');
  const author = r.json.author_name || '';
  const isSecret = /\/s-[\w-]+$/.test(p.url);
  return {
    platform: 'soundcloud',
    // on joue via l'URL API (stable) sauf pour les morceaux privés qui ont besoin du jeton secret
    url: found && !isSecret ? `https://api.soundcloud.com/tracks/${found.id}` : p.url.startsWith('https://on.') ? '' : p.url,
    key: found ? `sc:${found.id}` : p.key,
    title: cleanSoundcloudTitle(r.json.title, author),
    author,
    thumb: r.json.thumbnail_url || '',
    unverified: false,
  };
}

/**
 * Valide un lien collé et renvoie la piste normalisée prête à être envoyée à l'hôte.
 * @throws {MetaError} avec un message en français destiné au joueur
 */
export async function resolveTrack(input) {
  const p = parseMusicUrl(input);
  if (!p.ok) throw new MetaError(p.code, p.error);
  if (CONFIG.MOCK) return mockMeta(p);
  const t = p.platform === 'youtube' ? await youtubeMeta(p) : await soundcloudMeta(p);
  if (!t.url) throw new MetaError('network', 'Lien SoundCloud court non résolu. Colle le lien complet (soundcloud.com/artiste/titre).');
  return t;
}

/** Métadonnées d'une piste déjà normalisée (utilisé par l'interface `getMetadata()` des lecteurs). */
const cache = new Map();
export async function getMetadataFor(url) {
  if (cache.has(url)) return cache.get(url);
  const t = await resolveTrack(url);
  const meta = { title: t.title, author: t.author, thumb: t.thumb };
  cache.set(url, meta);
  return meta;
}
