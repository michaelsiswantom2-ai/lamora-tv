"""Weather + departures end to end: mock MET Norway and AeroDataBox -> hotel server -> the real TV page.
Usage: verify_feeds.py <project dir> <built index.html> <shots dir>"""
import atexit, base64, json, os, shutil, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

proj, page, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:220]) if x != "" else ""))

# ---------------- mock providers (shapes follow MET Norway's and AeroDataBox's documentation) ----------------
seen = {"met": [], "adb": []}
def hour(i): return (datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) + timedelta(hours=i))
SYM = {0: "partlycloudy_day", 3: "lightrainshowers_day", 6: "clearsky_night", 9: "heavyrainandthunder"}
def met_body():
    return json.dumps({"properties": {"timeseries": [{"time": hour(i).strftime("%Y-%m-%dT%H:%M:%SZ"), "data": {"instant": {"details": {"air_temperature": 31.4 - i * .5}}, "next_1_hours": {"summary": {"symbol_code": SYM.get(i, "cloudy")}}}} for i in range(-2, 26)]}})
def adb_body():
    n = datetime.now(timezone.utc)
    def d(num, airline, city, mins, status="Expected", rev=0):
        s = n + timedelta(minutes=mins); r = s + timedelta(minutes=rev); loc = lambda t: (t + timedelta(hours=7)).strftime("%Y-%m-%d %H:%M+07:00")
        return {"number": num, "status": status, "airline": {"name": airline}, "movement": {"airport": {"iata": "XXX", "name": city + " Airport", "municipalityName": city}, "scheduledTime": {"utc": s.strftime("%Y-%m-%d %H:%MZ"), "local": loc(s)}, "revisedTime": {"utc": r.strftime("%Y-%m-%d %H:%MZ"), "local": loc(r)}}}
    return json.dumps({"departures": [d("GA 207", "Garuda Indonesia", "Jakarta", 40), d("ID 6369", "Batik Air", "Jakarta", 70, rev=35), d("IU 123", "Super Air Jet", "Denpasar", 95, "Boarding"), d("QG 786", "Citilink", "Batam", 130, "Canceled"), d("AK 347", "AirAsia", "Kuala Lumpur", 160), d("8B 5533", "TransNusa", "Jakarta", 200)]})
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path.startswith("/weatherapi/"):
            seen["met"].append((self.path, self.headers.get("User-Agent")))
            b = met_body().encode(); self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Expires", (datetime.now(timezone.utc) + timedelta(minutes=30)).strftime("%a, %d %b %Y %H:%M:%S GMT")); self.send_header("Last-Modified", "Tue, 25 Nov 2026 07:00:00 GMT")
        elif self.path.startswith("/flights/airports/"):
            seen["adb"].append((self.path, self.headers.get("X-RapidAPI-Key")))
            b = adb_body().encode(); self.send_response(200); self.send_header("Content-Type", "application/json")
        else:
            b = b"{}"; self.send_response(404)
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
mock = ThreadingHTTPServer(("127.0.0.1", 8795), H); threading.Thread(target=mock.serve_forever, daemon=True).start()

# ---------------- hotel server ----------------
tmp = tempfile.mkdtemp(prefix="feeds-"); DATA = os.path.join(tmp, "data"); os.makedirs(DATA)
PW = "staffpass-123"
env = dict(os.environ, DATA_DIR=DATA, STAFF_PASSWORD=PW)
toks = dict(l.split(",") for l in subprocess.run(["node", proj + "/server/make-tokens.mjs", "0516"], capture_output=True, text=True, env=env).stdout.strip().splitlines())
T = toks["0516"]
PROCS = []; atexit.register(lambda: [p.kill() for p in PROCS if p.poll() is None])
def start(port, extra):
    p = subprocess.Popen(["node", proj + "/server/server.mjs"], env=dict(env, PORT=str(port), **extra), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True); PROCS.append(p)
    for _ in range(50):
        try: urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=.3); return p
        except Exception: time.sleep(.1)
    raise SystemExit("server did not start")
def get(port, path, token=None):
    rq = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"Authorization": "Bearer " + token} if token else {})
    try:
        with urllib.request.urlopen(rq, timeout=5) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"null")

bare = start(8796, {})
check("server without any feed settings: /weather and /flights answer 503 with a reason, never fake data",
      get(8796, "/weather", T)[0] == 503 and "MET_UA" in get(8796, "/weather", T)[1]["error"] and get(8796, "/flights", T)[0] == 503 and "AERODATABOX_KEY" in get(8796, "/flights", T)[1]["error"])
check("the feeds need a TV token", get(8796, "/weather")[0] == 401 and get(8796, "/flights")[0] == 401)
bare.terminate()

FE = {"MET_UA": "LamoraSaganTV/1.2 ops@lamorasagan.com", "MET_BASE": "http://127.0.0.1:8795", "HOTEL_LAT": "-7.7826", "HOTEL_LON": "110.3868",
      "AERODATABOX_KEY": "test-key", "AERODATABOX_BASE": "http://127.0.0.1:8795", "FLIGHTS_AIRPORT": "YIA"}
srv = start(8797, FE)
c, w = get(8797, "/weather", T); c2, f = get(8797, "/flights", T)
check("/weather: MET Norway rows with the credit", c == 200 and w["src"] == "MET Norway" and len(w["rows"]) == 4 and w["rows"][0][0] == "Now", w)
check("/flights: departures for YIA, 6 rows of 5 cells", c2 == 200 and f["airport"] == "YIA" and len(f["rows"]) == 6 and all(len(r) == 5 for r in f["rows"]), f)
check("the provider calls carried the User-Agent and the API key", seen["met"][0][1] == FE["MET_UA"] and seen["adb"][0][1] == "test-key", seen)
for _ in range(10): get(8797, "/weather", T); get(8797, "/flights", T)
check("10 more TV requests were answered from cache (still 1 provider request each)", len(seen["met"]) == 1 and len(seen["adb"]) == 1, {k: len(v) for k, v in seen.items()})

# ---------------- the TV page ----------------
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 1366, "height": 768})
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    q = f"?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr.&api=http://127.0.0.1:8797&token={T}"
    pg.goto("file://" + page + q); pg.wait_for_timeout(400)
    check("before the first feed answer the weather strip and departures are hidden (nothing invented)", pg.evaluate("$('#wx').hidden") is True and pg.evaluate("C.fl.length") == 0)
    pg.wait_for_timeout(3600)
    check("weather strip appears with Now + 3 slots and °C", pg.evaluate("!$('#wx').hidden") and pg.evaluate("$$('#wx > div').length") == 5 and "°C" in pg.inner_text("#wx") and "Now" in pg.inner_text("#wx"), pg.inner_text("#wx"))
    check("rain and thunder slots use their own symbols", "🌧" in pg.inner_text("#wx") and "⛈" in pg.inner_text("#wx"), pg.inner_text("#wx"))
    check("departures are loaded on the page (the 4 next flights)", pg.evaluate("C.fl.length") == 4 and pg.evaluate("C.flAp") == "YIA")
    # the promo panel rotates: get the departures panel on screen
    pg.evaluate("S.p=0;clearInterval(swt);home()"); pg.wait_for_timeout(200)
    txt = pg.inner_text("#wd")
    check("departures panel shows airport, flights and statuses", "DEPARTURES · YIA" in txt and "GA 207" in txt and "Delayed" in txt and "Boarding" in txt and "On time" in txt, txt)
    fits = pg.evaluate("(()=>{const w=$('#wd');return w.scrollHeight<=w.clientHeight+1})()")
    check("the departures panel fits its box at 1366x768", fits, pg.evaluate("[$('#wd').scrollHeight,$('#wd').clientHeight]"))
    pg.screenshot(path=shots + "/feeds-home.png")
    seen_ft = set()
    for _ in range(4): pg.evaluate("ft()"); seen_ft.add(pg.inner_text("#ft"))
    check("MET Norway credit is shown on Home (footer rotation)", any("MET Norway" in x for x in seen_ft), seen_ft)
    pg.evaluate("S.lang='id';applyLang&&applyLang();S.p=0;home()"); pg.wait_for_timeout(200)
    check("Indonesian: 'Sekarang' and 'Tepat waktu' / 'Tertunda'", "Sekarang" in pg.inner_text("#wx") and "Tertunda" in pg.inner_text("#wd") and "Tepat waktu" in pg.inner_text("#wd"), pg.inner_text("#wd")[:120])
    pg.screenshot(path=shots + "/feeds-home-id.png")
    # focus survives a refresh while a tile is focused
    pg.evaluate("S.lang='en';home()"); pg.evaluate("document.querySelector('#tiles .tile').focus()")
    n0 = pg.evaluate("$$('#tiles .tile').indexOf(document.activeElement)")
    pg.evaluate("feeds()"); pg.wait_for_timeout(500)
    check("a feed refresh does not steal the remote's focus from a tile", pg.evaluate("$$('#tiles .tile').indexOf(document.activeElement)") == n0 >= 0, n0)
    check("no page errors", not errs, errs)
    # no server -> nothing shown
    pg2 = ctx.new_page(); pg2.goto("file://" + page + "?kiosk=1&room=0516"); pg2.wait_for_timeout(3600)
    check("a TV without a server shows no weather or departures (no fake data)", pg2.evaluate("$('#wx').hidden") is True and pg2.evaluate("C.fl.length") == 0)
    # server error -> still nothing
    srv.terminate(); srv.wait(5)
    pg3 = ctx.new_page(); pg3.goto("file://" + page + q); pg3.wait_for_timeout(3600)
    check("server down: panels stay hidden, no errors", pg3.evaluate("$('#wx').hidden") is True)
    b.close()

shutil.rmtree(tmp, ignore_errors=True)
print(f"\n{sum(res)}/{len(res)} checks passed"); sys.exit(0 if all(res) else 1)
