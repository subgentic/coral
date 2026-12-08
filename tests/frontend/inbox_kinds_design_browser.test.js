// #22192: v19 file rows keep each media/report record independently openable, with file glyphs, version, question and New.
// Check the Kind count plus the real hover and selected states; review decisions live in the viewer.
// Task #22535 (mock v4): the rows are the shared row: the glyph is .ir-kind's SVG, the question is the context line (.ir-context), New the status chip.
const { expandGoals, kindItems } = require('./helpers/needs_ledger');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, team = 'kd';
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'W' }) }).then(r => r.status)`);
        await ev(`(() => { const original = window.fetch, json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'Content-Type': 'application/json' } }));
            const hex = n => n.toString(16).padStart(64, '0');
            const item = (i, name, type, extra = {}) => ({ id: hex(i), name, media_type: type, size: 30, created_at: new Date(Date.now() - (20 - i) * 60000).toISOString(), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(i), uploaded_by: 'Video Producer', produced_by: 'Video Producer', review_question: 'Anything to change?', ...extra });
            window.__items = [
                item(1, 'promo-cut-1.mp4', 'video/mp4', { goal_id: 3, goal_title: 'Promo video', task_id: 9, task_title: 'Cut 1', waits_on_this: { count: 1, top_title: 'Publish', priority: 'high', closes_goal: 'Promo video' } }),
                item(2, 'landing-hero.html', 'text/html'),
                item(3, 'promo-script.md', 'text/markdown', { version: 3 }),
                item(4, 'done-request.md', 'text/markdown', { kind: 'done' }),
                item(5, 'release-summary.md', 'text/markdown', { kind: 'release' }),
                item(6, 'daily-digest.md', 'text/markdown', { kind: 'digest' }),
                item(7, 'decisions.md', 'text/markdown', { kind: 'decided' })];
            window.fetch = (url, opts = {}) => { const p = new URL(String(url), location.href), page = p.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(p, location.href, { '${team}': window.__items }) : null; if (page) return json(page); const u = window.__reviewFixtureURL(String(url), location.origin);
                if (u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('preview', { headers: { 'Content-Type': 'text/plain' } }));
                if (u.pathname === '/api/operator-asks') return json([]);
                if (u.pathname !== '/api/board/${team}/artifacts') return original(url, opts);
                return json({ project: '${team}', artifacts: window.__items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false }); }; return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`document.querySelectorAll('${T} .nl-file').length >= 7`, 'the seven rows', 20000);
        await new Promise(r => setTimeout(r, 600)); // sleep-ok: the list's first paint and the kind icons settle
        await expandGoals(ev, waitFor);
        const rows = await ev(`(()=>[...document.querySelectorAll('${T} .nl-file')].map(r=>({name:r.querySelector('.nl-file-open')?.firstChild?.textContent,icon:r.querySelector(':scope>.ir-kind svg')?.innerHTML||'',role:r.querySelector(':scope>.ir-kind')?.getAttribute('role')||'',label:r.querySelector(':scope>.ir-kind')?.getAttribute('aria-label')||'',version:r.querySelector('.nl-version')?.textContent||'',fresh:!!r.querySelector('.nl-new.ir-tone-blue')&&r.querySelector('.nl-new').textContent.trim()==='New',question:r.querySelector(':scope>.ir-main .ir-quote-line, :scope>.ir-main .ir-context')?.textContent||'',inline:!!r.querySelector('.inbox-main-action:not([hidden])')})))()`);
        const by = n=>rows.find(r=>r.name===n)||{};
        check(rows.length===7, 'all seven media/report records remain present');
        // task #22535 (shared row, mock v4): the kind is the row's 18 px glyph (.ir-kind, an SVG named by its aria-label): a web page has the page glyph and says 'Web page', a document or a video the document glyph; every kind cell is an image with a name
        check(rows.every(r=>r.icon&&r.role==='img'&&r.label)&&by('landing-hero.html').label==='Web page'&&by('landing-hero.html').icon!==by('promo-script.md').icon&&by('promo-script.md').icon===by('promo-cut-1.mp4').icon&&/^(File|Document)$/.test(by('promo-script.md').label)&&/^(File|Document)$/.test(by('promo-cut-1.mp4').label), 'media use the v19 file glyphs and accessible identity: '+JSON.stringify(rows));
        for(const name of ['done-request.md','release-summary.md','daily-digest.md','decisions.md']) check(!!by(name).name, 'the '+name+' report remains independently openable');
        { const t = await ev(`[...document.querySelectorAll('${T} .nl-file')].find(r=>r.textContent.includes('promo-cut-1.mp4'))?.querySelector('.nl-blocks')?.textContent||''`); check(/^High priority: .Publish. waits on this · last task of goal .Promo video.$/.test(t), 'a Waiting on you row says what waits on it and the goal it closes, as a plain item of its context line (Fable, task #23262 SHOULD b): '+JSON.stringify(t)); }
        check(by('promo-script.md').version==='version 3', 'the current file version remains beside its name');
        // mock v4: an Item's context line carries its review ask (the file's question); an unread file's status chip says New, in blue (the Operator's report: an unread review file that says only 'To review' reads as not new; task #22510)
        check(rows.every(r=>r.fresh&&r.question.includes('Anything to change?')&&!r.inline), 'each file retains New and its question; decisions are reached through the viewer: '+JSON.stringify(rows));
        check((await kindItems(ev,waitFor)).includes('For review 7'), 'the Kind menu counts all seven files');
        const target = await ev(`(()=>{const r=document.querySelectorAll('${T} .nl-file')[2];r.scrollIntoView({block:'center'});const b=r.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+6}})()`);
        await client.Input.dispatchMouseEvent({type:'mouseMoved',...target});
        const hover = await ev(`(()=>{const rows=[...document.querySelectorAll('${T} .nl-file')];return {hit:rows[2].matches(':hover'),a:getComputedStyle(rows[2]).backgroundColor,b:getComputedStyle(rows[3]).backgroundColor}})()`);
        check(hover.hit&&hover.a!==hover.b, 'hover identifies the row under the pointer: '+JSON.stringify(hover));
        await ev(`document.querySelectorAll('${T} .nl-file')[3].querySelector('.nl-check').click();true`);
        await waitFor(`document.querySelectorAll('${T} .nl-file')[3].classList.contains('nl-is-selected')`, 'the ticked file is selected');
        const selection = await ev(`(()=>{const rows=[...document.querySelectorAll('${T} .nl-file')];return {checked:rows[3].querySelector('.nl-check').checked,a:getComputedStyle(rows[3]).backgroundColor,b:getComputedStyle(rows[4]).backgroundColor,summary:document.querySelector('.nl-summary').textContent}})()`);
        check(selection.checked&&selection.a!==selection.b&&/1 selected/.test(selection.summary), 'selection remains visibly distinct and counted: '+JSON.stringify(selection));
        await shot('inbox-kinds-1280-dark');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS v19 files: media glyphs, independent reports, version, New, Kind count, hover and selection');
})().catch(e => { console.error(e); process.exit(1); });
