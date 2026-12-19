import { MODE } from '../../core/game.js';
import { h, replaceChildren } from '../../util.js';
import { resolveTrack } from '../../audio/oembed.js';
import { button, chip, playerRow, sectionTitle, avatar, PLATFORM_LABEL } from '../components.js';
import { sfx } from '../sfx.js';

export function createDeposit(app) {
  const session = app.session;
  const isHost = session.role === 'host';
  const shared = (session.mode ?? session.view?.mode) === MODE.SHARED;
  const isScreen = isHost && session.mode === MODE.LOCAL; // écran TV : pas de dépôt
  let activePid = null; // mode partagé : joueur qui tient le téléphone
  let last = null;
  let busy = false;
  let countdown = null;

  const pidNow = () => (shared ? activePid : session.myPid);
  const viewFor = (v) => (shared && activePid ? session.getView(activePid) : v);

  // ── formulaire d'ajout ──
  const input = h('input', { class: 'input', type: 'url', inputmode: 'url', placeholder: 'Lien YouTube ou SoundCloud', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Lien du morceau' });
  const err = h('p', { class: 'form-error hidden', role: 'alert' });
  const info = h('p', { class: 'muted small hidden' });
  const setErr = (m) => {
    err.textContent = m ?? '';
    err.classList.toggle('hidden', !m);
  };
  const setInfo = (m) => {
    info.textContent = m ?? '';
    info.classList.toggle('hidden', !m);
  };
  const addBtn = button('Ajouter', { kind: 'primary', onClick: () => add() });
  const pasteBtn = button('📋', { small: true, kind: 'ghost', onClick: async () => {
    try {
      input.value = (await navigator.clipboard.readText()).trim();
      if (input.value) add();
    } catch {
      app.toast('Colle le lien dans le champ (appui long)', 'info');
    }
  } });
  input.addEventListener('keydown', (e) => e.key === 'Enter' && add());

  async function add() {
    if (busy) return;
    const pid = pidNow();
    const fv = viewFor(last);
    const max = fv.settings.tracksPerPlayer;
    if ((fv.me?.tracks.length ?? 0) >= max) return setErr(`Tu as déjà ajouté tes ${max} morceaux.`);
    if (!input.value.trim()) return input.focus();
    busy = true;
    addBtn.disabled = true;
    setErr('');
    try {
      setInfo('Vérification du lien…');
      const track = await resolveTrack(input.value);
      setInfo('Test de lecture…');
      const probe = await app.engine.probe(track);
      if (!probe.ok) throw new Error(probe.error || 'Ce morceau ne peut pas être lu ici. Essaie-en un autre.');
      const r = await session.addTrack(track, pid);
      if (!r.ok) throw new Error(r.error || 'Ajout refusé.');
      sfx.vote();
      input.value = '';
    } catch (e) {
      setErr(e.message);
    } finally {
      busy = false;
      addBtn.disabled = false;
      setInfo('');
      if (last) update(last);
    }
  }

  const form = h('div', { class: 'add-form' }, h('div', { class: 'join-row' }, input, pasteBtn, addBtn), info, err,
    h('p', { class: 'muted small' }, 'Uniquement YouTube (youtube.com, youtu.be, music.youtube.com) et SoundCloud. Personne ne voit tes morceaux avant leur passage 🤫'));

  // ── mes morceaux ──
  const counter = h('span', { class: 'muted' });
  const myUl = h('ul', { class: 'tracklist' });
  const readyBtn = button('', { kind: 'primary', block: true });
  const privacy = h('p', { class: 'notice hidden' }, '👀 Cache l\'écran aux autres pendant que tu choisis tes morceaux.');
  const backBtn = button('← Retour à la liste', { kind: 'ghost', small: true, onClick: () => { activePid = null; update(last); } });

  const minePanel = h('section', { class: 'card' }, h('div', { class: 'row between' }, h('h3', {}, 'Mes morceaux'), counter), privacy, form, myUl, readyBtn);

  // ── progression de tous ──
  const progUl = h('ul', { class: 'plist' });
  const countdownEl = h('div', { class: 'countdown hidden' });
  const hostBar = h('div', { class: 'stack' });
  const forceBtn = button('Lancer maintenant', { kind: 'ghost', block: true, onClick: () => {
    if (confirm('Lancer sans attendre ? Les joueurs pas prêts seront spectateurs.')) {
      const r = session.forceStart();
      if (!r.ok) app.toast(r.error, 'warn');
    }
  } });
  const unlockBtn = button('🔊 Activer le son sur cet écran', { kind: 'primary', block: true, onClick: async () => {
    await app.engine.unlock();
    unlockBtn.textContent = '🔊 Son activé ✔';
    unlockBtn.disabled = true;
  } });
  if (isHost) hostBar.append(forceBtn);

  const sharedList = h('section', { class: 'card hidden' }, h('h3', {}, 'Qui dépose ses morceaux ?'), h('ul', { class: 'plist shared-pick' }));
  const progCard = h('section', { class: 'card' }, sectionTitle('Avancement'), progUl);

  const el = h(
    'div',
    { class: 'screen deposit' },
    h('header', { class: 'topbar' }, h('h2', {}, 'Dépôt des morceaux'), button('Quitter', { kind: 'ghost', small: true, onClick: () => confirm('Quitter la partie ?') && app.leave() })),
    countdownEl,
    isScreen ? h('div', { class: 'card center' }, h('div', { class: 'big-emoji' }, '📺'), h('p', {}, 'Les joueurs ajoutent leurs morceaux depuis leur téléphone.'), h('p', { class: 'room-code small' }, session.code), unlockBtn) : null,
    shared ? [sharedList, h('div', { class: 'row' }, backBtn)] : null,
    isScreen ? null : minePanel,
    progCard,
    hostBar,
  );

  function tracksView(tracks, pid) {
    return tracks.map((t) =>
      h('li', { class: 'track' },
        t.thumb ? h('img', { src: t.thumb, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : h('div', { class: 'thumb-ph' }, '🎵'),
        h('div', { class: 'tinfo' }, h('b', {}, t.title), h('small', {}, `${t.author || '—'} · ${PLATFORM_LABEL[t.platform]}`)),
        h('button', { class: 'icon-btn', title: 'Retirer', onclick: () => session.removeTrack(t.id, pid) }, '✕')));
  }

  function update(v) {
    last = v;
    const fv = viewFor(v);
    const N = v.settings.tracksPerPlayer;
    const list = v.players.filter((p) => !p.left && !p.spectator);

    // sélection du joueur (mode partagé)
    if (shared) {
      const picking = !activePid;
      sharedList.classList.toggle('hidden', !picking);
      backBtn.parentElement.classList.toggle('hidden', picking);
      minePanel.classList.toggle('hidden', picking);
      progCard.classList.toggle('hidden', !picking);
      privacy.classList.toggle('hidden', picking);
      replaceChildren(
        sharedList.querySelector('ul'),
        list.map((p) =>
          h('li', { class: 'prow' }, avatar(p), h('span', { class: 'pname' }, p.name), p.ready ? chip('prêt ✓', 'ok') : chip(`${p.trackCount}/${N}`),
            h('button', { class: 'btn small', onclick: () => { activePid = p.id; update(last); } }, p.ready ? 'Modifier' : 'Déposer')),
        ),
      );
    }

    if (!isScreen) {
      const mine = fv.me?.tracks ?? [];
      const me = fv.players.find((p) => p.id === fv.me?.id);
      counter.textContent = `${mine.length}/${N} ajoutées`;
      replaceChildren(myUl, tracksView(mine, fv.me?.id));
      const full = mine.length >= N;
      form.classList.toggle('hidden', full);
      if (me?.ready) {
        readyBtn.textContent = 'Prêt ✓ — toucher pour modifier';
        readyBtn.className = 'btn ghost block';
        readyBtn.disabled = false;
        readyBtn.onclick = () => session.setReady(false, pidNow());
      } else {
        readyBtn.className = 'btn primary block';
        readyBtn.disabled = !full;
        readyBtn.textContent = full ? (session.mode === MODE.LOCAL ? 'Je suis prêt ✔' : shared ? 'J\'ai fini ✔' : 'Je suis prêt 🔊') : `Encore ${N - mine.length} morceau${N - mine.length > 1 ? 'x' : ''} à ajouter`;
        readyBtn.onclick = async () => {
          sfx.wake();
          if (shared || session.mode !== MODE.LOCAL) await app.engine.unlock(); // geste utilisateur : débloque l'audio
          const pid = pidNow();
          session.setReady(true, pid);
          if (shared) activePid = null;
          if (last) update(last);
        };
      }
    }

    replaceChildren(
      progUl,
      list.map((p) =>
        playerRow(p, {
          you: p.id === v.me?.id,
          extra: h('span', { class: 'mini-progress', title: `${p.trackCount}/${N}` }, h('i', { style: { width: `${Math.min(100, (p.trackCount / N) * 100)}%` } }), h('em', {}, p.ready ? '✓' : `${p.trackCount}/${N}`)),
          onKick: isHost && !shared && p.id !== v.hostId ? () => confirm(`Retirer ${p.name} ?`) && session.kick(p.id) : null,
        }),
      ),
    );

    if (isHost) {
      const readyN = list.filter((p) => p.ready).length;
      forceBtn.disabled = readyN < 2 || list.every((p) => p.ready);
      forceBtn.textContent = readyN < 2 ? 'Lancer maintenant (2 joueurs prêts minimum)' : 'Lancer maintenant';
    }

    // compte à rebours de démarrage automatique
    clearInterval(countdown);
    if (v.startingAt) {
      const tick = () => {
        const s = Math.max(0, Math.ceil((v.startingAt - session.clock.now()) / 1000));
        countdownEl.textContent = `Tout le monde est prêt ! Début de la partie dans ${s}…`;
        if (s <= 3) sfx.tick();
      };
      countdownEl.classList.remove('hidden');
      tick();
      countdown = setInterval(tick, 1000);
    } else countdownEl.classList.add('hidden');
  }

  return { el, update, destroy: () => clearInterval(countdown) };
}
