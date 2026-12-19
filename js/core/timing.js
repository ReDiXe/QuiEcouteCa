// Choix du timestamp de l'extrait. Module PUR.

/**
 * Choisit l'instant de départ et la durée réelle de l'extrait.
 * - évite les `skipStart` premières secondes et les `skipEnd` dernières,
 * - s'adapte aux morceaux courts (réduit les marges, puis la durée de l'extrait),
 * - si la durée est inconnue (0/NaN), tire dans une plage prudente.
 * @returns {{start:number, dur:number}} secondes
 */
export function pickClip(duration, clip, { skipStart = 10, skipEnd = 8, rng = Math.random } = {}) {
  if (!Number.isFinite(duration) || duration <= 0) {
    return { start: Math.floor(skipStart + rng() * 50), dur: clip };
  }
  if (duration <= clip + 1) return { start: 0, dur: Math.max(1, Math.floor(duration)) };

  const dur = clip;
  // 1) cas normal : fenêtre [skipStart, duration - dur - skipEnd]
  let lo = skipStart;
  let hi = duration - dur - skipEnd;
  if (hi < lo) {
    // 2) morceau court : on réduit les marges proportionnellement
    const room = duration - dur; // marge totale disponible
    lo = Math.min(skipStart, room * 0.3);
    hi = room - Math.min(skipEnd, room * 0.3);
    if (hi < lo) {
      lo = 0;
      hi = room;
    }
  }
  const start = Math.floor(lo + rng() * (hi - lo));
  return { start, dur };
}

/** Recale un départ reçu à la durée réelle connue localement (même règle pour tous). */
export function clampStart(start, dur, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return start;
  return Math.max(0, Math.min(start, duration - Math.min(dur, duration) - 1));
}
