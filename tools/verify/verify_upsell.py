"""Late check-out and room upgrades in real browsers against the real server: staff set the offers on /staff/content, the guest asks on the
TV with the remote (D-pad), the front desk confirms or declines on /staff/rooms, the guest sees the answer, and the sales report counts it.
Usage: verify_upsell.py <project dir> <built TV page> <shots dir>

The TV page's clock is fixed to a time of day on the server's own date (Yogyakarta time), so what is offered never depends on when the
test runs; every date on screen is compared with the one the server gave."""
import atexit, base64, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

proj, PAGE, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:300]) if x != "" and not ok else ""))

DATA = tempfile.mkdtemp(prefix="upsell-ui-"); PORT = "8971"; BASE = f"http://127.0.0.1:{PORT}"; STAFF = "staffpass-123"
TOK = {"0516": "tv-token-0516-aaaaaaaa", "0517": "tv-token-0517-bbbbbbbb"}
json.dump({k: hashlib.sha256(v.encode()).hexdigest() for k, v in TOK.items()}, open(DATA + "/tokens.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD=STAFF, RATE_PER_MIN="1000", BACKUP_DAYS="0")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(80):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)
AUTH = {"Authorization": "Basic " + base64.b64encode(f"staff:{STAFF}".encode()).decode()}
def api(path, body=None, token=None):
    h = {"Authorization": "Bearer " + token} if token else dict(AUTH)
    if body is not None: h.update({"Content-Type": "application/json", "X-Staff": "1"})
    rq = urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(), headers=h, method="GET" if body is None else "POST")
    try: return json.loads(urllib.request.urlopen(rq).read())
    except urllib.error.HTTPError as e: return {"_status": e.code, **json.loads(e.read() or b"{}")}

today = api("/guest", token=TOK["0516"])["today"]
day = lambda n: (datetime.fromisoformat(today) + timedelta(days=n)).strftime("%Y-%m-%d")
MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
short = lambda d: f"{int(d[8:10])} {MON[int(d[5:7]) - 1]}"
def jk(hh, mm):   # hh:mm today in Yogyakarta (UTC+7), as a UTC instant for the TV page's fixed clock
    return datetime.fromisoformat(today).replace(hour=hh, minute=mm, tzinfo=timezone(timedelta(hours=7))).astimezone(timezone.utc)

api("/staff/api/rooms/0516/checkin", {"guest": "Michael Siswanto", "sal": "Mr.", "lang": "en", "arrive": today, "depart": day(2)})
api("/staff/api/rooms/0517/checkin", {"guest": "Siti Rahayu", "sal": "Ibu", "lang": "id", "arrive": day(-2), "depart": today})

MOCK = """window.__i18n=[];window.__prefs=%s;
window.Android={launch(p){return true},inputs(){return '[]'},openSystem(k){return true},isStaff(){return false},setDnd(v){},
 setPref(k,v){__prefs[k]=v},installed(p){return true},hasLive(p){return false},openLive(p){return true},cfg(k){return __prefs[k]||''},reload(){}};"""

with sync_playwright() as p:
    b = p.chromium.launch()
    def until(pg, js, ms=5000):   # staff pages forbid eval (CSP), so poll from here
        end = time.time() + ms / 1000
        while not pg.evaluate(js):
            if time.time() > end: raise TimeoutError(js)
            time.sleep(.05)
    def staff_page(w, hgt, path, lang="en", **kw):
        c = b.new_context(viewport={"width": w, "height": hgt}, http_credentials={"username": "staff", "password": STAFF}, locale="en-GB", **kw)
        c.add_init_script("window.__i18n=[];try{localStorage.setItem('lang','%s')}catch(e){}" % lang)
        pg = c.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        pg.goto(BASE + path); pg.wait_for_timeout(600); return pg
    def tv_page(room, w=960, hgt=540, scale=2, at=(10, 0)):
        c = b.new_context(viewport={"width": w, "height": hgt}, device_scale_factor=scale)
        c.add_init_script(MOCK % json.dumps({"api": BASE, "token": TOK[room]}))
        c.clock.set_fixed_time(jk(*at))
        pg = c.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        pg.goto("file://" + PAGE + f"?kiosk=1&room={room}"); pg.wait_for_timeout(500)
        pg.evaluate("guestSync()"); pg.evaluate("contentLoad()"); pg.wait_for_timeout(500)
        return pg
    box = lambda pg: pg.inner_text("#box") if pg.evaluate("!!S.modal") else ""
    def tile(pg, title):   # open Request Service and press the tile (the page's own click: focus scrolling moves cards)
        pg.evaluate("closeM();show('rq')"); i = pg.evaluate("C.req.map(r=>r[2])").index(title)
        pg.evaluate("document.querySelector('[data-req=\"%d\"]').click()" % i); pg.wait_for_timeout(250)
    fits = lambda pg: pg.evaluate("(()=>{const b=document.querySelector('#box').getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight+1&&b.right<=innerWidth+1&&b.left>=0})()")
    seen = lambda pg, sel: pg.evaluate("(()=>{const e=document.querySelector('%s');if(!e)return false;const r=e.getBoundingClientRect(),q=document.querySelector('#box').getBoundingClientRect();return r.top>=q.top-1&&r.bottom<=q.bottom+1})()" % sel)

    # ============ staff set the offers on /staff/content ============
    print("--- the hotel content editor")
    ed = staff_page(1366, 768, "/staff/content")
    ed.click("#start"); until(ed, "!!document.querySelector('#s-up')")
    check("E1 the editor has a Late check-out & upgrades section, not offered yet, with one button to start", "Not offered yet" in ed.inner_text("#s-up") and ed.locator("#upstart").count() == 1 and ed.locator("nav.jump a[href='#s-up']").count() == 1)
    ed.click("#upstart"); ed.wait_for_timeout(150)
    check("E2 starting offers shows the usual check-out time and one late check-out at 14:00, the price field focused",
          ed.input_value("[data-k='upsells.checkout']") == "12:00" and ed.input_value("[data-k='upsells.late.0.until']") == "14:00" and ed.evaluate("document.activeElement.dataset.k") == "upsells.late.0.price")
    ed.fill("[data-k='upsells.late.0.price']", "150.000")
    ed.click("#addlate"); ed.wait_for_timeout(100)
    check("E3 another time is suggested two hours later", ed.input_value("[data-k='upsells.late.1.until']") == "16:00")
    ed.fill("[data-k='upsells.late.1.until']", "18:00"); ed.fill("[data-k='upsells.late.1.price']", "400000")
    ed.click("#addupg"); ed.wait_for_timeout(100)
    ed.fill("[data-k='upsells.upgrades.0.name']", "Deluxe Suite"); ed.fill("[data-k='upsells.upgrades.0.nameId']", "Suite Deluxe")
    ed.fill("[data-k='upsells.upgrades.0.text']", "Bigger, with a balcony over the pool."); ed.fill("[data-k='upsells.upgrades.0.textId']", "Lebih besar, dengan balkon di atas kolam renang.")
    ed.fill("[data-k='upsells.upgrades.0.price']", "500000")
    check("E4 the upgrade's heading follows the name and the price per night while typing (and the Hotel Info tabs are left alone)", "Deluxe Suite · Rp 500.000 a night" in ed.inner_text("#s-up .it .ith b") and "Deluxe" not in ed.inner_text("#tabs"), ed.inner_text("#s-up .it .ith b"))
    ed.fill("[data-k='upsells.late.0.until']", "11:00"); ed.click("#save"); ed.wait_for_timeout(400)
    check("E5 a late check-out earlier than the usual check-out time is refused with a plain reason", "not later than the usual check-out time (12:00)" in ed.inner_text("#toast"), ed.inner_text("#toast"))
    ed.fill("[data-k='upsells.late.0.until']", "14:00"); ed.click("#save"); ed.wait_for_timeout(500)
    c = api("/staff/api/content")["content"]["upsells"]
    check("E6 saved: the offers and prices are on the server", c and [(x["until"], x["price"]) for x in c["late"]] == [("14:00", 150000), ("18:00", 400000)] and c["upgrades"][0]["name"] == "Deluxe Suite" and c["upgrades"][0]["price"] == 500000, c)
    check("E7 the history says they are now offered", "late check-out and upgrades now offered" in ed.inner_text("#hist"))
    i = api("/staff/api/content")["content"]["requests"]["items"]
    ed.evaluate("document.querySelector('[data-ed=\"%d\"]').click()" % [x["title"] for x in i].index("Late check-out")); ed.wait_for_timeout(100)
    k = "requests.items.%d.kind" % [x["title"] for x in i].index("Late check-out")
    check("E8 the Late check-out tile opens the offer (a choice on the tile), and says so on its card", ed.input_value(f"[data-k='{k}']") == "@late" and "opens the late check-out offer" in ed.inner_text("#rqs"))
    ed.screenshot(path=f"{shots}/content_upsells.png", full_page=True)
    ed.click("#l-id"); ed.wait_for_timeout(200)
    check("E9 in Indonesian the section is translated", "Check-out lambat & upgrade kamar" in ed.inner_text("#s-up") and "Harga per malam (rupiah)" in ed.inner_text("#s-up") and "Tambah jam check-out lambat" in ed.inner_text("#s-up"), ed.inner_text("#s-up")[:200])
    ed.fill("[data-k='upsells.late.1.until']", "14:00"); ed.click("#save"); ed.wait_for_timeout(400)
    check("E10 a refusal from the server is translated too", "tercantum dua kali" in ed.inner_text("#toast"), ed.inner_text("#toast"))
    ph = staff_page(360, 740, "/staff/content")
    check("E11 on a phone the section fits the screen (no sideways scrolling)", ph.evaluate("document.scrollingElement.scrollWidth<=innerWidth") and ph.locator("#s-up .r1").count() == 2)
    check("E12 no script errors in the editor", not ed.errs and not ph.errs, ed.errs + ph.errs)

    # ============ the guest asks on the TV ============
    print("--- the TV, 960x540 at density 2 (the emulators and 720p-UI TVs)")
    tv = tv_page("0516")
    check("T1 the TV reads the offers from the hotel content", tv.evaluate("JSON.stringify(C.up)") == json.dumps({"co": "12:00", "late": [["14:00", 150000], ["18:00", 400000]], "upg": [["Deluxe Suite", "Bigger, with a balcony over the pool.", 500000]]}, separators=(",", ":")), tv.evaluate("JSON.stringify(C.up)"))
    titles = tv.evaluate("C.req.filter(r=>r[0]=='Front desk').map(r=>r[2]+(r[5]?':'+r[5]:''))")
    check("T2 Request Service has the Late check-out and Room upgrade tiles", "Late check-out:@late" in titles and "Room upgrade:@upgrade" in titles, titles)
    tile(tv, "Late check-out")
    t = box(tv)
    check("T3 the late check-out window: the usual time and the departure day, the times with their prices, what happens next",
          tv.evaluate("S.modal") == "up" and "Check-out is at 12:00" in t and short(day(2)) in t and "14:00 · Rp150.000" in t and "18:00 · Rp400.000" in t and "Only then is it added to your room bill" in t, t)
    check("T4 the first time is chosen and has the remote's focus; the button names the price", tv.evaluate("document.activeElement.dataset.up") == "0" and "Ask for late check-out · Rp150.000" in t)
    check("T5 it fits the 960x540 screen", fits(tv) and seen(tv, "#box [data-upgo]"))
    tv.screenshot(path=f"{shots}/tv_late_960.png")
    tv.keyboard.press("ArrowRight"); tv.keyboard.press("Enter"); tv.wait_for_timeout(150)
    check("T6 with the remote: Right, OK chooses 18:00; the focus stays on it and the button follows", tv.evaluate("document.activeElement.dataset.up") == "1" and "Ask for late check-out · Rp400.000" in box(tv) and tv.evaluate("S.up.i") == 1)
    tv.keyboard.press("ArrowDown"); check("T7 Down reaches the Ask button", tv.evaluate("'upgo' in document.activeElement.dataset"))
    tv.keyboard.press("Enter"); tv.wait_for_timeout(500)
    t = box(tv); w = api("/staff/api/rooms")["upsells"]["waiting"]
    check("T8 OK sends it: the guest sees the reference, what was asked and the price; the front desk has it waiting",
          "Request sent" in t and f"Late check-out until 18:00 ({short(day(2))})" in t and "Rp400.000" in t and len(w) == 1 and w[0]["until"] == "18:00" and w[0]["amount"] == 400000 and w[0]["id"].upper() in t, (t, w))
    tile(tv, "Late check-out"); t = box(tv)
    check("T9 asking again in the same stay shows the one already asked for, waiting for the front desk", "You have already asked for this during your stay." in t and "Waiting for the front desk" in t and "18:00" in t, t)
    tv.evaluate("closeM()"); tv.evaluate("myDlg()"); tv.wait_for_timeout(400); t = box(tv)
    check("T10 My orders lists it: waiting, with its price", "Late check-out until 18:00" in t and "Waiting for the front desk" in t and "Rp400.000" in t, t)
    tv.evaluate("closeM()")

    print("--- the front desk, Rooms page")
    fd = staff_page(1280, 900, "/staff/rooms")
    check("F1 the Rooms page shows what waits for an answer, and tags the room", "1 waiting for an answer" in fd.inner_text("#ups") and "Late check-out until 18:00" in fd.inner_text("#ups") and "Rp400.000" in fd.inner_text("#ups")
          and "late check-out 18:00 · waiting" in fd.locator(".row:not(.head)", has_text="0516").inner_text(), fd.inner_text("#ups"))
    fd.locator("#ups .it", has_text="0516").get_by_role("button", name="Confirm").click(); fd.wait_for_timeout(150)
    check("F2 confirming says what goes on the room bill and asks for an optional note", "Rp400.000 goes on the room bill" in fd.inner_text("#box") and "charges.csv" in fd.inner_text("#box"), fd.inner_text("#box"))
    fd.fill("#box input[type=text]", "Housekeeping comes at 18:30."); fd.click("#box .btns button.p"); fd.wait_for_timeout(500)
    check("F3 confirmed: nothing waits, the answer is listed with the price on the bill, the room tag says confirmed",
          "Nothing is waiting" in fd.inner_text("#ups") and "Confirmed" in fd.inner_text("#ups") and "Rp400.000 on the room bill" in fd.inner_text("#ups") and "late check-out 18:00 · confirmed" in fd.locator(".row:not(.head)", has_text="0516").inner_text(), fd.inner_text("#ups"))
    tv.evaluate("myLoad()"); tv.wait_for_timeout(400)
    check("T11 the TV tells the guest at its next check", "Your late check-out is confirmed." in tv.inner_text("#toast"), tv.inner_text("#toast"))
    tv.evaluate("loadMsgs()"); tv.wait_for_timeout(300); tv.evaluate("A.notif()"); tv.wait_for_timeout(150); t = box(tv)
    check("T12 and leaves a note under Notifications: confirmed, the price on the room bill, the front desk's note", f"Your late check-out until 18:00 ({short(day(2))}) is confirmed. Rp400.000 is added to your room bill. Housekeeping comes at 18:30." in t, t)
    tv.evaluate("closeM()"); tv.evaluate("myDlg()"); tv.wait_for_timeout(400); t = box(tv)
    check("T13 My orders: confirmed, with the note", "Confirmed" in t and "Housekeeping comes at 18:30." in t, t)
    tv.evaluate("closeM()")

    print("--- a room upgrade, declined")
    tile(tv, "Room upgrade"); t = box(tv)
    check("T14 the upgrade window: the room with its price a night and text, the nights left and the total", tv.evaluate("S.modal") == "ug" and "Deluxe Suite · Rp500.000 a night" in t and "Bigger, with a balcony" in t
          and f"2 nights × Rp500.000 · until {short(day(2))}" in t and "Rp1.000.000" in t and "Ask for this upgrade · Rp1.000.000" in t, t)
    check("T15 it fits the screen and the remote starts on the room", fits(tv) and seen(tv, "#box [data-upgo]") and tv.evaluate("document.activeElement.dataset.up") == "0")
    tv.screenshot(path=f"{shots}/tv_upgrade_960.png")
    tv.evaluate("document.querySelector('#box [data-upgo]').click()"); tv.wait_for_timeout(500)
    check("T16 sent", "Request sent" in box(tv) and "Room upgrade: Deluxe Suite, 2 nights" in box(tv), box(tv))
    tv.evaluate("closeM()"); tv.evaluate("myLoad()"); tv.wait_for_timeout(300)
    fd.evaluate("load()"); fd.wait_for_timeout(400)
    fd.locator("#ups .it", has_text="Deluxe Suite").get_by_role("button", name="Decline").click(); fd.wait_for_timeout(150)
    fd.click("#box .btns button.d"); fd.wait_for_timeout(150)
    check("F4 declining needs a reason (the guest sees it)", "Write a reason" in fd.inner_text("#box .err"))
    fd.locator("#box .picks button", has_text="Fully booked tonight").click(); fd.click("#box .btns button.d"); fd.wait_for_timeout(500)
    check("F5 declined, with the reason", "Declined" in fd.inner_text("#ups") and "Reason: Fully booked tonight" in fd.inner_text("#ups"), fd.inner_text("#ups"))
    tv.evaluate("myLoad()"); tv.wait_for_timeout(400)
    check("T17 the TV says the front desk could not confirm it, and why", "The front desk could not confirm your request: Fully booked tonight" in tv.inner_text("#toast"), tv.inner_text("#toast"))
    tv.evaluate("myDlg()"); tv.wait_for_timeout(400); t = box(tv)
    check("T18 My orders: Not possible, with the reason", "Not possible" in t and "Fully booked tonight" in t, t)
    tv.evaluate("closeM()")
    tile(tv, "Room upgrade")
    check("T19 after a decline the guest may ask again", tv.evaluate("S.modal") == "ug")
    tv.evaluate("closeM()")

    print("--- the eve-of-departure promotion, no offers, no server")
    tv.evaluate("DEP=hdate(1);home()"); i = tv.evaluate("S.pl.findIndex(p=>p[3]=='@late')")
    check("T20 the day before departure, the Late check-out promotion is on Home", i >= 0)
    tv.evaluate("promo(%d)" % i); tv.wait_for_timeout(150)
    check("T21 its Book opens the same late check-out offer (tomorrow's date)", tv.evaluate("S.modal") in ("up", "ok") and (short(day(1)) in box(tv) or "already asked" in box(tv)), box(tv))
    tv.evaluate("closeM();DEP=%s" % json.dumps(day(2)))
    tv.evaluate("C.up=null"); n0 = len(api("/staff/api/state")["requests"])
    tile(tv, "Room upgrade"); tv.wait_for_timeout(400)
    rq = api("/staff/api/state")["requests"]
    check("T22 without offers on the server the tile sends a plain request to the front desk, as before", len(rq) == n0 + 1 and rq[0]["title"] == "Room upgrade" and rq[0]["dept"] == "Front desk" and "Request sent" in tv.inner_text("#toast"), (rq[:1], tv.inner_text("#toast")))
    check("T23 no script errors on the TV", not tv.errs, tv.errs)

    print("--- departure day, in Indonesian, 1024x576 at 1.334 and 1366x768")
    t2 = tv_page("0517", 1024, 576, 1.334, at=(15, 0))
    check("T24 the front desk's language is used (Indonesian)", t2.evaluate("S.lang") == "id")
    t2.evaluate("window.__i18n.length=0")   # from here: only the words of the late check-out and upgrade windows
    tile(t2, "Late check-out"); t = box(t2)
    check("T25 on the departure day at 15:00 only the times still to come are offered (18:00), in Indonesian", "Check-out pukul 12:00" in t and "18:00 · Rp400.000" in t and "14:00" not in t and "Minta check-out lebih lambat · Rp400.000" in t and fits(t2), t)
    t2.screenshot(path=f"{shots}/tv_late_id_1024.png")
    tile(t2, "Room upgrade"); t = box(t2)
    check("T26 an upgrade on the departure day is not offered: ask the front desk", "Masa menginap Anda berakhir hari ini" in t, t)
    t2.context.clock.set_fixed_time(jk(19, 0)); tile(t2, "Late check-out"); t = box(t2)
    check("T27 at 19:00 no later time is left today", "Tidak ada waktu lebih lambat lagi hari ini" in t, t)
    t2.context.clock.set_fixed_time(jk(10, 0)); tile(t2, "Late check-out"); t2.evaluate("document.querySelector('#box [data-upgo]').click()"); t2.wait_for_timeout(500); t = box(t2)
    check("T28 the sent window shows the bill line in Indonesian", "Permintaan terkirim" in t and f"Check-out lebih lambat hingga pukul 14:00 ({int(today[8:10])} " in t, t)
    t2.evaluate("closeM()"); t2.evaluate("myDlg()"); t2.wait_for_timeout(400); t = box(t2)
    check("T29 My orders in Indonesian: Menunggu resepsionis", "Menunggu resepsionis" in t, t)
    t2.evaluate("closeM()")
    missing = sorted(set(t2.evaluate("window.__i18n")))
    check("T30 every word the guest saw in these windows is translated", not missing, missing)
    big = tv_page("0516", 1366, 768, 1)
    tile(big, "Room upgrade")
    check("T31 at 1366x768 the upgrade window fits too", fits(big) and seen(big, "#box [data-upgo]"))
    check("T32 no script errors", not t2.errs and not big.errs, t2.errs + big.errs)

    print("--- the sales report")
    rp = staff_page(1366, 768, f"/staff/report?from={today}&to={today}")
    until(rp, "!!document.querySelector('#t-total')")
    check("R1 a tile for late check-out and upgrades with the confirmed one (the declined and waiting ones are not counted)", "Rp 400.000" in rp.inner_text("#t-up") and "1 late check-out" in rp.inner_text("#t-up") and "0 upgrades" in rp.inner_text("#t-up"), rp.inner_text("#t-up") if rp.query_selector("#t-up") else "no tile")
    check("R2 its own table: the offer, how many, the sales", "Late check-out until 18:00" in rp.inner_text("#s-upsells") and "Rp 400.000" in rp.inner_text("#s-upsells"), rp.inner_text("#s-upsells") if rp.query_selector("#s-upsells") else "")
    check("R3 it is in the total, charged to the room and ordered on the TV", "Rp 400.000" in rp.inner_text("#t-total") and "Rp 400.000" in rp.inner_text("#t-tv") and "Rp 400.000" in rp.inner_text("#t-pay"), (rp.inner_text("#t-total"), rp.inner_text("#t-pay")))
    rid = rp.locator("#t-rooms tbody tr", has_text="0516").inner_text()
    check("R4 the room's line has it, and the period line says when it counts", "Rp 400.000" in rid and "on the day the front desk confirmed it" in rp.inner_text(".period"), rid)
    rpi = staff_page(360, 740, f"/staff/report?from={today}&to={today}", lang="id")
    until(rpi, "!!document.querySelector('#t-total')")
    check("R5 in Indonesian on a phone: translated, nothing left in English, no sideways scrolling", "Check-out lambat & upgrade" in rpi.inner_text("#t-up") and not sorted(set(rpi.evaluate("window.__i18n"))) and rpi.evaluate("document.scrollingElement.scrollWidth<=innerWidth"), sorted(set(rpi.evaluate("window.__i18n"))))
    rpi.screenshot(path=f"{shots}/report_upsells_phone_id.png", full_page=True)

    print("--- taking back, and the Rooms page on a phone")
    fd.evaluate("load()"); fd.wait_for_timeout(400)
    fd.locator("#ups .it", has_text="18:00").get_by_role("button", name="Take back").click(); fd.wait_for_timeout(150)
    check("F6 taking back says it comes off the room bill and the report", "comes off the room bill and the sales report" in fd.inner_text("#box"), fd.inner_text("#box"))
    fd.fill("#box input[type=text]", "The next guest arrives early"); fd.click("#box .btns button.d"); fd.wait_for_timeout(500)
    rep = api(f"/staff/api/report?date={today}")
    check("F7 taken back: listed as declined, and out of the report", "Reason: The next guest arrives early" in fd.inner_text("#ups") and rep["summary"]["upsells"]["count"] == 0, rep["summary"]["upsells"])
    fp = staff_page(360, 740, "/staff/rooms")
    check("F8 on a phone the panel fits (no sideways scrolling) and its buttons are reachable", fp.evaluate("document.scrollingElement.scrollWidth<=innerWidth") and fp.locator("#ups .it button").count() >= 1)
    fp.screenshot(path=f"{shots}/rooms_upsells_phone.png", full_page=True)
    check("F9 no script errors on the staff pages", not fd.errs and not fp.errs and not rp.errs and not rpi.errs, fd.errs + fp.errs + rp.errs + rpi.errs)
    b.close()

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
