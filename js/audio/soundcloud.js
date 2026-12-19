// Source SoundCloud (Widget API, iframe) derrière l'interface commune AudioSource.
// Particularité : le Widget SC ne sait pas démarrer à un instant précis de façon fiable → on lance la
// lecture à volume 0, on « seek », puis on rétablit le volume (l'auditeur n'entend pas le début du morceau).

import { getMetadataFor } from './oembed.js';
import { h } from '../util.js';

let apiPromise = null;
function loadApi() {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    if (window.SC?.Widget) return resolve();
    const s = document.createElement('script');
    s.src = 'https://w.soundcloud.com/player/api.js';
    s.onload = () => resolve();
    s.onerror = () => {
      apiPromise = null;
      reject(new Error('Impossible de charger l\'API SoundCloud (bloqueur de publicités ?).'));
    };
    document.head.appendChild(s);
  });
  return apiPromise;
}

const OPTS = 'auto_play=false&hide_related=true&show_comments=false&show_user=false&show_reposts=false&show_teaser=false&show_artwork=false&visual=false&buying=false&liking=false&download=false&sharing=false&show_playcount=false';

export class SoundCloudSource {
  platform = 'soundcloud';
  leadMs = 700; // le widget met ~0,5–1 s à démarrer + seek
  #host;
  #w = null;
  #iframe = null;
  #listeners = new Set();
  #duration = 0;
  #url = null;
  #playing = false;
  #vol = 100;

  constructor(host) {
    this.#host = host;
  }

  #emit(ev) {
    for (const fn of [...this.#listeners]) fn(ev);
  }

  #wait(pred, ms, label = 'timeout') {
    return new Promise((resolve, reject) => {
      const done = (fn, v) => {
        clearTimeout(timer);
        this.#listeners.delete(l);
        fn(v);
      };
      const l = (ev) => {
        if (ev.type === 'ERROR') done(reject, Object.assign(new Error('Erreur du lecteur SoundCloud.'), { code: 'error' }));
        else if (pred(ev)) done(resolve, ev);
      };
      const timer = setTimeout(() => done(reject, Object.assign(new Error('Délai dépassé'), { code: label })), ms);
      this.#listeners.add(l);
    });
  }

  async load(url) {
    await loadApi();
    this.#url = url;
    this.#duration = 0;
    this.#playing = false;
    const target = encodeURIComponent(url);
    if (!this.#w) {
      this.#iframe = h('iframe', {
        class: 'sc-frame',
        width: '200',
        height: '200',
        allow: 'autoplay',
        scrolling: 'no',
        frameborder: 'no',
        src: `https://w.soundcloud.com/player/?url=${target}&${OPTS}`,
      });
      this.#host.append(h('div', { class: 'sc-slot' }, this.#iframe));
      this.#w = SC.Widget(this.#iframe);
      const E = SC.Widget.Events;
      for (const name of ['READY', 'PLAY', 'PAUSE', 'FINISH', 'PLAY_PROGRESS', 'ERROR']) {
        this.#w.bind(E[name], (data) => {
          if (name === 'PLAY') this.#playing = true;
          if (name === 'PAUSE' || name === 'FINISH') this.#playing = false;
          this.#emit({ type: name, data });
        });
      }
      await this.#wait((e) => e.type === 'READY', 15000);
    } else {
      const loaded = new Promise((resolve) => this.#w.load(url, { auto_play: false, hide_related: true, show_comments: false, show_user: false, show_reposts: false, show_teaser: false, visual: false, callback: resolve }));
      await Promise.race([loaded, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('Délai dépassé'), { code: 'timeout' })), 15000))]);
    }
    // vérifie que le morceau existe vraiment / est jouable
    const sound = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(undefined), 4000);
      this.#w.getCurrentSound((s) => {
        clearTimeout(t);
        resolve(s);
      });
    });
    if (sound === null || sound?.policy === 'BLOCK') throw Object.assign(new Error('Morceau SoundCloud indisponible.'), { code: 'unavailable' });
    this.#duration = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(0), 4000);
      this.#w.getDuration((ms) => {
        clearTimeout(t);
        resolve((ms || 0) / 1000);
      });
    });
    return this.#duration;
  }

  async preSeek() {
    /* non fiable avec le widget SC : le seek se fait au démarrage */
  }

  async playFrom(sec) {
    const w = this.#w;
    w.setVolume(0);
    const playing = this.#wait((e) => e.type === 'PLAY', 5000);
    w.play();
    try {
      await playing;
    } catch (e) {
      if (e.code === 'timeout') throw Object.assign(new Error('Lecture bloquée par le navigateur'), { code: 'blocked' });
      throw e;
    }
    if (sec > 0.5) {
      w.seekTo(sec * 1000);
      await this.#wait((e) => e.type === 'PLAY_PROGRESS' && e.data?.currentPosition >= sec * 1000 - 400, 3000).catch(() => {});
    }
    w.setVolume(this.#vol);
  }

  pause() {
    try {
      this.#w?.pause();
    } catch {
      /* ignore */
    }
  }
  setVolume(v) {
    this.#vol = v;
    try {
      this.#w?.setVolume(v);
    } catch {
      /* ignore */
    }
  }
  isPlaying() {
    return this.#playing;
  }
  getDuration() {
    return this.#duration;
  }
  getMetadata() {
    return getMetadataFor(this.#url);
  }
  destroy() {
    this.#iframe?.parentElement?.remove();
    this.#w = null;
    this.#iframe = null;
  }
}
