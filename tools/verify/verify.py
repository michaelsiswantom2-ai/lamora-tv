"""Verify the built TV page. Usage: verify.py <built index.html> <screenshot dir>
Geometries: 1366x768 @1.0, 1024x576 @1.334 (what Android reports for a 1366x768 tvdpi panel) and 960x540 @2 (what the WebView gets on
1080p and 720p Android TVs; seen on the Android TV 11 and 14 emulators).
Software-rendered Chromium: layout, input and decoding are real; GPU speed is not measured."""
import json, os, re, sys
from collections import deque
from playwright.sync_api import sync_playwright

page_path, shots = os.path.abspath(sys.argv[1]), sys.argv[2]
os.makedirs(shots, exist_ok=True)
BASE = "file://" + page_path
Q = "?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr."
MOCK = """
window.__calls=[]; window.__staff=true;
window.Android={
 launch(p){__calls.push(['launch',p]);return p==='com.netflix.ninja'},
 inputs(){return JSON.stringify([{id:'in/HW1',label:'HDMI 1'},{id:'in/HW2',label:'HDMI 2'}])},
 openInput(i){__calls.push(['openInput',i]);return true},
 openSystem(k){__calls.push(['openSystem',k]);return true},
 isStaff(){return window.__staff},
 setDnd(v){__calls.push(['setDnd',v])},
 cfg(k){return k==='api'?'https://hotel.example/api':k==='token'?'T0KEN':k==='menu'?'page':''}
};
window.__fetch=[]; window.__payst='pending'; window.__fail=false;
window.fetch=function(u,o){o=o||{};__fetch.push({url:u,method:o.method||'GET',headers:o.headers||{},body:o.body?JSON.parse(o.body):null});
 if(__fail)return Promise.reject(new Error('offline'));
 const ok=b=>Promise.resolve({ok:true,json:()=>Promise.resolve(b)});
 if((o.method||'GET')==='POST'){const b=JSON.parse(o.body);return ok(b.online?{id:b.id,pay:{value:'00020101021226QRIS-TEST-'+b.id}}:{id:b.id})}
 return ok({payment:__payst})};"""
res = []
def check(name, ok, extra=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + name + (("  — " + str(extra)) if extra != "" else ""))
def warn(name, extra): print("WARN  " + name + "  — " + str(extra))

STATES = {
 "home": "show('home')",
 "room-service": "show('rs')",
 "requests": "show('rq')",
 "hotel-info": "show('in')",
 "wifi": "A.wifi()",
 "whatsapp": "A.wa()",
 "notifications": "A.notif()",
 "settings": "A.set()",
 "android-tv": "A.sys()",
 "dnd-slider": "A.dnd()",
 "dnd-on": "setDND(true)",
 "order": "S.cart={'Tofu Salad':2,'Beef Soup':1};ord()",
 "transfer": "transferDlg()",
 "wake-up": "wakeDlg()",
 "rate": "rateDlg()",
 "rate-order": "ordRateDlg({id:'o1abc',at:new Date().toISOString(),items:[{qty:2,name:'Tofu Salad'},{qty:1,name:'Beef Soup'},{qty:1,name:'Fries'},{qty:2,name:'Iced Tea'}]},1)",
 "rate-why-order": "whyDlg('o',()=>{});document.querySelector('[data-why=cold]').click();document.querySelector('#whyn').value='The soup was cold and the fries were soft'",
 "rate-why-stay": "whyDlg('s',()=>{})",
 "payment-qr": "payDlg({id:'o1abc',payment:'qris',total:131000},'00020101021226QRIS-TEST-o1abc')",
}
RESET = "if(S.modal)closeM();S.cart={};S.nq={};S.tr=null;S.rqAt={};S.busy=0;S.oid=0;S.pay=C.pay[0][0];setDND(false,true);show('home')"

MINTEXT = """() => { const dpr=devicePixelRatio; let min=1e9, who='';
 const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
 while(w.nextNode()){const n=w.currentNode; if(!n.nodeValue.trim())continue; const el=n.parentElement;
  if(!el||el.closest('script,style,defs'))continue; if(!el.offsetParent)continue;
  const r=el.getBoundingClientRect(); if(!r.width||!r.height)continue;
  const fs=parseFloat(getComputedStyle(el).fontSize)*dpr; if(fs<min){min=fs;who=(el.className||el.tagName)+' "'+n.nodeValue.trim().slice(0,24)+'"'}}
 return [Math.round(min*10)/10, who]}"""
OVERFLOW = """() => { const vw=innerWidth, vh=innerHeight, bad=[];
 for(const el of document.querySelectorAll('body *')){ if(el.closest('defs,svg,.row,#ss')) continue; if(!el.offsetParent) continue;
  const r=el.getBoundingClientRect(); if(!r.width||!r.height) continue;
  if(r.right>vw+1||r.bottom>vh+1||r.left<-1||r.top<-1) bad.push('off-screen '+(el.className||el.tagName)+' '+Math.round(r.right)+','+Math.round(r.bottom));
  if(el.matches('button,.chip,.tile,.btn')&&!el.matches('.d')&&(el.scrollWidth>el.clientWidth+1)) bad.push('clipped x '+(el.className||el.tagName)+' "'+el.textContent.trim().slice(0,20)+'"');
  if(el.matches('.chips')&&el.scrollWidth>el.clientWidth+1) bad.push('chips overflow '+el.scrollWidth+'>'+el.clientWidth);
  if(el.matches('.box')&&el.scrollHeight>el.clientHeight+1) bad.push('dialog taller than screen');
 } return bad}"""
CLIPPED_P = "() => [...document.querySelectorAll('.card p,.big p')].filter(p=>p.offsetParent&&p.scrollHeight>p.clientHeight+1).map(p=>p.previousElementSibling.textContent)"

try:
    import cv2, numpy as np
except Exception:
    cv2 = None

with sync_playwright() as p:
    b = p.chromium.launch()

    # ---------- A. 720p geometry -------------------------------------------------
    for label, vp, dpr in (("1366x768", (1366, 768), 1.0), ("1024x576@1.334", (1024, 576), 1.334), ("960x540@2", (960, 540), 2.0)):
        print(f"\n=== {label} ===")
        ctx = b.new_context(viewport={"width": vp[0], "height": vp[1]}, device_scale_factor=dpr)
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        pg.goto(BASE + Q); pg.wait_for_timeout(500); pg.evaluate("C.kitchen=null")
        tvbox = pg.evaluate("(()=>{const r=document.querySelector('.tv').getBoundingClientRect();return [Math.round(r.width),Math.round(r.height)]})()")
        check(f"{label}: .tv fills the viewport", tvbox == list(vp), tvbox)
        worst = (1e9, "")
        for name, js in STATES.items():
            pg.evaluate(js); pg.wait_for_timeout(120)
            mn = pg.evaluate(MINTEXT)
            if mn[0] < worst[0]: worst = (mn[0], name + ": " + mn[1])
            bad = pg.evaluate(OVERFLOW)
            check(f"{label}: [{name}] nothing off-screen / clipped", not bad, bad[:3])
            cl = pg.evaluate(CLIPPED_P)
            if cl: warn(f"{label}: [{name}] description text cut off on cards", cl)
            pg.screenshot(path=f"{shots}/{label.split('@')[0]}_{name}.png")
            if name in ("wifi", "whatsapp") and cv2 is not None:
                img = cv2.imdecode(np.frombuffer(open(f"{shots}/{label.split('@')[0]}_{name}.png", "rb").read(), np.uint8), cv2.IMREAD_COLOR)
                txt, _, _ = cv2.QRCodeDetector().detectAndDecode(img)
                want = "WIFI:T:nopass;S:Lamora Sagan Yogyakarta;;" if name == "wifi" else "https://wa.me/6281200000000?text=Hello%2C%20I'm%20in%20room%200516"
                check(f"{label}: [{name}] QR decodes from the screenshot", txt == want, txt or "no QR found")
            pg.evaluate(RESET)
        check(f"{label}: smallest visible text >= 16 device px", worst[0] >= 15.95, f"{worst[0]} px ({worst[1]})")
        pg.focus("#dock [data-go=rs]")
        lab = pg.evaluate("parseFloat(getComputedStyle(document.querySelector('#dock [data-go=rs]'),'::after').fontSize)*devicePixelRatio")
        check(f"{label}: dock focus label >= 16 device px", lab >= 15.95, round(lab, 1))
        check(f"{label}: no page or console errors", not errs, errs)
        ctx.close()
    if cv2 is None: warn("QR decode skipped", "opencv not available")

    # ---------- B. D-pad / remote behaviour (1366x768, mocked native bridge) -----
    print("\n=== D-pad ===")
    ctx = b.new_context(viewport={"width": 1366, "height": 768})
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    ctx.add_init_script(MOCK)
    pg.goto(BASE + Q); pg.wait_for_timeout(400); pg.evaluate("C.kitchen=null")
    ae = lambda: pg.evaluate("(()=>{const e=document.activeElement;return e.dataset?(e.dataset.go||e.dataset.app||e.dataset.add||e.dataset.req||e.dataset.cat||e.dataset.cart!==undefined&&'cart'||e.dataset.tab||e.dataset.close!==undefined&&'close'||e.id||e.className):e.tagName})()")
    check("first focus is the first visible app tile (Live TV)", pg.evaluate("document.activeElement.dataset.app")=="Live TV")

    # focus graph: every control reachable by arrows from the start, and you can always get back
    def graph(state):
        pg.evaluate(STATES[state] if state in STATES else state); pg.wait_for_timeout(80)
        pg.evaluate("(()=>{const f=document.querySelector(S.modal?'#box [data-f]':'.scr.on [data-f]')||document.querySelector('#dock [data-f]');f.focus()})()")
        g = pg.evaluate("""()=>{const L=foc(),ix=new Map(L.map((e,i)=>[e,i])),E=[];
          L.forEach((el,i)=>{const o={};for(const d of ['L','R','U','D']){el.focus();move(d);const t=document.activeElement;o[d]=(t!==el&&ix.has(t))?ix.get(t):-1}E.push(o)});
          return {n:L.length,E,start:Math.max(0,L.indexOf(document.querySelector(S.modal?'#box [data-f]':'.scr.on [data-f]')))}}""")
        n, E = g["n"], g["E"]
        def reach(s):
            seen = {s}; q = deque([s])
            while q:
                u = q.popleft()
                for v in E[u].values():
                    if v >= 0 and v not in seen: seen.add(v); q.append(v)
            return seen
        fwd = reach(g["start"]); stuck = [i for i in range(n) if not any(v >= 0 for v in E[i].values())]
        back = [i for i in range(n) if g["start"] not in reach(i)]
        pg.evaluate(RESET)
        return n, n - len(fwd), stuck, back
    for st in list(STATES) + ["S.cart={};ord()", "sysGo('input')"]:
        name = st if st in STATES else ("empty-order" if st.startswith("S.cart") else "input-list")
        n, unreachable, stuck, back = graph(st)
        # a dialog with a single button (Close) has nowhere to move focus and needs none: Back closes it
        check(f"focus graph [{name}]: {n} controls, all reachable, none stuck, can return to start", n > 0 and unreachable == 0 and (n == 1 or (not stuck and not back)), f"unreachable={unreachable} stuck={stuck} cannot-return={back}")

    # real key presses
    def press_until(cond, key, tries=14):
        for _ in range(tries):
            if pg.evaluate(cond): return True
            pg.keyboard.press(key); pg.wait_for_timeout(20)
        return pg.evaluate(cond)
    pg.evaluate(RESET); pg.evaluate("focusHome()")
    check("Down from the tiles reaches the dock", press_until("document.activeElement.closest('#dock')!==null", "ArrowDown"))
    check("Right along the dock reaches Room Service", press_until("document.activeElement.dataset.go==='rs'", "ArrowRight"))
    pg.keyboard.press("Enter"); pg.wait_for_timeout(100)
    check("OK on the dock button opens Room Service", pg.evaluate("S.scr")=="rs")
    check("Up from the dock enters the Room Service content", press_until("document.activeElement.closest('.scr.on')!==null", "ArrowUp"))
    check("Right reaches a food card", press_until("document.activeElement.dataset.add!==undefined", "ArrowRight", 20), ae())
    n0 = pg.evaluate("cnt()")
    pg.keyboard.press("Enter"); pg.wait_for_timeout(60)
    check("OK adds one item", pg.evaluate("cnt()")==n0+1)
    pg.keyboard.down("Enter"); pg.keyboard.down("Enter"); pg.keyboard.down("Enter"); pg.keyboard.up("Enter"); pg.wait_for_timeout(60)
    check("holding OK (key repeat) adds only one more item", pg.evaluate("cnt()")==n0+2, pg.evaluate("cnt()")-n0)
    check("Up reaches the View order chip (not My orders: the money path comes first)", press_until("document.activeElement.dataset.cart!==undefined", "ArrowUp", 6), ae())
    check("Right from View order reaches My orders, Left comes back", press_until("document.activeElement.dataset.myo!==undefined", "ArrowRight", 2) and press_until("document.activeElement.dataset.cart!==undefined", "ArrowLeft", 2), ae())
    pg.keyboard.press("Enter"); pg.wait_for_timeout(80)
    check("OK opens the order dialog with focus inside it", pg.evaluate("S.modal==='o'&&document.activeElement.closest('#box')!==null"))
    pg.evaluate("document.querySelector('[data-place]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(120)   # Place order (focus starts on the selected payment chip)
    check("Place order clears the cart and shows the confirmation (reference + ETA)", pg.evaluate("cnt()")==0 and pg.evaluate("S.modal")=="ok" and "Estimated delivery" in pg.inner_text("#box") and "30–40" in pg.inner_text("#box"), pg.evaluate("S.modal"))
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))"); pg.wait_for_timeout(80)
    check("Back closes the confirmation and focus stays on a control", pg.evaluate("!S.modal&&document.activeElement.dataset&&document.activeElement.hasAttribute('data-f')"), ae())
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))"); pg.wait_for_timeout(80)
    check("Back (as the TV app sends it) returns to Home", pg.evaluate("S.scr")=="home")

    # ---- payment methods -------------------------------------------------------
    pg.evaluate(RESET); pg.evaluate("__fetch.length=0;S.cart={'Tofu Salad':2,'Beef Soup':1};ord()"); pg.wait_for_timeout(80)
    chips = pg.evaluate("[...document.querySelectorAll('#box [data-pay]')].map(b=>[b.dataset.pay,b.textContent,b.classList.contains('on')])")
    check("order dialog offers Cash, Credit card, Debit card, Charge to room, QRIS, OVO, ShopeePay, GoPay, DANA", [c[1] for c in chips]==["Cash","Credit card","Debit card","Charge to room","QRIS","OVO","ShopeePay","GoPay","DANA"], [c[1] for c in chips])
    check("Cash is preselected and has focus", pg.evaluate("document.activeElement.dataset.pay")=="cash" and chips[0][2])
    pg.keyboard.press("ArrowDown"); pg.wait_for_timeout(40)
    check("Down moves from the 'pay at room' row to the 'pay online' row", pg.evaluate("['qris','ovo','shopeepay','gopay','dana'].includes(document.activeElement.dataset.pay)"), ae())
    check("Left/Right reaches QRIS", press_until("document.activeElement.dataset.pay==='qris'", "ArrowLeft", 6))
    pg.keyboard.press("Enter"); pg.wait_for_timeout(60)
    check("OK selects QRIS: one chip highlighted, button and note updated, focus stays", pg.evaluate("document.querySelectorAll('#box [data-pay].on').length")==1 and pg.evaluate("document.querySelector('[data-place]').textContent")=="Place order · QRIS" and "QR code" in pg.inner_text("#pn") and pg.evaluate("document.activeElement.dataset.pay")=="qris")
    check("Down from the chips reaches Place order", press_until("document.activeElement.hasAttribute('data-place')", "ArrowDown", 4))
    pg.keyboard.press("Enter"); pg.wait_for_timeout(150)
    post = pg.evaluate("__fetch.filter(f=>f.method==='POST')")
    check("order is POSTed once to {api}/orders", len(post)==1 and post[0]["url"]=="https://hotel.example/api/orders", [f["url"] for f in post])
    body = post[0]["body"] if post else {}
    check("payload: room, items, subtotal, service+tax, total, payment=qris, online", body.get("room")=="0516" and body.get("sub")==166000 and body.get("total")==200860 and [c["amount"] for c in body.get("charges",[])]==[16600,18260] and body.get("payment")=="qris" and body.get("online") is True and len(body.get("items",[]))==2, body)
    check("request carries the TV token and an idempotency key", post and post[0]["headers"].get("Authorization")=="Bearer T0KEN" and bool(post[0]["headers"].get("Idempotency-Key")))
    check("payment dialog opens, cart cleared", pg.evaluate("S.modal")=="p" and pg.evaluate("cnt()")==0)
    pg.screenshot(path=f"{shots}/pay_qris_dialog.png")
    if cv2 is not None:
        img = cv2.imdecode(np.frombuffer(open(f"{shots}/pay_qris_dialog.png","rb").read(), np.uint8), cv2.IMREAD_COLOR)
        txt,_,_ = cv2.QRCodeDetector().detectAndDecode(img)
        check("QR on the payment dialog decodes to the server's payment string", txt.startswith("00020101021226QRIS-TEST-"), txt)
    check("status line says waiting", "Waiting for payment" in pg.inner_text("#ps"), pg.inner_text("#ps"))
    pg.evaluate("__payst='paid'"); pg.wait_for_timeout(5600)
    check("polling shows 'Payment received' once the server reports paid", "Payment received" in pg.inner_text("#ps"), pg.inner_text("#ps"))
    n_polls = pg.evaluate("__fetch.filter(f=>f.method==='GET').length"); pg.wait_for_timeout(5600)
    check("polling stops after payment", pg.evaluate("__fetch.filter(f=>f.method==='GET').length")==n_polls)
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))"); pg.wait_for_timeout(60)
    check("Back closes the payment dialog and returns focus to the screen", pg.evaluate("S.modal")==None and pg.evaluate("document.activeElement.hasAttribute('data-f')"))
    # cash: no payment dialog
    pg.evaluate(RESET); pg.evaluate("__fetch.length=0;S.cart={'Fries':1};ord()"); pg.wait_for_timeout(60)
    pg.keyboard.press("ArrowRight"); pg.keyboard.press("ArrowRight"); pg.keyboard.press("Enter")   # Debit card
    check("Debit card can be chosen with the D-pad", pg.evaluate("S.pay")=="debit", pg.evaluate("S.pay"))
    pg.evaluate("document.querySelector('[data-place]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(150)
    post = pg.evaluate("__fetch.filter(f=>f.method==='POST')")
    check("debit order: payment=debit, online=false, no payment dialog", len(post)==1 and post[0]["body"]["payment"]=="debit" and post[0]["body"]["online"] is False and pg.evaluate("S.modal")=="ok")
    # failure keeps the cart; with a WhatsApp number the guest is offered it, and a retry reuses the same id
    pg.evaluate(RESET); pg.evaluate("__fetch.length=0;__fail=true;S.cart={'Fries':1};ord()"); pg.wait_for_timeout(60)
    pg.evaluate("document.querySelector('[data-place]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(200)
    st_ = pg.evaluate("({cart:cnt(),modal:S.modal,busy:S.busy,box:S.modal?document.getElementById('box').innerText.slice(0,90):''})")
    check("network failure with a WhatsApp number: the cart is kept and the order is offered on WhatsApp", st_["cart"]==1 and st_["modal"]=="w2" and st_["busy"]==0 and "not reachable" in st_["box"], st_)
    pg.evaluate("document.querySelector('[data-waback]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(80)
    check("Back to my order: the order is open again, button restored", pg.evaluate("S.modal")=="o" and pg.evaluate("document.querySelector('[data-place]').textContent")=="Place order · Cash", pg.evaluate("S.modal"))
    pg.evaluate("__fail=false"); pg.evaluate("document.querySelector('[data-place]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(150)
    ids = pg.evaluate("__fetch.filter(f=>f.method==='POST').map(f=>f.headers['Idempotency-Key'])")
    check("retry reuses the same idempotency key and succeeds", len(ids)==2 and ids[0]==ids[1] and pg.evaluate("cnt()")==0 and pg.evaluate("S.modal")=="ok", ids)
    # no WhatsApp number anywhere: the plain message and a retry
    pg.evaluate(RESET); pg.evaluate("C.hotel.wa='';C.hotel.orderWa='';__fetch.length=0;__fail=true;S.cart={'Fries':1};ord()"); pg.wait_for_timeout(60)
    pg.evaluate("document.querySelector('[data-place]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(200)
    st_ = pg.evaluate("({cart:cnt(),modal:S.modal,btn:(document.querySelector('[data-place]')||{}).textContent,toast:document.getElementById('toast').innerText})")
    check("network failure without a WhatsApp number: cart kept, dialog still open, button restored, the guest is told", st_["cart"]==1 and st_["modal"]=="o" and st_["btn"]=="Place order · Cash" and "Could not send" in st_["toast"], st_)
    pg.evaluate("__fail=false"); pg.keyboard.press("Enter"); pg.wait_for_timeout(150)
    ids = pg.evaluate("__fetch.filter(f=>f.method==='POST').map(f=>f.headers['Idempotency-Key'])")
    check("...and the retry reuses the same idempotency key and succeeds", len(ids)==2 and ids[0]==ids[1] and pg.evaluate("cnt()")==0, ids)
    pg.evaluate(RESET)

    # request service: pressing OK must not reset the row's scroll position
    pg.evaluate("show('rq')"); pg.evaluate("document.querySelector('#rq .row [data-f]').focus()")
    for _ in range(5): pg.keyboard.press("ArrowRight")
    sl0 = pg.evaluate("document.querySelector('#rq .row').scrollLeft"); pg.keyboard.press("Enter"); pg.wait_for_timeout(60)
    check("Request Service: OK keeps the row position and updates the counter", pg.evaluate("document.querySelector('#rq .row').scrollLeft")==sl0 and "1" in pg.inner_text("#pend") and sl0>0, f"scrollLeft={sl0} {pg.inner_text('#pend')}")
    pg.evaluate(RESET)

    # do-not-disturb: hold Right
    pg.evaluate("A.dnd()"); pg.wait_for_timeout(60)
    check("DND dialog focuses the slider", pg.evaluate("document.activeElement.id")=="sl")
    pg.keyboard.down("ArrowRight"); pg.wait_for_timeout(300); pg.keyboard.up("ArrowRight"); pg.wait_for_timeout(80)
    check("a short press does not activate DND", pg.evaluate("S.dnd")==False)
    pg.keyboard.down("ArrowRight"); pg.wait_for_timeout(1500); pg.keyboard.up("ArrowRight"); pg.wait_for_timeout(150)
    check("holding Right >1.2 s activates DND and tells the TV app", pg.evaluate("S.dnd")==True and ['setDnd',True] in pg.evaluate("__calls"))
    check("DND pill visible and the page told the server", pg.evaluate("!document.getElementById('dndI').hidden") and any(f["url"].endswith("/rooms/0516/dnd") and f["body"]=={"enabled":True} for f in pg.evaluate("__fetch")))
    pg.evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))")
    # DND survives the page being rebuilt (guest went to Netflix and came back)
    pg2 = ctx.new_page(); pg2.goto(BASE + Q + "&dnd=1"); pg2.wait_for_timeout(300)
    check("page reload with dnd=1 restores Do Not Disturb", pg2.evaluate("S.dnd&&!document.getElementById('dndI').hidden"))
    pg2.close()

    # app tiles, inputs, staff gating
    pg.evaluate(RESET); pg.evaluate("focusHome()")
    pg.evaluate("document.querySelector('[data-app=Netflix]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(60)
    check("OK on Netflix launches com.netflix.ninja", ['launch','com.netflix.ninja'] in pg.evaluate("__calls"))
    pg.evaluate("A.sys()"); pg.wait_for_timeout(60)
    check("staff: Android TV dialog lists the 6 system screens and Diagnostics", pg.evaluate("[...document.querySelectorAll('#box [data-sys]')].map(e=>e.dataset.sys)")==["settings","apps","input","display","network","bluetooth","diag"])
    pg.evaluate("closeM();window.__staff=false;A.sys()"); pg.wait_for_timeout(60)
    check("guest: Android TV dialog lists only Input", pg.evaluate("[...document.querySelectorAll('#box [data-sys]')].map(e=>e.dataset.sys)")==["input"])
    pg.evaluate("closeM();window.__staff=true")
    pg.evaluate("A.ss()"); pg.wait_for_timeout(50)
    check("screensaver shows, any key dismisses it", pg.evaluate("!document.getElementById('ss').hidden")); pg.keyboard.press("ArrowDown"); pg.wait_for_timeout(50)
    check("screensaver dismissed", pg.evaluate("document.getElementById('ss').hidden"))
    check("clock shows HH:MM", re.fullmatch(r"\d\d:\d\d", pg.inner_text("#clk")) is not None, pg.inner_text("#clk"))
    check("no page errors during key-driven use", not errs, errs)
    ctx.close()

    # ---------- C. what ships ---------------------------------------------------
    print("\n=== shipped file ===")
    src = open(page_path, encoding="utf-8").read()
    for pat, why in (("backdrop-filter", "blur effect"), (r"scale\(", "scale transform"), (r"animation:", "CSS animation"), (r"@keyframes", "keyframes"), ("smooth", "smooth scrolling"), (r"https?://(?!www\.w3\.org|wa\.me|www\.lamorasagan|www\.google\.com/maps)", "external URL (CDN)")):
        hits = re.findall(pat, src)
        check(f"shipped page has no {why}", not hits, hits[:3])
    b.close()

print("\n%d/%d checks passed" % (sum(res), len(res)))
sys.exit(0 if all(res) else 1)
