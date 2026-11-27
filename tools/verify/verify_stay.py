"""The front desk's Rooms page in a real browser against the real server, and the TV page reacting to check-in, edit, check-out and reload.
Usage: verify_stay.py <project dir> <built TV page> <shots dir>"""
import atexit, base64, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

proj, PAGE, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:260]) if x != "" else ""))

DATA = tempfile.mkdtemp(prefix="stay-ui-"); PORT = "8954"; BASE = f"http://127.0.0.1:{PORT}"
TOK = {"0516": "tv-token-0516-aaaaaaaa", "0517": "tv-token-0517-bbbbbbbb"}
json.dump({k: hashlib.sha256(v.encode()).hexdigest() for k, v in TOK.items()}, open(DATA + "/tokens.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD="staffpass-123", RATE_PER_MIN="1000")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(60):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)

jk = datetime.now(timezone.utc) + timedelta(hours=7)
day = lambda n: (jk + timedelta(days=n)).strftime("%Y-%m-%d")
MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
short = lambda n: f"{int(day(n)[8:10])} {MON[int(day(n)[5:7]) - 1]}"        # how the Rooms page writes a date
MOCK = """window.__prefs=%s;window.__reloads=0;window.__calls=[];
window.Android={launch(p){return true},inputs(){return '[]'},openSystem(k){return true},isStaff(){return false},setDnd(v){__calls.push(['setDnd',v])},
 setPref(k,v){__prefs[k]=v;__calls.push(['setPref',k,v])},installed(p){return true},hasLive(p){return false},openLive(p){return true},
 cfg(k){return __prefs[k]||''},reload(){__reloads++}};"""
# like the real shell: the server address and the TV's token come from Android.cfg, room / guest / salutation from the page address
MOCK = MOCK % json.dumps({"api": BASE, "token": TOK["0516"]})
TVQ = "?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr."

with sync_playwright() as p:
    b = p.chromium.launch()
    tvctx = b.new_context(viewport={"width": 1366, "height": 768}); tvctx.add_init_script(MOCK)
    tv = tvctx.new_page(); tverrs = []; tv.on("pageerror", lambda e: tverrs.append(str(e)))
    tv.goto("file://" + PAGE + TVQ); tv.wait_for_timeout(900)
    sync = lambda: (tv.evaluate("guestSync()"), tv.wait_for_timeout(250))
    nm = lambda: tv.inner_text("#nm"); meta = lambda: tv.inner_text("#meta")

    fd = b.new_context(viewport={"width": 1280, "height": 900}, http_credentials={"username": "staff", "password": "staffpass-123"})
    pg = fd.new_page(); fderrs = []; pg.on("pageerror", lambda e: fderrs.append(str(e))); pg.on("console", lambda m: m.type == "error" and fderrs.append(m.text))
    pg.goto(BASE + "/staff/rooms"); pg.wait_for_timeout(700)
    row = lambda room: pg.locator(".row:not(.head)", has_text=room)
    wait_rows = lambda: pg.wait_for_timeout(500)

    # ============ before the front desk uses check-in ============
    check("S1 the Rooms page lists both rooms, both vacant, and says the front desk has not started using check-in", pg.locator(".row:not(.head)").count() == 2 and pg.locator(".tag.vac").count() == 2 and "has not used check-in yet" in pg.inner_text("#sum"), pg.inner_text("#sum"))
    check("S2 the TV that is running shows Online with its version; the one that never reported says so", "Online" in row("0516").inner_text() and "Never seen" in row("0517").inner_text(), (row("0516").inner_text(), row("0517").inner_text()))
    check("S3 until then the TV keeps the guest that adb gave it (nothing is forgotten by surprise)", nm() == "Mr. Michael Siswanto" and "stay" not in tv.evaluate("__prefs"), nm())
    check("S4 the room line has no made-up room type or smoking policy: only what the front desk entered", "Deluxe" not in meta() and "Smoking" not in meta() and "0516" in meta(), meta())

    # ============ room details ============
    row("0516").get_by_role("button", name="Room details").click(); pg.wait_for_timeout(200)
    pg.fill("#box input[type=text]", "Deluxe King"); pg.select_option("#box select", "Non-Smoking"); pg.click("#box .btns button.p"); wait_rows()
    check("S5 saving room details shows them under the room number", "Deluxe King · Non-Smoking" in row("0516").inner_text(), row("0516").inner_text())
    sync()
    check("S6 the TV shows the room type and policy after its next check", "Deluxe King" in meta() and "Non-Smoking" in meta(), meta())

    # ============ check-in ============
    row("0516").get_by_role("button", name="Check in").click(); pg.wait_for_timeout(250)
    pg.screenshot(path=f"{shots}/rooms_checkin.png")
    check("S7 the check-in window opens with today's arrival and the choice of language", pg.input_value("#box input[type=date] >> nth=0") == day(0) and pg.locator("#box select").count() == 2)
    pg.click("#box .btns button.p"); pg.wait_for_timeout(250)
    check("S8 a check-in without a name says so in the window and stays open", "name is needed" in pg.inner_text("#box .err") and pg.locator("#ov.on").count() == 1, pg.inner_text("#box .err"))
    pg.fill("#box input[type=text]", "Budi Santoso"); pg.select_option("#box select >> nth=0", "Bapak"); pg.select_option("#box select >> nth=1", "id")
    pg.fill("#box input[type=date] >> nth=1", day(3)); pg.fill("#box textarea", "Selamat datang, Pak Budi. Kamar Anda sudah siap."); pg.click("#box .btns button.p"); wait_rows()
    check("S9 the room row shows the guest, the dates and the language", "Bapak Budi Santoso" in row("0516").inner_text() and "Bahasa Indonesia" in row("0516").inner_text() and "welcome text set" in row("0516").inner_text(), row("0516").inner_text())
    sync()
    pr = tv.evaluate("__prefs")
    check("S10 the TV now greets the guest by name, in their language, with the front desk's welcome text", nm() == "Bapak Budi Santoso" and tv.evaluate("S.lang") == "id" and tv.evaluate("document.documentElement.lang") == "id" and "Pak Budi" in tv.inner_text("#msg"), (nm(), tv.inner_text("#msg")))
    check("S11 the Android shell was told to keep it (stay id, name, salutation, departure, welcome text, language)", len(pr.get("stay", "")) == 12 and pr.get("guest") == "Budi Santoso" and pr.get("sal") == "Bapak" and pr.get("depart") == day(3) and "Pak Budi" in pr.get("welcome", "") and pr.get("lang") == "id", pr)
    tv.screenshot(path=f"{shots}/tv_after_checkin.png")

    # ============ extending the stay does not reset the guest's session ============
    tv.evaluate("S.cart={'Tofu Salad':2};S.theme='dark';applyTheme()")
    row("0516").get_by_role("button", name="Edit").click(); pg.wait_for_timeout(200)
    pg.fill("#box input[type=date] >> nth=1", day(1)); pg.click("#box .btns button.p"); wait_rows()
    sync()
    check("S12 changing the departure date keeps the cart and the theme (it is the same stay)", tv.evaluate("JSON.stringify(S.cart)") == '{"Tofu Salad":2}' and tv.evaluate("document.documentElement.dataset.theme") == "dark")
    check("S13 …and the TV knows it leaves tomorrow, so the departure-day offers come on", tv.evaluate("departEve()") is True and tv.evaluate("DEP") == day(1))
    check("S14 the Rooms page shows the new departure date", short(1) in row("0516").inner_text() and short(3) not in row("0516").inner_text(), row("0516").inner_text())

    # ============ the guest's own orders: placed on the TV, followed through the kitchen's statuses, in the guest's language ============
    SA_AUTH = "Basic " + base64.b64encode(b"staff:staffpass-123").decode()
    def spost(path, body):
        rq = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers={"Authorization": SA_AUTH, "Content-Type": "application/json", "X-Staff": "1"}, method="POST")
        return json.load(urllib.request.urlopen(rq, timeout=5))
    sstate = lambda: json.load(urllib.request.urlopen(urllib.request.Request(BASE + "/staff/api/state", headers={"Authorization": SA_AUTH}), timeout=5))
    tv.evaluate("closeM();show('home')")
    tv.evaluate("""go({id:'omyorder0001',type:'food',room:'0516',guest:'Budi Santoso',items:[{name:'Tofu Salad',qty:2,price:35000}],notes:[],sub:70000,charges:[],total:70000,payment:'cash',online:false},
      {path:'/orders',num:'',msg:'',back:()=>{},clear:()=>{S.cart={};S.nq={};S.oid=0},after:()=>{},title:'Order received',lines:[['Estimated delivery',C.eta]],label:()=>'Place order'})"""); tv.wait_for_timeout(500)
    check("S38 an order from the TV reaches the kitchen, and the confirmation (in the guest's Indonesian) offers to track it", any(o["id"] == "omyorder0001" for o in sstate()["orders"]) and tv.evaluate("S.modal") == "ok" and "Pantau pesanan saya" in tv.inner_text("#box"), (tv.evaluate("S.modal"), tv.inner_text("#box")[:120]))
    tv.evaluate("closeM();wakeDlg()"); tv.wait_for_timeout(150)
    tv.evaluate("document.querySelector('#box [data-wk=\"day:1\"]').click()"); tv.wait_for_timeout(100)
    tv.evaluate("document.querySelector('#box [data-wk=\"at:390\"]').click()"); tv.wait_for_timeout(400)
    wk = [r for r in sstate()["requests"] if r["title"] == "Wake-up call"]
    check("S39 a wake-up call set on the TV reaches the front desk's board with room, department, time and day", len(wk) == 1 and wk[0]["room"] == "0516" and wk[0]["dept"] == "Front desk" and wk[0]["text"].startswith("06:30 · tomorrow, "), wk)
    spost("/staff/api/orders/omyorder0001", {"status": "preparing"})
    tv.evaluate("document.getElementById('toast').textContent=''"); tv.evaluate("myLoad()"); tv.wait_for_timeout(400)
    check("S40 when the kitchen starts preparing, the TV tells the guest, in the guest's language", "Pesanan Anda sedang disiapkan" in tv.inner_text("#toast"), tv.inner_text("#toast"))
    spost("/staff/api/requests/" + wk[0]["id"], {"status": "done"})
    tv.evaluate("myDlg()"); tv.wait_for_timeout(600)
    txt = tv.inner_text("#box")
    check("S41 My orders lists the order and the wake-up call with the kitchen's and the front desk's status, in Indonesian", tv.evaluate("S.modal") == "myo" and "Sedang disiapkan" in txt and "2x Salad Tahu" in txt and "Panggilan bangun pagi" in txt and "Selesai" in txt, txt)
    tv.screenshot(path=f"{shots}/tv_my_orders_id.png")
    tv.evaluate("closeM();S.cart={'Tofu Salad':2}")     # as it was before this block, so S17 below still proves the cart is forgotten at check-out

    # ============ check-out ============
    tv.evaluate("setDND(true)")
    row("0516").get_by_role("button", name="Check out").click(); pg.wait_for_timeout(200)
    check("S15 check-out asks first, and says what the TV will forget", "forgets Budi Santoso" in pg.inner_text("#box") and "Do Not Disturb" in pg.inner_text("#box"))
    pg.click("#box .btns button.d"); wait_rows()
    check("S16 the room is vacant again, shows the check-out date of the hotel's calendar (not UTC), and flags the streaming sign-out that is still to do", row("0516").locator(".tag.vac").count() == 1 and "not signed out yet" in row("0516").inner_text() and f"Checked out {short(0)}" in row("0516").inner_text(), row("0516").inner_text())
    sync()
    pr = tv.evaluate("__prefs")
    check("S17 the TV forgets the guest: greeting, cart, theme, Do Not Disturb, language", nm() == "Welcome" and tv.evaluate("JSON.stringify(S.cart)") == "{}" and tv.evaluate("document.documentElement.dataset.theme") is None and tv.evaluate("S.dnd") is False and tv.evaluate("S.lang") == "en" and tv.evaluate("document.documentElement.lang") == "en", (nm(), tv.evaluate("S.lang")))
    check("S18 the saved copy is wiped too, so a TV that restarts does not bring the guest back", pr.get("guest") == "" and pr.get("sal") == "" and pr.get("stay") == "" and pr.get("welcome") == "" and pr.get("depart") == "" and pr.get("theme") == "auto", pr)
    check("S19 the welcome sentence is the hotel's standard one again, not the previous guest's", "Pak Budi" not in tv.inner_text("#msg") and len(tv.inner_text("#msg")) > 20, tv.inner_text("#msg"))
    check("S20 the server has Do Not Disturb off for the room", json.load(urllib.request.urlopen(urllib.request.Request(BASE + "/staff/api/rooms", headers={"Authorization": "Basic " + base64.b64encode(b"staff:staffpass-123").decode()})))["rooms"][0]["dnd"] is False)

    tv.evaluate("myDlg()"); tv.wait_for_timeout(600)
    check("S20b after check-out the TV has dropped what it was following and My orders shows nothing of the previous guest", tv.evaluate("JSON.stringify(S.track)") == "{}" and "You have not ordered anything yet." in tv.inner_text("#box") and "Tofu" not in tv.inner_text("#box"), (tv.evaluate("JSON.stringify(S.track)"), tv.inner_text("#box")))
    tv.evaluate("closeM()")

    # ============ reload ============
    sync(); n0 = tv.evaluate("__reloads")
    row("0516").get_by_role("button", name="Reload TV").click(); pg.wait_for_timeout(400)
    sync(); n1 = tv.evaluate("__reloads"); sync(); n2 = tv.evaluate("__reloads")
    check("S21 'Reload TV' makes the TV reload itself once (and not again on the next check)", n1 == n0 + 1 and n2 == n1, (n0, n1, n2))

    # ============ the in-house list ============
    pg.click("#imp"); pg.wait_for_timeout(250)
    csv = f"room,guest,salutation,arrival,departure,language\n0516,Anna Lee,Ms.,{day(0)},{day(2)},EN\n0517,\"Rahayu, Siti\",Ibu,{day(0)},{day(0)},Indonesia\n0999,Ghost,,{day(0)},{day(1)},en\n0517,Dup,,,,"
    pg.fill("#box textarea", csv)
    check("S22 Apply cannot be pressed before the list has been checked", pg.locator("#box .btns button.p").is_disabled())
    pg.click("#box .btns button:has-text('Check the list')"); pg.wait_for_timeout(500)
    pg.screenshot(path=f"{shots}/rooms_import.png")
    txt = pg.inner_text("#box")
    check("S23 the check lists what will happen per line and says which lines are skipped and why", "2 check-in" in txt and "2 skipped" in txt and "no TV is set up" in txt and "twice" in txt, txt[:300])
    check("S24 nothing has changed yet", row("0516").locator(".tag.vac").count() == 1 and row("0517").locator(".tag.vac").count() == 1)
    pg.fill("#box textarea", csv + "\n")
    pg.click("#box .btns button.p"); pg.wait_for_timeout(300)
    check("S25 editing the list after the check does not apply the old check: it asks for a new one", "list changed" in pg.inner_text("#box .err") and pg.locator("#ov.on").count() == 1 and "Anna Lee" not in row("0516").inner_text(), pg.inner_text("#box .err"))
    pg.click("#box .btns button:has-text('Check the list')"); pg.wait_for_timeout(400); pg.click("#box .btns button.p"); pg.wait_for_timeout(700)
    check("S26 applying checks both guests in; a comma inside a quoted name is not a column break (the comma is dropped from the name)", "Anna Lee" in row("0516").inner_text() and "Rahayu Siti" in row("0517").inner_text() and pg.locator("#ov.on").count() == 0, (row("0516").inner_text(), row("0517").inner_text()))
    sync()
    check("S27 the TV of 0516 greets Ms. Anna Lee in English", nm() == "Ms. Anna Lee" and tv.evaluate("S.lang") == "en", nm())

    # ============ filters, search, phone layout ============
    pg.click(".chip:has-text('Occupied')"); pg.wait_for_timeout(100)
    check("S28 the Occupied filter shows both rooms, Vacant none", pg.locator(".row:not(.head)").count() == 2)
    pg.click(".chip:has-text('Vacant')"); pg.wait_for_timeout(100)
    check("S29 Vacant shows nothing and says so", pg.locator(".row:not(.head)").count() == 0 and "No rooms match" in pg.inner_text("#list"))
    pg.click(".chip:has-text('All')"); pg.fill("input[type=search]", "rahayu"); pg.wait_for_timeout(100)
    check("S30 the search box finds a guest by name", pg.locator(".row:not(.head)").count() == 1 and "0517" in pg.inner_text("#list"))
    pg.fill("input[type=search]", ""); pg.wait_for_timeout(100)
    pg.click(".chip:has-text('Departing today')"); pg.wait_for_timeout(100)
    check("S31 the Departing today filter finds the guest who leaves today, and the row says so", pg.locator(".row:not(.head)").count() == 1 and "leaves today" in pg.inner_text("#list") and "0517" in pg.inner_text("#list"), pg.inner_text("#list")[:200])
    pg.click(".chip:has-text('All')"); pg.wait_for_timeout(100)
    pg.screenshot(path=f"{shots}/rooms_desktop.png")
    ph = fd.new_page(); ph.set_viewport_size({"width": 390, "height": 800}); phe = []; ph.on("pageerror", lambda e: phe.append(str(e)))
    ph.goto(BASE + "/staff/rooms"); ph.wait_for_timeout(700); ph.screenshot(path=f"{shots}/rooms_phone.png", full_page=True)
    check("S32 on a phone the page does not scroll sideways, and every button is reachable", ph.evaluate("document.documentElement.scrollWidth<=innerWidth+1") and ph.locator("button:has-text('Check out')").count() == 2, ph.evaluate("[document.documentElement.scrollWidth,innerWidth]"))
    check("S33 the audit list shows the check-ins and check-outs with the time", "check-out room 0516" in pg.inner_text("#aud") and "check-in room 0516" in pg.inner_text("#aud"), pg.inner_text("#aud")[:300])
    # ============ the service code ============
    tv.evaluate("closeM();show('home');focusHome()"); tv.wait_for_timeout(100)
    for k in ("ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight"): tv.keyboard.press(k)
    tv.wait_for_timeout(150)
    check("S35 Up Up Down Down Left Right on Home opens Diagnostics on any TV, showing the room, the server, the stay and the last heartbeat", tv.evaluate("S.modal") == "diag" and "Diagnostics" in tv.inner_text("#box") and "127.0.0.1:" in tv.inner_text("#box") and "Heartbeat" in tv.inner_text("#box"), tv.evaluate("S.modal"))
    tv.screenshot(path=f"{shots}/tv_diagnostics.png")
    tv.evaluate("closeM();show('rs')"); tv.wait_for_timeout(100)
    for k in ("ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight"): tv.keyboard.press(k)
    tv.wait_for_timeout(150)
    check("S36 the same keys anywhere else (here: Room Service) do nothing special", tv.evaluate("S.modal") is None, tv.evaluate("S.modal"))
    tv.evaluate("show('home');focusHome()"); tv.wait_for_timeout(100)
    for k in ("ArrowUp", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"): tv.keyboard.press(k)
    tv.wait_for_timeout(150)
    check("S37 a wrong sequence (one key missing) does not open it", tv.evaluate("S.modal") is None, tv.evaluate("S.modal"))

    # the one 400 the Rooms page logs is S8's deliberate "check in without a name"; anything else is a real error
    other = [e for e in fderrs if "status of 400" not in e]
    check("S34 no page errors on the TV or on the Rooms page (desktop or phone); the only console message is S8's deliberate 400", not tverrs and not other and len(fderrs) - len(other) == 1 and not phe, (tverrs, fderrs, phe))

print(f"\n{sum(res)}/{len(res)} checks passed"); sys.exit(0 if all(res) else 1)
