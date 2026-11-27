"""Measure a TV page in headless Chromium. Usage: perf.py <page.html> [label]
Prints one JSON object. CPU is throttled 4x to mimic a weak TV SoC (software render: GPU cost is NOT measured)."""
import json, re, sys, os
from playwright.sync_api import sync_playwright

path, label = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else os.path.basename(sys.argv[1]))
src = open(path, encoding="utf-8").read()
url = "file://" + os.path.abspath(path) + "?room=0516&kiosk=1"

def metrics(cdp):
    return {m["name"]: m["value"] for m in cdp.send("Performance.getMetrics")["metrics"]}

def delta(a, b, keys):
    return {k: round(b[k] - a[k], 4) for k in keys}

out = {"label": label, "file_bytes": len(src.encode("utf-8"))}
css = " ".join(re.findall(r"<style[^>]*>(.*?)</style>", src, re.S))
out["css_backdrop_filter"] = css.count("backdrop-filter")
out["css_transform_scale"] = len(re.findall(r"scale\(", css))
out["css_animations"] = len(re.findall(r"animation\s*:", css))
out["css_transitions"] = len(re.findall(r"transition\s*:", css))
out["js_intervals"] = len(re.findall(r"setInterval\(", src))
out["smooth_scroll"] = src.count("behavior:'smooth'") + src.count('behavior:"smooth"') + src.count("behavior:`smooth`")

with sync_playwright() as p:
    b = p.chromium.launch(args=["--enable-precise-memory-info"])
    pg = b.new_page(viewport={"width": 1366, "height": 768})
    cdp = pg.context.new_cdp_session(pg)
    cdp.send("Performance.enable")
    pg.goto(url)
    pg.wait_for_timeout(1500)
    out["dom_nodes_home"] = pg.evaluate("document.getElementsByTagName('*').length")
    m0 = metrics(cdp)
    out["js_heap_kb_home"] = round(m0["JSHeapUsedSize"] / 1024)

    # idle wake-ups: nothing is touched for 10 s
    a = metrics(cdp)
    pg.wait_for_timeout(10000)
    z = metrics(cdp)
    out["idle_10s"] = delta(a, z, ["LayoutCount", "RecalcStyleCount", "TaskDuration", "ScriptDuration"])

    # D-pad sweep under 4x CPU throttle: 3 screens x 30 key presses
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": 4})
    a = metrics(cdp)
    import time
    t0 = time.time()
    keys = 0
    for go in ("rs", "rq", "info"):
        pg.evaluate(f"document.querySelector('[data-go={go}]').click()")
        pg.evaluate("document.querySelector('.scr.on [data-f]') && document.querySelector('.scr.on [data-f]').focus()")
        for i in range(30):
            pg.keyboard.press("ArrowRight" if i < 15 else "ArrowLeft")
            keys += 1
        pg.wait_for_timeout(700)  # let any scroll animation finish
    wall = time.time() - t0
    z = metrics(cdp)
    cdp.send("Emulation.setCPUThrottlingRate", {"rate": 1})
    out["sweep_90_keys_4x_cpu"] = delta(a, z, ["LayoutCount", "RecalcStyleCount", "TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"])
    out["sweep_wall_s"] = round(wall - 3 * 0.7, 2)
    out["dom_nodes_max"] = pg.evaluate("document.getElementsByTagName('*').length")
    m1 = metrics(cdp)
    out["js_heap_kb_after"] = round(m1["JSHeapUsedSize"] / 1024)
    b.close()

print(json.dumps(out, indent=1))
