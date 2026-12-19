// Session « hôte » : possède la partie (Game), pilote le réseau et l'audio.
// Le même objet sert 3 usages :
//   remote : l'hôte est aussi un joueur (myPid) ; chacun écoute sur son appareil.
//   local  : l'hôte est un ÉCRAN (TV/PC, myPid = null) qui joue le son ; les joueurs votent au téléphone.
//   shared : un seul appareil, aucun réseau ; l'UI agit pour le compte du joueur actif (paramètre `pid`).

import { CONFIG } from '../config.js';
import { Emitter, randomCode, sleep, uid } from '../util.js';
import { Game, MODE, PHASE, RPHASE } from '../core/game.js';
import { C2H, H2C, validateClientMessage, sanitizeProfile } from '../core/protocol.js';
import { pickClip } from '../core/timing.js';
import { HostTransport } from './transport.js';

const T = CONFIG.TIMING;
const AUTO_START_MS = 3500;

export class HostSession extends Emitter {
  role = 'host';
  status = 'online'; // online | offline (broker injoignable : les joueurs déjà connectés ne sont pas affectés)
  clock = { now: () => Date.now(), toLocal: (t) => t, offset: 0 };
  autoStartAt = null;

  /** @type {Map<string, any>} pid → conn */
  #conns = new Map();
  #connPid = new Map(); // conn → pid
  #lastSeen = new Map();
  #acks = new Map(); // round → Map(pid → ok)
  #prep = new Map(); // round → Promise
  #autoTimer = null;
  #bcastQueued = false;
  #lastSave = 0;
  #timers = [];

  constructor({ game, engine, transport = null, myPid = null }) {
    super();
    this.game = game;
    this.engine = engine;
    this.transport = transport;
    this.myPid = myPid;
    this.mode = game.s.mode;
    this.code = game.s.code;

    game.on('change', () => this.#onChange());
    game.on('event', (e) => this.#onGameEvent(e));
    this.#timers.push(setInterval(() => game.tick(Date.now()), 250));
    if (transport) {
      this.#timers.push(setInterval(() => this.#sweep(), 2000));
      transport.on('message', (conn, data) => this.#onMessage(conn, data));
      transport.on('close', (conn) => this.#onClose(conn));
      transport.on('signaling', (ok) => this.#setStatus(ok ? 'online' : 'offline'));
    }
  }

  // ───────────────────────── création / reprise ─────────────────────────
  static async create({ mode, profile, engine, pid }) {
    const game = new Game({ code: '----', mode });
    let transport = null;
    let code = null;
    if (mode !== MODE.SHARED) {
      for (let i = 0; i < 8 && !transport; i++) {
        code = randomCode(CONFIG.CODE_ALPHABET, CONFIG.CODE_LENGTH);
        const t = new HostTransport(code);
        try {
          await t.open();
          transport = t;
        } catch (e) {
          t.close();
          if (e.type !== 'unavailable-id') throw e; // autre erreur : réseau / broker
        }
      }
      if (!transport) throw new Error('Impossible de réserver un code de salle. Réessaie.');
    } else {
      code = 'LOCAL';
    }
    game.s.code = code;
    const myPid = mode === MODE.REMOTE ? pid : null;
    if (myPid) game.addPlayer(myPid, profile, { isHost: true });
    return new HostSession({ game, engine, transport, myPid });
  }

  /** Reprend une partie sauvegardée (rechargement de page de l'hôte). */
  static async resume(saved, { engine }) {
    const game = Game.restore(saved.game);
    let transport = null;
    if (game.s.mode !== MODE.SHARED) {
      // le broker peut garder l'ancien ID quelques secondes : on réessaie
      for (let i = 0; i < 10 && !transport; i++) {
        const t = new HostTransport(game.s.code);
        try {
          await t.open();
          transport = t;
        } catch (e) {
          t.close();
          if (e.type !== 'unavailable-id') throw e;
          await sleep(2000);
        }
      }
      if (!transport) throw new Error('Le code de salle est encore réservé. Réessaie dans quelques secondes.');
    }
    const s = new HostSession({ game, engine, transport, myPid: saved.myPid ?? null });
    if (s.myPid) game.setConnected(s.myPid, true);
    // les participants se reconnectent d'eux-mêmes ; la manche en cours est relancée
    if (game.phase === PHASE.ROUND && game.round?.phase === RPHASE.LOADING) s.#onGameEvent({ type: 'round-loading', index: game.round.index });
    return s;
  }

  get joinUrl() {
    const base = location.href.split('#')[0].split('?')[0];
    const peer = new URLSearchParams(location.search);
    const keep = ['peerhost', 'peerport', 'peerpath', 'peersecure', 'mock'].filter((k) => peer.has(k)).map((k) => `${k}=${peer.get(k)}`);
    return `${base}${keep.length ? `?${keep.join('&')}` : ''}#/join/${this.code}`;
  }

  // ───────────────────────── vues ─────────────────────────
  /** Vue pour un joueur (par défaut : moi ; en mode local l'écran n'a pas de pid → vue publique). */
  getView(pid = this.myPid) {
    const v = this.game.viewFor(pid ?? null);
    v.startingAt = this.autoStartAt;
    v.hostId = this.myPid;
    return v;
  }
  get view() {
    return this.getView();
  }

  #setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  #onChange() {
    this.#checkAutoStart();
    if (this.#bcastQueued) return;
    this.#bcastQueued = true;
    queueMicrotask(() => {
      this.#bcastQueued = false;
      this.#broadcastState();
    });
  }

  #broadcastState() {
    for (const [pid, conn] of this.#conns) this.#send(conn, { t: H2C.STATE, view: this.getView(pid) });
    this.emit('view', this.view);
    const now = Date.now();
    if (now - this.#lastSave > 1000) {
      this.#lastSave = now;
      this.save();
    }
  }

  save() {
    try {
      localStorage.setItem(CONFIG.STORAGE.hostSave, JSON.stringify({ myPid: this.myPid, savedAt: Date.now(), game: this.game.serialize() }));
    } catch {
      /* stockage plein ou indisponible */
    }
  }
  static clearSave() {
    try {
      localStorage.removeItem(CONFIG.STORAGE.hostSave);
    } catch {
      /* ignore */
    }
  }

  #send(conn, msg) {
    try {
      if (conn?.open) conn.send(msg);
    } catch {
      /* conn fermée */
    }
  }
  #sendTo(pid, msg) {
    this.#send(this.#conns.get(pid), msg);
  }
  #broadcast(msg, pids = null) {
    for (const [pid, conn] of this.#conns) if (!pids || pids.includes(pid)) this.#send(conn, msg);
  }
  #toast(text, kind = 'info') {
    this.emit('toast', { text, kind });
    this.#broadcast({ t: H2C.TOAST, text, kind });
  }

  // ───────────────────────── démarrage automatique ─────────────────────────
  #checkAutoStart() {
    const g = this.game;
    if (g.phase === PHASE.DEPOSIT && g.allReady()) {
      if (!this.#autoTimer) {
        this.autoStartAt = Date.now() + AUTO_START_MS;
        this.#autoTimer = setTimeout(() => {
          this.#autoTimer = null;
          this.autoStartAt = null;
          if (g.allReady()) g.startGame();
          else this.#onChange();
        }, AUTO_START_MS);
      }
    } else if (this.#autoTimer) {
      clearTimeout(this.#autoTimer);
      this.#autoTimer = null;
      this.autoStartAt = null;
    }
  }

  // ───────────────────────── réseau entrant ─────────────────────────
  #onMessage(conn, raw) {
    const msg = validateClientMessage(raw, CONFIG.LIMITS);
    if (!msg) return;
    if (msg.t === C2H.HELLO) return this.#onHello(conn, msg);
    const pid = this.#connPid.get(conn);
    if (!pid) return;
    this.#lastSeen.set(pid, Date.now());
    this.game.setConnected(pid, true);
    switch (msg.t) {
      case C2H.PING:
        return this.#send(conn, { t: H2C.PONG, t0: msg.t0, th: Date.now() });
      case C2H.PROFILE:
        return void this.game.updateProfile(pid, msg.profile);
      case C2H.TRACK_ADD:
        return this.#ack(conn, msg.rid, this.game.addTrack(pid, msg.track));
      case C2H.TRACK_REMOVE:
        return this.#ack(conn, msg.rid, this.game.removeTrack(pid, msg.id));
      case C2H.READY: {
        const r = this.game.setReady(pid, msg.ready);
        if (!r.ok) this.#send(conn, { t: H2C.TOAST, text: r.error, kind: 'error' });
        return;
      }
      case C2H.VOTE:
        return void this.game.vote(pid, msg.target);
      case C2H.REPLAY:
        return void this.requestReplay(pid);
      case C2H.LOADED: {
        if (!this.#acks.has(msg.round)) this.#acks.set(msg.round, new Map());
        this.#acks.get(msg.round).set(pid, msg.ok);
        return;
      }
      case C2H.LEAVE:
        this.#connPid.delete(conn);
        this.#conns.delete(pid);
        try {
          conn.close();
        } catch {
          /* ignore */
        }
        return this.game.removePlayer(pid);
    }
  }

  #ack(conn, rid, r) {
    this.#send(conn, { t: H2C.ACK, rid, ok: r.ok, error: r.error, code: r.code });
  }

  #onHello(conn, msg) {
    const { pid, profile } = msg;
    const r = this.game.addPlayer(pid, profile);
    if (!r.ok) {
      this.#send(conn, { t: H2C.KICKED, reason: r.error, code: r.code });
      setTimeout(() => conn.close?.(), 300);
      return;
    }
    // un même joueur qui se reconnecte remplace son ancienne connexion
    const old = this.#conns.get(pid);
    if (old && old !== conn) {
      this.#connPid.delete(old);
      try {
        old.close();
      } catch {
        /* ignore */
      }
    }
    this.#conns.set(pid, conn);
    this.#connPid.set(conn, pid);
    this.#lastSeen.set(pid, Date.now());
    this.game.setConnected(pid, true);
    this.#send(conn, { t: H2C.WELCOME, pid, spectator: !!r.spectator, hostTime: Date.now(), rid: msg.rid });
    this.#send(conn, { t: H2C.STATE, view: this.getView(pid) });
    this.#syncPlayer(pid);
    this.#onChange();
  }

  #onClose(conn) {
    const pid = this.#connPid.get(conn);
    this.#connPid.delete(conn);
    if (pid && this.#conns.get(pid) === conn) {
      this.#conns.delete(pid);
      this.game.setConnected(pid, false);
    }
  }

  /** Marque déconnectés les joueurs silencieux (les évènements 'close' sont peu fiables sur mobile). */
  #sweep() {
    const now = Date.now();
    for (const [pid, conn] of [...this.#conns]) {
      if (now - (this.#lastSeen.get(pid) ?? 0) > T.deadAfterMs) {
        this.game.setConnected(pid, false);
        this.#conns.delete(pid);
        this.#connPid.delete(conn);
        try {
          conn.close();
        } catch {
          /* ignore */
        }
      }
    }
  }

  // ───────────────────────── manches : chargement synchronisé ─────────────────────────
  #audioClients() {
    return this.mode === MODE.REMOTE ? [...this.#conns.keys()].filter((p) => p !== this.myPid) : [];
  }

  #refOf(track) {
    return { platform: track.platform, url: track.url, key: track.key };
  }

  #onGameEvent(e) {
    if (e.type === 'round-loading') this.#runRound(e.index);
    else if (e.type === 'reveal') {
      // pendant la révélation : on précharge déjà le morceau suivant
      const next = e.index + 1;
      if (this.game.queueItem(next)) this.#ensurePrepared(next).catch(() => {});
    } else if (e.type === 'skipped') {
      this.#toast(e.reason === 'owner-left' ? 'Le proposeur a quitté : on passe au morceau suivant.' : 'Ce morceau est indisponible : on passe au suivant 😬', 'warn');
    } else if (e.type === 'end') {
      this.#prep.clear();
      this.#acks.clear();
    }
  }

  /** Prépare le morceau `index` chez tout le monde (idempotent). Résout {start,dur} ou {error}. */
  #ensurePrepared(index) {
    if (this.#prep.has(index)) return this.#prep.get(index);
    const p = (async () => {
      const item = this.game.queueItem(index);
      if (!item?.track) return { error: new Error('piste introuvable') };
      const ref = this.#refOf(item.track);
      // les clients préchargent en parallèle de l'hôte
      this.#broadcast({ t: H2C.LOAD, round: index, ref }, this.#audioClients());
      let duration = 0;
      try {
        duration = await this.engine.prepare(index, ref);
      } catch (error) {
        return { error };
      }
      const { start, dur } = pickClip(duration, this.game.settings.clipSeconds, { skipStart: T.skipStart, skipEnd: T.skipEnd, rng: this.game.rng });
      this.game.setTiming(index, start, dur);
      this.engine.preSeek(index, start);
      this.#broadcast({ t: H2C.CUE, round: index, start, dur }, this.#audioClients());
      await this.#waitAcks(index, T.loadTimeoutMs);
      return { start, dur };
    })();
    this.#prep.set(index, p);
    // on garde seulement les 3 derniers préparatifs
    for (const k of [...this.#prep.keys()]) if (k < index - 2) {
      this.#prep.delete(k);
      this.#acks.delete(k);
    }
    return p;
  }

  async #waitAcks(index, ms) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const acks = this.#acks.get(index);
      const waiting = this.#audioClients().filter((pid) => this.game.player(pid)?.connected && !acks?.has(pid));
      if (!waiting.length) return;
      await sleep(100);
    }
  }

  async #runRound(index) {
    const res = await this.#ensurePrepared(index);
    const g = this.game;
    if (g.phase !== PHASE.ROUND || g.round?.index !== index || g.round.phase !== RPHASE.LOADING) return;
    if (res.error) {
      console.warn('[round] morceau injouable', res.error);
      this.#prep.delete(index);
      g.skipRound('unavailable');
      return;
    }
    const at = Date.now() + T.playLeadMs;
    g.beginPlay(at);
    this.#startClip(index, at, res.start, res.dur);
  }

  #startClip(index, at, start, dur) {
    this.#broadcast({ t: H2C.PLAY, round: index, at, start, dur }, this.#audioClients());
    this.engine.play(index, { start, dur, at }).catch((e) => console.warn('[engine]', e));
  }

  /** Relecture demandée par un joueur (ou l'écran) : même extrait, même départ pour tous. */
  requestReplay(pid = this.myPid) {
    const g = this.game;
    const at = Date.now() + T.playLeadMs;
    const r = g.requestReplay(pid ?? g.round?.ownerId, at);
    if (!r.ok) return r;
    this.#startClip(g.round.index, at, g.round.start, g.round.dur);
    return r;
  }

  /** Remet à niveau un joueur qui (re)vient en cours de manche. */
  #syncPlayer(pid) {
    const g = this.game;
    if (this.mode !== MODE.REMOTE || pid === this.myPid || g.phase !== PHASE.ROUND) return;
    const r = g.round;
    if (!r || r.phase === RPHASE.REVEAL) return;
    const item = g.queueItem(r.index);
    if (!item?.track) return;
    this.#sendTo(pid, { t: H2C.LOAD, round: r.index, ref: this.#refOf(item.track) });
    if (r.start != null) this.#sendTo(pid, { t: H2C.CUE, round: r.index, start: r.start, dur: r.dur });
    if (r.phase === RPHASE.VOTING && r.startAt) {
      const at = Date.now() + 1500;
      const elapsed = (at - r.startAt) / 1000;
      if (elapsed >= 0 && elapsed < r.dur - 3) this.#sendTo(pid, { t: H2C.PLAY, round: r.index, at, start: r.start + elapsed, dur: r.dur - elapsed });
    }
  }

  // ───────────────────────── actions (UI locale) ─────────────────────────
  // `pid` : joueur concerné. Par défaut moi-même ; en mode partagé, l'UI passe le joueur actif.
  setProfile(profile, pid = this.myPid) {
    return this.game.updateProfile(pid, profile);
  }
  async addTrack(track, pid = this.myPid) {
    return this.game.addTrack(pid, track);
  }
  async removeTrack(id, pid = this.myPid) {
    return this.game.removeTrack(pid, id);
  }
  setReady(ready, pid = this.myPid) {
    return this.game.setReady(pid, ready);
  }
  vote(target, pid = this.myPid) {
    return this.game.vote(pid, target);
  }
  /** Mode partagé : ajoute un joueur local. */
  addLocalPlayer(profile) {
    const pid = uid(10);
    const r = this.game.addPlayer(pid, profile);
    return r.ok ? { ...r, pid } : r;
  }

  // actions réservées à l'hôte
  setSettings(patch) {
    return this.game.setSettings(patch);
  }
  startDeposit() {
    return this.game.startDeposit();
  }
  forceStart() {
    return this.game.startGame({ force: true });
  }
  startNow() {
    return this.game.startGame();
  }
  nextRound() {
    return this.game.next();
  }
  revealNow() {
    return this.game.reveal();
  }
  kick(pid) {
    this.#sendTo(pid, { t: H2C.KICKED, reason: 'L\'hôte t\'a retiré de la partie.' });
    const conn = this.#conns.get(pid);
    this.#conns.delete(pid);
    if (conn) {
      this.#connPid.delete(conn);
      setTimeout(() => conn.close?.(), 300);
    }
    this.game.removePlayer(pid);
  }
  restart() {
    this.#prep.clear();
    this.#acks.clear();
    return this.game.resetForReplay();
  }

  /** Quitte et ferme la salle. */
  leave() {
    this.#broadcast({ t: H2C.KICKED, reason: 'L\'hôte a fermé la salle.', code: 'closed' });
    HostSession.clearSave();
    this.#timers.forEach(clearInterval);
    clearTimeout(this.#autoTimer);
    this.engine.pause();
    setTimeout(() => this.transport?.close(), 400);
  }
}
