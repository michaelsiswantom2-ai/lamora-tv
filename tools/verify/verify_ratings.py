"""Guest ratings in real browsers against the real server: the TV asking how a delivered order was (with the remote), the reasons and
note after a low rating, "Not now", rating from My orders, Rate your stay's reasons, Indonesian; then the kitchen board and the staff
page showing what the guest said. Usage: verify_ratings.py <project dir> <built index.html> <shots dir>
The TV's clock is set relative to the delivery the server records (the server keeps real time), so no check depends on the time of day."""
import atexit, base64, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request, urllib.error
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

proj, page, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:240]) if x != "" else ""))

DATA = tempfile.mkdtemp(prefix="rate-")
PORT = "8975"; BASE = f"http://127.0.0.1:{PORT}"
TOK = "tv-token-0516-aaaaaaaa"; STAFF = "staffpass-123"; KIT = "kitchenpass-456"
json.dump({"0516": hashlib.sha256(TOK.encode()).hexdigest()}, open(DATA + "/tokens.json", "w"))
json.dump({"items": [{"name": n, "price": p} for n, p in (("Tofu Salad", 35000), ("Beef Soup", 96000), ("Fries", 27000), ("Iced Tea", 18000))], "charges": [["Service charge", .1, 0], ["Tax", .1, 1]]}, open(DATA + "/menu.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD=STAFF, KITCHEN_PASSWORD=KIT, RATE_PER_MIN="1000")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(80):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)

def req(method, path, body=None, auth=None):
    h = {"Content-Type": "application/json"} if body is not None else {}
    if auth: h["Authorization"] = "Basic " + base64.b64encode(auth.encode()).decode(); h["X-Staff"] = "1"
    else: h["Authorization"] = "Bearer " + TOK
    rq = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, headers=h, method=method)
    try:
        r = urllib.request.urlopen(rq, timeout=5); return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e: return e.code, None
n = [0]
def delivered(items):
    """an order from room 0516, taken to the room: returns its id and the time the server says it was delivered"""
    n[0] += 1; oid = f"rate{n[0]:04d}abcdef"
    req("POST", "/orders", {"id": oid, "room": "0516", "type": "food", "payment": "cash", "items": [{"name": k, "qty": q, "price": 1} for k, q in items], "notes": []})
    req("POST", f"/staff/api/kitchen/orders/{oid}", {"status": "delivered"}, auth="kitchen:" + KIT)
    o = [x for x in req("GET", "/my")[1]["orders"] if x["id"] == oid][0]
    return oid, datetime.fromisoformat(o["doneAt"].replace("Z", "+00:00"))
def rating(oid): return [o for o in req("GET", "/staff/api/state", auth="staff:" + STAFF)[1]["orders"] if o["id"] == oid][0].get("rating")
def staff_state(): return req("GET", "/staff/api/state", auth="staff:" + STAFF)[1]

Q = f"?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr.&api={BASE}&token={TOK}"
with sync_playwright() as p:
    b = p.chromium.launch()
    errs = []
    def tv(at, w=1366, h=768, dpr=1.0):
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=dpr)
        ctx.clock.set_fixed_time(at)   # Date.now() is fixed, timers still run: the page loads My orders 6 s after it starts
        pg = ctx.new_page(); pg.on("pageerror", lambda e: errs.append("tv: " + str(e)))
        pg.goto("file://" + page + Q); return pg
    key = lambda pg, k, times=1: [(pg.keyboard.press(k), pg.wait_for_timeout(40)) for _ in range(times)]
    act = lambda pg: pg.evaluate("(()=>{const e=document.activeElement;return Object.assign({tag:e.tagName,text:e.textContent.trim()},e.dataset)})()")

    # the kitchen board is open before anything is rated: what comes in later is news to it
    kctx = b.new_context(viewport={"width": 1280, "height": 800}, http_credentials={"username": "kitchen", "password": KIT})
    kb = kctx.new_page(); kb.on("pageerror", lambda e: errs.append("kitchen: " + str(e)))
    kb.goto(BASE + "/staff/kitchen"); kb.wait_for_timeout(500); kb.click("#go"); kb.wait_for_timeout(800)
    check("kitchen board: a 'Guest ratings' button, nothing to flag yet", kb.inner_text("#rt") == "Guest ratings" and "bad" not in (kb.get_attribute("#rt", "class") or ""), kb.inner_text("#rt"))

    print("\n=== the TV asks how a delivered order was ===")
    a, done = delivered([("Beef Soup", 1), ("Tofu Salad", 2)])
    pg = tv(done + timedelta(minutes=25)); pg.wait_for_timeout(7500)
    box = pg.inner_text("#box") if pg.evaluate("S.modal") else ""
    check("25 minutes after delivery the TV asks 'How was your order?' with the dishes, by itself", pg.evaluate("S.modal") == "ro" and "How was your order?" in box and "1× Beef Soup, 2× Tofu Salad" in box, box[:160])
    check("... with five stars and 'Not now', and the focus on 'Not now' (an OK pressed by chance rates nothing)", pg.evaluate("document.querySelectorAll('#box [data-orate]').length") == 5 and "oskip" in act(pg), act(pg))
    pg.screenshot(path=f"{shots}/rate_order_ask.png")
    key(pg, "ArrowUp"); key(pg, "ArrowLeft", 4); key(pg, "ArrowRight")
    check("the remote reaches the stars: Up, then Left/Right to 2 stars", act(pg).get("orate") == "2", act(pg))
    key(pg, "Enter"); pg.wait_for_timeout(600)
    r = rating(a)
    check("2 stars reach the server at once (before any reason is given)", r and r["stars"] == 2 and r["reasons"] == [] and r["note"] == "", r)
    check("a low rating asks 'What went wrong?' with seven reasons, the focus on the first", pg.evaluate("S.modal") == "why" and "What went wrong?" in pg.inner_text("#box") and pg.evaluate("document.querySelectorAll('#box [data-why]').length") == 7 and act(pg).get("why") == "slow", act(pg))
    key(pg, "Enter"); key(pg, "ArrowRight"); key(pg, "Enter")
    on = pg.evaluate("[...document.querySelectorAll('#box [data-why].on')].map(e=>e.dataset.why)")
    check("OK picks a reason and a second one can be added (both marked)", on == ["slow", "cold"], on)
    for _ in range(3):
        if act(pg)["tag"] != "INPUT": key(pg, "ArrowDown")
    check("Down reaches the note field", act(pg)["tag"] == "INPUT", act(pg))
    pg.keyboard.type("Soup was cold!!"); key(pg, "Backspace", 2)
    check("typing a note; Backspace deletes a letter and does not close the dialog", pg.input_value("#whyn") == "Soup was cold" and pg.evaluate("S.modal") == "why", pg.input_value("#whyn"))
    pg.screenshot(path=f"{shots}/rate_order_why.png")
    key(pg, "ArrowDown")
    check("Down from the note goes to Send (not Close)", "whygo" in act(pg), act(pg))
    key(pg, "Enter"); pg.wait_for_timeout(600)
    check("Send closes the dialog and thanks the guest", pg.evaluate("S.modal") is None and pg.inner_text("#toast") == "Thank you for telling us. We will look into it.", pg.inner_text("#toast"))
    r = rating(a)
    check("the reasons and the note reach the server with the 2 stars", r and r["stars"] == 2 and r["reasons"] == ["slow", "cold"] and r["note"] == "Soup was cold", r)
    pg.close()

    print("\n=== the kitchen board and the staff page ===")
    kb.wait_for_timeout(3500)
    check("kitchen board: the new low rating turns the button red", "bad" in (kb.get_attribute("#rt", "class") or "") and kb.inner_text("#rt") == "⚠ 1 LOW RATING", kb.inner_text("#rt"))
    kb.click("#rt"); kb.wait_for_timeout(200)
    panel = kb.inner_text("#rtb")
    check("kitchen board: the ratings panel shows today, the room, the dishes, the stars, the reasons and the note", "Today: 1 rating, average 2.0 ★" in panel and "0516" in panel and "Beef Soup" in panel
          and "Took too long · Arrived cold" in panel and "“Soup was cold”" in panel and kb.locator("#rtb .tk.a2").count() == 1, panel[:300])
    check("kitchen board: no guest name in the panel", "Michael" not in panel and "Siswanto" not in panel)
    kb.screenshot(path=f"{shots}/rate_kitchen_panel.png")
    kb.click("#rtc"); kb.wait_for_timeout(200)
    check("kitchen board: once seen, the button shows today's average instead", kb.inner_text("#rt") == "Guests today ★ 2.0 (1)" and "bad" not in (kb.get_attribute("#rt", "class") or ""), kb.inner_text("#rt"))
    kb.click("#hi"); kb.wait_for_timeout(200)
    check("kitchen board: History shows the guest's rating on the delivered ticket", "Guest: ★★ · Took too long, Arrived cold · “Soup was cold”" in kb.inner_text("#hib"), kb.inner_text("#hib")[:300])
    kb.click("#hic")
    sctx = b.new_context(viewport={"width": 1366, "height": 900}, http_credentials={"username": "staff", "password": STAFF})
    sp = sctx.new_page(); sp.on("pageerror", lambda e: errs.append("staff: " + str(e)))
    sp.goto(BASE + "/staff"); sp.wait_for_timeout(900)
    fb = sp.inner_text("#fb")
    check("staff page: 'Guest ratings' lists the order with stars, dishes, reasons and note, marked low", "Room 0516" in fb and "★★☆☆☆" in fb and "Order " + a.upper() in fb and "Took too long, Arrived cold" in fb and "“Soup was cold”" in fb and sp.locator("#fb .it.low").count() == 1, fb[:300])
    check("staff page: the order itself shows the guest's rating", "Guest rating ★★☆☆☆ · Took too long, Arrived cold · “Soup was cold”" in sp.inner_text("#orders"), sp.inner_text("#orders")[:300])

    print("\n=== 'Not now', and rating later from My orders ===")
    c2, done2 = delivered([("Fries", 1)])
    pg = tv(done2 + timedelta(minutes=21)); pg.wait_for_timeout(7500)
    check("the newest delivered order is asked about", pg.evaluate("S.modal") == "ro" and "1× Fries" in pg.inner_text("#box"), pg.evaluate("S.modal"))
    key(pg, "Escape"); pg.wait_for_timeout(500)
    check("the remote's Back is 'Not now': the dialog closes and the server remembers it (0 stars)", pg.evaluate("S.modal") is None and (rating(c2) or {}).get("stars") == 0, rating(c2))
    pg.close()
    pg = tv(done2 + timedelta(minutes=30)); pg.wait_for_timeout(7500)
    check("after 'Not now' the TV does not ask again (a new start of the page)", pg.evaluate("S.modal") is None)
    pg.evaluate("myDlg()"); pg.wait_for_timeout(700)
    rows = pg.evaluate("[...document.querySelectorAll('#myb [data-myr]')].map(e=>[e.dataset.myr,e.textContent,e.closest('.li').innerText])")
    check("My orders: a Rate button under 'Delivered' on the order not rated yet (not on the one already rated)", len(rows) == 1 and rows[0][0] == c2 and rows[0][1] == "★ Rate" and "1x Fries" in rows[0][2] and "Delivered" in rows[0][2], rows)
    pg.screenshot(path=f"{shots}/rate_my_orders.png")
    pg.focus("#myb [data-myr]"); pg.wait_for_timeout(15800)
    check("My orders redraws every 15 s and the focus stays on the same Rate button", act(pg).get("myr") == c2 and pg.evaluate("S.modal") == "myo", act(pg))
    key(pg, "Enter"); pg.wait_for_timeout(200)
    check("Rate opens the stars for that order, the focus on the first star", pg.evaluate("S.modal") == "ro" and act(pg).get("orate") == "1", act(pg))
    key(pg, "ArrowRight", 4); key(pg, "Enter"); pg.wait_for_timeout(600)
    check("5 stars: thanks, no 'why' step, and the server has it", pg.evaluate("S.modal") is None and pg.inner_text("#toast") == "Thank you for your rating." and (rating(c2) or {}).get("stars") == 5 and rating(c2)["reasons"] == [], rating(c2))
    pg.close()

    print("\n=== when the TV does not ask ===")
    c3, done3 = delivered([("Iced Tea", 2)])
    pg = tv(done3 + timedelta(minutes=5)); pg.wait_for_timeout(7500)
    check("5 minutes after delivery: not yet (time to eat first); a later look is planned", pg.evaluate("S.modal") is None and pg.evaluate("RAT") > 0)
    pg.close()
    pg = tv(done3 + timedelta(hours=7)); pg.wait_for_timeout(7500)
    check("7 hours after delivery: no longer asked (still in My orders)", pg.evaluate("S.modal") is None and pg.evaluate("RAT") == 0)
    pg.evaluate("myDlg()"); pg.wait_for_timeout(700)
    check("... where it can still be rated", pg.evaluate("[...document.querySelectorAll('#myb [data-myr]')].map(e=>e.dataset.myr)") == [c3])
    pg.close()
    pg = tv(done3 + timedelta(minutes=25)); pg.evaluate("A.set()"); pg.wait_for_timeout(7500)
    check("the guest busy in another dialog is not interrupted (a look again in 5 minutes)", pg.evaluate("S.modal") == "s" and pg.evaluate("RAT") > 0)
    pg.close()

    print("\n=== Rate your stay: why a low rating ===")
    pg = tv(done3); pg.wait_for_timeout(500)
    pg.evaluate("document.querySelector('[data-rateopen]').click()"); pg.wait_for_timeout(100)
    pg.evaluate("document.querySelector('[data-rate=\"2\"]').click()"); pg.wait_for_timeout(500)
    check("2 stars for the stay ask 'What could we do better?' with eight stay reasons", pg.evaluate("S.modal") == "why" and "What could we do better?" in pg.inner_text("#box") and pg.evaluate("[...document.querySelectorAll('#box [data-why]')].map(e=>e.dataset.why)") == ["clean", "noise", "comfort", "bath", "wifi", "staff", "food", "price"])
    fbk = staff_state()["feedback"][0]
    check("the stay rating is on the server already", fbk["rating"] == 2 and "reasons" not in fbk, fbk)
    pg.evaluate("document.querySelector('[data-why=noise]').click();document.querySelector('[data-why=bath]').click();document.querySelector('#whyn').value='No hot water in the morning';document.querySelector('[data-whygo]').click()"); pg.wait_for_timeout(600)
    fbk = staff_state()["feedback"][0]
    check("Send: the stay's reasons and note join that rating, and the guest is thanked", fbk["reasons"] == ["noise", "bath"] and fbk["note"] == "No hot water in the morning" and pg.evaluate("S.modal") == "thx", fbk)
    sp.reload(); sp.wait_for_timeout(900)
    check("staff page: the stay rating with its reasons and note", "Stay" in sp.inner_text("#fb") and "Noise, Bathroom or hot water" in sp.inner_text("#fb") and "“No hot water in the morning”" in sp.inner_text("#fb"), sp.inner_text("#fb")[:200])
    sp.screenshot(path=f"{shots}/rate_staff_page.png")
    pg.close()

    print("\n=== Bahasa Indonesia, and the 720p screen ===")
    pg = tv(done3 + timedelta(hours=7), w=960, h=540, dpr=2.0); pg.wait_for_timeout(400)
    pg.evaluate("S.lang='id';applyLang();ordRateDlg(MY?MY.orders[0]:{id:'o1abc',at:new Date().toISOString(),items:[{qty:1,name:'Fries'}]},1)")
    check("Indonesian: 'Bagaimana pesanan Anda?' and 'Nanti saja'", "Bagaimana pesanan Anda?" in pg.inner_text("#box") and "Nanti saja" in pg.inner_text("#box"), pg.inner_text("#box"))
    pg.evaluate("closeM();whyDlg('o',()=>{})")
    t = pg.inner_text("#box")
    check("Indonesian: 'Apa yang kurang?' with the reasons and the note field in Indonesian", "Apa yang kurang?" in t and "Sudah dingin saat tiba" in t and "Pesanan salah atau kurang" in t and pg.get_attribute("#whyn", "placeholder") == "Ada lagi? (opsional)" and "Kirim" in t, t)
    vis = pg.evaluate("(()=>{const q=document.querySelector('#box').getBoundingClientRect();return [...document.querySelectorAll('#box [data-f]')].every(e=>{const r=e.getBoundingClientRect();return r.top>=q.top-1&&r.bottom<=q.bottom+1&&r.right<=innerWidth})})()")
    check("960x540 (a 720p TV's page size): every reason, the note and the buttons are inside the dialog", vis)
    pg.screenshot(path=f"{shots}/rate_why_id_960.png")
    pg.close()

    check("no script errors on the TV, the kitchen board or the staff page", not errs, errs)
    b.close()

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
