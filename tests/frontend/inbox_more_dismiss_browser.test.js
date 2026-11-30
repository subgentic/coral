// #22946: every offered Dismiss is in shared More; real file transport and Undo at both widths.
// Select several Needs you items and dismiss them at once, on a desktop as on a phone (#15015, the Operator): Select starts a select mode (a checkbox per row, Select all, the count), a shift-click selects a range, Dismiss acts on all of them
// (one request per item through the row's own route; the notice says how many and holds Undo), and Done or Escape leaves select mode. 1280 px (the mouse) and 390 px (the touch bar). The fixture and its routes are the bulk Undo suite's.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const assert = require('node:assert/strict');
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const S = `(window.__coralStatic || '/static/')`, T = '#group-table-view';
    const rowNames = () => ev(`[...document.querySelectorAll('${T} .nl-row')].map(r => (r.textContent.match(/bulk-0\\d/) || [''])[0])`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, mobile] of [[1280, false], [390, true]]) {
            const at = `${width} px: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = i => ({ id: hex(i), name: 'bulk-0' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), produced_by: 'Writer', session_id: 's' + i });
                window.__items = [1, 2, 3].map(item); window.__ntDelay = 0;
                window.fetch = (url, opts = {}) => { const pageURL = new URL(String(url), location.href), page = pageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(pageURL, location.href, {'bulk': window.__items}) : null; if (page) return new Promise(done => setTimeout(() => done(json(page)), window.__ntDelay || 0)); /* sleep-ok: fixture response delay preserves the stale-read ordering */ const u = window.__reviewFixtureURL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase();
                    if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Review preview text', { headers: { 'Content-Type': 'text/plain' } }));
                    if (u.pathname === '/api/team-artifacts') return new Promise(done => setTimeout(() => done(json({ artifacts: [], has_more: false })), window.__ntDelay || 0));
                    const m = u.pathname.match(/^\\/api\\/board\\/bulk\\/artifacts(?:\\/([0-9a-f]{64})\\/review)?$/);
                    if (!m) return original(url, opts);
                    if (!m[1]) return json({ project: 'bulk', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    const it = window.__items.find(a => a.id === m[1]), body = opts.body ? JSON.parse(opts.body) : {};
                    if (body.decision === 'ignore') it.tags = it.tags.filter(x => x !== 'for review').concat('ignored');
                    if (body.decision === 'unignore') it.tags = it.tags.filter(x => x !== 'ignored').concat('for review');
                    return json({ id: it.id, tags: it.tags }); }; return true; })()`);

            await ev(`fetch('/api/board/bulk/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'W' }) }).then(r => r.status)`);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 3`, `${at}three review rows`, 15000);
            await ev(`document.querySelectorAll('.nl-group-toggle[aria-expanded=false]').forEach(b=>b.click());if(innerWidth<768)document.querySelector('.nl-phone-select').click();true`);
            const first = `document.querySelector('${T} .nl-file')`;
            await ev(`(${first}).querySelector('[data-ir-ctl="menu"]').click();true`);
            await waitFor(`(${first}).querySelector('[role=menu]:not([hidden])')`, at+'file More opens');
            assert.deepEqual(await ev(`[...(${first}).querySelectorAll('[role=menuitem]')].map(b=>b.textContent.trim())`), mobile ? ['Open', 'Open file', 'Dismiss'] : ['Open file', 'Dismiss'], at+'pending file offers Dismiss after Open');
            await ev(`[...(${first}).querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Dismiss').click();true`);
            await waitFor(`document.querySelectorAll('${T} .nl-file').length===2`, at+'Dismiss removes the pending file');
            await waitFor(`[...document.querySelectorAll('.toast')].some(t=>/Dismissed/.test(t.textContent)&&t.querySelector('button'))`,at+'file Undo toast');
            await ev(`[...document.querySelectorAll('.toast')].find(t=>/Dismissed/.test(t.textContent)).querySelector('button').click();true`);
            await waitFor(`document.querySelectorAll('${T} .nl-file').length===3`,at+'Undo restores file');
            await ev(`(async()=>{const R=await import((window.__coralStatic||'/static/')+'inbox_row.js');window.__rowMenus=[];for(const kind of ['item','question','task','permission'])for(const phone of [false,true]){const m={kind,title:kind,key:kind,open:{run(){}},actions:[{label:'Dismiss',run(){}}],more:[{label:'Delete',danger:true,run(){}},{label:'Open file',run(){}}]};const row=R.rowOf(m,{phone}).row;window.__rowMenus.push({kind,phone,hover:[...row.querySelectorAll('.ir-hover>button')].map(b=>b.textContent),menu:R.menuItems(m,{phone}).map(a=>a.label)});}return true})()`);
            for(const r of await ev('window.__rowMenus')){assert.ok(!r.hover.includes('Dismiss'),at+r.kind+' Dismiss only in More');assert.ok(r.menu.indexOf('Dismiss')>r.menu.indexOf('Open file')&&r.menu.indexOf('Dismiss')<r.menu.indexOf('Delete'),at+r.kind+' shared safe order');}
            await removeBoards(ev,['bulk']).catch(()=>{});
        }
    } finally { await removeBoards(ev,['bulk']).catch(()=>{});await client.close(); }
    if(failures.length)throw new Error(failures.join('\n'));
    console.log('PASS shared More holds Dismiss after Open; pending file Dismiss removes with Undo at 1280 and 390');
})().catch(e=>{console.error(e);process.exitCode=1;});
