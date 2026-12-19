// Petits utilitaires partagés (sans dépendance DOM, sauf `h`).

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Génère un identifiant aléatoire court. */
export function uid(len = 10, rng = Math.random) {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < len; i++) s += a[Math.floor(rng() * a.length)];
  return s;
}

export function randomCode(alphabet, len, rng = Math.random) {
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[Math.floor(rng() * alphabet.length)];
  return s;
}

/** Mélange de Fisher-Yates (copie). */
export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Mélange en évitant (au mieux) deux éléments consécutifs de même clé. */
export function shuffleNoAdjacent(arr, keyFn, rng = Math.random) {
  const a = shuffle(arr, rng);
  for (let i = 1; i < a.length; i++) {
    if (keyFn(a[i]) !== keyFn(a[i - 1])) continue;
    let j = i + 1;
    while (j < a.length && (keyFn(a[j]) === keyFn(a[i - 1]) || (a[i + 1] && keyFn(a[j]) === keyFn(a[i + 1])))) j++;
    if (j < a.length) [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function cleanText(s, max) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function formatTime(sec) {
  sec = Math.max(0, Math.round(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** Petit émetteur d'évènements. */
export class Emitter {
  #l = new Map();
  on(evt, fn) {
    if (!this.#l.has(evt)) this.#l.set(evt, new Set());
    this.#l.get(evt).add(fn);
    return () => this.off(evt, fn);
  }
  off(evt, fn) {
    this.#l.get(evt)?.delete(fn);
  }
  emit(evt, ...args) {
    for (const fn of [...(this.#l.get(evt) ?? [])]) {
      try {
        fn(...args);
      } catch (e) {
        console.error(`[emit:${evt}]`, e);
      }
    }
  }
}

/** Création DOM déclarative : h('div', {class:'x', onclick}, enfants...) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, val); // variables CSS
        else el.style[prop] = val;
      }
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function replaceChildren(el, ...nodes) {
  el.replaceChildren(...nodes.flat(Infinity).filter((n) => n != null && n !== false));
}
