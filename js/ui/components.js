// Petits composants d'interface réutilisables.

import { h, replaceChildren } from '../util.js';
import { sfx } from './sfx.js';

export function avatar(p, size = '') {
  return h('span', { class: `avatar ${size}`, style: { '--c': p?.color ?? '#888' } }, p?.emoji ?? '❔');
}

export function button(label, { kind = '', onClick, disabled = false, id, block = false, small = false } = {}) {
  return h(
    'button',
    {
      id,
      type: 'button',
      class: `btn ${kind} ${block ? 'block' : ''} ${small ? 'small' : ''}`.trim(),
      disabled,
      onclick: (e) => {
        sfx.wake();
        sfx.click();
        onClick?.(e);
      },
    },
    label,
  );
}

export function chip(text, cls = '') {
  return h('span', { class: `chip ${cls}` }, text);
}

export function qrSvg(text) {
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const wrap = h('div', { class: 'qr' });
    wrap.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    return wrap;
  } catch {
    return h('div', { class: 'qr muted' }, 'QR indisponible');
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: 0 } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      /* ignore */
    }
    ta.remove();
    return ok;
  }
}

/** Ligne joueur : avatar, nom, pastille de connexion, badges. */
export function playerRow(p, { extra = null, onKick = null, you = false, score = null } = {}) {
  return h(
    'li',
    { class: `prow ${p.connected ? '' : 'offline'} ${p.left ? 'left' : ''}` },
    avatar(p),
    h('span', { class: 'pname' }, p.name, you ? h('em', {}, ' (toi)') : null, p.isHost ? ' 👑' : ''),
    score != null ? h('b', { class: 'pscore' }, score) : null,
    extra,
    p.left ? chip('parti', 'dim') : !p.connected ? chip('déconnecté', 'warn') : h('i', { class: 'dot on', title: 'connecté' }),
    onKick ? h('button', { class: 'icon-btn', title: 'Retirer', onclick: () => onKick(p) }, '✕') : null,
  );
}

export function sectionTitle(text, right = null) {
  return h('div', { class: 'section-title' }, h('h3', {}, text), right);
}

/** Confettis légers (spans animés en CSS) — supprimés après l'animation. */
export function confetti(parent, count = 36) {
  const layer = h('div', { class: 'confetti' });
  const colors = ['#ff5d8f', '#feca57', '#1dd1a1', '#48dbfb', '#a29bfe', '#ff9f43'];
  for (let i = 0; i < count; i++) {
    layer.append(
      h('i', {
        style: {
          left: `${Math.random() * 100}%`,
          background: colors[i % colors.length],
          animationDelay: `${Math.random() * 0.4}s`,
          animationDuration: `${1.4 + Math.random() * 1.2}s`,
          transform: `rotate(${Math.random() * 360}deg)`,
        },
      }),
    );
  }
  parent.append(layer);
  setTimeout(() => layer.remove(), 3200);
}

export function emojiPicker(list, current, onPick) {
  const wrap = h('div', { class: 'emoji-grid' });
  const draw = (cur) =>
    replaceChildren(
      wrap,
      list.map((e) => h('button', { type: 'button', class: `emoji ${e === cur ? 'sel' : ''}`, onclick: () => { onPick(e); draw(e); } }, e)),
    );
  draw(current);
  return wrap;
}

export function colorPicker(list, current, onPick) {
  const wrap = h('div', { class: 'color-row' });
  const draw = (cur) =>
    replaceChildren(
      wrap,
      list.map((c) => h('button', { type: 'button', class: `swatch ${c === cur ? 'sel' : ''}`, style: { background: c }, 'aria-label': c, onclick: () => { onPick(c); draw(c); } })),
    );
  draw(current);
  return wrap;
}

export const PLATFORM_LABEL = { youtube: 'YouTube', soundcloud: 'SoundCloud' };
