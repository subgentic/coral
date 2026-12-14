// Inbox headers retain their folder-specific layout and accessible title/count.
// Compact Goals (#23923) has state chips and Filters on its main row; the search is on that row too (task #26570), not inside Filters.
// Check search reachability and screen bounds at1280/900/390, including390 at200%text.
// Other folders retain their existing header checks. Real isolated board with one goal and task.
const { connect } = require('./agent_view_harness');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const fs = require('node:fs');
const path = require('node:path');

const FOLDERS = [['needs', '/inbox/needs', 'Needs you'], ['tasks', '/inbox/tasks', 'Tasks'], ['goals', '/inbox/goals', 'Goals'], ['saved', '/inbox/saved', 'Saved'], ['chats', '/inbox/chats/all', 'All chats']];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const openMenu = async (clickJs, openCond, what) => { for (let n = 0; n < 4; n++) { await ev(clickJs + ';true'); try { await waitFor(openCond, what, 2500); return; } catch (e) { if (n === 3) throw e; } } }; // click until it is open: a redraw under CPU x4 can swallow the first click (#26238)
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const board = 'inbox-header-' + Date.now().toString(36);
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json() }))`);
    await showTasksTab(Page); // the Tasks tab is shown again for this suite (#22109)
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings'); };
    const shot = async (name, theme) => { // the review shots, when a folder is given (CORAL_SCREENSHOT_DIR)
        const dir = process.env.CORAL_SCREENSHOT_DIR || (process.env.RUNNER_TEMP && path.join(process.env.RUNNER_TEMP, 'out')); if (!dir) return;
        await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`); await settle(200);
        fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
    };
    const header = () => ev(`(() => { const bar = document.querySelector('#group-table-view .inbox-folder-toolbar'); if (!bar) return null;
        const row = bar.querySelector('.list-bar-search-row'), mid = e => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? Math.round(r.top + r.height / 2) : null; };
        const head = row.querySelector(':scope > .inbox-folder-head'), h2 = head && head.querySelector('h2'), cnt = head && head.querySelector('.session-group-count'), q = row.querySelector('input[type=search]'), tog = row.querySelector('.list-bar-toggle'), pills = row.querySelector('.team-tb-pills'), fm = row.querySelector(':scope > .filter-menu'); // the pills are one Name: value menu since task #24554
        const qb = q && q.getBoundingClientRect();
        return { title: h2 && h2.textContent, id: h2 && h2.id, count: cnt && cnt.textContent, rowH: Math.round(row.getBoundingClientRect().height), titleY: mid(h2), searchY: mid(q), iconY: mid(tog), pillsY: pills && pills.getClientRects().length ? mid(pills.querySelector('button')) : null,
            pillsShown: !!pills && pills.getClientRects().length > 0, headBox: (() => { const r = head.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })(), searchW: qb && Math.round(qb.width), oldHead: !!document.querySelector('#group-table-view .group-table-head'), over: document.documentElement.scrollWidth - innerWidth,
            menuShown: !!fm && fm.getClientRects().length > 0, menuY: fm && fm.getClientRects().length ? mid(fm.querySelector('button')) : null, menuR: fm && fm.getClientRects().length ? Math.round(fm.getBoundingClientRect().right) : null, menuChoices: fm ? fm.querySelectorAll('[role=menuitemcheckbox]').length : 0, iw: innerWidth,
            rowSelect: !!row.querySelector(':scope > .team-tb-select') && getComputedStyle(row.querySelector(':scope > .team-tb-select')).display !== 'none', order: [...row.children].filter(e => e.getClientRects().length).map(e => e.className.split(' ')[0]).join('>') }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load('/');
        await api('POST', `/api/board/${board}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator' });
        const made = await api('POST', `/api/board/${board}/goals`, { subscriber_id: 'orch', title: 'One row header', outcome: 'The header is one row.', done_when: 'The operator sees one row.' });
        const goalId = made.body.id || (made.body.goal && made.body.goal.id);
        await api('POST', `/api/board/${board}/tasks`, { created_by: 'orch', assigned_to: 'Operator', title: 'Header task', body: 'x', priority: 'medium', goal_id: goalId });
        for (const [label, w, h, mobile] of [['1280', 1280, 900, false], ['900', 900, 900, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const [key, url, title] of FOLDERS) {
                await load(url);
                if(key==='needs') {
                    await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js'),m=await import((window.__coralStatic||'/static/')+'inbox_tab.js');state.liveSessions=[{name:'Header agent',session_id:'header-agent',server:'local',agent_type:'claude',status:'idle',waiting_for_input:true,waiting_kind:'permission',waiting_summary:'Wants to run: echo header',waiting_since:new Date().toISOString()}];m.updateInboxTab();})()`);
                    await waitFor(`document.querySelector('.needs-ledger')`,'nonempty Needs header fixture');
                }
                await waitFor(`!!document.querySelector('#group-table-view .inbox-folder-toolbar .inbox-folder-head h2')`, `the ${title} header`, 15000); await settle(400);
                if (key === 'needs') {
                    const read = () => ev(`(()=>{const t=document.querySelector('.needs-ledger-toolbar'),p=document.querySelector('.nl-phone-summary'),title=document.getElementById('group-table-title'),r=n=>{const b=n?.getBoundingClientRect();return b?{w:b.width,h:b.height,l:b.left,right:b.right}:null};return {title:title?.textContent,id:title?.id,over:document.documentElement.scrollWidth-innerWidth,phone:r(p),select:r(p?.querySelector('.nl-phone-select:not([hidden])')||document.querySelector('#top-phone-bar .nl-phone-more-btn')) /* at rest Select is in the ⋯ (task #26221) */,search:r(innerWidth<768?document.querySelector('#top-phone-bar>.phone-bar-search'):t?.querySelector('input[type=search]')),tabs:[...t.querySelectorAll('.inbox-needs-tabs button')].map(n=>n.textContent),toggle:r(t.querySelector('.list-bar-toggle'))}})()`);
                    const n=await read();
                    check(`${label}: Needs you retains its accessible page title and bounded approved header`,n.title==='Needs you'&&n.id==='group-table-title'&&n.over<=0,JSON.stringify(n));
                    if(mobile){
                        check(`${label}: compact phone header includes a 44px Select control (the ⋯ that holds it at rest)`,n.phone?.w>0&&n.select?.w>=44&&n.select?.h>=44&&n.select.right<=w,JSON.stringify(n));
                        await ev(`document.querySelector('.nl-phone-count').click();true`);
                        await waitFor(`document.querySelector('.nl-tools-open')`,'phone count opens search and filters');
                        await ev(`document.querySelector('#top-phone-bar .phone-bar-find').click();true`); // the search opens from the header's magnifier (task #22717)
                        const tools=await read();check(`${label}: phone search and filters can be revealed without overflow`,tools.search?.w>0&&tools.toggle?.w>=44&&tools.toggle?.h>=44&&tools.over<=0,JSON.stringify(tools));
                    }else{
                        check(`${label}: desktop retains search, two attention tabs and filters`,n.search?.w>=158&&n.tabs.length===2&&n.toggle?.w>0,JSON.stringify(n));
                    }
                    await shot(`inbox-header-needs-${label}`,mobile?'dark':'light');
                    continue;
                }
                if (key === 'goals') { // #23923: approved compact row; task #26570 put the search back on it.
                    const read = () => ev(`(() => { const bar = document.querySelector('#group-table-view .inbox-folder-toolbar'), row = bar.querySelector('.list-bar-search-row'), toggle = row.querySelector('.list-bar-toggle'), panel = bar.querySelector('.list-bar-menu'), q = row.querySelector('input[type=search]'), find = document.querySelector('#top-phone-bar .phone-bar-find'), r = e => { if (!e) return null; const b = e.getBoundingClientRect(); return { l:b.left, r:b.right, w:b.width, h:b.height }; }; return { title:bar.querySelector('h2')?.textContent, id:bar.querySelector('h2')?.id, count:bar.querySelector('.session-group-count')?.textContent, rowH:row.getBoundingClientRect().height, panelOpen:!panel.hidden, inPanel:!!panel.querySelector('input[type=search]'), toggle:r(toggle), search:r(q), find:r(find), states:[...row.querySelectorAll('.gc-states [role=menuitemcheckbox]')].map(b=>(b.querySelector('.more-item-label')||b).textContent.trim()), stateBtn:row.querySelector('.gc-states .filter-menu-btn')?.getAttribute('aria-label'), over:document.documentElement.scrollWidth-innerWidth, iw:innerWidth }; })()`);
                    const g = await read(), name = `${label}: Goals`;
                    check(`${name}: compact row retains accessible title, count and six state choices (a State: value menu since task #24554)`, g.title === 'Goals' && g.id === 'group-table-title' && /\d+ goals?/.test(g.count) && g.states.join(',') === 'All,Active,Blocked,Backlog,Done,Dropped' && /^Goal state: /.test(g.stateBtn || ''), JSON.stringify(g));
                    check(`${name}: the search is on the row with Filters closed (task #26570; on a phone the top bar's 44 px magnifier opens it) and the row stays one bounded line`, !g.panelOpen && !g.inPanel && !!g.search && (mobile ? g.find?.w >= 44 && g.find?.h >= 44 : g.search.w >= 158) && g.rowH <= 64 && g.over <= 0 && g.toggle.w > 0, JSON.stringify(g));
                    for (const zoom of mobile ? ['', '32px'] : ['']) {
                        await ev(`document.documentElement.style.fontSize = ${JSON.stringify(zoom)};true`);
                        const opened = await read();
                        check(`${name} ${zoom ? '200%' : '100%'}: the search is reachable within the screen without Filters (task #26570)`, !opened.panelOpen && (mobile ? opened.find?.w >= 44 && opened.find?.h >= 44 && opened.find.r <= opened.iw && opened.toggle.w >= 44 && opened.toggle.h >= 44 && opened.toggle.r <= opened.iw : opened.search.w >= Math.min(158, opened.iw - 48) && opened.search.h > 0 && opened.search.l >= 0 && opened.search.r <= opened.iw) && opened.over <= 0, JSON.stringify(opened));
                        await openMenu(`document.querySelector('.gc-states.filter-menu>button').click()`, `!!document.querySelector('.gc-states.filter-menu [role=menu]:not([hidden])')`, 'Goals State menu (the row\'s, task #24554) opens');
                        const states = await ev(`[...document.querySelectorAll('.gc-states.filter-menu [role=menuitemcheckbox]')].map(n=>(n.querySelector('.more-item-label')?.textContent ?? n.textContent).trim()+' ')`); // the label, then a space, as the check reads it (task #24554: the row's menu)
                        check(`${name}: State menu preserves all six choices`, states.length === 6 && ['All','Active','Blocked','Backlog','Done','Dropped'].every(label=>states.some(t=>t.startsWith(label+' '))), JSON.stringify(states));
                        await ev(`document.querySelector('.gc-states.filter-menu>button').click();true`);
                        await shot(`inbox-header-goals-${label}-${zoom ? '200pct' : '100pct'}`, mobile ? 'dark' : 'light');
                        await ev(`document.documentElement.style.fontSize = '';true`);
                    }
                    continue;
                }
                const g = await header();
                const name = `${label}: ${title}`, two = title === 'Needs you';
                if (key === 'goals' || key === 'tasks') await shot(`inbox-header-${key}-${label}-${label === '1280' ? 'light' : 'dark'}`, label === '1280' ? 'light' : 'dark');
                check(`${name}: the title is the first thing of the toolbar's row (the page's title id), and there is no row of its own; on Needs you the two tabs come first and the title is for screen readers (#19904)`, g && g.title === title && g.id === 'group-table-title' && !g.oldHead && (two ? /^inbox-needs-tabs>inbox-folder-head/ : /^inbox-folder-head/).test(g.order || 'inbox-folder-head') , JSON.stringify(g));
                if (mobile) { // Saved at 390 (mock v4, MUST-5 on task #22405): Open/Done and the kinds, then Filters and the robot, left-aligned; the app bar names the folder and the count is said once, under the toolbar
                    check(`${name}: a phone's row has no title or count of its own (every folder's count but Needs you's is the top bar's pill, tasks #22711 and #22925; the top bar names the folder and its own title is one pixel for screen readers, #19082) and the Filters icon at the right (the top pill is the search, #13591; no tab strip, #13596)`, (two ? (g.headBox.w > 20 && g.headBox.h >= 10) : g.headBox.h <= 1) && g.searchW === 0 && g.rowH <= (two || key==='saved' ? 150 : 64) && g.over <= 0 && (key==='saved' || !g.pillsShown) && !g.rowSelect, JSON.stringify(g));
                    if (!two) { const pill = await ev(`(() => { const p = document.querySelector('#top-phone-bar .phone-count-pill'); return p && p.getClientRects().length ? p.textContent.trim() : null; })()`); check(`${name}: the top bar's pill says the folder's count instead (task #22925)`, !!pill && /\d/.test(pill), JSON.stringify(pill)); }
                } else {
                    const ys = [null /* the title is row 1 of every view's header (task #23103) */, g.searchY, g.iconY, g.pillsY].filter(y => y != null); // Needs you's header is two rows (#17450, N2): title, count and More, then the search, the strip and the icon
                    check(`${name}: the title, the search${g.pillsShown ? ', the pills' : ''} and the icon are on one line (same centre) under the title row`, ys.length >= 2 && Math.max(...ys) - Math.min(...ys) <= 6 && g.rowH <= 128 && g.over <= 0, JSON.stringify(g));
                    check(`${name}: the count is beside the title`, g.count !== null && (/^\d+$/.test(g.count) || (/Saved/.test(name) && /^(?:\d+ files? · \d+ messages?|\d+ saved)$/.test(g.count)) || (/Goals/.test(name) && /^\d+ goals?$/.test(g.count))), JSON.stringify(g.count)); // Goals says it in words since task #22851 (the phone bar's pill reads it), as Saved since task #22711
                    check(`${name}: the search keeps at least 10rem`, g.searchW >= 158, String(g.searchW));
                }
                if (mobile && (key === 'goals' || key === 'tasks')) {
                    // 200% text: the search gives way so the Filters icon stays whole inside the screen, at least a 44 px target (#8700, UI/UX's shot of #8662)
                    await ev(`document.documentElement.style.fontSize = '32px'; true`); await settle(400);
                    const z = await ev(`(() => { const row = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row'), t = row.querySelector('.list-bar-toggle').getBoundingClientRect(), q = row.querySelector('input[type=search]').getBoundingClientRect(); return { iconRight: Math.round(t.right), iconW: Math.round(t.width), iconH: Math.round(t.height), searchW: Math.round(q.width), vw: innerWidth, over: document.documentElement.scrollWidth - innerWidth }; })()`);
                    if (key === 'goals') await shot('inbox-header-goals-390-200pct-dark', 'dark');
                    check(`${name} at 200% text: the Filters icon is whole inside the screen (44 px or more) and the search shrinks to fit`, z.iconRight <= z.vw && z.iconW >= 44 && z.iconH >= 44 && z.over <= 0, JSON.stringify(z));
                    await ev(`document.documentElement.style.fontSize = ''; true`); await settle(300);
                }
                if (key === 'tasks') {
                    if (!mobile) {
                        check(`${name}: the quick filter is the Show: value menu in the row between the search and the icon, on the same line (task #24554)`, g.menuShown && g.menuY != null && Math.abs(g.menuY - g.searchY) <= 6 && !g.pillsShown && !g.rowSelect, JSON.stringify(g));
                        // the width runs out (the toolbar made narrow): the one menu button stays in the row, the row stays one line, the search keeps its minimum (task #24554: no select in the Filters panel)
                        await ev(`document.querySelector('#group-table-view .inbox-folder-toolbar').style.maxWidth = '560px'; true`); await settle(300);
                        const n = await header();
                        const ys = [n.searchY, n.iconY].filter(y => y != null);
                        check(`${name}: with less room the menu stays in the row and the row is still one line with the search at its minimum or more`, n.menuShown && Math.abs(n.menuY - n.searchY) <= 6 && !n.rowSelect && Math.max(...ys) - Math.min(...ys) <= 6 && n.rowH <= 128 && n.searchW >= 158 && n.over <= 0, JSON.stringify(n));
                        check(`${name}: the menu has the same choices (task #24554)`, n.menuChoices >= 4, JSON.stringify(n));
                        await ev(`document.querySelector('#group-table-view .inbox-folder-toolbar').style.maxWidth = ''; true`);
                    } else {
                        if (key === 'goals' || key === 'tasks') await shot(`inbox-header-${key}-390-sheet-dark`, 'dark');
                        check(`${name}: the choice is the Show: value menu, whole inside the phone's row (task #24554)`, g.menuShown && g.menuR <= g.iw && g.menuChoices >= 4 && g.over <= 0, JSON.stringify(g));
                    }
                }
            }
        }
    } finally { await removeBoards?.(ev, [board]).catch?.(() => {}); await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} Inbox header checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
