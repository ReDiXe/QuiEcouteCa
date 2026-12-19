"""
E2E : mode « même pièce » (écran hôte + 2 téléphones), mode « un seul appareil », reconnexion d'un joueur,
reprise de l'hôte après rechargement, salle introuvable.
"""
import re, time
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8080/"
Q = "?mock=1&peerhost=127.0.0.1&peerport=9000&peerpath=/&peersecure=0"

def log(*a):
    print("[e2e]", *a, flush=True)

def new_page(browser, name, mobile=True):
    ctx = browser.new_context(viewport={"width": 390, "height": 800} if mobile else {"width": 1280, "height": 720}, is_mobile=mobile, has_touch=mobile)
    page = ctx.new_page()
    page.on("pageerror", lambda e: log(f"PAGEERROR {name}:", e))
    page.on("console", lambda m: m.type == "error" and log(f"console.error {name}:", m.text[:300]))
    return ctx, page

def add_tracks(pg, ids):
    for i, vid in enumerate(ids):
        pg.fill("input[aria-label='Lien du morceau']", f"https://music.youtube.com/watch?v={vid}&list=RDxyz")
        pg.click("button:has-text('Ajouter')")
        pg.wait_for_function(f"document.querySelectorAll('.tracklist .track').length >= {i+1}", timeout=10000)

def test_local(browser):
    log("── mode même pièce ──")
    ctx_s, screen = new_page(browser, "écran", mobile=False)
    screen.goto(BASE + Q)
    screen.click("button.mode-card:has-text('Même pièce')")
    screen.click("text=Créer la salle")
    screen.wait_for_selector(".room-code")
    code = screen.inner_text(".room-code").strip()
    assert screen.locator(".qr svg").count() == 1, "QR code absent"
    screen.screenshot(path="/tmp/shot_local_lobby.png")
    phones = {}
    ctxs = [ctx_s]
    for n in ["Zoé", "Max"]:
        c, pg = new_page(browser, n)
        ctxs.append(c)
        pg.goto(BASE + Q + f"#/join/{code}"); pg.reload()
        pg.fill("input[aria-label=Pseudo]", n)
        pg.click("button:has-text('Rejoindre')")
        pg.wait_for_selector(".screen.lobby")
        phones[n] = pg
    screen.wait_for_function("document.querySelectorAll('.plist .prow').length === 2")
    screen.select_option("select[aria-label='Morceaux par joueur']", "1")
    screen.select_option("select[aria-label=\"Durée de l'extrait\"]", "10")
    screen.click("text=Passer au dépôt")
    for pg in phones.values():
        pg.wait_for_selector(".screen.deposit")
    screen.click("text=Activer le son sur cet écran")
    add_tracks(phones["Zoé"], ["zzzzzzzzzz1"])
    add_tracks(phones["Max"], ["mmmmmmmmmm1"])
    for pg in phones.values():
        pg.click("button:has-text('Je suis prêt')")
    screen.wait_for_selector(".screen.round", timeout=20000)
    screen.screenshot(path="/tmp/shot_local_round.png")
    done = 0
    t0 = time.time()
    while done < 2 and time.time() - t0 < 90:
        for pg in phones.values():
            b = pg.locator(".vote-btn:not([disabled])")
            if b.count() and not pg.locator(".vote-btn.sel").count():
                b.first.click()
        if screen.locator(".reveal-card").count():
            done += 1
            log("manche", done, "révélée sur l'écran")
            screen.click("button:has-text('Manche suivante'), button:has-text('Voir le classement')")
            screen.wait_for_function("!document.querySelector('.reveal-card')", timeout=10000)
        time.sleep(0.25)
    assert done == 2
    screen.wait_for_selector(".screen.end", timeout=15000)
    # seul l'écran joue le son
    ev_screen = screen.evaluate("window.__mockAudio.events.filter(e=>e.ev==='play').length")
    ev_phone = sum(pg.evaluate("window.__mockAudio.events.filter(e=>e.ev==='play').length") for pg in phones.values())
    log("lectures — écran:", ev_screen, "téléphones:", ev_phone)
    assert ev_screen == 2 and ev_phone == 0, "en mode local seul l'écran doit jouer le son"
    log("✅ mode même pièce OK")
    for c in ctxs: c.close()

def test_shared(browser):
    log("── mode un seul appareil ──")
    ctx, pg = new_page(browser, "partagé")
    pg.goto(BASE + Q)
    pg.click("button.mode-card:has-text('Un seul appareil')")
    pg.click("text=Créer la salle")
    pg.wait_for_selector(".screen.lobby")
    for n in ["Ana", "Ben", "Cléo"]:
        pg.fill("input[aria-label='Prénom']", n)
        pg.click("button:has-text('Ajouter')")
    pg.wait_for_function("document.querySelectorAll('.plist .prow').length === 3")
    pg.select_option("select[aria-label='Morceaux par joueur']", "1")
    pg.select_option("select[aria-label=\"Durée de l'extrait\"]", "10")
    pg.click("text=Passer au dépôt")
    pg.wait_for_selector(".shared-pick")
    ids = {"Ana": "aaaaaaaaaaa", "Ben": "bbbbbbbbbbb", "Cléo": "ccccccccccc"}
    for n, vid in ids.items():
        pg.locator(".shared-pick .prow", has_text=n).locator("button").click()
        add_tracks(pg, [vid])
        pg.click("button:has-text('J\\'ai fini')")
    pg.wait_for_selector(".screen.round", timeout=20000)
    for r in range(3):
        # chaque électeur à tour de rôle
        for _ in range(2):
            pg.wait_for_selector("button:has-text('je vote')", timeout=15000)
            pg.click("button:has-text('je vote')")
            pg.wait_for_selector(".vote-btn:not([disabled])", timeout=5000)
            pg.locator(".vote-btn:not([disabled])").first.click()
        pg.wait_for_selector(".reveal-card", timeout=10000)
        log("manche", r + 1, "révélée")
        pg.click("button:has-text('Manche suivante'), button:has-text('Voir le classement')")
    pg.wait_for_selector(".screen.end", timeout=15000)
    pg.screenshot(path="/tmp/shot_shared_end.png")
    log("✅ mode partagé OK")
    ctx.close()

def test_reconnect_and_resume(browser):
    log("── reconnexion / reprise hôte / salle introuvable ──")
    ctx_h, host = new_page(browser, "hôte")
    host.goto(BASE + Q); host.fill("input[aria-label=Pseudo]", "Hôte"); host.click("text=Créer la salle")
    host.wait_for_selector(".room-code"); code = host.inner_text(".room-code").strip()
    ctx_p, pl = new_page(browser, "joueur")
    pl.goto(BASE + Q + f"#/join/{code}"); pl.reload()
    pl.fill("input[aria-label=Pseudo]", "Jo"); pl.click("button:has-text('Rejoindre')")
    pl.wait_for_selector(".screen.lobby")
    host.wait_for_function("document.querySelectorAll('.plist .prow').length === 2")
    host.select_option("select[aria-label='Morceaux par joueur']", "1")

    # 1) le joueur recharge sa page → « Revenir dans la salle »
    pl.reload()
    pl.wait_for_selector("text=Revenir dans la salle")
    pl.click("button:has-text('Revenir')")
    pl.wait_for_selector(".screen.lobby", timeout=15000)
    host.wait_for_function("document.querySelectorAll('.plist .prow').length === 2")
    assert host.locator(".plist .prow", has_text="Jo").count() == 1, "le joueur ne doit pas être dupliqué"
    log("reconnexion du joueur OK (pas de doublon)")

    # 2) l'hôte recharge sa page → reprise de la salle, les joueurs se reconnectent seuls
    host.reload()
    host.wait_for_selector(f"text=Reprendre ta salle {code}", timeout=10000)
    host.click("button:has-text('Reprendre')")
    host.wait_for_selector(".screen.lobby", timeout=30000)
    assert host.inner_text(".room-code").strip() == code
    host.wait_for_function("document.querySelectorAll('.plist .prow .dot.on').length === 2", timeout=40000)
    log("reprise de l'hôte OK : même code, joueurs reconnectés automatiquement")

    # 3) salle introuvable
    ctx_x, x = new_page(browser, "intrus")
    x.goto(BASE + Q); x.fill("input[aria-label=Pseudo]", "X")
    x.fill("input[aria-label='Code de la salle']", "ZZZZ")
    x.click("button:has-text('Rejoindre')")
    x.wait_for_selector(".form-error:not(.hidden)", timeout=20000)
    assert "introuvable" in x.inner_text(".form-error").lower()
    log("salle introuvable OK :", x.inner_text(".form-error")[:60])

    # 4) hôte fermé → le joueur voit « hôte injoignable »
    host.close()
    pl.wait_for_selector(".banner", timeout=30000)
    log("bannière côté joueur :", pl.inner_text(".banner")[:80])
    pl.wait_for_function("document.querySelector('.banner').innerText.includes('injoignable')", timeout=90000)
    log("message « hôte injoignable » OK")
    for c in (ctx_h, ctx_p, ctx_x): c.close()

def test_midgame(browser):
    log("── reconnexion en pleine manche + départ d'un joueur ──")
    ctxs = []
    def mk(name):
        c, pg = new_page(browser, name); ctxs.append(c); return pg
    host = mk("Hôte"); host.goto(BASE + Q); host.fill("input[aria-label=Pseudo]", "Hôte"); host.click("text=Créer la salle")
    host.wait_for_selector(".room-code"); code = host.inner_text(".room-code").strip()
    others = {}
    for n in ["Bob", "Cat"]:
        pg = mk(n); pg.goto(BASE + Q + f"#/join/{code}"); pg.reload()
        pg.fill("input[aria-label=Pseudo]", n); pg.click("button:has-text('Rejoindre')"); pg.wait_for_selector(".screen.lobby")
        others[n] = pg
    host.wait_for_function("document.querySelectorAll('.plist .prow').length === 3")
    host.select_option("select[aria-label='Morceaux par joueur']", "2")
    host.select_option("select[aria-label=\"Durée de l'extrait\"]", "30")
    host.click("text=Passer au dépôt")
    allp = {"Hôte": host, **others}
    for i, (n, pg) in enumerate(allp.items()):
        pg.wait_for_selector(".screen.deposit")
        add_tracks(pg, [f"{n[0].lower()}{i}xxxxxxxx{k}" if False else f"{'abc'[i]}{'abc'[i]}{'abc'[i]}{'abc'[i]}{'abc'[i]}{'abc'[i]}{'abc'[i]}{'abc'[i]}{'abc'[i]}{'abc'[i]}{k}" for k in "12"])
        pg.click("button:has-text('Je suis prêt')")
    for pg in allp.values():
        pg.wait_for_selector(".screen.round", timeout=20000)
    # on attend le début de l'extrait, puis Bob recharge sa page en pleine manche
    host.wait_for_function("document.body.innerText.includes('Extrait en cours')", timeout=15000)
    bob = others["Bob"]
    bob.reload()
    bob.wait_for_selector("text=Revenir dans la salle"); bob.click("button:has-text('Revenir')")
    bob.wait_for_selector(".screen.round", timeout=20000)
    bob.wait_for_function("document.querySelector('.vote-btn') || document.body.innerText.includes('TA musique')", timeout=10000)
    log("Bob est revenu en pleine manche et voit l'écran de vote")
    # il reçoit l'extrait (chargement + lecture resynchronisée)
    bob.wait_for_function("(window.__mockAudio?.events||[]).some(e=>e.ev==='play')", timeout=10000)
    log("Bob a repris l'écoute de l'extrait en cours")
    # Cat quitte définitivement : la partie continue sans elle
    cat = others["Cat"]
    cat.once("dialog", lambda d: d.accept())
    cat.click("button:has-text('Quitter')")
    host.wait_for_function("[...document.querySelectorAll('.score-pill')].length >= 2", timeout=10000)
    t0 = time.time(); rounds = 0
    while time.time() - t0 < 120:
        for pg in (host, bob):
            b = pg.locator(".vote-btn:not([disabled])")
            if b.count() and not pg.locator(".vote-btn.sel").count():
                b.first.click()
        if host.locator(".reveal-card").count():
            rounds += 1
            host.click("button:has-text('Manche suivante'), button:has-text('Voir le classement')")
            host.wait_for_function("!document.querySelector('.reveal-card')", timeout=10000)
        if host.locator(".screen.end").count(): break
        time.sleep(0.3)
    host.wait_for_selector(".screen.end", timeout=20000)
    log("partie terminée après départ d'un joueur, manches jouées :", rounds)
    assert rounds >= 1
    for c in ctxs: c.close()
    log("✅ reconnexion en pleine manche OK")

if __name__ == "__main__":
    import sys
    which = sys.argv[1:] or ["local", "shared", "reconnect", "midgame"]
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--no-sandbox", "--no-proxy-server"])
        if "local" in which: test_local(browser)
        if "shared" in which: test_shared(browser)
        if "reconnect" in which: test_reconnect_and_resume(browser)
        if "midgame" in which: test_midgame(browser)
        browser.close()
    log("✅ tous les scénarios demandés sont passés")
