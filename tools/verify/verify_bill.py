"""The room bill and express check-out in a real browser against the real server: the guest's bill on the TV, asking to check out with
the D-pad, the front desk seeing the request on the Rooms page, adding a charge, settling and checking out, and the TV saying goodbye.
The TV's clock is fixed at 09:00 hotel time on the server's day, so the leaving times on screen never depend on when the test runs.
Usage: verify_bill.py <project dir> <built TV page> <shots dir>"""
import atexit, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

proj, PAGE, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:300]) if x != "" else ""))

DATA = tempfile.mkdtemp(prefix="bill-ui-"); PORT = "8957"; BASE = f"http://127.0.0.1:{PORT}"
TOK = {"0516": "tv-token-0516-aaaaaaaa", "0517": "tv-token-0517-bbbbbbbb"}
json.dump({k: hashlib.sha256(v.encode()).hexdigest() for k, v in TOK.items()}, open(DATA + "/tokens.json", "w"))
json.dump({"items": [{"name": "Tofu Salad", "price": 35000}, {"name": "Coffee", "price": 25000}], "charges": [["Service charge", 0.1, 0], ["Tax", 0.1, 1]]}, open(DATA + "/menu.json", "w"))
json.dump({"YIA Airport": 350000}, open(DATA + "/transfer.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD="staffpass-123", RATE_PER_MIN="1000")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(60):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)

def call(path, body=None, token=None, staff=False):
    h = {}
    if token: h["Authorization"] = "Bearer " + token
    if staff:
        import base64; h["Authorization"] = "Basic " + base64.b64encode(b"staff:staffpass-123").decode()
        if body is not None: h["X-Staff"] = "1"
    if body is not None: h["Content-Type"] = "application/json"
    rq = urllib.request.Request(BASE + path, data=None if body is None else json.dumps(body).encode(), headers=h, method="GET" if body is None else "POST")
    try:
        with urllib.request.urlopen(rq) as r: return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"null")

today = call("/guest", token=TOK["0516"])[1]["today"]
day = lambda n: (datetime.strptime(today, "%Y-%m-%d") + timedelta(days=n)).strftime("%Y-%m-%d")
NINE = datetime.strptime(today, "%Y-%m-%d").replace(tzinfo=timezone.utc) + timedelta(hours=2)   # 09:00 in Yogyakarta (UTC+7) on the server's day
rid = lambda: os.urandom(8).hex()
fmt = lambda n: "Rp" + f"{n:,}".replace(",", ".")

# a guest who leaves today, with room service and a transfer on the room bill, a cash order (not on the bill), and a minibar charge
call("/staff/api/rooms/0516/checkin", {"guest": "Michael Siswanto", "sal": "Mr.", "lang": "en", "arrive": day(-2), "depart": today}, staff=True)
call("/orders", {"id": rid(), "room": "0516", "type": "food", "payment": "bill", "items": [{"name": "Tofu Salad", "qty": 2, "price": 1}]}, token=TOK["0516"])
call("/orders", {"id": rid(), "room": "0516", "type": "food", "payment": "cash", "items": [{"name": "Coffee", "qty": 1, "price": 1}]}, token=TOK["0516"])
call("/orders", {"id": rid(), "room": "0516", "type": "transfer", "payment": "bill", "dest": "YIA Airport", "date": day(0), "time": "13:00", "pax": 2, "price": 1}, token=TOK["0516"])
call("/staff/api/rooms/0516/charge", {"label": "Minibar", "amount": 45000}, staff=True)
TOTAL = 84700 + 350000 + 45000

MOCK = """window.__prefs=%s;window.__calls=[];
window.Android={launch(p){return true},inputs(){return '[]'},openSystem(k){return true},isStaff(){return false},setDnd(v){},
 setPref(k,v){__prefs[k]=v},installed(p){return true},hasLive(p){return false},openLive(p){return true},cfg(k){return __prefs[k]||''},reload(){}};"""

with sync_playwright() as p:
    b = p.chromium.launch()
    def tvpage(token, w=1366, h=768, scale=1, q="?kiosk=1&room=0516"):
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=scale); ctx.clock.set_fixed_time(NINE)
        ctx.add_init_script(MOCK % json.dumps({"api": BASE, "token": token} if token else {}))
        pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e))); pg.goto("file://" + PAGE + q); pg.wait_for_timeout(700)
        if token: pg.evaluate("guestSync()"); pg.wait_for_timeout(300)
        return pg, errs
    tv, tverrs = tvpage(TOK["0516"])
    key = lambda k, n=1: [tv.keyboard.press(k) for _ in range(n)] and tv.wait_for_timeout(120)
    act = lambda: tv.evaluate("(()=>{const a=document.activeElement;return a?(a.dataset.xs||a.dataset.xl||Object.keys(a.dataset).join(',')):''})()")
    box = lambda: tv.inner_text("#box")

    # ============ Home ============
    check("B1 the guest panel offers the bill and check-out", tv.locator("#xb [data-xco]").count() == 1 and "Bill & check-out" in tv.inner_text("#xb"), tv.inner_text("#xb"))
    tv.evaluate("S.p=0;home()")   # the offers take turns every 8 s: show the first one
    check("B2 on the departure day, express check-out is the first offer on Home, with a Check out button", tv.evaluate("S.pl[0][3]") == "@checkout" and "Express check-out" in tv.inner_text("#wd") and "Check out" in tv.inner_text("#wd .chip"), tv.inner_text("#wd"))
    tv.evaluate("focusHome()")
    for _ in range(6):
        if tv.evaluate("document.activeElement.matches('[data-xco]')"): break
        key("ArrowRight")
    check("B3 the D-pad reaches the bill button from the Home tiles", tv.evaluate("document.activeElement.matches('[data-xco]')"), tv.evaluate("document.activeElement.outerHTML.slice(0,80)"))
    tv.screenshot(path=f"{shots}/bill_tv_home.png")

    # ============ the bill ============
    key("Enter"); tv.wait_for_timeout(400)
    t = box()
    check("B4 the bill opens wide, listing room service, the transfer and the minibar, with the total", tv.evaluate("S.modal") == "xco" and "box wide" in tv.get_attribute("#box", "class") and "Room service: 2x Tofu Salad" in t and "Transfer · YIA Airport" in t and "Minibar" in t and fmt(TOTAL) in t, t)
    check("B5 the cash order is not on it, and the guest is told the room rate is settled with the front desk", "Coffee" not in t and "Room rate and deposit are not shown here" in t, t)
    check("B6 focus starts on the first way to settle (deposit or card from check-in, chosen)", act() == "deposit" and tv.locator("#box [data-xs].on").inner_text() == "My deposit or card from check-in", act())
    tv.screenshot(path=f"{shots}/bill_tv_dialog.png")
    key("ArrowRight"); key("Enter")
    check("B7 choosing 'Pay at the front desk' with the remote changes the note", act() == "desk" and "ready at the front desk" in box() and tv.evaluate("S.xs") == "desk", (act(), box()))
    key("ArrowDown"); down = tv.evaluate("document.activeElement.matches('[data-xl]')"); key("ArrowLeft", 3); key("ArrowRight"); key("Enter")
    check("B8 'When will you leave the room?': Down reaches the times; In 30 minutes is chosen", down and tv.evaluate("S.xl") == 1 and act() == "1", act())
    key("ArrowDown")
    if tv.evaluate("document.activeElement.matches('[data-close]')"): key("ArrowLeft")   # Down from a time on the right lands on Close, beside Check out
    check("B9 the Check out button shows the total and is reachable with Down (and Left)", tv.evaluate("document.activeElement.matches('[data-xgo]')") and fmt(TOTAL) in tv.evaluate("document.activeElement.textContent"))
    key("Enter"); tv.wait_for_timeout(500)
    t = box()
    check("B10 the TV confirms: check-out requested, total, leaving at 09:30, paying at the desk", tv.evaluate("S.modal") == "xok" and "Check-out requested" in t and fmt(TOTAL) in t and "09:30" in t and "Pay at the front desk" in t, t)
    g = call("/guest", token=TOK["0516"])[1]
    check("B11 the server has the request as the guest made it", g["xco"] and g["xco"]["settle"] == "desk" and g["xco"]["leave"] == "09:30", g)
    key("Escape"); tv.evaluate("show('home')"); tv.evaluate("home()")
    check("B12 Home now says check-out is requested, and the offer is gone", "Check-out requested" in tv.inner_text("#xb") and "Express check-out" not in tv.inner_text("#wd"), (tv.inner_text("#xb"), tv.inner_text("#wd")))

    # ============ changing their mind; the bill changing meanwhile ============
    tv.click("#xb [data-xco]"); tv.wait_for_timeout(400)
    check("B13 opening it again shows the request and a Cancel button (focused)", "Check-out requested" in box() and tv.evaluate("document.activeElement.matches('[data-xcancel]')"), box())
    key("Enter"); tv.wait_for_timeout(400)
    check("B14 cancelling: the server forgets it and the TV offers check-out again", call("/guest", token=TOK["0516"])[1]["xco"] is None and tv.locator("#box [data-xgo]").count() == 1 and "Bill & check-out" in tv.inner_text("#xb"), box())
    call("/staff/api/rooms/0516/charge", {"label": "Laundry", "amount": 30000}, staff=True)
    tv.evaluate("document.querySelector('#box [data-xgo]').click()"); tv.wait_for_timeout(600)
    check("B15 a charge added after the bill was opened: the TV says the bill was updated and shows the new total", "Your bill was just updated" in tv.inner_text("#toast") and fmt(TOTAL + 30000) in box() and "Laundry" in box() and call("/guest", token=TOK["0516"])[1]["xco"] is None, (tv.inner_text("#toast"), box()))
    TOTAL += 30000
    tv.evaluate("document.querySelector('#box [data-xs=\"deposit\"]').click()"); tv.evaluate("document.querySelector('#box [data-xl=\"0\"]').click()"); tv.evaluate("document.querySelector('#box [data-xgo]').click()"); tv.wait_for_timeout(500)
    check("B16 then the request goes through: deposit or card from check-in, leaving now (09:00)", call("/guest", token=TOK["0516"])[1]["xco"] == {"at": call("/guest", token=TOK["0516"])[1]["xco"]["at"], "settle": "deposit", "leave": "09:00"} and "Leave your key cards in the room" in box(), box())
    key("Escape")

    # ============ Bahasa Indonesia ============
    tv.evaluate("S.lang='id';applyLang();window.__i18n=[]"); tv.evaluate("xco()"); tv.wait_for_timeout(400)
    t = box(); left = set(tv.evaluate("window.__i18n")) - {"Tofu Salad", "YIA Airport"}
    check("B17 in Bahasa Indonesia the bill and the request are translated (nothing left in English)", "Tagihan Anda" in t and "Check-out sudah diminta" in t and "Layanan kamar" in t and "Batalkan check-out" in t and not left, (left, t))
    key("Escape"); tv.evaluate("S.lang='en';applyLang()")

    # ============ the front desk ============
    fd = b.new_context(viewport={"width": 1280, "height": 900}, http_credentials={"username": "staff", "password": "staffpass-123"})
    pg = fd.new_page(); fderrs = []; pg.on("pageerror", lambda e: fderrs.append(str(e))); pg.on("dialog", lambda d: d.accept())
    pg.goto(BASE + "/staff/rooms"); pg.wait_for_timeout(700)
    row = lambda room: pg.locator(".row:not(.head)", has_text=room)
    t = row("0516").inner_text()
    check("B18 the Rooms page: the room is marked, with the time, how the guest settles and the bill", "Check-out requested" in t and "Asked to check out at" in t and "leaving about 09:00" in t and "deposit or card from check-in" in t and fmt(TOTAL).replace("Rp", "Rp ") in t, t)
    check("B19 the summary and the tab title count the waiting check-outs; a filter shows only them", "1 express check-out waiting" in pg.inner_text("#sum") and pg.title().startswith("(1)") and "Check-out requested 1" in pg.inner_text("#flt"), pg.inner_text("#sum"))
    row("0516").get_by_role("button", name="Bill & check out").click(); pg.wait_for_timeout(500)
    t = pg.inner_text("#box")
    check("B20 the bill window shows the guest's request, every line and the total", "Express check-out asked on the TV" in t and "Leaving the room about 09:00" in t and "Room service: 2x Tofu Salad" in t and "Transfer to YIA Airport" in t and "Minibar" in t and "Laundry" in t and fmt(TOTAL).replace("Rp", "Rp ") in t, t)
    check("B21 the guest's choice (deposit or card) is already chosen as how it was settled", pg.input_value("#box select") == "deposit")
    pg.screenshot(path=f"{shots}/bill_rooms_dialog.png")
    pg.fill("#box .add input[type=text] >> nth=0", "Minibar"); pg.fill("#box .add input >> nth=1", "Rp 20.000"); pg.click("#box .add button"); pg.wait_for_timeout(500)
    check("B22 adding a charge (typed as 'Rp 20.000') updates the bill at once, and warns that it changed since the guest confirmed it", fmt(TOTAL + 20000).replace("Rp", "Rp ") in pg.inner_text("#box") and "The bill changed since" in pg.inner_text("#box"), pg.inner_text("#box"))
    pg.locator("#box tr", has_text="Rp 20.000").get_by_role("button", name="Take off").click(); pg.wait_for_timeout(500)
    check("B23 'Take off' removes it again", fmt(TOTAL).replace("Rp", "Rp ") in pg.inner_text("#box") and "Rp 20.000" not in pg.inner_text("#box"), pg.inner_text("#box"))
    call("/orders", {"id": rid(), "room": "0516", "type": "food", "payment": "bill", "items": [{"name": "Coffee", "qty": 1, "price": 1}]}, token=TOK["0516"])
    pg.click("#box .btns button.d"); pg.wait_for_timeout(600)
    check("B24 an order that arrived while the window was open: settling is refused, the window shows the new bill and says why", "changed while you were looking" in pg.inner_text("#box") and "Coffee" in pg.inner_text("#box") and call("/guest", token=TOK["0516"])[1]["stay"], pg.inner_text("#box .err"))
    pg.click("#box .btns button.d"); pg.wait_for_timeout(700)
    check("B25 settling again checks the room out", pg.locator("#ov.on").count() == 0 and "Vacant" in row("0516").inner_text() and call("/guest", token=TOK["0516"])[1]["stay"] is None, row("0516").inner_text())

    # ============ the TV says goodbye ============
    tv.evaluate("S.lang='id'"); tv.evaluate("guestSync()"); tv.wait_for_timeout(500)
    t = box()
    check("B26 the TV says goodbye by name, in the guest's language, then forgets the guest", tv.evaluate("S.modal") == "bye" and "Terima kasih telah menginap bersama kami, Mr. Michael Siswanto" in t and "Selamat jalan" in t and tv.evaluate("C.guest.name") == "" and tv.evaluate("S.xco") is None, t)
    tv.screenshot(path=f"{shots}/bill_tv_goodbye.png")
    key("Escape")
    check("B27 with nobody checked in there is no bill button", tv.locator("#xb [data-xco]").count() == 0 and "Express check-out" not in tv.inner_text("#wd"))

    # ============ the Check-out request tile without a stay, and without a server ============
    tv.evaluate("S.lang='en';applyLang();show('rq')"); n0 = len(call("/staff/api/state", staff=True)[1]["requests"])
    tv.evaluate("(()=>{const i=C.req.findIndex(r=>r[5]=='@checkout');document.querySelector(`#rq [data-req=\"${i}\"]`).click()})()"); tv.wait_for_timeout(500)
    rq = call("/staff/api/state", staff=True)[1]["requests"]
    check("B28 a vacant room's 'Check-out request' tile sends a plain request, as before", len(rq) == n0 + 1 and rq[0]["title"] == "Check-out request" and tv.evaluate("S.modal") is None, rq[0])
    demo, demoerrs = tvpage(None)
    check("B29 a TV with no server shows no bill button", demo.locator("#xb [data-xco]").count() == 0)
    demo.evaluate("show('rq')"); demo.evaluate("(()=>{const i=C.req.findIndex(r=>r[5]=='@checkout');document.querySelector(`#rq [data-req=\"${i}\"]`).click()})()"); demo.wait_for_timeout(300)
    check("B30 …and its 'Check-out request' tile still works (demo request)", "Request sent" in demo.inner_text("#toast") or demo.evaluate("S.modal") == "w2", demo.inner_text("#toast"))

    # ============ layout on the TV's real screen sizes ============
    call("/staff/api/rooms/0516/checkin", {"guest": "Siti Rahayu Kusumawardhani", "sal": "Ibu", "lang": "id", "arrive": today, "depart": day(1), "msg": "W" * 200}, staff=True)
    for i in range(9): call("/staff/api/rooms/0516/charge", {"label": "Minibar", "amount": 10000 + i}, staff=True)
    for (w, h, sc) in ((1366, 768, 1), (1024, 576, 1.334), (960, 540, 2)):
        pg2, e2 = tvpage(TOK["0516"], w, h, sc)
        lay = pg2.evaluate("""()=>{const r=e=>document.querySelector(e).getBoundingClientRect(),c=r('#xb [data-xco]'),hl=r('.hello'),d=r('#dock'),f=r('.foot');
          const ov=(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;return {inside:c.right<=hl.right+1&&c.bottom<=hl.bottom+1,dock:ov(hl,d),foot:ov(hl,f),bottom:hl.bottom,h:innerHeight}}""")
        check(f"B31 {w}x{h}: the bill button sits inside the guest panel, which stays clear of the dock and the clock (longest welcome text)", lay["inside"] and not lay["dock"] and not lay["foot"], lay)
        pg2.evaluate("xco()"); pg2.wait_for_timeout(400)
        fit = pg2.evaluate("""()=>{const b=document.querySelector('#box').getBoundingClientRect(),L=[...document.querySelectorAll('#box .bl')];
          return {inView:b.top>=0&&b.bottom<=innerHeight&&b.left>=0&&b.right<=innerWidth,noWide:document.querySelector('#box').scrollWidth<=document.querySelector('#box').clientWidth+1,lines:L.length,earlier:L[0]&&L[0].textContent}}""")
        check(f"B32 {w}x{h}: a long bill shows the 6 newest lines and the rest as one 'earlier charges' line; the window fits the screen", fit["inView"] and fit["noWide"] and fit["lines"] == 7 and "Tagihan sebelumnya" in (fit["earlier"] or ""), fit)
        for _ in range(12):
            if pg2.evaluate("document.activeElement.matches('[data-xgo]')"): break
            pg2.keyboard.press("ArrowDown"); pg2.wait_for_timeout(60)
        vis = pg2.evaluate("(()=>{const a=document.activeElement.getBoundingClientRect(),b=document.querySelector('#box').getBoundingClientRect();return a.top>=b.top-1&&a.bottom<=b.bottom+1})()")
        check(f"B33 {w}x{h}: the Check out button is reached with Down and is in view", pg2.evaluate("document.activeElement.matches('[data-xgo]')") and vis)
        pg2.screenshot(path=f"{shots}/bill_tv_{w}.png")
        tverrs += e2
    # the front desk's window on a phone
    ph = fd.new_page(); ph.set_viewport_size({"width": 360, "height": 740}); ph.goto(BASE + "/staff/rooms"); ph.wait_for_timeout(600)
    ph.locator(".row:not(.head)", has_text="0516").get_by_role("button", name="Bill").click(); ph.wait_for_timeout(500)
    check("B34 on a phone the front desk's bill window has no sideways scrolling", ph.evaluate("document.documentElement.scrollWidth<=innerWidth+1") and ph.evaluate("document.querySelector('#box').scrollWidth<=document.querySelector('#box').clientWidth+1"))
    ph.screenshot(path=f"{shots}/bill_rooms_phone.png")
    check("B35 no page errors on the TV, the demo TV or the Rooms page", not tverrs and not demoerrs and not fderrs, tverrs + demoerrs + fderrs)
    b.close()

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
