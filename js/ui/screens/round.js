import { MODE } from '../../core/game.js';
import { h, replaceChildren } from '../../util.js';
import { avatar, button, chip, confetti, PLATFORM_LABEL } from '../components.js';
import { sfx } from '../sfx.js';

const byId = (v, id) => v.players.find((p) => p.id === id);

export function createRound(app) {
  const session = app.session;
  const isHost = session.role === 'host';
  const shared = (session.mode ?? session.view?.mode) === MODE.SHARED;
  const isScreen = isHost && session.mode === MODE.LOCAL;

  let cur = null; // dernière vue
  let key = null; // `${index}:${phase}` — reconstruit le corps quand il change
  let sharedActive = null; // mode partagé : électeur qui tient le téléphone
  let voteButtons = new Map();
  let timerId = null;
  let lastTickSec = null;

  // ── structure fixe ──
  const counter = h('span', { class: 'round-counter' });
  const strip = h('div', { class: 'score-strip' });
  const body = h('div', { class: 'round-body' });
  const bar = h('div', { class: 'timer-bar' }, h('i', {}));
  const timeText = h('span', { class: 'timer-text' });
  const timerBox = h('div', { class: 'timer' }, bar, timeText);
  const hostTools = h('div', { class: 'row center host-tools' });

  const el = h(
    'div',
    { class: 'screen round' },
    h('header', { class: 'topbar' }, counter, button('Quitter', { kind: 'ghost', small: true, onClick: () => confirm('Quitter la partie ?') && app.leave() })),
    strip,
    timerBox,
    body,
    hostTools,
  );

  // ───────────────────────── construction par phase ─────────────────────────
  function buildLoading() {
    replaceChildren(body, h('div', { class: 'center loading' }, h('div', { class: 'spinner' }), h('p', {}, 'Préparation du morceau…'), h('p', { class: 'muted small' }, 'Chargement synchronisé chez tous les joueurs')));
  }

  function equalizer() {
    return h('div', { class: 'eq', 'aria-hidden': 'true' }, Array.from({ length: 9 }, (_, i) => h('i', { style: { animationDelay: `${i * 0.11}s` } })));
  }

  function replayButton(v) {
    const left = v.round.replaysLeft;
    const b = button(left > 0 ? `🔁 Rejouer l'extrait (${left})` : '🔁 Plus de relecture', { kind: 'ghost', small: true, disabled: left <= 0, onClick: () => {
      const r = session.requestReplay?.();
      if (r && r.ok === false) app.toast(r.error, 'warn');
    } });
    b.dataset.role = 'replay';
    return b;
  }

  function buildVoting(v) {
    voteButtons = new Map();
    const me = v.me;
    const r = v.round;
    const status = h('p', { class: 'status-line' });
    status.dataset.role = 'status';
    const votedRow = h('div', { class: 'voted-row' });
    votedRow.dataset.role = 'voted';
    const head = [equalizer(), h('h2', { class: 'ask' }, 'Qui a proposé ce morceau ?'), status];
    const area = h('div', { class: 'vote-area' });
    area.dataset.role = 'area';

    if (shared) {
      replaceChildren(body, head, area, votedRow, h('div', { class: 'row center' }, replayButton(v)));
    } else if (isScreen) {
      replaceChildren(body, head, h('p', { class: 'muted center' }, 'Votez depuis votre téléphone 📱'), area, votedRow, h('div', { class: 'row center' }, replayButton(v)));
    } else if (!me || me.spectator) {
      replaceChildren(body, head, h('p', { class: 'notice' }, '👀 Tu regardes cette partie en spectateur.'), votedRow);
    } else if (r.iAmOwner) {
      replaceChildren(body, head, h('div', { class: 'card owner-card center' }, h('div', { class: 'big-emoji' }, '😎'), h('h3', {}, 'C\'est TA musique !'), h('p', { class: 'muted' }, 'Garde ton poker face. Tu ne votes pas sur ce tour.')), votedRow, h('div', { class: 'row center' }, replayButton(v)));
    } else {
      const grid = h('div', { class: 'vote-grid' });
      for (const p of v.players.filter((p) => !p.spectator && !p.left && p.id !== me.id)) {
        const b = h('button', { type: 'button', class: 'vote-btn', style: { '--c': p.color }, onclick: () => castVote(p.id) }, avatar(p, 'lg'), h('span', {}, p.name));
        voteButtons.set(p.id, b);
        grid.append(b);
      }
      area.append(grid);
      replaceChildren(body, head, area, votedRow, h('div', { class: 'row center' }, replayButton(v)));
    }
  }

  function castVote(target, pid) {
    sfx.vote();
    const r = session.vote(target, pid);
    if (r && r.ok === false) app.toast(r.error, 'warn');
  }

  /** Mode partagé : un électeur à la fois, derrière un « rideau ». */
  function patchShared(v) {
    const area = body.querySelector('[data-role=area]');
    if (!area) return;
    const r = v.round;
    const pending = r.expected.filter((id) => !r.voted.includes(id));
    if (sharedActive && !pending.includes(sharedActive)) sharedActive = null;
    if (!pending.length) return replaceChildren(area, h('p', { class: 'muted center' }, 'Tout le monde a voté…'));
    if (!sharedActive) {
      const p = byId(v, pending[0]);
      return replaceChildren(area, h('div', { class: 'card center curtain' }, avatar(p, 'xl'), h('h3', {}, `Passe le téléphone à ${p.name}`), h('p', { class: 'muted' }, `${pending.length} vote${pending.length > 1 ? 's' : ''} restant${pending.length > 1 ? 's' : ''}`), button(`C'est moi (${p.name}), je vote`, { kind: 'primary', block: true, onClick: () => { sharedActive = p.id; patchShared(cur); } })));
    }
    const voter = byId(v, sharedActive);
    const grid = h('div', { class: 'vote-grid' });
    for (const p of v.players.filter((p) => !p.spectator && !p.left && p.id !== voter.id)) {
      const early = r.startAt && session.clock.now() < r.startAt;
      grid.append(h('button', { type: 'button', class: 'vote-btn', disabled: !!early, style: { '--c': p.color }, onclick: () => { const id = sharedActive; sharedActive = null; castVote(p.id, id); } }, avatar(p, 'lg'), h('span', {}, p.name)));
    }
    replaceChildren(area, h('p', { class: 'center' }, avatar(voter), ` ${voter.name}, c'est à toi :`), grid);
  }

  function patchVoting(v) {
    const r = v.round;
    // sélection du vote
    for (const [id, b] of voteButtons) {
      b.classList.toggle('sel', r.myVote === id);
    }
    // qui a déjà voté (sans révéler pour qui)
    const votedRow = body.querySelector('[data-role=voted]');
    if (votedRow) {
      const expected = r.expected.map((id) => byId(v, id)).filter(Boolean);
      replaceChildren(
        votedRow,
        expected.map((p) => h('span', { class: `voted-chip ${r.voted.includes(p.id) ? 'done' : ''}`, style: { '--c': p.color }, title: p.name }, avatar(p), r.voted.includes(p.id) ? h('b', {}, '✓') : h('b', { class: 'wait' }, '…'))),
      );
    }
    const rb = body.querySelector('[data-role=replay]');
    if (rb) {
      rb.disabled = r.replaysLeft <= 0;
      rb.textContent = r.replaysLeft > 0 ? `🔁 Rejouer l'extrait (${r.replaysLeft})` : '🔁 Plus de relecture';
    }
    if (shared) patchShared(v);
    // écran partagé (mode local) : grille d'état des joueurs
    const area = body.querySelector('[data-role=area]');
    if (isScreen && area) {
      replaceChildren(area, h('div', { class: 'screen-grid' }, r.expected.map((id) => byId(v, id)).filter(Boolean).map((p) => h('div', { class: `screen-player ${r.voted.includes(p.id) ? 'done' : ''}`, style: { '--c': p.color } }, avatar(p, 'xl'), h('b', {}, p.name), h('small', {}, r.voted.includes(p.id) ? 'a voté ✓' : 'réfléchit…')))));
    }
  }

  function buildReveal(v) {
    const r = v.round;
    const rv = r.reveal;
    const owner = byId(v, rv.ownerId);
    const meId = v.me?.id;
    const founders = rv.correct.map((id) => byId(v, id)).filter(Boolean);
    const card = h('div', { class: 'reveal-card pop' },
      rv.track.thumb ? h('img', { class: 'cover', src: rv.track.thumb, alt: '', referrerpolicy: 'no-referrer' }) : h('div', { class: 'cover ph' }, '🎵'),
      h('div', { class: 'reveal-meta' }, h('h2', {}, rv.track.title ?? 'Titre inconnu'), h('p', { class: 'muted' }, `${rv.track.author || '—'} · ${PLATFORM_LABEL[rv.track.platform] ?? ''}`)));
    const who = h('div', { class: 'who' }, avatar(owner, 'xl'), h('div', {}, h('small', { class: 'muted' }, 'Proposé par'), h('h3', {}, owner?.name ?? '?'), meId === rv.ownerId ? chip('c\'était toi !', 'ok') : null));
    const result = rv.nobodyFound
      ? h('div', { class: 'result bad' }, h('b', {}, '😈 Personne n\'a trouvé !'), h('span', {}, `${owner?.name} gagne 1 point`))
      : h('div', { class: 'result good' }, h('b', {}, `🎉 ${founders.length} bonne${founders.length > 1 ? 's' : ''} réponse${founders.length > 1 ? 's' : ''} !`), h('span', {}, founders.map((p) => `${p.emoji} ${p.name} +1`).join('  ·  ')));
    const votes = h('ul', { class: 'votes' }, rv.voters.map((id) => byId(v, id)).filter(Boolean).map((p) => {
      const t = byId(v, rv.votes[p.id]);
      const good = rv.votes[p.id] === rv.ownerId;
      return h('li', { class: good ? 'good' : t ? 'bad' : 'none' }, avatar(p), h('span', {}, p.name), h('span', { class: 'arrow' }, '→'), t ? h('span', {}, `${t.emoji} ${t.name}`) : h('em', {}, 'pas voté'), h('b', {}, good ? '✓' : t ? '✗' : '–'));
    }));
    const last = r.index + 1 >= r.total;
    const next = isHost
      ? button(last ? 'Voir le classement 🏆' : 'Manche suivante ▶', { kind: 'primary', block: true, onClick: () => session.nextRound() })
      : h('p', { class: 'muted center' }, last ? 'Le classement arrive…' : 'Manche suivante bientôt…');
    replaceChildren(body, card, who, result, votes, next);
    const good = (meId && rv.correct.includes(meId)) || (!meId && !rv.nobodyFound) || (meId === rv.ownerId && rv.nobodyFound);
    if (good) confetti(el);
  }

  // ───────────────────────── minuteur ─────────────────────────
  function tickTimer() {
    const v = cur;
    if (!v?.round) return;
    const r = v.round;
    const now = session.clock.now();
    const fill = bar.firstChild;
    let remaining = null;
    let total = null;
    let label = '';
    if (r.phase === 'voting') {
      const status = body.querySelector('[data-role=status]');
      const into = r.startAt ? (now - r.startAt) / 1000 : 0;
      for (const b of body.querySelectorAll('.vote-btn')) b.disabled = into < 0; // vote ouvert dès que l'extrait démarre
      if (status && r.startAt) {
        status.textContent = into < 0 ? '🎧 L\'extrait démarre…' : into < (r.dur ?? 20) ? '🎵 Extrait en cours…' : '🤔 Extrait terminé — à toi de jouer !';
      }
      if (r.deadline) {
        remaining = (r.deadline - now) / 1000;
        total = Math.max(v.settings.voteSeconds, (r.dur ?? 0) + 5);
        label = `${Math.max(0, Math.ceil(remaining))} s`;
      } else label = '';
    } else if (r.phase === 'reveal' && r.revealUntil) {
      remaining = (r.revealUntil - now) / 1000;
      total = v.settings.revealSeconds;
      label = `Suite dans ${Math.max(0, Math.ceil(remaining))} s`;
    }
    timerBox.classList.toggle('hidden', remaining == null);
    if (remaining != null) {
      fill.style.width = `${Math.max(0, Math.min(100, (remaining / total) * 100))}%`;
      timerBox.classList.toggle('urgent', r.phase === 'voting' && remaining <= 5);
      timeText.textContent = label;
      const sec = Math.ceil(remaining);
      if (r.phase === 'voting' && remaining <= 5 && remaining > 0 && sec !== lastTickSec && !r.iAmOwner) sfx.tick();
      lastTickSec = sec;
    }
  }

  function update(v) {
    cur = v;
    const r = v.round;
    if (!r) return;
    counter.textContent = `Manche ${r.index + 1} / ${r.total}`;
    // scores
    const rank = v.ranking ?? [];
    replaceChildren(
      strip,
      rank.map((e) => byId(v, e.id)).filter(Boolean).map((p, i) => h('span', { class: `score-pill ${p.id === v.me?.id ? 'me' : ''}`, style: { '--c': p.color } }, avatar(p), h('b', {}, p.score), p.connected || p.left ? null : h('i', { class: 'dot off', title: 'déconnecté' }))),
    );

    const k = `${r.index}:${r.phase}`;
    if (k !== key) {
      key = k;
      sharedActive = null;
      if (r.phase === 'loading') buildLoading();
      else if (r.phase === 'voting') buildVoting(v);
      else buildReveal(v);
    }
    if (r.phase === 'voting') patchVoting(v);

    // outils hôte
    replaceChildren(
      hostTools,
      isHost && r.phase === 'voting' ? button('⏭ Révéler maintenant', { kind: 'ghost', small: true, onClick: () => session.revealNow() }) : null,
    );

    // joueurs absents : bandeau d'info pour l'hôte
    tickTimer();
  }

  timerId = setInterval(tickTimer, 200);
  return { el, update, destroy: () => clearInterval(timerId) };
}
