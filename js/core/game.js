// Machine à états du jeu — logique AUTORITAIRE exécutée uniquement chez l'hôte.
// Module PUR : pas de DOM, pas de réseau. Horloge et aléa injectables → entièrement testable.
//
//   lobby ──startDeposit──▶ deposit ──startGame──▶ round ──(dernier morceau)──▶ end ──reset──▶ lobby
//                                                   │
//                                  loading ─▶ voting ─▶ reveal ─▶ (round suivant: loading …)

import { CONFIG } from '../config.js';
import { Emitter, shuffleNoAdjacent, uid, cleanText } from '../util.js';
import { sanitizeProfile } from './protocol.js';

export const PHASE = Object.freeze({ LOBBY: 'lobby', DEPOSIT: 'deposit', ROUND: 'round', END: 'end' });
export const RPHASE = Object.freeze({ LOADING: 'loading', VOTING: 'voting', REVEAL: 'reveal' });
export const MODE = Object.freeze({ REMOTE: 'remote', LOCAL: 'local', SHARED: 'shared' });
export const MIN_PLAYERS = 2;

const ok = (extra = {}) => ({ ok: true, ...extra });
const no = (code, error) => ({ ok: false, code, error });

export class Game extends Emitter {
  /**
   * @param {object} o
   * @param {string} o.code code de salle
   * @param {'remote'|'local'|'shared'} [o.mode]
   * @param {() => number} [o.rng]
   * @param {() => number} [o.now]
   */
  constructor({ code, mode = MODE.REMOTE, rng = Math.random, now = Date.now, settings } = {}) {
    super();
    this.rng = rng;
    this.now = now;
    this.s = {
      code,
      mode,
      phase: PHASE.LOBBY,
      settings: { ...CONFIG.DEFAULTS, ...(settings ?? {}) },
      players: {},
      tracks: {},
      queue: [],
      round: null,
      history: [],
      stats: null,
      startedAt: null,
    };
  }

  // ───────────────────────── accès ─────────────────────────
  get phase() {
    return this.s.phase;
  }
  get round() {
    return this.s.round;
  }
  get settings() {
    return this.s.settings;
  }
  get players() {
    return Object.values(this.s.players);
  }
  player(pid) {
    return this.s.players[pid] ?? null;
  }
  /** Joueurs qui participent à la partie (ni spectateurs, ni partis). */
  get participants() {
    return this.players.filter((p) => !p.spectator && !p.left);
  }
  trackOf(pid, id) {
    return (this.s.tracks[pid] ?? []).find((t) => t.id === id) ?? null;
  }
  #changed() {
    this.emit('change');
  }
  #event(type, data = {}) {
    this.emit('event', { type, ...data });
  }

  // ───────────────────────── joueurs ─────────────────────────
  addPlayer(id, profile, { isHost = false } = {}) {
    const prof = sanitizeProfile(profile, { nameLength: CONFIG.LIMITS.nameLength });
    const existing = this.s.players[id];
    if (existing) {
      existing.connected = true;
      existing.disconnectedAt = null;
      if (this.s.phase === PHASE.LOBBY) Object.assign(existing, this.#uniqueName(prof, id));
      this.#changed();
      return ok({ reconnect: true, spectator: existing.spectator });
    }
    if (this.players.filter((p) => !p.left).length >= CONFIG.LIMITS.maxPlayers) return no('full', 'La salle est pleine.');
    if (this.s.mode === MODE.SHARED && this.s.phase !== PHASE.LOBBY) return no('started', 'La partie a déjà commencé.');
    const late = this.s.phase === PHASE.ROUND || this.s.phase === PHASE.END;
    this.s.players[id] = {
      id,
      ...this.#uniqueName(prof, id),
      isHost,
      connected: true,
      disconnectedAt: null,
      spectator: late, // arrivée tardive = spectateur
      left: false,
      ready: false,
      score: 0,
      joinedAt: this.now(),
    };
    this.s.tracks[id] = [];
    this.#changed();
    return ok({ spectator: late });
  }

  #uniqueName(prof, id) {
    let name = prof.name;
    let n = 2;
    const taken = (nm) => this.players.some((p) => p.id !== id && !p.left && p.name.toLowerCase() === nm.toLowerCase());
    while (taken(name)) name = `${prof.name.slice(0, CONFIG.LIMITS.nameLength - 2)} ${n++}`;
    return { ...prof, name };
  }

  updateProfile(pid, profile) {
    const p = this.player(pid);
    if (!p) return no('unknown', 'Joueur inconnu.');
    Object.assign(p, this.#uniqueName(sanitizeProfile(profile, { nameLength: CONFIG.LIMITS.nameLength }), pid));
    this.#changed();
    return ok();
  }

  setConnected(pid, connected) {
    const p = this.player(pid);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    p.disconnectedAt = connected ? null : this.now();
    this.#changed();
  }

  /** Retire un joueur (il quitte, ou l'hôte l'expulse). */
  removePlayer(pid) {
    const p = this.player(pid);
    if (!p) return;
    const phase = this.s.phase;
    if (phase === PHASE.LOBBY || phase === PHASE.DEPOSIT) {
      delete this.s.players[pid];
      delete this.s.tracks[pid];
    } else {
      p.left = true;
      p.connected = false;
      p.ready = false;
      this.#after_leave(pid);
    }
    this.#changed();
  }

  #after_leave(pid) {
    const r = this.s.round;
    if (this.s.phase === PHASE.ROUND && r && r.ownerId === pid && r.phase !== RPHASE.REVEAL) this.skipRound('owner-left');
    if (this.s.phase === PHASE.ROUND && this.participants.length < MIN_PLAYERS) this.#finish();
  }

  // ───────────────────────── réglages ─────────────────────────
  setSettings(patch) {
    if (this.s.phase !== PHASE.LOBBY) return no('phase', 'Les réglages ne se changent que dans le salon.');
    const L = CONFIG.LIMITS;
    const next = { ...this.s.settings };
    if ('tracksPerPlayer' in patch) {
      const v = Math.round(Number(patch.tracksPerPlayer));
      if (v >= L.tracksPerPlayer[0] && v <= L.tracksPerPlayer[1]) next.tracksPerPlayer = v;
    }
    for (const k of ['clipSeconds', 'voteSeconds', 'replayLimit', 'revealSeconds']) {
      if (k in patch && L[k].includes(Number(patch[k]))) next[k] = Number(patch[k]);
    }
    this.s.settings = next;
    this.#changed();
    return ok();
  }

  // ───────────────────────── dépôt ─────────────────────────
  startDeposit() {
    if (this.s.phase !== PHASE.LOBBY) return no('phase', 'Mauvaise phase.');
    if (this.participants.length < MIN_PLAYERS) return no('players', `Il faut au moins ${MIN_PLAYERS} joueurs.`);
    this.s.phase = PHASE.DEPOSIT;
    for (const p of this.players) p.ready = false;
    this.#changed();
    return ok();
  }

  addTrack(pid, track) {
    const p = this.player(pid);
    if (this.s.phase !== PHASE.DEPOSIT) return no('phase', 'Le dépôt de morceaux n\'est pas ouvert.');
    if (!p || p.spectator || p.left) return no('unknown', 'Tu ne participes pas à la partie.');
    const mine = this.s.tracks[pid];
    if (mine.length >= this.s.settings.tracksPerPlayer) return no('full', `Tu as déjà ajouté ${this.s.settings.tracksPerPlayer} morceaux.`);
    for (const [owner, list] of Object.entries(this.s.tracks)) {
      if (list.some((t) => t.key === track.key)) {
        return no('duplicate', owner === pid ? 'Tu as déjà ajouté ce morceau.' : 'Ce morceau a déjà été proposé par un autre joueur. Choisis-en un autre !');
      }
    }
    const t = { ...track, id: uid(8, this.rng) };
    mine.push(t);
    p.ready = false;
    this.#changed();
    return ok({ track: t });
  }

  /** Remplace/retire un morceau (ex. devenu indisponible) avant le début de la partie. */
  removeTrack(pid, id) {
    if (this.s.phase !== PHASE.DEPOSIT) return no('phase', 'Trop tard : la partie a commencé.');
    const list = this.s.tracks[pid];
    const i = list?.findIndex((t) => t.id === id) ?? -1;
    if (i < 0) return no('unknown', 'Morceau introuvable.');
    list.splice(i, 1);
    this.player(pid).ready = false;
    this.#changed();
    return ok();
  }

  setReady(pid, ready) {
    const p = this.player(pid);
    if (this.s.phase !== PHASE.DEPOSIT || !p || p.spectator || p.left) return no('phase', 'Impossible maintenant.');
    if (ready && this.s.tracks[pid].length < this.s.settings.tracksPerPlayer) {
      return no('incomplete', `Ajoute d'abord tes ${this.s.settings.tracksPerPlayer} morceaux.`);
    }
    p.ready = !!ready;
    this.#changed();
    return ok();
  }

  /** Tous les participants (même déconnectés) sont prêts → démarrage automatique possible. */
  allReady() {
    const ps = this.participants;
    return this.s.phase === PHASE.DEPOSIT && ps.length >= MIN_PLAYERS && ps.every((p) => p.ready);
  }

  /** Lance la partie. `force` exclut ceux qui ne sont pas prêts (ils deviennent spectateurs). */
  startGame({ force = false } = {}) {
    if (this.s.phase !== PHASE.DEPOSIT) return no('phase', 'Mauvaise phase.');
    let ps = this.participants;
    if (!ps.every((p) => p.ready)) {
      if (!force) return no('not-ready', 'Tout le monde n\'est pas prêt.');
      ps = ps.filter((p) => p.ready);
    }
    if (ps.length < MIN_PLAYERS) return no('players', `Il faut au moins ${MIN_PLAYERS} joueurs prêts.`);
    const keep = new Set(ps.map((p) => p.id));
    for (const p of this.participants) {
      if (!keep.has(p.id)) {
        p.spectator = true;
        this.s.tracks[p.id] = [];
      }
    }
    const items = [];
    for (const p of ps) for (const t of this.s.tracks[p.id]) items.push({ ownerId: p.id, trackId: t.id, start: null, dur: null });
    this.s.queue = shuffleNoAdjacent(items, (i) => i.ownerId, this.rng);
    this.s.history = [];
    this.s.stats = null;
    this.s.startedAt = this.now();
    for (const p of this.players) p.score = 0;
    this.s.phase = PHASE.ROUND;
    this.#openRound(0);
    this.#changed();
    return ok();
  }

  // ───────────────────────── manches ─────────────────────────
  #openRound(index) {
    const q = this.s.queue[index];
    this.s.round = {
      index,
      ownerId: q.ownerId,
      trackId: q.trackId,
      phase: RPHASE.LOADING,
      start: q.start,
      dur: q.dur,
      startAt: null,
      deadline: null,
      revealUntil: null,
      votes: {},
      voteTimes: {},
      replays: 0,
      result: null,
    };
    this.#event('round-loading', { index });
  }

  queueItem(index) {
    const q = this.s.queue[index];
    if (!q) return null;
    const track = this.trackOf(q.ownerId, q.trackId);
    return { ...q, index, track };
  }

  /** Mémorise start/dur calculés par l'hôte pour le morceau `index` (utile au préchargement). */
  setTiming(index, start, dur) {
    const q = this.s.queue[index];
    if (!q) return;
    q.start = start;
    q.dur = dur;
    if (this.s.round?.index === index) {
      this.s.round.start = start;
      this.s.round.dur = dur;
    }
  }

  /** Passe de « chargement » à « vote » : l'extrait démarre à l'heure hôte `at`. */
  beginPlay(at) {
    const r = this.s.round;
    if (this.s.phase !== PHASE.ROUND || r?.phase !== RPHASE.LOADING) return no('phase', 'Pas en chargement.');
    r.phase = RPHASE.VOTING;
    r.startAt = at;
    r.deadline = this.s.mode === MODE.SHARED ? null : at + Math.max(this.s.settings.voteSeconds, (r.dur ?? this.s.settings.clipSeconds) + 5) * 1000;
    this.#changed();
    return ok();
  }

  /** Voteurs attendus : participants, hors proposeur et hors joueurs partis. */
  eligibleVoters() {
    const r = this.s.round;
    return this.participants.filter((p) => p.id !== r?.ownerId);
  }

  vote(pid, target) {
    const r = this.s.round;
    if (this.s.phase !== PHASE.ROUND || r?.phase !== RPHASE.VOTING) return no('phase', 'Le vote n\'est pas ouvert.');
    const voter = this.player(pid);
    if (!voter || voter.spectator || voter.left) return no('unknown', 'Tu ne participes pas à ce vote.');
    if (pid === r.ownerId) return no('owner', 'C\'est ta musique : tu ne votes pas !');
    if (r.startAt && this.now() < r.startAt) return no('early', 'Attends le début de l\'extrait pour voter !');
    const t = this.player(target);
    if (!t || t.spectator || t.left || target === pid) return no('target', 'Choix invalide.');
    r.votes[pid] = target;
    r.voteTimes[pid] = Math.max(0, this.now() - (r.startAt ?? this.now()));
    this.#changed();
    return ok();
  }

  requestReplay(pid, at) {
    const r = this.s.round;
    if (this.s.phase !== PHASE.ROUND || r?.phase !== RPHASE.VOTING) return no('phase', 'Impossible maintenant.');
    const p = this.player(pid);
    if (!p || p.spectator || p.left) return no('unknown', 'Tu ne participes pas.');
    if (r.replays >= this.s.settings.replayLimit) return no('limit', 'Plus de relecture disponible pour ce morceau.');
    r.replays++;
    r.startAt = at;
    if (r.deadline != null) r.deadline = Math.max(r.deadline, at + ((r.dur ?? this.s.settings.clipSeconds) + 5) * 1000);
    this.#changed();
    return ok({ replaysLeft: this.s.settings.replayLimit - r.replays });
  }

  votingComplete() {
    const r = this.s.round;
    if (r?.phase !== RPHASE.VOTING) return false;
    const el = this.eligibleVoters().filter((p) => p.connected);
    return el.length > 0 && el.every((p) => r.votes[p.id]);
  }

  /** À appeler régulièrement (≈4×/s) : applique les transitions liées au temps. */
  tick(now = this.now()) {
    if (this.s.phase === PHASE.ROUND) {
      const r = this.s.round;
      if (r.phase === RPHASE.VOTING) {
        if ((r.deadline != null && now >= r.deadline) || this.votingComplete()) this.reveal(now);
      } else if (r.phase === RPHASE.REVEAL && r.revealUntil != null && now >= r.revealUntil) {
        this.next(now);
      }
      // joueurs absents depuis trop longtemps : leurs morceaux seront sautés
      for (const p of this.players) {
        if (!p.connected && !p.left && !p.spectator && p.disconnectedAt != null && now - p.disconnectedAt > CONFIG.TIMING.absentKickMs) {
          p.left = true;
          this.#after_leave(p.id);
          this.#changed();
        }
      }
    }
  }

  reveal(now = this.now()) {
    const r = this.s.round;
    if (this.s.phase !== PHASE.ROUND || r?.phase !== RPHASE.VOTING) return no('phase', 'Pas en vote.');
    const voters = this.eligibleVoters().map((p) => p.id);
    // les votes de joueurs partis en cours de manche comptent quand même s'ils existent
    const correct = Object.keys(r.votes).filter((v) => r.votes[v] === r.ownerId && v !== r.ownerId);
    const gains = {};
    for (const v of correct) gains[v] = 1;
    const nobodyFound = correct.length === 0;
    if (nobodyFound) gains[r.ownerId] = 1;
    for (const [pid, g] of Object.entries(gains)) if (this.player(pid)) this.player(pid).score += g;

    const tr = this.trackOf(r.ownerId, r.trackId);
    r.result = { correct, gains, nobodyFound, voters, track: { title: tr?.title, author: tr?.author, thumb: tr?.thumb, platform: tr?.platform, url: tr?.url } };
    r.phase = RPHASE.REVEAL;
    const rs = this.s.settings.revealSeconds;
    r.revealUntil = this.s.mode === MODE.SHARED || !rs ? null : now + rs * 1000;
    this.s.history.push({
      index: r.index,
      ownerId: r.ownerId,
      votes: { ...r.votes },
      voteTimes: { ...r.voteTimes },
      correct,
      nobodyFound,
      gains,
      voters,
      track: r.result.track,
    });
    this.#event('reveal', { index: r.index, nobodyFound });
    this.#changed();
    return ok();
  }

  /** Manche suivante (ou fin de partie). */
  next(now = this.now()) {
    const r = this.s.round;
    if (this.s.phase !== PHASE.ROUND || r?.phase !== RPHASE.REVEAL) return no('phase', 'Pas en révélation.');
    this.#advance(r.index + 1);
    return ok();
  }

  /** Saute la manche courante (morceau injouable, proposeur parti…). */
  skipRound(reason = 'unavailable') {
    const r = this.s.round;
    if (this.s.phase !== PHASE.ROUND || !r || r.phase === RPHASE.REVEAL) return no('phase', 'Rien à sauter.');
    this.s.history.push({ index: r.index, ownerId: r.ownerId, skipped: true, reason });
    this.#event('skipped', { index: r.index, reason });
    this.#advance(r.index + 1);
    return ok();
  }

  #advance(from) {
    let i = from;
    // on saute les morceaux dont le proposeur est parti
    while (i < this.s.queue.length && this.player(this.s.queue[i].ownerId)?.left) i++;
    if (i >= this.s.queue.length) this.#finish();
    else this.#openRound(i);
    this.#changed();
  }

  #finish() {
    this.s.phase = PHASE.END;
    this.s.stats = this.computeStats();
    this.#event('end');
    this.#changed();
  }

  /** Retour au salon, mêmes joueurs, scores et morceaux remis à zéro. */
  resetForReplay() {
    if (this.s.phase !== PHASE.END) return no('phase', 'La partie n\'est pas terminée.');
    for (const p of Object.values(this.s.players)) {
      if (p.left) {
        delete this.s.players[p.id];
        delete this.s.tracks[p.id];
        continue;
      }
      p.score = 0;
      p.ready = false;
      p.spectator = false;
      this.s.tracks[p.id] = [];
    }
    Object.assign(this.s, { phase: PHASE.LOBBY, queue: [], round: null, history: [], stats: null });
    this.#changed();
    return ok();
  }

  // ───────────────────────── classement & stats ─────────────────────────
  ranking() {
    const detect = this.#perPlayerStats();
    const list = this.players
      .filter((p) => !p.spectator || p.score > 0)
      .map((p) => ({ id: p.id, score: p.score, correct: detect[p.id]?.correct ?? 0 }))
      .sort((a, b) => b.score - a.score || b.correct - a.correct);
    let rank = 0;
    let prev = null;
    return list.map((e, i) => {
      if (!prev || e.score !== prev.score) rank = i + 1;
      prev = e;
      return { ...e, rank };
    });
  }

  #perPlayerStats() {
    const st = {};
    const get = (id) => (st[id] ??= { correct: 0, wrong: 0, foundBy: 0, voterSlots: 0, played: 0, fastSum: 0, fastN: 0, lostPlays: 0 });
    for (const h of this.s.history) {
      if (h.skipped) continue;
      const o = get(h.ownerId);
      o.played++;
      o.foundBy += h.correct.length;
      o.voterSlots += h.voters.length;
      if (h.nobodyFound) o.lostPlays++;
      for (const [v, t] of Object.entries(h.votes)) {
        const s = get(v);
        if (t === h.ownerId) {
          s.correct++;
          s.fastSum += h.voteTimes[v] ?? 0;
          s.fastN++;
        } else s.wrong++;
      }
    }
    return st;
  }

  computeStats() {
    const st = this.#perPlayerStats();
    const ids = Object.keys(st).filter((id) => this.player(id));
    const out = [];
    const best = (id, score, pick, tie) => {
      let top = null;
      for (const pid of ids) {
        const v = score(st[pid]);
        if (v == null) continue;
        if (!top || pick(v, top.v) || (v === top.v && tie?.(st[pid], st[top.pid]))) top = { pid, v };
      }
      return top;
    };
    const gt = (a, b) => a > b;
    const lt = (a, b) => a < b;

    const det = best('detective', (s) => s.correct, gt, (a, b) => a.wrong < b.wrong);
    if (det && det.v > 0) out.push({ id: 'detective', pid: det.pid, value: det.v });

    const insc = best('inscrutable', (s) => (s.played && s.voterSlots ? s.foundBy / s.voterSlots : null), lt);
    if (insc) out.push({ id: 'inscrutable', pid: insc.pid, value: Math.round(insc.v * 100) });

    const open = best('open', (s) => (s.played && s.voterSlots ? s.foundBy / s.voterSlots : null), gt);
    if (open && (!insc || open.pid !== insc.pid)) out.push({ id: 'open', pid: open.pid, value: Math.round(open.v * 100) });

    const fast = best('fast', (s) => (s.fastN ? s.fastSum / s.fastN : null), lt);
    if (fast) out.push({ id: 'fast', pid: fast.pid, value: Math.round(fast.v / 100) / 10 });

    const lost = best('lost', (s) => s.wrong, gt);
    if (lost && lost.v > 0) out.push({ id: 'lost', pid: lost.pid, value: lost.v });

    const ghost = best('ghost', (s) => s.lostPlays, gt);
    if (ghost && ghost.v > 0) out.push({ id: 'ghost', pid: ghost.pid, value: ghost.v });
    return out;
  }

  // ───────────────────────── vues filtrées ─────────────────────────
  /**
   * Vue personnalisée envoyée à un joueur : ne contient JAMAIS les morceaux des autres
   * ni le proposeur de la manche en cours (avant la révélation).
   * @param {string|null} pid  null = écran partagé (mode local), sans info privée
   */
  viewFor(pid) {
    const s = this.s;
    const r = s.round;
    const me = pid ? this.player(pid) : null;
    const players = this.players.map((p) => ({
      id: p.id,
      name: p.name,
      emoji: p.emoji,
      color: p.color,
      connected: p.connected,
      isHost: p.isHost,
      spectator: p.spectator,
      left: p.left,
      ready: p.ready,
      score: p.score,
      trackCount: (s.tracks[p.id] ?? []).length,
    }));
    const v = {
      code: s.code,
      mode: s.mode,
      phase: s.phase,
      settings: s.settings,
      players,
      me: me ? { id: me.id, isHost: me.isHost, spectator: me.spectator, left: me.left, tracks: s.tracks[me.id] ?? [] } : null,
      round: null,
      ranking: s.phase === PHASE.ROUND || s.phase === PHASE.END ? this.ranking() : null,
      stats: s.phase === PHASE.END ? s.stats : null,
      history: s.phase === PHASE.END ? s.history.filter((h) => !h.skipped).map((h) => ({ index: h.index, ownerId: h.ownerId, track: h.track, correct: h.correct, nobodyFound: h.nobodyFound })) : null,
    };
    if (s.phase === PHASE.ROUND && r) {
      const reveal = r.phase === RPHASE.REVEAL;
      const iAmOwner = !!pid && pid === r.ownerId;
      // Qui a voté / doit voter trahit le proposeur (il manque à la liste) : rien avant la révélation,
      // sauf sur un seul appareil, où l'UI en a besoin pour faire passer le téléphone.
      const showVoters = reveal || s.mode === MODE.SHARED;
      v.round = {
        index: r.index,
        total: s.queue.length,
        phase: r.phase,
        iAmOwner,
        ownerId: reveal ? r.ownerId : null,
        startAt: r.startAt,
        deadline: r.deadline,
        revealUntil: r.revealUntil,
        start: r.start,
        dur: r.dur,
        voted: showVoters ? Object.keys(r.votes) : [],
        myVote: pid ? r.votes[pid] ?? null : null,
        replaysLeft: Math.max(0, s.settings.replayLimit - r.replays),
        expected: showVoters ? this.eligibleVoters().map((p) => p.id) : [],
        reveal: reveal ? { ...r.result, votes: { ...r.votes }, voteTimes: { ...r.voteTimes }, ownerId: r.ownerId } : null,
      };
    }
    return v;
  }

  // ───────────────────────── persistance (reprise de l'hôte) ─────────────────────────
  serialize() {
    return JSON.stringify({ v: 1, savedAt: this.now(), s: this.s });
  }

  static restore(json, opts = {}) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    if (!data?.s) throw new Error('Sauvegarde invalide');
    const g = new Game({ code: data.s.code, mode: data.s.mode, ...opts });
    g.s = data.s;
    for (const p of g.players) {
      p.connected = false;
      p.disconnectedAt = g.now();
    }
    const r = g.s.round;
    if (g.s.phase === PHASE.ROUND && r) {
      if (r.phase !== RPHASE.REVEAL) {
        // la manche en cours est rejouée proprement
        Object.assign(r, { phase: RPHASE.LOADING, startAt: null, deadline: null, votes: {}, voteTimes: {}, replays: 0 });
      } else if (r.revealUntil != null) r.revealUntil = g.now() + 4000;
    }
    return g;
  }
}

export { cleanText };
