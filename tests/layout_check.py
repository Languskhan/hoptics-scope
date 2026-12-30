"""Drives the page in a real browser against tests/mock_server.py (port 8765): every menu item can be reached and clicked
in a short window, both temperature readings agree, and no sent packet reads as lost when others had it.
Run: python tests/layout_check.py [folder for pictures]"""
import os, re, sys, tempfile
from playwright.sync_api import sync_playwright
OUT = sys.argv[1] if len(sys.argv) > 1 else tempfile.gettempdir()
BASE = 'http://127.0.0.1:8765/plugins/hoptics.scope/#/'
INIT = "localStorage.setItem('pymc_jwt_token','x.y.z');localStorage.setItem('pymc_client_id','t');"
with sync_playwright() as p:
    b = p.chromium.launch(channel=os.environ.get('CHANNEL') or None); errs = []
    def page(w, h, prefs='{}'):
        g = b.new_context(viewport={'width': w, 'height': h}, reduced_motion='reduce').new_page(); g.add_init_script(INIT + f"localStorage.setItem('hoptics.scope.prefs', JSON.stringify({prefs}))")
        g.on('pageerror', lambda e: errs.append(str(e))); g.goto(BASE + 'deck'); g.wait_for_selector('.side .nav-i'); return g
    for w, h in ((1181, 480), (1181, 600), (1181, 667), (1181, 900), (1366, 768), (390, 700)):
        g = page(w, h); links = g.locator('.side a:visible'); n = links.count(); assert n == (14 if w > 760 else 12), n
        for i in range(n):
            a = links.nth(i); a.scroll_into_view_if_needed()
            hit = a.evaluate("e => { const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.top >= 0 && r.bottom <= innerHeight && e.contains(t); }")
            assert hit, f'{w}x{h}: {a.inner_text()!r} cannot be clicked'
        g.click('.nav-i[data-id=settings]'); assert g.inner_text('.page-t') == 'Settings'
        if w > 760: assert g.evaluate("(() => { const s = document.querySelector('.side'); return s.scrollWidth <= s.clientWidth + 1 && s.scrollHeight <= s.clientHeight + 1; })()"), f'{w}x{h}: the side bar spills'
        g.screenshot(path=f'{OUT}/menu_{w}x{h}.png'); g.close()
    for unit in 'CF':
        g = page(1440, 1000, f"{{temp: '{unit}'}}"); temps = []
        for v in ('deck', 'system'):
            g.goto(BASE + v); g.wait_for_selector(f'.v-{v} :text("CPU temp")', timeout=15000); temps.append(set(re.findall(r'-?[\d.]+°[CF]', g.inner_text('.main')))); g.screenshot(path=f'{OUT}/temp_{v}_{unit}.png', full_page=True)
        assert temps[0] == temps[1] == {'48.2°C' if unit == 'C' else '118.8°F'}, temps; g.close()
    g = page(1440, 1000); g.goto(BASE + 'reach'); g.wait_for_selector('.rc-row.on small:has-text("carried it")', timeout=30000); g.wait_for_timeout(500); text = g.inner_text('.main')
    assert 'no echo' not in text.lower(); g.screenshot(path=f'{OUT}/reach_follow.png')
    nums = g.eval_on_selector_all('.rp-nums b', 'e => e.map(x => x.textContent)'); row = g.inner_text('.rc-row.on small')
    assert row.startswith(f'{nums[0]} repeater') and f', {nums[1]} observer' in row, (row, nums)   # the row and the detail agree
    g.click('.toolbar .seg button:has-text("TX log")'); g.wait_for_selector('.rc-tx small'); g.screenshot(path=f'{OUT}/reach_log.png'); assert 'no echo' not in g.inner_text('.main').lower(); g.close()
    b.close(); assert not errs, errs; print('layout checks passed')
