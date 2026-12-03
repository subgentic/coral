// Send now says Sent only when the agent has the messages (beta walk 8, task #23579): the server answers sent once it has typed the board notice into the agent's terminal, but a screen
// over the agent's input (a hook browser, a menu) can take those keys, and the walk saw "Sent now" while the held messages and the draft were still shown. Typed is said as typed; Sent follows
// only when the agent's unread count falls; if it does not within the wait, the Options panel and a toast say the messages are still held, why that may be, and the way out (Show terminal).
// At 1280 and 390 px. Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`window.__m.add('held-agent', 'A', 3, { sleeping: false }); window.__m.add('other-agent', 'B', 3, { sleeping: false }); true`);
            await waitFor(`['held-agent-id', 'other-agent-id'].every(id => (window._coralGetLiveSessions() || []).some(r => r.session_id === id))`, 'the agent rows', 8000);
            await ev(`window.selectLiveSession('held-agent', 'claude', 'held-agent-id', 'local'); true`);
            await waitFor(`!!document.getElementById('composer-waiting-notice')`, 'the agent view', 8000);
            const feed = (unread, id = 'held-agent-id') => ev(`(() => { const rows = window._coralGetLiveSessions().map(r => r.session_id === '${id}' ? { ...r, board_unread: ${unread}, skipped_send: null } : r); window._coralSetLiveSessions(rows);
                return import(${S} + 'waiting.js').then(m => { return Promise.resolve(m.syncWaitingNotice(rows.find(r => r.session_id === '${id}'))).then(() => true); /* the first notice loads its module (task #24022) */ }); })()`);
            const open = async (name, id, unread) => { await ev(`window.selectLiveSession('${name}', 'claude', '${id}', 'local'); true`); await sleep(500); await feed(unread, id); }; // sleep-ok: a selection settles over frames (as waiting_notice)
            const toasts = () => ev(`[...document.querySelectorAll('#notices .toast')].map(t => t.textContent.trim())`);
            const clearToasts = () => ev(`document.querySelectorAll('#notices .toast').forEach(t => t.remove()); true`);
            await feed(3);
            // the server typed the notice (sent: true); the list answers with the three messages
            await ev(`window.__realFetch = window.__realFetch || window.fetch; window.fetch = (u, o) => { const s = String(u); if (s.includes('/waiting')) { const body = s.includes('/waiting/send') ? { ok: true, sent: true } : { board: 'b', unread: 3, messages: [{ id: 1, sender: 'Orch', at: '2026-12-01T11:40:00Z', text: 'claim task #1' }] }; return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })); } return window.__realFetch(u, o); }; true`);
            await ev(`import(${S} + 'waiting_send.js').then(m => { m.sendConfirm.ms = 1500; return true; }).catch(() => false)`);
            await ev(`document.getElementById('composer-waiting-list').click(); true`);
            await waitFor(`!document.getElementById('composer-waiting-detail').hidden`, 'the Options panel', 4000);

            // 1. typed, and the agent never reads them (a screen over its input took the keys)
            await clearToasts();
            await ev(`document.getElementById('composer-waiting-send').click(); true`);
            await waitFor(`document.querySelectorAll('#notices .toast').length > 0`, 'the answer to Send now', 4000);
            let said = await toasts();
            check(`${tag}: a typed send does not say Sent: it says it was typed and that Sent waits for the agent to read them`, said.length && said.every(t => !/^Sent\b/.test(t)) && said.some(t => /^Typed into the agent's terminal/.test(t) && /reads them/.test(t)), JSON.stringify(said));
            await waitFor(`!!document.getElementById('composer-waiting-held')`, 'the held line after the wait', 6000);
            const held = await ev(`(() => { const p = document.getElementById('composer-waiting-held'), d = document.getElementById('composer-waiting-detail'), r = p.getBoundingClientRect();
                return { text: p.textContent, role: p.getAttribute('role'), inPanel: d.contains(p), first: p.previousElementSibling === document.getElementById('composer-waiting-title'), onScreen: r.left >= 0 && r.right <= innerWidth + 1 && r.height > 0, line: document.getElementById('composer-waiting-text').textContent, send: !document.getElementById('composer-waiting-send').hidden, terminal: !!d.querySelector('[data-on-click=terminal-view-open]'), toasts: [...document.querySelectorAll('#notices .toast')].map(t => t.textContent.trim()), fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 }; })()`);
            check(`${tag}: unread unchanged after the wait: the Options panel says still held, why, and the way out (Show terminal, then Send now), first in the panel and on screen`, /^Still held: the agent has not read them\./.test(held.text) && /open over its input/.test(held.text) && /Show terminal/.test(held.text) && /Send now/.test(held.text) && held.role === 'status' && held.inPanel && held.first && held.onScreen && held.terminal && held.fits, JSON.stringify(held));
            check(`${tag}: the messages are still said to wait, Send now is still offered, and a toast says still held; nothing says Sent`, held.line === '3 team messages waiting' && held.send && held.toasts.some(t => /^Still held/.test(t)) && held.toasts.every(t => !/^Sent\b/.test(t)), JSON.stringify(held));

            // 1b. the held line is agent A's: opening agent B (2 unread of its own) does not show it; back on A it is there again
            await feed(3, 'other-agent-id');
            await open('other-agent', 'other-agent-id', 2);
            const onB = await ev(`({ held: !!document.getElementById('composer-waiting-held'), line: document.getElementById('composer-waiting-text').textContent })`);
            check(`${tag}: on another agent with its own unread messages, A's held line is gone`, !onB.held && onB.line === '2 team messages waiting', JSON.stringify(onB));
            await open('held-agent', 'held-agent-id', 3);
            const backA = await ev(`(() => { const p = document.getElementById('composer-waiting-held'); return p ? p.textContent : null; })()`);
            check(`${tag}: back on A, its held line is there again`, /^Still held: the agent has not read them\./.test(backA || ''), JSON.stringify(backA));
            if (await ev(`document.getElementById('composer-waiting-detail').hidden`)) { await ev(`document.getElementById('composer-waiting-list').click(); true`); await waitFor(`!document.getElementById('composer-waiting-detail').hidden`, 'the Options panel again', 4000); }

            // 2. typed, and the agent reads them: Sent, and no held line
            await clearToasts();
            await ev(`document.getElementById('composer-waiting-send').click(); true`);
            await waitFor(`[...document.querySelectorAll('#notices .toast')].some(t => /^Typed/.test(t.textContent.trim()))`, 'the typed answer', 4000);
            check(`${tag}: a new Send now takes the held line away while it waits`, await ev(`!document.getElementById('composer-waiting-held')`));
            await clearToasts();
            await feed(1);
            await waitFor(`document.querySelectorAll('#notices .toast').length > 0`, 'the progress toast', 4000);
            said = await toasts();
            check(`${tag}: 3 to 1 unread is progress, not Sent: it says how many were read and how many are still held`, said.some(t => /^The agent read 2; 1 still held\./.test(t)) && said.every(t => !/^Sent\b/.test(t)), JSON.stringify(said));
            await clearToasts();
            await feed(0);
            await waitFor(`document.querySelectorAll('#notices .toast').length > 0`, 'the Sent toast', 4000);
            said = await toasts();
            check(`${tag}: all read: now it says Sent`, said.some(t => t === 'Sent: the agent read its team messages.'), JSON.stringify(said));
            await sleep(2000); // sleep-ok: the wait (1.5 s here) must pass with no held line or toast after the agent read them
            const after = await ev(`({ held: !!document.getElementById('composer-waiting-held'), toasts: [...document.querySelectorAll('#notices .toast')].map(t => t.textContent.trim()) })`);
            check(`${tag}: once read, the wait ends quietly: no held line, no Still held toast`, !after.held && after.toasts.every(t => !/^Still held/.test(t)), JSON.stringify(after));
            await ev(`window.fetch = window.__realFetch; true`);
        }
    } finally { await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} send confirm checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
