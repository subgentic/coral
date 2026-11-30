// The Board table's row actions at 1280 (task #22860, Board mock v4): the head's hover bar (Reply, Copy link, More over the status and time) is 28 px tall,
// not 32, and an opened row has no 56 px action footer (Open task #N is the first item of its More menu). The phone's opened row keeps its footer (it is not in the mock). Real board over the API; drives Chrome over CDP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const Input = client.Input;
    const B = 'hbar-' + Date.now().toString(36);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(body === undefined ? null : JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const ROWS = `[...document.querySelectorAll('#mb-messages > .mb-message')].filter(r => !r.classList.contains('mb-thread-reply'))`;
    const open = async (w, h, mobile, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
        await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        await ev(`(async () => { const sc = await import((window.__coralStatic || '/static/') + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme(${JSON.stringify(theme)}); try { localStorage.setItem('coral.board.view', 'table'); } catch {} return true; })()`);
        await Page.navigate({ url: BASE + `/team/${B}/messages` }); await Page.loadEventFired(); await install(); await coralReady();
        await waitFor(`document.querySelectorAll('#mb-messages > .mb-message').length >= 3`, 'the board rows', 15000);
        await settle(500);
    };
    const hoverRow = async i => { const p = await ev(`(() => { const r = ${ROWS}[${i}].getBoundingClientRect(); return { x: r.left + 120, y: r.top + 14 }; })()`); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await settle(250); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        for (const id of ['Orchestrator', 'QA Engineer', 'Lead Developer']) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: id, session_name: id + '-s' })).status, 200);
        const post = async (who, content, extra = {}) => { const r = await api('POST', `/api/board/${B}/messages`, { subscriber_id: who, content, ...extra }); assert.equal(r.status, 200); return r.body.id; };
        await post('QA Engineer', 'Review of the Inbox patch: approved with two small follow-ups. @Orchestrator');
        await post('Lead Developer', 'Question for @Orchestrator: should group posts reach members?\n\nToday a plain read returns tagged messages.', { ask: true });
        await post('Orchestrator', 'Summary posted. #7809');
        // newest first: row 0 names a task, row 1 and row 2 do not

        for (const theme of ['dark', 'light']) {
            console.log(`1. 1280 ${theme}: the head's hover bar is 28 px tall, over the status and time`);
            await open(1280, 800, false, theme);
            await hoverRow(1);
            const hov = await ev(`(() => { const r = ${ROWS}[1], bs = [...r.querySelectorAll('.mb-row-hover .btn')], t = r.querySelector('.message-time'); return { labels: bs.map(b => b.textContent.trim()), hs: bs.map(b => Math.round(b.getBoundingClientRect().height)), more: Math.round(r.querySelector('.mb-msg-more').getBoundingClientRect().height), timeVis: getComputedStyle(t).visibility }; })()`);
            assert.deepEqual(hov.labels, ['Reply', 'Copy link'], `${theme}: ` + JSON.stringify(hov));
            assert.ok(hov.hs.every(h => h === 28) && hov.more === 28, `${theme}: Reply, Copy link and More are 28 px tall (mock v4): ` + JSON.stringify(hov));
            assert.equal(hov.timeVis, 'hidden', `${theme}: the passive time gives way to the bar`);
            await shot(`board-hover-bar-closed-1280-${theme}`);
            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 }); await settle(150);
            await ev(`${ROWS}[2].querySelector(':scope > .mb-row-toggle').focus(); true`); await settle(250);
            const foc = await ev(`getComputedStyle(${ROWS}[2].querySelector('.mb-row-hover')).display`);
            assert.notEqual(foc, 'none', `${theme}: focusing a row shows the bar (a keyboard reaches Reply)`);

            console.log(`2. 1280 ${theme}: an opened row has no action footer; Open task is in More`);
            await ev(`document.activeElement && document.activeElement.blur(); ${ROWS}[1].querySelector(':scope > .mb-row-toggle').click(); ${ROWS}[0].querySelector(':scope > .mb-row-toggle').click(); true`); await settle(300);
            const o = await ev(`(() => { const f = r => { const a = r.querySelector(':scope > .mb-row-actions'); return { open: r.classList.contains('mb-open'), disp: a && getComputedStyle(a).display, h: a ? Math.round(a.getBoundingClientRect().height) : -1, shown: a ? [...a.children].filter(c => getComputedStyle(c).display !== 'none').map(c => c.textContent.trim()) : [] }; }; return { plain: f(${ROWS}[1]), task: f(${ROWS}[0]) }; })()`);
            assert.ok(o.plain.open && o.plain.disp === 'none' && o.plain.h === 0, `${theme}: no footer under an opened row (it was 56 px): ` + JSON.stringify(o));
            assert.ok(o.task.open && o.task.disp === 'none' && o.task.h === 0, `${theme}: none under a task message either: ` + JSON.stringify(o));
            await hoverRow(1);
            const vis = await ev(`getComputedStyle(${ROWS}[1].querySelector('.mb-row-hover')).display`);
            assert.notEqual(vis, 'none', `${theme}: hover shows Reply on an opened row`);
            await shot(`board-hover-bar-open-1280-${theme}`);
            await hoverRow(0); await ev(`${ROWS}[0].querySelector('.mb-msg-more').click(); true`); await settle(300);
            const first = await ev(`document.querySelector('dialog.mb-actions-sheet .mb-actions-item')?.textContent`);
            assert.equal(first, 'Open task #7809', `${theme}: Open task is the first item of More: ` + first);
            await shot(`board-hover-bar-more-1280-${theme}`);
            await ev(`document.querySelector('dialog.mb-actions-sheet .mb-actions-item').click(); true`); await settle(500);
            const gone = await ev(`({ sheet: !!document.querySelector('dialog.mb-actions-sheet'), leftover: ${ROWS}[0] ? !!${ROWS}[0].querySelector(':scope > button[data-on-click="mb-task-open"]') : false, where: location.pathname + location.hash })`);
            assert.ok(!gone.sheet && !gone.leftover && /7809/.test(gone.where + ''), `${theme}: the item opens the task and cleans up: ` + JSON.stringify(gone));
        }

        console.log('3. 390: the opened row keeps its footer (not in the mock)');
        await open(390, 844, true, 'dark');
        await ev(`${ROWS}[0].querySelector(':scope > .mb-row-toggle').click(); true`); await settle(300);
        const ph = await ev(`(() => { const a = ${ROWS}[0].querySelector(':scope > .mb-row-actions'), c = getComputedStyle(a); return { pos: c.position, op: c.opacity, h: Math.round(a.querySelector('button').getBoundingClientRect().height) }; })()`);
        assert.equal(ph.pos, 'static', 'the phone footer stays in the flow: ' + JSON.stringify(ph)); assert.ok(ph.h >= 44, 'and its buttons keep the 44 px touch size: ' + JSON.stringify(ph));
        console.log('PASS Board row hover bar');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
