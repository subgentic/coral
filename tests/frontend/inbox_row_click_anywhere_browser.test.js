// A click anywhere on an Inbox row that is not a control opens it (task #24162, the Operator: a click beside Answer on a Needs you question did not open the card). The question's Answer strip and its words box are the
// view's own parts of the row; an empty click on them used to stop there. Now: beside Answer, right of the words, in the bottom padding, inside the words box and on a word all open the question; Answer still opens it with the
// reply box; a drag that selects words opens nothing. A file row of Needs you and a task row of the shared row library (with a view's own body and choices) do the same. Over each of those points the cursor is the hand
// (the Operator's addition). Desktop at 1280 and 2300 px; the asks and the files are stubbed in the page, a real isolated server serves it. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, team = 'ca' + Date.now().toString(36);
    const press = async (x, y, type) => client.Input.dispatchMouseEvent({ type, x, y, button: 'left', clickCount: 1 });
    const click = async (x, y) => { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y }); await press(x, y, 'mousePressed'); await press(x, y, 'mouseReleased'); };
    const at = (x, y) => ev(`(() => { const e = document.elementFromPoint(${x}, ${y}); return e ? { what: e.tagName.toLowerCase() + '.' + [...e.classList].join('.'), cursor: getComputedStyle(e).cursor } : { what: 'nothing', cursor: '' }; })()`);
    // the list settled: the question row is the same node at the same place for 600 ms (on a slow Linux run a late fetch redraws Needs you and moves the row after it first shows)
    const settle = what => ev(`(async () => { let last = '', still = 0; for (let i = 0; i < 60; i++) { const r = document.querySelector(${JSON.stringify(what)}); const k = r ? (r.__settle ||= String(Math.random())) + ':' + Math.round(r.getBoundingClientRect().top) : ''; if (k && k === last) { if (++still >= 3) return true; } else still = 0; last = k; await new Promise(z => setTimeout(z, 200)); } return false; })()`); // sleep-ok: a stability poll, bounded
    const reset = () => ev(`(() => { document.querySelectorAll('dialog').forEach(d => { if (d.open) d.close(); d.remove(); }); window.__opened = []; getSelection().removeAllRanges(); return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-group-mode', 'none'); localStorage.setItem('coral-inbox-group-review-goal', 'false');` }); // one flat list
        for (const w of [1280, 2300]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 1000, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const ago = m => new Date(Date.now() - m * 60000).toISOString(), hex = n => n.toString(16).padStart(64, '0'), json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }));
                const file = { id: hex(7), name: 'Release notes.html', media_type: 'text/html', size: 30, created_at: ago(60), source: 'upload', available: true, tags: ['for review'], uri: 'coral://artifacts/' + hex(7), produced_by: 'Lead Developer', review_question: 'Is the wording right?' };
                const asks = [{ board: '${team}', board_label: 'Sprout', kind: 'ask', id: 42, asker: 'Orchestrator', at: ago(30), text: '@Operator A new read-only token is needed tonight: the read token expired.\\n1. Console > API > Tokens > Generate New Token.\\n2. Name: readonly; expiry: 90 days.\\n3. Save it on this Mac.\\n4. Reply here: done.\\nWe will not use the write token instead.' }];
                const real = window.fetch; window.fetch = (u, o) => { const url = new URL(String(u), location.href);
                    if (url.pathname === '/api/operator-asks') return json(asks);
                    if (url.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage(url, location.href, { '${team}': [file] }));
                    const m = url.pathname.match(/^\\/api\\/board\\/([^/]+)\\/artifacts$/); if (m && m[1] === '${team}') return json({ project: m[1], artifacts: !url.searchParams.has('tag') || url.searchParams.get('tag') === 'for review' ? [file] : [], has_more: false });
                    return real(u, o); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('${T} .nl-row.nl-question .nl-question-box') && !!document.querySelector('${T} .nl-row.nl-file')`, `${tag}: the question and the file in Needs you`, 15000);
            await ev(framesJs(4));

            // 1. the question: every empty point and its words open it, with the hand over each
            check(await settle(`${T} .nl-row.nl-question`), `${tag}: the Needs you list settles`);
            const measure = () => ev(`(() => { const row = document.querySelector('${T} .nl-row.nl-question'), r = row.getBoundingClientRect(), a = row.querySelector('.nl-actions button').getBoundingClientRect(), b = row.querySelector('.nl-question-box').getBoundingClientRect();
                const range = document.createRange(), text = row.querySelector('.nl-question-box'), walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT); let n, word = null; while ((n = walker.nextNode())) if (n.textContent.trim().length > 6) { range.setStart(n, 2); range.setEnd(n, 5); const g = range.getBoundingClientRect(); range.setStart(n, Math.min(n.textContent.length - 1, 24)); range.setEnd(n, Math.min(n.textContent.length, 25)); const e = range.getClientRects()[0] || g; word = { x: g.left + g.width / 2, y: g.top + g.height / 2, x2: e.top === g.top ? e.left + e.width / 2 : g.left + 60 }; break; }
                const more = [...row.querySelectorAll('.ir-more')].map(m => m.getBoundingClientRect()).find(m => m.width && m.top <= a.top + a.height / 2 && m.bottom >= a.top + a.height / 2); // the ⋯ at the end of the Answer line (task #24184)
                return { r: { l: r.left, t: r.top, rt: r.right, b: r.bottom }, a: { rt: a.right, y: a.top + a.height / 2, end: more ? more.left : Infinity }, box: { rt: b.right, y: b.top + b.height / 2, b: b.bottom }, word }; })()`);
            let q;
            const points = q => [
                ['beside Answer', q.a.rt + 24, q.a.y], ['far right of the Answer strip', Math.min(q.box.rt, q.a.end) - 20, q.a.y], ['right of the words box', Math.min(q.box.rt + 30, q.r.rt - 8), q.box.y],
                ['the bottom padding', (q.r.l + q.r.rt) / 2, q.r.b - 3], ['inside the words box, past the words', q.box.rt - 20, q.box.y], ['on a word', q.word.x, q.word.y],
            ];
            for (let i = 0; i < 6; i++) {
                await reset(); await settle(`${T} .nl-row.nl-question`); q = await measure(); // again each time: opening the question marks it read, and the list may redraw
                const [name, x, y] = points(q)[i], hit = await at(x, y);
                check(hit.cursor === 'pointer', `${tag}: question, ${name}: the hand (${JSON.stringify(hit)})`);
                await click(x, y);
                const opened = await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, `${tag}: question, ${name}`, 3000).then(() => true, () => false);
                check(opened, `${tag}: question, ${name} (${hit.what}) opens the question`);
            }

            // 2. Answer still answers: the question opens with its reply box
            await reset();
            await ev(`document.querySelector('${T} .nl-row.nl-question .nl-actions button').click(); true`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open] textarea')`, `${tag}: Answer opens the question with its reply box`, 4000);

            // 3. a drag that selects words opens nothing
            await reset(); await settle(`${T} .nl-row.nl-question`); q = await measure();
            // across the same line of one text node (measured: x2 is the 25th letter), in small steps as a hand moves
            await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: q.word.x, y: q.word.y }); await press(q.word.x, q.word.y, 'mousePressed');
            for (let i = 1; i <= 12; i++) await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: q.word.x + (q.word.x2 - q.word.x) * i / 12, y: q.word.y, button: 'left', buttons: 1 });
            await press(q.word.x2, q.word.y, 'mouseReleased');
            const sel = await ev(`String(getSelection())`); // read at once: a later redraw of the list (a fetch that lands late, on a slow Linux run) replaces the row and drops the selection
            check(sel.length > 3, `${tag}: the drag selected words: ${JSON.stringify({ sel, word: q.word })}`);
            await ev(`new Promise(r => setTimeout(() => r(true), 400))`); // sleep-ok: a dialog the drag wrongly opened has had time to come
            check(!(await ev(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`)), `${tag}: a drag that selects words does not open the question`);

            // 4. a file row: empty points open it in the viewer, with the hand
            for (const name of ['the bottom padding', 'the middle of the row']) {
                await reset();
                const f = await ev(`(() => { const r = document.querySelector('${T} .nl-row.nl-file').getBoundingClientRect(); return { l: r.left, t: r.top, rt: r.right, b: r.bottom }; })()`);
                const x = (f.l + f.rt) / 2, y = name === 'the bottom padding' ? f.b - 3 : (f.t + f.b) / 2, hit = await at(x, y);
                check(hit.cursor === 'pointer', `${tag}: file, ${name}: the hand (${JSON.stringify(hit)})`);
                await click(x, y);
                const opened = await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden])')`, `${tag}: file, ${name}`, 6000).then(() => true, () => false);
                check(opened, `${tag}: file, ${name} (${hit.what}) opens the file`);
                await ev(`(() => { const v = document.getElementById('artifact-viewer'); if (v && !v.hidden) { if (typeof v.close === 'function' && v.open) v.close(); v.hidden = true; } return true; })()`);
                await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`); await waitFor(`!!document.querySelector('${T} .nl-row.nl-file')`, `${tag}: back in Needs you`, 8000); await ev(framesJs(4));
            }

            // 5. a task row of the shared row library with a view's own body and choices (every Inbox view builds its rows so): their empty parts open it, their controls are theirs
            await reset();
            await ev(`(async () => { const R = await import(${S} + 'inbox_row.js'); document.getElementById('ca-host')?.remove(); const host = document.createElement('div'); host.id = 'ca-host'; host.style.cssText = 'position:fixed;left:40px;top:40px;width:900px;z-index:99999;background:var(--bg-primary)'; document.body.append(host);
                const list = R.rowList({ kind: 'task', label: 'Tasks' }); host.append(list); window.__opened = [];
                const body = document.createElement('div'); body.className = 'ca-body'; body.style.padding = '8px 0 20px'; body.textContent = 'The task body, a view\\'s own words.';
                const choices = document.createElement('div'); choices.className = 'ca-choices'; choices.style.cssText = 'display:flex;width:100%'; const own = document.createElement('button'); own.type = 'button'; own.className = 'btn btn-small'; own.textContent = 'Its own'; own.addEventListener('click', () => window.__opened.push('own')); choices.append(own);
                list.append(R.rowOf({ kind: 'task', key: 't1', id: 7, title: 'Ship the fix', open: { run: () => window.__opened.push('row') }, body, choices }).row); return true; })()`);
            const t = await ev(`(() => { const row = document.querySelector('#ca-host .ir-row'), r = row.getBoundingClientRect(), o = row.querySelector('.ca-choices button').getBoundingClientRect(), b = row.querySelector('.ca-body').getBoundingClientRect(); return { l: r.left, rt: r.right, b: r.bottom, own: { x: o.left + o.width / 2, y: o.top + o.height / 2, rt: o.right }, body: { x: b.right - 20, y: b.bottom - 6 } }; })()`);
            for (const [name, x, y] of [['beside its own button', t.own.rt + 40, t.own.y], ['the body\'s empty part', t.body.x, t.body.y], ['the bottom padding', (t.l + t.rt) / 2, t.b - 3]]) {
                await ev(`window.__opened = []; true`); const hit = await at(x, y);
                check(hit.cursor === 'pointer', `${tag}: task, ${name}: the hand (${JSON.stringify(hit)})`);
                await click(x, y);
                check(JSON.stringify(await ev(`window.__opened`)) === '["row"]', `${tag}: task, ${name} (${hit.what}) opens the row: ${JSON.stringify(await ev('window.__opened'))}`);
            }
            await ev(`window.__opened = []; true`); await click(t.own.x, t.own.y);
            check(JSON.stringify(await ev(`window.__opened`)) === '["own"]', `${tag}: task, the view's own button runs only itself: ${JSON.stringify(await ev('window.__opened'))}`);
            await ev(`document.getElementById('ca-host').remove(); true`);
        }
    } finally {
        await client.close();
    }
    assert.deepEqual(problems, [], 'a click anywhere on an Inbox row:\n  ' + problems.join('\n  '));
    console.log('PASS inbox_row_click_anywhere: an empty click or a click on the words opens question, file and task rows, with the hand over them; Answer answers, a drag selects');
})().catch(e => { console.error(e); process.exit(1); });
