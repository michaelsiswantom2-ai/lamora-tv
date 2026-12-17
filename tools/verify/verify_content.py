"""The hotel content editor in a real browser against the real server, and the TV page reading the content from it
(including transfer prices billed by the server, the train tab, the TV count, the Indonesian page, and the Request Service tiles,
Home app tiles and payment methods staff keep there).
Usage: verify_content.py <project dir> <built TV page> <shots dir>"""
import atexit, base64, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime, timedelta, timezone
import cv2, numpy as np
from playwright.sync_api import sync_playwright

proj, PAGE, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:240]) if x != "" else ""))

DATA = tempfile.mkdtemp(prefix="content-ui-")
PORT = "8957"; BASE = f"http://127.0.0.1:{PORT}"
TOK = "tv-token-0516-aaaaaaaa"; STAFF = "staffpass-123"
json.dump({"0516": hashlib.sha256(TOK.encode()).hexdigest()}, open(DATA + "/tokens.json", "w"))
json.dump({"YIA Airport": 375000, "Tugu Railway Station": 95000}, open(DATA + "/transfer.json", "w"))   # the prices the server bills before the editor takes them over
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD=STAFF, RATE_PER_MIN="1000")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(60):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)
AUTH = "Basic " + base64.b64encode(f"staff:{STAFF}".encode()).decode()
def api(path):
    return json.load(urllib.request.urlopen(urllib.request.Request(BASE + path, headers={"Authorization": AUTH}), timeout=5))

# a logo as a phone or designer would send it: big, with a transparent background
LOGO = os.path.join(DATA, "logo-upload.png")
im = np.zeros((500, 1400, 4), np.uint8); cv2.putText(im, "LAMORA", (60, 330), cv2.FONT_HERSHEY_SIMPLEX, 9, (60, 200, 230, 255), 28); cv2.imwrite(LOGO, im)

def jk_utc(hh, mm):   # the UTC instant that is hh:mm in Jakarta, so the test does not depend on when it runs
    return datetime(2026, 11, 26, hh, mm, tzinfo=timezone(timedelta(hours=7))).astimezone(timezone.utc)
TVQ = f"?kiosk=1&room=0516&api={BASE}&token={TOK}"
PROMOS = "S.pl.map(p=>p[0])"

with sync_playwright() as p:
    b = p.chromium.launch()
    def tvpage(q="", at=None, init=""):
        ctx = b.new_context(viewport={"width": 1366, "height": 768})
        if at is not None: ctx.clock.set_fixed_time(at)
        if init: ctx.add_init_script(init)
        pg = ctx.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        pg.goto("file://" + PAGE + TVQ + q); pg.wait_for_timeout(900); return pg

    # ============ the starting content is what the page has built in (they must not drift apart) ============
    ex = json.load(open(proj + "/server/content.example.json", encoding="utf-8"))
    t0 = b.new_page(); t0.goto("file://" + PAGE + "?kiosk=1"); t0.wait_for_timeout(300)
    built = t0.evaluate("({h:C.hotel,promo:C.promo.concat(C.promoEve).map(p=>p.slice(0,4)),tabs:C.tabs.map(t=>[t[0],t[1].map(i=>[i[0],i[1],!!i[2]]),trainTab(t)]),msg:C.guest.msg,k:C.kitchen,bf:F.breakfast,tr:C.transfer,req:C.req,rcat:C.rcat,apps:C.apps,pay:C.pay})")
    t0.close()
    same = (built["h"]["name"] == ex["hotel"]["name"] and built["h"]["ssid"] == ex["wifi"]["ssid"] and built["msg"] == ex["welcome"]["en"] and built["bf"] == ex["hours"]["breakfast"]
            and built["k"] == {"open": ex["hours"]["kitchenOpen"], "close": ex["hours"]["kitchenClose"]}
            and built["promo"] == [[x["title"], x["text"], x["dept"], x["ask"]] for x in ex["promos"]]
            and built["tabs"] == [[t["name"], [[i["title"], i["text"], i["map"]] for i in t["items"]], t["trains"]] for t in ex["tabs"]]
            and built["tr"] == [[x["dest"], x["price"]] for x in ex["transfers"]]
            and built["rcat"] == ["All"] + [g["name"] for g in ex["requests"]["groups"]]
            and built["req"] == [[next(g["name"] for g in ex["requests"]["groups"] if g["id"] == r["group"]), r["icon"], r["title"], r["text"], r["dept"]] + ([r["kind"]] if r["kind"] else []) for r in ex["requests"]["items"]]
            and built["apps"] == [[a["label"], a["pkg"], "@live" if a["open"] == "live" else a["input"]] for a in ex["apps"]]
            and built["pay"] == [[m["method"], m["label"], "online" if m["method"] in ("qris", "ovo", "shopeepay", "gopay", "dana") else "room"] for m in ex["payments"]])
    check("T0 server/content.example.json (what 'Start' loads) matches the text built into the page; update both together", same)

    # ============ the TV before the content is managed on the server ============
    tv = tvpage()
    check("T1 with nothing managed on the server, the TV shows its built-in name and promotions", tv.inner_text("#brand") == "LAMORA SAGAN" and tv.evaluate(PROMOS) == ["Jogja Heritage Breakfast", "Alaya Spa"], tv.evaluate(PROMOS))

    # ============ the editor ============
    ctx = b.new_context(viewport={"width": 1280, "height": 900}, http_credentials={"username": "staff", "password": STAFF})
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: m.type == "error" and "Failed to load resource" not in m.text and errs.append(m.text))   # the refused saves below are on purpose
    pg.on("dialog", lambda d: d.accept())
    pg.goto(BASE + "/staff/content"); pg.wait_for_timeout(500)
    check("E1 nothing managed yet: the page explains it and offers to start from what the TVs show", pg.locator("#start").count() == 1 and "built into the app" in pg.inner_text("main") and pg.locator("#save").is_hidden())
    pg.screenshot(path=f"{shots}/content_empty.png")
    pg.click("#start"); pg.wait_for_timeout(600)
    check("E2 after starting, the form is filled with what the TVs showed", pg.input_value("[data-k='hotel.name']") == "LAMORA SAGAN" and pg.input_value("[data-k='wifi.ssid']") == "Lamora Sagan Yogyakarta" and pg.locator("#promos .it").count() == 4 and pg.locator("#tabs .chip[data-tab]").count() == 6 and "Version 1" in pg.inner_text("#h-sub"))
    check("E3 Save is off until something changes", pg.is_disabled("#save") and pg.locator("#dirty").is_hidden())
    check("E3b the transfer prices start from what the server bills today (its old price file), so nothing jumps", pg.evaluate("D.transfers.map(d=>[d.dest,d.price])") == [["YIA Airport", 375000], ["Tugu Railway Station", 95000]] and pg.locator("#trs .it").count() == 2)
    check("E3c the page counts the TVs that show this version (the TV above has not loaded it yet)", pg.inner_text("#tvn") == "0 of 1 TVs show this version.", pg.inner_text("#tvn"))
    pg.screenshot(path=f"{shots}/content_form.png", full_page=True)

    # --- hotel name, Wi-Fi, welcome, hours ---
    pg.fill("[data-k='hotel.name']", "Lamora Sagan Hotel")
    check("E4 typing marks the page as changed and turns Save on", pg.is_enabled("#save") and pg.locator("#dirty").is_visible())
    pg.fill("[data-k='wifi.ssid']", "Lamora Guest"); pg.fill("[data-k='wifi.pass']", "jogja2026")
    pg.fill("[data-k='welcome.en']", "Welcome to Lamora Sagan. Enjoy your stay in Jogja!"); pg.fill("[data-k='welcome.id']", "Selamat datang di Lamora Sagan. Selamat menikmati Jogja!")
    pg.fill("[data-k='hours.kitchenOpen']", "07:00"); pg.fill("[data-k='hours.kitchenClose']", "22:00")

    # --- logo ---
    pg.set_input_files("#lgfile", LOGO); pg.wait_for_timeout(1200)
    lg = pg.evaluate("D.hotel.logo")
    check("E5 a large logo is resized on the device, uploaded, and previewed on a light and a dark box (day and night themes)", bool(lg) and lg.endswith(".png") and pg.locator(".lgbox img").count() == 2 and pg.evaluate("document.querySelector('#lgbox img').naturalWidth") == 600 and "Press Save" in pg.inner_text("#toast"), lg)

    # --- promotions: add one, hide one, make one open the transfer booking ---
    pg.click("#addpromo"); pg.wait_for_timeout(150)
    k = "promos.4"
    check("E6 'Add a promotion' adds an empty card and puts the cursor in its title", pg.locator("#promos .it").count() == 5 and pg.evaluate("document.activeElement.dataset.k") == k + ".title")
    pg.fill(f"[data-k='{k}.title']", "Happy hour"); pg.fill(f"[data-k='{k}.titleId']", "Jam bahagia")
    pg.fill(f"[data-k='{k}.text']", "Two drinks for one at the pool bar, 17:00–19:00"); pg.fill(f"[data-k='{k}.textId']", "Beli satu gratis satu di bar kolam, 17:00–19:00")
    pg.select_option(f"[data-k='{k}.dept']", "FnB")
    check("E7 the card's heading follows the title while typing", pg.locator("#promos .it").nth(4).locator(".ith b").inner_text() == "Happy hour")
    pg.check("[data-k='promos.1.hidden']"); pg.wait_for_timeout(100)
    check("E8 hiding a promotion greys its card and says so", "hidden" in pg.locator("#promos .it").nth(1).inner_text() and "dim" in pg.locator("#promos .it").nth(1).get_attribute("class"))
    pg.locator("[data-up='promos:4']").click(); pg.wait_for_timeout(100)
    check("E9 the up arrow moves a promotion up", pg.evaluate("D.promos.map(p=>p.title)")[3] == "Happy hour")
    pg.locator("[data-del='promos:0']").click(); pg.wait_for_timeout(100)
    check("E10 delete needs a second press", pg.locator("#promos .it").count() == 5 and "Delete?" in pg.locator("[data-del='promos:0']").inner_text())
    pg.locator("[data-del='promos:0']").click(); pg.wait_for_timeout(100)
    check("E10b the second press deletes it", pg.locator("#promos .it").count() == 4 and "Jogja Heritage Breakfast" not in pg.evaluate("D.promos.map(p=>p.title)").__str__())

    # --- Hotel Info: a new line in the first tab, a new tab ---
    pg.click("#additem"); pg.wait_for_timeout(150)
    n = pg.evaluate("D.tabs[0].items.length") - 1
    pg.fill(f"[data-k='tabs.0.items.{n}.title']", "Rooftop bar"); pg.fill(f"[data-k='tabs.0.items.{n}.titleId']", "Bar atap")
    pg.fill(f"[data-k='tabs.0.items.{n}.text']", "Level 8 · 17:00–23:00")
    pg.click("#addtab"); pg.wait_for_timeout(150)
    pg.fill("[data-k='tabs.6.name']", "Kids"); pg.click("#additem"); pg.fill("[data-k='tabs.6.items.0.title']", "Kids club"); pg.fill("[data-k='tabs.6.items.0.text']", "Daily 09:00–17:00")
    check("E11 a new tab appears as a chip named as you type", pg.locator("#tabs .chip[data-tab='6']").inner_text() == "Kids")
    # --- the tab that lists the trains: renamed, and only one at a time ---
    pg.click("#tabs .chip[data-tab='5']"); pg.wait_for_timeout(100)
    on5 = pg.is_checked("[data-k='tabs.5.trains']")
    pg.fill("[data-k='tabs.5.name']", "Transport")
    pg.click("#tabs .chip[data-tab='0']"); pg.check("[data-k='tabs.0.trains']"); pg.wait_for_timeout(100)
    one = pg.evaluate("D.tabs.map(t=>t.trains)")
    pg.uncheck("[data-k='tabs.0.trains']"); pg.click("#tabs .chip[data-tab='5']"); pg.check("[data-k='tabs.5.trains']")
    check("E11b the train times tick box: on for Getting Around, and ticking another tab unticks it (only one tab lists the trains)", on5 and one == [True, False, False, False, False, False, False] and pg.evaluate("D.tabs.map(t=>t.trains)") == [False, False, False, False, False, True, False], one)
    # --- transfer prices ---
    pg.fill("[data-k='transfers.0.price']", "400.000"); pg.wait_for_timeout(50)
    check("E11c a price typed with dots is read as whole rupiah and shown on the card", pg.evaluate("D.transfers[0].price") == 400000 and "Rp 400.000" in pg.locator("#trs .it").nth(0).locator(".ith b").inner_text())
    pg.check("[data-k='transfers.1.hidden']"); pg.wait_for_timeout(50)
    pg.click("#addtr"); pg.wait_for_timeout(100)
    check("E11d Add a destination puts the cursor in its name", pg.evaluate("document.activeElement.dataset.k") == "transfers.2.dest")
    pg.fill("[data-k='transfers.2.dest']", "Prambanan Temple"); pg.fill("[data-k='transfers.2.destId']", "Candi Prambanan"); pg.fill("[data-k='transfers.2.price']", "450000")
    check("E11e the new destination's heading follows its name and price while typing", pg.locator("#trs .it").nth(2).locator(".ith b").inner_text() == "Prambanan Temple · Rp 450.000")
    # --- Request Service tiles: groups, a priced request, a hidden one ---
    check("E22 Request Service, app tiles and payments are on the page: 6 group rows, 14 requests on one line each, 5 app tiles, 9 payment methods in two groups",
          pg.locator("#rqs .r1").count() == 6 and pg.locator("#rqs .it").count() == 14 and pg.locator("#rqs .it input").count() == 0 and pg.locator("#aps .it").count() == 5
          and pg.locator("#pys .r1").count() == 9 and pg.locator("#pys h3").all_inner_texts() == ["Paid at the room or on the bill", "Paid online with the phone"])
    pg.fill("[data-k='requests.groups.0.name']", "Room care")
    check("E23 renaming a group renames it on its requests' lines as you type", pg.locator("#rqs .it").nth(0).locator(".ith b").inner_text() == "🧺 Change linen · Room care", pg.locator("#rqs .it").nth(0).locator(".ith b").inner_text())
    pg.locator("[data-del='groups:5']").click(); pg.wait_for_timeout(100)
    check("E24 a group that still has requests cannot be deleted; the page says what to do", pg.locator("#rqs .r1").count() == 6 and "Move the requests in this group" in pg.inner_text("#toast"))
    pg.click("#addgroup"); pg.wait_for_timeout(100)
    check("E25 Add a group puts the cursor in its name", pg.evaluate("document.activeElement.dataset.k") == "requests.groups.6.name")
    pg.fill("[data-k='requests.groups.6.name']", "Extras"); pg.fill("[data-k='requests.groups.6.nameId']", "Tambahan")
    pg.click("#addreq"); pg.wait_for_timeout(100)
    k = "requests.items.14"
    check("E26 Add a request opens it with the cursor in its title, in the last group", pg.evaluate("document.activeElement.dataset.k") == k + ".title" and pg.input_value(f"[data-k='{k}.group']") == pg.evaluate("D.requests.groups[6].id"))
    pg.fill(f"[data-k='{k}.icon']", "🛏️"); pg.fill(f"[data-k='{k}.title']", "Extra bed"); pg.fill(f"[data-k='{k}.titleId']", "Tempat tidur tambahan")
    pg.fill(f"[data-k='{k}.text']", "A rollaway bed, per night."); pg.fill(f"[data-k='{k}.textId']", "Tempat tidur lipat, per malam.")
    pg.select_option(f"[data-k='{k}.dept']", "Housekeeping"); pg.fill(f"[data-k='{k}.price']", "200.000")
    check("E27 the request's line follows its icon, title, group and price while typing", pg.locator("#rqs .it").nth(14).locator(".ith b").inner_text() == "🛏️ Extra bed · Extras · Rp 200.000" and pg.evaluate("D.requests.items[14].price") == 200000, pg.locator("#rqs .it").nth(14).locator(".ith b").inner_text())
    pg.locator("[data-ed='5']").click(); pg.wait_for_timeout(100)
    pg.check("[data-k='requests.items.5.hidden']"); pg.wait_for_timeout(100)
    check("E28 Edit opens a request; hiding it greys its line and says so", "hidden" in pg.locator("#rqs .it").nth(5).inner_text() and "dim" in pg.locator("#rqs .it").nth(5).get_attribute("class"))
    pg.locator("[data-ed='7']").click(); pg.wait_for_timeout(100)
    check("E29 the wake-up call opens its own screen: no department and no price to fill in", pg.locator("[data-k='requests.items.7.kind']").input_value() == "@wake" and pg.locator("[data-k='requests.items.7.price']").count() == 0 and pg.locator("[data-k='requests.items.7.dept']").count() == 0)
    # --- app tiles: a pasted Google Play address, moved to the front; one hidden ---
    pg.click("#addapp"); pg.wait_for_timeout(100)
    pg.fill("[data-k='apps.5.label']", "Vidio"); pg.fill("[data-k='apps.5.pkg']", "https://play.google.com/store/apps/details?id=com.vidio.android.tv&hl=en")
    check("E30 a pasted Google Play address becomes the package name", pg.input_value("[data-k='apps.5.pkg']") == "com.vidio.android.tv" and pg.evaluate("D.apps[5].pkg") == "com.vidio.android.tv")
    for i in range(5, 0, -1): pg.locator(f"[data-up='apps:{i}']").click(); pg.wait_for_timeout(50)
    pg.check("[data-k='apps.3.hidden']")
    pg.select_option("[data-k='apps.4.open']", "input"); pg.wait_for_timeout(100)
    check("E31 the up arrow moves a tile to the front; an HDMI tile asks for the input's id instead of a package", pg.evaluate("D.apps.map(a=>a.label)") == ["Vidio", "Live TV", "Spotify", "Prime Video", "Netflix", "YouTube"] and pg.locator("[data-k='apps.4.input']").count() == 1 and pg.locator("[data-k='apps.4.pkg']").count() == 0)
    pg.select_option("[data-k='apps.4.open']", "app"); pg.wait_for_timeout(100)
    # --- payment methods: one hidden, one renamed ---
    pg.check("[data-k='payments.5.hidden']"); pg.fill("[data-k='payments.3.label']", "Room bill"); pg.fill("[data-k='payments.3.labelId']", "Tagihan kamar")
    check("E32 a payment method moves only within its group (the first of each cannot go up), and cannot be deleted, only hidden",
          pg.is_disabled("[data-up='pays:0']") and pg.is_disabled("[data-up='pays:4']") and pg.is_disabled("[data-dn='pays:3']") and pg.locator("[data-del^='pays:']").count() == 0 and pg.evaluate("D.payments[5].method+D.payments[5].hidden") == "ovotrue")
    pg.screenshot(path=f"{shots}/content_edited.png", full_page=True)

    pg.click("#save"); pg.wait_for_timeout(800)
    st = api("/staff/api/content")
    check("E12 Save sends it all: version 2, the toast says when the TVs show it, Save turns off again", st["content"]["rev"] == 2 and "within 2 minutes" in pg.inner_text("#toast") and pg.is_disabled("#save") and "Version 2" in pg.inner_text("#h-sub"), pg.inner_text("#toast"))
    check("E13 the history on the page says what changed", "hotel details" in pg.inner_text("#hist") and "new logo" in pg.inner_text("#hist") and pg.locator("[data-restore='1']").count() == 1)
    check("E13c ... and the Request Service, app tiles and payment methods, with the new request's price", "Request Service, app tiles, payment methods" in pg.inner_text("#hist") and "new request Extra bed Rp 200.000" in pg.inner_text("#hist"), pg.inner_text("#hist")[:300])
    check("E13d after saving, every request is on one line again", pg.locator("#rqs .it input").count() == 0 and pg.locator("#rqs .it").count() == 15)
    check("E13b ... including each transfer price change", "transfer prices" in pg.inner_text("#hist") and "YIA Airport Rp 375.000 → Rp 400.000" in pg.inner_text("#hist") and "new destination Prambanan Temple Rp 450.000" in pg.inner_text("#hist"), pg.inner_text("#hist")[:300])

    # --- a mistake is explained and nothing is lost ---
    pg.fill("[data-k='hotel.name']", ""); pg.click("#save"); pg.wait_for_timeout(400)
    check("E14 an empty hotel name is refused with a red message, the change stays on the page", "needs a name" in pg.inner_text("#toast") and "bad" in pg.get_attribute("#toast", "class") and pg.is_enabled("#save") and api("/staff/api/content")["content"]["hotel"]["name"] == "Lamora Sagan Hotel")
    pg.fill("[data-k='hotel.name']", "Lamora Sagan Hotel")
    # someone else saves in between
    other = ctx.new_page(); other.goto(BASE + "/staff/content"); other.wait_for_timeout(400); other.fill("[data-k='hotel.city']", "Jogja"); other.click("#save"); other.wait_for_timeout(500); other.close()
    pg.fill("[data-k='hotel.ig']", "@lamora"); pg.click("#save"); pg.wait_for_timeout(400)
    check("E15 when someone else saved first, the page says to reload instead of overwriting their change", "Someone else saved" in pg.inner_text("#toast") and api("/staff/api/content")["content"]["hotel"]["city"] == "Jogja")
    pg.reload(); pg.wait_for_timeout(500)

    # --- phone ---
    ph = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, http_credentials={"username": "staff", "password": STAFF}).new_page()
    ph.goto(BASE + "/staff/content"); ph.wait_for_timeout(500)
    check("E16 on a phone the form fits the width (no sideways scrolling)", ph.evaluate("document.documentElement.scrollWidth<=innerWidth+1"), ph.evaluate("[document.documentElement.scrollWidth,innerWidth]"))
    ph.screenshot(path=f"{shots}/content_phone.png")
    # --- Bahasa Indonesia ---
    ph.on("dialog", lambda d: d.accept())   # the reload below leaves a refused change behind
    ph.click("#l-id"); ph.wait_for_timeout(200)
    check("E18 ID switches the page to Bahasa Indonesia (header, sections, labels), and it still fits a phone", ph.inner_text("#h-t") == "Konten hotel" and ph.inner_text("#save") == "Simpan dan kirim ke TV" and ph.inner_text("#s-tr h2") == "Antar-jemput bandara & stasiun" and ph.inner_text("#s-req h2") == "Permintaan Layanan" and ph.inner_text("#s-pay h2") == "Metode pembayaran" and "Dibayar online lewat ponsel" in ph.inner_text("#s-pay") and "Nama hotel" in ph.inner_text("#s-hotel") and ph.evaluate("document.documentElement.lang") == "id" and ph.evaluate("document.documentElement.scrollWidth<=innerWidth+1"))
    ph.screenshot(path=f"{shots}/content_phone_id.png")
    ph.fill("[data-k='hotel.name']", ""); ph.fill("[data-k='hotel.orderWa']", "0812 3456 7890"); ph.fill("[data-k='apps.1.pkg']", "bad package"); ph.click("#save"); ph.wait_for_timeout(400)
    check("E19 the server's reasons for refusing a save are shown in Indonesian too", "Hotel harus punya nama." in ph.inner_text("#toast") and "Nomor WhatsApp diawali kode negara" in ph.inner_text("#toast") and '"Live TV": nama paket tampaknya salah' in ph.inner_text("#toast"), ph.inner_text("#toast"))
    ph.reload(); ph.wait_for_timeout(500)
    check("E20 the language choice is remembered", ph.inner_text("#h-t") == "Konten hotel")
    check("E17 no script errors on the editor page", not errs, errs)

    # ============ the TV reads it ============
    tv.evaluate("contentLoad()"); tv.wait_for_timeout(700)
    check("T2 a TV that is already on picks up the change at its next check, and redraws Home", tv.inner_text("#brand") == "Lamora Sagan Hotel" and "Happy hour" in tv.evaluate(PROMOS))
    check("T2b the TV checks for changes every 2 minutes, and Diagnostics says where its content comes from", "contentLoad();setInterval(contentLoad,12e4)" in open(proj + "/web/index.html", encoding="utf-8").read() and tv.evaluate("CST") == "from the server")
    tv.evaluate("beat()"); tv.wait_for_timeout(300); pg.evaluate("refreshCount()"); pg.wait_for_timeout(300)
    check("E21 after the TV's heartbeat the editor counts it as showing the latest version", pg.inner_text("#tvn") == "1 of 1 TVs show this version.", pg.inner_text("#tvn"))
    tv2 = tvpage(at=jk_utc(12, 0))
    check("T3 after a restart the TV shows the new name, and the logo from the server", tv2.inner_text("#brand") == "Lamora Sagan Hotel" and tv2.locator("#logo img").count() == 1 and tv2.evaluate("document.querySelector('#logo img').naturalWidth") == 600 and "/content-img/" in tv2.get_attribute("#logo img", "src"))
    check("T4 promotions: the hidden one and the deleted one are gone, the new one is in (every day ones only)", tv2.evaluate(PROMOS) == ["Happy hour"], tv2.evaluate(PROMOS))
    check("T5 the welcome message on Home is the new one", "Enjoy your stay in Jogja" in tv2.inner_text("#msg"))
    tv2.screenshot(path=f"{shots}/content_tv_home.png")
    tv2.evaluate("A.wifi()"); tv2.wait_for_timeout(200)
    check("T6 the Wi-Fi screen shows the new network and password", "Lamora Guest" in tv2.inner_text("#box") and "jogja2026" in tv2.inner_text("#box"))
    tv2.evaluate("closeM()")
    tv2.evaluate("show('in')"); tv2.wait_for_timeout(200)
    check("T7 Hotel Info has the new tab and the new line", "Kids" in tv2.inner_text("#in .chips") and tv2.evaluate("C.tabs[0][1].some(x=>x[0]=='Rooftop bar')"))
    check("T7b the renamed train tab still lists the trains", tv2.evaluate("trainTab(C.tabs.find(t=>t[0]=='Transport'))") is True and tv2.evaluate("C.tabs.filter(trainTab).length") == 1)
    tv2.evaluate("transferDlg()"); tv2.wait_for_timeout(200)
    chips = tv2.locator("#box [data-tr^='dest:']").all_inner_texts()
    check("T13 the transfer booking offers the staff's destinations and prices, not the hidden one", chips == ["YIA Airport · Rp400.000", "Prambanan Temple · Rp450.000"], chips)
    pays = tv2.locator("#box [data-trpay]").all_inner_texts()
    check("T19 the guest is offered the staff's payment methods, in their order and names, without the hidden one", pays == ["Cash", "Credit card", "Debit card", "Room bill", "QRIS", "ShopeePay", "GoPay", "DANA"], pays)
    tv2.evaluate("C.transfer[1][1]=1000;S.tr.dest=1;bookTr()"); tv2.wait_for_timeout(600)
    od = [o for o in api("/staff/api/state")["orders"] if o.get("type") == "transfer"]
    check("T14 the server bills the staff's price even if a TV sends another one", any(o["dest"] == "Prambanan Temple" and o["total"] == 450000 for o in od), od[-1:])
    tv2.evaluate("closeM()")
    tv2.evaluate("show('home')"); tv2.evaluate("home()")
    tiles = tv2.locator("#tiles .tile").all_inner_texts()
    check("T16 Home shows the staff's app tiles in their order (the new one first, the hidden one gone), then Rate your stay", tiles[:5] == ["Vidio", "Live TV", "Spotify", "Netflix", "YouTube"] and "Rate your stay" in tiles[5] and len(tiles) == 6, tiles)
    tv2.evaluate("show('rq')"); tv2.wait_for_timeout(200)
    rqt = tv2.inner_text("#rq")
    check("T17 Request Service shows the renamed and the new group, the new priced request with its price, not the hidden request", "Room care" in tv2.inner_text("#rq .chips") and "Extras" in tv2.inner_text("#rq .chips") and "Weak Wi-Fi" not in rqt and "Extra bed" in rqt and "Extras · Rp200.000" in rqt, rqt[:300])
    tv2.screenshot(path=f"{shots}/content_tv_requests.png")
    tv2.evaluate("[...document.querySelectorAll('#rq [data-req]')].find(b=>b.textContent.includes('Extra bed')).click()"); tv2.wait_for_timeout(200)
    check("T18 a request with a price is confirmed first: the dialog shows the price and the remote's focus is on Send", tv2.evaluate("S.modal") == "rqp" and "Rp200.000" in tv2.inner_text("#box") and tv2.evaluate("'rqgo' in document.activeElement.dataset"), tv2.inner_text("#box")[:200])
    tv2.screenshot(path=f"{shots}/content_tv_request_price.png")
    tv2.keyboard.press("Enter"); tv2.wait_for_timeout(500)
    rq = api("/staff/api/state")["requests"]
    check("T18b Enter sends it: staff get the request with the price they set", tv2.evaluate("S.modal") is None and "Request sent" in tv2.inner_text("#toast") and any(r["title"] == "Extra bed" and r.get("price") == 200000 and r["dept"] == "Housekeeping" for r in rq), rq[:1])
    tv2.evaluate("show('home')"); tv2.evaluate("home()")
    tv2.evaluate("promo(0)"); tv2.wait_for_timeout(500)
    rq = api("/staff/api/state")["requests"]
    check("T8 pressing Book on the new promotion sends staff a request titled after it, to the department chosen", "Request sent" in tv2.inner_text("#toast") and any(r["title"] == "Happy hour" and r["dept"] == "FnB" and r["room"] == "0516" for r in rq), rq[:1])
    tv2.evaluate("closeM()")
    check("T9 no script errors on the TV", not tv2.errs and not tv.errs, tv2.errs + tv.errs)

    tv3 = tvpage("&lang=id", at=jk_utc(23, 0))
    check("T10 in Bahasa Indonesia the TV shows the Indonesian texts the staff typed", "Selamat menikmati Jogja" in tv3.inner_text("#msg") and "Jam bahagia" in tv3.inner_text("#wd"), tv3.inner_text("#wd")[:100])
    tv3.evaluate("show('rs')"); tv3.wait_for_timeout(200)
    check("T11 the new kitchen hours apply: at 23:00 the kitchen is closed and says it opens at 07:00", tv3.evaluate("kitchenOpen()") is False and "07:00" in tv3.evaluate("closedMsg()"))
    tv3.evaluate("closeM();transferDlg()"); tv3.wait_for_timeout(200)
    check("T15 in Bahasa Indonesia the destination shows the Indonesian name staff typed", "Candi Prambanan" in tv3.inner_text("#box"), tv3.inner_text("#box")[:200])
    check("T20 ... and the payment method's Indonesian name", "Tagihan kamar" in tv3.inner_text("#box"), tv3.locator("#box [data-trpay]").all_inner_texts())
    tv3.evaluate("closeM();show('rq')"); tv3.wait_for_timeout(200)
    check("T21 in Bahasa Indonesia Request Service shows the Indonesian group and request names staff typed", "Tambahan" in tv3.inner_text("#rq .chips") and "Tempat tidur tambahan" in tv3.inner_text("#rq"), tv3.inner_text("#rq")[:300])
    tv3.evaluate("closeM()")

    # ============ the TV keeps the last good copy ============
    cached = json.dumps(json.dumps(api("/staff/api/content")["content"] and json.load(urllib.request.urlopen(urllib.request.Request(BASE + "/content", headers={"Authorization": "Bearer " + TOK})))))
    stub = "window.Android={cfg:k=>({room:'0516',api:'http://127.0.0.1:9',token:'x'})[k]||'',getCache:n=>n=='content'?" + cached + ":'',setCache:()=>{},installed:()=>true,hasLive:()=>true};"
    tv4 = tvpage(init=stub)
    check("T12 a TV that starts while the server cannot be reached shows the last content it got (kept on the TV)", tv4.inner_text("#brand") == "Lamora Sagan Hotel" and tv4.evaluate(PROMOS) == ["Happy hour"], tv4.inner_text("#brand"))

    # ============ restore ============
    tv.evaluate("show('home');home();transferDlg()"); tv.wait_for_timeout(200)
    pg.locator("[data-restore='1']").click(); pg.wait_for_timeout(700)
    tv.evaluate("contentLoad()"); tv.wait_for_timeout(700)
    check("R1 putting back version 1 on the editor puts the old name back on the TVs", "back on the TVs" in pg.inner_text("#toast") and tv.inner_text("#brand") == "LAMORA SAGAN")
    check("R2b ... and the payment methods they see (OVO comes back only after the dialog closes)", tv.evaluate("!C.pay.some(p=>p[0]=='ovo')&&PPY.some(p=>p[0]=='ovo')"))
    check("R2 a guest who is booking a transfer keeps the prices they see until they close the dialog; then the new ones apply", tv.evaluate("C.transfer[0][1]") == 400000 and tv.evaluate("closeM(),C.transfer.map(d=>d[1])") == [375000, 95000], tv.evaluate("C.transfer"))
    check("R2c the old payment methods and request tiles are back", tv.evaluate("C.pay.some(p=>p[0]=='ovo')&&C.pay.some(p=>p[1]=='Charge to room')&&C.req.some(r=>r[2]=='Weak Wi-Fi')&&!C.req.some(r=>r[2]=='Extra bed')"))
    tv.evaluate("C.transfer=[]"); tv.evaluate("transferDlg()"); tv.wait_for_timeout(100)
    check("R3 with no destination offered, the TV asks the guest to call the front desk instead of an empty booking", tv.evaluate("S.modal") != "tr" and "call the front desk" in tv.inner_text("#toast"), tv.inner_text("#toast"))
    check("R4 no script errors on the TV", not tv.errs, tv.errs)
    b.close()

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
