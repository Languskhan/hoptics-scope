"""Drives the Reach page in a real browser against tests/mock_server.py (ports 8765 with a server, 8766 without) and
fails on any page error, sideways scroll or unescaped name. Pictures go to /tmp/reach_*.png."""
import sys, time
from playwright.sync_api import sync_playwright
INIT = "localStorage.setItem('pymc_jwt_token','x.y.z');localStorage.setItem('pymc_client_id','t')"
with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    def page(w, h, port, calm=False):
        c = b.new_context(viewport={'width': w, 'height': h}, reduced_motion='reduce' if calm else 'no-preference'); g = c.new_page(); g.add_init_script(INIT)
        g.on('pageerror', lambda e: errs.append(str(e))); g.on('console', lambda m: errs.append(m.text) if m.type == 'error' and '404' not in m.text and 'WebSocket' not in m.text else None)
        g.goto(f'http://127.0.0.1:{port}/plugins/hoptics.scope/#/reach'); g.wait_for_selector('.v-reach .seg button'); return g
    def tab(g, t): g.click(f'.v-reach .toolbar .seg button:has-text("{t}")')
    def ok(g, name):
        assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'{name}: sideways scroll'
        assert g.evaluate("document.querySelectorAll('.v-reach b b, .v-reach img:not(.dmap-tiles img)').length") == 0, f'{name}: a name became markup'
        g.screenshot(path=f'/tmp/reach_{name}.png', full_page=True)
    for w, h, d in ((1440, 1000, 'desk'), (390, 800, 'phone')):
        g = page(w, h, 8765); g.wait_for_selector('.rp-hops li', timeout=15000); g.wait_for_timeout(5000); ok(g, d + '_mid'); g.wait_for_timeout(13000)
        nums = g.eval_on_selector_all('.rp-nums b', 'e => e.map(x => x.textContent)'); assert int(nums[0]) > 30 and int(nums[1]) > 10 and int(nums[2]) > 50, nums
        ok(g, d + '_follow'); g.click('.rp-ctl .btn'); g.wait_for_timeout(300); assert 'Pause' in g.inner_text('.rp-ctl .btn')
        g.select_option('.rp-route select', index=1); g.click('.dmap-btn >> nth=0')
        tab(g, 'TX log'); g.wait_for_selector('.rc-tx'); ok(g, d + '_log')
        g.click('.rc-tx >> nth=3'); g.wait_for_selector('.rp-hops li', timeout=15000)
        tab(g, 'Who hears you'); g.wait_for_selector('.rc-lk:not(.head)', timeout=15000); ok(g, d + '_links')
        g.fill('.v-reach input.search', 'ridge'); g.press('.v-reach input.search', 'Enter'); g.wait_for_selector('.rc-near', timeout=10000); g.click('.rc-near >> nth=0'); g.wait_for_selector('.rc-lk:not(.head)', timeout=10000)
        g.request.post('http://127.0.0.1:8765/api/plugins/settings', data={'config': {'advert_claim': None}})   # each screen size starts without a cooldown
        tab(g, 'Test a node'); g.click('.rc-go .btn'); g.wait_for_selector('.t-good:has-text("Heard it")', timeout=30000); ok(g, d + '_testing')
        g.wait_for_selector('.muted:has-text("Tested")', timeout=70000); g.wait_for_timeout(500); ok(g, d + '_tested')
        n = []; g.on('request', lambda r: n.append(r.url) if 'send_advert' in r.url else None)
        g.request.post('http://127.0.0.1:8765/api/plugins/settings', data={'config': {'advert_claim': {'id': 'x', 'kind': 'flood', 'next': int(time.time() * 1000) + 40000}}})   # another browser just sent one
        g.evaluate("localStorage.removeItem('hoptics.scope.advertNext')")
        g.click('.rc-go .btn'); g.wait_for_selector('text=Give the mesh a moment', timeout=20000); assert not n, 'nothing goes out during the cooldown'; ok(g, d + '_held'); g.close()
    g = page(1440, 1000, 8766); g.wait_for_selector('.rchip'); g.wait_for_timeout(2500); assert 'No server set' in g.inner_text('.toolbar'); ok(g, 'none')
    tab(g, 'Who hears you'); g.wait_for_selector('.rchip'); tab(g, 'Test a node'); g.click('.seg button:has-text("Another node")'); g.fill('.rc-form input', 'x<b>'); ok(g, 'none_test'); g.close()
    g = page(1200, 900, 8765, calm=True); g.wait_for_selector('.rp-hops li', timeout=15000); g.wait_for_timeout(500); assert int(g.inner_text('.rp-nums b >> nth=0')) > 30, 'reduced motion shows the end'; g.close()
    g = page(1440, 1000, 8765); g.goto('http://127.0.0.1:8765/plugins/hoptics.scope/#/nodes'); g.wait_for_selector('.dmap'); g.wait_for_timeout(5500); n = g.locator('.dm-pkt.t-net').count(); g.screenshot(path='/tmp/reach_map.png'); assert n > 0, 'no network packets on the map'
    b.close(); assert not errs, errs; print('reach page checks passed;', n, 'network chirps in flight')
