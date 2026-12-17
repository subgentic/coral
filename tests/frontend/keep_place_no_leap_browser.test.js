// Task #26775: with #26696's keep_place, Inbox Goals leapt about 25,000 px every few seconds while idle, and wheel steps were taken back. A task shows in several goals' groups,
// which rebuild lazily: the copy keep_place counted when the list was drawn (the nth with that key) was a different copy after a group above dropped or mounted its own, far
// down the list; and a rows change that came after a wheel step but before its scroll event put the old place back. Here, on a plain scroller with keep_place.follow:
// 1. a copy above is hidden (the rows move up 40 px): the row being read stays within 1 px of its place, the page does not go to a far copy;
// 2. a far copy is the only one left (the read one rebuilt away for a moment): nothing moves;
// 3. a scroll keep_place did not make, then a rows change before the scroll event: the scroll is kept, not taken back.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait'); // bounded frame waits: a hidden page (the Mac) never runs animation frames (raf_hygiene)

(async () => {
    const { client, Page, ev, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        const run = what => ev(`(async () => {
            const kp = await import((window.__coralStatic || '/static/') + 'keep_place.js');
            document.getElementById('kp-test')?.remove();
            const sc = document.createElement('div'); sc.id = 'kp-test'; sc.style.cssText = 'position:fixed;left:0;top:0;width:500px;height:600px;overflow:auto;z-index:99999;background:#fff';
            const host = document.createElement('div'); host.dataset.group = 'goals'; sc.append(host); document.body.append(sc);
            // three goals' groups; task T shows in each: at row 10 (goal A), row 80 (goal B, the one read), row 720 (goal C), 40 px rows
            const groups = [[0, 50], [50, 400], [400, 1000]].map(([a, b], g) => { const s = document.createElement('section'); s.dataset.goalKey = 'g' + g;
                for (let i = a; i < b; i++) { const r = document.createElement('article'); r.className = 'ir-row'; r.style.height = '40px'; r.dataset.rowKey = (i === 10 || i === 80 || i === 720) ? 'T' : 'r' + i; r.textContent = r.dataset.rowKey + ' ' + i; s.append(r); }
                host.append(s); return s; });
            const rowAt = i => host.querySelectorAll('.ir-row')[i];
            sc.scrollTop = 80 * 40; // T (goal B) the first row in view: the one being read
            const read = rowAt(80);
            const snap = () => { const top = sc.getBoundingClientRect().top; return [[sc, sc.scrollTop, top, [...host.querySelectorAll('.ir-row')].filter(r => r.getClientRects().length).map(r => [r.dataset.rowKey, r.getBoundingClientRect().top])]]; };
            const place = () => read.getBoundingClientRect().top - sc.getBoundingClientRect().top;
            const before = place();
            const snapshot = snap();
            if (${JSON.stringify(what)} === 'measure-matching-copies') {
                let unrelated = 0;
                for (const r of host.querySelectorAll('.ir-row')) if (r.dataset.rowKey !== 'T') { const rects = r.getClientRects.bind(r); r.getClientRects = () => { unrelated++; return rects(); }; }
                kp.follow(host, snapshot); kp.letGo(); return { unrelated };
            }
            kp.follow(host, snapshot);
            const settle = () => ${framesJs(2)};
            if (${JSON.stringify(what)} === 'copy-above-hidden') { rowAt(10).hidden = true; await settle(); return { moved: place() - before, st: sc.scrollTop }; }
            if (${JSON.stringify(what)} === 'only-far-copy') { const st = sc.scrollTop; read.dataset.rowKey = 'gone'; rowAt(81).className = 'ir-row x'; await settle(); return { st: sc.scrollTop, was: st }; }
            if (${JSON.stringify(what)} === 'scroll-then-change') { sc.scrollTop += 40; const st = sc.scrollTop; rowAt(300).className = 'ir-row y'; await settle(); return { takenBack: st - sc.scrollTop }; }
        })()`);
        const measured = await run('measure-matching-copies');
        assert.equal(measured.unrelated, 0, 'following an anchor does not measure unrelated rows');
        const a = await run('copy-above-hidden');
        if (Math.abs(a.moved) > 1) problems.push(`a copy above was hidden: the row being read moved ${Math.round(a.moved)} px (scrollTop ${a.st})`);
        const b = await run('only-far-copy');
        if (Math.abs(b.st - b.was) > 600) problems.push(`the read copy rebuilt away, a far copy left: the page leapt ${Math.round(b.st - b.was)} px (scrollTop ${b.was} -> ${b.st})`);
        const c = await run('scroll-then-change');
        if (Math.abs(c.takenBack) >= 1) problems.push(`a scroll keep_place did not make was taken back ${c.takenBack} px by the next rows change`);
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'keep_place:\n  ' + problems.join('\n  '));
    console.log('PASS keep_place keeps the copy being read, never leaps to a far copy, and never takes back a scroll it did not make (task #26775)');
})().catch(e => { console.error(e); process.exit(1); });
