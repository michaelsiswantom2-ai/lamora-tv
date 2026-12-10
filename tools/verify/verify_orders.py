"""Room-service order taking (/staff/orders) in a real browser against the real server.
Usage: verify_orders.py <project dir> <shots dir>

What an order taker does on the desk computer, a tablet or a phone: an order by phone (priced like the TV, sent to the kitchen
with a waiting time), a WhatsApp message pasted from the guest's TV (the TV's real message, read back into the form), the same
message entered twice, a dish sold out while typing, a lost connection, confirming and declining orders that came from TVs
(the guest's TV then shows the time or the reason), and the runner's delivery list on a phone with the kitchen login (no guest
names). Then the whole page in Indonesian with nothing left in English, and the layout at five screen sizes.
The page's clock is never relied on: every time on screen is compared with the time the server gave."""
import atexit, base64, hashlib, json, os, re, subprocess, sys, tempfile, time, urllib.request, urllib.error
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

proj, shots = os.path.abspath(sys.argv[1]), sys.argv[2]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:300]) if x != "" and not ok else ""))

DATA = tempfile.mkdtemp(prefix="ot-")
PORT = "8963"; BASE = f"http://127.0.0.1:{PORT}"
STAFF, KIT, FNB = "staffpass-123", "kitchenpass-456", "fnbpass-789"
TOK = {"0516": "tv-token-0516-aaaaaaaa", "0517": "tv-token-0517-bbbbbbbb", "0518": "tv-token-0518-cccccccc"}
json.dump({r: hashlib.sha256(t.encode()).hexdigest() for r, t in TOK.items()}, open(DATA + "/tokens.json", "w"))
# the same prices as the TV's sample menu, so the TV's WhatsApp total and the order page's total can be compared
json.dump({"cats": [{"n": "Appetizer", "i": "Pembuka"}, {"n": "Soup", "i": "Sup"}, {"n": "Western", "i": "Barat"}],
           "items": [{"name": "Tofu Salad", "cat": "Appetizer", "price": 35000, "nameId": "Salad Tahu", "icon": "🥗"}, {"name": "Beef Soup", "cat": "Soup", "price": 96000, "icon": "🍲"},
                     {"name": "Fries", "cat": "Western", "price": 27000, "icon": "🍟"}, {"name": "Club Sandwich", "cat": "Western", "price": 65000, "nameId": "Roti Lapis Klub"},
                     {"name": "Secret Dish", "cat": "Western", "price": 10000, "hidden": True}],
           "charges": [["Service charge", .1, 0], ["Tax", .1, 1]]}, open(DATA + "/menu.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD=STAFF, KITCHEN_PASSWORD=KIT, FNB_PASSWORD=FNB, RATE_PER_MIN="600")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(80):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)

def api(method, path, body=None, auth=("staff", STAFF), token=None):
    h = {"Authorization": "Bearer " + token} if token else {"Authorization": "Basic " + base64.b64encode(f"{auth[0]}:{auth[1]}".encode()).decode()}
    data = None
    if body is not None:
        data = json.dumps(body).encode(); h["Content-Type"] = "application/json"
        if not token: h["X-Staff"] = "1"
    try:
        r = urllib.request.urlopen(urllib.request.Request(BASE + path, data=data, headers=h, method=method), timeout=5); code, t = r.status, r.read().decode()
    except urllib.error.HTTPError as e: code, t = e.code, e.read().decode()
    try: j = json.loads(t)
    except Exception: j = None
    return code, j, t
orders = lambda: api("GET", "/staff/api/orders")[1]["orders"]
find = lambda f: [o for o in orders() if f(o)]
def tv_order(oid, room, items, pay="cash"):
    return api("POST", "/orders", {"id": oid, "room": room, "type": "food", "payment": pay, "items": [{"name": k, "qty": q, "price": 1} for k, q in items], "notes": []}, token=TOK[room])[0]
kitchen = lambda oid, st: api("POST", "/staff/api/kitchen/orders/" + oid, {"status": st})[0]
my = lambda room: api("GET", "/my", token=TOK[room])[1]["orders"]
jk = lambda iso: (datetime.fromisoformat(iso.replace("Z", "+00:00")) + timedelta(hours=7)).strftime("%H:%M")   # hotel time, as the page shows it
rp = lambda n: "Rp " + f"{n:,}".replace(",", ".")

today = (datetime.now(timezone.utc) + timedelta(hours=7)).date().isoformat()
api("POST", "/staff/api/rooms/0516/checkin", {"guest": "Michael Siswanto", "sal": "Mr.", "lang": "id", "arrive": today})
api("POST", "/staff/api/rooms/0518/checkin", {"guest": "Budi Santoso", "lang": "en", "arrive": today})       # (a TV shows only the current stay's orders)
api("POST", "/rooms/0518/dnd", {"enabled": True}, token=TOK["0518"])

# counts sounds instead of playing them (the page's alerts work without sound too: window.__alerts)
INIT = ("window.__i18n=[];window.__osc=0;const AC=function(){this.currentTime=0;this.state='running';this.destination={};this.resume=()=>{};"
        "this.createOscillator=()=>{window.__osc++;return{frequency:{},connect(){},start(){},stop(){}}};"
        "this.createGain=()=>({gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}})};window.AudioContext=AC;window.webkitAudioContext=AC;")
ERRS = []
def click(pg, sel):
    ok = pg.evaluate("s=>{const e=document.querySelector(s);if(!e||e.disabled)return false;e.click();return true}", sel)
    if not ok: print("   (cannot click " + sel + ")")
    return ok
def until(fn, secs=5.0):
    end = time.time() + secs
    while time.time() < end:
        try:
            if fn(): return True
        except Exception: pass
        time.sleep(.1)
    return False
def page(b, who, w, h, pw=None):
    ctx = b.new_context(viewport={"width": w, "height": h}, http_credentials={"username": who, "password": pw or {"staff": STAFF, "fnb": FNB, "kitchen": KIT}[who]})
    ctx.add_init_script(INIT)
    pg = ctx.new_page(); pg.on("pageerror", lambda e: ERRS.append(str(e)))
    pg.goto(BASE + "/staff/orders")
    until(lambda: pg.evaluate("typeof ready!=='undefined'&&ready"), 8)     # (not wait_for_function: the page's CSP forbids eval, as it should)
    return pg
def act(pg, *sels, want=""):                       # press, then wait for the page's answer (its toast) before asking the server
    pg.evaluate("document.getElementById('toast').textContent=''")
    for x in sels: click(pg, x)
    return until(lambda: txt(pg, "#toast") != "" and want in txt(pg, "#toast"))
txt = lambda pg, sel: pg.evaluate("s=>{const e=document.querySelector(s);return e?e.innerText:''}", sel)
on = lambda pg, sel: pg.evaluate("s=>{const e=document.querySelector(s);return !!e&&e.classList.contains('on')}", sel)
val = lambda pg, sel: pg.evaluate("s=>{const e=document.querySelector(s);return e?e.value:null}", sel)
def typein(pg, sel, v):
    pg.evaluate("([s,v])=>{const e=document.querySelector(s);e.focus();e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}", [sel, v])
def cart(pg):
    return pg.evaluate("[...document.querySelectorAll('#cart .line')].map(l=>l.querySelector('.nm').firstChild.textContent+'×'+l.querySelector('.qty').textContent)")

with sync_playwright() as p:
    b = p.chromium.launch()

    # ---------- the guest's TV writes a WhatsApp order (its real message, not a copy of the format) ----------
    tv = b.new_page(viewport={"width": 1366, "height": 768})
    tv.clock.set_fixed_time(datetime(2026, 12, 4, 5, 0, tzinfo=timezone.utc))      # 12:00 in Yogyakarta: the kitchen is open
    tv.goto("file://" + proj + "/app/src/main/assets/index.html?room=0517&guest=Ayu%20Lestari"); tv.wait_for_timeout(600)
    WA = tv.evaluate("""() => new Promise(res => { C.hotel.orderWa = C.hotel.orderWa || C.hotel.wa || '6281234567890';
      const o = waDlg; waDlg = function (m, ...a) { res(m); return o.call(this, m, ...a) };
      S.cart = {'Tofu Salad': 2, 'Beef Soup': 1}; S.nq = {'No spice': true, 'Allergy: call me': true}; S.pay = 'cash'; place() })""")
    tv.close()
    REF = re.search(r"Ref (\w+)", WA).group(1); TVTOTAL = int(re.search(r"Total Rp([\d.]+)", WA).group(1).replace(".", ""))
    check("the TV's WhatsApp order message has a room, the dishes, a total and a reference", WA.startswith("Room service, Room 0517 (Ayu Lestari)") and "2x Tofu Salad" in WA and TVTOTAL == 200860, WA)

    # ================= the desk computer (F&B login) =================
    print("\n=== Take an order: desk computer ===")
    pg = page(b, "fnb", 1366, 768)
    check("the page opens for the F&B login with three tabs: Take an order, Orders, Delivery", pg.title().startswith("Room service orders") and pg.evaluate("[...document.querySelectorAll('#tabs button')].map(b=>b.dataset.tab).join()") == "take,inc,del")
    check("on a wide screen, taking orders and the orders to confirm are side by side", pg.evaluate("(()=>{const a=document.getElementById('take').getBoundingClientRect(),c=document.getElementById('inc').getBoundingClientRect();return a.width>300&&c.width>300&&c.left>=a.right-1})()"))
    check("the footer links to the kitchen board and the menu editor (not to the staff-only pages)", txt(pg, "#foot") == "Kitchen board\nMenu editor" or txt(pg, "#foot").split() == ["Kitchen", "board", "Menu", "editor"], txt(pg, "#foot"))
    check("a phone order is the default; the WhatsApp box is hidden", on(pg, '#srcs [data-k="phone"]') and pg.evaluate("document.getElementById('wa').hidden"))
    typein(pg, "#room", "516"); pg.evaluate("document.getElementById('room').blur()")
    check("'516' is read as room 0516; the guest checked in there is shown, with the language they speak", val(pg, "#room") == "0516" and "Mr. Michael Siswanto" in txt(pg, "#roominfo") and "speaks Bahasa Indonesia" in txt(pg, "#roominfo") and pg.evaluate("document.getElementById('guestrow').hidden"), txt(pg, "#roominfo"))
    typein(pg, "#q", "tofu")
    check("searching the menu narrows the dishes", pg.evaluate("[...document.querySelectorAll('#dishes .dish')].map(d=>d.dataset.k).join()") == "Tofu Salad")
    pg.evaluate("document.getElementById('q').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))")
    check("Enter adds the first match and empties the search", cart(pg) == ["Tofu Salad×1"] and val(pg, "#q") == "", cart(pg))
    typein(pg, "#q", "salad tahu")
    check("the search also finds the Indonesian name", pg.evaluate("[...document.querySelectorAll('#dishes .dish')].map(d=>d.dataset.k).join()") == "Tofu Salad")
    typein(pg, "#q", "")
    check("the hidden dish of the menu is not offered", pg.evaluate("[...document.querySelectorAll('#dishes .dish')].map(d=>d.dataset.k)").count("Secret Dish") == 0 and pg.evaluate("document.querySelectorAll('#dishes .dish').length") == 4)
    click(pg, '#cats [data-k="Soup"]')
    check("a category shows only its dishes", pg.evaluate("[...document.querySelectorAll('#dishes .dish')].map(d=>d.dataset.k).join()") == "Beef Soup")
    click(pg, '#dishes [data-k="Beef Soup"]'); click(pg, '#cart [data-k="Tofu Salad|+"]')
    check("dishes and + add to the order", cart(pg) == ["Tofu Salad×2", "Beef Soup×1"], cart(pg))
    click(pg, '#notes [data-k="No spice"]'); typein(pg, "#note", "Extra napkins"); click(pg, '#etas [data-k="45"]')
    s = txt(pg, "#sum")
    check("the total is worked out like the TV and the server: 10% service, then 10% tax (166,000 → 200,860)", all(x in s for x in ("Rp 166.000", "Rp 16.600", "Rp 18.260", "Rp 200.860")) and txt(pg, "#send") == "Send to the kitchen · Rp 200.860", (s, txt(pg, "#send")))
    pg.screenshot(path=f"{shots}/orders_desk_take.png")
    click(pg, "#send")
    check("sent: the page says so and what to tell the guest", until(lambda: "Sent to the kitchen" in txt(pg, "#result")), txt(pg, "#result"))
    P1 = find(lambda o: o["source"] == "phone" and o["room"] == "0516")
    p1 = P1[0] if P1 else {}
    check("the server has the order as typed: room, guest from the check-in, dishes, notes, cash, by F&B, 45 minutes", len(P1) == 1 and p1["guest"] == "Michael Siswanto" and [(i["name"], i["qty"]) for i in p1["items"]] == [("Tofu Salad", 2), ("Beef Soup", 1)]
          and p1["notes"] == ["No spice", "Extra napkins"] and p1["payment"] == "cash" and p1["total"] == 200860 and p1["by"] == "fnb" and p1["ack"]["eta"] == 45, p1)
    check("'Tell the guest: arriving around' shows the server's time (hotel time)", p1.get("due") and f"Tell the guest: arriving around {jk(p1['due'])}" in txt(pg, "#result") and f"Reference {p1['id'].upper()}" in txt(pg, "#result"), txt(pg, "#result"))
    check("the form is empty again for the next call", val(pg, "#room") == "" and cart(pg) == [] and val(pg, "#note") == "" and not on(pg, '#notes [data-k="No spice"]'))
    check("the waiting time chosen is kept for the next order", on(pg, '#etas [data-k="45"]'))
    m = [o for o in my("0516") if o["id"] == p1.get("id")]
    check("the guest's TV (My orders) gets the order with its arrival time", len(m) == 1 and m[0].get("due") == p1.get("due"), m)
    check("it is in progress on the console with its arrival time", until(lambda: f"Arriving around {jk(p1['due'])}" in txt(pg, "#inc") and "0516" in txt(pg, "#inc")), txt(pg, "#inc")[:300])

    kb = b.new_context(viewport={"width": 1280, "height": 800}, http_credentials={"username": "kitchen", "password": KIT}).new_page()
    kb.on("pageerror", lambda e: ERRS.append(str(e)))
    kb.goto(BASE + "/staff/kitchen"); kb.wait_for_timeout(500); kb.click("#go"); kb.wait_for_timeout(900)
    t = kb.inner_text("#n")
    check("the kitchen board shows where the order came from and the time the guest was told", "PHONE" in t and f"Guest told {jk(p1['due'])}" in t, t[:300])
    check("...and START keeps that time with one tap, or the cook picks a new one", f"START · keep {jk(p1['due'])}" in t and "or START with a new time" in t, t[:400])
    kb.evaluate("document.querySelector('#n .keep button').click()")
    pk = lambda: (find(lambda o: o["id"] == p1["id"]) or [{}])[0]
    check("'START · keep' starts it without changing the time the guest was told", until(lambda: pk().get("status") == "preparing") and pk().get("due") == p1["due"]
          and until(lambda: f"Guest told {jk(p1['due'])}" in kb.inner_text("#p")), (pk().get("status"), pk().get("due"), p1["due"]))
    kb.context.close()

    print("\n=== WhatsApp ===")
    click(pg, '#srcs [data-k="whatsapp"]')
    check("WhatsApp shows the box for the guest's message", not pg.evaluate("document.getElementById('wa').hidden"))
    click(pg, "#wa button")
    check("'Fill in' with nothing pasted says so", "Paste a message first." in txt(pg, "#wares"))
    typein(pg, "#watext", WA); click(pg, "#wa button")
    check("the TV's message fills in the room, the guest's name, the dishes, the notes and the payment", val(pg, "#room") == "0517" and val(pg, "#guest") == "Ayu Lestari" and cart(pg) == ["Tofu Salad×2", "Beef Soup×1"]
          and on(pg, '#notes [data-k="No spice"]') and on(pg, '#notes [data-k="Allergy: call me"]') and on(pg, '#pays [data-k="cash"]'), (val(pg, "#room"), val(pg, "#guest"), cart(pg)))
    check("...and says what it filled in, with the TV's reference", f"Reference {REF}" in txt(pg, "#wares") and "3 dishes" in txt(pg, "#wares") and f"Reference {REF}" in txt(pg, "#refline"), txt(pg, "#wares"))
    check("the total on the page is the total the guest saw on the TV", txt(pg, "#send").endswith(rp(TVTOTAL)), (txt(pg, "#send"), TVTOTAL))
    check("no guest is checked in to 0517: the page says so and keeps the name box", "No guest checked in." in txt(pg, "#roominfo") and not pg.evaluate("document.getElementById('guestrow').hidden"))
    click(pg, "#send")
    check("sent with the TV's reference", until(lambda: f"Reference {REF}" in txt(pg, "#result") and "Sent to the kitchen" in txt(pg, "#result")), txt(pg, "#result"))
    W1 = find(lambda o: o["id"] == REF.lower())
    check("the server has it under the TV's reference: WhatsApp, 0517, Ayu Lestari", len(W1) == 1 and W1[0]["source"] == "whatsapp" and W1[0]["room"] == "0517" and W1[0]["guest"] == "Ayu Lestari" and W1[0]["total"] == TVTOTAL, W1)
    n0 = len(orders())
    typein(pg, "#watext", WA); click(pg, "#wa button"); click(pg, "#send")
    check("the same message entered again: 'Already entered', who entered it and when, nothing added", until(lambda: "Already entered" in txt(pg, "#result")) and "by F&B (WhatsApp)" in txt(pg, "#result") and "Not added again." in txt(pg, "#result") and len(orders()) == n0, txt(pg, "#result"))
    check("...and the form stays as it was, to check", cart(pg) == ["Tofu Salad×2", "Beef Soup×1"])
    click(pg, "#result button"); click(pg, "#take h2 .small")
    tv_order("otv0dup0001", "0518", [("Fries", 1)])
    typein(pg, "#watext", "Room service, Room 0518\n1x Fries\nTotal Rp32.670 (incl. service & tax)\nPay: Cash on delivery\nRef OTV0DUP0001"); click(pg, "#wa button"); click(pg, "#send")
    check("a WhatsApp message for an order the TV did get through: 'sent from the guest's TV'", until(lambda: "sent from the guest's TV" in txt(pg, "#result")), txt(pg, "#result"))
    api("POST", "/staff/api/orders/otv0dup0001/accept", {"eta": 30})          # (confirmed, so the console below starts with nothing waiting)
    click(pg, "#result button"); click(pg, "#take h2 .small")
    typein(pg, "#watext", "Airport & station transfer, Room 0517 (Ayu Lestari)\nTo: YIA Airport\nPickup: 27 Nov 06:30\nPassengers: 2\nFlight no.: ______\nPrice Rp350.000\nPay: Charge to room\nRef T1ABCDEFGH"); click(pg, "#wa button")
    check("an airport transfer message: says this page does not take transfers yet, fills nothing", "Airport transfers are not taken on this page yet." in txt(pg, "#wares") and cart(pg) == [] and val(pg, "#room") == "", txt(pg, "#wares"))
    typein(pg, "#watext", "Room service, Room 0518\n1x Salad Tahu\n2x Pizza\nTotal Rp42.350\nPay: OVO (please send the payment link)\nRef OAAAA11111"); click(pg, "#wa button")
    w = txt(pg, "#wares")
    check("a dish that is not on the menu is left out and named; a dish written in Indonesian is found", "Not on the menu: Pizza (left out)" in w and cart(pg) == ["Tofu Salad×1"], (w, cart(pg)))
    check("OVO (no payment gateway): the page says to send the link or choose another payment", "The guest asked to pay with OVO: send the payment link yourself, or choose another payment." in w, w)
    typein(pg, "#watext", WA); click(pg, "#wa button")
    typein(pg, "#watext", "Room service, Room 0518\n1x Fries\nPay: Charge to room\nRef OBBBB22222"); click(pg, "#wa button")
    check("a second message replaces the first completely: no name, dish, note or payment of the first is left", val(pg, "#guest") == "" and cart(pg) == ["Fries×1"] and on(pg, '#pays [data-k="bill"]')
          and not on(pg, '#notes [data-k="No spice"]') and val(pg, "#room") == "0518", (val(pg, "#guest"), cart(pg)))
    typein(pg, "#watext", "Hello, can I order something?"); click(pg, "#wa button")
    check("a message with no room and no dishes empties the form and says what is missing", val(pg, "#room") == "" and cart(pg) == [] and "This message has no room number." in txt(pg, "#wares") and "No dishes found in the message." in txt(pg, "#wares"), txt(pg, "#wares"))
    typein(pg, "#watext", "Room service, Room 0518\n1x Salad Tahu\n2x Pizza\nTotal Rp42.350\nPay: OVO (please send the payment link)\nRef OAAAA11111"); click(pg, "#wa button")
    check("Room 0518 has Do Not Disturb on: the page warns before anyone knocks", "Budi Santoso" in txt(pg, "#roominfo") and "speaks English" in txt(pg, "#roominfo") and "Do Not Disturb is on" in txt(pg, "#roominfo"), txt(pg, "#roominfo"))
    click(pg, "#take h2 .small")

    print("\n=== Problems while sending ===")
    click(pg, '#srcs [data-k="phone"]'); click(pg, "#send")
    check("no room: 'Enter the room number.'", "Enter the room number." in txt(pg, "#err"))
    typein(pg, "#room", "0518"); click(pg, "#send")
    check("no dishes: 'Add at least one dish.'", "Add at least one dish." in txt(pg, "#err"))
    click(pg, '#cats [data-k="All"]'); click(pg, '#dishes [data-k="Fries"]')
    api("POST", "/staff/api/kitchen/soldout", {"name": "Fries", "out": True})
    pg.evaluate("S.soldout=[];document.getElementById('send').click()")          # the page has not heard yet: the server refuses
    check("a dish sold out while the order was taken: the server refuses and the page names it", until(lambda: "Sold out: Fries. Remove it from the order." in txt(pg, "#err")) and pg.evaluate("document.querySelector('#cart .line').classList.contains('badl')"), txt(pg, "#err"))
    pg.evaluate("refresh()")
    check("...and from then on the dish shows SOLD OUT and cannot be added", pg.evaluate("document.querySelector('#dishes [data-k=\"Fries\"]').disabled") and "Sold out" in txt(pg, '#dishes [data-k="Fries"]'))
    api("POST", "/staff/api/kitchen/soldout", {"name": "Fries", "out": False}); pg.evaluate("refresh()")
    click(pg, "#take h2 .small")
    typein(pg, "#room", "0518"); click(pg, '#dishes [data-k="Club Sandwich"]'); click(pg, '#pays [data-k="bill"]'); click(pg, '#etas [data-k="20"]')
    pg.route("**/staff/api/orders/new", lambda r: r.abort())
    click(pg, "#send")
    check("no connection: 'Not sent', and the order stays on the screen", until(lambda: "Not sent: no connection to the server. Try again." in txt(pg, "#err")) and cart(pg) == ["Club Sandwich×1"])
    pg.unroute("**/staff/api/orders/new"); click(pg, "#send")
    check("trying again sends it", until(lambda: "Sent to the kitchen" in txt(pg, "#result")))
    N1 = find(lambda o: o["room"] == "0518" and o["items"][0]["name"] == "Club Sandwich")
    check("once: charge to room, 20 minutes", len(N1) == 1 and N1[0]["payment"] == "bill" and N1[0]["ack"]["eta"] == 20, N1)
    click(pg, "#result button")
    typein(pg, "#room", "0516"); click(pg, '#dishes [data-k="Fries"]')
    def lost(route):                                    # the order reaches the server but the answer never comes back
        route.fetch(); route.abort()
    pg.route("**/staff/api/orders/new", lost); click(pg, "#send")
    until(lambda: "Not sent" in txt(pg, "#err")); pg.unroute("**/staff/api/orders/new"); click(pg, "#send")
    L1 = find(lambda o: o["room"] == "0516" and o["items"][0]["name"] == "Fries")
    check("the answer was lost but the order had arrived: trying again shows 'Sent', not 'Already entered', and there is one order", until(lambda: "Sent to the kitchen" in txt(pg, "#result")) and "Already entered" not in txt(pg, "#result") and len(L1) == 1 and f"arriving around {jk(L1[0]['due'])}" in txt(pg, "#result"), (txt(pg, "#result"), L1))
    click(pg, "#result button")

    # ================= the orders console on a tablet =================
    print("\n=== Orders: confirm or decline (tablet) ===")
    tb = page(b, "staff", 1024, 768)
    click(tb, '#tabs [data-tab="inc"]')
    check("on a tablet the tabs show one list at a time", tb.evaluate("document.getElementById('take').offsetParent===null&&document.getElementById('inc').offsetParent!==null"))
    check("orders typed in by staff are already confirmed: nothing waits", "Nothing waiting." in txt(tb, "#inc"), txt(tb, "#inc")[:200])
    a0 = tb.evaluate("window.__alerts||0")
    tv_order("otv0001abcd", "0518", [("Fries", 2)], pay="ovo"); tb.evaluate("refresh()")
    check("an order from a TV waits to be confirmed; the tab shows how many", "Needs confirming" in txt(tb, "#inc") and txt(tb, '#tabs [data-tab="inc"] .badge') == "1" and "2×Fries" in txt(tb, "#inc").replace(" ", ""), txt(tb, '#tabs [data-tab="inc"]'))
    card = lambda oid: txt(tb, f'.card[data-id="{oid}"]')
    check("its card: room, where it came from (TV), dishes, payment, total, reference", all(x in card("otv0001abcd") for x in ("0518", "TV", "Fries", "OVO", "Rp 65.340", "OTV0001ABCD")), card("otv0001abcd"))
    check("a new order to confirm raises the alert (the bell sounds only if switched on)", tb.evaluate("window.__alerts||0") > a0 and tb.evaluate("__osc") == 0)
    click(tb, "#snd")
    check("switching the sound on plays a test sound and is remembered", tb.evaluate("__osc") > 0 and tb.evaluate("localStorage.getItem('snd')") == "1")
    ok = act(tb, '[data-k="otv0001abcd|eta30"]', want="Confirmed · 30 min")
    t1 = (find(lambda o: o["id"] == "otv0001abcd") or [{}])[0]
    check("'Confirm, arrives in 30 min' records it (by staff)", ok and (t1.get("ack") or {}).get("eta") == 30 and t1["ack"]["by"] == "staff", t1.get("ack"))
    check("it moves to In progress with the arrival time; nothing waits any more", until(lambda: f"Arriving around {jk(t1['due'])}" in card("otv0001abcd")) and "Nothing waiting." in txt(tb, "#inc") and txt(tb, '#tabs [data-tab="inc"] .badge') == "", card("otv0001abcd"))
    m = [o for o in my("0518") if o["id"] == "otv0001abcd"]
    check("the guest's TV gets the arrival time", len(m) == 1 and m[0].get("due") == t1["due"], m)
    ok = act(tb, '[data-k="otv0001abcd|chg"]', '[data-k="otv0001abcd|chg60"]', want="Confirmed · 60 min")
    t1b = (find(lambda o: o["id"] == "otv0001abcd") or [{}])[0]
    check("'Change time' gives a new time (60 minutes from now)", ok and (t1b.get("ack") or {}).get("eta") == 60 and t1b["due"] > t1["due"] and until(lambda: f"Arriving around {jk(t1b['due'])}" in card("otv0001abcd")), t1b.get("ack"))
    tb.clock.set_fixed_time(datetime.fromisoformat(t1b["due"].replace("Z", "+00:00")) + timedelta(minutes=12)); tb.evaluate("redrawInc()")
    check("past the promised time the card turns red and says by how much (the page's clock set 12 minutes past it)", "late by 12 min" in card("otv0001abcd") and tb.evaluate("document.querySelector('.card[data-id=\"otv0001abcd\"]').classList.contains('late')"), card("otv0001abcd"))
    tv_order("otv0002abcd", "0518", [("Tofu Salad", 1)]); tb.evaluate("refresh()")
    click(tb, '[data-k="otv0002abcd|dec"]')
    check("Decline… asks why (the guest sees it), with ready-made reasons; Decline stays off until one is chosen", "Why? The guest sees this on the TV." in card("otv0002abcd") and tb.evaluate("document.querySelector('[data-k=\"otv0002abcd|go\"]').disabled"))
    ok = act(tb, '[data-k="otv0002abcd|rWe could not reach you"]', '[data-k="otv0002abcd|go"]', want="Declined")
    t2 = (find(lambda o: o["id"] == "otv0002abcd") or [{}])[0]
    check("declined: cancelled with the reason worded for the guest", ok and t2.get("status") == "cancelled" and t2.get("reason") == "We could not reach you", t2)
    m = [o for o in my("0518") if o["id"] == "otv0002abcd"]
    check("the guest's TV gets the reason", len(m) == 1 and m[0]["status"] == "cancelled" and m[0].get("reason") == "We could not reach you", m)
    check("the console lists it under Finished with the reason in staff words", until(lambda: "Cancelled: We could not reach the guest" in txt(tb, "#inc")), txt(tb, "#inc")[-300:])
    tv_order("otv0003abcd", "0517", [("Beef Soup", 1)]); tb.evaluate("refresh()")
    click(tb, '[data-k="otv0003abcd|dec"]')
    tb.locator(f'.card[data-id="otv0003abcd"] .dec input').focus(); tb.keyboard.type("Kitchen gas leak")
    tv_order("otv0004abcd", "0516", [("Fries", 1)]); tb.evaluate("refresh()"); tb.evaluate("refresh()")
    check("typing a reason is not interrupted by new orders arriving (the list waits)", tb.evaluate("document.activeElement.tagName==='INPUT'&&document.activeElement.value==='Kitchen gas leak'") and "otv0004abcd" not in tb.evaluate("[...document.querySelectorAll('#inc .card')].map(c=>c.dataset.id).join()"))
    ok = act(tb, '[data-k="otv0003abcd|go"]', want="Declined")
    t3 = (find(lambda o: o["id"] == "otv0003abcd") or [{}])[0]
    check("a reason of one's own is sent as typed", ok and t3.get("reason") == "Kitchen gas leak", t3)
    check("...and then the list catches up with the new order", until(lambda: "otv0004abcd" in tb.evaluate("[...document.querySelectorAll('#inc .card')].map(c=>c.dataset.id).join()")))
    kitchen_start = api("POST", "/staff/api/kitchen/orders/otv0004abcd", {"status": "preparing", "readyIn": 20})[0]; tb.evaluate("refresh()")
    t4 = (find(lambda o: o["id"] == "otv0004abcd") or [{}])[0]
    check("a TV order the kitchen starts with a time (START · 20 min) no longer needs confirming: it is in progress with the kitchen's time", kitchen_start == 200 and t4.get("due") and not t4.get("ack")
          and until(lambda: f"Arriving around {jk(t4['due'])}" in card("otv0004abcd")) and "Nothing waiting." in txt(tb, "#inc") and txt(tb, '#tabs [data-tab="inc"] .badge') == "", card("otv0004abcd"))
    tb.screenshot(path=f"{shots}/orders_tablet_console.png")

    # ================= the runner's phone (kitchen login) =================
    print("\n=== Delivery: the runner's phone, kitchen login ===")
    for oid in (p1["id"], "otv0001abcd", N1[0]["id"]): kitchen(oid, "ready")
    rn = page(b, "kitchen", 390, 844)
    body = rn.inner_text("body")
    check("the kitchen login gets the delivery list only: no tabs, no order taking", rn.evaluate("document.querySelectorAll('#tabs button').length") == 0 and "Delivery" in txt(rn, "#tabs") and rn.evaluate("document.getElementById('take').offsetParent===null&&!document.querySelector('#send')"))
    check("no guest names anywhere on the runner's screen", not re.search(r"Michael|Siswanto|Ayu|Lestari|Budi|Santoso", body), body[:300])
    rcard = lambda oid: txt(rn, f'.card[data-id="{oid}"]')
    check("Ready to take up: big room numbers, three orders", rn.evaluate("document.querySelectorAll('#del .card').length") == 3 and rn.evaluate("getComputedStyle(document.querySelector('#del .huge')).fontSize") >= "40px")
    check("cash: 'Collect Rp 200.860 · Cash'", "Collect Rp 200.860 · Cash" in rcard(p1["id"]), rcard(p1["id"]))
    check("OVO not paid yet: 'Online payment not received yet: ask the guest'", "Online payment not received yet: ask the guest" in rcard("otv0001abcd"), rcard("otv0001abcd"))
    check("charge to room: 'the guest signs, nothing to collect'", "Charge to room: the guest signs, nothing to collect" in rcard(N1[0]["id"]), rcard(N1[0]["id"]))
    check("the time promised to the guest is on the card", f"Arriving around {jk(p1['due'])}" in rcard(p1["id"]))
    rn.screenshot(path=f"{shots}/orders_phone_delivery.png")
    click(rn, f'[data-k="{p1["id"]}|dl"]')
    check("Delivered asks how the guest paid, with the payment of the order chosen", "How did the guest pay?" in rcard(p1["id"]) and on(rn, f'[data-k="{p1["id"]}|mcash"]'))
    ok = act(rn, f'[data-k="{p1["id"]}|mdebit"]', f'[data-k="{p1["id"]}|ok"]', want="Marked delivered")
    d1 = (find(lambda o: o["id"] == p1["id"]) or [{}])[0]
    check("confirmed: delivered, paid by debit card, recorded for the kitchen login", ok and d1.get("status") == "delivered" and (d1.get("collected") or {}).get("method") == "debit" and d1["collected"]["by"] == "kitchen" and d1["paymentStatus"] == "paid", d1)
    ok = act(rn, f'[data-k="{N1[0]["id"]}|dl"]', want="Marked delivered")
    d2 = (find(lambda o: o["id"] == N1[0]["id"]) or [{}])[0]
    check("charge to room needs no payment question: delivered at once, left for the room bill", ok and d2.get("status") == "delivered" and (d2.get("collected") or {}).get("method") == "bill" and d2["paymentStatus"] == "n/a"
          and N1[0]["id"] not in rn.evaluate("[...document.querySelectorAll('#del .card')].map(c=>c.dataset.id).join()"), d2)
    check("both are listed under 'Delivered in the last 3 hours'", until(lambda: txt(rn, "#del").count("Delivered") >= 3 and "Debit card" in txt(rn, "#del")), txt(rn, "#del")[-300:])
    a0 = rn.evaluate("window.__alerts||0"); kitchen(L1[0]["id"], "ready"); rn.evaluate("refresh()")
    check("a new order ready to take up raises the runner's alert", rn.evaluate("window.__alerts||0") > a0)
    check("the kitchen login cannot take orders, confirm or decline (the server refuses)", api("POST", "/staff/api/orders/new", {"id": "pkit0000001", "room": "0516", "source": "phone", "payment": "cash", "items": [{"name": "Fries", "qty": 1}]}, auth=("kitchen", KIT))[0] == 403
          and api("POST", "/staff/api/orders/otv0004abcd/accept", {"eta": 30}, auth=("kitchen", KIT))[0] == 403)

    # ================= Bahasa Indonesia =================
    print("\n=== Bahasa Indonesia ===")
    ib = page(b, "fnb", 1024, 768)
    click(ib, "#lng")
    check("the language button switches the page to Indonesian and remembers it", txt(ib, '#tabs [data-tab="take"]').startswith("Catat pesanan") and ib.evaluate("localStorage.getItem('lang')") == "id" and ib.evaluate("document.documentElement.lang") == "id")
    for k in ("whatsapp", "desk", "phone"): click(ib, f'#srcs [data-k="{k}"]')
    click(ib, "#send"); click(ib, '#srcs [data-k="whatsapp"]')
    for msg in ("Airport & station transfer, Room 0517\nTo: YIA Airport\nRef T1ABCDEFGH", "Room service, Room 0518\n1x Salad Tahu\n2x Pizza\nPay: OVO (please send the payment link)\nRef OAAAA11111", WA):
        typein(ib, "#watext", msg); click(ib, "#wa button")
    click(ib, "#send"); until(lambda: "Sudah pernah dicatat" in txt(ib, "#result"))
    t = txt(ib, "#take")
    miss = [x for x in ("Isi dari pesan", "Salad Tahu", "Tunai", "Tagih ke kamar", "Sudah pernah dicatat", "oleh F&B (WhatsApp)", "Kirim ke dapur") if x not in t]
    check("Indonesian: the paste box, the dishes, the payments and an 'Already entered'", not miss and ib.evaluate("document.getElementById('watext').placeholder").startswith("Tempel pesan"), miss)
    click(ib, "#result button"); click(ib, "#take h2 .small"); click(ib, '#srcs [data-k="desk"]')
    typein(ib, "#room", "0518"); click(ib, '#dishes [data-k="Club Sandwich"]'); click(ib, '#notes [data-k="No nuts"]'); click(ib, "#send")
    check("Indonesian: the order sent", until(lambda: "Terkirim ke dapur" in txt(ib, "#result")) and "Sampaikan ke tamu" in txt(ib, "#result"), txt(ib, "#result"))
    tv_order("otv0005abcd", "0517", [("Fries", 1)], pay="qris"); ib.evaluate("refresh()")
    click(ib, '#tabs [data-tab="inc"]'); click(ib, '[data-k="otv0005abcd|dec"]'); click(ib, '[data-k="otv0001abcd|chg"]')
    t = txt(ib, "#inc")
    check("Indonesian: confirming, declining, the reasons and the finished list", all(x in t for x in ("Perlu dikonfirmasi", "Tolak pesanan", "Dapur sudah tutup", "Sedang diproses", "Selesai dalam 3 jam terakhir", "Dibatalkan: Tamu tidak dapat dihubungi")), t[:400])
    kitchen("otv0005abcd", "ready"); ib.evaluate("refresh()")
    click(ib, '#tabs [data-tab="del"]'); click(ib, '[data-k="otv0001abcd|dl"]')
    t = txt(ib, "#del")
    check("Indonesian: the delivery list", all(x in t for x in ("Siap diantar ke kamar", "Pembayaran online belum diterima", "Tamu membayar dengan apa?", "Konfirmasi sudah diantar", "Diantar dalam 3 jam terakhir")), t[:400])
    left = sorted(set(ib.evaluate("window.__i18n")))
    check("nothing on the page was left in English (every word went through the dictionary)", not left, left)

    # ================= five screen sizes =================
    print("\n=== Screen sizes ===")
    for name, w, h in (("desk", 1366, 768), ("tablet", 1024, 768), ("tablet-portrait", 800, 1280), ("phone", 390, 844), ("small-phone", 360, 740)):
        lp = page(b, "fnb", w, h)
        typein(lp, "#room", "0516"); click(lp, '#dishes [data-k="Tofu Salad"]'); click(lp, '#dishes [data-k="Club Sandwich"]')
        bad = []
        for tab in ("take", "inc", "del"):
            click(lp, f'#tabs [data-tab="{tab}"]'); lp.wait_for_timeout(120)
            r = lp.evaluate(r"""() => { const vis = e => e.offsetParent !== null && getComputedStyle(e).visibility !== 'hidden';
              return { over: document.documentElement.scrollWidth - innerWidth,
                small: [...document.querySelectorAll('button')].filter(vis).map(e => e.getBoundingClientRect()).filter(r => r.height < 43.5 || r.width < 43.5).length,
                font: Math.min(...[...document.querySelectorAll('input,textarea')].filter(vis).map(e => parseFloat(getComputedStyle(e).fontSize)), 99),
                junk: (document.body.innerText.match(/\b(null|undefined|NaN)\b|\[object/) || [''])[0] } }""")
            if r["over"] > 0 or r["small"] or r["font"] < 16 or r["junk"]: bad.append((tab, r))
            lp.screenshot(path=f"{shots}/orders_{name}_{tab}.png")
        check(f"{name} {w}×{h}: no sideways scrolling, every button at least 44 px, typing boxes at 16 px (no zoom on phones), no 'null' or 'undefined' shown", not bad, bad)
        lp.context.close()

    check("no script errors on any page", not ERRS, ERRS[:3])
    b.close()

code, _, t = api("GET", "/staff")
check("the staff page links to the order-taking page", code == 200 and 'href="/staff/orders"' in t)
print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
