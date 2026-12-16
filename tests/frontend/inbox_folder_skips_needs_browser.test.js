// Task #27143: a caller that switches to the Inbox and names a folder in the same breath (a goal's "Open all Artifacts", the phone drawer's folders and Saved, Search
// all chats) got Needs you built first: the switch's show drew the folder it remembered (Needs you, with something waiting), and only then the named folder. On a busy
// Coral that first build kept the main thread busy for about 4 s at 4x CPU before the Artifacts folder started. With something waiting in Needs you: at 1280 a goal's
// Open all Artifacts and Search all chats, at 390 the drawer's Chats, and no Needs you row or toolbar is made on the way. Then Needs you named still draws its rows.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const NEEDS = '.needs-ledger, .nl-row, .inbox-needs-tabs, #inbox-needs-team, .needs-tools';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'skipneeds-' + Date.now().toString(36), MOD = `(window.__coralStatic || '/static/')`, failures = [];
    const check = (ok, msg) => { if (!ok) failures.push(msg); };
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const load = async () => { await Page.navigate({ url: BASE + '/?r=' + Math.random().toString(36).slice(2) }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    // every Needs you element added to the page from now on, by its class (the group table is outside #inbox-view)
    const watch = `(() => { window.__needsMade = []; const view = document.body; new MutationObserver(recs => { for (const r of recs) for (const n of r.addedNodes) { if (n.nodeType !== 1) continue; const hit = n.matches('${NEEDS}') ? n : n.querySelector('${NEEDS}'); if (hit) window.__needsMade.push(hit.className || hit.id); } }).observe(view, { childList: true, subtree: true }); return true; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load();
        const sub = await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Skip Asker', job_title: 'Developer' });
        assert.ok(sub.status < 300, 'subscribe: ' + JSON.stringify(sub));
        const ask = await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Skip Asker', content: '@Operator may I go on?', ask: true });
        assert.ok(ask.status < 300, 'the ask: ' + JSON.stringify(ask));
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await ev(`localStorage.clear(); sessionStorage.clear(); true`); // no remembered folder: the Inbox would open on Needs you, with something waiting
            await load();
            const waiting = await ev(`fetch('/api/operator-asks').then(r => r.json()).then(d => JSON.stringify(d).includes('may I go on')).catch(() => false)`);
            assert.ok(waiting, `${w}: the ask waits in Needs you`);
            const savedRow = `[...document.querySelectorAll('.nav-drawer-folder')].find(b => b.getClientRects().length && b.querySelector('.nav-drawer-label')?.textContent.trim() === 'Chats')`; // the phone starts on Agents: its drawer's Chats is the Inbox's All chats
            const cases = !mobile ? [
                ["a goal's Open all Artifacts", `import(${MOD} + 'inbox_tab.js').then(m => m.openInboxFolder ? m.openInboxFolder('artifacts') : (window.switchNavTab('hub-inbox'), m.selectInboxTab('artifacts'))).then(() => true)`, `!!document.querySelector('#group-table-view .inbox-artifacts-list, #group-table-view .inbox-artifacts-row')`],
                ['Search all chats (Ctrl+Shift+F)', `import(${MOD} + 'nav_keys.js').then(m => { m.searchAllChats(); return true; })`, `location.pathname.startsWith('/inbox/chats')`],
            ] : [
                ["the drawer's Chats", null, `location.pathname.startsWith('/inbox/chats')`],
            ];
            for (const [what, act, ready] of cases) {
                await load(); // the Inbox's sidebar module is loaded at start (the Coral opens on the Inbox), so the switch's own show runs before any later call could name the folder
                await ev(watch);
                if (act) await ev(act);
                else {
                    await ev(`[...document.querySelectorAll('[data-hamburger]:not([data-account])')].find(b => b.getClientRects().length).click(); true`);
                    await waitFor(`${savedRow} !== undefined`, `${w}: the drawer's Chats row`, 10000);
                    await ev(`${savedRow}.click(); true`);
                }
                await waitFor(ready, `${w}: ${what} opens its folder`, 15000);
                for (let i = 0; i < 4; i++) await ev(framesJs(6));
                const made = await ev(`window.__needsMade`);
                check(made.length === 0, `${w}: ${what} switched to the Inbox and built Needs you on the way: ${JSON.stringify(made.slice(0, 5))}`);
            }
            // Needs you, named the same way from the dashboard, still draws its rows
            await load();
            await ev(`import(${MOD} + 'inbox_tab.js').then(m => m.openInboxFolder ? m.openInboxFolder('needs') : (window.switchNavTab('hub-inbox'), m.selectInboxTab('needs'))).then(() => true)`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .nl-row, #group-table-view .ir-row')].some(r => r.textContent.includes('may I go on'))`, `${w}: Needs you named the same way shows the ask`, 15000);
            // a later switch with no folder named is not taken over by the earlier name
            await ev(`window.switchNavTab('analytics'); true`); await ev(framesJs(3));
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`!!document.querySelector('#group-table-view .nl-row, #group-table-view .ir-row')`, `${w}: the Inbox reopens on the folder last open (Needs you)`, 15000);
        }
        if (failures.length) { console.error('FAIL inbox_folder_skips_needs:\n  ' + failures.join('\n  ')); process.exitCode = 1; }
    } catch (e) { console.error('FAIL inbox_folder_skips_needs:', e.message); process.exitCode = 1; }
    finally { await removeBoards(ev, [B]); await client.close(); }
})();
