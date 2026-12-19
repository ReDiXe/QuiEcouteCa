// Source YouTube (IFrame Player API) derrière l'interface commune AudioSource :
//   load(url) · preSeek(s) · playFrom(s) · pause() · getDuration() · getMetadata()
// Le lecteur est visuellement masqué pour ne rien révéler (titre, chaîne, pochette).

import { parseMusicUrl } from '../core/parse.js';
import { getMetadataFor } from './oembed.js';
import { h } from '../util.js';

let apiPromise = null;
function loadApi() {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve();
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => {
      apiPromise = null;
      reject(new Error('Impossible de charger l\'API YouTube (bloqueur de publicités ?).'));
    };
    document.head.appendChild(s);
    setTimeout(() => {
      if (!window.YT?.Player) {
        apiPromise = null;
        reject(new Error('L\'API YouTube met trop de temps à répondre.'));
      }
    }, 15000);
  });
  return apiPromise;
}

const ERR = {
  2: ['invalid', 'Lien YouTube invalide.'],
  5: ['error', 'Erreur du lecteur YouTube.'],
  100: ['unavailable', 'Vidéo introuvable ou privée.'],
  101: ['not-embeddable', 'Intégration désactivée par l\'auteur.'],
  150: ['not-embeddable', 'Intégration désactivée par l\'auteur.'],
};

export class YouTubeSource {
  platform = 'youtube';
  leadMs = 0; // avance à prendre sur l'heure de départ (latence de démarrage typique)
  #host;
  #player = null;
  #readyP = null;
  #listeners = new Set();
  #duration = 0;
  #videoId = null;
  #cuedAt = 0;
  #vol = 100;

  constructor(host) {
    this.#host = host;
  }

  async #ensure() {
    if (this.#readyP) return this.#readyP;
    this.#readyP = (async () => {
      await loadApi();
      await new Promise((resolve, reject) => {
        const mount = h('div');
        this.#host.append(h('div', { class: 'yt-slot' }, mount));
        const t = setTimeout(() => reject(new Error('Le lecteur YouTube ne répond pas.')), 15000);
        this.#player = new YT.Player(mount, {
          width: 200,
          height: 200,
          playerVars: { autoplay: 0, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, modestbranding: 1, playsinline: 1, rel: 0, origin: location.origin },
          events: {
            onReady: () => {
              clearTimeout(t);
              resolve();
            },
            onStateChange: (e) => this.#emit({ state: e.data }),
            onError: (e) => this.#emit({ error: e.data }),
          },
        });
      });
    })().catch((e) => {
      this.#readyP = null;
      throw e;
    });
    return this.#readyP;
  }

  #emit(ev) {
    for (const fn of [...this.#listeners]) fn(ev);
  }

  /** Attend un état (ou une erreur) du lecteur. */
  #waitState(states, ms) {
    return new Promise((resolve, reject) => {
      const done = (fn, v) => {
        clearTimeout(timer);
        this.#listeners.delete(l);
        fn(v);
      };
      const l = (ev) => {
        if (ev.error != null) {
          const [code, msg] = ERR[ev.error] ?? ['error', 'Erreur du lecteur YouTube.'];
          done(reject, Object.assign(new Error(msg), { code }));
        } else if (states.includes(ev.state)) done(resolve, ev.state);
      };
      const timer = setTimeout(() => done(reject, Object.assign(new Error('Délai dépassé'), { code: 'timeout' })), ms);
      this.#listeners.add(l);
    });
  }

  async load(url) {
    const p = parseMusicUrl(url);
    if (!p.ok || p.platform !== 'youtube') throw Object.assign(new Error('Lien YouTube invalide.'), { code: 'invalid' });
    await this.#ensure();
    this.#videoId = p.id;
    this.#duration = 0;
    this.#cuedAt = 0;
    const cued = this.#waitState([5], 12000);
    this.#player.cueVideoById({ videoId: p.id });
    await cued;
    // la durée n'est pas toujours disponible immédiatement
    for (let i = 0; i < 12 && !(this.#duration > 0); i++) {
      this.#duration = this.#player.getDuration?.() || 0;
      if (!(this.#duration > 0)) await new Promise((r) => setTimeout(r, 250));
    }
    return this.#duration;
  }

  /** Recale le lecteur (en pause) sur la seconde de départ pour démarrer sans latence. */
  async preSeek(sec) {
    if (!this.#videoId) return;
    const s = Math.max(0, Math.floor(sec));
    const cued = this.#waitState([5], 8000);
    this.#player.cueVideoById({ videoId: this.#videoId, startSeconds: s });
    await cued.catch(() => {});
    this.#cuedAt = s;
  }

  async playFrom(sec) {
    await this.#ensure();
    this.#player.setVolume?.(this.#vol);
    this.#player.unMute?.();
    const playing = this.#waitState([1], 4500);
    if (Math.abs(sec - this.#cuedAt) > 1.5) this.#player.seekTo(sec, true);
    this.#player.playVideo();
    try {
      await playing;
    } catch (e) {
      if (e.code === 'timeout') throw Object.assign(new Error('Lecture bloquée par le navigateur'), { code: 'blocked' });
      throw e;
    }
  }

  pause() {
    try {
      this.#player?.pauseVideo();
    } catch {
      /* lecteur détruit */
    }
  }
  setVolume(v) {
    this.#vol = v;
    try {
      this.#player?.setVolume(v);
    } catch {
      /* ignore */
    }
  }
  isPlaying() {
    try {
      return this.#player?.getPlayerState?.() === 1;
    } catch {
      return false;
    }
  }
  getDuration() {
    return this.#duration;
  }
  getMetadata() {
    return getMetadataFor(`https://www.youtube.com/watch?v=${this.#videoId}`);
  }
  destroy() {
    try {
      this.#player?.destroy();
    } catch {
      /* ignore */
    }
    this.#player = null;
    this.#readyP = null;
  }
}
