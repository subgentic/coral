// Activity on the list base (task #25755, clean-up slice 6b): with the folder's x.listHost, ledger() keeps each day's list and the row of a record whose drawn facts
// did not change, and a click on it runs the new draw's callbacks; a changed record's row is built again; the drawn list looks like one built without reuse.
// Also: patchRows on a list with a column head (ir-head) says "nothing changed" for the same rows. 1280 px. Isolated dev server.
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
            const L = await import(${S} + 'activity_ledger.js'), LB = await import(${S} + 'list_base.js'), LM = await import(${S} + 'list_row_modes.js');
            const out = {}, calls = [], now = Date.now(), at = n => new Date(now - n).toISOString();
            const recs = (o = {}) => [
                { id: 1, action: 'approve', item_kind: 'file', title: 'one.md', at: at(1e3), team: 'alpha', ...o },
                { id: 2, action: 'answer', item_kind: 'question', item_id: '7', title: 'Which one?', note: 'The first', at: at(2e3), team: 'alpha' },
                { id: 3, action: 'approve', item_kind: 'file', title: 'old.md', at: at(3 * 86400e3), team: 'alpha' },
            ];
            const x = tag => ({ label: 'Activity, 3', parts: r => ({ did: 'Approved', on: r.title, detail: r.note || '', about: '' }), opens: () => true, openRow: r => calls.push(r.id + ':' + tag),
                fromWords: () => '', keyOf: r => String(r.id), moreFor: () => [], teamWords: r => r.team });
            const host = {}, wrap = document.createElement('div'); document.body.append(wrap);
            const draw = (rows, tag) => { const box = L.ledger(rows, { ...x(tag), listHost: host }, { now }); wrap.replaceChildren(box); return box; };
            const row = k => wrap.querySelector('.al-row[data-row-key="' + k + '"]');
            draw(recs(), 'a');
            const n1 = row('1'), n2 = row('2'), n3 = row('3');
            out.days = wrap.querySelectorAll('.al-list').length;
            draw(recs(), 'b');
            out.kept = row('1') === n1 && row('2') === n2 && row('3') === n3;
            n1.querySelector('.ir-name')?.click();
            out.calls = calls.join(',');
            draw(recs({ title: 'one-renamed.md' }), 'c');
            out.changedRebuilt = row('1') !== n1; out.othersKept = row('2') === n2 && row('3') === n3;
            out.title = row('1').querySelector('.ir-name')?.textContent || '';
            // the same records drawn without reuse (no listHost) look the same, the reuse marks aside
            const fresh = L.ledger(recs({ title: 'one-renamed.md' }), x('c'), { now });
            const shape = h => { const c = h.cloneNode(true); c.querySelectorAll('[data-ir-sig]').forEach(e => e.removeAttribute('data-ir-sig')); return c.outerHTML; };
            out.sameAsFresh = shape(wrap.firstElementChild) === shape(fresh);
            // a list with a column head: the same rows again are not a change
            const modeRows = LM.withRowModes(['name', 'updated']), list = modeRows.rowList({ label: 't' }), m = k => ({ kind: 'item', key: k, title: k, name: k });
            const o = { key: v => v.key, sig: v => LB.rowSig(v), build: v => modeRows.rowOf(v).row, model: v => v };
            out.headFirst = !!list.querySelector(':scope > .ir-head');
            out.firstPatch = LB.patchRows(list, [m('p'), m('q')], o); out.samePatch = LB.patchRows(list, [m('p'), m('q')], o);
            wrap.remove();
            return out; })()`);
        check(r.days === 2, `two days, two lists: ${JSON.stringify(r)}`);
        check(r.kept, `the same records keep every row's node: ${JSON.stringify(r)}`);
        check(r.calls === '1:b', `a kept row's open runs the new draw's callback: ${JSON.stringify(r.calls)}`);
        check(r.changedRebuilt && r.othersKept && r.title.includes('one-renamed.md'), `a changed record's row is built again, the others kept: ${JSON.stringify(r)}`);
        check(r.sameAsFresh, `the redrawn ledger looks like one built without reuse: ${JSON.stringify(r)}`);
        check(r.headFirst && r.firstPatch === true && r.samePatch === false, `patchRows on a list with a column head: the same rows are no change: ${JSON.stringify(r)}`);
    } finally { await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('activity_list_reuse_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
