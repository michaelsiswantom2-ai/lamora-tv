"""The app on a real Android TV system (an emulator on GitHub), with the real adb, the way the IT team uses it:
  - the test build (what Android Studio's Run installs) through `npm run tv`, linked to the laptop demo with adb reverse;
    Android Studio's launcher intent and the TV app list both find the app; it starts and stays up; the page inside the WebView
    reads the demo server, the remote's D-pad moves the focus, and an order reaches the kitchen board;
  - the Home tiles: a tile appears only for an app the TV has, and pressing it starts that app (stand-in apps with the real
    Netflix, Spotify, Prime Video and YouTube package names, made by make_stub_apps.py); Live TV opens the TV's own channel list if it has one;
  - the release build (what the TVs get) opened from the TV app list: it starts, reports its version to the server through the
    Java bridge (so the shrinker kept it), and cannot be inspected.
Needs: a booted emulator (adb sees exactly one device), node, python with websocket-client and pillow.
Usage: verify_tv_emulator.py <project dir> <debug apk> <release apk> <shots dir> <label> [<stand-in apps dir>]"""
import base64, json, os, re, signal, subprocess, sys, tempfile, time, urllib.request
import websocket
from PIL import Image

proj, debug_apk, release_apk, shots, label = sys.argv[1:6]
stubs = sys.argv[6] if len(sys.argv) > 6 else ""
os.makedirs(shots, exist_ok=True)
PKG, ACT = "com.lamorasagan.tv", "com.lamorasagan.tv/.MainActivity"
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:500]) if x != "" else ""), flush=True)
def sh(*a, timeout=120):
    r = subprocess.run(list(a), capture_output=True, text=True, timeout=timeout); return (r.stdout + r.stderr).strip()
def adb(*a, timeout=120): return sh("adb", *a, timeout=timeout)
def get(url, user=None, pw=None):
    h = {"Authorization": "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()} if user else {}
    with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=10) as r: return json.loads(r.read().decode())
def resumed():
    d = adb("shell", "dumpsys", "activity", "activities")
    return any(ACT in l for l in d.splitlines() if "ResumedActivity" in l)
def wait(f, secs):
    t0 = time.time()
    while time.time() - t0 < secs:
        try:
            v = f()
            if v: return v
        except Exception: pass
        time.sleep(1)
    return None
def screenshot(name):
    p = os.path.join(shots, f"{label}_{name}.png")
    with open(p, "wb") as f: f.write(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True, timeout=60).stdout)
    im = Image.open(p).convert("RGB").resize((160, 90))
    return p, len(set(im.getdata()))           # distinct colours: a blank or black screen has a handful
def crashes(): return [l for l in adb("logcat", "-d", "-b", "crash").splitlines() if PKG in l or "FATAL" in l]

# ---- the device ----
print(f"Device: {adb('shell', 'getprop', 'ro.product.model')}, Android {adb('shell', 'getprop', 'ro.build.version.release')} (API {adb('shell', 'getprop', 'ro.build.version.sdk')})")
wv = re.search(r"Current WebView package \(name, version\): \((.*?)\)", adb("shell", "dumpsys", "webviewupdate"))
print("WebView:", wv.group(1) if wv else "unknown", flush=True)
adb("logcat", "-c")

# ---- the laptop demo on this machine ----
tmp = tempfile.mkdtemp(prefix="emu-demo-")
demo = subprocess.Popen(["node", os.path.join(proj, "tools/demo.mjs"), "--reset", "--port", "8787", "--data", tmp], cwd=proj,
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
out = ""
t0 = time.time()
while time.time() - t0 < 60:
    line = demo.stdout.readline(); out += line
    if line.strip() == "DEMO READY" or (not line and demo.poll() is not None): break
check("the laptop demo runs on this machine", "DEMO READY" in out, out[-300:])
PW = dict(re.findall(r"/staff(?:/kitchen|/menu)?\s+(staff|kitchen|fnb)\s+(\S+)", out))
B = "http://127.0.0.1:8787"

try:
    # ---- the test build, through npm run tv ----
    r = subprocess.run(["node", os.path.join(proj, "tools/tv.mjs"), "--serial", adb("get-serialno"), "--apk", debug_apk, "--room", "0516",
                        "--guest", "Demo Guest", "--data", tmp], capture_output=True, text=True, timeout=300)
    print(r.stdout + r.stderr)
    check("npm run tv installs the test build, links the demo and opens the app", r.returncode == 0 and "Opened Lamora TV" in r.stdout, (r.stdout + r.stderr)[-400:])
    for cat in ("LAUNCHER", "LEANBACK_LAUNCHER"):
        got = adb("shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", f"android.intent.category.{cat}", PKG).splitlines()
        check(f"{'Android Studio Run (LAUNCHER)' if cat == 'LAUNCHER' else 'the TV app list (LEANBACK_LAUNCHER)'} finds the app's start screen", got and got[-1] == ACT, got)
    check("the app is on screen (resumed) within 20 s", wait(resumed, 20))
    pid = wait(lambda: adb("shell", "pidof", PKG).strip(), 10)
    check("its process is running", pid)

    # ---- inside the WebView (test builds can be inspected) ----
    sock = wait(lambda: re.search(r"@(webview_devtools_remote_\d+)", adb("shell", "cat", "/proc/net/unix")).group(1), 20)
    check("the test build can be inspected (chrome://inspect)", sock, adb("shell", "cat", "/proc/net/unix")[-300:] if not sock else "")
    adb("forward", "tcp:9333", f"localabstract:{sock}")
    find_page = lambda: next(p for p in json.loads(urllib.request.urlopen("http://127.0.0.1:9333/json", timeout=5).read()) if p.get("url", "").startswith("file:///android_asset/index.html"))
    page = wait(find_page, 20)
    check("the WebView shows the page bundled in the APK", page, "")
    conn = {"ws": websocket.create_connection(page["webSocketDebuggerUrl"], timeout=20, suppress_origin=True), "id": page["id"]}
    def reconnect(new=True):
        """The app may rebuild its WebView when it comes back on screen, and a page that is going away can still be listed for a moment:
        try the listed pages, newest first, and keep the one that answers and is visible."""
        try: conn["ws"].close()
        except Exception: pass
        t0 = time.time()
        while time.time() - t0 < 25:
            m = re.search(r"@(webview_devtools_remote_\d+)", adb("shell", "cat", "/proc/net/unix"))
            if m:
                adb("forward", "tcp:9333", f"localabstract:{m.group(1)}")
                try: cands = [p for p in json.loads(urllib.request.urlopen("http://127.0.0.1:9333/json", timeout=5).read()) if p.get("url", "").startswith("file:///android_asset/index.html")]
                except Exception: cands = []
                for p in reversed(cands):
                    try:
                        conn["ws"] = websocket.create_connection(p["webSocketDebuggerUrl"], timeout=5, suppress_origin=True); conn["id"] = p["id"]
                        if js1("typeof C!=='undefined'&&!!document.querySelector('#tiles .tile')&&document.visibilityState=='visible'"):
                            conn["ws"].settimeout(20); return True
                        conn["ws"].close()
                    except Exception: pass
            time.sleep(1)
        return False
    n = [0]
    def js(expr, retry=True):
        try: return js1(expr)
        except (websocket.WebSocketException, OSError):        # the page went away (rebuilt): find it again once
            if not retry or not reconnect(new=False): raise
            return js1(expr)
    def js1(expr):
        n[0] += 1
        ws = conn["ws"]
        ws.send(json.dumps({"id": n[0], "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True, "awaitPromise": True}}))
        while True:
            m = json.loads(ws.recv())
            if m.get("id") == n[0]:
                r = m.get("result", {})
                if "exceptionDetails" in r: raise RuntimeError(json.dumps(r["exceptionDetails"])[:300])
                return r.get("result", {}).get("value")
    st = wait(lambda: js("typeof C!=='undefined'&&C.fl.length>0&&JSON.stringify({api:API,room:C.guest.room,fl:C.fl.length,w:innerWidth,h:innerHeight,errs:ERR.n,last:ERR.last,ver:cfg('version'),scr:S.scr})"), 30)
    st = json.loads(st) if st else {}
    print("page state:", st)
    check("the page uses the laptop demo through adb reverse, as room 0516, and shows its departures", st.get("api") == "http://localhost:8787" and st.get("room") == "0516" and st.get("fl", 0) >= 3, st)
    check("the bridge gives the page the app version (1.4)", st.get("ver") == "1.4", st)
    check("no script errors in the page", st.get("errs") == 0, st)
    check("the greeting names the demo guest", js("document.body.innerText.includes('Demo Guest')"))
    t1, colours = time.time(), 0
    while time.time() - t1 < 20 and colours <= 200:
        p, colours = screenshot("home"); time.sleep(1)
    check("the TV screen shows the page (not a blank screen)", colours > 200, f"{p}: {colours} colours")

    before = js("(document.activeElement&&(document.activeElement.id||document.activeElement.className||document.activeElement.tagName))+'|'+JSON.stringify(document.activeElement.getBoundingClientRect())")
    adb("shell", "input", "keyevent", "KEYCODE_DPAD_RIGHT"); time.sleep(0.8)
    after = js("(document.activeElement&&(document.activeElement.id||document.activeElement.className||document.activeElement.tagName))+'|'+JSON.stringify(document.activeElement.getBoundingClientRect())")
    check("the remote's D-pad (Right) moves the focus on the page", before != after, f"{before} -> {after}")
    adb("shell", "input", "keyevent", "KEYCODE_DPAD_LEFT"); time.sleep(0.5)

    js("show('rs')")
    has_menu = wait(lambda: js("document.querySelector('#rs').innerText.includes('Tofu Salad')"), 20)
    check("Room Service shows the demo server's menu", has_menu)
    # the kitchen hours follow the emulator's real clock (closed after 22:30 hotel time): a late run must still be able to order
    js("C.kitchen=null;S.cart={'Tofu Salad':1};ord();document.querySelector('[data-pay=cash]').click();document.querySelector('[data-place]').click()")
    k = wait(lambda: [o for o in get(B + "/staff/api/kitchen", "kitchen", PW["kitchen"])["orders"] if o.get("room") == "0516"], 20)
    check("an order placed in the app reaches the demo's kitchen board", k and k[0]["items"][0]["name"] == "Tofu Salad", k)
    time.sleep(1); screenshot("order_placed")
    js("closeM&&S.modal&&closeM();show('home');home()")

    # ---- the Home tiles start the TV's apps ----
    top = lambda: next((l for l in adb("shell", "dumpsys", "activity", "activities").splitlines() if "ResumedActivity" in l), "")
    tiles = lambda: js("home();[...document.querySelectorAll('#tiles .tile[data-app]')].map(e=>e.dataset.app)")
    APPS = {"Netflix": "com.netflix.ninja", "Spotify": "com.spotify.tv.android", "Prime Video": "com.amazon.amazonvideo.livingroom", "YouTube": "com.google.android.youtube.tv"}
    on_tv = lambda: {name for name, pkg in APPS.items() if f"package:{pkg}" in adb("shell", "pm", "list", "packages", pkg).split()}
    before, have = tiles(), on_tv()
    print("streaming apps already on this emulator:", sorted(have) or "none")
    check("a tile shows exactly for the streaming apps the TV has", set(APPS) & set(before) == have, f"tiles {before}, installed {sorted(have)}")
    if stubs:
        for name, pkg in APPS.items():
            if name in have: continue                                  # the emulator image has the real app (YouTube): use that one
            r = adb("install", "-r", os.path.join(stubs, pkg + ".apk"))
            if "Success" not in r: print("stand-in install:", pkg, r)
        after = tiles()
        check("once the apps are installed, their tiles appear (Spotify, Prime Video, Netflix, YouTube)", set(APPS) <= set(after), after)
        for name, pkg in APPS.items():
            js(f"document.querySelector('[data-app=\"{name}\"]').click()")
            opened = wait(lambda: pkg + "/" in top(), 15)
            check(f"pressing the {name} tile starts {pkg}", opened, top())
            adb("shell", "am", "start", "-n", ACT)                   # back to the hotel screen (the remote's Home does this on a real TV)
            back = wait(resumed, 15); page_ok = back and reconnect()
            check(f"... and the hotel screen comes back after {name}", page_ok, "" if page_ok else ("app resumed, page not reachable" if back else "app not resumed"))
    live = "Live TV" in tiles()
    has_live = js("!!(window.Android&&Android.hasLive&&Android.hasLive('com.android.tv,com.google.android.tv'))")
    check("the Live TV tile shows exactly when the TV has a Live TV app", live == bool(has_live), f"tile {live}, hasLive {has_live}")
    if live:
        js("document.querySelector('[data-app=\"Live TV\"]').click()")
        opened = wait(lambda: PKG not in top() and "ResumedActivity" in top(), 15)
        check("pressing Live TV opens the TV's own Live TV app", opened, top())
        adb("shell", "am", "start", "-n", ACT); wait(resumed, 15); reconnect()
    conn["ws"].close()
    check("the test build did not crash", not crashes(), crashes()[:5])

    # ---- the release build, opened from the TV app list ----
    adb("forward", "--remove-all")
    adb("uninstall", PKG)                       # signed with the same test key, but start clean as a TV would
    out_i = adb("install", "-r", release_apk, timeout=300)
    check("the release APK installs", "Success" in out_i, out_i)
    r = subprocess.run(["node", os.path.join(proj, "tools/tv.mjs"), "--serial", adb("get-serialno"), "--no-install", "--room", "0517", "--data", tmp], capture_output=True, text=True, timeout=120)
    check("npm run tv --no-install provisions it as room 0517", r.returncode == 0, (r.stdout + r.stderr)[-300:])
    adb("shell", "am", "force-stop", PKG); time.sleep(1)        # (not the Home key: with two Home apps Android would ask which one)
    adb("shell", "monkey", "-p", PKG, "-c", "android.intent.category.LEANBACK_LAUNCHER", "1")
    check("opened from the TV app list, the release build comes on screen", wait(resumed, 20))
    hb = wait(lambda: next((x for x in get(B + "/staff/api/rooms", "staff", PW["staff"])["rooms"] if x.get("room") == "0517" and x.get("tv")), None), 30)
    check("it reports to the server with version 1.4, read through the Java bridge (the shrinker kept it)", hb and hb["tv"].get("version") == "1.4", hb)
    if not hb: print("logcat (chromium, the app):\n" + "\n".join(adb("logcat", "-d", "-s", "chromium:*", "Lamora:*", "AndroidRuntime:*").splitlines()[-40:]))
    check("... without page errors", hb and hb["tv"].get("errs") == 0, hb and hb.get("tv"))
    # the page reports to the server from its first script line, which can be before the first frame is on screen: wait for the picture
    t1, colours = time.time(), 0
    while time.time() - t1 < 20 and colours <= 200:
        p, colours = screenshot("release_home"); time.sleep(1)
    check("the release build shows the page (not a blank screen)", colours > 200, f"{p}: {colours} colours after {time.time() - t1:.0f} s")
    if colours <= 200:
        print("screen state:\n" + "\n".join(l.strip() for l in adb("shell", "dumpsys", "window").splitlines() if "mCurrentFocus" in l or "mFocusedApp" in l or "mScreenOn" in l or "mAwake" in l))
        print("logcat:\n" + "\n".join(adb("logcat", "-d", "-s", "chromium:*", "ActivityTaskManager:I", "AndroidRuntime:*", "cr_*:*").splitlines()[-30:]))
    check("the release build cannot be inspected (no WebView debugging for guests)", "webview_devtools_remote" not in adb("shell", "cat", "/proc/net/unix")
          and "DEBUGGABLE" not in adb("shell", "dumpsys", "package", PKG))
    check("the release build did not crash", not crashes(), crashes()[:5])
finally:
    demo.send_signal(signal.SIGINT)
    try: demo.wait(10)
    except Exception: demo.kill()
    with open(os.path.join(shots, f"{label}_logcat.txt"), "w") as f: f.write(adb("logcat", "-d", "-t", "3000"))

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
