import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1440, 'height': 1000})
        errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.add_init_script("localStorage.setItem('pymc_jwt_token','x.y.z');localStorage.setItem('pymc_client_id','t')")
        await pg.goto('http://127.0.0.1:8765/plugins/hoptics.scope/#/nodes'); await pg.wait_for_timeout(2000)
        await pg.screenshot(path='/tmp/map.png')
        await pg.mouse.wheel(0, -300); await pg.wait_for_timeout(300)
        await pg.click('.nrow:not(.head)'); await pg.wait_for_timeout(500)
        vis1 = await pg.is_visible('.drawer-p')
        await pg.click('.drawer .icon-btn'); await pg.wait_for_timeout(400)
        vis2 = await pg.is_visible('.drawer-p')
        await pg.click('.dm-node'); await pg.wait_for_timeout(400)
        vis3 = await pg.is_visible('.drawer-p')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300)
        print('open', vis1, 'after X', vis2, 'map click', vis3, 'after Esc', await pg.is_visible('.drawer-p'), 'ERR', errs[:5])
        await b.close()
asyncio.run(main())
