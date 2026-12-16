// Task #27058 (Beta Tester 1's desktop walk, task #27014): Inbox > Saved, scroll down, open a saved message, agents post while it is open (the list is drawn again behind the page),
// come back with Esc, the page's '← Saved' or the browser's Back: the list is where it was, the opened row at the same height on the screen (it was at 0 in 3 of 4 returns), and Back
// lands on Saved, not on Needs you. At 1280 and 390. The saved list is stubbed in the page; new saved messages come in at the top while the message is open.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { OPEN_INBOX_SAVED } = require('./helpers/open_inbox_saved');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    let checked = 0;
    const failures = [], T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, PICK = 'What the agent said in note 14';
    const row = `[...document.querySelectorAll('${T} .sl-row')].find(r => r.querySelector('.ir-name')?.textContent.trim() === ${JSON.stringify(PICK)})`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            for (const how of mobile ? ['arrow', 'back'] : ['esc', 'arrow', 'back']) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`(() => { const original = window.fetch, now = Date.now(), json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
                    const item = (id, i) => ({ id, kind: 'agent', ref: 'sess-' + id, key: String(id).padStart(20, '0'), title: 'Saved note ' + i, snippet: 'What the agent said in note ' + i, agent_type: 'claude', saved_at: new Date(now - i * 60000).toISOString(), said_at: new Date(now - i * 60000 - 5000).toISOString() });
                    const st = window.__sv = { items: Array.from({ length: 40 }, (_, i) => item(1000 + i, i)), next: 1, item };
                    window.fetch = async (url, o = {}) => { const u = new URL(String(url?.url || url), location.href), p = u.pathname, m = (o.method || 'GET').toUpperCase();
                        if (p === '/api/saved' && m === 'GET') return json({ items: st.items, open: st.items.length, done: 0 });
                        if (/^\\/api\\/saved\\/\\d+\\/message$/.test(p)) return json({ text: 'The whole message.', partial: false, reason: '' });
                        return original(url, o); };
                    T.state.settings = { ...T.state.settings, inbox_welcome: 'off' }; return import(${S} + 'saved.js').then(m => m.loadSaved()).then(() => true); })()`);
                await ev(OPEN_INBOX_SAVED);
                await waitFor(`document.querySelectorAll('${T} .sl-row').length >= 40 && !!(${row})`, 'the saved list', 15000);
                await ev(`document.fonts.ready.then(() => true)`); await ev(framesJs(8));
                const before = await ev(`(() => { const r = ${row}, sc = document.getElementById('group-table-view'); r.scrollIntoView({ block: 'center', behavior: 'instant' }); return { y: Math.round(r.getBoundingClientRect().top), scroll: Math.round(sc.scrollTop), path: location.pathname }; })()`);
                if (before.scroll < 300) failures.push(`${w} ${how}: the opened row is not well down the list (${JSON.stringify(before)})`);
                await ev(`(${row}).querySelector('.ir-name').click(); true`);
                await waitFor(`!!document.querySelector('#inbox-page:not([hidden]) .wf-item-title')`, 'the saved message page', 8000);
                // agents post while it is open: three messages saved at the top, read while the page is open
                await ev(`(() => { const st = window.__sv; for (let i = 0; i < 3; i++) st.items.unshift(st.item(5000 + st.next, -(st.next++))); document.dispatchEvent(new CustomEvent('coral:saved-changed')); return true; })()`);
                await waitFor(`import(${S} + 'saved.js').then(m => m.savedView().shown.length === 43)`, 'the new saved messages read while the page is open', 8000);
                await ev(framesJs(10));
                if (how === 'esc') { await ev(`document.querySelector('#inbox-page .wf-item-title')?.focus(); true`); await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); }
                else if (how === 'arrow') await ev(`[...document.querySelectorAll('#inbox-page .back-link')].find(b => b.getClientRects().length).click(); true`);
                else await ev(`history.back(); true`);
                const back = await ev(`new Promise(done => { const t = performance.now(); const look = () => { const p = document.getElementById('inbox-page'); if (p?.hidden || performance.now() - t > 4000) return done(!!p?.hidden); ${framesJs(1)}.then(look); }; look(); })`);
                if (!back) { failures.push(`${w} ${how}: the saved message page did not close`); continue; }
                await ev(framesJs(30));
                const after = await ev(`(() => { const r = ${row}, sc = document.getElementById('group-table-view'); return { y: r ? Math.round(r.getBoundingClientRect().top) : null, scroll: Math.round(sc.scrollTop), group: sc.dataset.group, path: location.pathname, tab: document.body.getAttribute('data-nav-tab') }; })()`);
                console.log(`${w} ${how}: ${JSON.stringify({ before, after })}`); checked++;
                if (after.group !== 'hub-inbox:saved' || after.tab !== 'hub-inbox') failures.push(`${w} ${how}: came back to ${after.tab} ${after.group} ${after.path}, not Saved`);
                else if (after.y == null || Math.abs(after.y - before.y) > 1) failures.push(`${w} ${how}: the opened row moved ${after.y == null ? '(not shown)' : after.y - before.y} px (scroll ${before.scroll} -> ${after.scroll})`);
            }
        }
        if (checked !== 5 && !failures.length) failures.push(`only ${checked} of the 5 returns were checked`);
        if (failures.length) { console.error('FAIL\n' + failures.join('\n')); process.exitCode = 1; } else console.log('PASS saved_return_keeps_place');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
