import { h, replaceChildren } from '../../util.js';
import { avatar, button, chip, confetti, PLATFORM_LABEL } from '../components.js';

const STAT_INFO = {
  detective: { icon: '🕵️', title: 'Meilleur détective', desc: (s) => `${s.value} bonne${s.value > 1 ? 's' : ''} réponse${s.value > 1 ? 's' : ''}` },
  inscrutable: { icon: '🥷', title: 'Le plus insondable', desc: (s) => `seulement ${s.value} % de ses morceaux identifiés` },
  open: { icon: '📖', title: 'Livre ouvert', desc: (s) => `${s.value} % de ses morceaux identifiés` },
  fast: { icon: '⚡', title: 'Le plus rapide', desc: (s) => `${s.value} s en moyenne pour trouver` },
  lost: { icon: '🧭', title: 'Le plus perdu', desc: (s) => `${s.value} mauvaise${s.value > 1 ? 's' : ''} piste${s.value > 1 ? 's' : ''}` },
  ghost: { icon: '👻', title: 'Fantôme', desc: (s) => `${s.value} morceau${s.value > 1 ? 'x' : ''} que personne n'a trouvé${s.value > 1 ? 's' : ''}` },
};

export function createEnd(app) {
  const session = app.session;
  const isHost = session.role === 'host';
  const podium = h('div', { class: 'podium' });
  const rest = h('ul', { class: 'plist' });
  const stats = h('div', { class: 'stats' });
  const history = h('ul', { class: 'history' });
  const actions = h('div', { class: 'stack' });
  let celebrated = false;

  const el = h(
    'div',
    { class: 'screen end' },
    h('header', { class: 'hero small' }, h('h1', {}, '🏆 Classement final')),
    podium,
    rest,
    h('section', { class: 'card' }, h('h3', {}, 'Stats rigolotes'), stats),
    h('details', { class: 'card' }, h('summary', {}, 'Tous les morceaux'), history),
    actions,
  );

  function update(v) {
    const by = (id) => v.players.find((p) => p.id === id);
    const rk = (v.ranking ?? []).filter((e) => by(e.id));
    // podium : ordre visuel 2 – 1 – 3 (on garde 3 marches maximum, ex æquo compris)
    const top = rk.filter((e) => e.rank <= 3).slice(0, 3);
    const slots = [top[1], top[0], top[2]].filter(Boolean);
    replaceChildren(
      podium,
      slots.map((e) => {
        const p = by(e.id);
        return h('div', { class: `step r${e.rank}` }, h('div', { class: 'medal' }, ['🥇', '🥈', '🥉'][e.rank - 1] ?? '🏅'), avatar(p, 'xl'), h('b', {}, p.name), h('span', { class: 'pts' }, `${e.score} pt${e.score > 1 ? 's' : ''}`), h('div', { class: 'block' }, e.rank));
      }),
    );
    replaceChildren(
      rest,
      rk.filter((e) => !slots.some((s) => s.id === e.id)).map((e) => {
        const p = by(e.id);
        return h('li', { class: 'prow' }, h('b', { class: 'rank' }, `${e.rank}.`), avatar(p), h('span', { class: 'pname' }, p.name, p.id === v.me?.id ? h('em', {}, ' (toi)') : ''), h('b', { class: 'pscore' }, e.score));
      }),
    );
    replaceChildren(
      stats,
      (v.stats ?? []).map((s) => {
        const info = STAT_INFO[s.id];
        const p = by(s.pid);
        if (!info || !p) return null;
        return h('div', { class: 'stat' }, h('div', { class: 'stat-icon' }, info.icon), h('div', {}, h('small', { class: 'muted' }, info.title), h('b', {}, `${p.emoji} ${p.name}`), h('small', {}, info.desc(s))));
      }),
    );
    replaceChildren(
      history,
      (v.history ?? []).map((hh) => {
        const o = by(hh.ownerId);
        return h('li', {}, h('b', {}, `${hh.index + 1}. ${hh.track?.title ?? '?'}`), h('small', { class: 'muted' }, ` ${hh.track?.author ?? ''} · ${PLATFORM_LABEL[hh.track?.platform] ?? ''}`), h('div', {}, chip(`${o?.emoji ?? ''} ${o?.name ?? '?'}`), hh.nobodyFound ? chip('personne n\'a trouvé', 'warn') : chip(`${hh.correct.length} trouvé${hh.correct.length > 1 ? 's' : ''}`, 'ok')));
      }),
    );
    replaceChildren(
      actions,
      isHost ? button('🔁 Rejouer', { kind: 'primary', block: true, onClick: () => session.restart() }) : h('p', { class: 'muted center' }, 'L\'hôte peut relancer une partie…'),
      button('Quitter', { kind: 'ghost', block: true, onClick: () => app.leave() }),
    );
    if (!celebrated) {
      celebrated = true;
      confetti(el, 60);
    }
  }

  return { el, update, destroy() {} };
}
