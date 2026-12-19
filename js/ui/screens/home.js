import { CONFIG } from '../../config.js';
import { MODE } from '../../core/game.js';
import { h, replaceChildren } from '../../util.js';
import { button, emojiPicker, colorPicker } from '../components.js';
import { HostSession } from '../../net/host-session.js';

const MODES = [
  { id: MODE.REMOTE, icon: '🌐', title: 'À distance', desc: 'Chacun sur son appareil, chacun entend la musique chez soi, synchronisée.' },
  { id: MODE.LOCAL, icon: '📺', title: 'Même pièce', desc: 'Un écran (TV/PC) joue le son, tout le monde vote depuis son téléphone.' },
  { id: MODE.SHARED, icon: '📱', title: 'Un seul appareil', desc: 'On se passe le téléphone pour déposer ses morceaux et voter.' },
];

function readJoinCode() {
  const m = location.hash.match(/#\/join\/([A-Za-z]{4})/);
  return m ? m[1].toUpperCase() : '';
}

export function createHome(app) {
  const profile = app.profile;
  let mode = MODE.REMOTE;
  let busy = false;

  const err = h('p', { class: 'form-error hidden', role: 'alert' });
  const showErr = (m) => {
    err.textContent = m ?? '';
    err.classList.toggle('hidden', !m);
  };

  // ── profil ──
  const name = h('input', { class: 'input', placeholder: 'Ton pseudo', maxlength: CONFIG.LIMITS.nameLength, autocomplete: 'nickname', value: profile.name, 'aria-label': 'Pseudo' });
  const save = () => app.saveProfile({ name: name.value.trim(), emoji: profile.emoji, color: profile.color });
  name.addEventListener('input', save);
  const profileCard = h(
    'section',
    { class: 'card' },
    h('h3', {}, 'Ton profil'),
    name,
    emojiPicker(CONFIG.AVATARS, profile.emoji, (e) => { profile.emoji = e; save(); }),
    colorPicker(CONFIG.COLORS, profile.color, (c) => { profile.color = c; save(); }),
  );
  const getProfile = () => ({ name: name.value.trim(), emoji: profile.emoji, color: profile.color });
  const needName = () => {
    if (getProfile().name) return true;
    showErr('Choisis d\'abord un pseudo 🙂');
    name.focus();
    return false;
  };

  // ── création ──
  const modeCards = h('div', { class: 'mode-list' });
  const drawModes = () =>
    replaceChildren(
      modeCards,
      MODES.map((m) =>
        h(
          'button',
          { type: 'button', class: `mode-card ${m.id === mode ? 'sel' : ''}`, onclick: () => { mode = m.id; drawModes(); } },
          h('span', { class: 'mode-icon' }, m.icon),
          h('span', {}, h('b', {}, m.title), h('small', {}, m.desc)),
        ),
      ),
    );
  const createBtn = button('Créer la salle', {
    kind: 'primary',
    block: true,
    onClick: async () => {
      if (busy) return;
      showErr('');
      if (mode === MODE.REMOTE && !needName()) return;
      busy = true;
      createBtn.disabled = true;
      createBtn.textContent = 'Création…';
      try {
        await app.createRoom(mode, getProfile());
      } catch (e) {
        showErr(e.message || 'Impossible de créer la salle.');
      } finally {
        busy = false;
        createBtn.disabled = false;
        createBtn.textContent = 'Créer la salle';
      }
    },
  });

  // ── rejoindre ──
  const codeInput = h('input', {
    class: 'input code-input',
    placeholder: 'ABCD',
    maxlength: 4,
    inputmode: 'text',
    autocapitalize: 'characters',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': 'Code de la salle',
    value: readJoinCode(),
  });
  codeInput.addEventListener('input', () => (codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z]/g, '')));
  const joinBtn = button('Rejoindre', {
    kind: 'primary',
    block: true,
    onClick: async () => {
      if (busy) return;
      showErr('');
      const code = codeInput.value.trim().toUpperCase();
      if (code.length !== 4) return showErr('Le code de la salle comporte 4 lettres.');
      if (!needName()) return;
      busy = true;
      joinBtn.disabled = true;
      joinBtn.textContent = 'Connexion…';
      try {
        await app.joinRoom(code, getProfile());
      } catch (e) {
        showErr(e.message);
      } finally {
        busy = false;
        joinBtn.disabled = false;
        joinBtn.textContent = 'Rejoindre';
      }
    },
  });

  // ── reprises ──
  const resumeBox = h('div', {});
  const drawResume = () => {
    const blocks = [];
    try {
      const host = JSON.parse(localStorage.getItem(CONFIG.STORAGE.hostSave) ?? 'null');
      if (host && Date.now() - host.savedAt < 3 * 3600_000) {
        const g = JSON.parse(host.game).s;
        if (g.phase !== 'end') {
          blocks.push(
            h(
              'section',
              { class: 'card accent' },
              h('h3', {}, `Reprendre ta salle ${g.code} ?`),
              h('p', { class: 'muted' }, 'Tu as quitté la page en cours de partie. Les joueurs se reconnecteront automatiquement.'),
              h('div', { class: 'row' }, button('Reprendre', { kind: 'primary', onClick: async () => { try { await app.resumeHost(host); } catch (e) { showErr(e.message); } } }), button('Abandonner', { kind: 'ghost', onClick: () => { HostSession.clearSave(); drawResume(); } })),
            ),
          );
        }
      }
      const cl = JSON.parse(localStorage.getItem(CONFIG.STORAGE.clientSession) ?? 'null');
      if (cl && Date.now() - cl.at < 3 * 3600_000 && (!readJoinCode() || readJoinCode() === cl.code)) {
        blocks.push(
          h(
            'section',
            { class: 'card accent' },
            h('h3', {}, `Revenir dans la salle ${cl.code} ?`),
            h('div', { class: 'row' },
              button('Revenir', { kind: 'primary', onClick: async () => { app.adoptPid(cl.pid); try { await app.joinRoom(cl.code, getProfile(), cl.pid); } catch (e) { showErr(e.message); } } }),
              button('Non merci', { kind: 'ghost', onClick: () => { localStorage.removeItem(CONFIG.STORAGE.clientSession); drawResume(); } })),
          ),
        );
      }
    } catch {
      /* sauvegarde illisible */
    }
    replaceChildren(resumeBox, blocks);
  };

  const invited = readJoinCode();
  const createSection = h('section', { class: 'card' }, h('h3', {}, 'Créer une salle'), modeCards, createBtn);
  const joinSection = h('section', { class: `card ${invited ? 'accent' : ''}` }, h('h3', {}, invited ? `Tu es invité·e dans la salle ${invited} 🎉` : 'Rejoindre une salle'), h('div', { class: 'join-row' }, codeInput, joinBtn));

  const el = h(
    'div',
    { class: 'screen home' },
    h('header', { class: 'hero' }, h('div', { class: 'logo' }, '🎧'), h('h1', {}, 'Blind Test Social'), h('p', {}, 'Chacun propose des musiques. Devine qui a proposé quoi !')),
    resumeBox,
    invited ? [profileCard, joinSection, h('details', { class: 'card' }, h('summary', {}, 'Ou créer ma propre salle'), createSection)] : [profileCard, createSection, joinSection],
    err,
    h('footer', { class: 'foot' }, 'Sources acceptées : YouTube · SoundCloud'),
  );
  drawModes();
  drawResume();
  if (invited) setTimeout(() => (name.value ? joinBtn.focus() : name.focus()), 50);

  return { el, update() {}, destroy() {} };
}
