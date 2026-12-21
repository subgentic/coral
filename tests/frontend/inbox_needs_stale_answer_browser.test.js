// The empty Needs you says what the person just answered ("Answered: Yes, I trust this folder for A.") only until something newer happens: after a later request came and went, the old answer is not shown any more (#27950, beta walk 27943). 1280.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady('startup', 'liveList', 'settings');
        await ev(`(() => { window.__waiting = new Set(); const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), waiting_for_input: window.__waiting.has(a.session_id), waiting_kind: window.__waiting.has(a.session_id) ? 'needs_input' : null });
            window.__m.add('Alpha', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'sid-a' }); window.__m.add('Beta', 'B', 4, { sleeping: false, board_project: 'team-a', session_id: 'sid-b' }); return true; })()`);
        const push = () => ev(`(() => { window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => window.__m.entry(a))); return import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => { m.updateInboxTab(); return true; }); })()`);
        const wait = async (id, on) => { await ev(`window.__waiting.${on ? 'add' : 'delete'}(${JSON.stringify(id)}); true`); await push(); };
        const view = () => ev(`(document.getElementById('group-table-view') || document.body).textContent.replace(/\\s+/g, ' ').trim()`);
        await wait('sid-a', true);
        await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
        await waitFor(`document.getElementById('group-table-view')?.getClientRects().length > 0 && /Alpha/.test(document.getElementById('group-table-view').textContent)`, 'one request waiting', 10000).catch(async e => { throw new Error(e.message + ' :: ' + (await view()).slice(0, 300)); });
        // 1. answered: the list empties and says what was answered
        await ev(`document.dispatchEvent(new CustomEvent('coral:inbox-answered', { detail: { session_id: 'sid-a', said: 'Answered: Yes, I trust this folder for Alpha.' } })); true`);
        await wait('sid-a', false);
        await waitFor(`/Answered: Yes, I trust this folder for Alpha\\./.test(document.getElementById('group-table-view').textContent)`, 'the answer is said once the list is empty', 10000).catch(async e => { throw new Error(e.message + ' :: ' + (await view()).slice(0, 300)); });
        // 2. a newer request comes and is dealt with another way: the old answer is gone
        await wait('sid-b', true);
        await waitFor(`/Beta/.test(document.getElementById('group-table-view').textContent)`, 'the newer request is listed', 10000).catch(async e => { throw new Error(e.message + ' :: ' + (await view()).slice(0, 300) + ' :: ' + JSON.stringify(await ev('[...window.__waiting]'))); });
        await wait('sid-b', false);
        await waitFor(`/all caught up/.test(document.getElementById('group-table-view').textContent)`, 'empty again', 10000);
        const text = await view();
        if (/Answered: Yes, I trust this folder for Alpha/.test(text)) throw new Error('STALE the empty Needs you still says the old answer: ' + text.slice(0, 300));
        console.log('PASS');
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e.message || e); process.exit(1); });
