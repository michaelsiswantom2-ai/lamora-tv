"""The menu editor in a real browser against the real server, and the TV page reading the menu and pictures from it.
Usage: verify_menu.py <project dir> <built TV page> <shots dir>"""
import atexit, hashlib, json, os, subprocess, sys, tempfile, time, urllib.request, urllib.error
from playwright.sync_api import sync_playwright

proj, PAGE, shots = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2]), sys.argv[3]
os.makedirs(shots, exist_ok=True)
FIX = proj + "/tools/verify/fixtures"
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:240]) if x != "" else ""))

DATA = tempfile.mkdtemp(prefix="menu-ui-")
PORT = "8952"; BASE = f"http://127.0.0.1:{PORT}"
TOK = "tv-token-0516-aaaaaaaa"; FNB = "fnbpass-789012"
json.dump({"0516": hashlib.sha256(TOK.encode()).hexdigest()}, open(DATA + "/tokens.json", "w"))
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD="staffpass-123", FNB_PASSWORD=FNB, RATE_PER_MIN="1000")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(60):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)

import base64
AUTH = "Basic " + base64.b64encode(f"fnb:{FNB}".encode()).decode()
def staff(body):
    rq = urllib.request.Request(BASE + "/staff/api/menu", data=json.dumps(body).encode(), headers={"Authorization": AUTH, "Content-Type": "application/json", "X-Staff": "1"}, method="POST")
    return json.load(urllib.request.urlopen(rq, timeout=5))

TVQ = f"?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr.&api={BASE}&token={TOK}"
with sync_playwright() as p:
    b = p.chromium.launch()

    # ============ the TV before any menu exists ============
    tv = b.new_page(viewport={"width": 1366, "height": 768}); tverrs = []; tv.on("pageerror", lambda e: tverrs.append(str(e)))
    tv.goto("file://" + PAGE + TVQ); tv.wait_for_timeout(700); tv.evaluate("show('rs')"); tv.wait_for_timeout(500)
    check("M1 with the server holding no menu yet, Room Service says the menu is being updated and shows no sample dishes", tv.locator("#rs .card").count() == 0 and "Menu is being updated" in tv.inner_text("#rs"), tv.inner_text("#rs")[:100])
    tv2 = b.new_page(viewport={"width": 1366, "height": 768}); tv2.goto("file://" + PAGE + TVQ + "&menu=page"); tv2.wait_for_timeout(500); tv2.evaluate("show('rs')"); tv2.wait_for_timeout(300)
    check("M2 with menu=page (WhatsApp or test mode) the page's own list is the menu", tv2.locator("#rs .card").count() >= 10 and "Tofu Salad" in tv2.inner_text("#rs"))
    tv2.close()

    # ============ the editor, desktop ============
    ctx = b.new_context(viewport={"width": 1280, "height": 900}, http_credentials={"username": "fnb", "password": FNB}, accept_downloads=False)
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e))); pg.on("console", lambda m: m.type == "error" and errs.append(m.text))
    pg.goto(BASE + "/staff/menu"); pg.wait_for_timeout(600)
    check("E1 no menu yet: the page offers to start with the sample menu or an empty one", pg.locator("[data-start=sample]").count() == 1 and pg.locator("[data-start=empty]").count() == 1)
    pg.screenshot(path=f"{shots}/menu_empty.png")
    pg.click("[data-start=sample]"); pg.wait_for_timeout(700)
    check("E2 the sample menu appears as cards, grouped by category, with counts on the filter chips", pg.locator(".card").count() == 18 and pg.locator("h2.cat").count() == 8 and "All (18)" in pg.inner_text(".chips"), pg.locator(".card").count())
    pg.screenshot(path=f"{shots}/menu_list.png")
    pg.fill("#q", "soup"); pg.wait_for_timeout(150)
    check("E3 search finds an item as you type", pg.locator(".card").count() == 1 and "Beef Soup" in pg.inner_text(".card"))
    pg.fill("#q", "zzzz"); pg.wait_for_timeout(100)
    check("E3b nothing found says so", "No items match" in pg.inner_text("#list"))
    pg.fill("#q", ""); pg.wait_for_timeout(100)
    pg.click(".chip:has-text('Beverages')"); pg.wait_for_timeout(100)
    check("E4 a category chip filters, and up/down arrows appear only then", pg.locator(".card").count() == 4 and pg.locator("[data-mv]").count() == 8)
    first = pg.locator(".card h3").first.inner_text(); pg.locator("[data-mv][data-d='1']").first.click(); pg.wait_for_timeout(600)
    check("E4b the down arrow moves the first item below the second", pg.locator(".card h3").nth(1).inner_text() == first, pg.locator(".card h3").all_inner_texts())
    pg.click(".chip:has-text('All')"); pg.wait_for_timeout(100)

    pg.click("#l-id"); pg.wait_for_timeout(150)
    check("E5 the language switch turns the page into Bahasa Indonesia", "Tambah menu" in pg.inner_text("#b-add") and "Kategori" in pg.inner_text("#b-cats") and pg.evaluate("document.documentElement.lang") == "id")
    pg.click("#l-en"); pg.wait_for_timeout(100)

    # --- change a price ---
    pg.locator(".card", has_text="Tofu Salad").locator("[data-edit]").click(); pg.wait_for_timeout(200)
    pg.screenshot(path=f"{shots}/menu_edit.png")
    check("E6 the edit window shows the item, and a TV-style preview card", pg.input_value("#f-name") == "Tofu Salad" and "Rp 35.000" in pg.inner_text("#pv") and pg.input_value("#f-price") == "35000")
    pg.fill("#f-price", "38.000"); pg.wait_for_timeout(100)
    check("E7 typing a price shows what the guest pays with 10% service and 10% tax (38.000 x 1.21 = 45.980)", "Rp 45.980" in pg.inner_text("#f-hint") and "Rp 38.000" in pg.inner_text("#pv"), pg.inner_text("#f-hint"))
    pg.fill("#f-price", "35"); pg.wait_for_timeout(100)
    check("E8 a price that looks like a typo (35) gets a warning", "Looks very low" in pg.inner_text("#f-hint"))
    pg.fill("#f-price", "38.000"); pg.click("#b-save"); pg.wait_for_timeout(700)
    check("E9 Save closes the window, the card shows the new price and a 'Saved' message appears", pg.locator("#ov.on").count() == 0 and "Rp 38.000" in pg.inner_text(".card:has-text('Tofu Salad')") and "Saved" in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.locator(".card", has_text="Tofu Salad").locator("[data-edit]").click(); pg.fill("#f-price", ""); pg.click("#b-save"); pg.wait_for_timeout(300)
    check("E9b an empty price is not saved: a red message, the window stays", pg.locator("#ov.on").count() == 1 and "Enter a price" in pg.inner_text("#toast") and "bad" in pg.get_attribute("#toast", "class"))
    pg.click("#b-cancel"); pg.wait_for_timeout(100)

    # --- add an item with a new category and a phone photo ---
    pg.click("#b-add"); pg.wait_for_timeout(200)
    pg.fill("#f-name", "Gudeg Jogja"); pg.select_option("#f-cat", "__new"); pg.fill("#f-newcat", "Local Specials"); pg.fill("#f-price", "55000"); pg.fill("#f-desc", "Young jackfruit stew with rice and egg.")
    pg.locator("details summary").click(); pg.fill("#f-nid", "Gudeg Jogja"); pg.fill("#f-did", "Gudeg nangka muda dengan nasi dan telur.")
    pg.set_input_files("#f-file", FIX + "/phone.jpg"); pg.wait_for_timeout(700)
    painted = pg.evaluate("(()=>{const c=document.getElementById('cv'),d=c.getContext('2d').getImageData(0,0,560,280).data;let n=0;for(let i=0;i<d.length;i+=4*97)if(d[i]<250||d[i+1]<250||d[i+2]<250)n++;return n})()")
    check("E10 choosing a 4000x3000 phone photo shows the crop panel with the picture drawn in it", pg.locator("#crop:visible").count() == 1 and painted > 100, painted)
    pg.screenshot(path=f"{shots}/menu_crop.png")
    pg.fill("#c-z", "1.6"); pg.dispatch_event("#c-z", "input"); pg.fill("#c-x", "0.2"); pg.dispatch_event("#c-x", "input")
    pg.click("#b-usep"); pg.wait_for_selector('#pv img', timeout=8000); pg.wait_for_timeout(300)
    check("E11 'Use this photo' uploads it; the preview card now shows the picture and 'Photo ready' appears", pg.locator("#crop:visible").count() == 0 and pg.evaluate("document.querySelector('#pv img').naturalWidth") == 560 and "Photo ready" in pg.inner_text("#toast"), pg.inner_text("#toast"))
    pg.click("#b-save"); pg.wait_for_timeout(800)
    gcard = pg.locator(".card", has_text="Gudeg Jogja")
    check("E12 the new item shows in its new category with its photo", gcard.count() == 1 and gcard.locator("img").count() == 1 and pg.locator("h2.cat", has_text="Local Specials").count() == 1)
    src = gcard.locator("img").get_attribute("src")
    info = pg.evaluate("""async s=>{const r=await fetch(s);const b=await r.blob();const bm=await createImageBitmap(b);return {size:b.size,w:bm.width,h:bm.height,type:b.type}}""", src)
    check("E13 the stored picture is a 560x280 JPEG under 150 KB, whatever size the phone photo was", info["w"] == 560 and info["h"] == 280 and info["size"] < 150 * 1024 and info["type"] == "image/jpeg", info)
    pg.screenshot(path=f"{shots}/menu_list_photo.png")

    # --- show/hide, sold out ---
    gcard.locator("[data-show]").uncheck(); pg.wait_for_timeout(600)
    gcard = pg.locator(".card", has_text="Gudeg Jogja")
    check("E14 'Show on TV' off dims the card and tags it Hidden", "dim" in gcard.get_attribute("class") and "Hidden" in gcard.inner_text())
    gcard.locator("[data-show]").check(); pg.wait_for_timeout(500)
    pg.locator(".card", has_text="Fries").locator("[data-sold]").check(); pg.wait_for_timeout(500)
    check("E15 'Sold out' tags the card", "Sold out" in pg.locator(".card", has_text="Fries").inner_text() and pg.locator(".card", has_text="Fries").locator("[data-sold]").is_checked())
    pg.locator(".card", has_text="Fries").locator("[data-sold]").uncheck(); pg.wait_for_timeout(400)

    # --- hostile name ---
    pg.click("#b-add"); pg.fill("#f-name", "<img src=x onerror=window.__x=1>"); pg.select_option("#f-cat", "Soup"); pg.fill("#f-price", "1000"); pg.click("#b-save"); pg.wait_for_timeout(700)
    check("E16 a name with markup is shown as text and runs nothing", pg.evaluate("window.__x") is None and "<img src=x" in pg.inner_text("#list") and pg.locator("#list img[src='x']").count() == 0)
    pg.locator(".card", has_text="<img src=x").locator("[data-edit]").click(); pg.wait_for_timeout(150)
    pg.click("#b-del"); pg.wait_for_timeout(150)
    check("E17 delete needs two taps: the first changes the button to 'Tap again to delete'", "Tap again" in pg.inner_text("#b-del") and pg.locator(".card", has_text="<img src=x").count() == 1)
    pg.click("#b-del"); pg.wait_for_timeout(700)
    check("E18 the second tap deletes the item", pg.locator(".card", has_text="<img src=x").count() == 0 and pg.locator("#ov.on").count() == 0)

    # --- categories ---
    pg.click("#b-cats"); pg.wait_for_timeout(200)
    n0 = pg.locator("[data-crow]").count()
    pg.fill("#cn-new", "Temp Cat"); pg.fill("#ci-new", "Kategori Sementara"); pg.click("#b-catadd"); pg.wait_for_timeout(600)
    check("E19 the categories window lists them with their Indonesian names and adds a new one", n0 == 9 and pg.locator("[data-crow]").count() == 10 and pg.locator("[data-crow] .ci").first.input_value() == "Pembuka")
    check("E20 a category that has items cannot be deleted (button disabled); an empty one can", pg.locator("[data-catdel='Soup']").is_disabled() and not pg.locator("[data-catdel='Temp Cat']").is_disabled())
    pg.click("[data-catdel='Temp Cat']"); pg.wait_for_timeout(100); pg.click("[data-catdel='Temp Cat']"); pg.wait_for_timeout(600)
    check("E21 two taps delete the empty category", pg.locator("[data-crow]").count() == 9)
    pg.fill("[data-crow='Appetizer'] .cn", "Starters"); pg.click("#b-catsave"); pg.wait_for_timeout(800)
    check("E22 renaming a category moves its items along", pg.locator("[data-crow='Starters']").count() == 1)
    pg.click("#b-close"); pg.wait_for_timeout(200)
    check("E22b the list shows the renamed category with its items", pg.locator("h2.cat", has_text="Starters").count() == 1 and pg.locator(".card", has_text="Tofu Salad").count() == 1)

    # --- history: undo a price change ---
    pg.locator(".card", has_text="Fries").locator("[data-edit]").click(); pg.fill("#f-price", "29000"); pg.click("#b-save"); pg.wait_for_timeout(700)
    pg.click("#b-hist"); pg.wait_for_timeout(200)
    pg.screenshot(path=f"{shots}/menu_history.png")
    rows = pg.locator(".hl").all_inner_texts()
    check("E23 the history lists every change in words, newest first", len(rows) >= 10 and "Version" in rows[0] and any("price Rp 27.000 → Rp 29.000" in r for r in rows) and any("price Rp 35.000 → Rp 38.000" in r for r in rows), rows[:2])
    row = pg.locator(".hl", has_text="price Rp 27.000 → Rp 29.000"); rev = int(row.locator("b").inner_text().split()[-1])
    pg.locator(f"[data-restore='{rev - 1}']").click(); pg.wait_for_timeout(100); pg.locator(f"[data-restore='{rev - 1}']").click(); pg.wait_for_timeout(800)
    check("E24 restoring the version before it (two taps) brings the old price back and keeps everything made earlier", "Rp 27.000" in pg.inner_text(".card:has-text('Fries')") and "Rp 38.000" in pg.inner_text(".card:has-text('Tofu Salad')") and pg.locator(".card", has_text="Gudeg Jogja").count() == 1 and pg.locator("#ov.on").count() == 0)
    check("E25 no JavaScript errors on the page during all of this", not errs, errs)

    # ============ phone ============
    ph = b.new_context(viewport={"width": 390, "height": 800}, device_scale_factor=2, is_mobile=True, has_touch=True, http_credentials={"username": "fnb", "password": FNB}).new_page()
    perrs = []; ph.on("pageerror", lambda e: perrs.append(str(e)))
    ph.goto(BASE + "/staff/menu"); ph.wait_for_timeout(700)
    check("P1 on a phone the page does not scroll sideways", ph.evaluate("document.documentElement.scrollWidth") <= 391, ph.evaluate("document.documentElement.scrollWidth"))
    ph.screenshot(path=f"{shots}/menu_phone.png")
    ph.locator(".card", has_text="Gudeg Jogja").locator("[data-edit]").click(); ph.wait_for_timeout(250)
    box = ph.evaluate("(()=>{const r=document.getElementById('box').getBoundingClientRect();return [r.left,r.right]})()")
    check("P2 the edit window fits the phone screen, with the buttons big enough to tap", box[0] >= 0 and box[1] <= 391 and ph.evaluate("document.getElementById('b-save').getBoundingClientRect().height") >= 40, box)
    ph.screenshot(path=f"{shots}/menu_phone_edit.png")
    check("P3 no JavaScript errors on the phone", not perrs, perrs)

    # ============ the TV reads it ============
    staff({"op": "item", "item": {"id": next(i["id"] for i in json.load(urllib.request.urlopen(urllib.request.Request(BASE + "/staff/api/menu", headers={"Authorization": AUTH})))["menu"]["items"] if i["name"] == "Beef Soup"), "hidden": True}})
    tv.evaluate("menuLoad(1)"); tv.wait_for_timeout(900)
    names = tv.evaluate("C.food.map(f=>f[1])")
    check("T1 the TV picks the menu up from the server: items, a new category, and a hidden item left out", "Gudeg Jogja" in names and "Beef Soup" not in names and "Local Specials" in tv.evaluate("C.menu") and "Starters" in tv.evaluate("C.menu") and tv.evaluate("C.rev") > 5, names)
    tv.evaluate("S.rc='All';show('rs')"); tv.wait_for_timeout(1200)
    check("T2 Room Service shows the photo on the item's card (the picture loads) and the emoji on the others", tv.locator("#rs .card:has-text('Gudeg Jogja') img").count() == 1 and tv.evaluate("document.querySelector('#rs .card img').naturalWidth") == 560 and tv.locator("#rs .card:has-text('Tofu Salad') img").count() == 0, tv.locator("#rs .card img").count())
    check("T3 the price is the one staff typed (38.000, not the sample 35.000)", "Rp38.000" in tv.inner_text("#rs .card:has-text('Tofu Salad')"), tv.inner_text("#rs .card:has-text('Tofu Salad')")[-30:])
    tv.evaluate("S.rc='Local Specials';rs()"); tv.wait_for_timeout(200)
    tv.screenshot(path=f"{shots}/menu_tv_photo.png")
    tv.evaluate("S.lang='id';S.rc='All';rs()"); tv.wait_for_timeout(200)
    txt = tv.inner_text("#rs")
    check("T4 in Indonesian the TV uses the Indonesian name and description staff entered, and the category name", "Gudeg nangka muda" in txt and "Salad Tahu" in txt and "Pembuka" in txt, txt[:300])
    tv.evaluate("S.lang='en';rs()")
    # the cart follows the menu: an item that is hidden while it is in the cart disappears from the cart with a message
    tv.evaluate("S.cart={'Fries':1,'Tofu Salad':2}")
    fid = None
    items = json.load(urllib.request.urlopen(urllib.request.Request(BASE + "/staff/api/menu", headers={"Authorization": AUTH})))["menu"]["items"]
    fid = next(i["id"] for i in items if i["name"] == "Fries"); tid = next(i["id"] for i in items if i["name"] == "Tofu Salad")
    staff({"op": "item", "item": {"id": fid, "hidden": True}})
    tv.evaluate("MRT=0;menuLoad(1)"); tv.wait_for_timeout(900)
    check("T5 an item hidden while it is in the guest's cart leaves the cart, with a message, and the cart total still works", tv.evaluate("JSON.stringify(S.cart)") == '{"Tofu Salad":2}' and "Removed from the menu" in tv.inner_text("#toast") and tv.evaluate("calc().total") == round(2 * 38000 * 1.21), (tv.evaluate("JSON.stringify(S.cart)"), tv.inner_text("#toast")))
    # a change while the guest has the order window open waits until it closes (the cart lines are numbered)
    tv.evaluate("ord()"); tv.wait_for_timeout(200)
    staff({"op": "item", "item": {"id": tid, "price": 41000}})
    tv.evaluate("MRT=0;menuLoad(1)"); tv.wait_for_timeout(900)
    check("T6 while the order window is open the cart's prices do not move under the guest", tv.evaluate("price('Tofu Salad')") == 38000 and tv.evaluate("PM!==null"), tv.evaluate("price('Tofu Salad')"))
    tv.evaluate("closeM()"); tv.wait_for_timeout(300)
    check("T7 when it closes the new price is applied, and the checkout total follows the server's service + tax rules", tv.evaluate("price('Tofu Salad')") == 41000 and tv.evaluate("calc().total") == round(2 * 41000 * 1.21) and tv.evaluate("PM===null"), tv.evaluate("price('Tofu Salad')"))
    check("T8 the TV page had no JavaScript errors", not tverrs, tverrs)

    # ============ the TV keeps the last good menu: a TV that starts while the server is down still has one ============
    def tv_android(api, cache=None, fetch_js=""):
        mock = ("window.__cache=%s;window.__prefs=%s;window.Android={launch(p){return true},inputs(){return '[]'},openSystem(k){return true},isStaff(){return false},setDnd(v){},setPref(k,v){__prefs[k]=v},installed(p){return true},hasLive(p){return false},openLive(p){return true},cfg(k){return __prefs[k]||''},reload(){},"
                "getCache(n){return __cache[n]||''},setCache(n,j){__cache[n]=j}};" % (json.dumps(cache or {}), json.dumps({"api": api, "token": TOK}))) + fetch_js
        ctx = b.new_context(viewport={"width": 1366, "height": 768}); ctx.add_init_script(mock)
        pg = ctx.new_page(); pg.errs = []; pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        pg.goto("file://" + PAGE + "?kiosk=1&room=0516&guest=Michael%20Siswanto&sal=Mr."); pg.wait_for_timeout(1300)
        pg.evaluate("C.kitchen=null")      # kitchen hours have their own tests; here the result must not depend on the time of day
        return pg
    price_in = lambda saved, name: next(i["p"] for i in json.loads(saved)["items"] if i["n"] == name)
    pa = tv_android(BASE)
    saved = pa.evaluate("__cache.menu||''")
    check("C1 a good menu from the server is saved on the TV, with its revision", bool(saved) and len(json.loads(saved)["items"]) > 5 and json.loads(saved)["rev"] == pa.evaluate("C.rev") and price_in(saved, "Tofu Salad") == 41000, saved[:80])
    pa.close()
    pb = tv_android("http://127.0.0.1:1", {"menu": saved})
    pb.evaluate("show('rs')"); pb.wait_for_timeout(700)
    check("C2 the TV starts with the server unreachable and still shows the last menu, with the staff's prices", pb.locator("#rs .card").count() > 5 and "Menu is being updated" not in pb.inner_text("#rs") and "Rp41.000" in pb.inner_text("#rs .card:has-text('Tofu Salad')"), pb.inner_text("#rs")[:120])
    pb.evaluate("document.querySelector('#rs [data-add=\"Tofu Salad\"]').click()")
    check("C2 ...and an item can be added to the order", pb.evaluate("cnt()") == 1 and not pb.errs, pb.errs)
    pb.close()
    staff({"op": "item", "item": {"id": tid, "price": 52000}})
    pc = tv_android(BASE, {"menu": saved})
    pc.evaluate("show('rs')"); pc.wait_for_timeout(800)
    now_saved = pc.evaluate("__cache.menu||''")
    check("C3 with the server reachable, the newer menu replaces the saved one on screen and in the saved copy", "Rp52.000" in pc.inner_text("#rs .card:has-text('Tofu Salad')") and price_in(now_saved, "Tofu Salad") == 52000, pc.inner_text("#rs .card:has-text('Tofu Salad')")[-20:])
    pc.close()
    pd = tv_android(BASE, {"menu": saved}, fetch_js="window.fetch=function(u){return String(u).indexOf('/menu')>-1?Promise.resolve({ok:false,status:404,json:()=>Promise.resolve({error:'no menu'})}):Promise.reject(new Error('offline'))};")
    pd.evaluate("show('rs')"); pd.wait_for_timeout(700)
    check("C4 when the server says it has no menu, the saved one is dropped: no stale dishes, and the saved copy is cleared", pd.locator("#rs .card").count() == 0 and "Menu is being updated" in pd.inner_text("#rs") and pd.evaluate("__cache.menu||''") == "", pd.inner_text("#rs")[:100])
    pd.close()
    pe = tv_android("http://127.0.0.1:1", {"menu": "{not json"})
    pe.evaluate("show('rs')"); pe.wait_for_timeout(500)
    check("C5 a damaged saved copy is ignored: no errors, no dishes, the page still works", not pe.errs and pe.locator("#rs .card").count() == 0, pe.errs)
    pe.close()
    hostile = json.dumps({"rev": "x", "cats": [{"n": "Soup"}], "items": [{"n": "<img src=x onerror=window.__x=1>", "p": 1000, "c": "Soup"}, {"n": "Bad price", "p": "free", "c": "Soup"}, {"n": "Negative", "p": -5, "c": "Soup"}]})
    pf = tv_android("http://127.0.0.1:1", {"menu": hostile})
    pf.evaluate("show('rs')"); pf.wait_for_timeout(500)
    check("C6 a saved copy with markup and bad prices shows the markup as text, runs nothing, and drops the items with invalid prices", pf.evaluate("window.__x") is None and pf.locator("#rs .card").count() == 1 and "<img src=x" in pf.inner_text("#rs") and not pf.errs, (pf.locator("#rs .card").count(), pf.errs))
    pf.close()
    b.close()

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
