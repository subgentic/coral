// #22873: actual team rows open details; chat is a separate shared hover action.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, agentsUp, openTeam, goTab, liveWaiting } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const TEAM = `qa-row-details-${Date.now() % 100000}`;
const row = `[...window.__tp.page().querySelectorAll('.ir-row')].find(r => r.querySelector('.ir-name')?.textContent === 'Backend Dev')`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const key = async (key, code, vk, text) => { const o = { key, code, windowsVirtualKeyCode: vk }; await client.Input.dispatchKeyEvent({ type: 'keyDown', text, ...o }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...o }); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) for (const theme of ['dark', 'light']) {
            const mobile = width === 390;
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
            await seed(ev, TEAM); await agentsUp(ev); await liveWaiting(ev);
            await openTeam(ev, waitFor, TEAM); await goTab(ev, settle, 'Agents');
            await waitFor(`!!${row}`, 'agent row');
            await ev(`window.__chat = []; window.switchNavTab = () => {}; window.selectLiveSession = (...args) => window.__chat.push(args); true`);
            const shots = process.env.CORAL_SCREENSHOT_DIR;
            const shot = async suffix => { if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/agents-${width}-${theme}-${suffix}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
            await shot('rest');
            const rect = await ev(`(() => { const b = ${row}.getBoundingClientRect(); return {x:b.x+10,y:b.y+b.height/2}; })()`);
            if (!mobile) {
                assert.equal(await ev(`getComputedStyle(${row}.querySelector('.ir-actions')).visibility`), 'hidden', 'actions hidden at rest');
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', ...rect });
                assert.equal(await ev(`getComputedStyle(${row}.querySelector('.ir-actions')).visibility`), 'visible', 'hover reveals shared actions');
            }
            await shot('hover');
            if (process.env.CORAL_CAPTURE_BASELINE) continue;
            await ev(`${row}.querySelector('.ir-name').click(); true`);
            await waitFor(`!!window.__tp.find('h2', /^Backend Dev$/)`, 'name opens agent details');
            assert.equal(await ev('window.__chat.length'), 0, 'name does not open chat');
            assert.ok(await ev(`!!window.__tp.find('button', /^Open chat$/)`), 'details keeps chat action');
            await shot('details');
            const back = async () => { await ev(`window.__tp.find('button, a', /^(\\u2190\\s*)?Agents$/).click(); true`); await waitFor(`!!${row}`, 'back to rows'); };
            await back();
            await ev(`${row}.click(); true`);
            await waitFor(`!!window.__tp.find('h2', /^Backend Dev$/)`, 'row surface opens details'); await back();
            await ev(`${row}.focus(); true`); await key('Enter', 'Enter', 13, '\r');
            await waitFor(`!!window.__tp.find('h2', /^Backend Dev$/)`, 'Enter opens details'); await back();
            assert.equal(await ev(`!!${row}.querySelector('[aria-label^="Details"]')`), false, 'redundant Details removed');
            if (mobile) {
                await ev(`${row}.querySelector('.ir-more').click(); true`);
                const menu = `document.getElementById(${row}.querySelector('.ir-more').getAttribute('aria-controls'))`;
                await waitFor(`${row}.querySelector('.ir-more').getAttribute('aria-expanded') === 'true' && !!${menu}?.querySelector('[role=menuitem]')?.getClientRects().length`, 'touch actions'); // the menu is drawn at once but opens when menu_button.js has loaded (openMenu): its items have no size until then
                await shot('menu');
                const action = await ev(`(() => { const m = ${menu}; const b = [...m.querySelectorAll('[role=menuitem]')].find(x => x.textContent.trim() === 'Open chat'); return { first: b === m.querySelector('[role=menuitem]'), h: b?.getBoundingClientRect().height }; })()`);
                assert.equal(action.first, true, 'Open chat first in touch menu'); assert.ok(action.h >= 44, 'touch target 44 px');
                await ev(`${menu}.querySelector('[role=menuitem]').click(); true`);
            } else {
                await ev(`${row}.focus(); true`); await key('Tab', 'Tab', 9);
                for (let i = 0; i < 10 && !(await ev(`document.activeElement.getAttribute('aria-label') === 'Open chat with Backend Dev'`)); i++) await key('Tab', 'Tab', 9);
                assert.equal(await ev(`document.activeElement.getAttribute('aria-label')`), 'Open chat with Backend Dev', 'Tab reaches named chat action');
                await key('Enter', 'Enter', 13, '\r');
            }
            const want = await ev(`window.__LIVE.find(x => x.name === 'Backend Dev')`);
            assert.deepEqual(await ev('window.__chat[0].slice(0,4)'), [want.name, want.agent_type, want.session_id, want.server], 'chat retains session source');
            assert.deepEqual(await ev('window.__chat[0][4]'), { focusChat: true });
            console.log(`PASS ${width} ${theme}: row/name/Enter details; separate accessible chat`);
        }
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
