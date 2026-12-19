import { CONFIG } from '../../config.js';
import { MODE } from '../../core/game.js';
import { h, replaceChildren } from '../../util.js';
import { avatar, button, chip, copyText, qrSvg, playerRow, sectionTitle, emojiPicker, colorPicker } from '../components.js';

const SETTINGS = [
  { key: 'tracksPerPlayer', label: 'Morceaux par joueur', options: Array.from({ length: 10 }, (_, i) => [i + 1, `${i + 1}`]) },
  { key: 'clipSeconds', label: 'Durée de l\'extrait', options: CONFIG.LIMITS.clipSeconds.map((n) => [n, `${n} s`]) },
  { key: 'voteSeconds', label: 'Temps pour voter', options: CONFIG.LIMITS.voteSeconds.map((n) => [n, `${n} s`]) },
  { key: 'replayLimit', label: 'Relectures par manche', options: CONFIG.LIMITS.replayLimit.map((n) => [n, n === 0 ? 'Aucune' : `${n}`]) },
  { key: 'revealSeconds', label: 'Révélation', options: CONFIG.LIMITS.revealSeconds.map((n) => [n, n === 0 ? 'Manuelle' : `${n} s`]) },
];

export function createLobby(app) {
  const session = app.session;
  const isHost = session.role === 'host';
  const shared = session.mode === MODE.SHARED || session.view?.mode === MODE.SHARED;
  const profile = { ...app.profile };

  const playersUl = h('ul', { class: 'plist' });
  const count = h('span', { class: 'muted' });
  const startBtn = button('Passer au dépôt des morceaux →', { kind: 'primary', block: true, onClick: () => {
    const r = session.startDeposit();
    if (!r.ok) app.toast(r.error, 'warn');
  } });
  const waitMsg = h('p', { class: 'muted center' }, 'En attente de l\'hôte pour lancer la partie…');

  // ── invitation ──
  let inviteBlock = null;
  if (session.mode !== MODE.SHARED && session.joinUrl) {
    const url = session.joinUrl;
    inviteBlock = h(
      'section',
      { class: 'card invite' },
      h('div', { class: 'code-label' }, 'Code de la salle'),
      h('div', { class: 'room-code', onclick: () => copyText(session.code).then(() => app.toast('Code copié ✔')) }, session.code),
      h('div', { class: 'row center' },
        button('📋 Copier le lien', { small: true, onClick: async () => app.toast((await copyText(url)) ? 'Lien copié ✔' : 'Copie impossible', 'info') }),
        navigator.share ? button('📤 Partager', { small: true, onClick: () => navigator.share({ title: 'Blind Test Social', text: `Rejoins ma salle de blind test : ${session.code}`, url }).catch(() => {}) }) : null),
      h('details', { class: 'qr-details', open: isHost && session.mode === MODE.LOCAL }, h('summary', {}, 'QR code'), qrSvg(url)),
      h('p', { class: 'muted small center' }, url.replace(/^https?:\/\//, '')),
    );
  }

  // ── profil (joueurs distants) ──
  let profileBlock = null;
  let nameInput = null;
  if (!shared && session.myPid) {
    nameInput = h('input', { class: 'input', maxlength: CONFIG.LIMITS.nameLength, value: profile.name, 'aria-label': 'Pseudo' });
    const push = () => {
      const p = { name: nameInput.value.trim() || 'Joueur', emoji: profile.emoji, color: profile.color };
      app.saveProfile(p);
      session.setProfile(p);
    };
    nameInput.addEventListener('change', push);
    profileBlock = h('details', { class: 'card' }, h('summary', {}, 'Modifier mon profil'), nameInput,
      emojiPicker(CONFIG.AVATARS, profile.emoji, (e) => { profile.emoji = e; push(); }),
      colorPicker(CONFIG.COLORS, profile.color, (c) => { profile.color = c; push(); }));
  }

  // ── ajout de joueurs locaux (mode partagé) ──
  let localAdd = null;
  if (shared) {
    const nm = h('input', { class: 'input', placeholder: 'Prénom du joueur', maxlength: CONFIG.LIMITS.nameLength, 'aria-label': 'Prénom' });
    let emoji = CONFIG.AVATARS[0];
    let color = CONFIG.COLORS[0];
    let i = 0;
    const add = () => {
      if (!nm.value.trim()) return nm.focus();
      const r = session.addLocalPlayer({ name: nm.value.trim(), emoji, color });
      if (!r.ok) return app.toast(r.error, 'warn');
      nm.value = '';
      i++;
      emoji = CONFIG.AVATARS[i % CONFIG.AVATARS.length];
      color = CONFIG.COLORS[i % CONFIG.COLORS.length];
      nm.focus();
    };
    nm.addEventListener('keydown', (e) => e.key === 'Enter' && add());
    localAdd = h('section', { class: 'card' }, h('h3', {}, 'Ajouter un joueur'), h('div', { class: 'join-row' }, nm, button('Ajouter', { onClick: add })),
      h('p', { class: 'muted small' }, 'Chacun reçoit un avatar automatique. Il faut au moins 2 joueurs.'));
  }

  // ── réglages ──
  const selects = {};
  const settingsBox = h('section', { class: 'card' }, h('h3', {}, 'Réglages'));
  const summary = h('div', { class: 'chips' });
  if (isHost) {
    for (const s of SETTINGS) {
      const sel = h('select', { class: 'input select', 'aria-label': s.label, onchange: () => session.setSettings({ [s.key]: Number(sel.value) }) },
        s.options.map(([v, l]) => h('option', { value: v }, l)));
      selects[s.key] = sel;
      settingsBox.append(h('label', { class: 'field' }, h('span', {}, s.label), sel));
    }
  } else settingsBox.append(summary);

  const el = h(
    'div',
    { class: 'screen lobby' },
    h('header', { class: 'topbar' }, h('h2', {}, 'Salon'), button('Quitter', { kind: 'ghost', small: true, onClick: () => confirm('Quitter la salle ?') && app.leave() })),
    inviteBlock,
    h('section', { class: 'card' }, sectionTitle('Joueurs', count), playersUl),
    localAdd,
    profileBlock,
    settingsBox,
    isHost ? startBtn : waitMsg,
  );

  function update(v) {
    const list = v.players.filter((p) => !p.left);
    count.textContent = `${list.length}/${CONFIG.LIMITS.maxPlayers}`;
    replaceChildren(
      playersUl,
      list.map((p) =>
        playerRow(p, {
          you: p.id === v.me?.id,
          onKick: isHost && p.id !== v.hostId && (shared || p.id !== v.me?.id) ? () => confirm(`Retirer ${p.name} ?`) && session.kick(p.id) : null,
        }),
      ),
    );
    if (isHost) {
      for (const s of SETTINGS) if (document.activeElement !== selects[s.key]) selects[s.key].value = String(v.settings[s.key]);
      const n = list.filter((p) => !p.spectator).length;
      startBtn.disabled = n < 2;
      startBtn.textContent = n < 2 ? 'Il faut au moins 2 joueurs' : 'Passer au dépôt des morceaux →';
    } else {
      const st = v.settings;
      replaceChildren(summary, chip(`${st.tracksPerPlayer} morceaux / joueur`), chip(`extrait ${st.clipSeconds} s`), chip(`vote ${st.voteSeconds} s`), chip(st.replayLimit ? `${st.replayLimit} relecture(s)` : 'sans relecture'));
    }
    if (nameInput && document.activeElement !== nameInput) {
      const me = v.players.find((p) => p.id === v.me?.id);
      if (me) nameInput.value = me.name;
    }
  }

  return { el, update, destroy() {} };
}
