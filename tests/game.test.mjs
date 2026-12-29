import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, PHASE, RPHASE, MODE } from '../js/core/game.js';

// RNG déterministe
function lcg(seed = 42) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}
let T = 1_000_000;
const clock = { now: () => T };

let n = 0;
const mkTrack = (tag) => ({ platform: 'youtube', key: `yt:${String(tag).padStart(11, 'x')}`, url: `https://www.youtube.com/watch?v=${String(tag).padStart(11, 'x')}`, title: `Titre ${tag}`, author: 'Auteur', thumb: '' });

function setup({ players = ['A', 'B', 'C'], tracks = 2, mode = MODE.REMOTE, settings = {} } = {}) {
  T = 1_000_000;
  const g = new Game({ code: 'ABCD', mode, rng: lcg(7), now: clock.now });
  g.setSettings({ tracksPerPlayer: tracks, ...settings });
  players.forEach((p, i) => g.addPlayer(p, { name: p, emoji: '🙂' }, { isHost: i === 0 }));
  assert.ok(g.startDeposit().ok);
  for (const p of players) {
    for (let i = 0; i < tracks; i++) assert.ok(g.addTrack(p, mkTrack(`${p}${i}${n++}`)).ok);
    assert.ok(g.setReady(p, true).ok);
  }
  return g;
}

/** Joue le chargement puis ouvre le vote. */
function openVoting(g) {
  const r = g.round;
  g.setTiming(r.index, 30, 20);
  assert.ok(g.beginPlay(T + 1500).ok);
  T += 1600; // l'extrait a démarré : le vote est ouvert
}

test('lobby : pseudos uniques, minimum 2 joueurs, réglages bornés', () => {
  const g = new Game({ code: 'ABCD', now: clock.now });
  g.addPlayer('p1', { name: 'Léa', emoji: '🦊' }, { isHost: true });
  g.addPlayer('p2', { name: 'léa', emoji: '🐼' });
  assert.deepEqual(g.players.map((p) => p.name), ['Léa', 'léa 2']);
  g.setSettings({ clipSeconds: 999, voteSeconds: 45, tracksPerPlayer: 3, revealSeconds: 0 });
  assert.equal(g.settings.clipSeconds, 20);
  assert.equal(g.settings.voteSeconds, 45);
  assert.equal(g.settings.tracksPerPlayer, 3);
  const solo = new Game({ code: 'WXYZ' });
  solo.addPlayer('x', { name: 'Seul' });
  assert.equal(solo.startDeposit().ok, false);
});

test('dépôt : limites, doublons entre joueurs, ready seulement si complet', () => {
  const g = new Game({ code: 'ABCD', now: clock.now });
  g.setSettings({ tracksPerPlayer: 2 });
  g.addPlayer('A', { name: 'A' }, { isHost: true });
  g.addPlayer('B', { name: 'B' });
  g.startDeposit();
  const t = mkTrack('same');
  assert.ok(g.addTrack('A', t).ok);
  assert.equal(g.addTrack('B', t).code, 'duplicate');
  assert.equal(g.addTrack('A', t).code, 'duplicate');
  assert.equal(g.setReady('A', true).code, 'incomplete');
  assert.ok(g.addTrack('A', mkTrack('a2')).ok);
  assert.equal(g.addTrack('A', mkTrack('a3')).code, 'full');
  assert.ok(g.setReady('A', true).ok);
  assert.equal(g.allReady(), false);
  // retirer un morceau annule le « prêt »
  g.removeTrack('A', g.s.tracks.A[0].id);
  assert.equal(g.player('A').ready, false);
  // le contenu des autres n'apparaît jamais dans ma vue
  const vB = g.viewFor('B');
  assert.deepEqual(vB.me.tracks, []);
  assert.equal(vB.players.find((p) => p.id === 'A').trackCount, 1);
  assert.equal(JSON.stringify(vB).includes('yt:'), false);
});

test('partie complète : scoring, proposeur spectateur, fin avec classement', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 2 });
  assert.ok(g.startGame().ok);
  assert.equal(g.phase, PHASE.ROUND);
  assert.equal(g.s.queue.length, 6);
  // chaque morceau n'est joué qu'une fois
  const seen = new Set();
  let rounds = 0;
  while (g.phase === PHASE.ROUND) {
    const r = g.round;
    assert.equal(r.phase, RPHASE.LOADING);
    assert.equal(seen.has(r.trackId), false);
    seen.add(r.trackId);
    openVoting(g);
    const owner = r.ownerId;
    const others = ['A', 'B', 'C'].filter((p) => p !== owner);
    // le proposeur ne peut pas voter
    assert.equal(g.vote(owner, others[0]).code, 'owner');
    // on ne peut pas voter pour soi
    assert.equal(g.vote(others[0], others[0]).code, 'target');
    // la vue d'un non-proposeur ne révèle pas le proposeur
    assert.equal(g.viewFor(others[0]).round.ownerId, null);
    assert.equal(g.viewFor(owner).round.iAmOwner, true);
    // scénario : others[0] trouve, others[1] se trompe
    assert.ok(g.vote(others[0], owner).ok);
    assert.equal(g.votingComplete(), false);
    assert.ok(g.vote(others[1], others[0]).ok);
    assert.equal(g.votingComplete(), true);
    T += 5000;
    g.tick(T); // → reveal
    assert.equal(g.round.phase, RPHASE.REVEAL);
    assert.equal(g.viewFor(others[1]).round.ownerId, owner);
    assert.deepEqual(g.round.result.correct, [others[0]]);
    // auto-avance après revealSeconds
    T += g.settings.revealSeconds * 1000 + 1;
    g.tick(T);
    rounds++;
  }
  assert.equal(rounds, 6);
  assert.equal(g.phase, PHASE.END);
  const total = g.players.reduce((a, p) => a + p.score, 0);
  assert.equal(total, 6, '1 point par manche (un seul trouve à chaque fois)');
  const v = g.viewFor('A');
  assert.ok(v.ranking.length === 3 && v.ranking[0].rank === 1);
  assert.ok(v.stats.some((s) => s.id === 'detective'));
  assert.equal(v.history.length, 6);
});

test('si personne ne trouve, le proposeur marque 1 point', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  openVoting(g);
  const owner = g.round.ownerId;
  const [x, y] = ['A', 'B', 'C'].filter((p) => p !== owner);
  g.vote(x, y);
  g.vote(y, x);
  g.tick(T);
  assert.equal(g.round.result.nobodyFound, true);
  assert.equal(g.player(owner).score, 1);
  assert.equal(g.player(x).score, 0);
});

test('plusieurs bons votes : 1 point chacun, rien pour le proposeur', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  openVoting(g);
  const owner = g.round.ownerId;
  for (const p of ['A', 'B', 'C'].filter((p) => p !== owner)) g.vote(p, owner);
  g.tick(T);
  assert.equal(g.player(owner).score, 0);
  assert.equal(g.players.filter((p) => p.score === 1).length, 2);
});

test('timer : la révélation survient à l\'échéance même sans vote', () => {
  const g = setup({ players: ['A', 'B'], tracks: 1, settings: { voteSeconds: 15 } });
  g.startGame();
  openVoting(g);
  const dl = g.round.deadline;
  assert.ok(dl >= T + 24000, 'au moins durée de l\'extrait + marge');
  g.tick(dl - 1);
  assert.equal(g.round.phase, RPHASE.VOTING);
  g.tick(dl);
  assert.equal(g.round.phase, RPHASE.REVEAL);
  assert.equal(g.round.result.nobodyFound, true);
});

test('vote refusé avant le début de l\'extrait', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  g.setTiming(0, 30, 20);
  g.beginPlay(T + 1500);
  const owner = g.round.ownerId;
  const voter = ['A', 'B', 'C'].find((p) => p !== owner);
  assert.equal(g.vote(voter, owner).code, 'early');
  T += 1500;
  assert.ok(g.vote(voter, owner).ok);
});

test('relecture limitée et prolongation du timer', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1, settings: { replayLimit: 1 } });
  g.startGame();
  openVoting(g);
  const before = g.round.deadline;
  assert.ok(g.requestReplay('A', T + 20000).ok);
  assert.ok(g.round.deadline > before);
  assert.equal(g.requestReplay('B', T + 21000).code, 'limit');
  assert.equal(g.viewFor('A').round.replaysLeft, 0);
});

test('déconnexion : un joueur absent ne bloque pas le vote ; reconnexion conserve le score', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  openVoting(g);
  const owner = g.round.ownerId;
  const [x, y] = ['A', 'B', 'C'].filter((p) => p !== owner);
  g.setConnected(y, false);
  g.vote(x, owner);
  assert.equal(g.votingComplete(), true);
  g.tick(T);
  assert.equal(g.player(x).score, 1);
  assert.ok(g.addPlayer(y, { name: 'zz' }).reconnect);
  assert.equal(g.player(y).connected, true);
  assert.equal(g.player(y).name, y, 'le pseudo ne change pas en cours de partie');
});

test('joueur qui quitte : ses morceaux sont sautés, la partie continue', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 2 });
  g.startGame();
  g.removePlayer('C');
  assert.equal(g.player('C').left, true);
  let rounds = 0;
  while (g.phase === PHASE.ROUND) {
    const r = g.round;
    assert.notEqual(r.ownerId, 'C');
    openVoting(g);
    g.tick(r.deadline);
    g.next();
    rounds++;
  }
  assert.ok(rounds <= 4 && rounds >= 1);
  assert.equal(g.phase, PHASE.END);
});

test('le proposeur de la manche en cours quitte : manche sautée', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  const owner = g.round.ownerId;
  const idx = g.round.index;
  g.removePlayer(owner);
  assert.ok(g.phase === PHASE.END || g.round.index > idx);
});

test('absence prolongée → joueur considéré parti', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  g.setConnected('B', false);
  T += 200_000;
  g.tick(T);
  assert.equal(g.player('B').left, true);
});

test('arrivée tardive = spectateur ; il ne vote pas', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  openVoting(g);
  const r = g.addPlayer('Z', { name: 'Zed' });
  assert.equal(r.spectator, true);
  assert.equal(g.vote('Z', 'A').code, 'unknown');
  assert.equal(g.viewFor('Z').me.spectator, true);
});

test('départ forcé : non-prêts exclus ; moins de 2 prêts refusé', () => {
  const g = new Game({ code: 'ABCD', now: clock.now, rng: lcg(3) });
  g.setSettings({ tracksPerPlayer: 1 });
  ['A', 'B', 'C'].forEach((p) => g.addPlayer(p, { name: p }));
  g.startDeposit();
  g.addTrack('A', mkTrack('fa1'));
  g.setReady('A', true);
  assert.equal(g.startGame().code, 'not-ready');
  assert.equal(g.startGame({ force: true }).code, 'players');
  g.addTrack('B', mkTrack('fb1'));
  g.setReady('B', true);
  assert.ok(g.startGame({ force: true }).ok);
  assert.equal(g.player('C').spectator, true);
  assert.equal(g.s.queue.length, 2);
});

test('mode partagé : pas de timer, révélation manuelle', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1, mode: MODE.SHARED });
  g.startGame();
  openVoting(g);
  assert.equal(g.round.deadline, null);
  const owner = g.round.ownerId;
  for (const p of ['A', 'B', 'C'].filter((p) => p !== owner)) g.vote(p, owner);
  g.tick(T + 999999);
  assert.equal(g.round.phase, RPHASE.REVEAL);
  assert.equal(g.round.revealUntil, null);
  g.tick(T + 9999999);
  assert.equal(g.round.phase, RPHASE.REVEAL, 'pas d\'avance auto en mode partagé');
});

test('rejouer : retour au salon, scores et morceaux remis à zéro', () => {
  const g = setup({ players: ['A', 'B'], tracks: 1 });
  g.startGame();
  while (g.phase === PHASE.ROUND) {
    openVoting(g);
    g.tick(g.round.deadline);
    g.next();
  }
  assert.equal(g.phase, PHASE.END);
  assert.ok(g.resetForReplay().ok);
  assert.equal(g.phase, PHASE.LOBBY);
  assert.ok(g.players.every((p) => p.score === 0 && !p.ready));
  assert.deepEqual(g.s.tracks.A, []);
});

test('sauvegarde / reprise de l\'hôte en pleine manche', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 1 });
  g.startGame();
  openVoting(g);
  g.vote('A', 'B');
  const json = g.serialize();
  const g2 = Game.restore(json, { now: clock.now });
  assert.equal(g2.phase, PHASE.ROUND);
  assert.equal(g2.round.phase, RPHASE.LOADING, 'la manche est rechargée');
  assert.deepEqual(g2.round.votes, {});
  assert.ok(g2.players.every((p) => !p.connected));
  g2.addPlayer('A', { name: 'A' });
  assert.equal(g2.player('A').connected, true);
});

test('fuite : la vue d\'un joueur ne contient jamais les morceaux des autres', () => {
  const g = setup({ players: ['A', 'B', 'C'], tracks: 2 });
  g.startGame();
  openVoting(g);
  const owner = g.round.ownerId;
  const spy = ['A', 'B', 'C'].find((p) => p !== owner);
  const json = JSON.stringify(g.viewFor(spy));
  for (const t of g.s.tracks[owner]) assert.equal(json.includes(t.key), false);
  assert.equal(JSON.stringify(g.viewFor(null)).includes('yt:'), false);
});

test('secret : pendant le vote, aucune vue ne permet de déduire le proposeur', () => {
  for (const mode of [MODE.REMOTE, MODE.LOCAL]) {
    const g = setup({ mode });
    g.startGame();
    openVoting(g);
    const owner = g.round.ownerId;
    const [v1, v2] = ['A', 'B', 'C'].filter((p) => p !== owner);
    assert.ok(g.vote(v1, v2).ok);
    for (const pid of [v1, v2, null]) {
      const r = g.viewFor(pid).round;
      assert.equal(r.ownerId, null);
      assert.equal(r.iAmOwner, false);
      assert.deepEqual([r.voted, r.expected], [[], []]);
    }
    assert.equal(g.viewFor(v1).round.myVote, v2); // chacun voit toujours son propre vote
    g.reveal();
    assert.deepEqual(g.viewFor(v2).round.voted, [v1]);
  }
});
