// Approve closes the review window and clears the row at once (task #26937, the Operator: "I'm seeing the approve not always close the review window, as well as it taking a while to be removed from the row").
// The server answers each write after 1.5 s, so a window or a row that waits for it, for the versions before it, for a duplicate question or for a list read is over the 300 ms. At 1280 the pointer rests on the list.
// Each kind at 1280 and 390: a file from its window and from its row's menu, a Yes / No question opened from its row's Answer and from its dialog (task #27128: a question is one row
// as tall as a file's, its Approve and Deny are in the question it opens, not on the row). Then: a refusal brings the row back with a red toast, and a read begun before the answer
// cannot bring an answered question back. The lists and writes are stubbed in the page; the clock is the page's own.
// Task #28607 (the Operator: "a bit slow in clearing out the Needs you after I've made a selection"): the Inbox badge drops with the question's row, and Dismiss from a file's row menu leaves at once too
// (it waited for the server's 1.5 s), back with its reason when refused.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const LIMIT = 300;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const failures = [], check = require('./helpers/browser_check')(failures), shot = require('./helpers/browser_shot')(Page);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    const V = `document.querySelector('#artifact-viewer:not([hidden])')`, D = `document.querySelector('dialog.inbox-ask-dialog[open]')`;
    const fileRow = `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.textContent.includes('plan.md'))`;
    const askRow = `[...document.querySelectorAll('${T} .nl-row')].find(r => r.textContent.includes('Ship this version'))`;
    // press `button`, then say after how many ms `left` first held (checked every frame, for at most 4 s)
    const timed = (button, left) => ev(`new Promise(done => { const b = ${button}; if (!b) return done('no button'); const t = performance.now(), out = {}; b.click();
        const look = () => { const now = Math.round(performance.now() - t); for (const [k, f] of Object.entries({ ${Object.entries(left).map(([k, v]) => `${k}: () => !(${v})`).join(', ')} })) if (out[k] === undefined && f()) out[k] = now;
            if (Object.keys(out).length === ${Object.keys(left).length} || now > 4000) return done(out); ${framesJs(1)}.then(look); }; look(); })`);
    const within = (got, keys, what) => { for (const k of keys) check(got && got[k] <= LIMIT, `${what}: the ${k} leaves within ${LIMIT} ms of Approve (${JSON.stringify(got)})`); console.log(`${what}: ${JSON.stringify(got)}`); };
    const BADGE = `document.getElementById('nav-tab-hub-inbox-badge')`, badgeNow = () => ev(`${BADGE}?.textContent || ''`); // "leaves": the badge no longer says the number it said before the click
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 800, true]]) {
            const scene = async (opts = {}) => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`(() => { const original = window.fetch, hex = n => n.toString(16).padStart(64, '0'), wait = ms => new Promise(r => setTimeout(r, ms)), json = (b, st = 200) => new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } });
                    const team = 'leave-team', file = (n, age) => ({ team, id: hex(n), name: 'plan.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - age * 3600000).toISOString(), source: 'upload', available: true, tags: ['for review', 'read'], uri: 'coral://artifacts/' + hex(n), produced_by: 'Writer', session_id: 's1' });
                    const ask = (id, asker) => ({ board: team, board_label: team, kind: 'ask', id, asker, text: '@Operator Ship this version?', at: new Date().toISOString(), buttons: [{ id: 1, label: 'Yes', action: 'reply', state: 'pending' }, { id: 2, label: 'No', action: 'reply', state: 'pending' }] });
                    const st = window.__at = { refuse: ${!!opts.refuse}, answerAfter: 1500, readWait: 0, calls: [], files: [file(1, 4), file(2, 3), file(3, 2)], asks: [ask(41, 'Lead'), ask(42, 'QA')] };
                    window.fetch = async (url, o = {}) => { const u = new URL(String(url?.url || url), location.href), p = u.pathname, write = (o.method || 'GET') !== 'GET'; let m;
                        if (p.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                        if (p === '/api/team-artifacts') { const page = window.__reviewFixturePage(u, location.href, { [team]: st.files }); return json(page); }
                        if (p === '/api/operator-asks') { const rows = JSON.parse(JSON.stringify(st.asks)); if (st.readWait) await wait(st.readWait); return json(rows); }
                        if (/^\\/api\\/artifacts\\/[0-9a-f]{64}$/.test(p)) return new Response('# Plan\\n\\nWords.', { headers: { 'Content-Type': 'text/markdown' } });
                        if ((m = p.match(/^\\/api\\/board\\/leave-team\\/artifacts(?:\\/([0-9a-f]{64})\\/(review|tags))?$/))) {
                            if (!m[1]) return json({ project: team, artifacts: st.files.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                            const it = st.files.find(a => a.id === m[1]); st.calls.push(m[2]); await wait(st.answerAfter);
                            if (m[2] === 'review') { if (st.refuse) return json({ error: 'The disk is full.' }, 500); it.tags = ['approved']; return json({ id: it.id, state: 'approved', tags: it.tags, delivered: true, to: 'Writer', review: { state: 'approved', at: new Date().toISOString() } }); }
                            it.tags = JSON.parse(o.body).tags; return json({ id: it.id, tags: it.tags }); }
                        if ((m = p.match(/\\/asks\\/(\\d+)\\/(buttons\\/1\\/claim|close|answer)$/)) && write) { st.calls.push(m[2]); await wait(st.answerAfter); if (st.refuse) return json({ error: 'The disk is full.' }, 500); st.asks = st.asks.filter(a => a.id !== Number(m[1])); return json({ action: 'reply', label: 'Yes' }); }
                        return original(url, o); };
                    localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); return true; })()`);
                await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => Promise.all([import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)), import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true))])).then(() => true)`);
                await waitFor(`document.querySelectorAll('${T} .nl-row').length > 0`, 'rows', 15000);
                await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`);
                await waitFor(`!!(${fileRow}) && !!(${askRow})`, 'the file and the question', 15000); await ev(framesJs(10));
            };
            const rest = async row => { if (mobile) return; const at = await ev(`(() => { const r = (${row}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 8) }; })()`); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y }); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x + 2, y: at.y }); await ev(framesJs(5)); };
            const openFile = async () => { await ev(`(${fileRow}).querySelector('.nl-file-open').click(); true`); await waitFor(`${V}?.querySelector('.artifact-review-approve:not([hidden]):not(:disabled)')`, 'Approve in the window', 10000); await ev(framesJs(10)); };
            const fileMenu = async () => { await ev(`(${fileRow}).querySelector('[data-ir-ctl=more], .ir-more, [aria-haspopup=menu]').click(); true`); await waitFor(`[...document.querySelectorAll('[role=menuitem]')].some(b => b.textContent.trim() === 'Approve' && b.getClientRects().length)`, 'Approve in the row menu', 5000); };
            const menuApprove = `[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === 'Approve' && b.getClientRects().length)`;
            const rowAnswer = `(${askRow})?.querySelector('button[aria-label^="Answer the question of"]')`;
            const openFromRow = async () => { await ev(`(${rowAnswer}).click(); true`); await waitFor(`!!${D}`, 'the question opens from its row', 8000); await ev(framesJs(5)); };
            const openAsk = async () => { await ev(`Promise.all([import(${S} + 'operator_asks.js')]).then(([m]) => m.openAskDialog(m.operatorAsks()[0])).then(() => true)`); await waitFor(`!!${D}`, 'the question dialog', 8000); await ev(framesJs(5)); };
            const dialogYes = `[...${D}.querySelectorAll('button[data-button-id]')].find(b => b.textContent.trim() === 'Approve')`;
            const errorToast = `[...document.querySelectorAll('.toast.error')].some(t => /disk is full/.test(t.textContent))`;

            await scene(); await rest(fileRow); await openFile();
            within(await timed(`${V}.querySelector('.artifact-review-approve')`, { window: V, row: fileRow }), ['window', 'row'], `${w} file window`);
            await waitFor(`window.__at.files.every(a => !a.tags.includes('for review'))`, 'the versions before it are settled too', 10000);
            check(!(await ev(`!!(${fileRow})`)) && !(await ev(`!!${V}`)), `${w}: neither the file nor its window is back once everything is saved`);
            await shot(`approve-file-window-${w}`);

            await scene(); await rest(fileRow); await fileMenu();
            within(await timed(menuApprove, { row: fileRow }), ['row'], `${w} file row menu`);

            await scene(); await rest(askRow);
            check(await ev(`!!(${rowAnswer}) && ![...(${askRow}).querySelectorAll('button')].some(b => b.textContent.trim() === 'Approve')`), `${w}: the question's row has its Answer, and Approve only in the question it opens (task #27128)`);
            await openFromRow();
            let badge = await badgeNow(); check(badge !== '', `${w}: the badge counts the questions (${JSON.stringify(badge)})`);
            within(await timed(dialogYes, { window: D, row: askRow, badge: `(${BADGE}?.textContent || '') === ${JSON.stringify(badge)}` }), ['window', 'row', 'badge'], `${w} question row`);
            await waitFor(`window.__at.asks.length === 0`, 'its duplicate is closed too', 10000); await ev(framesJs(10));
            check(!(await ev(`!!(${askRow})`)), `${w}: the question is not back as its duplicate`);

            await scene(); await openAsk();
            badge = await badgeNow();
            within(await timed(dialogYes, { window: D, row: askRow, badge: `(${BADGE}?.textContent || '') === ${JSON.stringify(badge)}` }), ['window', 'row', 'badge'], `${w} question window`);

            // Dismiss from the file's row menu leaves as it is sent (task #28607), not after the server's 1.5 s
            const menuItem = word => `[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === '${word}' && b.getClientRects().length)`;
            await scene(); await rest(fileRow); await fileMenu();
            within(await timed(menuItem('Dismiss'), { row: fileRow }), ['row'], `${w} file row Dismiss`);
            await waitFor(`window.__at.files.some(a => a.tags.includes('approved'))`, 'the server has answered the Dismiss', 8000); await ev(framesJs(10));
            check(!(await ev(`!!(${fileRow})`)), `${w}: a dismissed file is not back once the server has answered`);

            // a list read that began before the answer lands after it: the question stays away
            await scene();
            await ev(`window.__at.readWait = 2500; window.__old = import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)); true`);
            await ev(framesJs(5)); await openFromRow(); await ev(`(${dialogYes}).click(); true`);
            await waitFor(`!window.__at.asks.some(a => a.id === 41)`, 'the answer is in', 8000); await ev(`window.__old.then(() => true)`); await ev(framesJs(10));
            check(!(await ev(`!!(${askRow})`)), `${w}: a read begun before the answer does not bring the question back`);

            // refused: back, and said
            await scene({ refuse: true }); await openFile();
            await ev(`${V}.querySelector('.artifact-review-approve').click(); true`);
            await waitFor(errorToast, 'the refusal is said', 8000); await ev(framesJs(10));
            check(await ev(`!!(${fileRow})`), `${w}: a refused file is a row again`);
            check(await ev(`[...document.querySelectorAll('.toast.error button')].some(b => b.textContent.trim() === 'Open')`), `${w}: the refusal offers Open`);
            check(await ev(`document.querySelectorAll('.toast.error').length`) === 1, `${w}: the refusal is said once`);
            await shot(`approve-refused-${w}`);
            await scene({ refuse: true }); await rest(fileRow); await fileMenu();
            await ev(`(${menuItem('Dismiss')}).click(); true`);
            await waitFor(`window.__at.calls.length > 0`, 'the refused Dismiss was sent', 8000);
            await waitFor(`!!(${fileRow})`, 'a refused Dismiss puts the file back', 8000); await ev(framesJs(10));
            check(await ev(`!!(${fileRow})`), `${w}: a refused Dismiss is a row again`);
            await scene({ refuse: true }); await openAsk();
            await ev(`(() => { const t = ${D}.querySelector('textarea'); t.value = 'my words'; return true; })()`);
            await ev(`${D}.querySelector('.inbox-ask-send').click(); true`);
            await ev(framesJs(5));
            await waitFor(`!!${D} && !!${D}.querySelector('.inbox-ask-error').textContent`, 'the refused dialog is back with its reason', 8000);
            check(await ev(`${D}.querySelector('textarea').value`) === 'my words', `${w}: the typed words are still there`);
            check(await ev(`!!(${askRow})`), `${w}: a refused question is a row again`);
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('approve_leaves_at_once: ok');
})().catch(e => { console.error(e); process.exit(1); });
