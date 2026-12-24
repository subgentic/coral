// Task #26694 (the Operator, a phone screenshot of Needs you: "No approve option in the menu"): a file row tagged To review offered only Open file, Dismiss, Save for later and Mark unread in its ⋯.
// Its ⋯ now has Approve and Request changes too (after the steps it had), the file's own review steps, on a computer (1280, a mouse) and a phone (390, touch), for a .md and a .html file. An unopened file still asks
// "Approve without opening?" before anything is sent (#11999); a read one is approved at once; Request changes opens the file's review with the change form. On a phone each item is a 44 px target.
// A fake server answered in the page (never the real Hub, ~/.coral or :8420).
const { expandGoals } = require('./helpers/needs_ledger');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'decide-' + Date.now().toString(36);
    const check = require('./helpers/browser_check')(failures);
    const T = '#group-table-view';
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px, ${mobile ? 'touch' : 'a mouse'}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = (i, name, type, tags) => ({ id: hex(i), name, media_type: type, size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags, produced_by: 'Plan Writer', review_question: 'Does this match what you want?' });
                const items = [item(1, 'before-after.md', 'text/markdown', ['for review']), item(2, 'review-page.html', 'text/html', ['for review', 'read']), item(3, 'notes.md', 'text/markdown', ['for review', 'read'])];
                items.push({ ...item(4, 'getting-started.md', 'text/markdown', ['for review']), review_question: 'A 3-minute tour of Coral: your Inbox, giving me goals, and adding agents. Read it, then dismiss it.' });
                window.__decisions = [];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin);
                    if (u.pathname.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                    if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Plan contents', { headers: { 'Content-Type': 'text/plain' } }));
                    if (u.pathname.startsWith('/api/board/${team}/artifacts/') && u.pathname.endsWith('/review') && opts.method === 'POST') { const id = u.pathname.split('/').at(-2), a = items.find(x => x.id === id); window.__decisions.push({ name: a?.name, ...JSON.parse(opts.body) }); if (a) a.tags = ['approved']; return json({ state: 'approved', changed: true, tags: ['approved'], delivered: true, to: 'Plan Writer' }); }
                    if (u.pathname.startsWith('/api/board/${team}/artifacts/') && u.pathname.endsWith('/tags') && opts.method === 'PUT') { const a = items.find(x => x.id === u.pathname.split('/').at(-2)); a.tags = JSON.parse(opts.body).tags; return json({ tags: a.tags }); }
                    const page = window.__reviewFixturePage(url, location.origin, { '${team}': items }); if (page) return json(page);
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await expandGoals(ev, waitFor);
            await waitFor(`document.querySelectorAll('${T} .nl-file').length === 4`, at + 'four review files');
            const row = name => `[...document.querySelectorAll('${T} .nl-file')].find(r => r.textContent.includes(${JSON.stringify(name)}))`;
            const openMenu = async name => { await ev(`${row(name)}.querySelector('.ir-more').click(); true`); await waitFor(`[...(${row(name)}?.querySelectorAll('[role=menuitem]') || [])].some(b => b.getClientRects().length > 0)`, at + name + ': its ⋯ opens'); };
            const items = name => ev(`[...${row(name)}.querySelectorAll('[role=menuitem]')].filter(b => b.getClientRects().length > 0).map(b => { const r = b.getBoundingClientRect(); return { t: b.textContent.trim(), h: Math.round(r.height) }; })`);
            const pick = (name, label) => ev(`(() => { const b = [...${row(name)}.querySelectorAll('[role=menuitem]')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);

            await openMenu('getting-started.md');
            const guide = (await items('getting-started.md')).map(x => x.t);
            check(guide.includes('Dismiss') && !guide.some(t => /Approve|Request changes|Refuse/.test(t)), at + 'guide offers Dismiss only: ' + guide);
            await ev(`${row('getting-started.md')}.querySelector('.ir-more').click(); true`);
            // 1. The menu of a read .html file: Approve and Request changes, and the rest as before.
            await openMenu('review-page.html');
            const html = await items('review-page.html');
            check(html.some(x => x.t === 'Approve') && html.some(x => x.t === 'Request changes'), at + 'a .html file: its ⋯ has Approve and Request changes: ' + JSON.stringify(html.map(x => x.t)));
            check(html.some(x => x.t === 'Open file') && html.some(x => x.t === 'Dismiss'), at + 'Open file and Dismiss are still there: ' + JSON.stringify(html.map(x => x.t)));
            if (mobile) check(html.every(x => x.h >= 44), at + 'each item is a 44 px target: ' + JSON.stringify(html));
            await shot(`needs-file-menu-${w}`);
            // 2. Approve on a read file: one decision, at once, and the row goes.
            check(await pick('review-page.html', 'Approve'), at + 'Approve is in the menu');
            await waitFor(`window.__decisions.length === 1`, at + 'one decision sent');
            const d = await ev(`window.__decisions[0]`);
            check(d.name === 'review-page.html' && d.decision === 'approve', at + 'the read file is approved: ' + JSON.stringify(d));
            check(await ev(`document.getElementById('confirm-modal') ? getComputedStyle(document.getElementById('confirm-modal')).display === 'none' : true`), at + 'a read file asks nothing first');

            // 3. An unopened .md: Approve asks "Approve without opening?" and sends nothing until yes.
            await openMenu('before-after.md');
            const md = await items('before-after.md');
            check(md.some(x => x.t === 'Approve') && md.some(x => x.t === 'Request changes'), at + 'a .md file: the same two: ' + JSON.stringify(md.map(x => x.t)));
            await pick('before-after.md', 'Approve');
            await waitFor(`(() => { const m = document.getElementById('confirm-modal'); return !!m && getComputedStyle(m).display !== 'none' && /Approve without opening/.test(document.getElementById('confirm-modal-title').textContent); })()`, at + 'an unopened file asks first');
            check(await ev(`window.__decisions.length`) === 1, at + 'nothing is sent before yes');
            await shot(`needs-file-menu-unopened-${w}`);
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            await waitFor(`window.__decisions.length === 2`, at + 'yes approves it');
            check((await ev(`window.__decisions[1]`)).name === 'before-after.md', at + 'that file, once');
            await ev(framesJs(4));

            // 4. Request changes opens the file's review, with the change form; nothing is decided from the menu.
            await openMenu('notes.md');
            await pick('notes.md', 'Request changes');
            await waitFor(`/notes\\.md/.test(document.getElementById('artifact-viewer-title')?.textContent || '') && document.getElementById('artifact-viewer-title').getClientRects().length > 0`, at + 'Request changes opens the file');
            check(await ev(`window.__decisions.length`) === 2, at + 'Request changes sends no decision by itself');
            await ev(`history.back(); true`); await ev(framesJs(4));
            await removeBoards(ev, [team]).catch(() => {});
        }
    } finally { await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`).catch(() => {}); await removeBoards(ev, [team]).catch(() => {}); await client.close(); } // a run that fails part way leaves no board
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('needs_file_menu_decide_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
