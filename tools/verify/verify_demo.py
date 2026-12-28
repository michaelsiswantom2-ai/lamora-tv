"""The laptop demo (npm run demo): it starts, prints working addresses and logins, the TV page in it reads the server's menu and
departures, an order reaches the kitchen board, a restart keeps the data and the room tokens, and --lan uses random passwords.
Usage: verify_demo.py <project dir> <shots dir>"""
import base64, json, os, re, shutil, signal, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright

proj, shots = os.path.abspath(sys.argv[1]), sys.argv[2]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:300]) if x != "" else ""))

tmp = tempfile.mkdtemp(prefix="demo-")
DATA = os.path.join(tmp, "data")
PROCS = []
import atexit
atexit.register(lambda: [p.kill() for p in PROCS if p.poll() is None])

def start(*extra, port=28787):
    p = subprocess.Popen(["node", os.path.join(proj, "tools/demo.mjs"), "--port", str(port), "--data", DATA, *extra], cwd=proj,
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    PROCS.append(p); out = ""
    t0 = time.time()
    while time.time() - t0 < 40:
        line = p.stdout.readline()
        if not line and p.poll() is not None: break
        out += line
        if line.strip() == "DEMO READY": return p, out
    raise SystemExit("demo did not start:\n" + out)

def stop(p):
    p.send_signal(signal.SIGINT)
    try: rest = p.communicate(timeout=10)[0]
    except subprocess.TimeoutExpired: p.kill(); rest = ""
    return rest

def get(url, user=None, pw=None, token=None):
    h = {}
    if user: h["Authorization"] = "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()
    if token: h["Authorization"] = "Bearer " + token
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=5) as r: return r.status, r.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()

p, out = start("--reset")
tv = re.search(r"Room 0516\s+(http://localhost:28788/\S+)", out)
logins = dict(re.findall(r"/staff(?:/kitchen|/menu)?\s+(staff|kitchen|fnb)\s+(\S+)", out))
check("the demo prints the TV address for room 0516 and a login for staff, kitchen and F&B", tv and set(logins) == {"staff", "kitchen", "fnb"}, out[-400:])
TVURL = tv.group(1) if tv else ""
toks = dict(l.split(",") for l in open(os.path.join(DATA, "demo-rooms.csv")).read().split())
check("three demo rooms get tokens; the server's tokens.json keeps only their hashes",
      set(toks) == {"0516", "0517", "0518"} and all(t not in open(os.path.join(DATA, "tokens.json")).read() for t in toks.values()))
B = "http://127.0.0.1:28787"
st, body = get(B + "/staff/api/menu", "staff", logins.get("staff"))
check("the staff login works and the sample menu is loaded", st == 200 and json.loads(body)["hasMenu"] and "Tofu Salad" in body, st)
check("a wrong password is refused", get(B + "/staff", "staff", "wrong-password")[0] == 401)
check("the TV token answers /ping for its own room", (lambda r: r[0] == 200 and json.loads(r[1])["room"] == "0516")(get(B + "/ping", token=toks["0516"])))
fl = json.loads(get(B + "/flights", token=toks["0516"])[1])
check("sample departures are served and are still ahead of the hotel clock", fl.get("airport") == "YIA" and len(fl.get("rows", [])) == 6, fl)
tr = json.loads(get(B + "/trains", token=toks["0516"])[1])
check("the sample train timetable is accepted (dated today)", "Tugu" in tr.get("stations", {}), tr)
check("the TV page is served (the same built file the APK carries)", get("http://127.0.0.1:28788/")[0] == 200 and get("http://127.0.0.1:28788/x")[0] == 404)

with sync_playwright() as pw:
    b = pw.chromium.launch(); pg = b.new_page(viewport={"width": 1366, "height": 768})
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(TVURL); pg.wait_for_timeout(4200)
    check("the TV page talks to the demo server", pg.evaluate("API") == "http://localhost:28787")
    check("Home greets the demo guest and shows the sample departures", "Demo Guest" in pg.inner_text("body") and pg.evaluate("C.fl.length") >= 3 and pg.evaluate("C.fl[0][0]") == "Garuda Indonesia")
    pg.screenshot(path=os.path.join(shots, "demo_home.png"))
    pg.evaluate("show('rs')"); pg.wait_for_timeout(1500)
    check("Room Service shows the server's menu", "Tofu Salad" in pg.inner_text("#rs"))
    pg.evaluate("S.cart={'Tofu Salad':2};ord();document.querySelector('[data-pay=cash]').click();document.querySelector('[data-place]').click()")
    pg.wait_for_timeout(1200)
    k = json.loads(get(B + "/staff/api/kitchen", "kitchen", logins.get("kitchen"))[1])
    ko = [o for o in k.get("orders", []) if o.get("room") == "0516"]
    check("an order placed on the TV appears on the kitchen board (kitchen login)", ko and any(i["name"] == "Tofu Salad" and i["qty"] == 2 for i in ko[0]["items"]), k)
    check("no script errors on the TV page", not errs, errs)
    b.close()

rest = stop(p)
check("Ctrl+C stops the demo and says where its data stays", "Demo stopped" in rest and p.returncode == 0, rest[-300:])
# a stand-in kitchen printer (raw TCP, as a network receipt printer on port 9100) for --printer
import socket, threading
printed = []
psock = socket.socket(); psock.bind(("127.0.0.1", 0)); psock.listen(5); PPORT = psock.getsockname()[1]
def printer_loop():
    while True:
        try: c, _ = psock.accept()
        except OSError: return
        data = b""
        while True:
            d = c.recv(4096)
            if not d: break
            data += d
        printed.append(data); c.close()
threading.Thread(target=printer_loop, daemon=True).start()

p, out2 = start("--printer", f"127.0.0.1:{PPORT}", "--printer-cols", "32")
check("--printer: the demo names the kitchen printer and the server uses it", f"Kitchen printer: 127.0.0.1:{PPORT} (32 characters per line)" in out2
      and json.loads(get(B + "/staff/api/kitchen", "kitchen", logins.get("kitchen"))[1]).get("printer", {}).get("addr") == f"127.0.0.1:{PPORT}", out2[-600:])
req = urllib.request.Request(B + "/orders", method="POST", headers={"Authorization": "Bearer " + toks["0516"], "Content-Type": "application/json"},
      data=json.dumps({"id": "demoprint0001", "room": "0516", "type": "food", "payment": "cash", "items": [{"name": "Tofu Salad", "qty": 1, "price": 1}], "notes": []}).encode())
urllib.request.urlopen(req, timeout=5).read()
for _ in range(60):
    if printed: break
    time.sleep(0.1)
tk = printed[0].decode("latin1") if printed else ""
check("--printer: a new order prints on it, 32 characters wide (--printer-cols)", "ROOM 0516" in tk and "1 x Tofu Salad" in tk and "-" * 32 + "\n" in tk and "-" * 33 not in tk, repr(tk[:300]))
psock.close()
toks2 = dict(l.split(",") for l in open(os.path.join(DATA, "demo-rooms.csv")).read().split())
check("a restart without --reset keeps the room tokens, so the old TV address still works", toks2 == toks and get(B + "/ping", token=toks["0516"])[0] == 200 and TVURL in out2)
s = json.loads(get(B + "/staff/api/state", "staff", logins.get("staff"))[1])
check("... and keeps the orders", any(o.get("room") == "0516" for o in s.get("orders", [])))
stop(p)

p, out3 = start("--lan", port=28797)
lan = dict(re.findall(r"/staff(?:/kitchen|/menu)?\s+(staff|kitchen|fnb)\s+(\S+)", out3))
check("--lan uses random passwords, not the fixed demo ones", lan and all(v != logins.get(k) for k, v in lan.items()) and get("http://127.0.0.1:28797/staff", "staff", lan.get("staff"))[0] == 200, lan)
check("--lan still opens the TV page on localhost (the page only talks to https or localhost)", "http://localhost:28798/?api=http%3A%2F%2Flocalhost%3A28797" in out3)
stop(p)
shutil.rmtree(tmp, ignore_errors=True)
print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
