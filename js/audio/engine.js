// Moteur audio : cache la plateforme derrière une interface unique et gère
//  • le pool de lecteurs (précharge le morceau suivant pendant que l'actuel joue / est révélé),
//  • le départ synchronisé à une heure locale précise,
//  • l'arrêt automatique de l'extrait (avec fondu),
//  • l'autoplay bloqué (évènement 'blocked' → l'UI affiche un bouton « Toucher pour écouter »),
//  • la reprise quand l'onglet revient au premier plan,
//  • la sonde de validation d'un lien à l'ajout (probe).

import { CONFIG } from '../config.js';
import { Emitter, h, sleep } from '../util.js';
import { clampStart } from '../core/timing.js';
import { YouTubeSource } from './youtube.js';
import { SoundCloudSource } from './soundcloud.js';
import { MockSource } from './mock.js';
import { getMetadataFor } from './oembed.js';

const MAX_PER_PLATFORM = 2;

export class AudioEngine extends Emitter {
  #root;
  #pool = { youtube: [], soundcloud: [] };
  #probes = {};
  #probeChain = Promise.resolve();
  #prepared = new Map(); // round → { item, ref, duration }
  #active = null; // { round, item, start, dur, at, stopTimer, fadeTimer, blocked }
  unlocked = false;

  constructor() {
    super();
    // Conteneur « masqué » : 200×200 px (taille minimale exigée par YouTube) mais invisible et sans interaction.
    this.#root = h('div', { class: 'player-hidden', 'aria-hidden': 'true' });
    document.body.append(this.#root);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.#onVisible();
    });
  }

  #make(platform) {
    if (CONFIG.MOCK) return new MockSource(this.#root, platform);
    return platform === 'youtube' ? new YouTubeSource(this.#root) : new SoundCloudSource(this.#root);
  }

  /** À appeler dans un geste utilisateur (« Je suis prêt ») : débloque l'audio du navigateur. */
  async unlock() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
        await ctx.resume();
      }
    } catch {
      /* ignore */
    }
    this.unlocked = true;
    this.emit('unlocked');
  }

  // ───────────────────────── pool ─────────────────────────
  #acquire(platform, keepRound) {
    const list = this.#pool[platform];
    let item = list.find((i) => !i.busy);
    if (!item) {
      if (list.length < MAX_PER_PLATFORM) {
        item = { src: this.#make(platform), busy: false, round: null };
        list.push(item);
      } else {
        // pool plein : on recycle un lecteur qui n'est ni actif ni celui demandé
        item = list.find((i) => i.round !== this.#active?.round && i.round !== keepRound);
        if (!item) throw new Error('Pool audio saturé');
      }
    }
    item.busy = true;
    return item;
  }

  #release(item) {
    item.busy = false;
    item.round = null;
  }

  /** Libère les lecteurs préparés qui ne servent plus. */
  releaseExcept(keepRounds = []) {
    for (const [round, p] of [...this.#prepared]) {
      if (round === this.#active?.round || keepRounds.includes(round)) continue;
      this.#release(p.item);
      this.#prepared.delete(round);
    }
  }

  // ───────────────────────── préparation ─────────────────────────
  /** Charge (sans jouer) le morceau de la manche `round`. Renvoie la durée en secondes (0 si inconnue). */
  async prepare(round, ref) {
    const known = this.#prepared.get(round);
    if (known && known.ref.url === ref.url) return known.duration;
    this.releaseExcept([round]);
    if (known) this.#release(known.item);
    const item = this.#acquire(ref.platform, round);
    item.round = round;
    try {
      const duration = await item.src.load(ref.url);
      this.#prepared.set(round, { item, ref, duration });
      return duration;
    } catch (e) {
      this.#release(item);
      throw e;
    }
  }

  async preSeek(round, start) {
    const p = this.#prepared.get(round);
    if (!p) return;
    p.start = start;
    try {
      await p.item.src.preSeek(start);
    } catch {
      /* non bloquant */
    }
  }

  // ───────────────────────── lecture ─────────────────────────
  /**
   * Joue l'extrait de la manche `round` : attend l'heure locale `at`, démarre à `start` s,
   * s'arrête après `dur` s. Résout quand la lecture a démarré (ou échoué : évènement 'blocked'/'error').
   */
  async play(round, { start, dur, at }) {
    const p = this.#prepared.get(round);
    if (!p) throw new Error('Morceau non préparé');
    this.#stopActive();
    const item = p.item;
    const realStart = clampStart(start, dur, p.duration);
    const act = { round, item, start: realStart, dur, at, stopTimer: null, fadeTimer: null, blocked: false };
    this.#active = act;
    this.releaseExcept([round]);

    // programme l'arrêt (indépendant du résultat du démarrage)
    this.#scheduleStop(act, at + dur * 1000);

    const wait = at - (item.src.leadMs ?? 0) - Date.now();
    if (wait > 0) await sleep(wait);
    if (this.#active !== act) return;
    await this.#start(act, realStart + Math.max(0, (Date.now() - at) / 1000));
  }

  async #start(act, from) {
    try {
      act.item.src.setVolume?.(100);
      await act.item.src.playFrom(from);
      act.blocked = false;
      this.emit('playing', { round: act.round });
    } catch (e) {
      if (this.#active !== act) return;
      act.blocked = true;
      this.emit(e.code === 'blocked' ? 'blocked' : 'error', { round: act.round, error: e });
    }
  }

  #scheduleStop(act, endLocal) {
    clearTimeout(act.stopTimer);
    clearTimeout(act.fadeTimer);
    const ms = endLocal - Date.now();
    act.fadeTimer = setTimeout(() => this.#fade(act), Math.max(0, ms - 700));
    act.stopTimer = setTimeout(() => {
      act.item.src.pause();
      act.item.src.setVolume?.(100);
      if (this.#active === act) this.emit('ended', { round: act.round });
    }, Math.max(0, ms));
  }

  #fade(act) {
    let v = 100;
    const id = setInterval(() => {
      v -= 20;
      if (v <= 0 || this.#active !== act) clearInterval(id);
      else act.item.src.setVolume?.(v);
    }, 120);
  }

  /** Arrête l'extrait en cours. Le lecteur reste « occupé » jusqu'au prochain releaseExcept(). */
  #stopActive() {
    const a = this.#active;
    if (!a) return;
    clearTimeout(a.stopTimer);
    clearTimeout(a.fadeTimer);
    a.item.src.pause();
    a.item.src.setVolume?.(100);
    this.#active = null;
  }

  pause() {
    this.#stopActive();
  }

  /** Relance (geste utilisateur ou retour au premier plan) l'extrait en cours à la bonne position. */
  async resume() {
    const a = this.#active;
    if (!a) return false;
    const endLocal = a.at + a.dur * 1000;
    const now = Date.now();
    if (now >= endLocal - 1500) return false;
    const from = a.start + Math.max(0, (now - a.at) / 1000);
    await this.#start(a, from);
    return !a.blocked;
  }

  /** Après un retour au premier plan : si l'extrait devrait encore jouer, on le relance. */
  #onVisible() {
    const a = this.#active;
    if (!a) return;
    if (Date.now() < a.at + a.dur * 1000 - 1500 && !a.item.src.isPlaying?.()) this.resume();
  }

  get activeRound() {
    return this.#active?.round ?? null;
  }
  isPlaying() {
    return !!this.#active?.item.src.isPlaying?.();
  }

  getDuration(round) {
    return this.#prepared.get(round)?.duration ?? 0;
  }
  getMetadata(url) {
    return getMetadataFor(url);
  }

  // ───────────────────────── sonde de validation ─────────────────────────
  /**
   * Vérifie qu'une piste est réellement jouable (embeddable) avant de l'accepter.
   * Ne bloque jamais plus de ~9 s : en cas de doute (timeout) la piste est acceptée.
   * @returns {Promise<{ok:boolean, code?:string, error?:string}>}
   */
  probe(track) {
    const run = async () => {
      const platform = track.platform;
      const src = (this.#probes[platform] ??= this.#make(platform));
      try {
        await Promise.race([src.load(track.url), sleep(9000).then(() => Promise.reject(Object.assign(new Error('timeout'), { code: 'timeout' })))]);
        return { ok: true, duration: src.getDuration() };
      } catch (e) {
        if (['unavailable', 'not-embeddable', 'invalid'].includes(e.code)) return { ok: false, code: e.code, error: e.message };
        return { ok: true, unverified: true }; // timeout / API injoignable : on ne bloque pas le joueur
      }
    };
    const p = this.#probeChain.then(run, run);
    this.#probeChain = p.catch(() => {});
    return p;
  }
}
