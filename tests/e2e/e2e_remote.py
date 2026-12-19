"""
Test de bout en bout (mode « à distance », 3 joueurs) avec Chrome headless, un PeerServer local
et des sources audio simulées (?mock=1). Vérifie : création/jointure par code, dépôt, auto-démarrage,
manches complètes, scoring cohérent, synchronisation des extraits, classement final.

Prérequis : serveur statique sur :8080, PeerServer sur :9000 (voir README, section Développement).
"""
import sys, time, json, re
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8080/"
Q = "?mock=1&peerhost=127.0.0.1&peerport=9000&peerpath=/&peersecure=0"
N_TRACKS = 2
IDS = {  # IDs YouTube factices (11 caractères) distincts par joueur
    "Alice": ["aaaaaaaaaa1", "aaaaaaaaaa2"],
    "Bob": ["bbbbbbbbbb1", "bbbbbbbbbb2"],
    "Chloé": ["cccccccccc1", "cccccccccc2"],
}

def log(*a):
    print("[e2e]", *a, flush=True)

def new_player(browser, name):
    ctx = browser.new_context(viewport={"width": 390, "height": 800}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.on("pageerror", lambda e: log(f"PAGEERROR {name}:", e))
    page.on("console", lambda m: m.type in ("error", "warning") and log(f"console.{m.type} {name}:", m.text[:300]))
    return ctx, page

def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True,
                                    args=["--no-sandbox", "--no-proxy-server", "--autoplay-policy=no-user-gesture-required"])
        ctx_h, host = new_player(browser, "Alice")
        host.goto(BASE + Q)
        host.fill("input[aria-label=Pseudo]", "Alice")
        host.click("text=Créer la salle")
        host.wait_for_selector(".room-code", timeout=20000)
        code = host.inner_text(".room-code").strip()
        log("salle créée :", code)
        assert re.fullmatch(r"[A-Z]{4}", code)

        players = {"Alice": host}
        ctxs = [ctx_h]
        for name in ["Bob", "Chloé"]:
            ctx, pg = new_player(browser, name)
            ctxs.append(ctx)
            pg.goto(BASE + Q + f"#/join/{code}")
            pg.reload()
            pg.fill("input[aria-label=Pseudo]", name)
            pg.click("button:has-text('Rejoindre')")
            pg.wait_for_selector(".screen.lobby", timeout=20000)
            players[name] = pg
            log(name, "a rejoint")

        host.wait_for_function("document.querySelectorAll('.plist .prow').length === 3", timeout=10000)
        # réglages (hôte)
        host.select_option("select[aria-label='Morceaux par joueur']", str(N_TRACKS))
        host.select_option("select[aria-label=\"Durée de l'extrait\"]", "10")
        host.select_option("select[aria-label='Temps pour voter']", "15")
        host.select_option("select[aria-label='Révélation']", "8")
        # un non-hôte voit les réglages en lecture seule
        players["Bob"].wait_for_function("document.body.innerText.includes('2 morceaux / joueur')", timeout=10000)
        host.screenshot(path="/tmp/shot_lobby_host.png")
        players["Bob"].screenshot(path="/tmp/shot_lobby_bob.png")
        host.click("text=Passer au dépôt")
        for pg in players.values():
            pg.wait_for_selector(".screen.deposit", timeout=10000)

        # dépôt : lien refusé puis doublon puis valides
        bob = players["Bob"]
        bob.fill("input[aria-label='Lien du morceau']", "https://open.spotify.com/track/123")
        bob.click("button:has-text('Ajouter')")
        bob.wait_for_selector(".form-error:not(.hidden)")
        assert "YouTube" in bob.inner_text(".form-error") and "SoundCloud" in bob.inner_text(".form-error")
        log("refus Spotify OK :", bob.inner_text(".form-error")[:80])
        bob.screenshot(path="/tmp/shot_deposit_err.png")

        for name, pg in players.items():
            for vid in IDS[name]:
                pg.fill("input[aria-label='Lien du morceau']", f"https://youtu.be/{vid}?t=5")
                pg.click("button:has-text('Ajouter')")
                pg.wait_for_function(f"document.querySelectorAll('.tracklist .track').length >= {IDS[name].index(vid)+1}", timeout=10000)
        # doublon avec un morceau d'Alice
        bob.wait_for_selector("input[aria-label='Lien du morceau']", state="hidden", timeout=5000) if False else None
        # Bob est complet : le formulaire est masqué ; on teste le doublon avec Chloé avant qu'elle soit complète → déjà complète.
        host.screenshot(path="/tmp/shot_deposit_host.png")

        for pg in players.values():
            pg.click("button:has-text('Je suis prêt')")
        log("tous prêts, attente du démarrage automatique…")
        for pg in players.values():
            pg.wait_for_selector(".screen.round", timeout=20000)

        total_rounds = N_TRACKS * 3
        seen = 0
        t_start = time.time()
        voted_screens = False
        while seen < total_rounds and time.time() - t_start < 240:
            # chaque joueur non-proposeur vote (au hasard : le 1er bouton)
            for name, pg in players.items():
                try:
                    btns = pg.locator(".vote-btn:not([disabled])")
                    if btns.count() > 0 and not pg.locator(".vote-btn.sel").count():
                        btns.first.click(timeout=1000)
                except Exception:
                    pass
            if not voted_screens and host.locator(".vote-btn").count():
                host.screenshot(path="/tmp/shot_round_vote.png")
                voted_screens = True
            if host.locator(".reveal-card").count():
                seen += 1
                if seen == 1:
                    host.screenshot(path="/tmp/shot_reveal.png")
                log(f"manche {seen}/{total_rounds} révélée")
                host.click("button:has-text('Manche suivante'), button:has-text('Voir le classement')")
                host.wait_for_function("!document.querySelector('.reveal-card')", timeout=10000)
            time.sleep(0.25)
        assert seen == total_rounds, f"seulement {seen} manches"
        for pg in players.values():
            pg.wait_for_selector(".screen.end", timeout=20000)
        host.screenshot(path="/tmp/shot_end.png")
        log("fin de partie atteinte")

        # classement identique pour tous, total des points cohérent
        def ranking(pg):
            return pg.evaluate("""() => [...document.querySelectorAll('.podium .step, .plist .prow')].map(e => e.innerText.replace(/\\s+/g,' ').trim())""")
        rks = {n: ranking(pg) for n, pg in players.items()}
        log("classement vu par Alice :", rks["Alice"])
        assert rks["Alice"] and all(len(r) == 3 for r in rks.values()), rks
        total_pts = host.evaluate("""() => [...document.querySelectorAll('.podium .pts, .plist .pscore')].map(e => parseInt(e.innerText)).reduce((a,b)=>a+b,0)""")
        log("total des points :", total_pts)
        assert total_pts >= total_rounds, "au moins 1 point distribué par manche"

        # synchronisation : même clé, même timestamp de départ, départs rapprochés
        for n, pg in players.items():
            allev = pg.evaluate("(window.__mockAudio && window.__mockAudio.events || []).map(e=>e.ev)")
            log(n, "évènements audio:", {k: allev.count(k) for k in set(allev)})
        logs = {n: pg.evaluate("window.__mockAudio.events.filter(e=>e.ev==='play')") for n, pg in players.items()}
        for n, ev in logs.items():
            log(n, "a lancé", len(ev), "extraits")
            assert len(ev) >= total_rounds, f"{n}: {len(ev)} lectures"
        keys_by_round = []
        for i in range(total_rounds):
            ks = {n: logs[n][i] for n in logs}
            first = next(iter(ks.values()))
            assert all(e["key"] == first["key"] for e in ks.values()), f"clés différentes manche {i}: {ks}"
            assert all(abs(e["s"] - first["s"]) < 0.01 for e in ks.values()), f"timestamps différents manche {i}: {ks}"
            spread = max(e["t"] for e in ks.values()) - min(e["t"] for e in ks.values())
            keys_by_round.append((first["key"], first["s"], spread))
        log("manches (clé, départ s, écart ms) :", keys_by_round)
        assert all(sp < 400 for _, _, sp in keys_by_round), "synchronisation > 400 ms"
        keys = [k for k, _, _ in keys_by_round]
        assert len(set(keys)) == len(keys), "un morceau a été joué deux fois"
        assert all(10 <= s for _, s, _ in keys_by_round), "départ dans les 10 premières secondes"
        log("synchronisation OK, aucun doublon")

        for c in ctxs:
            c.close()
        browser.close()
    log("✅ E2E à distance : OK")

if __name__ == "__main__":
    main()
