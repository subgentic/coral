// Task #27812 (the Operator: "clicking these icons expands the row height and behaves somewhat oddly"). A Needs you file row's icon actions (Save for later, Mark read, Dismiss, the ⋯) never change
// the row's height: not the press (:active), not the focus ring, not the tooltip, not the open ⋯ menu, and not the "Saving…" / "Dismissing…" words shown while the write is in flight (they float over
// the row's action line, out of flow). Mouse and keyboard, 1280 and 390, light and dark. Each write is held until the pending state is drawn and measured. Drives Chrome over CDP against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { expandGoals } = require('./helpers/needs_ledger');
const fs = require('node:fs');
const path = require('node:path');
const shots = process.env.CORAL_SCREENSHOT_DIR;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const team = 'icon-height-' + Date.now().toString(36), failures = [], report = [];
    const row = name => `[...document.querySelectorAll('#group-table-view .nl-row')].find(r=>r.getClientRects().length&&r.querySelector('.nl-title, .ir-title')?.textContent.includes(${JSON.stringify(name)}))`;
    const frames = n => ev(framesJs(n));
    const centre = sel => ev(`(()=>{const b=(${sel}).getBoundingClientRect();return {x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)}})()`);
    const mouse = async (sel, { hold } = {}) => { const at = await centre(sel); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y }); await Input.dispatchMouseEvent({ type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 }); if (hold) await hold(); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 }); };
    const enter = async sel => { await ev(`(()=>{const b=${sel};b.closest('.nl-row')?.focus();b.focus();if(document.activeElement!==b)throw Error('no focus on '+b.getAttribute('aria-label'));return true})()`); await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); };
    // the row's height on every frame while it is listed (a leaving row's collapse to nothing is its exit, not a change of height)
    const watch = name => ev(`(()=>{const find=()=>${row(name)};const r0=find();const st=window.__watch={base:r0.getBoundingClientRect().height,max:0,stop:false,pending:false};const tick=()=>{if(st.stop)return;const r=find();if(r&&!r.classList.contains('inbox-action-leaving')){st.max=Math.max(st.max,r.getBoundingClientRect().height);st.pending||=r.classList.contains('inbox-action-pending');}requestAnimationFrame(tick)};tick();return st.base})()`); // raf-ok: the sampler reads the row on every frame while the action runs; a timer could miss a one-frame growth
    const stop = () => ev(`(()=>{const st=window.__watch;st.stop=true;return {base:st.base,max:st.max,pending:st.pending}})()`);
    const check = (what, st) => { report.push(`${what}: ${st.base} -> max ${st.max}${st.pending ? ' (pending drawn)' : ''}`); if (st.max > st.base + 0.5) failures.push(`${what}: the row grew from ${st.base} to ${st.max} px`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        let round = 0;
        for (const width of [1280, 390]) for (const theme of ['light', 'dark']) for (const how of ['mouse', 'keyboard']) {
            const at = `${width} ${theme} ${how}`, r = ++round;
            try {
                await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                if (r === 1) assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Icon Writer',job_title:'Writer'})}).then(r=>r.status)`), 200);
                await ev(`(() => {
                    localStorage.removeItem('coral-inbox-needs-filters'); document.documentElement.setAttribute('data-theme', '${theme}');
                    const style=document.createElement('style'); style.textContent='*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(style);
                    window.__reviewItems=['Save me','Read me','Drop me'].map((n,i)=>({id:(${r}*16+i+1).toString(16).padStart(64,'0'),name:n+'.txt',media_type:'text/plain',size:30,created_at:new Date(Date.now()-(10-i)*60000).toISOString(),task_id:0,source:'upload',available:true,session_id:'writer-a',produced_by:'Writer A',tags:['for review']}));
                    const original=window.fetch, json=(body,status=200)=>Promise.resolve(new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}})), held=f=>(window.__free?Promise.resolve():new Promise(res=>(window.__holds||=[]).push(res))).then(f); // each write waits for the test to let it go, so its pending state is drawn and measured
                    window.fetch=(url,opts={})=>{
                        const pu=new URL(String(url),location.href), page=pu.pathname==='/api/team-artifacts'?window.__reviewFixturePage(pu,location.href,{'${team}':window.__reviewItems}):null; if(page) return json(page);
                        if(pu.pathname.endsWith('/review-drafts')) return json({drafts_supported:false,drafts:[],count:0,revision:0,can_write:false,can_send:false});
                        const u=window.__reviewFixtureURL(String(url),location.origin);
                        if(u.pathname==='/api/board/${team}/artifacts') return json({project:'${team}',artifacts:window.__reviewItems.filter(a=>!u.searchParams.has('tag')||a.tags.includes(u.searchParams.get('tag'))),has_more:false});
                        if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/review')&&opts.method==='POST') return held(()=>{const id=u.pathname.split('/').at(-2),d=JSON.parse(opts.body).decision;window.__reviewItems=window.__reviewItems.filter(a=>a.id!==id);return json({id,state:d==='save'?'saved':d==='ignore'?'ignored':d,changed:true,tags:[],delivered:false});});
                        if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/tags')) return held(()=>{const id=u.pathname.split('/').at(-2),tags=JSON.parse(opts.body).tags;window.__reviewItems.find(a=>a.id===id).tags=tags;return json({tags});});
                        return original(url,opts);
                    }; return true;
                })()`);
                await ev(`window.switchNavTab('hub-inbox');true`);
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length>=3&&!!(${row('Drop me')})`, 'the three review files in Needs you', 15000);
                await expandGoals(ev, waitFor);
                const wide = width === 1280;
                const btn = (name, label) => `[...(${row(name)}).querySelectorAll('.ir-hover > button')].find(b=>(b.getAttribute('aria-label')||'').startsWith(${JSON.stringify(label + ':')}))`;
                const more = name => `(${row(name)}).querySelector('.ir-more')`;
                const item = label => `[...document.querySelectorAll('[role=menu]:not([hidden]) [role=menuitem]')].find(b=>b.getClientRects().length&&b.textContent.trim()===${JSON.stringify(label)})`;
                const press = (sel, hold) => how === 'mouse' ? mouse(sel, { hold }) : enter(sel);
                // hover reveals the action line: the row keeps its height
                { const c = await centre(row('Read me')); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: c.x, y: c.y }); await frames(2); }
                // the ⋯ menu opens over the rows, never inside one
                await watch('Read me');
                await press(more('Read me'), () => frames(2));
                await waitFor(`!!(${item('Dismiss')})`, 'the ⋯ menu is open');
                await frames(3); check(`${at} ⋯ menu open`, await stop());
                await ev(`(${more('Read me')}).click();true`); await waitFor(`!(${item('Dismiss')})`, 'the ⋯ menu closes');
                // each icon action (at 390 the same action from the ⋯ menu), with its pending words drawn
                for (const [name, label, gone] of [['Read me', 'Mark read', false], ['Save me', 'Save for later', true], ['Drop me', 'Dismiss', true]]) {
                    await ev(`window.__free=false;true`); await watch(name);
                    if (wide) {
                        if (how === 'mouse') { const c = await centre(btn(name, label)); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: c.x, y: c.y }); await frames(2); } // the tooltip's hover
                        await press(btn(name, label), () => frames(3)); // held down: :active
                    } else {
                        await press(more(name)); await waitFor(`!!(${item(label)})`, `${label} in the ⋯ menu`);
                        await press(item(label));
                    }
                    await waitFor(`(window.__holds||[]).length>0`, `${label} is in flight`); await frames(3);
                    { const cover = await ev(`(()=>{const r=${row(name)};const c=r?.querySelector(':scope > .inbox-action-status:not(.inbox-action-error)');if(!c)return null;const k=c.getBoundingClientRect(),out=[...r.querySelectorAll('.ir-actions > button, .ir-choices > button, .ir-choices .btn')].filter(b=>b.getClientRects().length&&getComputedStyle(b).visibility==='visible').map(b=>b.getBoundingClientRect()).filter(b=>b.top<k.bottom&&b.bottom>k.top&&(b.left<k.left-0.5||b.right>k.right+0.5)).map(b=>[Math.round(b.left),Math.round(b.right)]);return {chip:[Math.round(k.left),Math.round(k.right),Math.round(k.top),Math.round(k.bottom)],row:Math.round(r.getBoundingClientRect().right),out}})()`);
                      if (cover?.out.length) failures.push(`${at} ${label}: the in-flight words leave buttons showing beside them: ${JSON.stringify(cover)}`); }
                    if (shots && how === 'mouse' && label === 'Mark read' && await ev(`!!(${row(name)})?.classList.contains('inbox-action-pending')`)) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `inbox-row-icon-pending-${width}-${theme}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } // the in-flight words over the action line
                    await ev(`window.__free=true;(window.__holds||[]).splice(0).forEach(r=>r());true`); // the write lands
                    await waitFor(gone ? `!(${row(name)})` : `!!(${row(name)})&&!(${row(name)}).classList.contains('inbox-action-pending')&&window.__reviewItems.find(a=>a.name===${JSON.stringify(name + '.txt')}).tags.includes('read')`, `${label} lands`, 8000);
                    await frames(3);
                    const st = await stop(); check(`${at} ${label}`, st);
                    if (!gone) { const after = await ev(`(${row(name)}).getBoundingClientRect().height`); if (Math.abs(after - st.base) > 0.5) failures.push(`${at} ${label}: after, the row is ${after} px, was ${st.base}`); }
                }
                console.log('PASS icon row height ' + at);
            } catch (error) { failures.push(at + ': ' + error.message); console.error(failures.at(-1)); }
        }
        console.log(report.join('\n'));
        if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, 'inbox-row-icon-heights.txt'), report.join('\n') + '\n'); }
        assert.equal(failures.length, 0, failures.join('\n'));
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
