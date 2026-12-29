import test from 'node:test';
import assert from 'node:assert/strict';
import { Emitter } from '../js/util.js';
import { CONFIG } from '../js/config.js';

// Faux PeerJS : connexions immédiates, ou refusées quand `hostUp` est faux.
let hostUp = true;
let attempts = 0;

class FakeConn extends Emitter {
  open = true;
  send() {}
  close() {}
}
class FakePeer extends Emitter {
  open = true;
  connect() {
    attempts++;
    const conn = new FakeConn();
    const ok = hostUp;
    queueMicrotask(() => (ok ? conn.emit('open') : conn.emit('error', new Error('hôte absent'))));
    return conn;
  }
  destroy() {}
}
globalThis.window = { Peer: FakePeer };
const { ClientTransport } = await import('../js/net/transport.js');

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

async function connected(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  hostUp = true;
  const tr = new ClientTransport('ABCD');
  t.after(() => tr.close());
  await tr.connect();
  attempts = 0;
  return tr;
}

test('reconnexion : une coupure tardive (bien après 40 s) est retentée', async (t) => {
  const tr = await connected(t);
  t.mock.timers.tick(10 * 60_000);
  tr.conn.emit('close');
  await flush();
  assert.equal(attempts, 1);
  assert.equal(tr.status, 'connected');
});

test('reconnexion : abandon seulement 40 s après la coupure, puis « Réessayer » fonctionne', async (t) => {
  const tr = await connected(t);
  t.mock.timers.tick(10 * 60_000);
  hostUp = false;
  tr.conn.emit('close');
  await flush();
  const advance = async (ms) => {
    for (let i = 0; i < ms; i += 500) {
      t.mock.timers.tick(500);
      await flush();
    }
  };
  await advance(CONFIG.TIMING.hostLostAfterMs - 5000);
  assert.equal(tr.status, 'reconnecting');
  assert.ok(attempts > 5);
  await advance(12_000);
  assert.equal(tr.status, 'lost');

  hostUp = true;
  tr.retry();
  await flush();
  assert.equal(tr.status, 'connected');
});
