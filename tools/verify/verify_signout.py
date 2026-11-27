"""The check-out sign-out chain: real server -> tools/signout-worker.sh -> tools/checkout.sh -> (stub) adb -> confirmation.
Usage: verify_signout.py <project dir>.   No TV is touched: adb is a stub that records what it is asked to do."""
import atexit, base64, hashlib, json, os, stat, subprocess, sys, tempfile, time, urllib.request

proj = os.path.abspath(sys.argv[1]); res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:300]) if x != "" else ""))

DATA = tempfile.mkdtemp(prefix="signout-"); PORT = "8955"; BASE = f"http://127.0.0.1:{PORT}"; PW = "staffpass-123"
TOK = {r: f"tv-token-{r}-aaaaaaaa" for r in ("0516", "0517", "0518")}
json.dump({k: hashlib.sha256(v.encode()).hexdigest() for k, v in TOK.items()}, open(DATA + "/tokens.json", "w"))
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD=PW), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(60):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)
AUTH = "Basic " + base64.b64encode(f"staff:{PW}".encode()).decode()
def staff(path, body=None):
    rq = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, headers={"Authorization": AUTH, "Content-Type": "application/json", "X-Staff": "1"}, method="POST" if body is not None else "GET")
    return json.load(urllib.request.urlopen(rq, timeout=5))
pending = lambda: sorted(r["room"] for r in staff("/staff/api/signouts")["rooms"])
today = staff("/staff/api/rooms")["today"]

# a stub adb: records every call; the TV at 10.9.9.17 does not answer; Netflix and Spotify are installed, YouTube and Prime Video are not
W = tempfile.mkdtemp(prefix="signout-bin-"); LOG = W + "/adb.log"
open(W + "/adb", "w").write('''#!/usr/bin/env bash
echo "adb $*" >> "$ADB_LOG"
S=""; a=("$@"); for ((i=0;i<${#a[@]};i++)); do [ "${a[i]}" = "-s" ] && S="${a[i+1]}"; done
[ "$1" = "connect" ] || [ "$1" = "disconnect" ] && exit 0
if [ "$1" = "-s" ]; then
  case "$3" in
    get-state) case "$S" in *10.9.9.17*) exit 1;; esac; echo device; exit 0;;
    shell) shift 3; case "$*" in "pm list packages") printf 'package:com.netflix.ninja\\r\\npackage:com.spotify.tv.android\\r\\n';; esac; exit 0;;
  esac
fi
exit 0
''')
os.chmod(W + "/adb", 0o755)
open(W + "/tv-ips.txt", "w").write("# room  ip\n0516 10.9.9.16\n0517, 10.9.9.17\n")          # 0518 has no address on purpose
env = dict(os.environ, PATH=W + ":" + os.environ["PATH"], ADB_LOG=LOG, STAFF_PASSWORD=PW)
def worker(*extra, e=None):
    return subprocess.run([proj + "/tools/signout-worker.sh", "--server", BASE, "--rooms", W + "/tv-ips.txt", "--once", *extra], env=e or env, capture_output=True, text=True, timeout=120)
log = lambda: open(LOG).read() if os.path.exists(LOG) else ""

for r in ("0516", "0517", "0518"): staff(f"/staff/api/rooms/{r}/checkin", {"guest": f"Guest {r}", "arrive": today})
w = worker()
check("S1 nobody has checked out: the worker finds nothing to do and touches no TV", w.returncode == 0 and log() == "", (w.stdout, w.stderr))
for r in ("0516", "0517", "0518"): staff(f"/staff/api/rooms/{r}/checkout", {})
check("S2 after three check-outs the server lists three rooms waiting for a sign-out", pending() == ["0516", "0517", "0518"], pending())

w = worker("-n")
check("S3 a dry run (-n) reaches the TV to look, signs out nothing and confirms nothing", w.returncode == 0 and "pm clear" not in log() and "[dry run]" not in w.stdout and pending() == ["0516", "0517", "0518"] and "dry run, not confirmed" in w.stdout, (w.stdout, log()))
open(LOG, "w").close()
w = worker()
L = log()
check("S4 the reachable TV: launcher reset, then Netflix and Spotify cleared (the apps it has), YouTube and Prime Video skipped because they are not installed", "-s 10.9.9.16:5555 shell am start -n com.lamorasagan.tv/.MainActivity --ez reset true" in L and "shell pm clear com.netflix.ninja" in L and "shell pm clear com.spotify.tv.android" in L and "pm clear com.google.android.youtube.tv" not in L and "pm clear com.amazon.amazonvideo.livingroom" not in L, L)
check("S5 a room whose TV did not answer stays on the list, and says why", "room 0517 (10.9.9.17): signing out" in w.stdout and "did not answer" in w.stdout and "pm clear" not in "".join(l for l in L.splitlines(True) if "10.9.9.17" in l), w.stdout)
check("S6 a room with no address in the list stays on the list, and says so", "room 0518: no IP" in w.stdout, w.stdout)
check("S7 only the room that was signed out is confirmed", pending() == ["0517", "0518"], pending())

staff("/staff/api/rooms/0517/checkin", {"guest": "Next Guest", "arrive": today})
w = worker()
check("S8 if the next guest has already checked in, the log warns that the sign-out will also clear what they logged in", "room 0517: a new guest has already checked in" in w.stdout, w.stdout)
w = worker(e=dict(env, STAFF_PASSWORD="wrong-password-x"))
check("S9 a wrong password is reported as a refused password (not as a dead server) and nothing is signed out", "refused the staff password" in w.stdout and "could not reach" not in w.stdout and pending() == ["0517", "0518"], w.stdout)
w = subprocess.run([proj + "/tools/signout-worker.sh", "--server", "http://127.0.0.1:1", "--rooms", W + "/tv-ips.txt", "--once"], env=env, capture_output=True, text=True, timeout=60)
check("S10 with the server down it says it could not reach it (not a password problem) and ends cleanly", w.returncode == 0 and "could not reach http://127.0.0.1:1" in w.stdout and "refused" not in w.stdout, (w.returncode, w.stdout))
w = subprocess.run([proj + "/tools/signout-worker.sh", "--server", BASE, "--rooms", W + "/nope.txt", "--once"], env=env, capture_output=True, text=True)
check("S11 a missing room list is refused with a clear message", w.returncode == 2 and "room list" in w.stdout, w.stdout)
w = subprocess.run([proj + "/tools/signout-worker.sh", "--rooms", W + "/tv-ips.txt", "--once"], env={k: v for k, v in env.items() if k != "STAFF_PASSWORD"}, capture_output=True, text=True)
check("S12 no server address / no password is refused with a clear message", w.returncode == 2 and ("--server" in w.stdout or "STAFF_PASSWORD" in w.stdout), w.stdout)
# the provisioning file itself (ip,room,token,wifi-password) can be used as the room list
open(W + "/rooms.csv", "w").write("10.9.9.16,0516,tok-secret,wifi1\n10.9.9.18:5555,0518,tok-secret-2,\n")
w = subprocess.run([proj + "/tools/signout-worker.sh", "--server", BASE, "--rooms", W + "/rooms.csv", "--once"], env=env, capture_output=True, text=True, timeout=120)
check("S13 the provisioning rooms.csv (ip,room,token,wifi) works as the room list: 0518 is found at 10.9.9.18:5555 and signed out", "room 0518 (10.9.9.18:5555): signing out" in w.stdout and "room 0518: done" in w.stdout and "-s 10.9.9.18:5555 shell pm clear com.netflix.ninja" in log() and "0518" not in pending(), (w.stdout, pending()))
print(f"\n{sum(res)}/{len(res)} checks passed"); sys.exit(0 if all(res) else 1)
