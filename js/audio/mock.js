// Source simulée (?mock=1) : aucun son, aucun réseau. Sert au développement et aux tests de bout en bout.
// Journalise chaque action dans window.__mockAudio pour vérifier la synchronisation entre joueurs.

import { parseMusicUrl } from '../core/parse.js';
import { getMetadataFor } from './oembed.js';

const log = (window.__mockAudio ??= { events: [] }).events;

function fakeDuration(id) {
  let n = 0;
  for (const c of String(id)) n = (n * 31 + c.charCodeAt(0)) % 1000;
  return 140 + n / 5; // 140 – 340 s
}

export class MockSource {
  leadMs = 0;
  #url = null;
  #key = null;
  #duration = 0;
  #playing = false;
  #vol = 100;

  constructor(_host, platform = 'youtube') {
    this.platform = platform;
  }
  async load(url) {
    const p = parseMusicUrl(url);
    const id = p.ok ? p.id ?? p.key : url;
    if (/^DEAD/i.test(String(id))) throw Object.assign(new Error('Indisponible (simulation)'), { code: 'unavailable' });
    await new Promise((r) => setTimeout(r, 120));
    this.#url = url;
    this.#key = p.ok ? p.key : url;
    this.#duration = fakeDuration(id);
    log.push({ t: Date.now(), ev: 'load', key: this.#key });
    return this.#duration;
  }
  async preSeek(s) {
    log.push({ t: Date.now(), ev: 'preSeek', key: this.#key, s });
  }
  async playFrom(s) {
    this.#playing = true;
    log.push({ t: Date.now(), ev: 'play', key: this.#key, s });
  }
  pause() {
    if (this.#playing) log.push({ t: Date.now(), ev: 'pause', key: this.#key });
    this.#playing = false;
  }
  setVolume(v) {
    this.#vol = v;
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
  destroy() {}
}
