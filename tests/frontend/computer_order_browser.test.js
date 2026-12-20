// The person puts their computers in their own order (#27126, user feedback: 'Custom ordering of Computers listed on the left panel'): Move up / Move down in the computer's ⋯ menu, or drag its row. The order is
// saved (computer_order), kept after a reload, used by the computer picker too; a new computer goes last and a removed one drops out. 1280 and 390. Drives Chrome over CDP through agent_view_harness.js against
// the isolated dev server; the Hub's computers are stubbed in the page, the settings are the server's own.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const fs = require('node:fs');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const S = `(window.__coralStatic || '/static/')`;
    const STUB = `(() => { const real = window.fetch.bind(window); localStorage.setItem('coral-group-computer', 'true');
        window.fetch = (u, o = {}) => /^\\/api\\/remote\\//.test(new URL(String(u && u.url || u), location.href).pathname) ? Promise.resolve(new Response(JSON.stringify(/pinned-folders/.test(String(u && u.url || u)) ? { folders: [{ path: '/srv/' + String(u && u.url || u).split('/')[3], name: 'work', exists: true }] } : {}), { status: 200, headers: { 'Content-Type': 'application/json' } })) : real(u, o); return true; })()`;
    // the computers as the left panel shows them, top to bottom
    const ORDER = `[...document.querySelectorAll('[data-server-group]')].filter(e => e.getClientRects().length).map(e => e.dataset.serverGroup).join()`;
    const row = id => `[...document.querySelectorAll('[data-server-group="${id}"]')].find(e => e.getClientRects().length)`;
    const hub = (ids) => ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.hub = true; state.cloud = true; state.serversKnown = true;
        state.servers = ${JSON.stringify(ids)}.map(id => ({ id, label: 'Computer ' + id, status: 'online', online: true })); await (await import(${S} + 'pinned_folders.js')).loadPinnedFolders(); (await import(${S} + 'list_hooks.js')).redrawLiveList(); return true; })()`);
    const order = async (want, what) => { try { await waitFor(`${ORDER} === '${want}'`, what, 6000); } catch { failures.push(`${what}: the computers read ${await ev(ORDER)}, want ${want}`); } };
    const open = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    const guard = await require('./helpers/settings_guard').guardSettings();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            const show = async () => { await open(); await ev(`fetch('/api/settings').then(() => true)`); await hub(['7', '8', '9']); if (mobile) await ev(`window.switchNavTab && window.switchNavTab('agents'); true`); };
            await open();
            if (mobile) {
                // Computer grouping in the sidebar is desktop-only (#28179): phone has no [data-server-group] rows,
                // while the computer picker still follows the saved computer_order setting.
                await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ computer_order: JSON.stringify(['8', '7', '9']) }) }).then(r => r.status)`);
                await show();
                check((await ev(ORDER)) === '', at + 'computer grouping stays desktop-only on phone');
                const picker = await ev(`(async () => { const { state } = await import(${S} + 'state.js'); await import(${S} + 'computer_order.js'); return (await import(${S} + 'launch_server.js')).pickerOptions(state.servers).map(o => o.id).join(); })()`);
                check(picker === '8,7,9', at + `the computer picker follows saved order: ${picker}, want 8,7,9`);
                await hub(['6', '8', '9']);
                const picker2 = await ev(`(async () => { const { state } = await import(${S} + 'state.js'); return (await import(${S} + 'launch_server.js')).pickerOptions(state.servers).map(o => o.id).join(); })()`);
                check(picker2 === '8,9,6', at + `a new computer goes last, a removed one drops out: ${picker2}, want 8,9,6`);
                check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), at + 'nothing is wider than the window');
                await ev(`localStorage.removeItem('coral-computer-order'); true`);
                continue;
            }
            await ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ computer_order: '[]' }) }).then(r => r.status)`);
            await show();
            await order('7,8,9', at + 'the order before any move');
            // 1. Move up in the computer's ⋯ menu
            const move = async (id, dir) => {
                await ev(`(() => { const d = ${row(id)}.querySelector('details[data-server-details]'); if (!d.open) d.querySelector('summary').click(); return true; })()`);
                try { await waitFor(`!!${row(id)}.querySelector('[data-computer-move="${dir}"]')`, 'the move button', 4000); } catch { return 'missing'; }
                return ev(`(() => { const b = ${row(id)}.querySelector('[data-computer-move="${dir}"]'); if (b.disabled) return 'disabled'; b.click(); return 'ok'; })()`);
            };
            check(await move('7', 'up') === 'disabled', at + 'Move up is disabled on the first computer');
            await ev(`document.body.click(); true`);
            const moved = await move('9', 'up');
            check(moved === 'ok', at + `Move up on the last computer: ${moved}`);
            await order('7,9,8', at + 'after Move up');
            if (moved === 'ok') {
                try { await waitFor(`document.activeElement?.closest('[data-server-group]')?.dataset.serverGroup === '9'`, 'focus', 3000); } catch { failures.push(at + 'focus returns to the moved computer'); }
                try { await waitFor(`/Moved Computer 9 to 2 of 3/.test(document.body.textContent)`, 'announced', 3000); } catch { failures.push(at + 'the new place is announced'); }
                await ev(`(() => { const d = ${row('9')}.querySelector('details'); d.querySelector('summary').click(); return true; })()`);
                await shot(`computer-order-menu-${w}`);
                await ev(`document.body.click(); true`);
            }
            // 2. drag a computer onto another (a phone has no drag: Move up / down is its way)
            let want = '7,9,8';
            if (!mobile) {
                const draggable = await ev(`(() => { const a = ${row('8')}, b = ${row('7')}; if (!a.draggable) return false; const dt = new DataTransfer(), fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientY: el.getBoundingClientRect().top + 1 }));
                    fire(a, 'dragstart'); fire(b, 'dragover'); fire(b, 'drop'); fire(a, 'dragend'); return true; })()`);
                check(draggable, at + 'a computer row can be dragged');
                if (draggable) want = '8,7,9';
                await order(want, at + 'after dragging 8 onto 7');
            }
            // 3. kept after a reload, and the computer picker reads the same order
            await show();
            await order(want, at + 'after a reload');
            const picker = await ev(`(async () => { const { state } = await import(${S} + 'state.js'); return (await import(${S} + 'launch_server.js')).pickerOptions(state.servers).map(o => o.id).join(); })()`);
            check(picker === want, at + `the computer picker's order: ${picker}, want ${want}`);
            // 4. a new computer goes last, a removed one drops out
            await hub(['6', '8', '9']);
            await order(want.split(',').filter(x => x !== '7').concat('6').join(), at + 'a new computer goes last, a removed one drops out');
            await shot(`computer-order-${w}`);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), at + 'nothing is wider than the window');
            // 5. a Hub that does not know the setting yet (400 unknown_setting): the order is kept in this browser, sent on its own, and nothing is reported
            await show();
            await ev(`(() => { const real = window.fetch; window.__puts = []; window.fetch = (u, o = {}) => (o.method === 'PUT' && String(u).includes('/api/settings')) ? (window.__puts.push(o.body), Promise.resolve(new Response('{"error":"unknown_setting"}', { status: 400 }))) : real(u, o); return true; })()`);
            const before = (await ev(ORDER)).split(',');
            await move(before[2], 'up');
            const kept = [before[0], before[2], before[1]].join();
            await order(kept, at + 'on an older Hub, after Move up');
            const puts = await ev(`window.__puts`);
            check(puts.length === 1 && Object.keys(JSON.parse(puts[0])).join() === 'computer_order', at + `the order is sent on its own: ${JSON.stringify(puts)}`);
            check(!await ev(`/Could not save the order/.test(document.body.innerText)`), at + 'a Hub without the setting is no error');
            await show();
            await order(kept, at + 'on an older Hub, after a reload');
            // 6. a save that fails says so and leaves the keyboard on that computer's menu button
            await show();
            await ev(`(() => { const real = window.fetch; window.fetch = (u, o = {}) => (o.method === 'PUT' && String(u).includes('/api/settings')) ? Promise.resolve(new Response('{}', { status: 500 })) : real(u, o); return true; })()`);
            const third = (await ev(ORDER)).split(',')[2];
            await move(third, 'up');
            try { await waitFor(`/Could not save the order/.test(document.body.innerText) && !!document.activeElement?.matches('.server-group-more-btn') && document.activeElement.closest('[data-server-group]')?.dataset.serverGroup === '${third}'`, 'focus after a failed save', 4000); } catch { failures.push(at + 'a failed save keeps focus on the computer\u2019s menu button'); }
            await ev(`localStorage.removeItem('coral-computer-order'); true`);
        }
    } finally {
        await guard.restore().catch(e => console.error('settings restore: ' + (e && e.message)));
        await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('computer_order_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
