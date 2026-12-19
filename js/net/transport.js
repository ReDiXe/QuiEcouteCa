// Couche transport PeerJS (WebRTC). Deux rôles :
//  • HostTransport  : enregistre le peer « btsoc1-CODE » sur le broker, accepte les connexions entrantes ;
//  • ClientTransport : se connecte à l'hôte, se reconnecte automatiquement (backoff) avec le même pid.
// Le broker PeerJS ne sert qu'à la mise en relation (signalisation) ; les données passent en pair-à-pair.

import { CONFIG } from '../config.js';
import { Emitter, sleep } from '../util.js';

const peerId = (code) => `${CONFIG.PEER_PREFIX}${code}`;

function newPeer(id) {
  if (!window.Peer) throw new Error('PeerJS n\'est pas chargé.');
  return id ? new window.Peer(id, CONFIG.PEER_OPTIONS) : new window.Peer(CONFIG.PEER_OPTIONS);
}

/** Attend l'évènement 'open' d'un Peer (ou son erreur). */
function waitOpen(peer, ms = 12000) {
  return new Promise((resolve, reject) => {
    if (peer.open) return resolve(peer.id);
    const t = setTimeout(() => cleanup(() => reject(Object.assign(new Error('Serveur de mise en relation injoignable.'), { type: 'timeout' }))), ms);
    const onOpen = (id) => cleanup(() => resolve(id));
    const onErr = (e) => cleanup(() => reject(e));
    const cleanup = (fn) => {
      clearTimeout(t);
      peer.off('open', onOpen);
      peer.off('error', onErr);
      fn();
    };
    peer.on('open', onOpen);
    peer.on('error', onErr);
  });
}

// ───────────────────────────── HÔTE ─────────────────────────────
export class HostTransport extends Emitter {
  peer = null;
  signaling = false;
  #closed = false;

  constructor(code) {
    super();
    this.code = code;
  }

  /** @throws Error avec .type === 'unavailable-id' si le code est déjà pris */
  async open() {
    const peer = newPeer(peerId(this.code));
    this.peer = peer;
    await waitOpen(peer);
    this.signaling = true;
    peer.on('connection', (conn) => this.#onConnection(conn));
    peer.on('error', (e) => this.emit('error', e));
    peer.on('disconnected', () => {
      this.signaling = false;
      this.emit('signaling', false);
      this.#reconnectSignaling();
    });
    return this.code;
  }

  async #reconnectSignaling() {
    for (let i = 0; !this.#closed && this.peer && !this.signaling; i++) {
      await sleep(Math.min(1500 + i * 1000, 8000));
      try {
        if (this.peer.disconnected && !this.peer.destroyed) this.peer.reconnect();
        await waitOpen(this.peer, 8000);
        this.signaling = true;
        this.emit('signaling', true);
      } catch {
        /* on réessaie */
      }
    }
  }

  #onConnection(conn) {
    conn.on('data', (data) => this.emit('message', conn, data));
    conn.on('close', () => this.emit('close', conn));
    conn.on('error', () => this.emit('close', conn));
    this.emit('connection', conn);
  }

  close() {
    this.#closed = true;
    try {
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.peer = null;
  }
}

// ───────────────────────────── CLIENT ─────────────────────────────
export class ClientTransport extends Emitter {
  status = 'connecting'; // connecting | connected | reconnecting | lost
  peer = null;
  conn = null;
  #closed = false;
  #lastConnected = 0;
  #loop = null;

  constructor(code) {
    super();
    this.code = code;
  }

  #setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  /** Première connexion : rejette si la salle n'existe pas ou n'est pas joignable. */
  async connect() {
    this.#setStatus('connecting');
    await this.#attempt(14000);
    this.#lastConnected = Date.now();
    this.#setStatus('connected');
  }

  async #attempt(timeout) {
    if (!this.peer || this.peer.destroyed) {
      this.peer = newPeer();
      this.peer.on('error', (e) => {
        if (e.type !== 'peer-unavailable') console.warn('[peer]', e.type, e.message);
      });
    }
    if (this.peer.disconnected && !this.peer.destroyed) this.peer.reconnect();
    await waitOpen(this.peer, 10000);
    const conn = this.peer.connect(peerId(this.code), { reliable: true, serialization: 'json' });
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => fail(Object.assign(new Error('L\'hôte ne répond pas.'), { type: 'timeout' })), timeout);
      const onErr = (e) => fail(e);
      const onPeerErr = (e) => {
        if (e.type === 'peer-unavailable') fail(Object.assign(new Error('Salle introuvable.'), { type: 'peer-unavailable' }));
      };
      const fail = (e) => {
        clearTimeout(t);
        this.peer?.off('error', onPeerErr);
        try {
          conn.close();
        } catch {
          /* ignore */
        }
        reject(e);
      };
      this.peer.on('error', onPeerErr);
      conn.on('error', onErr);
      conn.on('open', () => {
        clearTimeout(t);
        this.peer?.off('error', onPeerErr);
        resolve();
      });
    });
    this.conn = conn;
    conn.on('data', (d) => this.emit('message', d));
    conn.on('close', () => this.#dropped(conn));
    conn.on('error', () => this.#dropped(conn));
    this.emit('open');
  }

  #dropped(conn) {
    if (this.#closed || conn !== this.conn) return;
    this.conn = null;
    this.reconnect();
  }

  send(msg) {
    if (!this.conn?.open) return false;
    try {
      this.conn.send(msg);
      return true;
    } catch {
      return false;
    }
  }

  /** Force une (re)connexion — appelée sur coupure ou silence du heartbeat. */
  reconnect() {
    if (this.#closed || this.#loop) return;
    try {
      this.conn?.close();
    } catch {
      /* ignore */
    }
    this.conn = null;
    this.#setStatus('reconnecting');
    this.#loop = (async () => {
      const delays = [500, 1000, 2000, 3000, 4000, 5000];
      for (let i = 0; !this.#closed; i++) {
        if (Date.now() - this.#lastConnected > CONFIG.TIMING.hostLostAfterMs) {
          this.#setStatus('lost');
          break;
        }
        try {
          await this.#attempt(8000);
          this.#lastConnected = Date.now();
          this.#setStatus('connected');
          break;
        } catch {
          await sleep(delays[Math.min(i, delays.length - 1)]);
        }
      }
      this.#loop = null;
    })();
  }

  /** Bouton « Réessayer » après un statut 'lost'. */
  retry() {
    this.#lastConnected = Date.now();
    this.reconnect();
  }

  close() {
    this.#closed = true;
    try {
      this.conn?.close();
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.conn = null;
    this.peer = null;
  }
}
