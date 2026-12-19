// Synchronisation d'horloge client ↔ hôte (type NTP simplifié). Module PUR.
// offset = heureHôte - heureLocale  →  heureHôte = Date.now() + offset

export class ClockSync {
  #samples = [];
  offset = 0;
  rtt = null;

  /** Ajoute une mesure. t0 = envoi (local), th = heure hôte à la réponse, t1 = réception (local). */
  addSample(t0, th, t1) {
    const rtt = t1 - t0;
    if (rtt < 0 || rtt > 5000) return;
    this.#samples.push({ rtt, offset: th - (t0 + rtt / 2) });
    if (this.#samples.length > 12) this.#samples.shift();
    // On garde les meilleurs échantillons (RTT les plus faibles) puis la médiane de leurs offsets.
    const best = [...this.#samples].sort((a, b) => a.rtt - b.rtt).slice(0, Math.max(1, Math.ceil(this.#samples.length / 2)));
    const offs = best.map((s) => s.offset).sort((a, b) => a - b);
    this.offset = offs[Math.floor(offs.length / 2)];
    this.rtt = best[0].rtt;
  }

  /** Heure hôte « maintenant ». */
  now(local = Date.now()) {
    return local + this.offset;
  }
  /** Convertit une heure hôte en heure locale. */
  toLocal(hostTime) {
    return hostTime - this.offset;
  }
}
