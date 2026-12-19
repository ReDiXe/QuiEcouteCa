import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMusicUrl, soundcloudIdFromOembedHtml, cleanSoundcloudTitle } from '../js/core/parse.js';
import { pickClip, clampStart } from '../js/core/timing.js';
import { ClockSync } from '../js/core/clock.js';
import { validateClientMessage, sanitizeTrack, sanitizeProfile } from '../js/core/protocol.js';

const ID = 'dQw4w9WgXcQ';

test('YouTube : formats variés → même ID', () => {
  const urls = [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&t=43s&list=PLabc&index=2`,
    `https://m.youtube.com/watch?v=${ID}&feature=share`,
    `https://music.youtube.com/watch?v=${ID}&si=abcdef`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?t=12&si=xyz`,
    `youtu.be/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `  https://www.youtube.com/watch?v=${ID}  `,
    `regarde ça https://youtu.be/${ID} trop bien`,
  ];
  for (const u of urls) {
    const r = parseMusicUrl(u);
    assert.equal(r.ok, true, u);
    assert.equal(r.platform, 'youtube', u);
    assert.equal(r.id, ID, u);
    assert.equal(r.key, `yt:${ID}`);
    assert.equal(r.url, `https://www.youtube.com/watch?v=${ID}`);
  }
});

test('YouTube : refus propres', () => {
  assert.equal(parseMusicUrl('https://www.youtube.com/playlist?list=PL123').code, 'playlist');
  assert.equal(parseMusicUrl('https://www.youtube.com/watch?v=court').ok, false);
  assert.equal(parseMusicUrl('https://www.youtube.com/@chaine').ok, false);
  assert.equal(parseMusicUrl('').ok, false);
  assert.equal(parseMusicUrl('pas un lien').ok, false);
  assert.equal(parseMusicUrl('javascript:alert(1)').ok, false);
});

test('SoundCloud : liens classiques, courts, privés', () => {
  let r = parseMusicUrl('https://soundcloud.com/Artiste/Mon-Titre?si=abc&utm_source=clipboard');
  assert.deepEqual([r.ok, r.platform, r.url, r.key], [true, 'soundcloud', 'https://soundcloud.com/Artiste/Mon-Titre', 'sc:artiste/mon-titre']);
  r = parseMusicUrl('https://m.soundcloud.com/artiste/titre');
  assert.equal(r.ok, true);
  r = parseMusicUrl('https://on.soundcloud.com/AbC123');
  assert.equal(r.ok, true);
  assert.equal(r.needsResolve, true);
  r = parseMusicUrl('https://soundcloud.com/artiste/titre/s-SeCrEt12');
  assert.equal(r.ok, true);
  assert.equal(r.url, 'https://soundcloud.com/artiste/titre/s-SeCrEt12');
});

test('SoundCloud : refus (profil, playlist, pages)', () => {
  assert.equal(parseMusicUrl('https://soundcloud.com/artiste').ok, false);
  assert.equal(parseMusicUrl('https://soundcloud.com/artiste/sets/album').code, 'playlist');
  assert.equal(parseMusicUrl('https://soundcloud.com/artiste/likes').ok, false);
  assert.equal(parseMusicUrl('https://soundcloud.com/discover/sets/x').ok, false);
});

test('Autres sources : refus poli avec liste des sources acceptées', () => {
  for (const u of ['https://open.spotify.com/track/123', 'https://www.deezer.com/fr/track/1', 'https://example.org/a.mp3']) {
    const r = parseMusicUrl(u);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'unsupported');
    assert.match(r.error, /YouTube/);
    assert.match(r.error, /SoundCloud/);
  }
  assert.match(parseMusicUrl('https://open.spotify.com/track/123').error, /Spotify/);
});

test('oEmbed SoundCloud : ID de piste et titre', () => {
  const html = '<iframe src="https://w.soundcloud.com/player/?visual=true&url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1234567&show_artwork=true"></iframe>';
  assert.deepEqual(soundcloudIdFromOembedHtml(html), { kind: 'tracks', id: '1234567' });
  assert.deepEqual(soundcloudIdFromOembedHtml(html.replace('tracks', 'playlists')), { kind: 'playlists', id: '1234567' });
  assert.equal(soundcloudIdFromOembedHtml('<p>rien</p>'), null);
  assert.equal(cleanSoundcloudTitle('Mon Titre by Moi', 'Moi'), 'Mon Titre');
  assert.equal(cleanSoundcloudTitle('Autre', 'Moi'), 'Autre');
});

test('pickClip : fenêtre normale, évite début/fin', () => {
  for (let i = 0; i < 500; i++) {
    const { start, dur } = pickClip(240, 20);
    assert.ok(start >= 10 && start + dur <= 240 - 8, `start=${start}`);
    assert.equal(dur, 20);
  }
});

test('pickClip : morceaux courts et durée inconnue', () => {
  for (let i = 0; i < 300; i++) {
    const { start, dur } = pickClip(40, 30);
    assert.ok(start >= 0 && start + dur <= 40, `court: ${start}+${dur}`);
  }
  assert.deepEqual(pickClip(15, 30), { start: 0, dur: 15 });
  const u = pickClip(0, 20);
  assert.ok(u.start >= 10 && u.start < 60);
  assert.equal(pickClip(NaN, 10).dur, 10);
});

test('clampStart : recalage identique pour tous', () => {
  assert.equal(clampStart(100, 20, 300), 100);
  assert.equal(clampStart(290, 20, 300), 279);
  assert.equal(clampStart(50, 20, 0), 50);
});

test('ClockSync : retrouve l\'offset malgré le jitter', () => {
  const c = new ClockSync();
  const trueOffset = 1500; // l'hôte est 1,5 s en avance
  const rtts = [80, 400, 60, 90, 300, 70];
  let t = 1_000_000;
  for (const rtt of rtts) {
    const t0 = t;
    const th = t0 + rtt / 2 + trueOffset;
    c.addSample(t0, th, t0 + rtt);
    t += 1000;
  }
  assert.ok(Math.abs(c.offset - trueOffset) < 40, `offset=${c.offset}`);
  assert.equal(c.toLocal(c.now(5000)), 5000);
});

test('protocole : validation et assainissement', () => {
  assert.equal(validateClientMessage({ t: 'inconnu' }), null);
  assert.equal(validateClientMessage(null), null);
  assert.equal(validateClientMessage({ t: 'hello', pid: 'x' }), null);
  const m = validateClientMessage({ t: 'hello', pid: 'abcdef123', profile: { name: '  <b>Zoé</b>  très très long pseudo', emoji: '🦊', color: 'rouge' } });
  assert.equal(m.profile.name.includes('<'), false);
  assert.ok(m.profile.name.length <= 14);
  assert.equal(m.profile.color, '#a29bfe');
  assert.equal(validateClientMessage({ t: 'vote', target: 'abc' }).target, 'abc');

  const good = { platform: 'youtube', url: `https://www.youtube.com/watch?v=${ID}`, key: `yt:${ID}`, title: 'Titre <script>', author: 'A', thumb: 'https://i.ytimg.com/vi/x/hq.jpg' };
  const t = sanitizeTrack(good);
  assert.ok(t);
  assert.equal(t.title.includes('<'), false);
  assert.equal(sanitizeTrack({ ...good, url: 'https://evil.example/x' }), null);
  assert.equal(sanitizeTrack({ ...good, platform: 'spotify' }), null);
  assert.equal(sanitizeTrack({ ...good, key: 'sc:x/y' }), null);
  assert.ok(sanitizeTrack({ platform: 'soundcloud', url: 'https://api.soundcloud.com/tracks/123', key: 'sc:123', title: 't' }));
  assert.equal(sanitizeProfile({ name: '' }).name, 'Joueur');
});
