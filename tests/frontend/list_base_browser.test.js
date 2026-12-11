// The list base (task #25658, clean-up slice 6): a list element that survives a redraw, rows reused by key, the "nothing changed" guard that also needs the rows to be there, and the one empty/loading/error line.
// list_base.js is driven on its own in the page, with rows built by the Inbox's rowOf. 1280 px.
const assert = require('node:assert/strict');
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
            const LB = await import(${S} + 'list_base.js'), IR = await import(${S} + 'inbox_row.js');
            const host = document.createElement('div'); document.body.append(host);
            const out = {}, builds = [];
            const build = it => { builds.push(it.k); return IR.rowOf({ kind: 'team', kindLabel: 'Team', key: it.k, title: it.t, name: it.t, context: [], badges: [], data: {} }).row; };
            const o = { key: it => it.k, sig: it => it.t, build };
            const a = LB.stableList(host, 'one'), b = LB.stableList(host, 'one'), c = LB.stableList(host, 'two');
            out.sameList = a === b && a !== c;
            host.append(a);
            out.first = LB.patchRows(a, [{ k: 'x', t: 'X' }, { k: 'y', t: 'Y' }], o);
            const nodeX = a.querySelector('[data-row-key="x"]'), nodeY = a.querySelector('[data-row-key="y"]');
            builds.length = 0;
            out.second = LB.patchRows(a, [{ k: 'x', t: 'X' }, { k: 'y', t: 'Y2' }, { k: 'z', t: 'Z' }], o);
            out.keptX = a.querySelector('[data-row-key="x"]') === nodeX; out.rebuiltY = a.querySelector('[data-row-key="y"]') !== nodeY; out.builtOnly = builds.join(',');
            out.order = [...a.querySelectorAll('.ir-row')].map(r => r.dataset.rowKey).join(',');
            builds.length = 0;
            out.third = LB.patchRows(a, [{ k: 'x', t: 'X' }, { k: 'y', t: 'Y2' }, { k: 'z', t: 'Z' }], o); out.thirdBuilds = builds.length;
            out.swapped = LB.patchRows(a, [{ k: 'z', t: 'Z' }, { k: 'x', t: 'X' }, { k: 'y', t: 'Y2' }], o); out.swappedOrder = [...a.querySelectorAll('.ir-row')].map(r => r.dataset.rowKey).join(',');
            LB.markDrawn(host, 's1'); out.guardWithRows = LB.unchanged(host, 's1'); out.guardOtherSig = LB.unchanged(host, 's2');
            a.replaceChildren(); out.guardNoRows = LB.unchanged(host, 's1');
            let retried = 0;
            out.empty = LB.stateNode('empty', 'Nothing here.', { hint: 'Add one.' }).textContent;
            out.loading = LB.stateNode('loading', 'Reading…').className;
            const e = LB.stateNode('error', 'Could not read.', { retry: () => retried++ }); e.querySelector('button').click(); out.error = e.getAttribute('role') + ':' + retried;
            // a reused row runs the NEW item's callbacks (the review of task #25658): same signature, fresh objects, a click reaches the latest one
            const calls = [];
            const modelOf = it => ({ kind: 'team', kindLabel: 'Team', key: it.k, title: it.t, name: it.t, context: [], badges: [], data: {}, open: { run: () => calls.push(it.tag) }, star: { on: false, run: () => calls.push('star:' + it.tag) } });
            const o2 = { key: it => it.k, sig: it => it.t, build: it => IR.rowOf(modelOf(it)).row, model: modelOf };
            const l2 = LB.stableList(host, 'cb'); host.append(l2);
            LB.patchRows(l2, [{ k: 'p', t: 'P', tag: 'old' }], o2);
            const nodeP = l2.querySelector('[data-row-key="p"]');
            out.cbChanged = LB.patchRows(l2, [{ k: 'p', t: 'P', tag: 'new' }], o2);
            out.cbKept = l2.querySelector('[data-row-key="p"]') === nodeP;
            nodeP.querySelector('.ir-name').click(); nodeP.querySelector('[data-ir-ctl=star]')?.click();
            out.calls = calls.join(',');
            // the production path (teamsNode): the second draw has the same display signature, so patchRows is skipped, and a click still runs the SECOND draw's callbacks
            const TL = await import(${S} + 'teams_list.js'), tcalls = [];
            const mk = tag => ({ key: 'zz-team', name: 'ZZ Team', archived: false, starred: false, stamp: '', host: '', actions: [], open: () => tcalls.push('open:' + tag), star: () => tcalls.push('star:' + tag) });
            const w1 = TL.teamsNode([mk('old')], {}); document.body.append(w1);
            const r1 = w1.querySelector('.ir-row');
            const w2 = TL.teamsNode([mk('new')], {});
            out.tlKept = w2.querySelector('.ir-row') === r1;
            r1.querySelector('.ir-name').click(); r1.querySelector('[data-ir-ctl=star]')?.click();
            out.tcalls = tcalls.join(',');
            // a kept row's time is the words of now, not of its first draw (task #25757): the same team drawn two hours later says "2h ago"
            const realNow = Date.now, at = new Date(realNow() - 30e3).toISOString(), tm = { ...mk('time'), key: 'zz-time', name: 'ZZ Time', stamp: at };
            const t1 = TL.teamsNode([tm], {}); document.body.append(t1);
            out.timeFirst = t1.querySelector('.ir-time')?.textContent;
            const sigFirst = TL.teamsSignature([tm]);
            Date.now = () => realNow() + 2 * 3600e3;
            try { const t2 = TL.teamsNode([tm], {}); out.timeLater = t2.querySelector('.ir-time')?.textContent; out.folderSigMoved = TL.teamsSignature([tm]) !== sigFirst; } finally { Date.now = realNow; }
            return out; })()`);
        check(r.sameList, `one list element per host and key: ${JSON.stringify(r)}`);
        check(r.first === true && r.second === true && r.third === false, `the guard says changed, changed, then nothing changed: ${JSON.stringify(r)}`);
        check(r.keptX && r.rebuiltY && r.builtOnly === 'y,z', `a row whose facts did not change keeps its node; the changed and new ones are built: ${JSON.stringify(r)}`);
        check(r.order === 'x,y,z' && r.thirdBuilds === 0, `the rows are in the items' order and a same pass builds nothing: ${JSON.stringify(r)}`);
        check(r.swapped === true && r.swappedOrder === 'z,x,y', `a reorder is a change and is put in order: ${JSON.stringify(r)}`);
        check(r.guardWithRows && !r.guardOtherSig && !r.guardNoRows, `unchanged() needs the same signature AND the rows there: ${JSON.stringify(r)}`);
        check(r.cbKept && r.cbChanged === false && r.calls.startsWith('new') && !r.calls.includes('old'), `a reused row keeps its node but its click runs the new item's callback: ${JSON.stringify(r)}`);
        check(r.tlKept && r.tcalls.startsWith('open:new') && !r.tcalls.includes('old'), `teamsNode with an unchanged signature keeps the row and a click runs the new draw's callbacks: ${JSON.stringify([r.tlKept, r.tcalls])}`);
        check(r.timeFirst === 'now' && r.timeLater === '2h ago' && r.folderSigMoved, `a kept Teams row's time says the words of now, and the folder's signature moves with them: ${JSON.stringify([r.timeFirst, r.timeLater, r.folderSigMoved])}`);
        check(r.empty === 'Nothing here.Add one.' && r.loading === 'loading-indicator' && r.error === 'alert:1', `empty, loading and error lines: ${JSON.stringify(r)}`);
    } finally { await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('list_base_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
