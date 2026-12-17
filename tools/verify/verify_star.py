"""Tests for the audit fixes (H/N/S/T/D/A/W/R/Q/I/G/X/M items). Usage: verify_star.py <built index.html> <shots dir>
Software-rendered Chromium at 1366x768: layout, input, QR decoding and request payloads are real; GPU speed is not measured."""
import json, os, re, sys, urllib.parse
from datetime import datetime, timedelta, timezone
import cv2, numpy as np
from playwright.sync_api import sync_playwright

page = "file://" + os.path.abspath(sys.argv[1]); shots = sys.argv[2]; os.makedirs(shots, exist_ok=True)
Q = "?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr."
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)) if x != "" else ""))

def mock(cfg, fail=False, msgs=None):
    return """
window.__calls=[];window.__prefs=%s;window.__fetch=[];window.__fail=%s;window.__inst=null;window.__live=true;window.__sold=[];window.__trains={};window.__rej=null;window.__code=0;window.__my=null;window.__payst='pending';
window.Android={launch(p){__calls.push(['launch',p]);return true},inputs(){return '[]'},openInput(i){__calls.push(['openInput',i]);return true},
 openSystem(k){return true},isStaff(){return true},setDnd(v){__calls.push(['setDnd',v])},
 setPref(k,v){__prefs[k]=v;__calls.push(['setPref',k,v])},installed(p){return __inst?__inst.indexOf(p)>=0:true},hasLive(p){return __live},openLive(p){__calls.push(['openLive',p]);return true},
 cfg(k){return __prefs[k]||''}};
window.fetch=function(u,o){o=o||{};const m=o.method||'GET';__fetch.push({url:u,method:m,headers:o.headers||{},body:o.body?JSON.parse(o.body):null});
 if(__fail)return Promise.reject(new Error('offline'));
 const ok=b=>Promise.resolve({ok:true,json:()=>Promise.resolve(b)});
 if(/\\/soldout$/.test(u))return ok({out:__sold});
 if(/\\/trains$/.test(u))return ok(__trains);
 if(/\\/my$/.test(u))return ok(window.__my||{orders:[],requests:[]});
 if(m==='POST'&&window.__code)return Promise.resolve({ok:false,status:window.__code,json:()=>Promise.resolve({error:'refused'})});
 if(m==='POST'&&window.__rej)return Promise.resolve({ok:false,status:409,json:()=>Promise.resolve(__rej)});
 if(m==='POST'){const b=JSON.parse(o.body||'{}');return ok(b.online?{id:b.id,pay:{value:'00020101021226QRIS-TEST-'+b.id}}:{id:b.id})}
 if(/\\/messages$/.test(u))return ok({messages:%s});
 return ok({payment:__payst})};""" % (json.dumps({"menu": "page", **cfg}), "true" if fail else "false", json.dumps(msgs or []))

def decode(pg, name):
    path = f"{shots}/{name}.png"; pg.screenshot(path=path)
    img = cv2.imdecode(np.frombuffer(open(path, "rb").read(), np.uint8), cv2.IMREAD_COLOR)
    t, _, _ = cv2.QRCodeDetector().detectAndDecode(img)
    if not t: t, _, _ = cv2.QRCodeDetectorAruco().detectAndDecode(img)
    return t
def decode_el(pg, selector, nth, name):
    path = f"{shots}/{name}.png"; pg.locator(selector).nth(nth).screenshot(path=path)
    img = cv2.imdecode(np.frombuffer(open(path, "rb").read(), np.uint8), cv2.IMREAD_COLOR)
    t, _, _ = cv2.QRCodeDetector().detectAndDecode(cv2.copyMakeBorder(img, 40, 40, 40, 40, cv2.BORDER_CONSTANT, value=(255, 255, 255)))
    return t
def text_of(url): return urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get("text", [""])[0]
def posts(pg): return [f for f in pg.evaluate("__fetch") if f["method"] == "POST" and not f["url"].endswith("/heartbeat")]
def esc_key(pg, key="Escape"): pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'%s'}))" % key); pg.wait_for_timeout(60)
RESET = "if(S.modal)closeM();S.cart={};S.nq={};S.tr=null;S.rqAt={};S.busy=0;S.oid=0;S.pend=0;show('home')"

jk = datetime.now(timezone.utc) + timedelta(hours=7)          # Jakarta, no tz database needed
tomorrow = (jk + timedelta(days=1)).strftime("%Y-%m-%d")

with sync_playwright() as p:
    b = p.chromium.launch()
    def new(cfg=None, query=Q, fail=False, msgs=None, init="", w=1366, h=768, dpr=1.0, at=None):
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=dpr)
        if at is not None: ctx.clock.set_fixed_time(at)
        ctx.add_init_script("window.__i18n=[];" + (mock(cfg, fail, msgs) if cfg is not None else "") + init)
        pg = ctx.new_page(); pg.errs = []
        pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        pg.goto(page + query); pg.wait_for_timeout(350); pg.evaluate("C.kitchen=null")
        return pg

    # ============ HOME: H1 H2 H3 H4 H5 H6 H7 ============
    print("\n=== Home ===")
    pg = new()
    body = pg.inner_text("body")
    check("H1 no sample weather or flight panels, no 'Sample data' text", pg.evaluate("document.getElementById('wx').hidden") and "SAMPLE" not in body.upper(), body[:80])
    check("H3 no '＋' tile", "＋" not in pg.inner_text("#tiles"))
    tiles = lambda q: pg.evaluate("[...document.querySelectorAll('#tiles .tile')].map(e=>e.textContent.trim())")
    check("H4 Live TV tile is the first tile (browser preview, no TV bridge)", tiles(pg)[:2] == ["Live TV", "Spotify"], tiles(pg))
    # browser preview (IT testing): apps and TV settings can only start through the TV app, so the page says so instead of a fake "Launching…"
    toast_of = lambda js: (pg.evaluate(js), pg.wait_for_timeout(80), pg.inner_text("#toast"))[2]
    check("H4b browser preview: an app tile says it only opens on the TV (no fake 'Launching')",
          toast_of("document.querySelector('[data-app=Netflix]').click()") == "Netflix only opens on the TV, not in a web browser.", pg.inner_text("#toast"))
    check("H4b browser preview: TV settings say the same", toast_of("sysGo('settings')") == "TV settings only open on the TV, not in a web browser.", pg.inner_text("#toast"))
    pg.evaluate("S.lang='id';applyLang();home()")
    check("H4b ... and in Bahasa Indonesia", toast_of("document.querySelector('[data-app=Netflix]').click()") == "Netflix hanya bisa dibuka di TV, bukan di browser web."
          and toast_of("sysGo('settings')") == "Pengaturan TV hanya bisa dibuka di TV, bukan di browser web.", pg.inner_text("#toast"))
    pg.close()
    pg = new({"room": "0516"})
    check("H4 Live TV tile is shown when the TV has a Live TV app", tiles(pg)[:2] == ["Live TV", "Spotify"], tiles(pg))
    pg.evaluate("document.querySelector('#tiles .tile').click()"); pg.wait_for_timeout(100)
    check("H4 OK on Live TV opens the TV's own Live TV (system channel list, then com.android.tv / com.google.android.tv)", ["openLive", "com.android.tv,com.google.android.tv"] in pg.evaluate("__calls") and ["launch", "com.android.tv,com.google.android.tv"] not in pg.evaluate("__calls"), pg.evaluate("__calls"))
    pg.close()
    pg = new({"room": "0516"}, init="__live=false;")
    check("H4 the Live TV tile is hidden on a TV that has no Live TV app", "Live TV" not in tiles(pg) and tiles(pg)[0] == "Spotify", tiles(pg))
    pg.close()
    pg = new()
    check("H2 guest name shows with salutation", pg.inner_text("#nm") == "Mr. Michael Siswanto")
    pg.close()
    pg = new(query="?kiosk=1&room=0516")
    check("H2 no guest name -> 'Welcome' (never a placeholder name)", pg.inner_text("#nm") == "Welcome", pg.inner_text("#nm"))
    pg.close()
    pg = new({"room": "0516"}, init="__inst=['com.netflix.ninja'];__live=false;")
    pg.evaluate("home()")
    check("H5 only installed apps get a tile", [t for t in pg.evaluate("[...document.querySelectorAll('#tiles .tile')].map(e=>e.textContent.trim())")][0] == "Netflix" and pg.evaluate("document.querySelectorAll('#tiles .tile').length") == 2, pg.evaluate("[...document.querySelectorAll('#tiles .tile')].map(e=>e.textContent.trim())"))
    pg.close()
    pg = new({"room": "0516"})
    pg.evaluate("home()")
    want = {"Spotify": "com.spotify.tv.android", "Prime Video": "com.amazon.amazonvideo.livingroom", "Netflix": "com.netflix.ninja", "YouTube": "com.google.android.youtube.tv"}
    got = {}
    for name, pkg in want.items():
        pg.evaluate("__calls.length=0")
        pg.evaluate(f"document.querySelector('[data-app=\"{name}\"]').focus()")
        pg.keyboard.press("Enter"); pg.wait_for_timeout(60)
        got[name] = [c[1] for c in pg.evaluate("__calls") if c[0] == "launch"]
    check("H5b every app tile launches its own app (Spotify, Prime Video, Netflix, YouTube)", all(got[n] == [want[n]] for n in want), got)
    pg.close()
    pg = new({"room": "0516"}, init="__inst=['com.netflix.ninja'];__live=false;")
    pg.evaluate("home()")
    check("H5c a TV without Spotify shows no Spotify tile (nothing dead to press)", pg.evaluate("document.querySelector('[data-app=Spotify]')") is None)
    pg.close()
    pg = new()
    pg.evaluate("setDND(true,true)")
    ov = pg.evaluate("""()=>{const a=document.getElementById('dndI').getBoundingClientRect(),h=document.querySelector('.hello').getBoundingClientRect(),w=document.getElementById('wd').getBoundingClientRect();
      const hit=(x,y)=>!(x.right<=y.left||x.left>=y.right||x.bottom<=y.top||x.top>=y.bottom);return [hit(a,h),hit(a,w)]}""")
    check("H6 DND pill overlaps neither the welcome card nor the promo panel", ov == [False, False], ov)
    pg.screenshot(path=f"{shots}/star_home_dnd.png")
    pg.evaluate("setDND(false,true)")
    check("H7 promos are focusable buttons", pg.evaluate("document.querySelector('#wd [data-promo]')!==null"))
    pg.evaluate("document.querySelector('#wd [data-promo]').focus()")
    h0 = pg.inner_text("#wd"); pg.wait_for_timeout(8600)
    check("H7 promo rotation pauses while a promo has focus", pg.inner_text("#wd") == h0)
    pg.keyboard.press("Enter"); pg.wait_for_timeout(120)
    t = text_of(decode(pg, "star_promo_wa"))
    check("H7 OK on a promo sends a booking request (WhatsApp message with the promo title and department)", "Breakfast booking" in t and "Dept: Food & drink" in t, repr(t))
    pg.close()
    pg = new(query=Q + "&depart=" + tomorrow)
    pg.evaluate("home()")
    titles = pg.evaluate("S.pl.map(x=>x[0])")
    check("M5/H7 the day before departure the promos offer Late check-out and Airport transfer", "Late check-out" in titles and "Airport & station transfer" in titles, titles)
    pg.evaluate("promo(%d)" % titles.index("Airport & station transfer")); pg.wait_for_timeout(100)
    check("promo 'Airport & station transfer' opens the booking dialog", pg.evaluate("S.modal") == "tr")
    pg.close()
    pg = new(query=Q + "&depart=2020-01-01"); pg.evaluate("home()")
    check("M5 no eve-of-departure promos on other days", "Late check-out" not in pg.evaluate("S.pl.map(x=>x[0])"))
    pg.close()

    # ============ N1 messages / badge ============
    print("\n=== Notifications ===")
    pg = new({"api": "https://hotel.example/api", "token": "T", "seen": "3"}, msgs=[{"id": 3, "text": "Old message"}, {"id": 5, "text": "Your laundry is ready"}, {"id": 6, "text": "Spa is full today"}])
    pg.wait_for_timeout(200)
    check("N1 unread badge counts server messages newer than the last seen one", pg.inner_text("#bdg") == "2" and not pg.evaluate("document.getElementById('bdg').hidden"), pg.inner_text("#bdg"))
    check("N1 messages are fetched from GET /rooms/{room}/messages with the token", any(f["url"] == "https://hotel.example/api/rooms/0516/messages" and f["headers"].get("Authorization") == "Bearer T" for f in pg.evaluate("__fetch")))
    pg.evaluate("A.notif()"); pg.wait_for_timeout(60)
    check("N1 the dialog lists the real messages", "Your laundry is ready" in pg.inner_text("#box") and "Spa is full today" in pg.inner_text("#box"))
    check("N1 opening clears the badge and saves the newest id", pg.evaluate("document.getElementById('bdg').hidden") and ["setPref", "seen", "6"] in pg.evaluate("__calls"))
    pg.close()
    pg = new({"api": "https://hotel.example/api", "token": "T"}, fail=True)
    pg.evaluate("A.notif()")
    check("N1 server unreachable: says so, shows the welcome notes, no fake badge", "could not be loaded" in pg.inner_text("#box") and pg.evaluate("document.getElementById('bdg').hidden"))
    pg.close()
    pg = new(); pg.evaluate("A.notif()")
    check("N1 no server: static welcome notes, no badge", pg.evaluate("document.getElementById('bdg').hidden") and "Breakfast is served 06:30–10:00" in pg.inner_text("#box") and "Late check-out" in pg.inner_text("#box"))
    pg.close()

    # ============ SETTINGS S1 S2 + whole-UI translation ============
    print("\n=== Settings, language ===")
    pg = new({"room": "0516"})
    pg.evaluate("A.set()"); pg.wait_for_timeout(60)
    st = pg.evaluate("[...document.querySelectorAll('#box [data-theme],#box [data-lang]')].map(e=>[e.textContent,e.classList.contains('on')])")
    check("S1 Settings shows Auto/Light/Dark and English/Bahasa with the current ones marked", st == [["Auto", True], ["Light", False], ["Dark", False], ["English", True], ["Bahasa Indonesia", False]], st)
    pg.evaluate("document.querySelector('#box [data-theme=dark]').click()")
    check("S1 Dark applies, is marked, and is saved on the TV", pg.evaluate("document.documentElement.dataset.theme") == "dark" and pg.evaluate("document.querySelector('#box [data-theme=dark]').classList.contains('on')") and ["setPref", "theme", "dark"] in pg.evaluate("__calls"))
    pg.evaluate("document.querySelector('#box [data-theme=auto]').click()")
    check("S1 Auto removes the override", pg.evaluate("document.documentElement.dataset.theme") is None)
    pg.evaluate("document.querySelector('[data-lang=id]').click()"); pg.wait_for_timeout(80)
    check("S2 Bahasa Indonesia: dock, dialog and home are translated and the choice is saved", pg.evaluate("document.querySelector('#dock [data-go=home]').dataset.l") == "Beranda" and "Pengaturan" in pg.inner_text("#box") and ["setPref", "lang", "id"] in pg.evaluate("__calls") and pg.evaluate("document.documentElement.lang") == "id")
    check("S2 focus stays on the language chip after switching", pg.evaluate("document.activeElement.dataset.lang") == "id")
    pg.screenshot(path=f"{shots}/star_settings_id.png")
    # walk every screen in Indonesian and collect text without a translation
    pg.evaluate("closeM()"); pg.evaluate("window.__i18n.length=0")
    pg.evaluate("S.cart={'Tofu Salad':1};S.rc='All'")
    # server-fed Home panels (weather, departures) are only drawn when the feeds have data, and show('home') does not redraw Home: feed it and redraw it
    pg.evaluate("C.wx=[['Now','⛅',29]];C.fl=[['Garuda Indonesia','GA 211','Jakarta','20:15','On time'],['Batik Air','ID 6371','Jakarta','20:45','Delayed']];C.flAp='YIA'")
    for js in ["home()", "show('home')", "show('rs')", "show('rq')", "show('in')", "A.notif()", "A.wifi()", "A.wa()", "A.dnd()", "A.sys()", "ord()", "transferDlg()", "rateDlg()", "thanks(5)", "ordRateDlg({id:'o1',at:new Date().toISOString(),items:[{qty:1,name:'Tofu Salad'}]},1)", "whyDlg('o',()=>{})", "whyDlg('s',()=>{})", "confirmDlg('Order received',{id:'x1'},[['Estimated delivery',C.eta]],'Demo: nothing was sent.')", "waDlg('x','628','','')"]:
        pg.evaluate("if(S.modal)closeM()"); pg.evaluate(js)
    for i in range(len(pg.evaluate("C.tabs"))):
        pg.evaluate("if(S.modal)closeM();S.tab=%d;show('in')" % i)
        for j in range(pg.evaluate("document.querySelectorAll('#in .th').length")): pg.evaluate("info(%d)" % j)
    for c in pg.evaluate("C.rcat"): pg.evaluate("S.qc='%s';show('rq')" % c.replace("'", "\\'"))
    for c in pg.evaluate("C.menu"): pg.evaluate("S.rc='%s';show('rs')" % c)
    missing = sorted(set(pg.evaluate("window.__i18n")))
    ALLOW = {"DANA", "GoPay", "OVO", "QRIS", "ShopeePay", "Wi-Fi", "WhatsApp", "Android TV", "Screensaver", "Minibar", "Bluetooth", "Spa", "Ballroom", "Display", "Input"}
    missing = [m for m in missing if m not in ALLOW]
    check("S2 every UI text has an Indonesian version (hotel data typed by you aside)", not missing, missing[:12])
    pg.close()
    pg = new({"lang": "id", "theme": "dark"})
    check("S1/S2 saved language and theme are applied on start", pg.evaluate("document.documentElement.lang") == "id" and pg.evaluate("document.documentElement.dataset.theme") == "dark" and pg.evaluate("document.querySelector('#dock [data-go=rs]').dataset.l") == "Layanan Kamar")
    pg.close()

    # ============ DND D1 D2 D4 ============
    print("\n=== Do Not Disturb ===")
    pg = new()
    pg.evaluate("A.dnd()"); pg.wait_for_timeout(50)
    for i in range(3): pg.keyboard.press("Enter"); pg.wait_for_timeout(40)
    check("D4 pressing OK three times activates DND (no need to hold)", pg.evaluate("S.dnd") is True)
    check("D1 without a server the dialog says it only shows on this TV", "only" in pg.inner_text("#box").lower() and "this TV" in pg.inner_text("#box"), pg.inner_text("#box")[-120:])
    check("D2 no mute icon in the footer", pg.evaluate("document.getElementById('mute')") is None)
    pg.close()
    pg = new({"api": "https://hotel.example/api", "token": "T"})
    pg.evaluate("A.dnd()"); pg.wait_for_timeout(50)
    for i in range(3): pg.keyboard.press("Enter"); pg.wait_for_timeout(40)
    check("D1 with a server the dialog makes no 'TV only' claim and the state is POSTed", "this TV only" not in pg.inner_text("#box") and any(f["url"].endswith("/rooms/0516/dnd") and f["body"] == {"enabled": True} for f in pg.evaluate("__fetch")))
    pg.close()

    # ============ Wi-Fi / WhatsApp W1 W2 A2 T3 ============
    print("\n=== Wi-Fi, WhatsApp, Android TV ===")
    pg = new({"wifipass": "room-0516-pass"})
    pg.evaluate("A.wifi()"); pg.wait_for_timeout(80)
    check("W2 a provisioned per-room password replaces the shared one (text and QR)", "room-0516-pass" in pg.inner_text("#box") and decode(pg, "star_wifi") == "WIFI:T:WPA;S:Lamora Sagan Yogyakarta;P:room-0516-pass;;")
    pg.evaluate("C.hotel.ssid='My;Net:1';C.hotel.pass='a\\\\b,\"c';__prefs.wifipass='';closeM();A.wifi()"); pg.wait_for_timeout(80)
    check("W1 special characters in the network name / password are escaped in the QR", decode(pg, "star_wifi2") == 'WIFI:T:WPA;S:My\\;Net\\:1;P:a\\\\b\\,\\"c;;', decode(pg, "star_wifi2"))
    pg.evaluate("closeM();A.wa()"); pg.wait_for_timeout(80)
    check("A2 the WhatsApp screen QR opens a chat pre-filled with the room number", decode(pg, "star_wa") == "https://wa.me/6281200000000?text=Hello%2C%20I'm%20in%20room%200516")
    pg.close()
    pg = new({"room": "0516"})
    pg.evaluate("sysGo('input')"); pg.wait_for_timeout(50)
    pg.evaluate("window.Android.inputs=()=>JSON.stringify([{id:'in/HW1',label:'HDMI 1'}]);sysGo('input')"); pg.wait_for_timeout(50)
    check("T3 the Input list tells the guest how to come back", "Home" in pg.inner_text("#box") and "come back" in pg.inner_text("#box"), pg.inner_text("#box")[:140])
    pg.close()

    # ============ ROOM SERVICE R2 R3 R4 R5 R6 R7 ============
    print("\n=== Room service ===")
    pg = new()
    check("R3 menu has Breakfast, Beverages and Minibar categories with items", pg.evaluate("C.menu").count("Breakfast") == 1 and all(any(f[2] == c for f in pg.evaluate("C.food")) for c in ("Breakfast", "Beverages", "Minibar")))
    pg.evaluate("S.cart={'Tofu Salad':2,'Beef Soup':1};ord()"); pg.wait_for_timeout(60)
    pg.evaluate("document.querySelector('[data-inc=\"0\"]').click()")
    check("R2 ＋ adds one and keeps focus on the same control", pg.evaluate("S.cart['Tofu Salad']") == 3 and pg.evaluate("document.activeElement.dataset.inc") == "0")
    pg.evaluate("document.querySelector('[data-dec=\"1\"]').click()")
    check("R2 − at quantity 1 removes the line", pg.evaluate("Object.keys(S.cart)") == ["Tofu Salad"], pg.evaluate("S.cart"))
    pg.evaluate("document.querySelector('[data-clear]').click()")
    check("R2 Clear empties the cart and shows the empty message", pg.evaluate("cnt()") == 0 and "empty" in pg.inner_text("#box"))
    pg.evaluate("closeM();S.cart={'Tofu Salad':2,'Beef Soup':1};ord()"); pg.wait_for_timeout(60)
    txt = pg.inner_text("#box")
    check("R4 subtotal, service charge 10% on subtotal, tax 10% on subtotal+service, total", all(x in txt for x in ("Rp166.000", "Rp16.600", "Rp18.260", "Rp200.860")), txt[:200].replace("\n", " "))
    check("R4 charge lines are in the order object", pg.evaluate("calc().total") == 200860 and pg.evaluate("calc().ln") == [["Service charge", 16600], ["Tax", 18260]])
    pg.evaluate("document.querySelector('[data-nq=\"No spice\"]').click();document.querySelector('[data-nq=\"Allergy: call me\"]').click();document.querySelector('[data-pay=bill]').click()")
    check("R5 'Charge to room' note says it goes on the room bill", "room bill" in pg.inner_text("#pn"), pg.inner_text("#pn"))
    pg.evaluate("document.querySelector('[data-place]').click()"); pg.wait_for_timeout(100)
    t = text_of(decode(pg, "star_order_wa"))
    check("R7 kitchen notes are in the message; R5 'Pay: Charge to room'", "Notes: No spice, Allergy: call me" in t and "Pay: Charge to room" in t, repr(t))
    check("R4 WhatsApp message total includes service and tax", "Total Rp200.860 (incl. service & tax)" in t)
    pg.evaluate("closeM();S.cart={};S.nq={}")
    pg.evaluate("C.kitchen={open:'00:00',close:'00:00'};show('rs')"); pg.wait_for_timeout(50)
    check("R7 kitchen closed: banner shows the opening time and cards are greyed", "Kitchen is closed. Opens 00:00" in pg.inner_text("#rs") and pg.evaluate("document.querySelectorAll('#rs .card.off').length>0"))
    pg.evaluate("document.querySelector('[data-add]').click()")
    check("R7 kitchen closed: items cannot be added", pg.evaluate("cnt()") == 0)
    pg.evaluate("S.cart={'Fries':1};ord();document.querySelector('[data-place]').click()"); pg.wait_for_timeout(60)
    check("R7 kitchen closed: the order cannot be placed", pg.evaluate("S.modal") == "o")
    pg.evaluate("C.kitchen=null;closeM()")
    # big order: dialog scrolls and the focused control stays visible
    pg.evaluate("S.cart=Object.fromEntries(C.food.map(f=>[f[1],3]));ord()"); pg.wait_for_timeout(80)
    pg.evaluate("document.querySelector('[data-place]').focus()")
    vis = pg.evaluate("(()=>{const e=document.activeElement.getBoundingClientRect(),b=document.getElementById('box').getBoundingClientRect();return e.bottom<=b.bottom+1&&e.top>=b.top-1})()")
    check("a long order dialog scrolls so the focused button is visible (no clipped controls)", vis)
    pg.evaluate("document.querySelector('[data-dec=\"0\"]').focus()")
    vis = pg.evaluate("(()=>{const e=document.activeElement.getBoundingClientRect(),b=document.getElementById('box').getBoundingClientRect();return e.bottom<=b.bottom+1&&e.top>=b.top-1})()")
    check("... and back up to the first item", vis)
    pg.close()
    # server mode: confirmation
    pg = new({"api": "https://hotel.example/api", "token": "T"})
    pg.evaluate("S.cart={'Tofu Salad':1};ord();document.querySelector('[data-place]').click()"); pg.wait_for_timeout(150)
    o = posts(pg)[0]["body"]
    check("R6 confirmation shows reference and the delivery estimate (server mode)", o["id"].upper() in pg.inner_text("#box").upper() and "30–40 minutes" in pg.inner_text("#box") and "received your order" in pg.inner_text("#box"))
    check("order payload has type, notes, subtotal and charges", o["type"] == "food" and o["notes"] == [] and o["sub"] == 35000 and len(o["charges"]) == 2, o)
    pg.close()

    # ============ REQUESTS Q1 Q3 Q4 ============
    print("\n=== Requests ===")
    pg = new()
    pg.evaluate("show('rq')")
    check("Q4 request categories are Room, Repairs, Food & drink, Front desk, Transport, Safety", pg.evaluate("[...document.querySelectorAll('#rq .chips .chip')].map(e=>e.textContent)") == ["All", "Room", "Repairs", "Food & drink", "Front desk", "Transport", "Safety"])
    titles = pg.evaluate("C.req.map(r=>r[2])")
    check("N2/M1 Late check-out and Check-out request exist", "Late check-out" in titles and "Check-out request" in titles)
    idx = titles.index("Change linen")
    pg.evaluate("document.querySelector('[data-req=\"%d\"]').click()" % idx); pg.wait_for_timeout(100)
    t = text_of(decode(pg, "star_req_wa"))
    check("Q1 no server: a request becomes a WhatsApp message to the front desk number", "Request, Room 0516 (Michael Siswanto)" in t and "Change linen" in t and "Dept: Housekeeping" in t, repr(t))
    check("Q1 counter only goes up once the guest says it was sent", pg.evaluate("S.pend") == 0)
    pg.evaluate("document.querySelector('[data-wadone]').click()"); pg.wait_for_timeout(60)
    check("Q1 'I've sent it' counts it", pg.evaluate("S.pend") == 1 and "1" in pg.inner_text("#pend"))
    pg.evaluate("document.querySelector('[data-req=\"%d\"]').click()" % idx); pg.wait_for_timeout(60)
    check("Q3 asking again within a minute is blocked (no second dialog)", pg.evaluate("S.modal") is None and "already requested" in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("S.rqAt={};C.hotel.deptWa={Housekeeping:'628111222333'};document.querySelector('[data-req=\"%d\"]').click()" % idx); pg.wait_for_timeout(100)
    check("Q1 a per-department WhatsApp number is used when configured", decode(pg, "star_req_dept").startswith("https://wa.me/628111222333?text="))
    pg.evaluate("closeM();S.rqAt={};C.hotel.wa='';C.hotel.orderWa='';C.hotel.reqWa='';C.hotel.deptWa={};document.querySelector('[data-req=\"%d\"]').click()" % idx); pg.wait_for_timeout(60)
    check("Q1 nothing configured: demo toast, nothing sent", "demo" in pg.inner_text("#toast").lower() and pg.evaluate("S.modal") is None)
    pg.close()
    pg = new({"api": "https://hotel.example/api", "token": "T"})
    pg.evaluate("show('rq');document.querySelector('[data-req=\"%d\"]').click()" % idx); pg.wait_for_timeout(120)
    post = posts(pg)
    check("Q1 server mode: POST /requests with room, title, department and an id", len(post) == 1 and post[0]["url"] == "https://hotel.example/api/requests" and post[0]["body"]["room"] == "0516" and post[0]["body"]["title"] == "Change linen" and post[0]["body"]["dept"] == "Housekeeping" and post[0]["body"]["id"], post[:1])
    pg.evaluate("document.querySelector('[data-req=\"%d\"]').click()" % idx); pg.wait_for_timeout(100)
    check("Q3 a second tap within a minute sends nothing", len(posts(pg)) == 1)
    # the server cannot be reached, or is itself failing: offer WhatsApp with the very same reference. A refusal is not a reason to switch channel.
    def wa_msg(pg, name):
        u = decode(pg, name)
        return urllib.parse.unquote(u.split("?text=", 1)[1]) if "?text=" in u else u
    clear_toast = "document.getElementById('toast').textContent='';"
    click_req = "document.querySelector('[data-req=\"%d\"]').click()" % idx
    pg.evaluate("window.__fail=true;S.rqAt={};" + clear_toast + click_req); pg.wait_for_timeout(150)
    box = pg.inner_text("#box") if pg.evaluate("S.modal") else ""
    check("Q1 server unreachable: offers the request on WhatsApp and says why", pg.evaluate("S.modal") == "w2" and "not reachable right now" in box, (pg.evaluate("S.modal"), box[:90]))
    ref = pg.evaluate("__fetch.filter(f=>f.method==='POST').pop().body.id")
    msg = wa_msg(pg, "star_req_down")
    check("Q1 ...the WhatsApp text has the room, the request and the same reference as the failed send", "Room 0516" in msg and "Change linen" in msg and ("Ref " + ref.upper()) in msg, (ref, msg))
    pend0 = pg.evaluate("S.pend")
    pg.evaluate("document.querySelector('[data-waback]').click()"); pg.wait_for_timeout(60)
    check("Q1 ...cancelling sends nothing, counts nothing and allows trying again", pg.evaluate("S.modal") is None and pg.evaluate("S.pend") == pend0 and pg.evaluate("S.rqAt['Change linen']") is None)
    pg.evaluate("window.__fail=true;S.rqAt={};" + click_req); pg.wait_for_timeout(150)
    pg.evaluate("document.querySelector('[data-wadone]').click()"); pg.wait_for_timeout(60)
    check("Q1 ...'I've sent it' counts the request and blocks a duplicate for a minute", pg.evaluate("S.pend") == pend0 + 1 and pg.evaluate("S.rqAt['Change linen']>0") and "WhatsApp" in pg.inner_text("#toast"), (pg.evaluate("S.pend"), pg.inner_text("#toast")))
    pg.evaluate("window.__fail=false;window.__code=503;S.rqAt={};if(S.modal)closeM();" + clear_toast + click_req); pg.wait_for_timeout(150)
    check("Q1 server failing (HTTP 503): the same WhatsApp offer", pg.evaluate("S.modal") == "w2" and "not reachable right now" in pg.inner_text("#box"), pg.evaluate("S.modal"))
    pg.evaluate("window.__code=403;S.rqAt={};if(S.modal)closeM();" + clear_toast + click_req); pg.wait_for_timeout(150)
    check("Q1 server refuses the request (HTTP 403): no switch to WhatsApp, says it could not send, allows trying again", pg.evaluate("S.modal") is None and "Could not send" in pg.inner_text("#toast") and pg.evaluate("S.rqAt['Change linen']") is None, (pg.evaluate("S.modal"), pg.inner_text("#toast")))
    pg.evaluate("window.__code=0;window.__fail=true;S.rqAt={};C.hotel.wa='';C.hotel.orderWa='';C.hotel.reqWa='';C.hotel.deptWa={};" + clear_toast + click_req); pg.wait_for_timeout(150)
    check("Q1 server down and no WhatsApp number configured: says it could not send and allows trying again", pg.evaluate("S.modal") is None and "Could not send" in pg.inner_text("#toast") and pg.evaluate("S.rqAt['Change linen']") is None, (pg.evaluate("S.modal"), pg.inner_text("#toast")))
    pg.close()

    # ============ AIRPORT TRANSFER Q2 ============
    print("\n=== Airport transfer ===")
    pg = new()
    pg.evaluate("show('rq')"); ti = pg.evaluate("C.req.map(r=>r[2])").index("Airport & station transfer")
    pg.evaluate("document.querySelector('[data-req=\"%d\"]').click()" % ti); pg.wait_for_timeout(80)
    check("Q2 'Airport & station transfer' on Request Service opens the booking dialog", pg.evaluate("S.modal") == "tr")
    now_m = pg.evaluate("hm()"); tm = pg.evaluate("S.tr.day*1440+S.tr.time")
    check("Q2 pickup time defaults to 2 hours ahead on a 30-minute step", 120 <= tm - now_m <= 150 and pg.evaluate("S.tr.time%30") == 0, (now_m, tm))
    pg.evaluate("document.querySelector('[data-tr=\"dest:1\"]').click()")
    pg.evaluate("document.querySelector('[data-tr=\"pax:1\"]').click();document.querySelector('[data-tr=\"pax:1\"]').click()")
    pg.evaluate("document.querySelector('[data-tr=\"day:1\"]').click();document.querySelector('[data-trpay=credit]').click()")
    check("Q2 steppers keep focus and update (3 passengers, tomorrow, Adisutjipto)", pg.evaluate("S.tr.pax") == 3 and pg.evaluate("S.tr.day") == 1 and pg.evaluate("S.tr.dest") == 1 and pg.evaluate("document.activeElement.dataset.tr||document.activeElement.dataset.trpay") in ("pax:1", None, "credit", "day:1"))
    check("Q2 total follows the destination", "Rp150.000" in pg.inner_text("#box"))
    check("Q2 note for card payment: pay at the front desk before pickup", "front desk before pickup" in pg.inner_text("#pn"), pg.inner_text("#pn"))
    pg.evaluate("document.querySelector('[data-trgo]').click()"); pg.wait_for_timeout(100)
    t = text_of(decode(pg, "star_transfer_wa"))
    for want in ("Airport & station transfer, Room 0516 (Michael Siswanto)", "To: Adisutjipto Airport (JOG)", "Pickup: " + (jk + timedelta(days=1)).strftime("%Y-%m-%d"), "Passengers: 3", "Flight no.: ______", "Price Rp150.000", "Pay: Credit card on delivery"):
        check(f"Q2 WhatsApp message contains '{want}'", want in t, repr(t) if want not in t else "")
    pg.evaluate("document.querySelector('[data-wadone]').click()"); pg.wait_for_timeout(80)
    check("Q2 after 'I've sent it' the reference is shown and the state is cleared", pg.evaluate("S.modal") == "ok" and pg.evaluate("S.tr") is None)
    pg.close()
    pg = new({"api": "https://hotel.example/api", "token": "T"})
    pg.evaluate("transferDlg()"); pg.evaluate("S.tr.day=0;S.tr.time=Math.max(0,hm()-30);transferDlg()")
    pg.evaluate("document.querySelector('[data-trgo]').click()"); pg.wait_for_timeout(80)
    check("Q2 a pickup time in the past is refused", "later time" in pg.inner_text("#toast") and not posts(pg))
    pg.evaluate("S.tr.day=1;S.tr.time=600;S.tr.pay='qris';transferDlg();document.querySelector('[data-trgo]').click()"); pg.wait_for_timeout(150)
    post = posts(pg)
    o = post[0]["body"] if post else {}
    check("Q2 server mode: POST /orders type=transfer with destination, date, time, passengers, price, online payment", o.get("type") == "transfer" and o.get("dest") == "YIA Airport" and o.get("time") == "10:00" and o.get("pax") == 1 and o.get("price") == 350000 and o.get("online") is True, o)
    check("Q2 an online transfer payment opens the QR", pg.evaluate("S.modal") == "p")
    pg.close()

    # ============ HOTEL INFO I1-I4 ============
    print("\n=== Hotel info ===")
    pg = new()
    flat = json.dumps(pg.evaluate("C.tabs"), ensure_ascii=False) + json.dumps(pg.evaluate("C.promo"), ensure_ascii=False)
    check("I1 spa (Alaya) and pool (lobby level) facts come from one place and agree everywhere; the hotel has no gym", "Alaya Spa" in flat and flat.count("Lobby level") == 2 and flat.count("07:00–20:00") == 2 and "gym" not in flat.lower() and "06:00–21:00" not in flat and "Level 5" not in flat and "Javanese" not in flat, flat[:60])
    pg.evaluate("S.tab=2;show('in')"); pg.wait_for_timeout(50)
    names = pg.evaluate("[...document.querySelectorAll('#in .th')].map(e=>e.textContent)")
    check("I2 emergency tab: number 112 and the nearest hospital are shown", "Emergency number" in names and "Nearest hospital" in names, names)
    pg.evaluate("document.querySelector('[data-info=\"%d\"]').focus()" % names.index("Emergency number"))
    check("I2 the emergency entry reads '112 · National emergency number'", pg.inner_text("#idsc") == "112 · National emergency number", pg.inner_text("#idsc"))
    pg.evaluate("document.querySelector('[data-info=\"%d\"]').focus()" % names.index("Nearest hospital"))
    check("I2 the hospital is RS Bethesda", pg.inner_text("#idsc") == "RS Bethesda", pg.inner_text("#idsc"))
    pg.evaluate("C.hotel.hospital='';show('in')"); names = pg.evaluate("[...document.querySelectorAll('#in .th')].map(e=>e.textContent)")
    check("I2 the hospital line disappears again if it is ever left empty", "Nearest hospital" not in names)
    pg.evaluate("S.tab=1;show('in')"); names = pg.evaluate("[...document.querySelectorAll('#in .th')].map(e=>e.textContent)")
    check("I4 Safe and Minibar are separate entries and Minibar points to Room Service", "Safe" in names and "Minibar" in names)
    pg.evaluate("document.querySelector('[data-info=\"%d\"]').focus()" % names.index("Minibar"))
    check("I4 Minibar text points to Room Service › Minibar", "Room Service" in pg.inner_text("#idsc"))
    pg.evaluate("S.tab=4;show('in')"); pg.evaluate("document.querySelector('[data-info=\"0\"]').focus()"); pg.wait_for_timeout(60)
    check("I3 Discover items show a map QR for the phone", not pg.evaluate("document.getElementById('iq').hidden") and decode(pg, "star_map").startswith("https://www.google.com/maps/search/?api=1&query=Malioboro"))
    pg.evaluate("S.tab=0;show('in')"); pg.evaluate("document.querySelector('[data-info=\"0\"]').focus()")
    check("I3 other items show no QR", pg.evaluate("document.getElementById('iq').hidden"))
    pg.close()

    # ============ SCREEN BEHAVIOUR G1 G2 G3 ============
    print("\n=== Screensaver, idle, time ===")
    pg = new()
    check("G1 the Screensaver button uses its own icon (not the TV icon)", pg.evaluate("document.querySelector('#dock [data-go=ss] use').getAttribute('href')") == "#i-moon" and pg.evaluate("document.querySelector('#dock [data-go=sys] use').getAttribute('href')") == "#i-tv")
    pg.evaluate("show('rs')");  pg.evaluate("S.act=Date.now()-130000;idle()")
    check("G2 idle for 2 minutes on another screen returns to Home with focus on a control", pg.evaluate("S.scr") == "home" and pg.evaluate("document.activeElement.hasAttribute('data-f')"))
    pg.evaluate("A.wifi()"); pg.evaluate("S.act=Date.now()-130000;idle()")
    check("G2 idle also closes an open dialog", pg.evaluate("S.modal") is None)
    pg.evaluate("S.act=Date.now()-700000;idle()")
    check("G2 idle for 10 minutes starts the screensaver", pg.evaluate("!document.getElementById('ss').hidden"))
    pg.keyboard.press("ArrowDown"); pg.wait_for_timeout(40)
    check("G2 a key press wakes it and counts as activity", pg.evaluate("document.getElementById('ss').hidden") and pg.evaluate("Date.now()-S.act")<2000)
    jk_now = datetime.now(timezone.utc) + timedelta(hours=7)
    shown = pg.inner_text("#clk"); hm_ = int(shown[:2]) * 60 + int(shown[3:])
    check("G3 the clock shows hotel time (Asia/Jakarta), whatever the TV's own zone says", abs(hm_ - (jk_now.hour * 60 + jk_now.minute)) <= 2 or abs(hm_ - (jk_now.hour * 60 + jk_now.minute)) >= 1438, (shown, jk_now.strftime("%H:%M")))
    pg.close()
    ctx = b.new_context(viewport={"width": 1366, "height": 768}, timezone_id="America/Los_Angeles")
    pg = ctx.new_page(); pg.goto(page + Q); pg.wait_for_timeout(300)
    shown = pg.inner_text("#clk"); hm_ = int(shown[:2]) * 60 + int(shown[3:])
    check("G3 with the TV set to another time zone the clock still shows Jakarta time", abs(hm_ - (jk_now.hour * 60 + jk_now.minute)) <= 2 or abs(hm_ - (jk_now.hour * 60 + jk_now.minute)) >= 1438, (shown, jk_now.strftime("%H:%M")))
    ctx.close()

    # ============ RATE M6 ============
    print("\n=== Rate your stay ===")
    pg = new({"api": "https://hotel.example/api", "token": "T"})
    pg.evaluate("C.hotel.reviewUrl='https://g.page/r/example/review'")
    pg.evaluate("document.querySelector('[data-rateopen]').click()"); pg.wait_for_timeout(60)
    check("M6 'Rate your stay' tile opens five star choices", pg.evaluate("document.querySelectorAll('#box [data-rate]').length") == 5)
    pg.evaluate("document.querySelector('[data-rate=\"5\"]').click()"); pg.wait_for_timeout(120)
    post = posts(pg)
    check("M6 server mode: POST /feedback with room and rating", len(post) == 1 and post[0]["url"].endswith("/feedback") and post[0]["body"]["rating"] == 5 and post[0]["body"]["room"] == "0516", post[:1])
    check("M6 a 5-star rating offers the public review QR", decode(pg, "star_review") == "https://g.page/r/example/review")
    pg.close()
    pg = new()
    pg.evaluate("rateDlg();document.querySelector('[data-rate=\"5\"]').click()"); pg.wait_for_timeout(100)
    check("M6 no server: a good rating goes out as a WhatsApp message at once", "Rating 5/5" in text_of(decode(pg, "star_rate_wa5")) and "Why" not in text_of(decode(pg, "star_rate_wa5")))
    pg.evaluate("closeM();rateDlg();document.querySelector('[data-rate=\"3\"]').click()"); pg.wait_for_timeout(100)
    check("M6 no server: 3 stars ask why first (stay reasons, a note, Send)", pg.evaluate("S.modal") == "why" and pg.evaluate("document.querySelectorAll('#box [data-why]').length") == 8 and "What could we do better?" in pg.inner_text("#box"))
    pg.evaluate("document.querySelector('[data-why=wifi]').click();document.querySelector('[data-why=noise]').click();document.querySelector('#whyn').value='TV keeps freezing';document.querySelector('[data-whygo]').click()"); pg.wait_for_timeout(100)
    wa = text_of(decode(pg, "star_rate_wa"))
    check("M6 ...then the WhatsApp message has the rating, the reasons in English for the desk, and the note", "Rating 3/5" in wa and "Why: Noise, Wi-Fi or TV" in wa and "Note: TV keeps freezing" in wa, wa)
    pg.close()

    # ============ SECURITY / OPERATIONS X3 X5 ============
    print("\n=== Operations ===")
    for q, want in (("&api=http://evil.example/api", ""), ("&api=https://ok.example/api/", "https://ok.example/api"), ("&api=http://localhost:8787", "http://localhost:8787"), ("&api=http://127.0.0.1:8787/", "http://127.0.0.1:8787"), ("&api=http://localhost.evil.example", ""), ("&api=javascript:alert(1)", "")):
        pg = new(query=Q + q)
        check(f"X3 api address '{q[5:]}' -> '{want or 'ignored (no server)'}'", pg.evaluate("API") == want, pg.evaluate("API"))
        pg.close()
    pg = new({"api": "https://hotel.example/api", "token": "T", "version": "7"})
    hb = [f for f in pg.evaluate("__fetch") if f["url"].endswith("/heartbeat")]
    check("X5 the TV reports in (POST /heartbeat with room and app version)", len(hb) == 1 and hb[0]["body"]["room"] == "0516" and hb[0]["body"]["version"] == "7", hb[:1])
    pg.close()
    pg = new()
    check("no heartbeat or other network traffic without a server", pg.evaluate("typeof API") == "string" and pg.evaluate("API") == "")
    pg.close()

    # ============ ROUND 3: Wi-Fi sign-in, station timetables, sold-out list ============
    print("\n=== Wi-Fi sign-in, stations, sold out ===")
    API3 = {"api": "https://hotel.example/api", "token": "T"}
    pg = new({})
    pg.evaluate("A.wifi()"); pg.wait_for_timeout(80)
    bx = pg.inner_text("#box")
    check("R1 Wi-Fi: the real network name and the portal sign-in (username and password) are on the screen", "Lamora Sagan Yogyakarta" in bx and "lamorasagan" in bx and "lamora25" in bx and "sign-in page" in bx, bx[:120])
    check("R1 the network is open, so the QR joins it without a password", decode(pg, "star_wifi_open") == "WIFI:T:nopass;S:Lamora Sagan Yogyakarta;;" and pg.locator("#box .qr").count() == 1)
    check("R1 no 'welcome2025' or old demo network left", "welcome2025" not in bx and "Lamora-Guest" not in bx)
    pg.evaluate("closeM();C.hotel.portal.login='http://192.168.88.1/login?username={user}&password={pass}';A.wifi()"); pg.wait_for_timeout(80)
    check("R2 with a portal login address set there is a second QR that signs in", pg.locator("#box .qr").count() == 2 and decode_el(pg, "#box .qr", 1, "star_wifi_login") == "http://192.168.88.1/login?username=lamorasagan&password=lamora25" and decode_el(pg, "#box .qr", 0, "star_wifi_join") == "WIFI:T:nopass;S:Lamora Sagan Yogyakarta;;")
    pg.evaluate("closeM();C.hotel.portal.pass='a b&c';A.wifi()"); pg.wait_for_timeout(80)
    check("R2 the password in the sign-in address is URL-encoded", decode_el(pg, "#box .qr", 1, "star_wifi_login2").endswith("password=a%20b%26c"))
    pg.evaluate("closeM();document.querySelector('[data-lang=id]')&&0;S.lang='id';A.wifi()"); pg.wait_for_timeout(80)
    check("R3 Indonesian Wi-Fi screen: sign-in help is translated", "Nama pengguna" in pg.inner_text("#box") and "halaman masuk" in pg.inner_text("#box"), pg.inner_text("#box")[:200])
    pg.close()

    pg = new({})
    pg.evaluate("S.tab=C.tabs.findIndex(x=>x[0]=='Getting Around');show('in')"); pg.wait_for_timeout(80)
    names = pg.evaluate("[...document.querySelectorAll('#in .th')].map(e=>e.textContent)")
    flat = " ".join(pg.evaluate("C.tabs[S.tab][1].map(x=>x[0]+' '+x[1])")) if False else pg.evaluate("C.tabs[S.tab][1].map(x=>x[0]+' '+x[1]).join(' ')")
    check("R4 Getting Around without a server: four station and airport entries, no timetable tiles", len(names) == 4 and not any("departures" in n for n in names), names)
    check("R4 no fares or prices anywhere in Getting Around (EN and ID)", not re.search(r"\bfare|\bRp\d|\bprices?\b|\btarif|\bharga", flat + pg.evaluate("Object.values(ID).filter(v=>/Stasiun|kereta/i.test(v)).join(' ')"), re.I), flat[:200])
    pg.close()

    TR = "__trains={stations:{Tugu:{dep:[['10:05','Taksaka','Gambir'],['11:00','Commuter Line','Palur'],['05:05','First KRL','Palur',1]],arr:[['10:20','Argo Lawu','Solo Balapan']]},Lempuyangan:{dep:[['10:30','Gaya Baru','Jakarta']],arr:[]}}};"
    pg = new(API3, init=TR)
    pg.wait_for_timeout(3600)
    pg.evaluate("S.tab=C.tabs.findIndex(x=>x[0]=='Getting Around');show('in')"); pg.wait_for_timeout(120)
    names = pg.evaluate("[...document.querySelectorAll('#in .th')].map(e=>e.textContent)")
    check("R5 station timetables from the server become tiles; an empty list gets none", "Tugu: departures" in names and "Tugu: arrivals" in names and "Lempuyangan: departures" in names and "Lempuyangan: arrivals" not in names, names)
    pg.evaluate("document.querySelector('[data-info=\"%d\"]').focus()" % names.index("Tugu: departures")); pg.wait_for_timeout(80)
    d = pg.evaluate("document.getElementById('idsc').innerText")
    check("R5 departures show time, train and destination, arrows not words; schedule note under them", "10:05  Taksaka → Gambir" in d and "11:00  Commuter Line → Palur" in d and "Scheduled times" in d, d)
    check("R5 trains that run tomorrow say Tomorrow", "Tomorrow 05:05  First KRL → Palur" in d, d)
    pg.evaluate("document.querySelector('[data-info=\"%d\"]').focus()" % names.index("Tugu: arrivals")); pg.wait_for_timeout(80)
    check("R5 arrivals show the origin with a left arrow", "10:20  Argo Lawu ← Solo Balapan" in pg.evaluate("document.getElementById('idsc').innerText"))
    check("R5 the timetable box and tiles stay on the screen at 1366x768", pg.evaluate("(()=>{const r=document.querySelector('#in .big').getBoundingClientRect(),t=document.querySelector('#in .th').getBoundingClientRect();return r.bottom<innerHeight&&t.bottom<=innerHeight})()"))
    pg.screenshot(path=f"{shots}/star_trains.png")
    pg.evaluate("S.lang='id';inf()"); pg.wait_for_timeout(80)
    check("R5 Indonesian: tile names are translated", "Tugu: keberangkatan" in pg.inner_text("#in"), pg.inner_text("#in")[:200])
    pg.evaluate("document.querySelector('[data-info]').click();document.querySelectorAll('#in .th').forEach((e,i)=>{if(e.textContent=='Tugu: keberangkatan')e.focus()})"); pg.wait_for_timeout(80)
    check("R5 Indonesian: the schedule note is translated", "Jadwal resmi" in pg.evaluate("document.getElementById('idsc').innerText"), pg.evaluate("document.getElementById('idsc').innerText"))
    pg.close()

    pg = new(API3, init="__sold=['Tofu Salad'];")
    pg.evaluate("show('rs')"); pg.wait_for_timeout(250)
    off = pg.evaluate("(()=>{const e=document.querySelector('#rs [data-add=\"Tofu Salad\"]');return [e.classList.contains('off'),e.innerText.includes('Sold out')]})()")
    check("R6 an item the kitchen switched off shows Sold out and is dimmed", off == [True, True], off)
    pg.evaluate("document.querySelector('#rs [data-add=\"Tofu Salad\"]').click()"); pg.wait_for_timeout(80)
    check("R6 tapping a sold-out item adds nothing and says so", pg.evaluate("cnt()") == 0 and "Sold out" in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("document.querySelector('#rs [data-add=\"Beef Soup\"]').click()"); pg.wait_for_timeout(80)
    check("R6 other items still add", pg.evaluate("cnt()") == 1)
    pg.close()

    pg = new(API3, init="__rej={error:'sold out',soldOut:['Beef Soup']};")
    pg.evaluate("S.cart={'Beef Soup':1};ord();document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    check("R7 the server refuses an order with a sold-out item: the guest is told which, the cart and dialog stay", "Sold out: Beef Soup" in pg.inner_text("#toast") and pg.evaluate("cnt()") == 1 and pg.evaluate("S.modal") == "o" and pg.evaluate("S.busy") == 0, (pg.inner_text("#toast"), pg.evaluate("S.modal")))
    pg.close()

    pg = new(API3); pg.evaluate("S.lang='id';S.cart={'Tofu Salad':1};ord()"); pg.wait_for_timeout(60)
    pg.evaluate("document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    check("R6 in Indonesian the delivery estimate is in Indonesian too ('30–40 menit')", "30–40 menit" in pg.inner_text("#box") and "minutes" not in pg.inner_text("#box"), pg.inner_text("#box"))
    pg.close()

    # ============ ORDER FALLBACK: the kitchen channel when the server is down ============
    print("\n=== Order fallback ===")
    def api_order(init=""):
        pg = new(API3, init=init)
        pg.evaluate("S.cart={'Tofu Salad':2};ord()"); pg.wait_for_timeout(60)
        return pg
    pg = api_order()
    pg.evaluate("__fail=true;document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    box = pg.inner_text("#box") if pg.evaluate("S.modal") else ""
    check("O1 server unreachable: the order is offered on WhatsApp, the guest is told why, the cart is kept", pg.evaluate("S.modal") == "w2" and "not reachable right now" in box and pg.evaluate("cnt()") == 2 and pg.evaluate("S.busy") == 0, (pg.evaluate("S.modal"), pg.evaluate("cnt()"), box[:80]))
    ref = pg.evaluate("__fetch.filter(f=>f.method==='POST').pop().body.id")
    msg = wa_msg(pg, "star_order_down")
    check("O1 ...the WhatsApp text lists the items and room, with the same reference as the failed send", "2x Tofu Salad" in msg and "Room 0516" in msg and ("Ref " + ref.upper()) in msg, (ref, msg))
    pg.evaluate("document.querySelector('[data-waback]').click()"); pg.wait_for_timeout(80)
    check("O1 ...Back to my order returns to the order with the cart intact", pg.evaluate("S.modal") == "o" and pg.evaluate("cnt()") == 2, pg.evaluate("S.modal"))
    pg.evaluate("document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    check("O1 ...trying again offers the same reference", pg.evaluate("S.modal") == "w2" and ("Ref " + ref.upper()) in wa_msg(pg, "star_order_down2"))
    pg.evaluate("document.querySelector('[data-wadone]').click()"); pg.wait_for_timeout(100)
    check("O1 ...'I've sent it' clears the cart, confirms with the WhatsApp note, and does not follow it as a server order", pg.evaluate("cnt()") == 0 and pg.evaluate("S.modal") == "ok" and "WhatsApp" in pg.inner_text("#box") and pg.evaluate("Object.keys(S.track).length") == 0, (pg.evaluate("S.modal"), pg.evaluate("Object.keys(S.track)")))
    pg.close()
    pg = api_order()
    pg.evaluate("__code=503;document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    check("O2 server failing (HTTP 503): the same WhatsApp offer, cart kept", pg.evaluate("S.modal") == "w2" and pg.evaluate("cnt()") == 2, pg.evaluate("S.modal"))
    pg.close()
    pg = api_order()
    pg.evaluate("__code=403;document.getElementById('toast').textContent='';document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    check("O3 server refuses the order (HTTP 403): no switch to WhatsApp; the guest is told; the order and cart stay", pg.evaluate("S.modal") == "o" and pg.evaluate("cnt()") == 2 and "Could not send" in pg.inner_text("#toast") and pg.evaluate("S.busy") == 0, (pg.evaluate("S.modal"), pg.inner_text("#toast")))
    pg.close()
    pg = api_order()
    pg.evaluate("document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    oid_ = pg.evaluate("__fetch.filter(f=>f.method==='POST').pop().body.id")
    check("O4 an order the server accepted is followed for status updates", pg.evaluate("S.track[%s]" % json.dumps(oid_)) == "new" and pg.evaluate("S.modal") == "ok", pg.evaluate("S.track"))
    pg.close()

    # ============ WAKE-UP CALL ============
    print("\n=== Wake-up call ===")
    def jk_utc(hh_, mm_, day=26):        # the UTC instant that is hh:mm on that day in Jakarta (UTC+7), so the tests do not depend on when they run
        return datetime(2026, 11, day, hh_, mm_, tzinfo=timezone(timedelta(hours=7))).astimezone(timezone.utc)
    DAYS = "[...document.querySelectorAll('#box [data-wk^=\"day:\"]')].map(e=>e.textContent.split(' · ')[0]+(e.classList.contains('on')?'*':''))"
    TIMES = "[...document.querySelectorAll('#box [data-wk^=\"at:\"]')].map(e=>e.textContent)"
    def open_wake(pg):
        pg.evaluate("show('rq')"); wi = pg.evaluate("C.req.map(r=>r[2])").index("Wake-up call")
        pg.evaluate("document.querySelector('[data-req=\"%d\"]').click()" % wi); pg.wait_for_timeout(100)
        return wi
    pg = new(API3, at=jk_utc(2, 10))
    wi = open_wake(pg)
    check("W1 Wake-up call is in the request list, handled by the front desk", pg.evaluate("C.req[%d][4]" % wi) == "Front desk" and pg.evaluate("S.modal") == "wk")
    days, times = pg.evaluate(DAYS), pg.evaluate(TIMES)
    check("W2 at 02:10 hotel time: Today is the default and lists 03:00 to 11:00 in half hours", days == ["Today*", "Tomorrow"] and times[0] == "03:00" and times[-1] == "11:00" and len(times) == 17, (days, times))
    check("W2 ...each day chip carries its date", pg.evaluate("[...document.querySelectorAll('#box [data-wk^=\"day:\"]')].map(e=>e.textContent)") == ["Today · Thu 26 Nov", "Tomorrow · Fri 27 Nov"], pg.evaluate("[...document.querySelectorAll('#box [data-wk^=\"day:\"]')].map(e=>e.textContent)"))
    check("W2 ...focus starts on the selected day", pg.evaluate("document.activeElement.dataset.wk") == "day:0", pg.evaluate("document.activeElement.dataset.wk"))
    pg.evaluate("document.querySelector('#box [data-wk=\"at:330\"]').click()"); pg.wait_for_timeout(150)
    post = posts(pg)
    check("W3 choosing 05:30 sends one request with title, department, time and day", len(post) == 1 and post[0]["body"]["title"] == "Wake-up call" and post[0]["body"]["dept"] == "Front desk" and post[0]["body"]["text"].startswith("05:30 · today, ") and "26 Nov" in post[0]["body"]["text"], post[:1])
    check("W3 ...the dialog closes and the guest is told it was sent", pg.evaluate("S.modal") is None and "Request sent" in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("document.getElementById('toast').textContent=''"); open_wake(pg)
    pg.evaluate("document.querySelector('#box [data-wk=\"at:330\"]').click()"); pg.wait_for_timeout(100)
    check("W4 the same wake-up time asked again within a minute is not sent twice", len(posts(pg)) == 1 and "already requested" in pg.inner_text("#toast"), (len(posts(pg)), pg.inner_text("#toast")))
    open_wake(pg); pg.evaluate("document.querySelector('#box [data-wk=\"at:360\"]').click()"); pg.wait_for_timeout(100)
    check("W4 ...a different time goes through", len(posts(pg)) == 2 and posts(pg)[1]["body"]["text"].startswith("06:00 · today"), [x["body"]["text"] for x in posts(pg)])
    open_wake(pg)
    pg.evaluate("document.querySelector('#box [data-wk=\"day:1\"]').click()"); pg.wait_for_timeout(80)
    days, times = pg.evaluate(DAYS), pg.evaluate(TIMES)
    check("W5 choosing Tomorrow re-draws the dialog on Tomorrow with the full range, focus on the day", days == ["Today", "Tomorrow*"] and len(times) == 17 and pg.evaluate("document.activeElement.dataset.wk") == "day:1", (days, len(times), pg.evaluate("document.activeElement.dataset.wk")))
    pg.evaluate("document.querySelector('#box [data-wk=\"at:390\"]').click()"); pg.wait_for_timeout(100)
    t = posts(pg)[-1]["body"]["text"]
    check("W5 ...the request says tomorrow and carries tomorrow's date", t.startswith("06:30 · tomorrow, ") and "27 Nov" in t, t)
    pg.close()
    for when, want_days, first, why in ((jk_utc(22, 40), ["Tomorrow*"], "03:00", "late evening: nothing is left today, so only Tomorrow is offered"),
                                        (jk_utc(5, 0), ["Today", "Tomorrow*"], "05:30", "at 05:00: Tomorrow is the default, and Today offers only times still ahead"),
                                        (jk_utc(9, 55), ["Today", "Tomorrow*"], "10:30", "at 09:55: Today offers just 10:30 and 11:00")):
        pg = new(API3, at=when); open_wake(pg)
        d = pg.evaluate(DAYS)
        if "Today" in d:
            pg.evaluate("document.querySelector('#box [data-wk=\"day:0\"]').click()"); pg.wait_for_timeout(80)
        times = pg.evaluate(TIMES)
        check("W6 " + why, d == want_days and times[0] == first and all(x >= first for x in times), (d, times[:3]))
        pg.close()
    pg = new(API3, at=jk_utc(5, 0)); open_wake(pg)
    pg.evaluate("document.querySelector('#box [data-wk=\"day:0\"]').click()"); pg.wait_for_timeout(80)
    check("W6 ...Today never offers a time that has already passed", all(int(x[:2]) * 60 + int(x[3:]) > 5 * 60 + 10 for x in pg.evaluate(TIMES)), pg.evaluate(TIMES))
    pg.close()
    pg = new(API3, at=jk_utc(2, 10)); pg.evaluate("S.lang='id'"); open_wake(pg)
    txt = pg.inner_text("#box")
    check("W7 Indonesian: the dialog is translated", "Panggilan bangun pagi" in txt and "Bangunkan saya pukul" in txt and "Hari ini" in txt and "Besok" in txt and "Wake" not in txt and "Tomorrow" not in txt, txt[:140])
    pg.close()
    pg = new(API3, at=jk_utc(2, 10))
    pg.evaluate("window.__fail=true"); wi = open_wake(pg)
    pg.evaluate("document.querySelector('#box [data-wk=\"at:330\"]').click()"); pg.wait_for_timeout(200)
    msg = wa_msg(pg, "star_wake_down")
    check("W8 server unreachable: the wake-up call can be sent on WhatsApp, with the time and day", pg.evaluate("S.modal") == "w2" and "Wake-up call" in msg and "05:30" in msg and "Room 0516" in msg, msg)
    pg.close()

    # ============ MY ORDERS ============
    print("\n=== My orders ===")
    MY = ("window.__my={orders:[{id:'o1abc',at:'2026-11-26T01:15:00Z',type:'food',status:'preparing',total:84700,items:[{name:'Tofu Salad',qty:2}]},"
          "{id:'t2def',at:'2026-11-24T22:00:00Z',type:'transfer',status:'new',total:350000,dest:'YIA Airport',date:'2026-11-27',time:'06:30',pax:2}],"
          "requests:[{id:'r3ghi',at:'2026-11-26T01:30:00Z',title:'Wake-up call',text:'06:30 · tomorrow, Fri 27 Nov',status:'done'}]};")
    pg = new(); pg.evaluate("show('rs')"); pg.wait_for_timeout(150)
    check("M1 without a server there is no My orders chip", pg.evaluate("document.querySelector('[data-myo]')") is None)
    pg.close()
    pg = new(API3, init=MY, at=jk_utc(9, 0)); pg.evaluate("show('rs')"); pg.wait_for_timeout(200)
    order = pg.evaluate("[...document.querySelectorAll('#rs .hd .chip')].map(e=>e.dataset.cart!==undefined?'cart':e.dataset.myo!==undefined?'myo':'?')")
    check("M1 with a server, Room Service has View order first and My orders after it", order == ["cart", "myo"], order)
    pg.evaluate("document.querySelector('[data-myo]').click()"); pg.wait_for_timeout(250)
    txt = pg.inner_text("#box")
    check("M2 My orders opens and lists the order, the transfer and the wake-up call with plain-language status", pg.evaluate("S.modal") == "myo" and "O1ABC" in txt and "2x Tofu Salad" in txt and "Being prepared" in txt and "YIA Airport" in txt and "Received" in txt and "Wake-up call" in txt and "Done" in txt, txt)
    check("M2 ...newest first; hotel time without a date for today, with the date for an earlier day", txt.index("Wake-up call") < txt.index("Tofu Salad") < txt.index("YIA Airport") and "O1ABC · 08:15" in txt and "T2DEF · 25 Nov 05:00" in txt and "26 Nov" not in txt, txt)
    check("M2 ...the transfer shows a readable date, the wake-up call shows the time and day without the staff-style date", "27 Nov 06:30 · Transfer · YIA Airport" in txt and "2026-11" not in txt and "Wake-up call · 06:30 · tomorrow" in txt and "Fri" not in txt, txt)
    check("M2 ...no raw status words such as 'preparing' or 'new'", not re.search(r"\b(preparing|new|ready|delivered|doing)\b", txt), txt)
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))"); pg.wait_for_timeout(80)
    check("M2 ...Back closes it", pg.evaluate("S.modal") is None)
    pg.evaluate("S.lang='id';rs()"); pg.evaluate("document.querySelector('[data-myo]').click()"); pg.wait_for_timeout(250)
    txt = pg.inner_text("#box")
    check("M3 Indonesian: the list is translated, including the day of the wake-up call", "Pesanan saya" in txt and "Sedang disiapkan" in txt and "Diterima" in txt and "Panggilan bangun pagi · 06:30 · besok" in txt and "27 Nov 06:30 · Transfer · Bandara YIA" in txt and "Being prepared" not in txt and "Received" not in txt and "tomorrow" not in txt, txt)
    pg.close()
    pg = new(API3, init="window.__my={orders:[],requests:[]};"); pg.evaluate("show('rs')"); pg.evaluate("document.querySelector('[data-myo]').click()"); pg.wait_for_timeout(250)
    check("M4 nothing ordered yet: says so", "You have not ordered anything yet." in pg.inner_text("#box"), pg.inner_text("#box"))
    pg.close()
    pg = new(API3, fail=True); pg.evaluate("show('rs')"); pg.evaluate("document.querySelector('[data-myo]').click()"); pg.wait_for_timeout(300)
    check("M5 server unreachable: says it could not load, no stack trace, no stuck 'Loading'", "Could not load" in pg.inner_text("#box") and "Loading" not in pg.inner_text("#box") and not pg.errs, (pg.inner_text("#box"), pg.errs))
    pg.close()
    many = "window.__my={orders:[" + ",".join("{id:'o%d',at:'2026-11-26T0%d:00:00Z',type:'food',status:'delivered',doneAt:'2026-11-26T0%d:40:00Z',total:%d,items:[{name:'Tofu Salad',qty:2},{name:'Beef Soup',qty:1},{name:'Fried Rice',qty:3},{name:'Mineral Water',qty:6},{name:'Chocolate Cake',qty:1}]}" % (i, i, i, 100000 + i) for i in range(1, 8)) + "],requests:[]};"
    pg = new(API3, init=many, at=jk_utc(12, 0)); pg.evaluate("show('rs')"); pg.evaluate("document.querySelector('[data-myo]').click()"); pg.wait_for_timeout(250)
    rows = pg.evaluate("[...document.querySelectorAll('#myb .li')].map(e=>e.innerText)")
    check("M8 seven orders: only the five latest are shown, newest first, and they fit the dialog without scrolling", len(rows) == 5 and rows[0].startswith("O7") and rows[4].startswith("O3") and pg.evaluate("(()=>{const b=document.getElementById('box');return b.scrollHeight<=b.clientHeight+1})()"), (len(rows), pg.evaluate("[document.getElementById('box').scrollHeight,document.getElementById('box').clientHeight]")))
    check("M8 ...five items on one order are summarised as the first three and a count, on one line", "2x Tofu Salad, 1x Beef Soup, 3x Fried Rice +2" in rows[0] and pg.evaluate("[...document.querySelectorAll('#myb .li')].every(e=>e.getBoundingClientRect().height<90)"), rows[0])
    check("M8 ...each delivered order not rated yet has a Rate button under 'Delivered', and the list still fits", pg.evaluate("[...document.querySelectorAll('#myb .li')].map(e=>e.querySelector('.st [data-myr]')?e.querySelector('.st [data-myr]').dataset.myr:'')") == ["o7", "o6", "o5", "o4", "o3"] and pg.evaluate("(()=>{const b=document.getElementById('box');return b.scrollHeight<=b.clientHeight+1})()"))
    pg.close()
    pg = new(API3, init=MY, at=jk_utc(9, 0))
    pg.evaluate("S.track['oold']='preparing';S.track['onew']='preparing';window.__my={orders:[{id:'oold',at:'2026-11-25T22:00:00Z',type:'food',status:'preparing',total:1,items:[]},{id:'onew',at:'2026-11-26T00:00:00Z',type:'food',status:'preparing',total:1,items:[]}],requests:[]};myLoad()"); pg.wait_for_timeout(100)
    check("M9 an order more than three hours old (4 h) is no longer followed, one of two hours still is", pg.evaluate("S.track['oold']") is None and pg.evaluate("S.track['onew']") == "preparing" and pg.evaluate("myActive()") is True, pg.evaluate("S.track"))
    pg.evaluate("delete S.track['onew'];myLoad()"); pg.evaluate("window.__my={orders:[{id:'oold',at:'2026-11-25T22:00:00Z',type:'food',status:'preparing',total:1,items:[]}],requests:[]};S.track={};myLoad()"); pg.wait_for_timeout(100)
    check("M9 ...so with only the old one left the poll has nothing to follow (no endless polling)", pg.evaluate("myActive()") is False, pg.evaluate("S.track"))
    pg.close()
    pg = api_order()
    pg.evaluate("document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    check("M10 after an order the server accepted, the confirmation offers Track my order, which opens My orders", pg.evaluate("S.modal") == "ok" and "Track my order" in pg.inner_text("#box"), pg.inner_text("#box"))
    pg.evaluate("document.querySelector('#box [data-myo]').click()"); pg.wait_for_timeout(250)
    check("M10 ...", pg.evaluate("S.modal") == "myo")
    pg.close()
    pg = api_order()
    pg.evaluate("__fail=true;document.querySelector('[data-place]').click()"); pg.wait_for_timeout(200)
    pg.evaluate("document.querySelector('[data-wadone]').click()"); pg.wait_for_timeout(100)
    check("M10 after a WhatsApp fallback there is no Track button (the server never saw the order)", pg.evaluate("S.modal") == "ok" and "Track my order" not in pg.inner_text("#box"), pg.inner_text("#box"))
    pg.close()

    pg = new(API3, init=MY)
    pg.clock.install()                      # from here the page's timers are driven by the test, so 15 seconds pass instantly
    pg.evaluate("show('rs')"); pg.evaluate("myDlg()"); pg.wait_for_timeout(150); pg.evaluate("closeM()"); pg.evaluate("myDlg()"); pg.wait_for_timeout(150)
    gets = lambda: pg.evaluate("__fetch.filter(f=>/\\/my$/.test(f.url)).length")
    n0 = gets(); pg.clock.run_for(16000); pg.wait_for_timeout(200); n1 = gets()
    check("M11 My orders closed and opened again refreshes itself once every 15 seconds, not twice", n1 - n0 == 1 and pg.evaluate("S.modal") == "myo", (n0, n1))
    pg.evaluate("closeM()"); n2 = gets(); pg.clock.run_for(40000); pg.wait_for_timeout(200)
    check("M11 ...and stops refreshing when it is closed", gets() == n2, (n2, gets()))
    pg.close()

    # status changes arrive as short messages on any screen, once each, never for the first sight of an order.
    # Orders older than 3 hours are not followed (by design), so these tests fix the clock at 09:00 Jakarta, 45 minutes after the order below,
    # instead of depending on the real time of day they happen to run at
    pg = new(API3, at=jk_utc(9, 0))
    one = lambda st: "window.__my={orders:[{id:'o9',at:'2026-11-26T01:15:00Z',type:'food',status:'%s',total:1,items:[{name:'Tofu Salad',qty:1}]}],requests:[]};" % st
    pg.evaluate("S.track['o9']='new'"); pg.evaluate("document.getElementById('toast').textContent=''")
    pg.evaluate(one("new") + "myLoad()"); pg.wait_for_timeout(120)
    check("M6 no message while nothing has changed", pg.inner_text("#toast").strip() == "", pg.inner_text("#toast"))
    for st, want in (("preparing", "Your order is being prepared"), ("ready", "Your order is on its way"), ("delivered", "Your order has been delivered")):
        pg.evaluate("document.getElementById('toast').textContent=''"); pg.evaluate(one(st) + "myLoad()"); pg.wait_for_timeout(120)
        check("M6 status %s says '%s'" % (st, want), want in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("document.getElementById('toast').textContent=''"); pg.evaluate("myLoad()"); pg.wait_for_timeout(120)
    check("M6 ...and says it only once", pg.inner_text("#toast").strip() == "", pg.inner_text("#toast"))
    pg.evaluate("S.lang='id';document.getElementById('toast').textContent=''"); pg.evaluate("S.track['o9']='preparing'"); pg.evaluate(one("ready") + "myLoad()"); pg.wait_for_timeout(120)
    check("M6 ...in Indonesian when the guest uses Indonesian", "Pesanan Anda dalam perjalanan" in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("S.lang='en';document.getElementById('toast').textContent='';S.track['o9']='new'"); pg.evaluate(one("cancelled") + "myLoad()"); pg.wait_for_timeout(120)
    check("M6 a cancelled order tells the guest to contact us", "cancelled" in pg.inner_text("#toast") and "contact us" in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.close()

    # the kitchen promises a time when it starts the order (and can push it back): the guest sees "arriving about 09:20"
    pg = new(API3, at=jk_utc(9, 0))
    dueo = lambda st, due: "window.__my={orders:[{id:'o9',at:'2026-11-26T01:15:00Z',type:'food',status:'%s',due:%s,total:1,items:[{name:'Tofu Salad',qty:1}]}],requests:[]};" % (st, "'%s'" % due if due else "null")
    clear = "document.getElementById('toast').textContent=''"
    pg.evaluate("S.track['o9']='new'"); pg.evaluate(clear); pg.evaluate(dueo("preparing", "2026-11-26T02:20:00Z") + "myLoad()"); pg.wait_for_timeout(120)
    check("M12 the kitchen started with a promised time: the message gives it in hotel time", "Your order is being prepared. Arriving about 09:20." in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.wait_for_timeout(3200)
    check("M12 ...and stays long enough to read (still shown after 3 seconds)", pg.evaluate("getComputedStyle(document.getElementById('toast')).display") != "none")
    pg.evaluate(clear); pg.evaluate(dueo("preparing", "2026-11-26T02:30:00Z") + "myLoad()"); pg.wait_for_timeout(120)
    check("M12 the kitchen pushed the time back: the guest is told, with the new time", "Your order will take a little longer. Arriving about 09:30." in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate(clear); pg.evaluate("myLoad()"); pg.wait_for_timeout(120)
    check("M12 ...once", pg.inner_text("#toast").strip() == "", pg.inner_text("#toast"))
    pg.evaluate("myDlg()"); pg.wait_for_timeout(250)
    txt = pg.inner_text("#myb")
    check("M12 My orders shows the promised time under the status", "Being prepared" in txt and "Arriving about 09:30" in txt, txt)
    pg.evaluate("closeM();S.lang='id'"); pg.evaluate("myDlg()"); pg.wait_for_timeout(250)
    check("M12 ...in Indonesian", "Tiba sekitar pukul 09:30" in pg.inner_text("#myb"), pg.inner_text("#myb"))
    pg.evaluate("closeM();S.lang='id'"); pg.evaluate(clear); pg.evaluate(dueo("preparing", "2026-11-26T02:45:00Z") + "myLoad()"); pg.wait_for_timeout(120)
    check("M12 ...and the later-time message is in Indonesian too", "Pesanan Anda butuh sedikit lebih lama. Tiba sekitar pukul 09:45." in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("closeM();S.lang='en'"); pg.evaluate(dueo("delivered", None)); pg.evaluate("myDlg()"); pg.wait_for_timeout(250)
    check("M12 once delivered no time is shown", "Arriving" not in pg.inner_text("#myb") and "Delivered" in pg.inner_text("#myb"), pg.inner_text("#myb"))
    pg.evaluate("closeM();S.track={};S.due={}"); pg.evaluate(clear); pg.evaluate(dueo("preparing", None) + "S.track['o9']='new';myLoad()"); pg.wait_for_timeout(120)
    check("M12 a kitchen that starts without a time: the plain message, no 'Arriving about'", "Your order is being prepared." in pg.inner_text("#toast") and "Arriving" not in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.close()
    pg = new(API3, at=jk_utc(9, 0))
    pg.evaluate("window.__my={orders:[{id:'o8',at:'2026-11-26T01:15:00Z',type:'food',status:'preparing',total:1,items:[]}],requests:[]};myLoad()"); pg.wait_for_timeout(120)
    check("M7 an order seen for the first time (for instance after a TV restart) gives no 'changed' message", pg.inner_text("#toast").strip() == "" and pg.evaluate("S.track['o8']") == "preparing", pg.inner_text("#toast"))
    pg.close()
    # the order taker (/staff/orders) confirms an order with a waiting time, or declines it with a reason: the TV shows both
    pg = new(API3, at=jk_utc(9, 0))
    due = lambda st, d: "window.__my={orders:[{id:'o7',at:'2026-11-26T01:15:00Z',type:'food',status:'%s',total:1,%sitems:[{name:'Tofu Salad',qty:1}]}],requests:[]};" % (st, d)
    pg.evaluate("S.track['o7']='new';document.getElementById('toast').textContent=''"); pg.evaluate(due("new", "due:'2026-11-26T02:10:00Z',") + "myLoad()"); pg.wait_for_timeout(120)
    check("M13 confirmed by the order taker: the TV says so with the arrival time in hotel time (09:10)", "Your order is confirmed. Arriving about 09:10." in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("document.getElementById('toast').textContent=''"); pg.evaluate("myLoad()"); pg.wait_for_timeout(120)
    check("M13 ...only once", pg.inner_text("#toast").strip() == "", pg.inner_text("#toast"))
    pg.evaluate("document.getElementById('toast').textContent=''"); pg.evaluate(due("new", "due:'2026-11-26T02:25:00Z',") + "myLoad()"); pg.wait_for_timeout(120)
    check("M13 a later time is announced again (09:25), as taking a little longer", "Your order will take a little longer. Arriving about 09:25." in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("document.getElementById('toast').textContent=''"); pg.evaluate(due("preparing", "due:'2026-11-26T02:25:00Z',") + "myLoad()"); pg.wait_for_timeout(120)
    check("M13 the kitchen starting it still says 'being prepared' (the time was already given)", "Your order is being prepared" in pg.inner_text("#toast") and "Arriving" not in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("myDlg()"); pg.wait_for_timeout(200)
    txt = pg.inner_text("#box")
    check("M13 My orders shows the arrival time under the status, and the dishes", "Arriving about 09:25" in txt and "1x Tofu Salad" in txt and "around" not in txt, txt)
    pg.evaluate("closeM();S.track['o7']='preparing';document.getElementById('toast').textContent=''"); pg.evaluate(due("cancelled", "reason:'An item is sold out',") + "myLoad()"); pg.wait_for_timeout(120)
    check("M13 declined with a reason: the TV says why instead of the general 'please contact us'", "Your order was cancelled: An item is sold out" in pg.inner_text("#toast") and "contact us" not in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.evaluate("myDlg()"); pg.wait_for_timeout(200)
    txt = pg.inner_text("#box")
    check("M13 ...and My orders shows the reason, with no arrival time any more", "An item is sold out · 1x Tofu Salad" in txt and "Cancelled" in txt and "Arriving" not in txt, txt)
    pg.evaluate("closeM();S.lang='id';S.track['o7']='new';S.due['o7']='';document.getElementById('toast').textContent=''"); pg.evaluate(due("new", "due:'2026-11-26T02:10:00Z',") + "myLoad()"); pg.wait_for_timeout(120)
    t1 = pg.inner_text("#toast")
    pg.evaluate("S.track['o7']='new';document.getElementById('toast').textContent=''"); pg.evaluate(due("cancelled", "reason:'We could not reach you',") + "myLoad()"); pg.wait_for_timeout(120)
    t2 = pg.inner_text("#toast")
    pg.evaluate("myDlg()"); pg.wait_for_timeout(200)
    check("M13 ...in Indonesian: the confirmation, the reason and My orders", "Pesanan Anda sudah dikonfirmasi. Tiba sekitar pukul 09:10" in t1 and "Pesanan Anda dibatalkan: Kami tidak dapat menghubungi Anda" in t2
          and "Kami tidak dapat menghubungi Anda · 1x Salad Tahu" in pg.inner_text("#box"), (t1, t2, pg.inner_text("#box")))
    pg.close()

    # ============ 720p geometry for the new screens ============
    print("\n=== 720p geometry ===")
    MINTEXT = """() => { let min=1e9, who='';const dpr=devicePixelRatio;const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
     while(w.nextNode()){const n=w.currentNode;if(!n.nodeValue.trim())continue;const el=n.parentElement;if(!el||el.closest('script,style,defs'))continue;if(!el.offsetParent)continue;
      const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;const fs=parseFloat(getComputedStyle(el).fontSize)*dpr;if(fs<min){min=fs;who=n.nodeValue.trim().slice(0,24)}}return [min,who]}"""
    OVERFLOW_JS = """()=>{const vw=innerWidth,vh=innerHeight,bad=[];for(const el of document.querySelectorAll('body *')){if(el.closest('defs,svg,.row,#ss'))continue;if(!el.offsetParent)continue;const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;
      if(r.right>vw+1||r.bottom>vh+1||r.left<-1||r.top<-1)bad.push('off-screen '+(el.className||el.tagName));
      if(el.matches('button,.chip,.tile,.btn')&&!el.matches('.d')&&el.scrollWidth>el.clientWidth+1)bad.push('clipped x '+el.textContent.trim().slice(0,20));
      if(el.matches('.box')&&el.scrollHeight>el.clientHeight+1)bad.push('dialog taller than screen')}return bad}"""
    for label, (w, h, dpr) in (("1366x768", (1366, 768, 1.0)), ("1024x576@1.334", (1024, 576, 1.334))):
        pg = new(w=w, h=h, dpr=dpr)
        for name, js in (("home-dnd", "setDND(true,true)"), ("order", "S.cart={'Tofu Salad':2,'Beef Soup':1};ord()"), ("transfer", "transferDlg()"), ("rate", "rateDlg()"), ("confirm", "confirmDlg('Order received',{id:'o1'},[['Estimated delivery',C.eta]],'Our team has received your order.')"), ("settings", "A.set()"), ("settings-id", "S.lang='id';A.set()"), ("info-emergency", "S.lang='en';S.tab=2;show('in')"), ("info-discover", "S.tab=4;show('in')"), ("rooms-kitchen-closed", "C.kitchen={open:'00:00',close:'00:00'};show('rs')")):
            pg.evaluate(RESET); pg.evaluate(js); pg.wait_for_timeout(80)
            mn = pg.evaluate(MINTEXT)
            bad = pg.evaluate("""()=>{const vw=innerWidth,vh=innerHeight,bad=[];for(const el of document.querySelectorAll('body *')){if(el.closest('defs,svg,.row,#ss'))continue;if(!el.offsetParent)continue;const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;
              if(r.right>vw+1||r.bottom>vh+1||r.left<-1||r.top<-1)bad.push('off-screen '+(el.className||el.tagName));
              if(el.matches('button,.chip,.tile,.btn')&&!el.matches('.d')&&el.scrollWidth>el.clientWidth+1)bad.push('clipped x '+el.textContent.trim().slice(0,20));
              if(el.matches('.box')&&el.scrollHeight>el.clientHeight+1)bad.push('dialog taller than screen')}return bad}""")
            check(f"{label} [{name}] text >= 16 device px and nothing clipped or off-screen", mn[0] >= 15.95 and not bad, (round(mn[0], 1), mn[1], bad[:3]))
            pg.screenshot(path=f"{shots}/star_{label.split('@')[0]}_{name}.png")
        check(f"{label} no page errors", not pg.errs, pg.errs)
        pg.close()

    # the same checks in server mode: header with both chips and a big cart, the wake-up dialog, My orders with long rows, the confirmation with Track
    print("\n=== 720p geometry, server mode ===")
    BIG = "{'Tofu Salad':3,'Beef Soup':2,'Fried Rice':4,'Mineral Water':6,'Chocolate Cake':2,'Nasi Goreng Special':1,'Iced Tea':5,'Club Sandwich':2,'Fruit Platter':1,'Gado-Gado':2,'Chicken Satay':3,'Spring Rolls':2}"
    LONG = "window.__my={orders:[" + ",".join("{id:'o%d',at:'2026-11-26T0%d:00:00Z',type:'food',status:'preparing',total:1234567,items:[{name:'Nasi Goreng Special Seafood',qty:12},{name:'Beef Soup',qty:1},{name:'Fried Rice',qty:3},{name:'Mineral Water',qty:6}]}" % (i, i) for i in range(1, 5)) + ",{id:'t9',at:'2026-11-26T05:00:00Z',type:'transfer',status:'ready',total:350000,dest:'Yogyakarta International Airport (YIA)',date:'2026-11-27',time:'06:30',pax:4}],requests:[{id:'r8',at:'2026-11-26T06:00:00Z',title:'Wake-up call',text:'06:30 · tomorrow, Fri 27 Nov',status:'doing'}]};"
    GEO = (("rs-header", "S.cart=%s;show('rs')" % BIG), ("wake", "wakeDlg()"), ("my-orders", "myDlg()"),
           ("track-confirm", "S.track['o1']='new';confirmDlg('Order received',{id:'o1'},[['Estimated delivery',C.eta]],'Our team has received your order.')"))
    for label, (w, h, dpr) in (("1366x768", (1366, 768, 1.0)), ("1024x576@1.334", (1024, 576, 1.334))):
        for lang in ("en", "id"):
            pg = new(API3, w=w, h=h, dpr=dpr, init=LONG, at=jk_utc(12, 0))
            pg.evaluate("S.lang='%s';applyLang()" % lang)
            for name, js in GEO:
                pg.evaluate(RESET); pg.evaluate(js); pg.wait_for_timeout(250)
                mn = pg.evaluate(MINTEXT)
                bad = pg.evaluate(OVERFLOW_JS)
                check(f"{label} {lang} [{name}] text >= 16 device px and nothing clipped, off-screen or scrolling", mn[0] >= 15.95 and not bad, (round(mn[0], 1), mn[1], bad[:3]))
                pg.screenshot(path=f"{shots}/star_api_{label.split('@')[0]}_{lang}_{name}.png")
            check(f"{label} {lang} no page errors", not pg.errs, pg.errs)
            pg.close()
    b.close()

print("\n%d/%d checks passed" % (sum(res), len(res)))
sys.exit(0 if all(res) else 1)
