// A plain question (no answer buttons) never shows an error, and a failed read of buttons never blocks the reply (task #26312).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => {
            window.__m = await import((window.__coralStatic || '/static/') + 'operator_asks.js');
            window.__d = await import((window.__coralStatic || '/static/') + 'operator_ask_dialog.js');
            window.__mode = 'ok'; window.__lists = 0; window.__posts = [];
            const plain = { board: 'hub-team', kind: 'ask', id: 71, asker: 'Orchestrator', text: '@Operator Which account should it use?', at: '2026-12-14T00:00:00Z', buttons: [] }; // as the server sends a question with no choices (task #26312)
            const json = (x, status = 200) => Promise.resolve(new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } }));
            const orig = window.fetch.bind(window);
            window.fetch = (u, o = {}) => { const url = String(u);
                if (url === '/api/operator-asks') { if (/operator_ask_dialog\.js/.test(new Error().stack || '')) window.__lists++; /* count only the dialog's own read of choices: since 7e0c5fddba the Inbox's list read carries a timeout signal too, so a signal no longer tells them apart (serverFetch calls fetch in the same turn, so the dialog's module is on the stack) */ if (window.__mode === 'fail') return json({ error: 'boom' }, 500); if (window.__mode === 'hang') return new Promise((_, rej) => o.signal && o.signal.addEventListener('abort', () => rej(new DOMException('t', 'TimeoutError')))); return json([plain]); }
                if (url === '/api/board/hub-team/asks/71/answer' && o.method === 'POST') { window.__posts.push(JSON.parse(o.body)); return json({ id: 99 }); }
                return orig(u, o); };
            window.switchNavTab('hub-inbox'); await window.__m.refreshOperatorAsks(true); return true;
        })()`);
        const state = `(() => { const d = document.querySelector('dialog.inbox-ask-dialog'); return d ? { err: d.querySelector('.inbox-ask-err, [role=alert]')?.textContent || '', note: d.querySelector('#inbox-ask-shortcut')?.textContent || '' } : null; })()`;
        const open = row => ev(`window.__d.openAskDialog(${row}).then(() => true)`);
        const close = async () => { await ev(`(() => { document.querySelector('dialog.inbox-ask-dialog')?.remove(); return true; })()`); };
        // 1. a plain question taken from the list: no second read, no error
        await waitFor(`window.__m.operatorAsks().length === 1`, 'the plain question is listed', 8000);
        const before = await ev(`window.__lists`);
        await open(`window.__m.operatorAsks()[0]`);
        await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog')`, 'dialog open', 5000);
        await waitFor(`document.activeElement === document.querySelector('dialog.inbox-ask-dialog textarea')`, 'the reply box has focus', 5000); // the dialog asks for its choices in the same turn as it focuses the box: once focused, a read would already have been made
        assert.equal(await ev(`window.__lists`), before, 'the dialog makes no read of choices for a question with no choices');
        let s = await ev(state); assert.equal(s.err, '', 'no error on a plain question');
        await close();
        // 2. a stale row (buttons unknown) whose read fails: a plain note, the reply is not blocked
        for (const mode of ['fail', 'hang']) {
            await ev(`window.__mode = ${JSON.stringify(mode)}; window.__posts = []; AbortSignal.timeout = () => AbortSignal.abort ? (() => { const c = new AbortController(); setTimeout(() => c.abort(), 150); return c.signal; })() : undefined; true`);
            await open(`{ board: 'hub-team', kind: 'ask', id: 71, asker: 'Orchestrator', text: '@Operator Which account?', at: '2026-12-14T00:00:00Z' }`);
            await waitFor(`/Answer buttons could not be loaded/.test(document.querySelector('#inbox-ask-shortcut')?.textContent || '')`, mode + ': a plain note says the buttons did not load', 5000);
            s = await ev(state); assert.equal(s.err, '', mode + ': the red error line stays empty');
            assert.equal(await ev(`(() => { const t = document.querySelector('dialog.inbox-ask-dialog textarea'); t.value = 'Use the work account'; t.dispatchEvent(new Event('input', { bubbles: true })); return !([...document.querySelectorAll('dialog.inbox-ask-dialog button')].find(b => /Send reply/.test(b.textContent))?.disabled); })()`), true, mode + ': Send reply is enabled');
            await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog button')].find(b => /Send reply/.test(b.textContent)).click(); true`);
            await waitFor(`window.__posts.length === 1`, mode + ': the reply was sent', 5000);
            assert.equal(await ev(`window.__posts[0].content`), '@Orchestrator Use the work account');
            assert.equal(await ev(`'reply_to' in window.__posts[0]`), false, mode + ': the typed answer binds its question in the URL, not client JSON');
            await close();
        }
        console.log('PASS a plain question shows no error; a failed read of buttons is a note and the reply still sends');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
