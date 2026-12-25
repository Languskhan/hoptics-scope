"""Every page under bad conditions, in a real browser against tests/mock_server.py (port 8765): a brand new repeater, an older
openHop, garbage in every field, and an API that fails. Fails on page errors, script in the page, NaN/undefined, sideways scroll."""
import json, random, re, sys
from playwright.sync_api import sync_playwright
U = 'http://127.0.0.1:8765/plugins/hoptics.scope/#/'
PAGES = ['deck', 'live', 'nodes', 'reach', 'insights', 'meshtastic', 'network', 'chat', 'alerts', 'system', 'help', 'settings']
OLD = ('/api/trace', '/api/trace_info', '/api/neighbor_links', '/api/neighbor_link_history', '/api/airtime_data')
# what the mesh or a half-written record could hold: text and missing or absurd numbers, not other JSON shapes
EVIL = ['<img src=x onerror=window.__x=1>', '"><script>window.__x=1</script>', 'A' * 60, '\u202etxt', '', None, -1, 1e18, 0, '__proto__']
rnd = random.Random(5)
def bad(v, d=0):
    if isinstance(v, dict): return {k: (x if k in ('success', 'exists', 'type', 'route') else bad(x, d + 1)) for k, x in v.items()}
    if isinstance(v, list): return [bad(x, d + 1) for x in v[:40]]
    return rnd.choice(EVIL) if rnd.random() < .5 else v
EMPTY = {'/api/stats': {"local_hash": "0x5e29", "rx_count": 0, "forwarded_count": 0, "dropped_count": 0, "uptime_seconds": 40, "noise_floor_dbm": None, "neighbors": {}, "config": {"node_name": "New", "repeater": {"mode": "forward"}, "radio": {"spreading_factor": 7, "bandwidth": 62500, "coding_rate": 5}}},
         '/api/packet_stats': {"total_packets": 0, "transmitted_packets": None, "dropped_packets": None, "packet_types": [], "drop_reasons": []}, '/api/metrics_graph_data': {"series": []}, '/api/noise_floor_history': {"history": []}, '/api/noise_floor_stats': {"stats": {"measurement_count": 0, "avg_noise_floor": None}},
         '/api/neighbor_links': {"links": []}, '/api/companion/': [], '/api/companion/channels': []}
def rule(mode):
    def f(route):
        q = route.request; p = q.url.split('8765')[1].split('?')[0]
        if q.method != 'GET' and mode == 'old': return route.continue_()
        if q.method != 'GET': return route.fulfill(status=200, content_type='application/json', body='{"success":true}')
        if mode == 'down': return route.fulfill(status=500, content_type='application/json', body='{"success":false,"error":"boom"}')
        if mode == 'html': return route.fulfill(status=502, content_type='text/html', body='<h1>Bad gateway</h1>')
        if mode == 'old' and p in OLD: return route.fulfill(status=404, content_type='text/html', body='not found')
        if mode == 'new':
            if p == '/api/plugins/runtime': return route.fulfill(status=200, content_type='application/json', body='{"success":true,"data":{"id":"hoptics.scope","exists":false}}')
            if p == '/api/plugins/settings': return route.fulfill(status=200, content_type='application/json', body='{"success":true,"data":{"config":{}}}')
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({"success": True, "data": EMPTY.get(p, [])}))
        r = route.fetch()
        if mode == 'bad':
            try: return route.fulfill(status=200, content_type='application/json', body=json.dumps(bad(r.json())))
            except Exception: pass
        return route.fulfill(response=r)
    return f
with sync_playwright() as p:
    b = p.chromium.launch(); found = []
    for mode in (sys.argv[1:] or ['new', 'old', 'down', 'html', 'bad', 'bad', 'bad', 'bad']):
        c = b.new_context(viewport={'width': 1101, 'height': 850}); g = c.new_page(); at = ['']
        g.add_init_script("localStorage.setItem('pymc_jwt_token','x.y.z');localStorage.setItem('pymc_client_id','t')")
        g.on('pageerror', lambda e: found.append((mode, at[0], 'error', str(e)[:160], (e.stack or '').split('\n')[1:3]))); g.on('dialog', lambda d: d.dismiss())
        g.on('console', lambda m: found.append((mode, at[0], 'console', m.text[:160])) if m.type == 'error' and not re.search('Failed to load|WebSocket|ERR_', m.text) else None)
        g.route('**/api/**', rule(mode)); g.goto(U + 'deck'); g.wait_for_timeout(1500)
        def look(where):
            at[0] = where; txt = g.evaluate("document.body.innerText")
            for w in re.findall(r'[^\n]*(?:NaN|undefined|\[object|Infinity|Invalid Date)[^\n]*', txt)[:3]: found.append((mode, where, 'text', w[:120]))
            for w in re.findall(r'^\s*(?:null|true|false)\s*$', txt, re.M)[:2]: found.append((mode, where, 'stray text', w.strip()))
            if g.evaluate('window.__x'): found.append((mode, where, 'SCRIPT RAN'))
            if g.evaluate("document.querySelectorAll('.app img:not(.dmap-tiles img), .app script').length"): found.append((mode, where, 'MARKUP FROM DATA'))
            if g.evaluate('document.documentElement.scrollWidth > innerWidth + 1'): found.append((mode, where, 'sideways scroll', g.evaluate("[...document.querySelectorAll('.app *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&!e.closest('svg')).slice(0,6).map(e=>e.tagName+'.'+e.className).join(' ')")))
            if g.evaluate("document.querySelectorAll('.app .skel').length") and mode != 'bad': found.append((mode, where, 'still loading'))
            g.screenshot(path=f"/tmp/st_{mode}_{where.replace(':', '_').replace(' ', '')}.png")
        for v in PAGES:
            at[0] = v; g.evaluate(f"location.hash='#/{v}'"); g.wait_for_timeout(5500 if v in ('deck', 'reach') else 1500); look(v)
            if v in ('reach', 'insights'):
                for i in range(1, g.locator('.toolbar .seg button').count()):
                    n = g.locator('.toolbar .seg button').nth(i); t = n.inner_text(); at[0] = v + ':' + t; n.click(); g.wait_for_timeout(3000); look(v + ':' + t)
            if v == 'live' and g.locator('.prow:not(.head)').count():
                for i in range(min(4, g.locator('.prow:not(.head)').count())): at[0] = 'live drawer'; g.locator('.prow:not(.head)').nth(i).click(); g.wait_for_timeout(150); look('live drawer'); g.keyboard.press('Escape')
            if v == 'nodes' and g.locator('.nrow:not(.head)').count(): at[0] = 'node drawer'; g.locator('.nrow:not(.head)').first.click(); g.wait_for_timeout(200); look('node drawer'); g.keyboard.press('Escape')
        c.close()
    b.close(); u = []
    for x in found:
        if x not in u: u.append(x)
    for x in u: print(*x, sep=' | ')
    print(len(u), 'findings'); sys.exit(bool(u))
