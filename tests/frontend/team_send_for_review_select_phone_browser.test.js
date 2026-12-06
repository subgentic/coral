// Select a file with the lead button of its mail row on a 390 px phone and use the selection bar's Send for review / Remove from review (#13387, UI Accessibility's finding on #13152: this phone path had no suite): the bar offers the
// action as a 44 px target, one question covers the two selected files, the server keeps the tag, the rows are in Needs you after the send and out of it after Remove from review. Real stored files of a real board on the
// isolated dev server (needs the review routes, #13217).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'srps-' + Date.now().toString(36);
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const btn = text => `[...document.querySelectorAll('button, [role=menuitem]')].filter(b => b.getClientRects().length && b.textContent.trim() === ${JSON.stringify(text)})`;
    const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: a poll of the server's own state
    let sid = null, sname = null; const files = [];
    const tagsOf = async hex => (await api('GET', `/api/board/${B}/artifacts?limit=50`)).body.artifacts.find(a => a.id === hex || (a.uri || '').includes(hex))?.tags || [];
    const until = async (hex, want, what) => { for (let i = 0; i < 40; i++) { if ((await tagsOf(hex)).includes('for review') === want) return; await sleep(250); /* sleep-ok: a bounded poll of the server's own state, 40 tries */ } assert.fail(`${what}: tags ${JSON.stringify(await tagsOf(hex))}`); };
    // a phone's row on the team page is a shared row (616ad25940): its name (data-artifact-id) holds the title; there is no select button and no Details control.
    // The name is the way in: the row is found by its title, and the pane it opens carries the row's actions.
    const openSheet = async name => {
        const found = await ev(`(() => { const b = [...document.querySelectorAll('#team-panel-artifacts [data-artifact-id]')].find(x => (x.querySelector('.dt-mail-title') || x).textContent.trim().startsWith(${JSON.stringify(name)})); if (!b) return 'no row'; b.click(); return 'ok'; })()`);
        assert.equal(found, 'ok', `${name}: ${found}`);
    };
    // an action is looked for in the pane that is open (it may redraw in place after a send), then, if it is not there, in the pane opened again from the row
    const showAction = async (text, name) => {
        const there = await waitFor(`${btn(text)}.length > 0`, `${text} in the open pane`, 3000).then(() => true, () => false);
        if (!there) { await openSheet(name); await waitFor(`${btn(text)}.length > 0`, `${text} after opening ${name} again`, 10000); }
    };
    const dialogBox = () => ev(`(() => { const d = document.querySelector('dialog.send-review-dialog[open]'); if (!d) return null; const r = d.getBoundingClientRect(), small = [...d.querySelectorAll('button')].filter(b => b.getBoundingClientRect().height < 43.5).map(b => b.textContent), i = d.querySelector('input').getBoundingClientRect();
        return { cx: Math.round((r.left + r.right) / 2), cy: Math.round((r.top + r.bottom) / 2), vw: innerWidth, vh: innerHeight, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), small, inputRight: Math.round(i.right), docOver: document.documentElement.scrollWidth - innerWidth }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Review QA' });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name; assert.ok(sid, JSON.stringify(launch));
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Review QA', job_title: 'Backend Dev', session_name: sname })).status < 300);
        for (const n of ['plan.txt', 'draft.txt']) {
            const up = await api('POST', `/api/agent/artifacts?session_id=${sid}`, 'content of ' + n + ' ' + Date.now(), { 'X-Artifact-Name': n, 'X-Artifact-Media-Type': 'text/plain' });
            assert.equal(up.status, 201, JSON.stringify(up)); files.push(/[a-f0-9]{64}/.exec(up.body.uri)[0]);
        }
        await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'artifacts' }); true`);
        await waitFor(`document.querySelectorAll('#team-panel-artifacts [data-artifact-id]').length === 2`, 'the two files on the phone', 15000);

        console.log('1. Long press one row and tap another: the selection bar offers Send for review as a 44 px target');
        // the phone's rows are the shared rows (task #22447): a long press on the first starts the selection, then a tap on another row adds it (the lead button of the old mail rows is gone)
        const rowRect = name => ev(`(() => { const b = [...document.querySelectorAll('#team-panel-artifacts .ir-name[data-artifact-id]')].find(x => x.textContent.trim().startsWith(${JSON.stringify(name)})); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
        const pick = async (name, first) => {
            const at = await rowRect(name); if (!at) return 'no row for ' + name;
            if (first) { const tt = type => client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: at.x, y: at.y, id: 1 }] }); await tt('touchStart'); await sleep(700); /* sleep-ok: a long press is a held finger */ await tt('touchEnd'); await waitFor(`document.querySelector('#team-panel-artifacts .ir-list.ir-selecting, #team-panel-artifacts .dt-bar')`, 'the selection starts', 5000); }
            else await ev(`[...document.querySelectorAll('#team-panel-artifacts .ir-name[data-artifact-id]')].find(x => x.textContent.trim().startsWith(${JSON.stringify(name)})).closest('.ir-row').click(); true`);
            return 'ok';
        };
        for (const [k, n] of ['plan.txt', 'draft.txt'].entries()) assert.equal(await pick(n, k === 0), 'ok', n);
        // both actions are always in the bar; the one that has nothing to do is disabled (data_table's `disabled`), so 'offered' means enabled
        // a phone's bar is one line (Cancel, the count, the three dots): the actions are the menu's items (#13396); the menu is opened first
        const openMore = async () => { await ev(`document.querySelector('#team-panel-artifacts .dt-bar-more-toggle').click(); true`); await waitFor(`!document.querySelector('#team-panel-artifacts .dt-bar-more .dt-mail-menu').hidden`, 'the More menu opens', 4000); };
        const barAll = text => `[...document.querySelectorAll('#team-panel-artifacts .dt-bar-action, #team-panel-artifacts .dt-bar-more .menu-item')].filter(b => b.getClientRects().length && b.textContent.trim() === ${JSON.stringify(text)})`;
        const bar = text => `${barAll(text)}.filter(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true')`;
        await waitFor(`!!document.querySelector('#team-panel-artifacts .dt-bar-more-toggle')`, 'the bar has its More button', 8000);
        const strip = await ev(`(() => { const b = document.querySelector('#team-panel-artifacts .dt-bar'); return { over: b.scrollWidth - b.clientWidth, vw: innerWidth }; })()`);
        assert.ok(strip.over <= 1, 'the bar does not scroll sideways: ' + JSON.stringify(strip));
        await openMore();
        await waitFor(`${bar('Send for review')}.length === 1`, 'Send for review in the selection bar', 8000);
        const h = await ev(`Math.round(${bar('Send for review')}[0].getBoundingClientRect().height)`);
        assert.ok(h >= 43.5, 'the bar action is a 44 px touch target: ' + h);
        assert.equal(await ev(`${bar('Remove from review')}.length`), 0, 'files that are not for review do not offer Remove (it is disabled)');
        assert.equal(await ev(`${barAll('Remove from review')}.length`), 1, 'it stays in the bar, disabled');
        const inside = await ev(`(() => { const r = ${bar('Send for review')}[0].getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), vw: innerWidth, vh: innerHeight }; })()`);
        assert.ok(inside.left >= 0 && inside.right <= inside.vw && inside.top >= 0 && inside.bottom <= inside.vh, 'Send for review is fully on screen, with no scrolling: ' + JSON.stringify(inside));
        await shot('select_review_phone_bar');
        console.log('   ✓');

        console.log('2. Send: one question for both files, the tags are kept, both rows are in Needs you');
        await ev(`${bar('Send for review')}[0].click(); true`);
        await waitFor(`!!document.querySelector('dialog.send-review-dialog[open] .send-review-go')`, 'the question dialog', 8000);
        assert.ok(/2 files/.test(await ev(`document.querySelector('dialog.send-review-dialog[open] h2').textContent`)), 'the dialog says two files');
        // task #23510: the server can hold both tags before the page has the answer for the second file (a loaded computer). The page's answer for draft.txt is held until Remove has been pressed,
        // so the press lands while the send is still finishing: it must not be dropped.
        await ev(`(() => { const real = window.fetch; window.fetch = (u, o) => { const p = real(u, o); if (!(o && o.method === 'PUT' && String(u).includes('${files[1]}/review'))) return p; window.fetch = real; return new Promise((res, rej) => { window.__releaseSend = () => p.then(res, rej); }); }; return true; })()`);
        await ev(`document.querySelector('dialog.send-review-dialog[open] .send-review-go').click(); true`);
        await until(files[0], true, 'plan.txt is for review'); await until(files[1], true, 'draft.txt is for review');
        const needs = names => ev(`(async () => { const r = await fetch('/api/board/${B}/artifacts?tag=for%20review&limit=50'); const j = await r.json(); return (j.artifacts || []).filter(a => a.tags && a.tags.includes('for review')).map(a => a.name).sort(); })()`);
        assert.deepEqual(await needs(), ['draft.txt', 'plan.txt'], 'both files are in the for-review list that Needs you reads');
        await shot('select_review_phone_sent');
        console.log('   ✓');

        console.log('3. Select the two again: Remove from review is offered (not Send), and they leave');
        await waitFor(`!document.querySelector('dialog.send-review-dialog')`, 'the dialog closed', 4000);
        await ev(`document.querySelector('#team-panel-artifacts .dt-bar-clear, #team-panel-artifacts .dt-bar-close')?.click(); true`);
        const sel = await ev(`document.querySelectorAll('#team-panel-artifacts .ir-row[aria-selected=true]').length`);
        if (sel < 2) for (const [k, n] of ['plan.txt', 'draft.txt'].entries()) assert.equal(await pick(n, k === 0), 'ok', n); // a long press starts the selection again, a tap adds the second
        await ev(`window.dispatchEvent(new Event('focus')); true`); // the page reads the list again (as on a return to the window): the rows show the server's tags while the send's last answer is still on its way
        await waitFor(`[...document.querySelectorAll('#team-panel-artifacts .ir-row[aria-selected=true]')].filter(r => /To review/.test(r.textContent)).length === 2`, 'the two selected rows show the server\'s To review (the team Artifacts word since task #24555, the Operator\'s style walk; it said For review)', 8000);
        await openMore();
        await waitFor(`${bar('Remove from review')}.length === 1`, 'Remove from review in the selection bar', 8000);
        assert.equal(await ev(`${bar('Send for review')}.length`), 0, 'files that are for review do not offer Send (it is disabled)');
        await ev(`${bar('Remove from review')}[0].click(); true`);
        assert.equal(await ev(`typeof window.__releaseSend === 'function' && (window.__releaseSend(), true)`), true, 'the send of draft.txt was still finishing when Remove was pressed');
        await until(files[0], false, 'plan.txt is out of review'); await until(files[1], false, 'draft.txt is out of review');
        assert.deepEqual(await needs(), [], 'both files left the for-review list');
        await shot('select_review_phone_removed');
        console.log('   ✓');
        console.log('PASS send for review by selection on a phone: the bar action is a 44 px target, one question for two files, in and out of Needs you');
    } finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(sname || '')}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: ${JSON.stringify(sid)} }) }).then(() => true)`).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
