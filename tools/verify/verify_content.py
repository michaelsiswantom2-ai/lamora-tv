"""The hotel content editor (/staff/content) in a real browser against the real server, and the TV page reading the content from it:
promotions, Hotel Info, transfer prices, Wi-Fi sign-in, Indonesian texts, live updates, and the copy kept on the TV for when the server is down.
Usage: verify_content.py <project dir> <built TV page> <shots dir>"""
import atexit, base64, hashlib, json, os, re, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright

proj, PAGE, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:240]) if x != "" and not ok else ""))

DATA = tempfile.mkdtemp(prefix="content-ui-")
PORT = "8991"; BASE = f"http://127.0.0.1:{PORT}"
TOK = "tv-token-0516-aaaaaaaa"; STAFF = "staffpass-123"
json.dump({"0516": hashlib.sha256(TOK.encode()).hexdigest()}, open(DATA + "/tokens.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD=STAFF, RATE_PER_MIN="1000")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(60):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)
AUTH = "Basic " + base64.b64encode(f"staff:{STAFF}".encode()).decode()
def state():
    return json.load(urllib.request.urlopen(urllib.request.Request(BASE + "/staff/api/content", headers={"Authorization": AUTH}), timeout=5))

TVQ = f"?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr.&api={BASE}&token={TOK}"
with sync_playwright() as p:
    b = p.chromium.launch()
    def tvpage():
        pg = b.new_page(viewport={"width": 1366, "height": 768}); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        pg.goto("file://" + PAGE + TVQ); pg.wait_for_timeout(900); return pg

    # ============ before staff start: the TV keeps its built-in content ============
    tv = tvpage()
    check("T0 with no content on the server the TV shows its built-in promotions and Hotel Info", tv.evaluate("S.pl.map(p=>p[0]).join('|')") == "Jogja Heritage Breakfast|Alaya Spa" and tv.evaluate("C.crev||0") == 0 and tv.evaluate("CST").startswith("built in"), tv.evaluate("CST"))

    # ============ the editor ============
    ctx = b.new_context(viewport={"width": 1280, "height": 900}, http_credentials={"username": "staff", "password": STAFF})
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: m.type == "error" and not re.search(r'status of (400|409)', m.text) and errs.append(m.text))   # refused saves (400, 409) are tested on purpose
    pg.goto(BASE + "/staff/content"); pg.wait_for_timeout(600)
    check("E1 not started: the page explains the TVs show their built-in content and offers to start", pg.locator("#start").count() == 1 and "built into the TV app" in pg.inner_text("#app"))
    pg.screenshot(path=f"{shots}/content_empty.png")
    pg.click("#start"); pg.wait_for_timeout(600)
    check("E2 started: five sections, the hotel facts form filled with what the TVs show", pg.locator(".chip[data-sec]").count() == 5 and pg.input_value("[data-k='facts.portalUser']") == "lamorasagan" and pg.input_value("[data-k='facts.kitchenOpen']") == "06:30")
    check("E2b nothing unsaved yet: the save bar is hidden", not pg.is_visible("#save"))

    # --- facts ---
    pg.fill("[data-k='facts.portalPass']", "sagan2027"); pg.fill("[data-k='facts.wa']", "+62 812 3456 7890")
    check("E3 a change shows the save bar and a dot on the section", pg.is_visible("#save") and "●" in pg.inner_text(".chip[data-sec=facts]") and "Not saved yet" in pg.inner_text("#save"))
    pg.click("#go"); pg.wait_for_timeout(600)
    check("E4 Save: a 'Saved' message, the bar goes, the number is kept as digits", "Saved" in pg.inner_text("#toast") and not pg.is_visible("#save") and pg.input_value("[data-k='facts.wa']") == "6281234567890", [pg.is_visible("#save"), pg.input_value("[data-k='facts.wa']")])
    pg.fill("[data-k='facts.wa']", "0812345"); pg.click("#go"); pg.wait_for_timeout(500)
    check("E5 a bad value is refused with a plain red message and the change stays on screen to fix", "country code" in pg.inner_text("#toast") and "bad" in pg.get_attribute("#toast", "class") and pg.is_visible("#save"), pg.inner_text("#toast"))
    pg.click("#undo"); pg.wait_for_timeout(150)
    check("E5b 'Undo my changes' puts the saved value back", pg.input_value("[data-k='facts.wa']") == "6281234567890" and not pg.is_visible("#save"))

    # --- promotions ---
    pg.click(".chip[data-sec=promos]"); pg.wait_for_timeout(150)
    check("E6 promotions: one card per promotion, each with a TV-style preview", pg.locator(".card").count() == 4 and pg.locator(".card .pv").count() == 4)
    pg.click("[data-add=promos]"); pg.wait_for_timeout(150)
    pg.fill("[data-k='promos.4.title']", "Sunset Rooftop Happy Hour"); pg.fill("[data-k='promos.4.text']", "Two for one, 17:00–19:00")
    check("E7 the preview follows the typing", "Sunset Rooftop Happy Hour" in pg.locator(".card").nth(4).locator(".pv").inner_text())
    pg.locator(".card").nth(4).locator("summary").click()
    pg.fill("[data-k='promos.4.titleId']", "Happy Hour Rooftop"); pg.fill("[data-k='promos.4.textId']", "Beli satu gratis satu, 17.00–19.00")
    pg.fill("[data-k='promos.4.dept']", "Food & drink")
    pg.locator("[data-k='promos.1.hidden!']").uncheck(); pg.wait_for_timeout(100)
    check("E8 unticking 'Show on TV' dims the card and marks it hidden", "Hidden" in pg.locator(".card").nth(1).inner_text() and "dim" in pg.locator(".card").nth(1).get_attribute("class"))
    pg.screenshot(path=f"{shots}/content_promos.png", full_page=True)
    pg.click("#go"); pg.wait_for_timeout(600)
    s = state()
    check("E9 saved: the new promotion is stored with an id and its request name defaults to the title", s["content"]["promos"][4]["req"] == "Sunset Rooftop Happy Hour" and len(s["content"]["promos"][4]["id"]) == 8 and s["content"]["promos"][1]["hidden"])

    # --- Hotel Info ---
    pg.click(".chip[data-sec=tabs]"); pg.wait_for_timeout(150)
    pg.locator("[data-add='tabs.0.items']").click(); pg.wait_for_timeout(150)
    pg.fill("[data-k='tabs.0.items.4.title']", "Business Centre"); pg.fill("[data-k='tabs.0.items.4.text']", "Lobby level, 24 hours.")
    pg.locator(".card").nth(0).locator(".sub").nth(4).locator("summary").click(); pg.fill("[data-k='tabs.0.items.4.titleId']", "Pusat Bisnis")
    pg.click("#go"); pg.wait_for_timeout(600)
    check("E10 Hotel Info: a new entry is saved under the first tab", state()["content"]["tabs"][0]["items"][4]["title"] == "Business Centre")

    # --- transfers ---
    pg.click(".chip[data-sec=transfers]"); pg.wait_for_timeout(150)
    pg.fill("[data-k='transfers.0.price']", "375.000"); pg.locator("[data-k='transfers.0.dest']").click(); pg.wait_for_timeout(100)
    check("E11 a price typed with dots is read as rupiah and shown with dots again", pg.input_value("[data-k='transfers.0.price']") == "375.000")
    pg.click("#go"); pg.wait_for_timeout(600)
    check("E12 transfers: the new price is saved", state()["content"]["transfers"][0]["price"] == 375000)

    # --- two people at once ---
    pg2 = ctx.new_page(); pg2.goto(BASE + "/staff/content"); pg2.wait_for_timeout(600); pg2.click(".chip[data-sec=transfers]")
    pg.fill("[data-k='transfers.1.price']", "160000"); pg.click("#go"); pg.wait_for_timeout(500)
    pg2.fill("[data-k='transfers.1.price']", "170000"); pg2.click("#go"); pg2.wait_for_timeout(500)
    check("E13 two people editing the same section: the second is told to reload, nothing is overwritten", "reload" in pg2.inner_text("#toast").lower() and state()["content"]["transfers"][1]["price"] == 160000, pg2.inner_text("#toast"))
    pg2.close()

    # --- history, language, phone ---
    pg.click(".chip[data-sec=history]"); pg.wait_for_timeout(150)
    h = pg.inner_text("#app")
    check("E14 History lists every save with a plain summary (the Wi-Fi password itself is never shown)", "Version 6" in h and "Rp 350.000 → Rp 375.000" in h and "Wi-Fi sign-in password changed" in h and "sagan2027" not in h, h[:300])
    pg.click("#l-id"); pg.wait_for_timeout(150)
    check("E15 the page switches to Bahasa Indonesia", "Riwayat" in pg.inner_text(".chips") and "Info hotel" in pg.inner_text(".chips") and pg.evaluate("document.documentElement.lang") == "id")
    pg.click("#l-en"); pg.wait_for_timeout(100)
    ph = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, http_credentials={"username": "staff", "password": STAFF}).new_page()
    ph.goto(BASE + "/staff/content"); ph.wait_for_timeout(600)
    for sec in ("facts", "promos", "tabs", "transfers", "history"):
        ph.click(f".chip[data-sec={sec}]"); ph.wait_for_timeout(100)
        check(f"E16 on a phone the {sec} section fits the width (no sideways scrolling)", ph.evaluate("document.documentElement.scrollWidth") <= 392, ph.evaluate("document.documentElement.scrollWidth"))
    ph.click(".chip[data-sec=promos]"); ph.screenshot(path=f"{shots}/content_phone.png", full_page=False)
    ph.close()

    # ============ the TV that was already running picks it all up ============
    tv.evaluate("contentLoad()"); tv.wait_for_timeout(600)
    check("T1 the running TV now has the content version and the new promotions (Alaya Spa hidden)", tv.evaluate("C.crev") == state()["content"]["rev"] and tv.evaluate("S.pl.map(p=>p[0]).join('|')") == "Jogja Heritage Breakfast|Sunset Rooftop Happy Hour", tv.evaluate("S.pl.map(p=>p[0]).join('|')"))
    tv.evaluate("A.wifi()"); tv.wait_for_timeout(150)
    check("T2 the Wi-Fi screen shows the new sign-in password", "sagan2027" in tv.inner_text("#box"))
    tv.evaluate("closeM();transferDlg()"); tv.wait_for_timeout(150)
    box = tv.inner_text("#box")
    check("T3 the transfer booking shows the new prices", "Rp375.000" in box and "Rp160.000" in box, box[:200])
    tv.evaluate("closeM();S.tab=0;show('in')"); tv.wait_for_timeout(150)
    check("T4 Hotel Info shows the new entry", "Business Centre" in tv.inner_text("#in"))
    tv.evaluate("S.lang='id';applyLang();S.tab=0;show('in')"); tv.wait_for_timeout(150)
    check("T5 in Bahasa Indonesia the staff's Indonesian texts are used", "Pusat Bisnis" in tv.inner_text("#in") and tv.evaluate("t('Sunset Rooftop Happy Hour')") == "Happy Hour Rooftop" and tv.evaluate("t('Two for one, 17:00–19:00')") == "Beli satu gratis satu, 17.00–19.00")
    tv.evaluate("S.lang='en';applyLang();show('home');home()"); tv.wait_for_timeout(100)
    tv.evaluate("A.wa()"); s = state()
    req = urllib.request.Request(BASE + "/staff/api/content", data=json.dumps({"op": "save", "section": "facts", "was": s["content"]["facts"], "value": {**s["content"]["facts"], "tel": "(0274) 555-0100"}}).encode(), headers={"Authorization": AUTH, "Content-Type": "application/json", "X-Staff": "1"}, method="POST")
    urllib.request.urlopen(req, timeout=5)
    tv.evaluate("contentLoad()"); tv.wait_for_timeout(500)
    check("T6 a change that arrives while a dialog is open waits, so the dialog does not change under the guest", "(0274) 000-0000" in tv.inner_text("#box") and tv.evaluate("PCN!==null"))
    tv.evaluate("closeM()"); tv.wait_for_timeout(150)
    check("T7 when the dialog closes the change is applied", tv.evaluate("C.hotel.tel") == "(0274) 555-0100" and tv.evaluate("PCN===null"))
    tv.evaluate("contentLoad()"); tv.wait_for_timeout(400)
    check("T8 a TV that is up to date is told 'same' and changes nothing", tv.evaluate("C.crev") == state()["content"]["rev"])
    check("T9 the TV page had no JavaScript errors", not tv.errs, tv.errs)
    tv.close()

    # ============ the copy kept on the TV ============
    def tv_android(api, cache=None):
        mock = ("window.__cache=%s;window.__prefs=%s;window.Android={launch(p){return true},inputs(){return '[]'},openSystem(k){return true},isStaff(){return false},setDnd(v){},setPref(k,v){__prefs[k]=v},installed(p){return true},hasLive(p){return false},openLive(p){return true},cfg(k){return __prefs[k]||''},reload(){},"
                "getCache(n){return __cache[n]||''},setCache(n,j){__cache[n]=j}};" % (json.dumps(cache or {}), json.dumps({"api": api, "token": TOK})))
        c = b.new_context(viewport={"width": 1366, "height": 768}); c.add_init_script(mock)
        pg = c.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        pg.goto("file://" + PAGE + "?kiosk=1&room=0516"); pg.wait_for_timeout(1200); return pg
    pa = tv_android(BASE)
    saved = pa.evaluate("__cache.content||''")
    check("C1 the content from the server is saved on the TV", bool(saved) and json.loads(saved)["rev"] == pa.evaluate("C.crev"), saved[:80])
    pa.close()
    pb = tv_android("http://127.0.0.1:1", {"content": saved})
    check("C2 a TV that starts while the server is down shows the saved content, not the built-in one", pb.evaluate("S.pl.map(p=>p[0]).join('|')") == "Jogja Heritage Breakfast|Sunset Rooftop Happy Hour" and pb.evaluate("C.hotel.portal.pass") == "sagan2027" and pb.evaluate("CST") == "server not answering", pb.evaluate("CST"))
    pb.evaluate("S.lang='id';applyLang()")
    check("C3 …with the Indonesian texts too, and no JavaScript errors", pb.evaluate("t('Sunset Rooftop Happy Hour')") == "Happy Hour Rooftop" and not pb.errs, pb.errs)
    pb.close()
    pc = tv_android("http://127.0.0.1:1", {"content": "{not json"})
    check("C4 a damaged saved copy is ignored: the TV starts with its built-in content", pc.evaluate("S.pl.map(p=>p[0]).join('|')") == "Jogja Heritage Breakfast|Alaya Spa" and not pc.errs, pc.errs)
    pc.close()

    # ============ restore ============
    pg.click(".chip[data-sec=history]"); pg.wait_for_timeout(150)
    btn = pg.locator("[data-restore='1']"); btn.click(); pg.wait_for_timeout(100)
    check("R1 Restore asks for a second tap", "Tap again" in btn.inner_text())
    btn.click(); pg.wait_for_timeout(600)
    s = state()
    check("R2 restoring version 1 puts the built-in content back as a new version", s["content"]["promos"][1]["hidden"] is False and len(s["content"]["promos"]) == 4 and s["content"]["transfers"][0]["price"] == 350000 and "Restored version 1" in s["history"][0]["summary"])
    pg.screenshot(path=f"{shots}/content_history.png", full_page=True)
    check("E17 the content page had no JavaScript errors", not errs, errs)
    b.close()

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
