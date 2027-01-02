// #30737: Collapse desktop chat composer Model & Thinking chips into the compact Options
// control when the chat pane itself is narrow (e.g. split-pane preview open beside chat),
// keeping the toolbar on a single row alongside Stop / + / Send, and expand back automatically
// when the pane widens. Drives real Chrome over CDP via agent_view_harness.js.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const S = `(window.__coralStatic || '/static/')`;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const shown = id => ev(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; })()`);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);

        // Stub models catalog so Options -> Model/Thinking menus can be exercised cleanly
        await ev(`(() => {
            const origFetch = window.fetch;
            window.fetch = (u, o) => {
                const url = String(u);
                if (url.includes('/api/agents/models')) {
                    return Promise.resolve(new Response(JSON.stringify({
                        models: [
                            { value: 'gemini-neon-medium', display_name: 'Gemini Neon (Medium)' },
                            { value: 'claude-sonnet-4-5', display_name: 'Sonnet 4.5' },
                        ],
                        thinking: ['low', 'medium', 'high'],
                    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                }
                if (url.includes('/api/sessions/live/') && url.endsWith('/model') && o && o.method === 'POST') {
                    window.__modelPosts = (window.__modelPosts || []);
                    window.__modelPosts.push(JSON.parse(o.body));
                    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 202, headers: { 'Content-Type': 'application/json' } }));
                }
                return origFetch(u, o);
            };
            return true;
        })()`);

        await ev(`window.__m.add('narrow-a', 'A', 3, { sleeping: false, session_id: 'narrow-a-id', working: true }); window.selectLiveSession('narrow-a', 'claude', 'narrow-a-id', 'local'); true`);
        await waitFor(`document.querySelector('#command-input')?.getClientRects().length > 0`, 'chat composer ready', 10000);
        await ev(`(async () => {
            const m = await import(${S} + 'model_chip.js');
            const s = { session_id: 'narrow-a-id', name: 'narrow-a', agent_type: 'claude', model: 'Gemini Neon (Medium)', thinking: '', thinking_actual: '', working: true };
            m.updateModelChip(s, 'local');
            document.getElementById('command-pane').dataset.stopNow = 'true';
            return true;
        })()`);
        await waitFor(`!document.getElementById('model-chip-bar').hidden && document.getElementById('model-chip-text').textContent.includes('Gemini Neon')`, 'wide desktop chips rendered', 5000);
        await ev(framesJs(3));

        // 1. Wide desktop (1440px, no split preview): full Model and Thinking chips visible on one row, Options hidden
        const wideDiag = await ev(`({ paneW: Math.round(document.getElementById('command-pane').getBoundingClientRect().width), compact: document.getElementById('model-chip-bar').classList.contains('composer-compact') })`);
        assert.equal(await shown('model-chip'), true, `wide desktop shows Model chip: ${JSON.stringify(wideDiag)}`);
        assert.equal(await shown('thinking-chip'), true, `wide desktop shows Thinking chip: ${JSON.stringify(wideDiag)}`);
        assert.equal(await shown('options-chip'), false, `wide desktop hides Options chip: ${JSON.stringify(wideDiag)}`);

        // 2. Narrow desktop chat pane (open split-pane preview column beside chat, keeping window at 1440px)
        // With left sidebar + right panel + 300px preview column, #command-pane narrows to ~330px:
        // too narrow for full Model + Thinking + buttons on one row, wide enough for compact Options + buttons on one row.
        await ev(`(() => {
            const col = document.getElementById('preview-column');
            col.style.display = 'flex';
            col.style.width = '300px';
            return true;
        })()`);
        await waitFor(`(() => { const o = document.getElementById('options-chip'); return !!o && o.getClientRects().length > 0; })()`, 'narrow desktop collapses chips to Options', 4000);
        await ev(framesJs(3));

        const narrow = await ev(`(() => {
            const R = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
            const tb = document.getElementById('command-toolbar');
            const opt = document.getElementById('options-chip');
            const stop = tb.querySelector('.btn-esc');
            const add = tb.querySelector('.btn-send-dropdown');
            const send = tb.querySelector('.btn-send');
            return {
                paneW: Math.round(document.getElementById('command-pane').getBoundingClientRect().width),
                tbH: Math.round(tb.getBoundingClientRect().height),
                opt: R(opt),
                stop: stop && stop.getClientRects().length ? R(stop) : null,
                add: add && add.getClientRects().length ? R(add) : null,
                send: R(send),
                modelShown: document.getElementById('model-chip').getClientRects().length > 0,
                thinkingShown: document.getElementById('thinking-chip').getClientRects().length > 0,
            };
        })()`);
        assert.equal(narrow.modelShown, false, 'narrow desktop hides full Model chip');
        assert.equal(narrow.thinkingShown, false, 'narrow desktop hides full Thinking chip');
        assert.ok(narrow.opt.w > 40 && narrow.opt.h > 20, `Options chip is visible: ${JSON.stringify(narrow)}`);
        const mid = r => (r.t + r.b) / 2;
        assert.ok(Math.abs(mid(narrow.opt) - mid(narrow.send)) <= 4, `Options and Send stay on ONE single row (no 3-row stacking): ${JSON.stringify(narrow)}`);
        if (narrow.stop) assert.ok(Math.abs(mid(narrow.opt) - mid(narrow.stop)) <= 4, `Options and Stop stay on ONE single row: ${JSON.stringify(narrow)}`);
        if (narrow.add) assert.ok(Math.abs(mid(narrow.opt) - mid(narrow.add)) <= 4, `Options and + stay on ONE single row: ${JSON.stringify(narrow)}`);
        assert.ok(narrow.opt.r <= narrow.send.l, `Options sits left of Send: ${JSON.stringify(narrow)}`);

        // 3. Clicking Options opens the sheet showing current Model and Thinking, unclipped inside the left column; keyboard works & choosing a Thinking level posts cleanly
        await ev(`document.getElementById('options-chip').click(); true`);
        await waitFor(`!document.getElementById('options-chip-menu').hidden`, 'Options sheet opens on narrow desktop', 3000);
        const sheet = await ev(`(() => {
            const m = document.getElementById('options-chip-menu');
            const mr = m.getBoundingClientRect();
            const col = document.querySelector('.live-left-column').getBoundingClientRect();
            return {
                expanded: document.getElementById('options-chip').getAttribute('aria-expanded'),
                items: [...m.querySelectorAll('[role=menuitem]')].map(b => b.textContent.trim()),
                focus: document.activeElement?.dataset?.optionsOpen || '',
                clipped: mr.left < col.left - 1 || mr.right > col.right + 1 || mr.top < 0,
            };
        })()`);
        assert.equal(sheet.expanded, 'true', 'aria-expanded is true while Options sheet is open');
        assert.ok(sheet.items[0]?.includes('Model:') && sheet.items[0]?.includes('Gemini Neon'), `Options sheet shows current Model: ${JSON.stringify(sheet.items)}`);
        assert.equal(sheet.items[1], 'Thinking: Default', `Options sheet shows current Thinking: ${JSON.stringify(sheet.items)}`);
        assert.equal(sheet.focus, 'model', 'keyboard focus moves to first Options item');
        assert.equal(sheet.clipped, false, `Options sheet is not clipped by narrow left column: ${JSON.stringify(sheet)}`);

        // Escape closes Options sheet and returns focus to #options-chip
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape' });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape' });
        await waitFor(`document.getElementById('options-chip-menu').hidden`, 'Escape closes Options sheet', 3000);
        assert.equal(await ev(`document.activeElement?.id`), 'options-chip', 'Escape returns focus to Options button');

        // Re-open Options -> choose Thinking -> pick High -> sends live switch and returns focus to Options
        await ev(`document.getElementById('options-chip').click(); true`);
        await waitFor(`!document.getElementById('options-chip-menu').hidden`, 'Options sheet re-opens', 3000);
        await ev(`document.querySelector('#options-chip-menu [data-options-open="thinking"]').click(); true`);
        await waitFor(`!document.getElementById('thinking-chip-menu').hidden && document.querySelectorAll('#thinking-chip-menu .model-chip-item').length >= 3`, 'Thinking menu opens from Options sheet', 4000);
        await ev(`document.querySelector('#thinking-chip-menu [data-level="high"]').click(); true`);
        await waitFor(`(window.__modelPosts || []).length === 1`, 'choosing Thinking level posts switch', 4000);
        assert.equal(await ev(`window.__modelPosts[0].thinking`), 'high', 'selected thinking level sent');
        assert.equal(await ev(`document.activeElement?.id`), 'options-chip', 'focus returns to Options chip after picking');

        // 4. Re-open Options then close preview pane (widen chat pane back) -> full chips reappear automatically, Options sheet closes
        await ev(`document.getElementById('options-chip').click(); true`);
        await waitFor(`!document.getElementById('options-chip-menu').hidden`, 'Options open before widening', 3000);
        await ev(`(() => {
            const col = document.getElementById('preview-column');
            col.style.display = 'none';
            col.style.width = '';
            return true;
        })()`);
        await waitFor(`document.getElementById('model-chip').getClientRects().length > 0 && document.getElementById('options-chip').getClientRects().length === 0`, 'widening pane restores full Model & Thinking chips', 4000);
        assert.equal(await shown('thinking-chip'), true, 'Thinking chip reappears after widening');
        assert.equal(await ev(`document.getElementById('options-chip-menu').hidden`), true, 'Options menu closes when expanding back');
        assert.equal(await ev(`document.getElementById('options-chip').getAttribute('aria-expanded')`), 'false', 'aria-expanded resets on expand-back');

        console.log('PASS composer_narrow_options_browser: narrow desktop collapses to 1-row Options, sheet changes Thinking, widening restores full chips');
    } finally {
        try { client.close(); } catch {}
    }
})().catch(e => { console.error(e); process.exit(1); });
