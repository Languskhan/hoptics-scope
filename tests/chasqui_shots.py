"""Drives the Chasqui page in Chromium against tests/mock_chasqui.py and saves screenshots to /tmp/chq_shots.
Checks the whole flow: join with a code, listen with no companion, connect, add the team channel, roll call and its
answers, NEED HELP, a marker from a map tap, the code and button-name drawers, and no page errors on the way.
Run: python3 tests/chasqui_shots.py   (needs playwright, aiohttp, cryptography and Chrome or Chromium)
"""
import asyncio, os, subprocess, sys, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = '/tmp/chq_shots'; os.makedirs(OUT, exist_ok=True)
PORT = 8766
CODE = subprocess.check_output(['node', '-e', "import('%s/../frontend/src/chq_fmt.js').then(F=>console.log(F.codeMake(Uint8Array.from({length:16},(_,i)=>(i*37+11)&255))))" % HERE]).decode().strip()

async def main():
    srv = subprocess.Popen([sys.executable, os.path.join(HERE, 'mock_chasqui.py'), str(PORT)], env={**os.environ, 'CHQ_FAST': '1'}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    time.sleep(1.5)
    fails, errs = [], []
    def check(ok, what):
        print(('  ok   ' if ok else '  FAIL ') + what); (None if ok else fails.append(what))
    async with async_playwright() as p:
        exe = '/usr/bin/google-chrome' if os.path.exists('/usr/bin/google-chrome') else None
        b = await p.chromium.launch(executable_path=exe, args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
        for vw, tag in [((1440, 1000), 'desk')]:
            pg = await b.new_page(viewport={'width': vw[0], 'height': vw[1]})
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
            await pg.add_init_script("localStorage.setItem('pymc_jwt_token','x.y.z');localStorage.setItem('pymc_client_id','t')")
            base = f'http://127.0.0.1:{PORT}/plugins/hoptics.scope/'
            await pg.goto(base + '#/chasqui'); await pg.wait_for_timeout(1500)
            check(await pg.is_visible('text=Create a team') and await pg.is_visible('text=Join a team'), 'setup screen')
            await pg.screenshot(path=f'{OUT}/1_setup.png')
            # a wrong code is refused
            await pg.fill('input[aria-label="Team name to join"]', 'SMF Ops'); await pg.fill('input[aria-label="Team code"]', 'ABCD')
            await pg.click('text=Join team'); await pg.wait_for_timeout(300)
            check(await pg.is_visible("text=That isn't a team code"), 'bad code refused')
            await pg.fill('input[aria-label="Team code"]', CODE.lower().replace('-', ' '))
            await pg.click('text=Join team'); await pg.wait_for_timeout(600)
            check(await pg.is_visible('text=Listening on the repeater'), 'joined, listening')
            await pg.wait_for_timeout(5500)                                # the runners report in (feed only)
            check(await pg.locator('.chq-r').count() >= 5, 'runners from the feed, no companion')
            check(await pg.is_visible('text=Spring by the oak'), 'marker from a runner')
            check(await pg.is_visible('text=radio check, anyone on the team channel?'), 'plain team chat in the traffic')
            await pg.wait_for_timeout(2500)
            check(await pg.is_visible('.chq-alarm'), 'NEED HELP alarm')
            check('NEED HELP' in await pg.title(), 'NEED HELP in the tab title')
            await pg.wait_for_timeout(4000)
            line = await pg.locator('.chq-roll').first.inner_text()
            check('Roll call #7' in line and 'answered' in line, f"another command post's roll call is followed ({line})")
            check(await pg.is_visible('text=twisted ankle at the creek'), 'help note shown')
            await pg.screenshot(path=f'{OUT}/2_listening_help.png', full_page=True)
            await pg.click('.chq-alarm >> text=Acknowledge'); await pg.wait_for_timeout(200)
            check(not await pg.is_visible('.chq-alarm'), 'alarm acknowledged')
            await pg.wait_for_timeout(1000); await pg.reload(); await pg.wait_for_timeout(2500)   # the same recent packets are read again
            check(await pg.locator('.chq-l.k-help').count() == 1, 'after a reload, the help call is counted once')
            check(not await pg.is_visible('.chq-alarm'), 'after a reload, an acknowledged call stays quiet')
            check(await pg.locator('.chq-r').count() >= 5, 'after a reload, the runners are still there')
            # sending needs the companion
            await pg.click('button:has-text("Roll call")'); await pg.wait_for_timeout(300)
            tt = await pg.evaluate("document.querySelector('.toast')?.textContent || ''")
            check('Connect the companion to send' in tt, f'roll call needs the companion ({tt})')
            # connect the companion in Chat, then come back
            await pg.goto(base + '#/chat'); await pg.wait_for_timeout(800)
            btn = pg.locator('.gate button.primary').first
            if await btn.count(): await btn.click()
            await pg.wait_for_timeout(2500)
            await pg.goto(base + '#/chasqui'); await pg.wait_for_timeout(1500)
            check(await pg.is_visible('text=Team channel not on the companion'), 'companion linked, team channel missing')
            await pg.screenshot(path=f'{OUT}/3_linked_no_channel.png')
            await pg.click('button:has-text("Add to")'); await pg.wait_for_timeout(1500)
            t = await pg.locator('.toast').first.inner_text() if await pg.locator('.toast').count() else ''
            print('  (toast after Add:', t, ')')
            check(await pg.is_visible('text=Sending as Bluffs G3 Companion'), 'team channel added, sending')
            await pg.click('button:has-text("Roll call")'); await pg.wait_for_timeout(500)
            check(await pg.is_visible('text=Roll call #8'), 'our roll call goes on from #7')
            await pg.wait_for_timeout(9000)                                # the answers come back (feed and companion: counted once)
            line = await pg.locator('.chq-roll').first.inner_text()
            check('4 of 5 answered' in line, f'roll call answers counted once, command posts left out ({line})')
            await pg.click('.chq-st >> text=MOVE'); await pg.wait_for_timeout(600)
            check(await pg.locator('.chq-st .btn.on', has_text='MOVE').count() == 1, 'status MOVE sent')
            await pg.wait_for_timeout(3200)
            # a marker from a map tap
            box = await pg.locator('.chq-map .dmap').bounding_box()
            await pg.mouse.click(box['x'] + box['width'] * .3, box['y'] + box['height'] * .4); await pg.wait_for_timeout(400)
            check(await pg.is_visible('text=Drop a marker'), 'map tap opens the marker drawer')
            await pg.fill('input[aria-label="Label"]', 'Staging area'); await pg.select_option('select[aria-label="Kind"]', '0')
            await pg.click('.drawer >> text=Send to team'); await pg.wait_for_timeout(800)
            check(await pg.is_visible('.chq-marks >> text=Staging area'), 'our marker listed')
            await pg.wait_for_timeout(2000)
            await pg.screenshot(path=f'{OUT}/4_command_post.png', full_page=True)
            # drawers
            await pg.click('text=Code'); await pg.wait_for_timeout(300)
            check(await pg.is_visible(f'text={CODE}'), 'code drawer shows the code')
            await pg.screenshot(path=f'{OUT}/5_code.png'); await pg.keyboard.press('Escape')
            await pg.click('text=Button names'); await pg.wait_for_timeout(300)
            check(await pg.is_visible('text=The command post that created the team sets these'), 'joined: button names read-only')
            await pg.keyboard.press('Escape')
            # the team chat shows Chasqui lines as words
            await pg.goto(base + '#/chat'); await pg.wait_for_timeout(800)
            conv = pg.locator('.conv', has_text='SMF Ops')
            if await conv.count(): await conv.first.click()
            else: await pg.select_option('select.conv-select', 'c:1')      # the compact layout picks with a list
            await pg.wait_for_timeout(500)
            check(await pg.locator('.msg-b', has_text='[Chasqui]').count() > 0, 'team chat reads Chasqui lines as words')
            await pg.screenshot(path=f'{OUT}/6_team_chat.png')
            # phone size
            await pg.set_viewport_size({'width': 400, 'height': 860}); await pg.goto(base + '#/chasqui'); await pg.wait_for_timeout(1200)
            await pg.screenshot(path=f'{OUT}/7_phone.png', full_page=True)
            # leave
            await pg.set_viewport_size({'width': 1440, 'height': 1000}); await pg.wait_for_timeout(300)
            await pg.click('text=Leave'); await pg.wait_for_timeout(300)
            await pg.click('.drawer >> text=Leave team'); await pg.wait_for_timeout(1200)
            check(await pg.is_visible('text=Create a team'), 'left the team')
        await b.close()
    srv.terminate(); out = srv.communicate(timeout=5)[0]
    sends = [l for l in out.splitlines() if 'companion sends' in l or 'channel' in l]
    print('\n'.join('  srv: ' + l for l in sends[:20]))
    check(any("channel 1 = 'SMF Ops'" in l for l in out.splitlines()), 'companion got the team channel in a free slot')
    check(any("channel 1 = ''" in l for l in out.splitlines()), 'leaving removed the team channel')
    bad = [e for e in errs if 'favicon' not in e and 'tile.openstreetmap' not in e]
    check(not bad, 'no page errors' + (': ' + ' | '.join(bad[:5]) if bad else ''))
    print('FAILED: ' + ', '.join(fails) if fails else 'chasqui page: all checks passed')
    return 1 if fails else 0

sys.exit(asyncio.run(main()))
