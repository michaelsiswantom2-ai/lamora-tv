"""Order server + staff page + the real TV page talking to it. Usage: verify_server.py <project dir> <built index.html> <shots dir>"""
import base64, json, os, shutil, subprocess, sys, tempfile, time, urllib.error, urllib.request
from playwright.sync_api import sync_playwright

proj, page, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:200]) if x != "" else ""))

tmp = tempfile.mkdtemp(prefix="srv-")
DATA = os.path.join(tmp, "data"); os.makedirs(DATA)
PW = "staffpass-123"
env = dict(os.environ, DATA_DIR=DATA, STAFF_PASSWORD=PW, PORT="8791", RATE_PER_MIN="60")
def run_node(*a, **kw): return subprocess.run(["node", *a], capture_output=True, text=True, env=env, **kw)

# tokens
r = run_node(proj + "/server/make-tokens.mjs", "0516", "0517")
toks = dict(l.split(",") for l in r.stdout.strip().splitlines())
check("make-tokens prints one token per room and stores only hashes", set(toks) == {"0516", "0517"} and all(t not in open(DATA + "/tokens.json").read() for t in toks.values()), r.stderr.strip()[:80])
check("tokens.json is private (0600)", oct(os.stat(DATA + "/tokens.json").st_mode & 0o777) == "0o600")
json.dump({"items": [{"name": "Tofu Salad", "price": 35000}, {"name": "Beef Soup", "price": 96000}, {"name": "Fries", "price": 27000}], "charges": [["Service charge", 0.1, 0], ["Tax", 0.1, 1]]}, open(DATA + "/menu.json", "w"))
json.dump({"YIA Airport": 350000, "Tugu Railway Station": 90000}, open(DATA + "/transfer.json", "w"))
open(DATA + "/gateway.mjs", "w").write("export async function createCharge(o){ return { value: '00020101021226GW-' + o.id + '-' + o.total } }\n")

import atexit
PROCS = []
atexit.register(lambda: [p.kill() for p in PROCS if p.poll() is None])
def start(extra=None, port="8791"):
    e = dict(env, PORT=port, **(extra or {}))
    p = subprocess.Popen(["node", proj + "/server/server.mjs"], env=e, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    PROCS.append(p)
    for _ in range(50):
        try: urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=0.3); return p
        except Exception: time.sleep(0.1)
    raise SystemExit("server did not start: " + (p.stdout.read() if p.poll() is not None else ""))
BASE = "http://127.0.0.1:8791"
def req(method, path, body=None, token=None, staff=None, headers=None, raw=None, base=None):
    h = dict(headers or {})
    if token: h["Authorization"] = "Bearer " + token
    if staff is not None: h["Authorization"] = "Basic " + base64.b64encode(f"staff:{staff}".encode()).decode()
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    if data is not None and "Content-Type" not in h: h["Content-Type"] = "application/json"
    rq = urllib.request.Request((base or BASE) + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(rq, timeout=5) as r: return r.status, (json.loads(r.read() or b"null") if "json" in r.headers.get("Content-Type", "") else r.read().decode()), dict(r.headers)
    except urllib.error.HTTPError as e:
        b = e.read().decode()
        try: b = json.loads(b)
        except Exception: pass
        return e.code, b, dict(e.headers)
STAFF = lambda m, p, b=None, ok=True: req(m, p, b, staff=PW, headers={"X-Staff": "1"} if m == "POST" else None)

# server refuses to start without a password
bad = subprocess.run(["node", proj + "/server/server.mjs"], env={k: v for k, v in env.items() if k != "STAFF_PASSWORD"}, capture_output=True, text=True, timeout=10)
check("server refuses to start without STAFF_PASSWORD", bad.returncode != 0 and "STAFF_PASSWORD" in bad.stderr)

srv = start()
T = toks["0516"]; T2 = toks["0517"]
oid = "o" + "a1b2c3d4e5"
order = {"id": oid, "type": "food", "room": "0516", "guest": "Michael", "items": [{"name": "Tofu Salad", "qty": 2, "price": 1}, {"name": "Beef Soup", "qty": 1, "price": 1}], "notes": ["No spice"], "payment": "cash", "online": False}

print("\n=== TV API ===")
check("GET /health needs no login (also under /api/)", req("GET", "/health")[0] == 200 and req("GET", "/api/health")[0] == 200)
check("no token -> 401", req("POST", "/orders", order)[0] == 401)
check("wrong token -> 401", req("POST", "/orders", order, token="x" * 30)[0] == 401)
c, b, h = req("OPTIONS", "/orders", headers={"Origin": "null", "Access-Control-Request-Method": "POST"})
check("CORS preflight from the file:// page is answered", c == 204 and h.get("Access-Control-Allow-Origin") == "*" and "Authorization" in h.get("Access-Control-Allow-Headers", ""))
c, b, h = req("POST", "/orders", order, token=T)
check("order accepted", c == 200 and b["id"] == oid and b["status"] == "new", b)
check("same order id again is idempotent (one record)", req("POST", "/orders", order, token=T)[0] == 200 and len([o for o in STAFF("GET", "/staff/api/state")[1]["orders"] if o["id"] == oid]) == 1)
st = [o for o in STAFF("GET", "/staff/api/state")[1]["orders"] if o["id"] == oid][0]
check("prices and totals are recomputed from menu.json (the TV said Rp1)", st["sub"] == 166000 and st["total"] == 200860 and [c["amount"] for c in st["charges"]] == [16600, 18260], st)
check("order from another room's TV is refused", req("POST", "/orders", dict(order, id="o" + "b2c3d4e5f6"), token=T2)[0] == 403)
check("an item that is not on the menu is refused (409 with its name, so the TV can tell the guest)", (lambda r: r[0] == 409 and r[1].get("soldOut") == ["Gold Steak"])(req("POST", "/orders", dict(order, id="o" + "c3d4e5f6a7", items=[{"name": "Gold Steak", "qty": 1, "price": 1}]), token=T)))
check("bad payment method rejected", req("POST", "/orders", dict(order, id="o" + "d4e5f6a7b8", payment="bitcoin"), token=T)[0] == 400)
check("bad id rejected", req("POST", "/orders", dict(order, id="../x"), token=T)[0] == 400)
check("quantity 0 / 999 rejected", req("POST", "/orders", dict(order, id="o" + "e5f6a7b8c9", items=[{"name": "Fries", "qty": 999, "price": 1}]), token=T)[0] == 400)
check("body over 16 KB -> 413", req("POST", "/orders", raw=b'{"x":"' + b"a" * 20000 + b'"}', token=T)[0] == 413)
check("invalid JSON -> 400", req("POST", "/orders", raw=b"{nope", token=T)[0] == 400)
c, b, _ = req("GET", f"/orders/{oid}", token=T)
check("GET /orders/{id}: cash order has payment n/a", c == 200 and b["payment"] == "n/a", b)
check("another room cannot read this order", req("GET", f"/orders/{oid}", token=T2)[0] == 404)
qid = "o" + "f6a7b8c9d0"
c, b, _ = req("POST", "/orders", dict(order, id=qid, payment="qris", online=True), token=T)
check("online order: the payment hook (gateway.mjs) supplies the QR string", c == 200 and b["pay"]["value"].startswith("00020101021226GW-" + qid), b)
check("GET /orders/{id} says pending until staff mark it paid", req("GET", f"/orders/{qid}", token=T)[1]["payment"] == "pending")
tid = "t" + "a1b2c3d4e5"
tr = {"id": tid, "type": "transfer", "room": "0516", "guest": "M", "dest": "YIA Airport", "price": 1, "date": "2026-12-01", "time": "10:00", "pax": 3, "flight": "", "payment": "cash", "online": False}
c, b, _ = req("POST", "/orders", tr, token=T)
st = [o for o in STAFF("GET", "/staff/api/state")[1]["orders"] if o["id"] == tid][0]
check("transfer booking stored with the server's price (350000, not the TV's 1)", c == 200 and st["total"] == 350000 and st["pax"] == 3, st)
check("transfer to an unknown destination rejected", req("POST", "/orders", dict(tr, id="t" + "b2c3d4e5f6", dest="Mars"), token=T)[0] == 400)
check("request stored", req("POST", "/requests", {"id": "r" + "a1b2c3d4e5", "room": "0516", "title": "Change linen", "dept": "Housekeeping", "text": "x"}, token=T)[0] == 200 and any(r["title"] == "Change linen" for r in STAFF("GET", "/staff/api/state")[1]["requests"]))
check("feedback stored (rating 1-5 only)", req("POST", "/feedback", {"id": "f" + "a1b2c3d4e5", "rating": 5}, token=T)[0] == 200 and req("POST", "/feedback", {"id": "f" + "b2c3d4e5f6", "rating": 9}, token=T)[0] == 400)
check("heartbeat recorded", req("POST", "/heartbeat", {"room": "0516", "version": "1.2"}, token=T)[0] == 200 and STAFF("GET", "/staff/api/state")[1]["tvs"]["0516"]["version"] == "1.2")
check("DND recorded for own room; another room's DND refused", req("POST", "/rooms/0516/dnd", {"enabled": True}, token=T)[0] == 200 and STAFF("GET", "/staff/api/state")[1]["rooms"]["0516"]["dnd"] is True and req("POST", "/rooms/0517/dnd", {"enabled": True}, token=T)[0] == 403 and req("POST", "/rooms/0516/dnd", {"enabled": "yes"}, token=T)[0] == 400)

print("\n=== Staff ===")
c, b, h = req("GET", "/staff")
check("/staff without login -> 401 with a login prompt", c == 401 and "Basic" in h.get("WWW-Authenticate", ""))
check("/staff with a wrong password -> 401", req("GET", "/staff", staff="wrong")[0] == 401)
c, b, h = req("GET", "/staff", staff=PW)
check("/staff with the password -> page, with a strict content-security-policy", c == 200 and "Lamora TV" in b and "default-src 'none'" in h.get("Content-Security-Policy", ""))
check("staff API cannot be driven by a plain cross-site request (needs X-Staff + JSON)", req("POST", f"/staff/api/orders/{oid}", {"status": "delivered"}, staff=PW)[0] == 400)
check("staff API has no CORS headers", "Access-Control-Allow-Origin" not in req("GET", "/staff/api/state", staff=PW)[2])
check("staff marks the online order paid -> the TV's poll sees 'paid'", STAFF("POST", f"/staff/api/orders/{qid}", {"payment": "paid"})[0] == 200 and req("GET", f"/orders/{qid}", token=T)[1]["payment"] == "paid")
check("staff changes an order's status", STAFF("POST", f"/staff/api/orders/{oid}", {"status": "preparing"})[0] == 200 and STAFF("POST", f"/staff/api/orders/{oid}", {"status": "fried"})[0] == 400)
check("staff sends a message; the room's TV gets it, another room does not", STAFF("POST", "/staff/api/messages", {"room": "0516", "text": "Your laundry is ready"})[0] == 200 and any(m["text"] == "Your laundry is ready" for m in req("GET", "/rooms/0516/messages", token=T)[1]["messages"]) and not req("GET", "/rooms/0517/messages", token=T2)[1]["messages"])
check("a message to * reaches every room", STAFF("POST", "/staff/api/messages", {"room": "*", "text": "Fire drill at 3 pm"})[0] == 200 and any(m["text"] == "Fire drill at 3 pm" for m in req("GET", "/rooms/0517/messages", token=T2)[1]["messages"]))
check("a TV cannot read another room's messages", req("GET", "/rooms/0517/messages", token=T)[0] == 403)
rep = STAFF("GET", "/staff/api/report")[1]
check("daily report: 1 food order (Rp200.860), 1 online food order paid method, 1 transfer (Rp350.000)", rep["orders"]["count"] == 2 and rep["transfers"]["count"] == 1 and rep["transfers"]["revenue"] == 350000 and rep["revenue"] == 200860 * 2 + 350000 and rep["feedback"]["average"] == 5.0, rep)
sc = [req("GET", "/staff", staff="bad")[0] for _ in range(12)]
check("repeated wrong passwords are rate-limited (429)", 429 in sc, sc)
check("... and the right password still works afterwards", req("GET", "/staff", staff=PW)[0] == 200)
codes = [req("GET", f"/orders/{oid}", token=T)[0] for _ in range(70)]
check("a TV that sends too many requests is slowed down (429)", 429 in codes)

print("\n=== persistence ===")
srv.terminate(); srv.wait(5)
srv = start()
check("orders and requests survive a restart", len(STAFF("GET", "/staff/api/state")[1]["orders"]) == 3 and len(STAFF("GET", "/staff/api/state")[1]["requests"]) == 1)
check("a restart keeps the paid status", req("GET", f"/orders/{qid}", token=T)[1]["payment"] == "paid")
srv.terminate(); srv.wait(5)

print("\n=== without a gateway ===")
os.remove(DATA + "/gateway.mjs"); srv = start()
c, b, _ = req("POST", "/orders", dict(order, id="o" + "a9b8c7d6e5", payment="qris", online=True), token=T)
check("online order without a gateway: accepted, no QR string (the TV tells the guest the team will help)", c == 200 and "pay" not in b, b)
check("... and staff see it needs a payment link", [o for o in STAFF("GET", "/staff/api/state")[1]["orders"] if o["id"] == "o" + "a9b8c7d6e5"][0]["paymentStatus"] == "pending")
srv.terminate(); srv.wait(5)

print("\n=== the real TV page against this server ===")
shutil.rmtree(DATA); os.makedirs(DATA)
r = run_node(proj + "/server/make-tokens.mjs", "0516"); T = r.stdout.strip().split(",")[1]
json.dump({"items": [{"name": n, "price": p} for n, p in (("Tofu Salad", 35000), ("Beef Soup", 96000))], "charges": [["Service charge", 0.1, 0], ["Tax", 0.1, 1]]}, open(DATA + "/menu.json", "w"))
json.dump({"YIA Airport": 350000, "Adisutjipto Airport (JOG)": 150000, "Tugu Railway Station": 90000}, open(DATA + "/transfer.json", "w"))
open(DATA + "/gateway.mjs", "w").write("export async function createCharge(o){ return { value: '00020101021226GW-' + o.id } }\n")
srv = start()
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1366, "height": 768}, http_credentials={"username": "staff", "password": PW})
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    q = f"?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr.&api={BASE}&token={T}&menu=page"
    pg.goto("file://" + page + q); pg.wait_for_timeout(500); pg.evaluate("C.kitchen=null")
    check("page uses the server (API set, WhatsApp mode off)", pg.evaluate("API") == BASE and pg.evaluate("WAMODE()") is False)
    check("heartbeat reached the server", "0516" in STAFF("GET", "/staff/api/state")[1]["tvs"])
    pg.evaluate("S.cart={'Tofu Salad':2,'Beef Soup':1};ord();document.querySelector('[data-pay=qris]').click();document.querySelector('[data-place]').click()"); pg.wait_for_timeout(500)
    o = STAFF("GET", "/staff/api/state")[1]["orders"][0]
    check("TV order arrives on the server with correct totals", o["room"] == "0516" and o["total"] == 200860 and o["payment"] == "qris" and o["paymentStatus"] == "pending", o)
    check("TV shows the payment QR from the server", pg.evaluate("S.modal") == "p" and "Waiting for payment" in pg.inner_text("#ps"))
    STAFF("POST", f"/staff/api/orders/{o['id']}", {"payment": "paid"}); pg.wait_for_timeout(5800)
    check("TV shows 'Payment received' after staff mark it paid", "Payment received" in pg.inner_text("#ps"), pg.inner_text("#ps"))
    pg.evaluate("closeM();show('rq')")
    idx = pg.evaluate("C.req.map(r=>r[2])").index("Extra ice")
    pg.evaluate("document.querySelector('[data-req=\"%d\"]').click()" % idx); pg.wait_for_timeout(400)
    check("service request arrives on the server", any(r["title"] == "Extra ice" and r["room"] == "0516" for r in STAFF("GET", "/staff/api/state")[1]["requests"]))
    pg.evaluate("setDND(true)"); pg.wait_for_timeout(300); pg.evaluate("closeM()")
    check("Do Not Disturb reaches the server", STAFF("GET", "/staff/api/state")[1]["rooms"]["0516"]["dnd"] is True)
    pg.evaluate("transferDlg();S.tr.day=1;S.tr.time=600;S.tr.dest=1;transferDlg();document.querySelector('[data-trgo]').click()"); pg.wait_for_timeout(400)
    t = [o for o in STAFF("GET", "/staff/api/state")[1]["orders"] if o["type"] == "transfer"]
    check("airport transfer booking arrives with the server-side price", len(t) == 1 and t[0]["dest"] == "Adisutjipto Airport (JOG)" and t[0]["total"] == 150000 and t[0]["time"] == "10:00", t[:1])
    pg.evaluate("closeM();rateDlg();document.querySelector('[data-rate=\"4\"]').click()"); pg.wait_for_timeout(300)
    check("feedback arrives", STAFF("GET", "/staff/api/state")[1]["feedback"][0]["rating"] == 4)
    STAFF("POST", "/staff/api/messages", {"room": "0516", "text": "Welcome back, Mr. Siswanto"}); pg.evaluate("closeM();loadMsgs()"); pg.wait_for_timeout(400)
    check("staff message shows on the TV as an unread badge", pg.inner_text("#bdg") == "1", pg.inner_text("#bdg"))
    pg.evaluate("A.notif()"); check("... and in the Notifications dialog", "Welcome back, Mr. Siswanto" in pg.inner_text("#box"))
    check("no page errors", not errs, errs)
    # staff page with hostile text in a guest name
    evil = "<img src=x onerror=window.__x=1>"
    req("POST", "/orders", {"id": "o" + "x1y2z3w4v5", "type": "food", "room": "0516", "guest": evil, "items": [{"name": "Tofu Salad", "qty": 1, "price": 1}], "notes": [evil], "payment": "cash"}, token=T)
    req("POST", "/requests", {"id": "r" + "x1y2z3w4v5", "room": "0516", "title": evil, "dept": evil, "text": evil}, token=T)
    sp = ctx.new_page(); serrs = []; sp.on("pageerror", lambda e: serrs.append(str(e)))
    sp.goto(BASE + "/staff"); sp.wait_for_timeout(900)
    check("staff page lists the live order and request", "Room 0516" in sp.inner_text("#orders") and "Tofu Salad" in sp.inner_text("#orders") and "Extra ice" in sp.inner_text("#reqs"))
    check("hostile HTML in a note / title is shown as text and never runs", sp.evaluate("window.__x") is None and "<img" in sp.inner_text("#orders") + sp.inner_text("#reqs") and sp.evaluate("document.querySelectorAll('#orders img,#reqs img').length") == 0)
    sp.screenshot(path=f"{shots}/staff_page.png")
    first_new = sp.locator("#orders .it", has_text="Tofu Salad").filter(has=sp.locator("button", has_text="Preparing")).first
    first_new.locator("button", has_text="Preparing").click(); sp.wait_for_timeout(500)
    check("clicking Preparing on the staff page changes the order", any(o["status"] == "preparing" for o in STAFF("GET", "/staff/api/state")[1]["orders"]))
    sp.fill("#mroom", "0516"); sp.fill("#mtext", "Hello from the front desk"); sp.click("#msend"); sp.wait_for_timeout(500)
    check("the message form on the staff page sends to the room", any(m["text"] == "Hello from the front desk" for m in req("GET", "/rooms/0516/messages", token=T)[1]["messages"]))
    check("staff page header shows today's totals", "orders" in sp.inner_text("#rep") and "Rp" in sp.inner_text("#rep"), sp.inner_text("#rep"))
    check("no errors on the staff page", not serrs, serrs)
    b.close()
srv.terminate(); srv.wait(5)
shutil.rmtree(tmp, ignore_errors=True)
print("\n%d/%d checks passed" % (sum(res), len(res)))
sys.exit(0 if all(res) else 1)
