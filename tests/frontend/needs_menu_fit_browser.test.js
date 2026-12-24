// #12696 also checks hit targets beyond every clipping ancestor, not only viewport bounds.
// A row's ⋯ menu on Needs you opens where its dots are (#12383, QA Reviewer 2's find on #12231): the rule that makes the dots' wrapper the menu's anchor (position: relative) lived in the team page's stylesheet, which is not loaded
// when the Inbox is the first page, so on a phone the menu was anchored to the whole main stage, 242 px off to the right, and opening it scrolled the page sideways to reach it (the stage was 632 px wide in a 390 px window).
// On the row library (task #22474) a row's ⋯ is .ir-more, and its menu ([role=menu], built on its first open) is placed fixed against the dots by menu_button.js; on a computer the row's hover bar (.ir-hover, over the
// status and time) holds its actions and the ⋯ while the pointer or the keyboard is on it; on a phone the strip shows only the ⋯. At 1280 with 32 px text the menu checks run on the hover bar's ⋯ (task #22379's narrow row:
// the library keeps the title's room, as its right-side slots are fixed), at 1280 with 16 px text the hover bar itself is checked, on the permission prompt's row (its clipping waits on task #22472): a plain question's Answer is in its hover bar on a computer and in its strip on a phone, the question opening with its choices (task #27128; before, since task #23418, it sat in the row at rest).
// 1280 (16 and 32 px text) and 390 px: the stage fits its window before and after, its scroll position stays 0, the menu hangs from its dots (its fixed rectangle is within 4 px of the dots, or clamped at the viewport edge, #12383; it is under the
// dots, or above them, and spans their column), the whole menu (or the hover actions) is on the screen and every item takes a real
// pointer click, Escape closes the phone menu; a permission prompt's choices are never clipped. A file row has no ⋯ or row buttons by design (its review decisions are in the viewer it opens, needs_ledger_browser), so the old
// option B review buttons (#12231) are retired here. Review files, a permission prompt and a question stubbed in the page.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { openFolded } = require('./helpers/needs_ledger');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'b-' + Date.now().toString(36), T = '#group-table-view';
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, font] of [[1280, 800, false, 16], [1280, 800, false, 32], [390, 844, true, 16]]) {
            const at = `${w} px, ${font}px text: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await ev(`localStorage.clear(); sessionStorage.clear(); true`); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460): acked on the test server */ await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`document.documentElement.style.fontSize='${font}px';true`);
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const hex = n => n.toString(16).padStart(64, '0'), ago = m => new Date(Date.now() - m * 60000).toISOString(); const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.__posts = []; const items = [1, 2, 3].map(i => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 3000, created_at: ago(30 + i), source: 'upload', available: true, tags: ['for review'], uploader: 'Writer', produced_by: 'Writer' }));
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), method = (opts.method || 'GET').toUpperCase();
                    if (method === 'GET' && u.pathname === '/api/board/${team}/artifacts') return json({ project: '${team}', artifacts: items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    if (method === 'POST' && /\\/artifacts\\/[0-9a-f]{64}\\/review$/.test(u.pathname)) { const b = JSON.parse(opts.body); window.__posts.push(b.decision); const it = items.find(a => u.pathname.includes(a.id)); if (b.decision === 'ignore') it.tags = ['for review', 'ignored']; return json({ id: it.id, state: b.decision, changed: true, tags: it.tags, delivered: false }); }
                    if (u.pathname === '/api/operator-asks') return json([{ board: '${team}', kind: 'ask', id: 41, asker: 'Lead', text: 'Which port should the test server use?', at: ago(20) }]);
                    return original(url, opts); };
                return true; })()`);
            await ev(`(() => { const original=window.fetch; window.fetch=(u,o={})=> /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({messages:[],total:0,prompt_options:{ask_id:'clip-ask',question:'Proceed?',options:[{n:1,label:'Yes, proceed (y)',action:'select'},{n:2,label:'No, and tell Codex what to do differently (esc)',action:'select'}]}}),{headers:{'content-type':'application/json'}})) : original(u,o); const entry=window.__m.entry.bind(window.__m); window.__m.entry=a=>({...entry(a),waiting_for_input:true,waiting_kind:'permission',waiting_summary:'Proceed?',waiting_since:new Date().toISOString()}); window.__m.add('clip-agent','clip',1,{sleeping:false,board_project:'${team}',session_id:'clip-agent'}); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row')].filter(n => n.getClientRects().length).length === 5`, at + 'three reviews, a prompt and a question', 15000); await ev(framesJs(6));
            const one = `document.querySelector('${T} .nl-row.nl-question')`;
            const hov = `document.querySelector('${T} .nl-row.nl-permission')`; // the row whose hover bar is checked at a mouse: a prompt keeps Terminal there, as a plain question's hover bar holds its Answer (task #27128; in the row at rest from task #23418)
            const ms = `document.getElementById('main-stage')`;
            await waitFor(`document.querySelectorAll('${T} .nl-permission .inbox-answer').length === 2`, at+'prompt choices');
            await shot(`answers-${w}-${font}`);
            await openFolded(ev, waitFor); // a closed permission row is one compact line (task #28842): its choices show once it is opened
            const clipped = await ev(`(() => { const bad=[]; for(const b of document.querySelectorAll('${T} .inbox-answer')) { b.scrollIntoView({block:'center'}); /* a choice below the fold is scrolled to, not clipped (the list sits 52 px lower since #15540) */ const r=b.getBoundingClientRect(); for(let e=b.parentElement;e;e=e.parentElement){const c=getComputedStyle(e),q=e.getBoundingClientRect();if(/hidden|clip|auto|scroll/.test(c.overflowX) && (r.left<q.left-1 || r.right>q.right+1))bad.push(b.textContent+' clipped by '+e.className);if(/hidden|clip|auto|scroll/.test(c.overflowY) && (r.top<q.top-1 || r.bottom>q.bottom+1))bad.push(b.textContent+' vertically clipped by '+e.className);} } return bad; })()`);
            failures.push(...clipped.map(x=>at+x));

            assert.ok(await ev(`${ms}.scrollWidth <= ${ms}.clientWidth`), `${w}: the main stage fits its window before the menu opens`);
            let targets;
            const menuRow = mobile || font === 32; // the ⋯ menu's checks: a phone's strip, and the hover bar's ⋯ at 32 px text (task #22379)
            const mode = await ev(`(() => { const d = e => !!e && getComputedStyle(e).display !== 'none' && e.getClientRects().length > 0, ctl = r => [...r.querySelectorAll('.ir-hover > .btn:not(.ir-more)')].some(d), q = ${one}, p = ${hov}; return { more: d(q.querySelector('.ir-more')), hover: ctl(q), answer: [...q.querySelectorAll('.nl-actions button')].some(b => d(b) && b.textContent.trim() === 'Answer'), prompt: ctl(p) }; })()`);
            assert.deepEqual(mode, { more: true, hover: !mobile, answer: mobile, prompt: !mobile }, at + (mobile ? "a plain question shows Answer in its strip and its ⋯ (task #27128); " : "a plain question has its ⋯ and its Answer in the hover bar, none in the row at rest (task #27128: the row is as tall as any other); ") + (mobile ? "a phone's prompt shows no hover controls: " : "the prompt row has its hover controls: ") + JSON.stringify(mode));
            const OPEN = `document.querySelector('${T} .ir-more[aria-expanded=true]')`, MENU = `document.getElementById(${OPEN}?.getAttribute('aria-controls') || '-')`;
            if (menuRow) {
                await ev(`${one}.querySelector('.ir-more').focus(); true`); await ev(framesJs(3));
                if (!mobile) { const d = await ev(`(() => { const b = ${one}.querySelector('.ir-more').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: d.x, y: d.y }); await ev(framesJs(3)); } // a mouse user's pointer is on the dots they press (the hover bar shows while it is on the row)
                // the menu is opened until it is open: a late re-render of the rows (a fetch that settles after the first paint) replaces the row or closes the menu once, and the old fixed six frames then measured a menu that was not there (#17187, a TypeError on null in 1 of 3 runs)
                await waitFor(`(() => { const t = ${one}?.querySelector('.ir-more'); if (t?.getAttribute('aria-expanded') === 'true' && ${MENU}?.getClientRects().length) return true; if (t && t.getAttribute('aria-expanded') !== 'true') { t.focus(); t.click(); } return false; })()`, at + 'the row menu opens', 10000); await ev(framesJs(6));
                const after = await ev(`(() => { const ms = document.getElementById('main-stage'), menu = ${MENU}, r = menu.getBoundingClientRect(), d = ${OPEN}.getBoundingClientRect(); return { sw: ms.scrollWidth, cw: ms.clientWidth, left: ms.scrollLeft, pos: getComputedStyle(menu).position, anchor: menu.offsetParent === ${OPEN}.closest('.ir-row'), hangs: getComputedStyle(menu).position === 'fixed' && r.left <= d.right + 1 && r.right >= d.left - 1 && (Math.abs(r.top - d.bottom - 4) <= 1 || Math.abs(r.bottom - d.top + 4) <= 1 || Math.abs(r.top - 8) <= 1), active: (document.activeElement?.getAttribute('aria-label') || document.activeElement?.className || '').toString().slice(0, 40), menu: [Math.round(r.left), Math.round(r.right), Math.round(r.top), Math.round(r.bottom)], dots: [Math.round(d.left), Math.round(d.right), Math.round(d.top), Math.round(d.bottom)], vw: innerWidth, vh: innerHeight }; })()`);
                assert.ok(after.hangs && after.left === 0 && after.sw <= after.cw, `${w}: opening a row's menu does not scroll the page sideways (the menu hangs from its dots): ` + JSON.stringify(after));
                assert.ok(after.menu[0] >= 0 && after.menu[1] <= after.vw && after.menu[2] >= 0 && after.menu[3] <= after.vh, `${w}: the whole menu is on the screen: ` + JSON.stringify(after));
                // the list moves under the open menu with no scroll (something drawn above it late: on a loaded machine the menu stayed 45 px above its moved dots, task #23619): the menu follows its dots, there and back
                const moved = await ev(`(async () => { const frames = () => ${framesJs(3)}, hang = () => { const menu = ${MENU}, t = ${OPEN}; if (!menu || !t) return { open: false }; const r = menu.getBoundingClientRect(), d = t.getBoundingClientRect(); return { open: true, hangs: r.left <= d.right + 1 && r.right >= d.left - 1 && (Math.abs(r.top - d.bottom - 4) <= 1 || Math.abs(r.bottom - d.top + 4) <= 1 || Math.abs(r.top - 8) <= 1), menu: [Math.round(r.top), Math.round(r.bottom)], dots: [Math.round(d.top), Math.round(d.bottom)] }; };
                    const list = document.querySelector('${T}'), pad = document.createElement('div'); pad.style.height = '45px'; list.before(pad); await frames(); const down = hang(); pad.remove(); await frames(); return { down, back: hang(), left: document.getElementById('main-stage').scrollLeft }; })()`);
                assert.ok(moved.down.open && moved.down.hangs && moved.back.open && moved.back.hangs && moved.left === 0, `${w}: the list moves 45 px under the open menu: the menu still hangs from its dots, there and back: ` + JSON.stringify(moved));
                await shot(`menu-${w}-${font}`);
                targets = await ev(`(() => { const m = ${MENU}; window.__menuClicks = []; m.addEventListener('click', e => { const b = e.target.closest('[role=menuitem]'); if (b) { window.__menuClicks.push(b.textContent); e.stopImmediatePropagation(); e.stopPropagation(); } }, true); return [...m.querySelectorAll('[role=menuitem]')].map(b => { const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; const top = document.elementFromPoint(x, y); return { text: b.textContent, x, y, hit: b.contains(top), by: top ? (top.id ? '#' + top.id + ' ' : '') + top.tagName.toLowerCase() + '.' + [...top.classList].join('.') + ' in ' + (top.closest('[id]')?.id || '') : 'nothing (off screen)', box: [Math.round(r.top), Math.round(r.bottom)] }; }); })()`);
            } else {
                // a computer: the pointer on the row shows its actions in place of its time; they are on the screen, inside every box that clips, and take a real click
                const p = await ev(`(() => { const r = ${hov}.getBoundingClientRect(); r.y < 0 || r.bottom > innerHeight ? ${hov}.scrollIntoView({ block: 'center' }) : 0; const q = ${hov}.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + Math.min(q.height / 2, 20) }; })()`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(4));
                const after = await ev(`(() => { const ms = document.getElementById('main-stage'), box = ${hov}.querySelector('.ir-hover'), r = box.getBoundingClientRect(), cut = []; for (const b of [...box.querySelectorAll('button')].filter(b => b.getClientRects().length)) { /* a control not drawn here (a narrow row's Write an answer stays in the row, task #22359) is not clipped */ const q = b.getBoundingClientRect(); for (let e = b.parentElement; e && e !== document.body; e = e.parentElement) { const c = getComputedStyle(e), o = e.getBoundingClientRect(); if (/hidden|clip|auto|scroll/.test(c.overflowX + c.overflowY) && (q.left < o.left - 1 || q.right > o.right + 1 || q.top < o.top - 1 || q.bottom > o.bottom + 1)) cut.push(b.textContent + ' clipped by ' + e.className); } } return { sw: ms.scrollWidth, cw: ms.clientWidth, left: ms.scrollLeft, shown: !!box.getClientRects().length, n: [...box.querySelectorAll('button')].filter(b => b.getClientRects().length).length, box: [Math.round(r.left), Math.round(r.right), Math.round(r.top), Math.round(r.bottom)], cut, vw: innerWidth, vh: innerHeight }; })()`);
                assert.ok(after.shown && after.n >= 1 && after.left === 0 && after.sw <= after.cw, `${w}: the row's actions show on the pointer without scrolling the page sideways: ` + JSON.stringify(after));
                if (after.cut.length) failures.push(`${at}the row's hover actions are not clipped (waits on task #22472 while .ir-actions clips them): ` + JSON.stringify(after.cut)); // said at the end, so the rest still runs
                assert.ok(after.box[0] >= 0 && after.box[1] <= after.vw && after.box[2] >= 0 && after.box[3] <= after.vh, `${w}: the row's actions are on the screen: ` + JSON.stringify(after));
                await shot(`menu-${w}-${font}`);
                targets = await ev(`(() => { const m = ${hov}.querySelector('.ir-hover'); window.__menuClicks = []; m.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { window.__menuClicks.push(b.textContent); e.stopImmediatePropagation(); e.stopPropagation(); } }, true); return [...m.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => { const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return { text: b.textContent, x, y, hit: b.contains(document.elementFromPoint(x, y)) }; }); })()`);
            }
            for(const target of targets){
                if(!target.hit) failures.push(at+target.text+' is clipped or covered'+(target.by?' (under '+target.by+', item box '+JSON.stringify(target.box)+')':''));
                await client.Input.dispatchMouseEvent({type:'mouseMoved',x:target.x,y:target.y});
                await client.Input.dispatchMouseEvent({type:'mousePressed',x:target.x,y:target.y,button:'left',clickCount:1});
                await client.Input.dispatchMouseEvent({type:'mouseReleased',x:target.x,y:target.y,button:'left',clickCount:1});
            }
            const clicked=await ev('window.__menuClicks');
            if(!targets.length || JSON.stringify(clicked)!==JSON.stringify(targets.map(t=>t.text)))failures.push(at+'not every menu item received a real pointer click: '+JSON.stringify(clicked)+' of '+JSON.stringify(targets.map(t=>t.text)));
            if (menuRow) {
                await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
                await waitFor(`!${OPEN}`,at+'Escape closes the menu');
            }
            if (mobile) {
                // The shared library uses display:contents actions, unlike the legacy ledger above.
                // A clipped host and a row near the phone navigation reproduce the live menu bug.
                await ev(`(async()=>{const R=await import((window.__coralStatic||'/static/')+'inbox_row.js');const host=document.createElement('section');host.id='shared-menu-fit';Object.assign(host.style,{position:'fixed',left:'24px',right:'24px',top:'240px',bottom:'80px',overflow:'hidden',zIndex:'10',display:'flex',flexDirection:'column',justifyContent:'start',background:'var(--bg-primary)'});const list=R.rowList({label:'Shared menu regression'});const body=document.createElement('div');body.className='ir-body';body.style.height='160px';body.textContent='Question details fill the shared row.';list.append(R.rowOf({body,kind:'question',key:'shared-menu-fit',title:'Where should the release go?',context:['Release question'],more:['Open','Answer','Chat','Dismiss'].map(label=>({label,run(){}}))},{phone:true}).row);host.append(list);document.body.append(host);return true})()`);
                const more = `document.querySelector('#shared-menu-fit .ir-more')`;
                for (const nearBar of [false, true]) for (const fallback of [false, true]) {
                    await ev(`(()=>{const h=document.getElementById('shared-menu-fit');h.style.top='${nearBar?560:240}px';h.querySelector('.ir-body').style.height='${nearBar?0:160}px';return true})()`);
                    if (!fallback) await ev(`(()=>{const m=document.getElementById(${more}.getAttribute('aria-controls'));if(m){delete m.showPopover;delete m.hidePopover;}return true})()`);
                    if (fallback) await ev(`(()=>{const m=document.getElementById(${more}.getAttribute('aria-controls'));Object.defineProperty(m,'showPopover',{value:undefined,configurable:true});Object.defineProperty(m,'hidePopover',{value:undefined,configurable:true});return true})()`);
                    await ev(`${more}.focus();${more}.click();true`);
                    await waitFor(`document.getElementById(${more}.getAttribute('aria-controls'))?.hidden===false`,at+'shared row menu opens');await ev(framesJs(3));
                    const geometry=await ev(`(()=>{const t=${more},m=document.getElementById(t.getAttribute('aria-controls')),r=m.getBoundingClientRect(),n=document.querySelector('.phone-nav'),nr=n?.getBoundingClientRect(),limit=nr?.height?nr.top:innerHeight;window.__sharedMenuClicks=[];m.addEventListener('click',e=>{const b=e.target.closest('[role=menuitem]');if(b){window.__sharedMenuClicks.push(b.textContent);e.preventDefault();e.stopImmediatePropagation()}},{capture:true});const tr=t.getBoundingClientRect();return {open:m.matches(':popover-open'),visibility:getComputedStyle(m).visibility,pointer:getComputedStyle(m).pointerEvents,focused:document.activeElement?.outerHTML.slice(0,180),anchorGap:Math.min(Math.abs(r.top-tr.bottom),Math.abs(tr.top-r.bottom)),bounds:[r.left,r.top,r.right,r.bottom],limit,items:[...m.querySelectorAll('[role=menuitem]')].map(b=>{const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return {text:b.textContent,x,y,hit:b.contains(document.elementFromPoint(x,y)),hitNode:document.elementFromPoint(x,y)?.outerHTML.slice(0,200)}})}})()`);
                    await shot('shared-diagnostic-'+(nearBar?'bottom':'tall')+(fallback?'-fallback':''));
                    assert.ok(geometry.anchorGap<=8,at+'shared menu opens beside its toggle rather than below the tall row: '+JSON.stringify(geometry));
                    assert.ok(geometry.bounds[0]>=8&&geometry.bounds[2]<=w-8&&geometry.bounds[1]>=8&&geometry.bounds[3]<=geometry.limit-8,at+'shared menu stays above the tab bar and inside the viewport: '+JSON.stringify(geometry));
                    assert.ok(geometry.items.length===4&&geometry.items.every(b=>b.hit),at+'all four shared menu items pass hit testing: '+JSON.stringify(geometry));
                    await shot('shared-menu-'+w+'-'+font+(nearBar?'-near-bar':'')+(fallback?'-fallback':''));
                    for(const b of geometry.items){await client.Input.dispatchMouseEvent({type:'mousePressed',x:b.x,y:b.y,button:'left',clickCount:1});await client.Input.dispatchMouseEvent({type:'mouseReleased',x:b.x,y:b.y,button:'left',clickCount:1});}
                    assert.deepEqual(await ev('window.__sharedMenuClicks'),geometry.items.map(b=>b.text),'all shared items receive a real pointer click');
                    await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
                    assert.ok(await ev(`document.getElementById(${more}.getAttribute('aria-controls')).hidden&&document.activeElement===${more}`),'shared menu Escape restores its toggle');
                }
                await ev(`document.getElementById('shared-menu-fit').remove();true`);
            }
            await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 });
            await removeBoards(ev, [team]).catch(() => {});
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); try { await restoreLaunchNotice(ev); } catch (e) {} await client.close(); }
    assert.deepEqual(failures, [], 'Menus and prompt choices escape clipping: '+failures.join('; '));
    console.log('needs_menu_fit_browser: ok');
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
