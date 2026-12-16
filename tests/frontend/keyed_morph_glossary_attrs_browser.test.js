// Task #27039 (UI Accessibility on task #26982): a board row whose opening tag changes while a post arrives (the row was opened: its markup gains mb-open) is kept by the keyed morph,
// and keeps what the glossary set on it at run time: the classes glossary-item and glossary-opened (the hover underline of its words) and data-glossary-selection, so its mouseup
// listener is not added a second time. The agent page's Board panel, 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const S = "(window.__coralStatic || '/static/')";
// counts the mouseup listeners added to each element
const COUNT_MOUSEUP = `(() => { const add = EventTarget.prototype.addEventListener; const n = new WeakMap(); window.__mouseups = el => n.get(el) || 0;
    EventTarget.prototype.addEventListener = function (t, f, o) { if (t === 'mouseup') n.set(this, (n.get(this) || 0) + 1); return add.call(this, t, f, o); }; })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'gattrs-' + Date.now().toString(36), problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const api = async (p, body) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(r.status < 300, `${p}: ${r.status}`); return r.json().catch(() => ({})); };
    const post = i => api(`/api/board/${B}/messages`, { subscriber_id: 'Writer', content: `Post ${i}: the next slice is ready for the gate.` });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: COUNT_MOUSEUP });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        let total = 0; for (; total < 20; total++) await post(total);
        for (const [w, mobile, dock] of [[1280, false, 420], [390, true, 390]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(async () => { const view = document.getElementById('live-session-view'); if (view) view.style.display = ''; try { localStorage.setItem('coral.board.view', 'table'); } catch {}
                let p = document.getElementById('agentic-panel-board'); if (!p) { p = document.createElement('div'); p.id = 'agentic-panel-board'; } document.body.append(p); p.classList.add('active'); p.hidden = false;
                p.style.cssText = 'display:flex;flex-direction:column;position:fixed;top:0;right:0;bottom:0;width:${dock}px;z-index:50;background:var(--bg-primary)';
                (await import(${S} + 'render.js')).showBoardChatTab('${B}'); return true; })()`);
            const ROWS = `document.querySelectorAll('#board-panel-msgs > .mb-message')`;
            await waitFor(`${ROWS}.length >= 15`, `${w}: the panel's rows`, 20000);
            // open a row: its words are marked, the glossary marks the row itself
            await ev(`window.__row = ${ROWS}[5]; window.__row.querySelector('.mb-row-toggle').click(); true`);
            await waitFor(`window.__row.matches('.mb-open.glossary-item') && !!window.__row.querySelector('.glossary-word') && window.__row.dataset.glossarySelection === '1'`, `${w}: the open row marked`, 10000, `({ cls: window.__row.className, sel: window.__row.dataset.glossarySelection })`);
            const before = await ev(`({ cls: window.__row.className, ups: window.__mouseups(window.__row) })`);
            // a post arrives: the open row's markup now carries mb-open, so its opening tag changed
            const was = await ev(`${ROWS}.length`); await post(total++);
            await waitFor(`${ROWS}.length > ${was}`, `${w}: the post in the panel`, 12000);
            await ev(framesJs(30));
            const after = await ev(`(r => ({ same: r.isConnected, cls: r.className, sel: r.dataset.glossarySelection || '', ups: window.__mouseups(r), words: r.querySelectorAll('.glossary-word').length }))(window.__row)`);
            console.log(`MEASURE ${w}: before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
            check(after.same, `${w}: the open row keeps its node`, after);
            check(/\bglossary-item\b/.test(after.cls) && /\bmb-open\b/.test(after.cls) && (!/\bglossary-opened\b/.test(before.cls) || /\bglossary-opened\b/.test(after.cls)), `${w}: the row keeps its glossary classes (the hover underline)`, { before: before.cls, after: after.cls });
            check(after.sel === '1', `${w}: the row keeps data-glossary-selection`, after);
            check(after.ups === 1, `${w}: the row has one mouseup listener`, { before: before.ups, after: after.ups });
        }
        assert.deepEqual(problems, [], 'a row the keyed morph keeps keeps its glossary attributes');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS a kept row keeps its glossary classes, data-glossary-selection and one mouseup listener');
})().catch(e => { console.error(e); process.exit(1); });
