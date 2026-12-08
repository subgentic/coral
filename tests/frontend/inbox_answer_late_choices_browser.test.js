// Task #25087 (Beta walk of v2.1.31, goal #387): an agent's question in Needs you showed no answer buttons at 1280 while the phone row had them (Red, Blue). Not the width: the agent's hook
// says "Wants to know: Pick a color" a moment before its terminal draws the menu, and the row's first read of the choices came in that moment, found none, and was kept for as long as the
// agent waited; a later page (the phone's) read the menu. The row reads the choices again while it finds none, so the buttons come once the menu is drawn, at 1280 and 390 alike, in the
// same place as a row that found them at once, and shown at rest on a computer as on a phone (they showed only on hover at 1280); once found it stops reading. Isolated dev server; the agent is mocked and its chat read is stubbed (no menu, then the menu).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__reads = 0; window.__menu = false;
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) { window.__reads++; const body = { messages: [], total: 0 };
                        if (window.__menu) body.prompt_options = { question: 'Pick a color', ask_id: 'ask-1', options: [{ n: 1, label: 'Red', action: 'select' }, { n: 2, label: 'Blue', action: 'select' }] };
                        return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })); }
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), board_job_title: 'Orchestrator', waiting_for_input: true, waiting_kind: 'permission', waiting_since: '2026-12-08T06:00:00Z', waiting_summary: 'Wants to know: Pick a color' });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, `${w}: the agent`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            // the row is drawn and its first read found no menu: the hook spoke before the terminal drew it
            await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && !!document.querySelector('#group-table-view .inbox-answers') && window.__reads >= 1`, `${w}: the row, read once`, 8000);
            assert.equal(await ev(`document.querySelectorAll('#group-table-view .inbox-answer').length`), 0, `${w}: no choices before the menu is drawn`);
            await ev(`window.__menu = true; true`); // the terminal draws Red and Blue
            await waitFor(`[...document.querySelectorAll('#group-table-view .inbox-answer')].map(b => b.textContent.trim()).join() === 'Red,Blue'`, `${w}: Red and Blue on the row once the menu is drawn`, 8000)
                .catch(async e => { await shot(`late-choices-${w}-missing`); throw new Error(`${e.message}: reads ${await ev('window.__reads')}, buttons ${await ev(`JSON.stringify([...document.querySelectorAll('#group-table-view .inbox-answers button')].map(b => b.textContent))`)}`); });
            // shown at rest, with no pointer over the row and nothing focused, as on a phone: at 1280 a question's choices showed only on hover (the Beta walk's screenshot)
            if (!mobile) await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: h - 5 });
            await ev(`document.activeElement && document.activeElement.blur(); true`);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#group-table-view .inbox-answer')].map(b => getComputedStyle(b).visibility)`), ['visible', 'visible'], `${w}: Red and Blue show at rest`);
            for (const theme of ['dark', 'light']) { await setTheme(ev, theme); await shot(`late-choices-${w}-${theme}`); } // the shots for the review, in both themes
            // once found, the row stops reading: no read for a while after the buttons came
            const at = await ev('window.__reads');
            await new Promise(r => setTimeout(r, 2500)); // sleep-ok: a quiet window in which no further read may happen
            assert.equal(await ev('window.__reads'), at, `${w}: no more reads once the choices are on the row`);
            // the buttons are the row's own answer buttons, where a row that found them at once has them: in the row, inside the screen
            const geo = await ev(`(() => { const tr = document.querySelector('#group-table-view :is(.nl-row,tr.dt-row)'), r = tr.getBoundingClientRect(); return [...tr.querySelectorAll('.inbox-answer')].map(b => { const q = b.getBoundingClientRect(); return { inside: q.top >= r.top - 1 && q.bottom <= r.bottom + 1 && q.left >= r.left - 1 && q.right <= Math.min(r.right, innerWidth) + 1, h: Math.round(q.height) }; }); })()`);
            for (const g of geo) { assert.ok(g.inside, `${w}: a choice is inside its row: ${JSON.stringify(geo)}`); if (mobile) assert.ok(g.h >= 44, `${w}: a 44 px target: ${g.h}`); }
        }
        console.log('PASS a question whose menu is drawn after the row first reads it gets its answer buttons, at 1280 and 390');
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e.stack || e.message); process.exit(1); });
