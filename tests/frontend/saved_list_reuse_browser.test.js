// Saved on the list base (task #25755, clean-up slice 6b): fillSavedLedger keeps the row of a saved item whose drawn facts did not change, and a click on it
// runs the new draw's callbacks; a changed item's row is built again; a kept row's time is the words of now; and the list a redraw leaves looks like one built fresh.
// saved_ledger.js is driven on its own in the page. 1280 px. Isolated dev server.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
        const r = await ev(`(async () => {
            const SL = await import(${S} + 'saved_ledger.js');
            const calls = [], out = {};
            const realNow = Date.now, at = new Date(realNow() - 30e3).toISOString();
            const facts = (tag, o = {}) => [
                { kind: 'message', key: 'm1', name: 'Saved one', label: 'Saved one', text: 'a saved line', at, open: () => calls.push('open1:' + tag), star: { on: false, run: () => calls.push('star1:' + tag) }, remove: { label: 'Remove', run: () => calls.push('rm1:' + tag) }, more: [], ...o },
                { kind: 'file', key: 'f2', name: 'plan.md', media: 'text/markdown', version: 2, at, open: () => calls.push('open2:' + tag), more: [{ label: 'Mark done', run: () => calls.push('done2:' + tag) }] },
            ];
            const host = document.createElement('div'); document.body.append(host);
            const fill = rows => SL.fillSavedLedger(host, rows, { phone: false });
            const row = k => host.querySelector('[data-row-key="' + k + '"]');
            fill(facts('a'));
            const n1 = row('m1'), n2 = row('f2');
            // the same facts with new callbacks: both rows kept, a click runs the new ones
            fill(facts('b'));
            out.keptBoth = row('m1') === n1 && row('f2') === n2;
            n1.querySelector('.ir-name').click(); n1.querySelector('[data-ir-ctl=star]')?.click();
            out.calls = calls.join(',');
            // one item changed (its tag): only its row is built again
            fill(facts('c', { tag: { text: 'Approved', tone: 'green' } }));
            out.changedRebuilt = row('m1') !== n1; out.otherKept = row('f2') === n2;
            out.status = row('m1').querySelector('.ir-status')?.textContent || '';
            // two hours later, the same facts: the kept rows' time says the words of now
            Date.now = () => realNow() + 2 * 3600e3;
            try {
                fill(facts('c', { tag: { text: 'Approved', tone: 'green' } }));
                out.times = [...host.querySelectorAll('.ir-row .ir-time')].map(t => t.textContent).join(',');
                // what the redraws left looks like the same list built fresh (the reuse marks aside)
                const fresh = document.createElement('div'); document.body.append(fresh);
                SL.fillSavedLedger(fresh, facts('c', { tag: { text: 'Approved', tone: 'green' } }), { phone: false });
                const shape = h => { const c = h.cloneNode(true); c.querySelectorAll('[data-ir-sig]').forEach(e => e.removeAttribute('data-ir-sig')); return c.innerHTML; };
                out.sameAsFresh = shape(host) === shape(fresh);
                fresh.remove();
            } finally { Date.now = realNow; }
            out.label = host.querySelector('.saved-ledger')?.getAttribute('aria-label');
            host.remove();
            return out; })()`);
        check(r.keptBoth, `the same facts keep both rows' nodes: ${JSON.stringify(r)}`);
        check(r.calls === 'open1:b,star1:b', `a kept row's open and star run the new draw's callbacks: ${JSON.stringify(r.calls)}`);
        check(r.changedRebuilt && r.otherKept && r.status.includes('Approved'), `a changed item's row is built again, the other kept: ${JSON.stringify(r)}`);
        check(r.times === '2h ago,2h ago', `a kept row's time is the words of now: ${JSON.stringify(r.times)}`);
        check(r.sameAsFresh, `the redrawn list looks like the same list built fresh: ${JSON.stringify(r)}`);
        check(r.label === 'Saved, 2', `the list's label counts the rows: ${JSON.stringify(r.label)}`);
    } finally { await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('saved_list_reuse_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
