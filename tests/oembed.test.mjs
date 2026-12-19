import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrack, MetaError } from '../js/audio/oembed.js';

const ID = 'dQw4w9WgXcQ';
const json = (status, body) => ({ status, json: async () => body });
const realFetch = globalThis.fetch;
const withFetch = (fn) => (globalThis.fetch = async (url, opts) => fn(String(url), opts));
test.afterEach(() => (globalThis.fetch = realFetch));

test('YouTube : oEmbed OK → titre, auteur, miniature, clé stable', async () => {
  withFetch((u) => {
    assert.match(u, /^https:\/\/www\.youtube\.com\/oembed\?/);
    return json(200, { title: 'Never Gonna', author_name: 'Rick' });
  });
  const t = await resolveTrack(`https://youtu.be/${ID}?t=30&list=PL1`);
  assert.equal(t.key, `yt:${ID}`);
  assert.equal(t.url, `https://www.youtube.com/watch?v=${ID}`);
  assert.equal(t.title, 'Never Gonna');
  assert.equal(t.author, 'Rick');
  assert.match(t.thumb, /i\.ytimg\.com/);
  assert.equal(t.unverified, false);
});

test('YouTube : 401 = intégration désactivée, 404 = vidéo supprimée/privée', async () => {
  withFetch(() => json(401, null));
  await assert.rejects(resolveTrack(`https://youtu.be/${ID}`), (e) => e instanceof MetaError && e.code === 'not-embeddable');
  withFetch(() => json(404, null));
  await assert.rejects(resolveTrack(`https://youtu.be/${ID}`), (e) => e.code === 'unavailable');
});

test('YouTube : réseau/CORS bloqué → relais noembed, puis « non vérifiée »', async () => {
  withFetch((u) => {
    if (u.includes('youtube.com/oembed')) throw new TypeError('Failed to fetch');
    return json(200, { title: 'Via relais', author_name: 'X' });
  });
  assert.equal((await resolveTrack(`https://youtu.be/${ID}`)).title, 'Via relais');
  withFetch(() => {
    throw new TypeError('offline');
  });
  const t = await resolveTrack(`https://youtu.be/${ID}`);
  assert.equal(t.unverified, true);
  assert.equal(t.key, `yt:${ID}`);
});

test('SoundCloud : clé = ID de piste (dédoublonnage entre formes de liens), titre nettoyé', async () => {
  const html = '<iframe src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F987654&color=%23ff5500"></iframe>';
  withFetch((u) => {
    assert.match(u, /^https:\/\/soundcloud\.com\/oembed\?/);
    return json(200, { title: 'Mon Titre by Moi', author_name: 'Moi', thumbnail_url: 'https://i1.sndcdn.com/a.jpg', html });
  });
  const a = await resolveTrack('https://soundcloud.com/moi/mon-titre?si=abc');
  const b = await resolveTrack('https://on.soundcloud.com/AbCd12');
  assert.equal(a.key, 'sc:987654');
  assert.equal(b.key, 'sc:987654', 'le lien court se résout vers la même clé');
  assert.equal(a.url, 'https://api.soundcloud.com/tracks/987654');
  assert.equal(a.title, 'Mon Titre');
  assert.equal(a.author, 'Moi');
});

test('SoundCloud : playlist, introuvable, lien court non résolvable', async () => {
  withFetch(() => json(200, { title: 'Album', author_name: 'A', html: 'url=https%3A%2F%2Fapi.soundcloud.com%2Fplaylists%2F55' }));
  await assert.rejects(resolveTrack('https://soundcloud.com/a/b'), (e) => e.code === 'playlist');
  withFetch(() => json(404, null));
  await assert.rejects(resolveTrack('https://soundcloud.com/a/b'), (e) => e.code === 'unavailable');
  withFetch(() => {
    throw new TypeError('offline');
  });
  await assert.rejects(resolveTrack('https://on.soundcloud.com/AbCd12'), (e) => e.code === 'network');
  const t = await resolveTrack('https://soundcloud.com/a/b'); // lien complet : accepté non vérifié
  assert.equal(t.unverified, true);
});

test('Source non autorisée : aucun appel réseau', async () => {
  let called = false;
  withFetch(() => {
    called = true;
    return json(200, {});
  });
  await assert.rejects(resolveTrack('https://open.spotify.com/track/abc'), (e) => e.code === 'unsupported' && /YouTube/.test(e.message));
  assert.equal(called, false);
});
