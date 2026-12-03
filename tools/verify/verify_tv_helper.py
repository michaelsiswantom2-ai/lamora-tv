"""npm run tv (tools/tv.mjs) against a stand-in adb: what it sends to the TV, in which order, and what it says when something is wrong.
The real adb and a real Android TV are covered by verify_tv_emulator.py on GitHub. Usage: verify_tv_helper.py <project dir>"""
import json, os, subprocess, sys, tempfile, textwrap

proj = os.path.abspath(sys.argv[1])
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:400]) if x != "" else ""))

tmp = tempfile.mkdtemp(prefix="tvhelper-")
LOG = os.path.join(tmp, "adb.log")
stub = os.path.join(tmp, "adb")
open(stub, "w").write(textwrap.dedent(f"""\
    #!{sys.executable}
    import json, os, sys
    a = sys.argv[1:]
    open({LOG!r}, "a").write(json.dumps(a) + "\\n")
    mode = os.environ.get("STUB", "")
    if a[:1] == ["-s"]: a = a[2:]
    cmd = " ".join(a)
    def out(s, code=0): print(s); sys.exit(code)
    if a[0] == "connect": out("failed to connect to " + a[1] if mode == "noconnect" else "connected to " + a[1])
    if a[0] == "devices": out("List of devices attached\\n" + ("emulator-5554\\tdevice\\n10.0.0.9:5555\\tdevice" if mode == "two" else "emulator-5554\\tdevice"))
    if a[0] == "get-state": out("unauthorized" if mode == "unauth" else "device", 1 if mode == "unauth" else 0)
    if cmd.startswith("shell getprop ro.product.model"): out("MiTV-A32")
    if cmd.startswith("shell getprop ro.build.version.release"): out("11")
    if a[0] == "install": out("Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]" if mode == "incompat" and not os.path.exists({tmp!r} + "/uninstalled") else "Success", 0)
    if a[0] == "uninstall": open({tmp!r} + "/uninstalled", "w").write("1"); out("Success")
    if a[0] == "reverse": out(a[1].split(":")[1])
    if cmd.startswith("shell am start"): out("Starting: Intent {{ cmp=com.lamorasagan.tv/.MainActivity }}\\nStatus: ok\\nLaunchState: COLD\\nComplete")
    if cmd.startswith("shell dumpsys package"): out("pkgFlags=[ DEBUGGABLE HAS_CODE ]")
    out("")
    """))
os.chmod(stub, 0o755)
data = os.path.join(tmp, "demo"); os.makedirs(data)
open(os.path.join(data, "demo-rooms.csv"), "w").write("0516,TOK516abc\n0517,TOK517def\n")
apk = os.path.join(tmp, "lamora-tv-1.4-test-abc1234.apk"); open(apk, "wb").write(b"PK")
home = os.path.join(tmp, "home"); os.makedirs(os.path.join(home, "Downloads"))

def run(*args, stub_mode="", adb=stub, h=home):
    if os.path.exists(LOG): os.remove(LOG)
    for f in ("uninstalled",):
        if os.path.exists(os.path.join(tmp, f)): os.remove(os.path.join(tmp, f))
    env = {**os.environ, "ADB": adb, "STUB": stub_mode, "HOME": h, "USERPROFILE": h, "ANDROID_HOME": "", "ANDROID_SDK_ROOT": ""}
    r = subprocess.run(["node", os.path.join(proj, "tools/tv.mjs"), *args, "--data", data, "--port", "28799"], env=env, capture_output=True, text=True, timeout=60)
    calls = [json.loads(l) for l in open(LOG)] if os.path.exists(LOG) else []
    return r.returncode, r.stdout + r.stderr, calls

code, out, calls = run("192.168.1.50", "--apk", apk)
names = [" ".join(c[2:] if c[:1] == ["-s"] else c) for c in calls]
check("a TV address: connects to port 5555, waits for it, installs with -r, links the demo port, opens the app", code == 0 and
      names[0] == "connect 192.168.1.50:5555" and "get-state" in names and f"install -r {apk}" in names and "reverse tcp:28799 tcp:28799" in names
      and names.index(f"install -r {apk}") < names.index("reverse tcp:28799 tcp:28799") < next(i for i, n in enumerate(names) if n.startswith("shell am start")), names)
am = next(c for c in calls if "am" in c)
check("every adb call after connecting names the TV (-s 192.168.1.50:5555)", all(c[:2] == ["-s", "192.168.1.50:5555"] for c in calls[1:]), calls[1:3])
check("the app is force-restarted (-S) and waited for (-W) as room 0516 with the laptop demo's address and that room's token, each value quoted for the TV's shell",
      am[2:] == ["shell", "am", "start", "-W", "-S", "-n", "com.lamorasagan.tv/.MainActivity", "--es", "room", "'0516'", "--es", "api", "'http://localhost:28799'", "--es", "token", "'TOK516abc'"], am)
check("it says what it did, and mentions chrome://inspect for a test build", "Opened Lamora TV on 192.168.1.50:5555 as room 0516" in out and "chrome://inspect" in out and "MiTV-A32, Android 11" in out, out[-500:])
check("it notes when the laptop demo is not running (but still links the TV)", "not answering on port 28799" in out)

code, out, calls = run("10.0.0.7:5556", "--apk", apk, "--room", "0517", "--guest", "Ny. O'Brien")
am = next(c for c in calls if "am" in c)
check("an address with its own port is used as given; --room picks that room's token; a guest name with a quote survives the TV's shell",
      calls[0] == ["connect", "10.0.0.7:5556"] and "'TOK517def'" in am and am[-2:] == ["guest", "'Ny. O'\\''Brien'"], am)

code, out, calls = run("--serial", "emulator-5554", "--no-install")
check("--serial skips connecting; --no-install skips installing", code == 0 and not any(c[0] == "connect" for c in calls) and not any("install" in c for c in calls))

open(os.path.join(home, "Downloads", "lamora-tv-1.4-test-def5678.apk"), "wb").write(b"PK")
code, out, calls = run("--serial", "emulator-5554")
check("without --apk it installs the newest lamora-tv-*.apk from Downloads (the GitHub test APK, unzipped)",
      any(c[2:4] == ["install", "-r"] and c[4].endswith("lamora-tv-1.4-test-def5678.apk") for c in calls), [c for c in calls if "install" in c])

code, out, calls = run("--serial", "emulator-5554", h=os.path.join(tmp, "nohome"))
check("no APK anywhere: it says where to get one", code == 1 and "No APK found" in out and "lamora-tv-test-apk" in out, out[-300:])

code, out, calls = run("--serial", "emulator-5554", "--apk", apk, stub_mode="incompat")
check("an APK signed with another key: it stops and suggests --fresh", code == 1 and "--fresh" in out and not any("am" in c for c in calls), out[-300:])
code, out, calls = run("--serial", "emulator-5554", "--apk", apk, "--fresh", stub_mode="incompat")
seq = [c[2] for c in calls if c[2] in ("uninstall", "install")]
check("--fresh uninstalls first, then installs and opens", code == 0 and seq == ["uninstall", "install"] and any("am" in c for c in calls), seq)

code, out, calls = run("--serial", "emulator-5554", "--no-install", stub_mode="unauth")
check("the TV has not allowed this computer yet: it says to accept the prompt on the TV", code == 1 and "Allow USB debugging" in out, out[-200:])
code, out, calls = run("--no-install", stub_mode="two")
check("several devices and no address: it asks for --serial", code == 1 and "--serial" in out, out[-200:])
code, out, calls = run("192.168.1.50", "--no-install", stub_mode="noconnect")
check("a TV that cannot be reached: it says what to check", code == 1 and "USB debugging" in out and "same network" in out, out[-200:])

code, out, calls = run("--serial", "emulator-5554", "--no-install", "--api", "https://tv.hotel.example/api", "--token", "REAL")
am = next(c for c in calls if "am" in c)
check("--api https + --token: no adb reverse, the real server and token are sent", code == 0 and not any("reverse" in c for c in calls) and "'https://tv.hotel.example/api'" in am and "'REAL'" in am, am)
code, out, calls = run("--serial", "emulator-5554", "--no-install", "--api", "http://192.168.1.5:8787", "--token", "X")
check("a plain http LAN address is refused (the app would ignore it)", code == 1 and "only accepts an https address" in out and not any("am" in c for c in calls))
code, out, calls = run("--serial", "emulator-5554", "--no-install", "--room", "0999")
check("a room with no demo token: it says to start the demo first", code == 1 and "No demo token for room 0999" in out)
code, out, calls = run("--serial", "emulator-5554", adb=os.path.join(tmp, "no-such-adb"))
check("adb not installed: it says how to get it", code == 1 and "adb was not found" in out and "Android Studio" in out, out[-200:])

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
