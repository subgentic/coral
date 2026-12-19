// A question with decision buttons (Monday / Friday) in Needs you (#20349, Beta #20340 item 5): since task #27128 (the Operator, 2026-12-16: a question row is the same size as any other row) the row
// carries no decision buttons; its Answer opens the question, which lists Monday and Friday in order (a yes/no one: Approve and Deny). One click on Monday there sends the reply, the question
// closes, the row goes, and the page says "Sent: Monday". At 390 the Answer and the choice are real centre touches (#20355), so a covering element cannot be bypassed. Real server and a stood-in agent; 1280 and 390 px.
const assert = require('node:assert/strict');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE;
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

async function httpJson(method, path, body, headers = {}) {
    const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
}

(async () => {
    const B = 'ar-' + Date.now().toString(36);
    let standIn = null, client = null, evp = null;
    try {
        const c = await connect(); client = c.client; const { Page, Emulation, ev, waitFor, PRELOAD, install } = c; evp = ev;
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const S = `(window.__coralStatic || '/static/')`;
        const person = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        standIn = await launchStandIn(httpJson, { displayName: 'Day Picker' });
        if (!standIn.sid) throw new Error('no stand-in agent: ' + standIn.diag);
        const tok = { 'X-Coral-Session-Token': standIn.token };
        const liveList = await (await fetch(BASE + '/api/sessions/live')).json().catch(() => []);
        const live = (Array.isArray(liveList) ? liveList : liveList.sessions || []).find(x => x.session_id === standIn.sid) || {};
        assert.ok(live.agent_type, 'the stand-in is in the live list');
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Day Picker', job_title: 'Writer', session_name: `${live.agent_type}-${standIn.sid}` })).status < 300);
        assert.ok((await person('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Operator', job_title: 'Operator' })).status < 300);
        const ask = async (text, buttons) => { const r = await httpJson('POST', `/api/board/${B}/messages`, { subscriber_id: 'Day Picker', content: text, ask: true, buttons }, tok); assert.equal(r.status, 200, JSON.stringify(r)); return r.data.id; };
        const mine = async () => (await person('GET', '/api/operator-asks')).data.filter(a => a.board === B);

        for (const width of [1280, 390]) {
            const q = `Which day should the release go out ${width}?`;
            const id = await ask(`@Operator ${q}`, ['Monday=reply', 'Friday=reply']);
            const yn = `Ship the notes ${width}?`; await ask(`@Operator ${yn}`, ['Yes=reply', 'No=reply']); // a yes/no question: its Approve and Deny show at rest too (task #25087)
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
            await Emulation.setTouchEmulationEnabled({ enabled: width < 768 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            // The row and the dialog leave at once when an answer is sent (task #26937); the server closes the question when its claim route finishes. The claim is held until the test lets it go, so the gap is as long as the test needs on any box, with no timer (task #28094, #28152).
            await ev(`(() => { const f0 = window.fetch.bind(window); window.__claimGate = new Promise(r => { window.__openClaim = r; }); window.fetch = (u, o) => /\\/buttons\\/[^/]+\\/claim$/.test(String((u && u.url) || u).split('?')[0]) ? window.__claimGate.then(() => f0(u, o)) : f0(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
            const row = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(${JSON.stringify(q)}))`;
            await waitFor(`!!(${row})`, width + ': the question has a row', 15000);
            // the row is one row like a file's (task #27128): no decision buttons on it, its Answer opens the question, where the choices are
            assert.equal(await ev(`(${row}).querySelectorAll('button.inbox-offer, button.inbox-approve-action, button.inbox-deny-action').length`), 0, width + ': no decision buttons on the row');
            const ynRow = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(${JSON.stringify(yn)}))`;
            await waitFor(`!!(${ynRow})`, width + ': the yes/no question has a row', 15000);
            const D = `document.querySelector('dialog.inbox-ask-dialog[open]')`, offers = `[...(${D}?.querySelectorAll('.inbox-ask-offers-list button') || [])]`;
            const openFrom = async r => { const at = await ev(`(() => { const b = (${r}).querySelector('button[aria-label^="Answer the question of"]'); b.scrollIntoView({ block: 'center', behavior: 'instant' }); const x = b.getBoundingClientRect(); return { x: x.left + x.width / 2, y: x.top + x.height / 2, shown: !!x.width }; })()`);
                if (width === 390 && at.shown) { await client.Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] }); await client.Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
                else await ev(`(${r}).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
                await waitFor(`!!${D} && ${offers}.length > 0`, width + ': the question opens with its choices', 8000); };
            await openFrom(ynRow);
            assert.deepEqual(await ev(`${offers}.map(b => b.textContent.trim())`), ['Approve', 'Deny'], width + ': the yes/no question opens with Approve and Deny (task #25087)');
            await ev(`${D}.dispatchEvent(new Event('cancel', { cancelable: true })); true`); await waitFor(`!${D}`, width + ': the yes/no question closes', 4000);
            if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('node:fs'), { setTheme } = require('./helpers/contrast'); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); for (const theme of ['dark', 'light']) { await setTheme(ev, theme); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/ask-rows-${width}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } await setTheme(ev, 'dark'); }
            await openFrom(row);
            const labels = await ev(`${offers}.map(b => b.textContent.trim())`);
            assert.deepEqual(labels, ['Monday', 'Friday'], width + ': the opened question has the decision buttons, in order: ' + JSON.stringify(labels));
            const size = await ev(`(() => { const b = ${offers}[0]; const r = b.getBoundingClientRect(); return { h: r.height, w: r.width }; })()`);
            assert.ok(size.h >= 28 && size.w > 30, width + ': the button is a real target ' + JSON.stringify(size));
            const replies = async () => (await httpJson('GET', `/api/board/${B}/messages?subscriber_id=Day%20Picker`, undefined, tok)).data.filter(m => m.subscriber_id === 'Operator' && m.content.includes('Monday')).length;
            const before = await replies();
            if (width === 390) { // #20355: a DOM click bypasses the hit test and cannot catch a covering element.
                const tap = await ev(`(() => { const b = ${offers}.find(b => b.textContent.trim() === 'Monday'); b.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y); return { x, y, hit: !!hit && (hit === b || b.contains(hit)) }; })()`);
                assert.ok(tap.hit, '390: the centre of Monday is not covered: ' + JSON.stringify(tap));
                await client.Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: tap.x, y: tap.y }] });
                await client.Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] });
            } else await ev(`${offers}.find(b => b.textContent.trim() === 'Monday').click(); true`);
            await waitFor(`!(${row})`, width + ': the row goes after one click on the choice', 8000);
            await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, width + ': the question closes once answered', 4000);
            // The row left at once; the server closes the question when its claim route is done, so the list is read until it says closed (task #28094), and how long that took is printed.
            { const t0 = Date.now(); await ev(`window.__openClaim(); true`); await waitFor(`fetch('/api/operator-asks').then(r => r.json()).then(list => !list.some(a => a.board === ${JSON.stringify(B)} && a.id === ${JSON.stringify(id)}))`, width + ': the question is closed', 5000);
              console.log('INFO ' + width + ': the server closed the question ' + (Date.now() - t0) + ' ms after the row left'); }
            assert.equal((await replies()) - before, 1, width + ': the agent got the reply once');
            await waitFor(`[...document.querySelectorAll('.toast')].some(t => t.textContent.includes('Sent: Monday'))`, width + ': the toast says Sent: Monday', 4000);
            console.log('PASS one answer from the opened question at ' + width + (width === 390 ? ' by native centre touch' : ' by click'));
        }
        console.log('PASS inbox_ask_row_decision');
    } finally { try { await restoreLaunchNotice(evp); } catch (e) {} if (standIn) await standIn.stop().catch(() => {}); if (evp) await removeBoards(evp, [B]).catch(() => {}); if (client) await client.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
