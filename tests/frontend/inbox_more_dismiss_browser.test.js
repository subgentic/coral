// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// #22946: every offered Dismiss is in shared More; real file transport and Undo at both widths.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const silent = require('./helpers/silent_dismiss');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const assert = require('node:assert/strict');
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const S = `(window.__coralStatic || '/static/')`, T = '#group-table-view';
    const rowNames = () => ev(`[...document.querySelectorAll('${T} .nl-row')].map(r => (r.textContent.match(/bulk-0\\d/) || [''])[0])`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `localStorage.setItem('coral-inbox-group-mode','none');` });
        for (const [width, mobile] of [[1280, false], [390, true]]) {
            const at = `${width} px: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = i => ({ id: hex(i), name: 'bulk-0' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), produced_by: 'Writer', session_id: 's' + i });
                window.__items = [1, 2, 3].map(item);
                window.fetch = (url, opts = {}) => { const pageURL = new URL(String(url), location.href), page = pageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(pageURL, location.href, {'bulk${__boardRun}': window.__items}) : null; if (page) return json(page); const u = window.__reviewFixtureURL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase();
                    if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Review preview text', { headers: { 'Content-Type': 'text/plain' } }));
                    if (u.pathname === '/api/team-artifacts') return json({ artifacts: [], has_more: false });
                    const m = u.pathname.match(/^\\/api\\/board\\/bulk${__boardRun}\\/artifacts(?:\\/([0-9a-f]{64})\\/review)?$/);
                    if (!m) return original(url, opts);
                    if (!m[1]) return json({ project: 'bulk${__boardRun}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    const it = window.__items.find(a => a.id === m[1]), body = opts.body ? JSON.parse(opts.body) : {};
                    if (body.decision === 'ignore') it.tags = it.tags.filter(x => x !== 'for review').concat('ignored');
                    if (body.decision === 'unignore') it.tags = it.tags.filter(x => x !== 'ignored').concat('for review');
                    return json({ id: it.id, tags: it.tags }); }; return true; })()`);

            await ev(`fetch('/api/board/bulk${__boardRun}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'W' }) }).then(r => r.status)`);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 3`, `${at}three review rows`, 15000);
            await ev(`document.querySelectorAll('.nl-group-toggle[aria-expanded=false]').forEach(b=>b.click());true`);
            await ev(`import((window.__coralStatic||'/static/')+'menu_button.js').then(()=>true)`);
            await silent.installGuard(ev);
            const first = `document.querySelector('${T} .nl-file')`;
            await ev(`(${first}).querySelector('[data-ir-ctl="menu"]').click();true`);
            await waitFor(`(${first}).querySelector('[role=menu]:not([hidden])')`, at+'file More opens');
            const fileItems=await ev(`[...(${first}).querySelectorAll('[role=menuitem]')].map(b=>b.textContent.trim())`);
            assert.ok(fileItems.includes('Dismiss')&&fileItems.indexOf('Dismiss')>fileItems.indexOf('Open file'),at+'pending file offers Dismiss after Open: '+fileItems);
            if(mobile)assert.ok(await ev(`[...(${first}).querySelectorAll('[role=menuitem]')].every(b=>b.getBoundingClientRect().height>=44)`),at+'phone menu has 44px targets');
            if(process.env.CORAL_SCREENSHOT_DIR){const fs=require('node:fs');fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/file-more-${width}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}
            await ev(`[...(${first}).querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Dismiss').click();true`);
            await waitFor(`document.querySelectorAll('${T} .nl-file').length===2`, at+'Dismiss removes the pending file');
            await waitFor(`[...document.querySelectorAll('.toast')].some(t=>/Dismissed/.test(t.textContent)&&t.querySelector('button'))`,at+'file Undo toast');
            await ev(`[...document.querySelectorAll('.toast')].find(t=>/Dismissed/.test(t.textContent)).querySelector('button').click();true`);
            await waitFor(`document.querySelectorAll('${T} .nl-file').length===3`,at+'Undo restores file');
            await ev(`(async()=>{window.__asks=[{board:'bulk${__boardRun}',board_label:'Bulk',kind:'ask',id:42,asker:'Writer',text:'May I publish the draft?',at:new Date().toISOString()}];window.__closeBodies=[];const orig=window.fetch;window.fetch=(u,o={})=>{const path=new URL(String(u),location.href).pathname;const json=b=>Promise.resolve(new Response(JSON.stringify(b),{headers:{'Content-Type':'application/json'}}));if(path==='/api/operator-asks')return json(window.__asks);if(path==='/api/board/bulk${__boardRun}/asks/42/close'){const b=JSON.parse(o.body);window.__closeBodies.push(b);window.__asks=b.undo?[{board:'bulk${__boardRun}',board_label:'Bulk',kind:'ask',id:42,asker:'Writer',text:'May I publish the draft?',at:new Date().toISOString()}]:[];return json({ok:true});}return orig(u,o);};await import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true));return true})()`);
            const question = `document.querySelector('${T} .nl-question')`;
            await waitFor(`${question}`,at+'question appears');
            await ev(`document.querySelectorAll('.toast').forEach(t=>t.remove());(${question}).querySelector('[data-ir-ctl="menu"]').click();true`);
            await waitFor(`(${question}).querySelector('[role=menu]:not([hidden])')`,at+'question More opens');
            await ev(`[...(${question}).querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Dismiss').click();true`);
            await waitFor(`!${question}`,at+'Dismiss removes question');
            await waitFor(`[...document.querySelectorAll('.toast')].some(t=>/Dismissed/.test(t.textContent)&&t.querySelector('button'))`,at+'question Undo toast');
            assert.deepEqual(await ev('window.__closeBodies'),[{note:'Dismissed by the operator'}],at+'question closes quietly');
            await ev(`[...document.querySelectorAll('.toast')].find(t=>/Dismissed/.test(t.textContent)).querySelector('button').click();true`);
            await waitFor(`${question}`,at+'Undo restores question');
            assert.deepEqual(await ev('window.__closeBodies[1]'),{undo:true},at+'question Undo uses existing route');
            await ev(`(async()=>{const R=await import((window.__coralStatic||'/static/')+'inbox_row.js');window.__rowMenus=[];for(const kind of ['item','question','task','permission'])for(const phone of [false,true]){const m={kind,title:kind,key:kind,open:{run(){}},actions:[{label:'Dismiss',run(){}}],more:[{label:'Delete',danger:true,run(){}},{label:'Open file',run(){}}]};const row=R.rowOf(m,{phone}).row;window.__rowMenus.push({kind,phone,hover:[...row.querySelectorAll('.ir-hover>button')].map(b=>b.textContent),menu:R.menuItems(m,{phone}).map(a=>a.label)});}return true})()`);
            for(const r of await ev('window.__rowMenus')){assert.ok(!r.hover.includes('Dismiss'),at+r.kind+' Dismiss only in More');assert.ok(r.menu.indexOf('Dismiss')>r.menu.indexOf('Open file')&&r.menu.indexOf('Dismiss')<r.menu.indexOf('Delete'),at+r.kind+' shared safe order');}
            assert.deepEqual(await silent.reached(ev),[],at+'Dismiss sends nothing to an agent');
            await removeBoards(ev,["bulk" + __boardRun]).catch(()=>{});
        }
    } catch(e){console.error('menu diagnostic',await ev(`[...document.querySelectorAll('.nl-file [data-ir-ctl=menu]')].map(b=>({expanded:b.getAttribute('aria-expanded'),menu:b.getAttribute('aria-controls'),rect:b.getBoundingClientRect().toJSON(),row:b.closest('.nl-row').outerHTML}))`));throw e;} finally { await removeBoards(ev,["bulk" + __boardRun]).catch(()=>{});await client.close(); }
    if(failures.length)throw new Error(failures.join('\n'));
    console.log('PASS shared More holds Dismiss after Open; pending file Dismiss removes with Undo at 1280 and 390');
})().catch(e=>{console.error(e);process.exitCode=1;});
