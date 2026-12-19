// Session « client » : se connecte à l'hôte, reflète la vue qu'il envoie, relaie les actions du joueur
// et exécute les ordres audio (charger / positionner / jouer). Expose la même API que HostSession.

import { CONFIG } from '../config.js';
import { Emitter, uid } from '../util.js';
import { ClockSync } from '../core/clock.js';
import { C2H, H2C } from '../core/protocol.js';
import { ClientTransport } from './transport.js';

const T = CONFIG.TIMING;

export class ClientSession extends Emitter {
  role = 'client';
  status = 'connecting'; // connecting | online | reconnecting | lost
  view = null;
  spectator = false;
  closedReason = null;

  #sync = new ClockSync();
  #pending = new Map();
  #cues = new Map(); // round → {start,dur}
  #loads = new Map(); // round → Promise<duration>
  #lastPong = 0;
  #timers = [];
  #left = false;

  constructor({ code, pid, profile, engine }) {
    super();
    this.code = code;
    this.myPid = pid;
    this.profile = profile;
    this.engine = engine;
    this.transport = new ClientTransport(code);
    this.clock = {
      now: () => this.#sync.now(),
      toLocal: (t) => this.#sync.toLocal(t),
    };
    const tr = this.transport;
    tr.on('message', (m) => this.#onMessage(m));
    tr.on('status', (s) => this.#onTransportStatus(s));
  }

  getView() {
    return this.view;
  }
  get mode() {
    return this.view?.mode ?? null;
  }

  /** Connexion initiale. Rejette avec un message lisible si la salle est introuvable / pleine. */
  async join() {
    try {
      await this.transport.connect();
    } catch (e) {
      this.transport.close();
      if (e.type === 'peer-unavailable') throw new Error('Salle introuvable. Vérifie le code (ou demande à l\'hôte si la partie est toujours ouverte).');
      if (e.type === 'timeout') throw new Error('Connexion impossible. Le réseau bloque peut-être le pair-à-pair (essaie en 4G ou un autre Wi-Fi).');
      throw new Error(e.message || 'Connexion impossible.');
    }
    await this.#hello();
    this.#setStatus('online');
    this.#startHeartbeat();
    try {
      localStorage.setItem(CONFIG.STORAGE.clientSession, JSON.stringify({ code: this.code, pid: this.myPid, at: Date.now() }));
    } catch {
      /* ignore */
    }
  }

  #hello() {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        off();
        reject(new Error('L\'hôte ne répond pas.'));
      }, 9000);
      const off = this.on('_welcome', (m) => {
        clearTimeout(t);
        off();
        resolve(m);
      });
      const off2 = this.on('_kicked', (m) => {
        clearTimeout(t);
        off();
        off2();
        reject(new Error(m.reason || 'Accès refusé.'));
      });
      this.transport.send({ t: C2H.HELLO, pid: this.myPid, profile: this.profile });
    });
  }

  #startHeartbeat() {
    this.#lastPong = Date.now();
    const ping = () => {
      this.transport.send({ t: C2H.PING, t0: Date.now() });
      if (this.status === 'online' && Date.now() - this.#lastPong > T.heartbeatMs * 3) {
        this.#lastPong = Date.now();
        this.transport.reconnect(); // silence radio : on force la reconnexion
      }
    };
    ping();
    // rafale initiale pour estimer l'offset d'horloge rapidement
    for (let i = 1; i <= 4; i++) this.#timers.push(setTimeout(ping, i * 350));
    this.#timers.push(setInterval(ping, T.heartbeatMs));
  }

  #onTransportStatus(s) {
    if (this.#left) return;
    if (s === 'connected') {
      // reconnexion réussie → on se ré-identifie (même pid) et l'hôte nous resynchronise
      if (this.status !== 'connecting') {
        this.#hello()
          .then(() => this.#setStatus('online'))
          .catch((e) => this.#fatal(e.message));
      }
    } else if (s === 'reconnecting') this.#setStatus('reconnecting');
    else if (s === 'lost') this.#setStatus('lost');
  }

  #setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  #fatal(reason) {
    if (this.#left) return;
    this.closedReason = reason;
    this.#cleanup();
    this.emit('kicked', reason);
  }

  retry() {
    this.transport.retry();
  }

  // ───────────────────────── messages entrants ─────────────────────────
  #onMessage(m) {
    switch (m?.t) {
      case H2C.WELCOME:
        this.spectator = !!m.spectator;
        this.#sync.addSample(Date.now() - 50, m.hostTime, Date.now()); // première estimation grossière
        return this.emit('_welcome', m);
      case H2C.STATE:
        this.view = m.view;
        return this.emit('view', this.view);
      case H2C.PONG:
        this.#lastPong = Date.now();
        return this.#sync.addSample(m.t0, m.th, Date.now());
      case H2C.ACK: {
        const p = this.#pending.get(m.rid);
        if (!p) return;
        clearTimeout(p.timer);
        this.#pending.delete(m.rid);
        return p.resolve(m);
      }
      case H2C.TOAST:
        return this.emit('toast', { text: m.text, kind: m.kind });
      case H2C.KICKED:
        this.emit('_kicked', m);
        if (this.status === 'online' || this.status === 'reconnecting') this.#fatal(m.reason);
        return;
      case H2C.LOAD:
        return void this.#onLoad(m);
      case H2C.CUE:
        this.#cues.set(m.round, { start: m.start, dur: m.dur });
        return void this.#loads.get(m.round)?.then(() => this.engine.preSeek(m.round, m.start)).catch(() => {});
      case H2C.PLAY:
        return void this.#onPlay(m);
      case H2C.PAUSE:
        return this.engine.pause();
    }
  }

  #onLoad(m) {
    const p = this.engine
      .prepare(m.round, m.ref)
      .then((duration) => {
        this.transport.send({ t: C2H.LOADED, round: m.round, ok: true, duration });
        const cue = this.#cues.get(m.round);
        if (cue) this.engine.preSeek(m.round, cue.start);
        return duration;
      })
      .catch((e) => {
        this.transport.send({ t: C2H.LOADED, round: m.round, ok: false, duration: 0 });
        this.emit('toast', { text: 'Le son de ce morceau est indisponible sur ton appareil, mais tu peux quand même voter !', kind: 'warn' });
        throw e;
      });
    p.catch(() => {});
    this.#loads.set(m.round, p);
    for (const k of [...this.#loads.keys()]) if (k < m.round - 2) this.#loads.delete(k);
  }

  async #onPlay(m) {
    try {
      await this.#loads.get(m.round);
    } catch {
      return;
    }
    const at = this.clock.toLocal(m.at);
    this.engine.play(m.round, { start: m.start, dur: m.dur, at }).catch((e) => console.warn('[engine]', e));
  }

  // ───────────────────────── actions ─────────────────────────
  #request(msg, ms = 8000) {
    const rid = uid(8);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(rid);
        resolve({ ok: false, error: 'L\'hôte ne répond pas.', code: 'timeout' });
      }, ms);
      this.#pending.set(rid, { resolve, timer });
      if (!this.transport.send({ ...msg, rid })) {
        clearTimeout(timer);
        this.#pending.delete(rid);
        resolve({ ok: false, error: 'Connexion perdue, patiente un instant…', code: 'offline' });
      }
    });
  }

  setProfile(profile) {
    this.profile = profile;
    this.transport.send({ t: C2H.PROFILE, profile });
  }
  addTrack(track) {
    return this.#request({ t: C2H.TRACK_ADD, track });
  }
  removeTrack(id) {
    return this.#request({ t: C2H.TRACK_REMOVE, id });
  }
  setReady(ready) {
    this.transport.send({ t: C2H.READY, ready });
  }
  vote(target) {
    this.transport.send({ t: C2H.VOTE, target });
  }
  requestReplay() {
    this.transport.send({ t: C2H.REPLAY });
  }

  #cleanup() {
    this.#left = true;
    this.#timers.forEach((t) => {
      clearInterval(t);
      clearTimeout(t);
    });
    this.engine.pause();
    try {
      localStorage.removeItem(CONFIG.STORAGE.clientSession);
    } catch {
      /* ignore */
    }
    this.transport.close();
  }

  leave() {
    this.transport.send({ t: C2H.LEAVE });
    this.#cleanup();
  }
}
