// Task #24040: Dismiss leaves at once. From the row's own button, the Open question dialog and the row's More menu, the row is gone under 150 ms after the click
// although the machine takes 80 ms for each of its two writes (the stub: dismiss, then remove), and the pointer rests on the row. A refused Dismiss puts the row back with a message.
// Phone width: no resting pointer, same budget. The press-guard suites (needs_no_jump_on_hover, needs_hover_leave) keep the other side.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__multi = false; window.__dismissed = [];
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/dismiss-wait$/.test(url)) { const body = JSON.parse(o.body); window.__dismissed.push(body); const refuse = window.__refuse; return new Promise(done => setTimeout(() => { if (!refuse && body.remove) { window.__waiting = false; window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); } done(new Response(JSON.stringify(refuse ? { error: 'nope' } : body.remove ? { removed: true } : { ok: true, hidden: true }), { status: refuse ? 500 : 200, headers: { 'content-type': 'application/json' } })); }, 80)); }
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: { question: 'Pick a color:', ask_id: 'ask-1', multi: window.__multi, options: [{ n: 1, label: 'Red', action: 'select' }, { n: 2, label: 'Blue', action: 'select' }, { n: 3, label: 'Always pick Red from now on', action: 'select' }] } }), { headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__waiting = true; window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: window.__waiting, waiting_kind: window.__kind || 'permission', waiting_summary: 'Wants to know: Pick a color' });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, `${w}: the agent`, 8000);
            await ev(`window.__kind = 'permission'; window.__waiting = true; window.__multi = false; window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); true`);
            if (mobile) {
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, `${w}: Inbox in the view menu`, 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => import((window.__coralStatic || '/static/') + 'inbox_tab.js')).then(m => m.updateInboxTab()).then(() => true)`);
            const ROW = `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => /Pick a color/.test(r.textContent))`;
            const BUDGET = 150;
            const back = async label => { // the agent waits again: the row is there for the next flow
                await ev(`window.__waiting = true; window.__refuse = false; window.__dismissed = []; window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
                await waitFor(`!!(${ROW})`, `${w} ${label}: the row is there`, 10000);
                await new Promise(r => setTimeout(r, 700)); // sleep-ok: the table has settled, its buttons are armed
            };
            const watch = `window.__gone = null; window.__t0 = null; new MutationObserver(() => { if (window.__gone === null && window.__t0 !== null && !(${ROW})) window.__gone = performance.now(); }).observe(document.getElementById('group-table-view'), { childList: true, subtree: true });`;
            const measure = async (label, press) => {
                await back(label);
                await ev(`${watch} true`);
                await press();
                await waitFor(`window.__gone !== null`, `${w} ${label}: the row leaves`, 8000);
                const took = Math.round(await ev(`window.__gone - window.__t0`));
                assert.ok(took < BUDGET, `${w} ${label}: the row left ${took} ms after the click (budget ${BUDGET} ms)`);
                console.log(`   ${w} ${label}: row gone ${took} ms after the click`);
                await waitFor(`window.__dismissed.length >= 2`, `${w} ${label}: the machine was still asked (dismiss, then remove)`, 8000);
                await new Promise(r => setTimeout(r, 300)); // sleep-ok: the writes and the list read finish
            };
            const centre = sel => ev(`(() => { const b = (${ROW}).querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
            const click = async (p, hover) => { if (hover) { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await new Promise(r => setTimeout(r, 200)); } // sleep-ok: the pointer rests on it
                await ev(`window.__t0 = performance.now(); true`); await Input.dispatchMouseEvent({ type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 }); };
            // 1. the row's own Dismiss (a pointer rests on the row on a desktop)
            await back('row button');
            if (await ev(`!!(${ROW}).querySelector('.inbox-dismiss') && (${ROW}).querySelector('.inbox-dismiss').getClientRects().length > 0`)) {
                await measure('row button', async () => { const p = await centre('.inbox-dismiss'); await click(p, !mobile); });
            } else console.log(`   ${w}: the row has no Dismiss button of its own here (it is in the More menu)`);
            // 2. the row's More menu
            await measure('row menu', async () => {
                await ev(`(${ROW}).querySelector('.ir-more').click(); true`);
                await waitFor(`(() => { const t = (${ROW}).querySelector('.ir-more[aria-expanded=true]'), m = t && document.getElementById(t.getAttribute('aria-controls')); return !!m && [...m.querySelectorAll('[role=menuitem]')].some(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length); })()`, `${w}: the menu lists Dismiss`, 5000);
                await ev(`window.__t0 = performance.now(); (() => { const t = (${ROW}).querySelector('.ir-more[aria-expanded=true]'), m = document.getElementById(t.getAttribute('aria-controls')); [...m.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss').click(); })(); true`);
            });
            // 3. the Open question dialog
            await measure('dialog', async () => {
                await ev(`import((window.__coralStatic || '/static/') + 'inbox_agent_card.js').then(m => { m.openAgentCard({ ...window.__qaState.liveSessions[0], waiting_for_input: true, waiting_kind: 'permission' }); return true; })`);
                await waitFor(`!!document.querySelector('dialog.inbox-card-dialog .inbox-ask-buttons')`, `${w}: the dialog`, 8000);
                await ev(`window.__t0 = performance.now(); [...document.querySelectorAll('dialog.inbox-card-dialog .inbox-ask-buttons button')].find(b => b.textContent.trim() === 'Dismiss').click(); true`);
            });
            // 4. refused: the row is back, with a message
            await back('refused');
            await ev(`window.__refuse = true; true`);
            await ev(`(${ROW}).querySelector('.ir-more').click(); true`);
            await waitFor(`(() => { const t = (${ROW}).querySelector('.ir-more[aria-expanded=true]'), m = t && document.getElementById(t.getAttribute('aria-controls')); return !!m && [...m.querySelectorAll('[role=menuitem]')].some(b => b.textContent.trim() === 'Dismiss' && b.getClientRects().length); })()`, `${w}: the menu lists Dismiss`, 5000);
            await ev(`(() => { const t = (${ROW}).querySelector('.ir-more[aria-expanded=true]'), m = document.getElementById(t.getAttribute('aria-controls')); [...m.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Dismiss').click(); })(); true`);
            await waitFor(`window.__dismissed.length >= 1 && !!(${ROW}) && /Could not dismiss/.test(document.body.innerText)`, `${w}: a refused Dismiss puts the row back and says so`, 8000);
            console.log(`   ${w} ok`);
        }
        console.log('PASS Dismiss leaves the row at once from the row button, the More menu and the dialog; a refused one puts it back');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
