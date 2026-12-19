// Orchestrateur de l'interface : choisit l'écran selon la phase de la partie, gère les bannières
// de connexion, les toasts, l'overlay « autoplay bloqué », le verrou d'écran et les effets sonores.

import { CONFIG } from '../config.js';
import { MODE } from '../core/game.js';
import { h, uid, replaceChildren } from '../util.js';
import { AudioEngine } from '../audio/engine.js';
import { HostSession } from '../net/host-session.js';
import { ClientSession } from '../net/client-session.js';
import { sfx } from './sfx.js';
import { button } from './components.js';
import { createHome } from './screens/home.js';
import { createLobby } from './screens/lobby.js';
import { createDeposit } from './screens/deposit.js';
import { createRound } from './screens/round.js';
import { createEnd } from './screens/end.js';

const SCREENS = { lobby: createLobby, deposit: createDeposit, round: createRound, end: createEnd };

const store = {
  get(k, fb = null) {
    try {
      const v = localStorage.getItem(k);
      return v == null ? fb : JSON.parse(v);
    } catch {
      return fb;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* ignore */
    }
  },
};

export class App {
  session = null;
  screen = null;
  screenName = null;
  prevView = null;
  #engine = null;
  #wake = null;

  constructor(root) {
    this.root = root;
    this.stage = h('main', { class: 'stage' });
    this.banner = h('div', { class: 'banner hidden', role: 'status' });
    this.toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
    this.overlay = h('div', { class: 'overlay hidden' });
    this.muteBtn = h('button', { class: 'mute-btn', title: 'Son de l\'interface', onclick: () => this.#toggleMute() });
    this.#updateMuteBtn();
    root.append(this.banner, this.stage, this.toasts, this.overlay, this.muteBtn);
    document.addEventListener('visibilitychange', () => this.#onVisibility());
  }

  /** Moteur audio créé à la demande (évite de charger des iframes tant qu'on n'en a pas besoin). */
  get engine() {
    if (!this.#engine) {
      this.#engine = new AudioEngine();
      this.#engine.on('blocked', () => this.#showBlocked());
      this.#engine.on('playing', () => this.overlay.classList.add('hidden'));
      this.#engine.on('error', (e) => this.toast(`Lecture impossible : ${e.error?.message ?? 'erreur'}`, 'warn'));
    }
    return this.#engine;
  }

  get profile() {
    const saved = store.get(CONFIG.STORAGE.profile, {});
    return {
      name: saved.name ?? '',
      emoji: saved.emoji ?? CONFIG.AVATARS[Math.floor(Math.random() * CONFIG.AVATARS.length)],
      color: saved.color ?? CONFIG.COLORS[Math.floor(Math.random() * CONFIG.COLORS.length)],
    };
  }
  saveProfile(p) {
    store.set(CONFIG.STORAGE.profile, p);
  }

  /** Identifiant de joueur : propre à l'onglet (sessionStorage), pour pouvoir tester à plusieurs dans un navigateur. */
  get pid() {
    let pid = null;
    try {
      pid = sessionStorage.getItem(CONFIG.STORAGE.pid);
      if (!pid) {
        pid = uid(12);
        sessionStorage.setItem(CONFIG.STORAGE.pid, pid);
      }
    } catch {
      pid = this._pid ??= uid(12);
    }
    return pid;
  }
  adoptPid(pid) {
    try {
      sessionStorage.setItem(CONFIG.STORAGE.pid, pid);
    } catch {
      this._pid = pid;
    }
  }

  // ───────────────────────── navigation ─────────────────────────
  start() {
    this.showHome();
    window.addEventListener('hashchange', () => {
      if (!this.session) this.showHome();
    });
  }

  showHome() {
    this.#detach();
    this.#setScreen('home', createHome(this));
    this.screen.update?.();
  }

  #setScreen(name, screen) {
    this.screen?.destroy?.();
    this.screen = screen;
    this.screenName = name;
    replaceChildren(this.stage, screen.el);
    this.stage.scrollTo?.(0, 0);
    window.scrollTo(0, 0);
    document.body.dataset.screen = name;
  }

  // ───────────────────────── création / connexion ─────────────────────────
  async createRoom(mode, profile) {
    const engine = this.engine;
    const session = await HostSession.create({ mode, profile, engine, pid: this.pid });
    session.save();
    this.attach(session);
  }

  async resumeHost(saved) {
    const session = await HostSession.resume(saved, { engine: this.engine });
    if (saved.myPid) this.adoptPid(saved.myPid);
    this.attach(session);
  }

  async joinRoom(code, profile, pid = this.pid) {
    const session = new ClientSession({ code: code.toUpperCase(), pid, profile, engine: this.engine });
    await session.join();
    this.attach(session);
  }

  attach(session) {
    this.#detach();
    this.session = session;
    this.prevView = null;
    session.on('view', (v) => this.#onView(v));
    session.on('status', (s) => this.#onStatus(s));
    session.on('toast', (t) => this.toast(t.text, t.kind));
    session.on('kicked', (reason) => {
      this.#detach(false);
      this.showHome();
      this.toast(reason || 'Tu as été déconnecté de la partie.', 'warn');
    });
    this.#onStatus(session.status);
    this.#onView(session.view ?? session.getView());
  }

  #detach(stopSession = true) {
    if (this.session && stopSession) {
      try {
        this.session.leave?.();
      } catch {
        /* ignore */
      }
    }
    this.session = null;
    this.prevView = null;
    this.#engine?.pause();
    this.banner.classList.add('hidden');
    this.overlay.classList.add('hidden');
    this.#releaseWake();
  }

  leave() {
    this.#detach();
    history.replaceState(null, '', location.pathname + location.search);
    this.showHome();
  }

  // ───────────────────────── vues ─────────────────────────
  #onView(view) {
    if (!view) return;
    const prev = this.prevView;
    if (this.screenName !== view.phase) {
      const factory = SCREENS[view.phase];
      if (factory) this.#setScreen(view.phase, factory(this));
    }
    this.screen.update?.(view, prev);
    this.#sounds(prev, view);
    this.prevView = view;
    if (view.phase === 'round') this.#requestWake();
    else this.#releaseWake();
  }

  #sounds(prev, v) {
    if (!prev) return;
    if (v.phase === 'lobby' && v.players.length > prev.players.length) sfx.join();
    if (prev.phase === 'deposit' && v.phase === 'round') sfx.start();
    if (v.phase === 'round' && v.round) {
      const pr = prev.round;
      if (pr && pr.index === v.round.index && pr.phase !== 'reveal' && v.round.phase === 'reveal') {
        const r = v.round.reveal;
        const me = v.me?.id;
        if (r?.nobodyFound) sfx.fail();
        else if (me && r?.correct.includes(me)) sfx.success();
        else if (me && me !== r?.ownerId && !r?.correct.includes(me)) sfx.fail();
        else sfx.success();
      }
    }
    if (prev.phase === 'round' && v.phase === 'end') sfx.fanfare();
  }

  #onStatus(s) {
    const msg = {
      reconnecting: ['Connexion perdue — reconnexion en cours…', 'warn'],
      lost: ['L\'hôte est injoignable. Il a peut-être fermé la page ou perdu sa connexion.', 'error'],
      offline: ['Le serveur de mise en relation est injoignable : les nouveaux joueurs ne peuvent pas rejoindre pour l\'instant (la partie en cours continue).', 'warn'],
    }[s];
    if (!msg) return this.banner.classList.add('hidden');
    this.banner.className = `banner ${msg[1]}`;
    replaceChildren(
      this.banner,
      h('span', {}, msg[0]),
      s === 'lost'
        ? h('span', { class: 'banner-actions' }, button('Réessayer', { small: true, onClick: () => this.session?.retry?.() }), button('Quitter', { small: true, kind: 'ghost', onClick: () => this.leave() }))
        : null,
    );
  }

  // ───────────────────────── utilitaires UI ─────────────────────────
  toast(text, kind = 'info') {
    const t = h('div', { class: `toast ${kind}` }, text);
    this.toasts.append(t);
    setTimeout(() => t.classList.add('out'), 3800);
    setTimeout(() => t.remove(), 4300);
  }

  #showBlocked() {
    replaceChildren(
      this.overlay,
      h(
        'div',
        { class: 'overlay-card' },
        h('div', { class: 'big-emoji' }, '🔊'),
        h('p', {}, 'Ton navigateur bloque le son automatique.'),
        button('Toucher pour écouter l\'extrait', {
          kind: 'primary',
          block: true,
          onClick: async () => {
            await this.engine.unlock();
            const ok = await this.engine.resume();
            if (ok !== false) this.overlay.classList.add('hidden');
          },
        }),
        button('Continuer sans le son', { kind: 'ghost', block: true, onClick: () => this.overlay.classList.add('hidden') }),
      ),
    );
    this.overlay.classList.remove('hidden');
  }

  #toggleMute() {
    sfx.setMuted(!sfx.muted);
    this.#updateMuteBtn();
  }
  #updateMuteBtn() {
    this.muteBtn.textContent = sfx.muted ? '🔇' : '🔔';
    this.muteBtn.title = sfx.muted ? 'Activer les effets sonores' : 'Couper les effets sonores';
  }

  async #requestWake() {
    if (this.#wake || !('wakeLock' in navigator)) return;
    try {
      this.#wake = await navigator.wakeLock.request('screen');
      this.#wake.addEventListener('release', () => (this.#wake = null));
    } catch {
      /* refusé : pas grave */
    }
  }
  #releaseWake() {
    this.#wake?.release?.().catch(() => {});
    this.#wake = null;
  }

  #onVisibility() {
    if (document.visibilityState !== 'visible' || !this.session) return;
    const v = this.prevView;
    if (v?.phase === 'round' && v.mode === MODE.REMOTE) this.toast('Garde l\'écran allumé et cet onglet au premier plan pour entendre les extraits 🔊', 'info');
    if (v?.phase === 'round') this.#requestWake();
  }
}
