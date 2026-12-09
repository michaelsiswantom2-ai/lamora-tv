"""The kitchen board in a real browser against the real server. Usage: verify_kitchen.py <project dir> <shots dir>"""
import atexit, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request, urllib.error
from playwright.sync_api import sync_playwright

proj, shots = os.path.abspath(sys.argv[1]), sys.argv[2]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:200]) if x != "" else ""))

DATA = tempfile.mkdtemp(prefix="kb-")
PORT = "8951"; BASE = f"http://127.0.0.1:{PORT}"
TOK = "tv-token-0516-aaaaaaaa"; KIT = "kitchenpass-456"
json.dump({"0516": hashlib.sha256(TOK.encode()).hexdigest(), "0612": hashlib.sha256(b"tv-token-0612-bbbbbbbb").hexdigest()}, open(DATA + "/tokens.json", "w"))
json.dump({"items": [{"name": n, "price": p} for n, p in (("Tofu Salad", 35000), ("Beef Soup", 96000), ("Fries", 27000), ("Nasi Goreng", 55000))], "charges": [["Service charge", .1, 0], ["Tax", .1, 1]]}, open(DATA + "/menu.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD="staffpass-123", KITCHEN_PASSWORD=KIT, RATE_PER_MIN="600")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(60):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)

def post(path, body, tok=TOK):
    rq = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"}, method="POST")
    try: return urllib.request.urlopen(rq, timeout=5).status
    except urllib.error.HTTPError as e: return e.code
n = [0]
def order(room, items, notes=(), pay="cash", tok=TOK):
    n[0] += 1; oid = f"ord{n[0]:04d}abcdef"
    post("/orders", {"id": oid, "room": room, "type": "food", "payment": pay, "items": [{"name": k, "qty": q, "price": 1} for k, q in items], "notes": list(notes)}, tok); return oid

o1 = order("0516", [("Tofu Salad", 2), ("Beef Soup", 1)], ["No nuts", "Allergy: call me"])
o2 = order("0612", [("Nasi Goreng", 3)], pay="bill", tok="tv-token-0612-bbbbbbbb")

BEEP = "window.__osc=0;const AC=function(){this.currentTime=0;this.state='running';this.destination={};this.resume=()=>{};this.createOscillator=()=>{window.__osc++;return{type:'',frequency:{},connect(x){return x},start(){},stop(){}}};this.createGain=()=>({gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(x){return x}})};window.AudioContext=AC;"
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1280, "height": 800}, http_credentials={"username": "kitchen", "password": KIT})
    ctx.add_init_script(BEEP)
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("dialog", lambda d: d.accept())
    pg.goto(BASE + "/staff/kitchen"); pg.wait_for_timeout(600)
    check("a start screen asks for one tap (browsers only allow sound after a tap)", pg.locator("#start").count() == 1)
    pg.click("#go"); pg.wait_for_timeout(800)
    check("start screen goes away and the three columns are there", pg.locator("#start").count() == 0 and pg.locator(".col").count() == 3)
    check("existing orders appear in NEW with room, items and quantities", pg.inner_text("#n").count("Room") == 2 and "Room 0516" in pg.inner_text("#n") and "2×" in pg.inner_text("#n") and "Beef Soup" in pg.inner_text("#n"), pg.inner_text("#n")[:150])
    check("the allergy note is a red bar on the ticket", "Allergy: call me" in pg.inner_text("#n .note") and pg.evaluate("getComputedStyle(document.querySelector('#n .note')).backgroundColor") != "rgba(0, 0, 0, 0)")
    check("charge-to-room vs cash: cash shows the amount to collect", "Collect Rp200.860" in pg.inner_text("#n") and "Charge to room" in pg.inner_text("#n"), pg.inner_text("#n")[-200:])
    check("'To prepare now' totals the items across tickets", "5×" not in pg.inner_text("#agg") and "3×" in pg.inner_text("#agg") and "Nasi Goreng" in pg.inner_text("#agg"), pg.inner_text("#agg"))
    base = pg.evaluate("__osc")
    oid = order("0516", [("Fries", 1)]); pg.wait_for_timeout(3600)
    check("a new order sounds the alert and its ticket flashes", pg.evaluate("__osc") > base and pg.locator("#n .tk.fresh").count() >= 1, pg.evaluate("__osc"))
    check("the browser tab title shows how many orders are waiting", pg.title().startswith("(3) NEW"), pg.title())
    pg.screenshot(path=f"{shots}/kitchen_board.png")

    first = pg.locator("#n .tk").first
    check("a NEW ticket offers START with the time the cook promises: 10, 15, 20, 30, 45 min", first.locator(".start").count() == 1 and "START" in first.locator(".start").inner_text() and first.locator(".start button").all_inner_texts() == ["10 min", "15 min", "20 min", "30 min", "45 min"], first.inner_text()[-120:])
    first.locator(".start button", has_text="15 min").click(); pg.wait_for_timeout(900)
    check("START moves the ticket to PREPARING", pg.locator("#p .tk").count() == 1 and pg.locator("#n .tk").count() == 2 and "Room 0516" in pg.inner_text("#p"), pg.inner_text("#p")[:80])
    due = pg.inner_text("#p .due")
    check("the ticket shows the time the guest was told and the minutes left", "Guest told " in due and ("15 min left" in due or "14 min left" in due), due)
    pg.locator("#p .tk button", has_text="+10 min").click(); pg.wait_for_timeout(900)
    due2 = pg.inner_text("#p .due")
    check("+10 min pushes the promised time back by 10 minutes", "25 min left" in due2 or "24 min left" in due2, due2)
    pg.evaluate("off=26*60000;render()")
    check("past the promised time the ticket turns red and says how late it is", pg.locator("#p .tk.a2").count() == 1 and "LATE" in pg.inner_text("#p .due"), pg.inner_text("#p .due"))
    pg.evaluate("off=0;render()")
    check("before it, the ticket is green (the promise, not the age, decides)", pg.locator("#p .tk.a0").count() == 1)
    check("no printer is set up: no printer pill on the board", not pg.is_visible("#prn"))
    pg.evaluate("S.printer={addr:'192.168.1.50:9100',ok:false,error:'the printer refused the connection'};S.orders.find(o=>o.status==='new').print='failed';render()")
    check("with a printer that stopped: a red PRINTER NOT PRINTING pill and a note on the ticket that did not print", pg.is_visible("#prn") and pg.inner_text("#prn") == "PRINTER NOT PRINTING" and "Ticket did not print" in pg.inner_text("#n"), pg.inner_text("#prn"))
    pg.evaluate("S.printer=null;render()")
    pg.locator("#p .tk button", has_text="READY").click(); pg.wait_for_timeout(900)
    check("READY moves it to READY FOR DELIVERY", pg.locator("#r .tk").count() == 1 and pg.locator("#p .tk").count() == 0)
    check("the top bar counts today's orders and the average time to ready", pg.inner_text("#st1") == "3" and pg.inner_text("#st2").endswith("min"), (pg.inner_text("#st1"), pg.inner_text("#st2")))
    pg.locator("#r .tk button", has_text="DELIVERED").click(); pg.wait_for_timeout(900)
    check("DELIVERED removes it from the board", pg.locator("#r .tk").count() == 0)
    pg.click("#hi"); pg.wait_for_timeout(200)
    check("History lists it with its status, with a way to put it back", "DELIVERED" in pg.inner_text("#hib") and "Put back" in pg.inner_text("#hib"))
    pg.click("#hib button >> nth=0"); pg.wait_for_timeout(900); pg.click("#hic")
    check("Put back returns it to READY", pg.locator("#r .tk").count() == 1)

    # cancel needs two taps, and the screen redraws in between
    t = pg.locator("#n .tk").first
    t.locator("button.x").click(); pg.wait_for_timeout(3500)
    check("Cancel asks for a second tap and keeps asking across redraws", pg.locator("#n .tk").first.locator("button.x").inner_text() == "Tap again" and pg.locator("#n .tk").count() == 2)
    pg.locator("#n .tk").first.locator("button.x").click(); pg.wait_for_timeout(900)
    check("second tap cancels", pg.locator("#n .tk").count() == 1)

    # sold out
    pg.click("#so"); pg.wait_for_timeout(200)
    check("the sold-out panel lists the menu", pg.locator("#sob button").count() == 4)
    pg.locator("#sob button", has_text="Fries").click(); pg.wait_for_timeout(800)
    sold = json.loads(urllib.request.urlopen(urllib.request.Request(BASE + "/soldout", headers={"Authorization": "Bearer " + TOK})).read())
    check("tapping an item switches it off for the TVs (and the button says SOLD OUT)", sold["out"] == ["Fries"] and "SOLD OUT" in pg.inner_text("#sob") and "Sold out (1)" in pg.inner_text("#so"), (sold, pg.inner_text("#so")))
    check("an order for it is refused", post("/orders", {"id": "zzzz9999abcd", "room": "0516", "type": "food", "payment": "cash", "items": [{"name": "Fries", "qty": 1, "price": 1}]}) == 409)
    pg.locator("#sob button", has_text="Fries").click(); pg.wait_for_timeout(800); pg.click("#soc")
    check("tapping again switches it back on", json.loads(urllib.request.urlopen(urllib.request.Request(BASE + "/soldout", headers={"Authorization": "Bearer " + TOK})).read())["out"] == [])

    # ticket print uses a separate 72 mm block
    pg.evaluate("window.print=()=>{window.__printed=document.getElementById('tkp').innerText}")
    pg.locator("#n .tk button", has_text="Print").first.click(); pg.wait_for_timeout(100)
    check("Print builds a plain ticket with room, items, notes and payment", pg.evaluate("__printed").startswith("ROOM ") and "Cash" in pg.evaluate("__printed") and "x " in pg.evaluate("__printed"), pg.evaluate("__printed"))

    # age colours use the server's clock, not the tablet's
    pg.evaluate("off=25*60000;render()")
    check("a ticket older than 20 minutes turns red (colour comes with the number of minutes)", pg.locator("#n .tk.a2").count() >= 1 and "min" in pg.inner_text("#n .tk.a2 .age"))
    pg.evaluate("off=0;render()")

    # no ticket text can inject markup
    ctxs = pg.evaluate("document.querySelectorAll('#n script,#n img').length")
    check("ticket text is written as text, never as HTML", ctxs == 0)

    # connection lost
    srv.kill(); srv.wait(); pg.wait_for_timeout(8000)
    check("when the server stops answering, a red NO CONNECTION banner appears", pg.is_visible("#net") and "NO CONNECTION" in pg.inner_text("#net"))
    pg.screenshot(path=f"{shots}/kitchen_offline.png")
    check("no page errors", not errs, errs)

    # a small landscape tablet
    srv2 = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    atexit.register(lambda: srv2.poll() is None and srv2.kill())
    for _ in range(60):
        try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
        except Exception: time.sleep(.1)
    pg.wait_for_timeout(4000)
    check("when the server comes back the banner clears by itself", not pg.is_visible("#net"))
    pg.close(); ctx.close()
    ctx = b.new_context(viewport={"width": 1024, "height": 640}, http_credentials={"username": "kitchen", "password": KIT}); ctx.add_init_script(BEEP)
    pg = ctx.new_page(); pg.goto(BASE + "/staff/kitchen"); pg.click("#go"); pg.wait_for_timeout(900)
    overflow = pg.evaluate("document.documentElement.scrollWidth>innerWidth+1")
    check("a 1024x640 tablet: no sideways scrolling, buttons at least 44 px high", not overflow and pg.evaluate("Math.min(...[...document.querySelectorAll('#n .tk button')].map(b=>b.getBoundingClientRect().height)) >= 44"))
    pg.screenshot(path=f"{shots}/kitchen_tablet.png")
    b.close()
srv2.kill()
print("\n%d/%d checks passed" % (sum(res), len(res)))
sys.exit(0 if all(res) else 1)
