"""Run every check on the project. From the project folder:   python3 tools/verify/run-all.py
Needs: node (+ npm install, or TOOLS_DIR=<folder with esbuild>), python3 with  playwright  opencv-python-headless  numpy
       (python3 -m pip install playwright opencv-python-headless numpy && python3 -m playwright install chromium)
Optional: ANDROID_JAR=<path to android.jar> also compiles the Java shell.
What it proves: layout at 1366x768 and 1024x576@1.334, D-pad, QR codes decode, payloads, the order server and staff page,
the placeholder guard, the shell compiles.  What it cannot prove: speed and memory on the real TV (use tools/check-tv.sh)."""
import os, re, shutil, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
PAGE = os.path.join(ROOT, "app/src/main/assets/index.html"); SHOTS = os.path.join(tempfile.gettempdir(), "lamora-shots")
env = dict(os.environ)
# builds of temporary copies (below) find esbuild in this project's node_modules unless TOOLS_DIR points elsewhere
env.setdefault("TOOLS_DIR", ROOT)
results = []
def step(name, cmd, cwd=ROOT, expect_fail=False):
    print(f"\n##### {name}", flush=True)
    r = subprocess.run(cmd, cwd=cwd, env=env, text=True, capture_output=True)
    out = r.stdout + r.stderr
    tail = [l for l in out.splitlines() if l.startswith(("FAIL", "WARN")) or "checks passed" in l or "Traceback" in l or "Error" in l]
    print("\n".join(tail[-25:]) if tail else out[-600:])
    ok = (r.returncode != 0) if expect_fail else (r.returncode == 0)
    results.append((name, ok)); print("=>", "ok" if ok else "FAILED")
    return r

step("build (test copy, placeholders allowed)", ["node", "tools/build.mjs", "--dev"])
r = step("build REFUSES the placeholder content (strict build must fail)", ["node", "tools/build.mjs"], expect_fail=True)
results[-1] = (results[-1][0], results[-1][1] and "BUILD REFUSED" in r.stderr)

# a build with real-looking values passes the guard and the page still runs
tmp = tempfile.mkdtemp(prefix="lamora-real-")
for d in ("web", "tools"): shutil.copytree(os.path.join(ROOT, d), os.path.join(tmp, d), ignore=shutil.ignore_patterns("verify"))
shutil.copy(os.path.join(ROOT, "LICENSES.txt"), tmp); shutil.copy(os.path.join(ROOT, "package.json"), tmp)
p = os.path.join(tmp, "web/index.html"); s = open(p, encoding="utf-8").read()
for a, b in (("wa:'6281200000000'", "wa:'6281234567890'"), ("tel:'(0274) 000-0000'", "tel:'(0274) 555-0100'"), ("logo:''", "logo:'logo.svg'"), (re.search(r"sample:\[[^\]]*\]", s).group(0), "sample:[]")):
    assert a in s, a; s = s.replace(a, b)
open(p, "w", encoding="utf-8").write(s)
open(os.path.join(tmp, "web/logo.svg"), "w").write('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#0b7a75"/></svg>')
step("build with real values passes the placeholder guard", ["node", "tools/build.mjs"], cwd=tmp)
out = os.path.join(tmp, "app/src/main/assets/index.html")
smoke = f"""
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={{'width':1366,'height':768}}); errs=[]
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.goto('file://{out}?kiosk=1&room=0516'); pg.wait_for_timeout(400)
    ok = not errs and pg.evaluate('C.sample.length')==0 and pg.evaluate("document.querySelector('#logo img').src.startsWith('data:image/svg+xml;base64,')") and pg.evaluate("document.querySelector('#logo img').naturalWidth")>0 and 'Permission is hereby granted' in open('{out}',encoding='utf-8').read()
    print('checks passed' if ok else 'FAIL', errs); raise SystemExit(0 if ok else 1)
"""
# the menu lives on the server (menuSrc 'server'): the sample menu and prices in the page no longer block a build; with menuSrc 'page' they do
s2 = s.replace("sample:[]", "sample:['menu','prices']"); open(p, "w", encoding="utf-8").write(s2)
step("server-managed menu: 'menu' and 'prices' left in the sample list do not block the build", ["node", "tools/build.mjs"], cwd=tmp)
s3 = s2.replace("menuSrc:'server'", "menuSrc:'page'"); open(p, "w", encoding="utf-8").write(s3)
r = step("page-managed menu: the same sample list is refused", ["node", "tools/build.mjs"], cwd=tmp, expect_fail=True)
results[-1] = (results[-1][0], results[-1][1] and "BUILD REFUSED" in r.stderr and "'menu', 'prices'" in r.stderr)
open(p, "w", encoding="utf-8").write(s); step("build with real values again (restores the page the smoke test loads)", ["node", "tools/build.mjs"], cwd=tmp)
step("the real-values page runs, has no sample flags and keeps the QR library's MIT notice", [sys.executable, "-c", smoke])
shutil.rmtree(tmp, ignore_errors=True)
step("build (test copy again, for the suites)", ["node", "tools/build.mjs", "--dev"])

V = HERE
step("layout, D-pad, orders, payments (verify.py)", [sys.executable, os.path.join(V, "verify.py"), PAGE, SHOTS])
step("WhatsApp ordering (verify_wa.py)", [sys.executable, os.path.join(V, "verify_wa.py"), PAGE, SHOTS])
step("audit fixes: home, notifications, language, DND, Wi-Fi, room service, requests, transfer, info, idle, rating (verify_star.py)", [sys.executable, os.path.join(V, "verify_star.py"), PAGE, SHOTS])
step("order server, staff page, page <-> server end to end (verify_server.py)", [sys.executable, os.path.join(V, "verify_server.py"), ROOT, PAGE, SHOTS])

step("weather + departures server module: cache, provider rules, stale data (feeds-test.mjs)", ["node", os.path.join(V, "feeds-test.mjs"), ROOT])
step("weather + departures: mock providers -> server -> the TV page (verify_feeds.py)", [sys.executable, os.path.join(V, "verify_feeds.py"), ROOT, PAGE, SHOTS])

step("kitchen board server: roles, status flow, sold out, PowerPro posting hook, room-charge CSV, train timetable (kitchen-test.mjs)", ["node", os.path.join(V, "kitchen-test.mjs"), ROOT])
step("kitchen board in a browser against the real server (verify_kitchen.py)", [sys.executable, os.path.join(V, "verify_kitchen.py"), ROOT, SHOTS])
step("promised times and the kitchen ticket printer, with a stand-in network printer (printer-test.mjs)", ["node", os.path.join(V, "printer-test.mjs"), ROOT])
step("menu editor server: logins, edits, pictures, undo history, what the TVs get, pricing (menu-test.mjs)", ["node", os.path.join(V, "menu-test.mjs"), ROOT])
step("menu editor in a browser (desktop + phone) and the TV reading the menu and photos from it (verify_menu.py)", [sys.executable, os.path.join(V, "verify_menu.py"), ROOT, PAGE, SHOTS])
step("room-service order taking server: phone, WhatsApp and desk orders, confirm with a time, decline with a reason, delivery and payment, roles (orders-test.mjs)", ["node", os.path.join(V, "orders-test.mjs"), ROOT])
step("order-taking page in a browser (desk, tablet, phone): phone and WhatsApp orders, confirming, declining, the runner's list, Indonesian, five screen sizes (verify_orders.py)", [sys.executable, os.path.join(V, "verify_orders.py"), ROOT, SHOTS])

step("hotel content server: staff-only, start, save, conflicts, checks, logo, history/restore, what the TVs get, transfer prices billed, TV count, request tiles with prices, app tiles, payment methods (content-test.mjs)", ["node", os.path.join(V, "content-test.mjs"), ROOT])
step("hotel content editor in a browser (desktop + phone, English + Indonesian) and the TV reading name, logo, Wi-Fi, promotions, info, hours, transfers, request tiles, app tiles, payment methods from it (verify_content.py)", [sys.executable, os.path.join(V, "verify_content.py"), ROOT, PAGE, SHOTS])

step("guest stays: check-in/out, in-house list, what each TV is told, message scoping, REQUIRE_STAY, audit trail, restart, daily backups (stay-test.mjs)", ["node", os.path.join(V, "stay-test.mjs"), ROOT])
step("front-desk Rooms page in a browser, and the TV greeting, forgetting and reloading by itself (verify_stay.py)", [sys.executable, os.path.join(V, "verify_stay.py"), ROOT, PAGE, SHOTS])

step("sales report numbers: period rules, by day/dish/room/destination/payment/how it came in, the CSV, staff-only, a TV order arriving (report-test.mjs)", ["node", os.path.join(V, "report-test.mjs"), ROOT])
step("sales report page in a browser: figures, chart, tables, periods, empty and wrong periods, Indonesian, five screen sizes (verify_report.py)", [sys.executable, os.path.join(V, "verify_report.py"), ROOT, SHOTS])

step("late check-out and room upgrades: offers, the guest's ask, confirm / decline / take back, the room bill, the PMS hook, the report (upsell-test.mjs)", ["node", os.path.join(V, "upsell-test.mjs"), ROOT])
step("late check-out and room upgrades in browsers: the content editor, the TV with the remote at three screen sizes, the Rooms page, the report, Indonesian (verify_upsell.py)", [sys.executable, os.path.join(V, "verify_upsell.py"), ROOT, PAGE, SHOTS])

step("check-out sign-out chain: server -> signout-worker.sh -> checkout.sh -> stub adb -> confirmation (verify_signout.py)", [sys.executable, os.path.join(V, "verify_signout.py"), ROOT])
step("laptop demo (npm run demo): logins, sample data, the TV page ordering to the kitchen, restart, --lan (verify_demo.py)", [sys.executable, os.path.join(V, "verify_demo.py"), ROOT, SHOTS])
step("npm run tv against a stand-in adb: install, link to the demo, open as a room, and its error messages (verify_tv_helper.py)", [sys.executable, os.path.join(V, "verify_tv_helper.py"), ROOT])

jar = os.environ.get("ANDROID_JAR")
if jar and os.path.exists(jar):
    out = tempfile.mkdtemp(prefix="jout-")
    step("Java shell compiles", ["javac", "-proc:none", "-Xlint:all", "-cp", jar, "-d", out, "app/src/main/java/com/lamorasagan/tv/MainActivity.java"])
else:
    print("\n(skipped: Java compile. Set ANDROID_JAR=<.../platforms/android-34/android.jar>, or just build in Android Studio.)")

print("\n================ SUMMARY")
for n, ok in results: print(("PASS  " if ok else "FAIL  ") + n)
print(f"\nscreenshots: {SHOTS}")
sys.exit(0 if all(ok for _, ok in results) else 1)
