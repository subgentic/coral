// A yes/no question (coral-board post --ask ... --yes-no) shows Approve and Deny on its Needs you row whatever its length (task #25872, the Windows team's v2.1.38 check: a 6-point plan question showed only
// Answer, and their Operator sat 22 min twice). The #19833 Security MUST stays: the row shows every word of it (about 12 lines, scrolled in place), and a question the server itself cut keeps only Answer.
// Task #27128 (the Operator 2026-12-16: question rows as tall as any other): Approve and Deny, and every word, are in the question the row's Answer opens, not on the row; the row is one
// line with Answer (a question the server cut still has no Approve or Deny on its row). Real server and a stood-in agent; 1280 and 390 px.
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
    const B = 'yl-' + Date.now().toString(36);
    let standIn = null, client = null, evp = null;
    try {
        const c = await connect(); client = c.client; const { Page, Emulation, ev, waitFor, PRELOAD, install } = c; evp = ev;
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const S = `(window.__coralStatic || '/static/')`;
        const person = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        standIn = await launchStandIn(httpJson, { displayName: 'Plan Asker' });
        if (!standIn.sid) throw new Error('no stand-in agent: ' + standIn.diag);
        const tok = { 'X-Coral-Session-Token': standIn.token };
        const liveList = await (await fetch(BASE + '/api/sessions/live')).json().catch(() => []);
        const live = (Array.isArray(liveList) ? liveList : liveList.sessions || []).find(x => x.session_id === standIn.sid) || {};
        assert.ok(live.agent_type, 'the stand-in is in the live list');
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Plan Asker', job_title: 'Writer', session_name: `${live.agent_type}-${standIn.sid}` })).status < 300);
        assert.ok((await person('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Operator', job_title: 'Operator' })).status < 300);
        const ask = async (text, buttons) => { const r = await httpJson('POST', `/api/board/${B}/messages`, { subscriber_id: 'Plan Asker', content: text, ask: true, buttons }, tok); assert.equal(r.status, 200, JSON.stringify(r)); return r.data.id; };
        const mine = async () => (await person('GET', '/api/operator-asks')).data.filter(a => a.board === B);

        const plan = n => `@Operator Approve plan ${n}?\n` + [1, 2, 3, 4, 5, 6].map(i => `${i}. Step ${i} of plan ${n}: ${'words that make a long point '.repeat(4).trim()}.`).join('\n'); // Coral's own shape: a summary line, then one point per line (868 characters)
        for (const width of [1280, 390]) {
            const long = plan(width), short = `@Operator Ship notes ${width}?\n1. Tag after the gate.\n2. Notes in the tag.`, cut = `@Operator Merge cut ${width}?\n` + Array.from({ length: 40 }, (_, i) => `${i + 1}. ${'a point with words to read. '.repeat(5).trim()}`).join('\n'); // over the 4,096 characters the Operator's list carries, in lines a post may have
            assert.ok(long.length > 500, 'the plan is longer than the row preview: ' + long.length);
            const ids = {}; for (const [k, t] of Object.entries({ long, short, cut })) ids[k] = await ask(t, ['Yes=reply', 'No=reply']);
            const cutAsk = (await mine()).find(a => a.id === ids.cut);
            assert.ok(cutAsk && cutAsk.cut, width + ': the server cut the 5,000-character question: ' + JSON.stringify(cutAsk && { cut: cutAsk.cut, len: cutAsk.text.length }));
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
            await Emulation.setTouchEmulationEnabled({ enabled: width < 768 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
            const rowOf = first => `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(${JSON.stringify(first)}))`;
            const onRow = row => ev(`(() => { const r = ${row}; return { yn: [...r.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^(Approve|Deny)$/.test(t)), answer: [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].filter(b => b.textContent.trim() === 'Answer').length, box: !!r.querySelector('.nl-question-box') }; })()`);
            const L = rowOf(`Approve plan ${width}?`), Sh = rowOf(`Ship notes ${width}?`), C = rowOf(`Merge cut ${width}?`);
            await waitFor(`!!(${L}) && !!(${Sh}) && !!(${C})`, width + ': the three questions have rows', 15000);
            const got = { long: await onRow(L), short: await onRow(Sh), cut: await onRow(C) };
            for (const k of ['long', 'short', 'cut']) assert.deepEqual(got[k], { yn: [], answer: 1, box: false }, width + `: the ${k} question is one row with Answer, no Approve or Deny and no box on it: ` + JSON.stringify(got));
            const opened = async row => { await ev(`[...(${row}).querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].find(b => b.textContent.trim() === 'Answer').click(); true`);
                await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-text')`, width + ': the question opens', 8000);
                return ev(`(() => { const d = document.querySelector('dialog.inbox-ask-dialog[open]'); return { text: d.querySelector('.inbox-ask-text').textContent, yn: [...d.querySelectorAll('.inbox-ask-offers-list button')].map(b => b.textContent.trim()) }; })()`); };
            const box = await opened(L);
            assert.ok(box.text.includes(`Step 1 of plan ${width}`) && box.text.includes(`Step 6 of plan ${width}`), width + ': the opened 6-point question says every word: ' + JSON.stringify(box.text.slice(-200)));
            assert.deepEqual(box.yn, ['Approve', 'Deny'], width + ': the opened 6-point question has Approve and Deny (task #25872): ' + JSON.stringify(box));
            if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('node:fs'); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/yesno-long-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            if (width === 1280) { // Approve in the opened question answers Yes in one more click
                await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog[open] .inbox-ask-offers-list button')].find(b => b.textContent.trim() === 'Approve').click(); true`);
                await waitFor(`!(${L})`, '1280: the row goes after Approve', 8000);
                await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, '1280: the question closes after Approve', 8000);
                assert.ok(!(await mine()).some(a => a.id === ids.long), '1280: the question is closed');
            } else await ev(`document.querySelector('dialog.inbox-ask-dialog[open]').close(); true`);
            const sh = await opened(Sh); await ev(`document.querySelector('dialog.inbox-ask-dialog[open]').close(); true`);
            assert.deepEqual(sh.yn, ['Approve', 'Deny'], width + ': a short multi-line one has Approve and Deny when opened too: ' + JSON.stringify(sh));
            console.log(`PASS ${width}: ${JSON.stringify(got)} opened ${JSON.stringify(box.yn)}`);
        }
        console.log('PASS inbox_yesno_long');
    } finally { try { await restoreLaunchNotice(evp); } catch (e) {} if (standIn) await standIn.stop().catch(() => {}); if (evp) await removeBoards(evp, [B]).catch(() => {}); if (client) await client.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
