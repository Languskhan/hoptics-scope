"""Drives Insights and Reach > Trace in a real browser against tests/mock_server.py (port 8765). Pictures: /tmp/ins_*.png."""
from playwright.sync_api import sync_playwright
INIT = "localStorage.setItem('pymc_jwt_token','x.y.z');localStorage.setItem('pymc_client_id','t');if(!localStorage.getItem('hoptics.scope.prefs'))localStorage.setItem('hoptics.scope.prefs',JSON.stringify({accent:'amber',units:'mi'}))"
U = 'http://127.0.0.1:8765/plugins/hoptics.scope/#/'
with sync_playwright() as p:
    b = p.chromium.launch(); errs = []
    for w, hh, d in ((1101, 800, 'desk'), (390, 800, 'phone')):
        c = b.new_context(viewport={'width': w, 'height': hh}); g = c.new_page(); g.add_init_script(INIT); posts = []
        g.on('pageerror', lambda e: errs.append(str(e))); g.on('request', lambda r: posts.append(r.url) if r.method == 'POST' else None)
        g.on('console', lambda m: errs.append(m.text) if m.type == 'error' and '404' not in m.text and 'WebSocket' not in m.text else None)
        def shot(n):
            assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'), n + ': sideways scroll'
            assert g.evaluate("document.querySelectorAll('.view b b').length") == 0, n + ': a name became markup'
            g.evaluate("document.querySelector('.abanner')?.setAttribute('hidden','')"); g.screenshot(path=f'/tmp/ins_{d}_{n}.png', full_page=True)
        tab = lambda t: g.click(f'.toolbar .seg button:has-text("{t}")')
        g.goto(U + 'insights'); g.wait_for_selector('.in-air .in-row:not(.head)'); g.wait_for_timeout(1000); shot('air'); assert 'of the airtime' in g.inner_text('.lead')
        g.click('.card .seg button:has-text("1h")'); g.wait_for_selector('.in-air .in-row:not(.head)')
        tab('Before and after'); g.wait_for_selector('text=Too soon to tell'); g.click('.in-pick:has-text("antenna")'); g.wait_for_selector('.in-cmp .in-row:not(.head)', timeout=20000); shot('change')
        assert 'You hear better now' in g.inner_text('.verdict'), g.inner_text('.verdict'); t = g.inner_text('.in-cmp'); assert 'not heard' in t and 'new' in t and 'Code FFEE' in t, t
        assert all(u.endswith('/api/plugins/settings') for u in posts) and len(posts) <= 1, posts   # the radio settings, saved once; nothing sent
        posts.clear()
        g.fill('.form input[maxlength]', f'Filter <i>{d}</i>'); g.click('text=Add to the log'); g.wait_for_selector(f'.in-pick:has-text("Filter <i>{d}</i>")'); assert len(posts) == 1
        x = g.locator(f'.in-ch:has-text("Filter <i>{d}</i>") button:has-text("Delete")'); x.click(); x.click(); g.wait_for_selector(f'.in-pick:has-text("Filter <i>{d}</i>")', state='detached')
        tab('Channels'); g.wait_for_selector('.in-chan .in-row:has-text("#test")'); assert 'code 86' in g.inner_text('.in-chan'); g.fill('input[aria-label="Channel name"]', 'SecretPlace'); g.click('text=Add >> nth=-1'); g.wait_for_selector('.in-chan .in-row:has-text("#secretplace")'); assert 'code 86' not in g.inner_text('.in-chan'); shot('chan')
        g.click('.chip:has-text("#secretplace")'); g.wait_for_selector('.in-chan .in-row:has-text("code 86")')   # names are shared by every browser: take it out again
        g.request.post(U.split('/plugins')[0] + '/api/plugins/settings', data={'config': {'advert_claim': None}})   # each screen size starts without a cooldown
        n = len(posts); g.goto(U + 'reach'); tab('Trace a route'); assert g.is_disabled('text=Send one trace'); g.fill('input[aria-label="Repeater to add"]', 'nope'); g.press('input[aria-label="Repeater to add"]', 'Enter'); assert "hasn't heard" in g.inner_text('.v-reach p[role=status]')
        if g.locator('.chip:has-text("+ ")').count() == 0: raise SystemExit('no direct neighbours offered')
        g.click('.chip:has-text("+ ") >> nth=0'); g.click('.chip:has-text("+ ") >> nth=0'); assert not [u for u in posts if 'trace' in u or 'advert' in u], 'nothing is transmitted before the button'
        g.click('text=Send one trace'); g.wait_for_selector('.rc-leg', timeout=9000); shot('trace'); assert g.locator('.rc-leg').count() == 4 and [u for u in posts[n:] if 'trace' in u].__len__() == 1; assert g.is_disabled('text=Send one trace')
        # leaving and coming back doesn't skip the wait: it is kept on the repeater
        n = len(posts); g.goto(U + 'insights'); g.goto(U + 'reach'); tab('Trace a route'); g.click('.chip:has-text("+ ") >> nth=0')
        if g.is_enabled('text=Send one trace'): g.click('text=Send one trace'); g.wait_for_selector('text=Give the mesh a moment')
        assert not [u for u in posts[n:] if 'trace' in u]; c.close()
    b.close(); assert not errs, errs; print('insights and trace checks passed')
