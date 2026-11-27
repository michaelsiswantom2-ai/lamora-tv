"""WhatsApp order channel tests (no server configured). Usage: verify_wa.py <built index.html> <shots dir>"""
import os, sys, urllib.parse
import cv2, numpy as np
from playwright.sync_api import sync_playwright
page = "file://" + os.path.abspath(sys.argv[1]); shots = sys.argv[2]; os.makedirs(shots, exist_ok=True)
Q = "?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr."
SPY = "window.__fetch=[];const _f=window.fetch;window.fetch=function(){__fetch.push([...arguments]);return Promise.reject(new Error('no network'))};"
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)) if x != "" else ""))
def decode(path):
    img = cv2.imdecode(np.frombuffer(open(path, "rb").read(), np.uint8), cv2.IMREAD_COLOR)
    t, _, _ = cv2.QRCodeDetector().detectAndDecode(img)
    if not t:   # the older detector struggles with dense codes; the Aruco-based one reads them
        t, _, _ = cv2.QRCodeDetectorAruco().detectAndDecode(img)
    return t
with sync_playwright() as p:
    b = p.chromium.launch()
    for label, vp, dpr in (("1366x768", (1366, 768), 1.0), ("1024x576", (1024, 576), 1.334)):
        print(f"\n=== {label} ===")
        ctx = b.new_context(viewport={"width": vp[0], "height": vp[1]}, device_scale_factor=dpr)
        ctx.add_init_script(SPY); pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(page + Q); pg.wait_for_timeout(300); pg.evaluate("C.kitchen=null")
        pg.evaluate("S.cart={'Tofu Salad':2,'Beef Soup':1};ord()"); pg.wait_for_timeout(60)
        check("button says 'Order on WhatsApp · Cash'", pg.evaluate("document.querySelector('[data-place]').textContent") == "Order on WhatsApp · Cash")
        pg.evaluate("document.querySelector('[data-place]').focus()"); pg.keyboard.press("Enter"); pg.wait_for_timeout(100)
        check("WhatsApp dialog opens, nothing sent over the network", pg.evaluate("S.modal") == "w2" and pg.evaluate("__fetch.length") == 0)
        check("cart is kept until the guest confirms", pg.evaluate("cnt()") == 3)
        pg.screenshot(path=f"{shots}/wa_{label}.png")
        url = decode(f"{shots}/wa_{label}.png")
        u = urllib.parse.urlparse(url); txt = urllib.parse.parse_qs(u.query).get("text", [""])[0]
        check("QR decodes to a wa.me link for the configured number", url.startswith("https://wa.me/6281200000000?text="), url[:50])
        for want in ("Room service, Room 0516 (Michael Siswanto)", "2x Tofu Salad", "1x Beef Soup", "Total Rp200.860 (incl. service & tax)", "Pay: Cash on delivery", "Ref O"):
            check(f"message contains '{want}'", want in txt, repr(txt) if want not in txt else "")
        check("dialog text >= 16 device px", pg.evaluate("""()=>{let m=1e9;document.querySelectorAll('#box *').forEach(e=>{if(e.children.length||!e.textContent.trim())return;m=Math.min(m,parseFloat(getComputedStyle(e).fontSize)*devicePixelRatio)});return m}""") >= 15.95)
        check("nothing overflows the dialog", pg.evaluate("(()=>{const b=document.getElementById('box');return b.scrollHeight<=b.clientHeight+1})()"))
        check("focus starts on 'Back to my order'", pg.evaluate("document.activeElement.hasAttribute('data-waback')"))
        pg.keyboard.press("Enter"); pg.wait_for_timeout(80)
        check("Back to my order reopens the order dialog with the cart intact", pg.evaluate("S.modal") == "o" and pg.evaluate("cnt()") == 3)
        # QRIS: no payment QR, staff reply with a link
        pg.evaluate("document.querySelector('[data-pay=qris]').click()")
        check("online method note explains the WhatsApp link", "payment link on WhatsApp" in pg.inner_text("#pn"), pg.inner_text("#pn"))
        pg.evaluate("document.querySelector('[data-place]').click()"); pg.wait_for_timeout(100)
        pg.screenshot(path=f"{shots}/wa_qris_{label}.png"); txt2 = urllib.parse.parse_qs(urllib.parse.urlparse(decode(f"{shots}/wa_qris_{label}.png")).query).get("text", [""])[0]
        check("QRIS message asks staff for the payment link", "Pay: QRIS (please send the payment link)" in txt2, repr(txt2))
        # same cart -> same reference
        ref1 = txt2.split("Ref ")[-1]; pg.evaluate("closeM()"); pg.evaluate("ord()"); pg.evaluate("document.querySelector('[data-place]').click()"); pg.wait_for_timeout(80)
        pg.screenshot(path=f"{shots}/wa_ref_{label}.png"); t3 = urllib.parse.parse_qs(urllib.parse.urlparse(decode(f"{shots}/wa_ref_{label}.png")).query).get("text", [""])[0]
        check("reopening for the same cart keeps the same reference", t3.split("Ref ")[-1] == ref1, (ref1, t3.split("Ref ")[-1]))
        pg.keyboard.press("ArrowRight"); pg.keyboard.press("Enter"); pg.wait_for_timeout(100)
        check("'I've sent it' clears the cart and shows the confirmation with the reference", pg.evaluate("cnt()") == 0 and pg.evaluate("S.modal") == "ok" and "Reception will reply on WhatsApp" in pg.inner_text("#box") and ref1.strip() in pg.inner_text("#box").upper(), pg.evaluate("S.modal"))
        pg.evaluate("closeM()")
        # big order still scans
        pg.evaluate("S.cart=Object.fromEntries(C.food.map(f=>[f[1],12]));S.oid=0;ord();document.querySelector('[data-place]').click()"); pg.wait_for_timeout(100)
        pg.screenshot(path=f"{shots}/wa_big_{label}.png"); t4 = decode(f"{shots}/wa_big_{label}.png")
        check("a full 8-item order still produces a scannable QR", t4.startswith("https://wa.me/6281200000000?text=") and "12x Cheesecake" in urllib.parse.unquote(t4), len(t4))
        pg.evaluate("closeM();S.cart={};")
        # separate kitchen number
        pg.evaluate("C.hotel.orderWa='+62 857-1111-2222';S.cart={'Fries':1};S.oid=0;ord();document.querySelector('[data-place]').click()"); pg.wait_for_timeout(100)
        pg.screenshot(path=f"{shots}/wa_kitchen_{label}.png")
        check("a separate kitchen number is used when set", decode(f"{shots}/wa_kitchen_{label}.png").startswith("https://wa.me/6285711112222?text="))
        check("no page errors", not errs, errs); ctx.close()
    # with a server configured, WhatsApp mode is off
    ctx = b.new_context(viewport={"width": 1366, "height": 768}); ctx.add_init_script("window.Android={cfg(k){return k==='api'?'https://x.example/api':k==='menu'?'page':''},isStaff(){return false}}")
    pg = ctx.new_page(); pg.goto(page + Q); pg.evaluate("S.cart={'Fries':1};ord()")
    check("with a server configured the button stays 'Place order · Cash'", pg.evaluate("document.querySelector('[data-place]').textContent") == "Place order · Cash"); ctx.close()
    b.close()
print("\n%d/%d checks passed" % (sum(res), len(res))); sys.exit(0 if all(res) else 1)
