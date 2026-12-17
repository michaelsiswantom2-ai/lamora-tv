"""Sales report (/staff/report) in a real browser against the real server.
Usage: verify_report.py <project dir> <shots dir>

The owner or front office opens the report: the period line, the four figures, the chart (hover/focus for a day's figures, a table
under it), what sold, rooms, transfers, how orders came in, how guests paid, the TV activity; the presets and a custom period kept in
the address; a long period drawn by month; a period with no orders; a wrong period; the spreadsheet link; long tables folded;
then the whole page in Indonesian with nothing left in English, and the layout from a desk screen to a phone.
The data are fixed past days (report-fixture.json); "today" is only ever compared with what the server says it is."""
import atexit, base64, json, os, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright

proj, shots = os.path.abspath(sys.argv[1]), sys.argv[2]
os.makedirs(shots, exist_ok=True)
res = []
def check(n, ok, x=""):
    res.append(bool(ok)); print(("PASS  " if ok else "FAIL  ") + n + (("  — " + str(x)[:300]) if x != "" and not ok else ""))

fx = json.load(open(os.path.join(proj, "tools/verify/report-fixture.json"), encoding="utf-8"))
db = fx["db"]
# 14 rooms that each ordered once on 5 Oct 2026, so the rooms table has more lines than it shows at first
for i in range(14):
    db["orders"].append({"id": "omx1b%03d" % i, "at": "2026-10-05T03:00:00.000Z", "room": "06%02d" % (i + 1), "stay": "", "guest": "", "type": "food", "payment": "cash", "online": False,
                         "status": "delivered", "paymentStatus": "n/a", "items": [{"name": "Fries", "qty": 1, "price": 27000}], "notes": [], "sub": 27000,
                         "charges": [{"label": "Service charge", "amount": 2700}, {"label": "Tax", "amount": 2970}], "total": 32670 + i})
DATA = tempfile.mkdtemp(prefix="rep-")
json.dump(db, open(DATA + "/db.json", "w")); json.dump(fx["menu"], open(DATA + "/menu.json", "w")); json.dump({}, open(DATA + "/tokens.json", "w"))
PORT = "8967"; BASE = f"http://127.0.0.1:{PORT}"; STAFF = "staffpass-123"
env = dict(os.environ, DATA_DIR=DATA, PORT=PORT, STAFF_PASSWORD=STAFF, BACKUP_DAYS="0")
srv = subprocess.Popen(["node", proj + "/server/server.mjs"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(lambda: srv.poll() is None and srv.kill())
for _ in range(80):
    try: urllib.request.urlopen(BASE + "/health", timeout=.3); break
    except Exception: time.sleep(.1)
auth = {"Authorization": "Basic " + base64.b64encode(f"staff:{STAFF}".encode()).decode()}
server_today = json.loads(urllib.request.urlopen(urllib.request.Request(BASE + "/staff/api/report", headers=auth)).read())["today"]

DEC = "/staff/report?from=2026-12-01&to=2026-12-02"
with sync_playwright() as p:
    b = p.chromium.launch()
    def page(w, hgt, lang="en"):
        c = b.new_context(viewport={"width": w, "height": hgt}, http_credentials={"username": "staff", "password": STAFF}, locale="en-GB")
        c.add_init_script("window.__i18n=[];try{localStorage.setItem('lang','%s')}catch(e){}" % lang)
        pg = c.new_page(); pg.errs = []
        pg.on("pageerror", lambda e: pg.errs.append(str(e)))
        return pg
    def until(pg, js, ms=5000):   # the page's strict policy forbids the eval that wait_for_function uses, so poll from here
        end = time.time() + ms / 1000
        while not pg.evaluate(js):
            if time.time() > end: raise TimeoutError(js)
            time.sleep(.05)
    def go(pg, path):
        pg.goto(BASE + path); until(pg, "document.querySelector('#out') && !document.querySelector('#out').classList.contains('busy') && !/Loading|Memuat/.test(document.querySelector('#out').innerText)"); pg.wait_for_timeout(150)
    txt = lambda pg, sel: pg.inner_text(sel) if pg.query_selector(sel) else ""
    rows = lambda pg, sel: pg.eval_on_selector_all(sel + " tbody tr", "rs => rs.map(r => [...r.cells].map(c => c.innerText.trim()))")

    print("--- the report for 1-2 Dec 2026 on the desk computer")
    pg = page(1366, 768)
    go(pg, DEC)
    check("the period: both days, 2 days, hotel days explained", "1 Dec 2026" in txt(pg, ".period") and "2 Dec 2026" in txt(pg, ".period") and "2 days" in txt(pg, ".period") and "Yogyakarta time" in txt(pg, ".period"), txt(pg, ".period"))
    check("orders not delivered yet and cancelled ones are said in words", "Includes 3 orders not delivered yet (Rp 498.830)." in txt(pg, "#notes") and "Cancelled or declined, not counted: 1 order (Rp 32.670)." in txt(pg, "#notes"), txt(pg, "#notes"))
    t = txt(pg, "#t-total")
    check("total sales Rp 808.550 from 6 orders, up 1,137% on the 2 days before", "Rp 808.550" in t and "6 orders" in t and "▲ +1,137% vs the 2 days before" in t, t)
    check("room service Rp 308.550, 4 orders, average Rp 77.138", "Rp 308.550" in txt(pg, "#t-food") and "4 orders · average Rp 77.138" in txt(pg, "#t-food"), txt(pg, "#t-food"))
    check("transfers Rp 500.000, 2 bookings, 5 guests", "Rp 500.000" in txt(pg, "#t-tr") and "2 bookings · 5 guests" in txt(pg, "#t-tr"), txt(pg, "#t-tr"))
    check("ordered on the TVs Rp 775.880, 96% of sales, 5 orders", "Rp 775.880" in txt(pg, "#t-tv") and "96% of sales" in txt(pg, "#t-tv") and "5 orders" in txt(pg, "#t-tv"), txt(pg, "#t-tv"))
    check("the chart: a bar for each day with sales, a hit area for every day, the best day labelled", pg.eval_on_selector_all("#chart path.bar", "e => e.length") == 2 and pg.eval_on_selector_all("#chart rect.hit", "e => e.length") == 2
          and pg.text_content("#chart text.top") == "583.5k", pg.inner_html("#chart")[:300])
    pg.focus('#chart rect.hit[data-k="2026-12-01"]'); pg.wait_for_timeout(100)
    tip = txt(pg, "#tip")
    check("keyboard focus on a day shows its figures, the amount first", pg.is_visible("#tip") and tip.startswith("Rp 583.530") and "Tue, 1 Dec 2026" in tip and "Room service Rp 233.530 · 2 orders" in tip and "Transfers Rp 350.000 · 1 booking" in tip, tip)
    check("...and lifts that day's bar", pg.eval_on_selector_all("#chart path.bar.hi", "e => e.length") == 1)
    pg.screenshot(path=os.path.join(shots, "report-desk.png"), full_page=True)
    pg.evaluate("document.activeElement.blur()")
    check("leaving the bar hides the figures", not pg.is_visible("#tip"))
    pg.evaluate("document.querySelector('#daytable summary').click()")
    check("the chart's table view: one line per day, with room service and transfers", rows(pg, "#daytable") == [["Tue 1 Dec", "3", "Rp 233.530", "Rp 350.000", "Rp 583.530"], ["Wed 2 Dec", "3", "Rp 75.020", "Rp 150.000", "Rp 225.020"]], rows(pg, "#daytable"))
    check("what sold, best first: Tofu Salad 3 in 2 orders Rp 105.000 (41.2%), then Beef Soup and Fries", rows(pg, "#t-dishes") == [["Tofu Salad", "3", "2", "Rp 105.000", "41.2%"], ["Beef Soup", "1", "1", "Rp 96.000", "37.6%"], ["Fries", "2", "2", "Rp 54.000", "21.2%"]], rows(pg, "#t-dishes"))
    foot = pg.inner_text("#t-dishes tfoot")
    check("under it: dish sales, service charge, tax and the room-service total", all(s in foot for s in ["Dish sales", "Rp 255.000", "Service charge", "Rp 25.500", "Tax", "Rp 28.050", "Room service total", "Rp 308.550"]), foot)
    check("rooms, the biggest spender first", rows(pg, "#t-rooms")[0] == ["0516", "2", "Rp 117.370", "Rp 350.000", "Rp 467.370"] and [r[0] for r in rows(pg, "#t-rooms")] == ["0516", "0517", "0518"], rows(pg, "#t-rooms"))
    check("transfers by destination with guests", rows(pg, "#t-transfers") == [["YIA Airport", "1", "2", "Rp 350.000"], ["Tugu Station", "1", "3", "Rp 150.000"]], rows(pg, "#t-transfers"))
    ch = rows(pg, "#t-channels")
    check("how the orders came in, with the TV's WhatsApp message explained", [r[0] for r in ch] == ["On the TV", "On the TV, sent by WhatsApp", "WhatsApp message"] and ch[0][2] == "Rp 733.530" and "could not reach the hotel server" in txt(pg, "#s-channels"), ch)
    check("how guests paid, in plain words (the card paid at the door, not the cash chosen)", [r[0] for r in rows(pg, "#t-pay")] == ["Charge to room", "Cash", "Credit card", "QRIS"] and rows(pg, "#t-pay")[2] == ["Credit card", "1", "Rp 117.370"], rows(pg, "#t-pay"))
    check("the guests on the TVs: 3 requests, rating 4.5 from 2 ratings", "3" in txt(pg, "#f-req") and "4.5 ★" in txt(pg, "#f-rate") and "from 2 ratings" in txt(pg, "#f-rate"), txt(pg, "#s-tv"))
    check("the spreadsheet link is for the same days", pg.get_attribute("#csv", "href") == "/staff/api/report.csv?from=2026-12-01&to=2026-12-02")
    csv = pg.evaluate("fetch(document.querySelector('#csv').href).then(r => r.text())")
    check("...and downloads 6 order lines", csv.startswith("date,time,room,order,") and len(csv.strip().split("\r\n")) == 7, csv[:200])
    check("the date boxes show the period, and today is the latest day they offer", pg.input_value("#from") == "2026-12-01" and pg.input_value("#to") == "2026-12-02" and pg.get_attribute("#to", "max") == server_today)
    check("no preset is lit for a period that is none of them", pg.eval_on_selector_all("#presets .chip.on", "e => e.length") == 0)

    print("--- choosing the period")
    pg.evaluate("document.querySelector('[data-p=\"today\"]').click()"); until(pg, f"location.search === '?from={server_today}&to={server_today}'"); pg.wait_for_timeout(150)
    check("Today: the server's hotel day, kept in the address, the chip lit", pg.input_value("#from") == server_today and pg.input_value("#to") == server_today and pg.inner_text("#presets .chip.on") == "Today" and "Today so far is included." in txt(pg, ".period"), txt(pg, ".period"))
    pg.evaluate("document.querySelector('[data-p=\"30\"]').click()"); until(pg, "location.search !== '?from=%s&to=%s'" % (server_today, server_today)); pg.wait_for_timeout(150)
    check("Last 30 days: 30 days up to today", "30 days" in txt(pg, ".period") and pg.input_value("#to") == server_today and pg.inner_text("#presets .chip.on") == "Last 30 days", txt(pg, ".period"))
    pg.fill("#from", "2026-11-25"); pg.fill("#to", "2026-11-30"); pg.evaluate("document.querySelector('#go').click()")
    until(pg, "location.search === '?from=2026-11-25&to=2026-11-30'"); pg.wait_for_timeout(150)
    check("a custom period from the date boxes: the desk order on 25 Nov and the phone order on 30 Nov", "Rp 181.500" in txt(pg, "#t-total") and "2 orders" in txt(pg, "#t-total") and "6 days" in txt(pg, ".period"), txt(pg, "#t-total"))
    check("...with how they came in: at the desk, by phone", [r[0] for r in rows(pg, "#t-channels")] == ["At the desk", "Phone call"], rows(pg, "#t-channels"))
    go(pg, DEC); check("a bookmarked address opens the same period", "Rp 808.550" in txt(pg, "#t-total"))

    go(pg, "/staff/report?from=2026-06-01&to=2026-12-02")
    check("more than two months are drawn by month (Jun–Dec: 7 months, 3 with sales)", "Sales per month" in txt(pg, "#s-days") and pg.eval_on_selector_all("#chart rect.hit", "e => e.length") == 7 and pg.eval_on_selector_all("#chart path.bar", "e => e.length") == 3, txt(pg, "#s-days")[:80])
    pg.evaluate("document.querySelector('#daytable summary').click()")
    check("...and the table lists months", rows(pg, "#daytable")[4][0] == "October 2026" and rows(pg, "#daytable")[4][1] == "14", rows(pg, "#daytable"))
    go(pg, "/staff/report?from=2026-10-05&to=2026-10-05")
    check("a long table shows its first 10 lines and a button for the rest", len(rows(pg, "#t-rooms")) == 10 and "Show all 14" in txt(pg, "#s-rooms"), len(rows(pg, "#t-rooms")))
    pg.evaluate("[...document.querySelectorAll('#s-rooms button')].pop().click()")
    check("...which shows all 14, and folds them again", len(rows(pg, "#t-rooms")) == 14 and "Show fewer" in txt(pg, "#s-rooms"))

    go(pg, "/staff/report?from=2026-11-01&to=2026-11-10")
    check("a period with no orders says so plainly, with zero figures and no empty tables", pg.is_visible("#empty") and "No orders in this period." in txt(pg, "#empty") and "Rp 0" in txt(pg, "#t-total") and not pg.query_selector("#t-dishes") and pg.query_selector("#s-tv"), txt(pg, "#out")[:200])
    go(pg, "/staff/report?from=2026-12-02&to=2026-12-01")
    check("a wrong period: the server's sentence, nothing else breaks", "The first day is after the last day." in txt(pg, "[role=alert]"), txt(pg, "#out"))
    check("no page errors on the desk", not pg.errs, pg.errs)

    print("--- Bahasa Indonesia")
    pg = page(1366, 768, "id")
    go(pg, DEC)
    body = pg.inner_text("body")
    check("the page is in Indonesian: title, figures, tables, the menu's Indonesian dish names", all(s in body for s in ["Laporan penjualan", "Total penjualan", "Dipesan lewat TV", "Salad Tahu", "Biaya layanan", "Tagih ke kamar", "Di TV, dikirim lewat WhatsApp", "dibanding 2 hari sebelumnya"]), body[:400])
    pg.focus('#chart rect.hit[data-k="2026-12-02"]'); pg.wait_for_timeout(100)
    check("the day's figures in Indonesian", "Rab, 2 Des 2026" in txt(pg, "#tip") and "Layanan kamar Rp 75.020 · 2 pesanan" in txt(pg, "#tip"), txt(pg, "#tip"))
    pg.evaluate("document.querySelector('#daytable summary').click()")
    pg.screenshot(path=os.path.join(shots, "report-id.png"), full_page=True)
    for path in ["/staff/report?from=2026-06-01&to=2026-12-02", "/staff/report?from=2026-10-05&to=2026-10-05", "/staff/report?from=2026-11-01&to=2026-11-10", "/staff/report?from=2026-12-02&to=2026-12-01", "/staff/report?from=2026-11-25&to=2026-11-30"]:
        go(pg, path)
        if pg.query_selector("#s-rooms button"): pg.evaluate("[...document.querySelectorAll('#s-rooms button')].pop().click()")
        if pg.query_selector("#chart rect.hit"): pg.focus("#chart rect.hit")
    pg.evaluate("document.querySelector('[data-p=\"yesterday\"]').click()"); pg.wait_for_timeout(300)
    left = pg.evaluate("window.__i18n.filter((s, i, a) => a.indexOf(s) === i)")
    body = pg.inner_text("body")
    check("nothing on any of those screens was left in English", not left and not any(w in body for w in ["Room service", "orders", "Show as a table", "Total sales", "Download"]), left)
    pg.evaluate("document.querySelector('#l-en').click()"); pg.wait_for_timeout(100)
    check("EN switches back at once, and the choice is shared with the other staff pages", "Sales report" in pg.inner_text("h1") and pg.evaluate("localStorage.getItem('lang')") == "en")
    check("no page errors in Indonesian", not pg.errs, pg.errs)

    print("--- screen sizes")
    for w, hgt, name in [(1366, 768, "desk"), (1024, 768, "tablet-wide"), (768, 1024, "tablet"), (390, 844, "phone"), (360, 740, "small-phone")]:
        pg = page(w, hgt, "id" if w < 800 else "en")
        go(pg, DEC)
        pg.screenshot(path=os.path.join(shots, f"report-{name}.png"), full_page=True)
        # the system font differs between computers (GitHub's runners have wider letters than many laptops): measure with it, then with a wide one
        for font in ("", "DejaVu Sans"):
            if font: pg.add_style_tag(content='*{font-family:"%s",Verdana,sans-serif !important}' % font); pg.wait_for_timeout(150)
            over = pg.evaluate("document.documentElement.scrollWidth - innerWidth")
            tiles = pg.eval_on_selector_all(".tile", "ts => ts.every(t => t.scrollWidth <= t.clientWidth + 1)")
            tables = pg.eval_on_selector_all(".tw", "ws => ws.filter(w => w.scrollWidth > w.clientWidth + 1).map(w => w.closest('section').id)")
            svgw = pg.evaluate("document.querySelector('#chart svg').getBoundingClientRect().width <= document.querySelector('#chart').clientWidth + 1")
            check(f"{w}x{hgt}{', wide letters' if font else ''}: nothing sticks out of the page, a figure, a table or the chart", over <= 0 and tiles and not tables and svgw, (over, tiles, tables, svgw))
    b.close()

print(f"\n{sum(res)}/{len(res)} checks passed")
sys.exit(0 if all(res) else 1)
