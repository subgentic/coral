// #20101 (final walk, mock 390): a permission row whose words are "Wants to run: <command>" reads the same at 390 as at 1280: the lead (the Needs you list's title, "Backend Dev asked for permission" on the row library, mock v4, task #22474), the command on its own line
// (code.nl-command, the row's L3 line in mock v4) under it, drawn the same at both widths, said once. Failing-first at 390.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { openFolded } = require('./helpers/needs_ledger');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const T = '#group-table-view .needs-ledger', S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    const AGENT = { name: 'be', session_id: '00000001-0000-4000-8000-000000000001', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Backend Dev', working_directory: '/repo/be', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: rm -rf build', waiting_since: new Date(Date.now() - 120000).toISOString(), waits_on_this: { count: 1, top_title: 'Tag v2.1.1' } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const seen = {};
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(INBOX_WORLD);
            await ev(`window.__asks = [{ board: 'team-a', kind: 'ask', id: 1, asker: 'Writer', text: 'Q-end', at: new Date(Date.now() - 60000).toISOString() }]; (() => { const original = window.fetch; window.fetch = (url, opts = {}) => { if (new URL(String(url), location.origin).pathname === '/api/operator-asks') return Promise.resolve(new Response(JSON.stringify(window.__asks), { headers: { 'Content-Type': 'application/json' } })); return original(url, opts); }; })(); true`); // a second row makes the list cards, as a real inbox is
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); const m = await import(${S} + 'inbox_tab.js'); state.liveSessions = [${JSON.stringify(AGENT)}]; m.updateInboxTab(); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 2`, w + ': the permission row and the question', 15000); await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`); await ev(framesJs(8));
            await openFolded(ev, waitFor); await ev(framesJs(4)); // a closed permission row is one compact line (task #28842): the command shows once the row is opened
            await shot(`perm-${w}`);
            seen['x' + w] = await ev(`(() => { const tr = document.querySelector('${T} .nl-permission'), vis = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none'; return { waits: /waits on this/.test(tr.innerText), blocks: [...tr.querySelectorAll('.inbox-blocks')].filter(vis).length, helper: /Yes lets it run/.test(tr.innerText) }; })()`); // mock v3: a permission row has no 'waits on this' chip and no helper line (#20146)
            seen[w] = await ev(`(() => { const tr = document.querySelector('${T} .nl-permission'); const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; const code = tr.querySelector('code.nl-command'), lead = tr.querySelector('.nl-title'), cs = code && getComputedStyle(code); return { box: cs ? cs.display === 'block' && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' : null, onOwnLine: !!lead && !!code && (() => { const w = document.createTreeWalker(lead, NodeFilter.SHOW_TEXT), r = document.createRange(); let bottom = -Infinity; for (let n; (n = w.nextNode());) { r.selectNodeContents(n); for (const q of r.getClientRects()) bottom = Math.max(bottom, q.bottom); } return bottom <= code.getBoundingClientRect().top + 1; })() /* the words, not the box: a phone's title holds a 44 px tap target past its text */, once: (tr.innerText.match(/rm -rf build/g) || []).length, lead: vis(lead) && /^Backend Dev asked for permission$/.test(lead.textContent), code: vis(code) && code.scrollWidth <= code.clientWidth + 1 ? code.textContent : null, text: tr.textContent.replace(/\\s+/g, ' ') }; })()`);
        }
        assert.ok(seen[1280].lead && seen[1280].code === 'rm -rf build' && seen[1280].onOwnLine && seen[1280].once === 1, '1280: the lead and the command on its own line, said once: ' + JSON.stringify(seen[1280]));
        assert.ok(seen[390].lead && seen[390].code === 'rm -rf build' && seen[390].box === seen[1280].box && seen[390].onOwnLine && seen[390].once === 1, '390: the same lead, then the command on its own line, drawn as at 1280 (mock v4: the command is the row\'s L3 line at both widths), said once: ' + JSON.stringify([seen[390], seen[1280].box]));
        for (const w of [1280, 390]) assert.ok(!seen['x' + w].waits && seen['x' + w].blocks === 0 && !seen['x' + w].helper, w + ': no waits-on-this chip and no Yes helper line on a permission row: ' + JSON.stringify(seen['x' + w]));
        console.log('PASS needs_permission_text');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { try { await client.close(); } catch (_) {} }
})();
