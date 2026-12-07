import asyncio, sys
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': int(__import__('os').environ.get('W', 1440)), 'height': int(__import__('os').environ.get('H', 1000))}, device_scale_factor=1)
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'WebSocket' not in m.text else None)
        await pg.add_init_script("localStorage.setItem('pymc_jwt_token','x.y.z');localStorage.setItem('pymc_client_id','t')")
        base = 'http://127.0.0.1:8765/plugins/hoptics.scope/'
        for v in sys.argv[1:]:
            await pg.goto(base + '#/' + v.split(':')[0]); await pg.wait_for_timeout(1800)
            if ':' in v: await pg.click(v.split(':', 1)[1]); await pg.wait_for_timeout(1200)
            await pg.screenshot(path=f'/tmp/shot{__import__("os").environ.get("W", "")}_{v.split(":")[0]}{"_d" if ":" in v else ""}.png', full_page=False)
        print('ERRORS:', errs[:10])
        await b.close()
asyncio.run(main())
