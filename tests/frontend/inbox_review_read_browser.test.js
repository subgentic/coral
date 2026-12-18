// #9277 (operator, 2.0.1): opening a review artifact from Needs you gives it the 'read' tag. It STAYS listed (shown with a "read" tag and a Mark unread button) but it no longer counts: the Inbox badge and the
// Needs you count drop, everywhere the count is read; Mark unread takes the tag off and the count comes back; a failed save keeps the item counting and says so. The tag is the artifacts' own, set through the
// owner-protected tags route (no new route). Opening an already-read item writes nothing. 1280 and 390, light and dark shots. Drives Chrome over CDP against the isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { expandGoals } = require('./helpers/needs_ledger');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'review-read-' + Date.now().toString(36), failures = [];
    const row = name => `[...document.querySelectorAll('#group-table-view .nl-row, #team-panel-needs .nl-row')].find(r=>r.getClientRects().length&&r.textContent.includes(${JSON.stringify(name)}))`;
    const badge = () => ev(`document.getElementById('nav-tab-hub-inbox-badge').textContent`);
    const navCount = () => ev(`(() => { const e = [...document.querySelectorAll('.view-list-item, [data-view-key="needs"], #inbox-nav [data-key="needs"]')].find(x => /Needs you/.test(x.textContent)); return e ? e.textContent.replace(/Needs you/, '').trim() : null; })()`);
    const YES = "(()=>{const m=document.getElementById('confirm-modal');if(m&&getComputedStyle(m).display!=='none')document.getElementById('confirm-modal-yes').click();return true})()"; // an unopened file asks 'Approve without opening?' (#11999)
    const click = async (name, label) => {
        if(label==='Mark unread') {
            await ev(`window.openTeamPage(${JSON.stringify(team)},{tab:'needs'})`);
            await waitFor(`document.querySelector('#team-panel-needs .nl-row')?.getClientRects().length>0`,'supported team-scoped read actions');
            await ev(`(()=>{const r=${row(name)};if(![...r.querySelectorAll('button')].some(b=>(b.getAttribute('aria-label')||b.textContent||'').trim().startsWith('Mark unread')))r.querySelector('button[aria-label^="More actions"]').click();return true})()`);
            await waitFor(`!![...document.querySelectorAll('button,[role=menuitem]')].find(b=>(b.getAttribute('aria-label')||b.textContent||'').trim().startsWith('Mark unread'))`,'the Mark unread action (at 390 it is in the row\'s More actions menu)');
            await ev(`[...(${row(name)}).querySelectorAll('button'),...document.querySelectorAll('.ir-menu button,[role=menuitem],.menu-item')].find(b=>(b.getAttribute('aria-label')||b.textContent||'').trim().startsWith('Mark unread')).click();true`);
            await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs'));true`);
            await expandGoals(ev,waitFor);return;
        }
        await ev(`(${row(name)}).querySelector('.nl-file-open').click();true`);
        if(label==='Approve') { await waitFor(`document.querySelector('.artifact-review-approve')?.disabled===false`,'viewer ready before Approve');await ev(`document.querySelector('.artifact-review-approve').click();true`); }
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        for (const width of [1280,390]) {
            try {
                await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
                await Emulation.setTouchEmulationEnabled({enabled:width===390});
                await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Review Writer',job_title:'Writer'})}).then(r=>r.status)`),200);
                await ev(`(() => {
                    localStorage.removeItem('coral-inbox-needs-filters');
                    const style=document.createElement('style'); style.textContent='*,*::before,*::after{transition:none!important;animation:none!important}';document.head.append(style);
                    window.__tagWrites=[];window.__tagFail=false;
                    window.__reviewItems=[1,2,3].map(i=>({id:i.toString(16).padStart(64,'0'),name:'Read me '+i+'.txt',media_type:'text/plain',size:30,created_at:new Date(Date.now()-(10-i)*60000).toISOString(),task_id:0,source:'upload',available:true,session_id:'writer-a',produced_by:'Writer A',tags:['for review']}));
                    const original=window.fetch, json=(body,status=200)=>Promise.resolve(new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}}));
                    window.fetch=(url,opts={})=>{
                        const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': window.__reviewItems}) : null; if (reviewPage) return json(reviewPage); const u=window.__reviewFixtureURL(String(url), location.origin);
                if (new URL(String(url), location.href).pathname.endsWith('/review-drafts')) return json({drafts_supported:false,drafts:[],count:0,revision:0,can_write:false,can_send:false});
                        if(u.pathname==='/api/board/${team}/artifacts'){
                            const items=window.__reviewItems.filter(a=>!u.searchParams.has('tag')||a.tags.includes(u.searchParams.get('tag')));
                            return json({project:'${team}',artifacts:items,has_more:false});
                        }
                        if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/review')&&opts.method==='POST'){
                            const id=u.pathname.split('/').at(-2),body=JSON.parse(opts.body);(window.__decisions=window.__decisions||[]).push({id,decision:body.decision});
                            window.__reviewItems=window.__reviewItems.filter(a=>a.id!==id);return json({id,state:'approved',changed:true,tags:['approved'],delivered:true,to:'Writer'});
                        }
                        if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/tags')){
                            if(window.__tagFail)return json({error:'Tag save failed'},500);
                            const id=u.pathname.split('/').at(-2),body=JSON.parse(opts.body);window.__tagWrites.push(body.tags);
                            window.__reviewItems.find(a=>a.id===id).tags=body.tags;return json({tags:body.tags});
                        }
                        if(u.pathname.startsWith('/api/artifacts/')&&/^[0-9a-f]{64}$/.test(u.pathname.split('/')[3])&&(u.pathname.split('/').length===4||u.pathname.split('/')[4]==='content'))return Promise.resolve(new Response('Review preview text',{headers:{'Content-Type':'text/plain'}}));
                        return original(url,opts);
                    };return true;
                })()`);
                await ev(`window.switchNavTab('hub-inbox');true`);
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await waitFor(`document.querySelector('.needs-ledger .nl-file')`,'the review artifacts in Needs you',15000);
                await expandGoals(ev,waitFor);
                assert.equal(await badge(),'3','three unread items count');
                // opening one: it is read
                await click('Read me 1.txt','Open');
                await waitFor(`document.body.textContent.includes('Review preview text')`,'artifact preview');
                await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent==='2'`,'the badge drops to 2 once it is read');
                assert.deepEqual((await ev(`window.__tagWrites.at(-1)`)).sort(),['for review','read'],'the read tag is added, the other tags are kept');
                await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                await waitFor(`!!(${row('Read me 1.txt')})&&!(${row('Read me 1.txt')}).querySelector('.nl-new')`,'opened file remains listed without a New mark');
                assert.ok(await ev(`!!(${row('Read me 2.txt')}).querySelector('.nl-new')`),'unopened file retains its readable New mark');
                assert.ok(await ev(`[${row('Read me 1.txt')},${row('Read me 2.txt')}].every(r=>Number(getComputedStyle(r.querySelector('.nl-title')).fontWeight)>=600)`),'both read and unread file titles stay prominent');
                assert.equal(await ev(`document.querySelector('.nl-summary>strong').textContent`),'3 items','summary counts all listed rows');
                assert.match(await ev(`document.querySelector('.nl-summary-new').textContent`),/2 unread/,'summary separately counts two unread rows');
                assert.ok(await ev(`![...document.querySelectorAll('.nl-file .nl-meta')].some(n=>n.textContent.trim()==='read')`),'there is no redundant read pill');
                const nc = await navCount(); assert.ok(nc !== null && /(^|\D)2( of \d+)?$/.test(nc), 'Needs you folder counts the two unread: '+nc);
                const heights=await ev(`[${row('Read me 1.txt')},${row('Read me 2.txt')}].map(r=>r.getBoundingClientRect().height)`);
                assert.ok(Math.abs(heights[0]-heights[1])<=2,'read/unread state does not shift row height: '+JSON.stringify(heights));
                assert.ok(await ev(`(${row('Read me 1.txt')}).querySelector('.nl-file-open').getBoundingClientRect().width>=36`),'read title retains usable width');
                const writes = await ev(`window.__tagWrites.length`);
                await click('Read me 1.txt','Open'); await waitFor(`document.body.textContent.includes('Review preview text')`,'the preview again'); await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                assert.equal(await ev(`window.__tagWrites.length`),writes,'opening an item that is read writes nothing');
                const dir=process.env.CORAL_SCREENSHOT_DIR||(process.env.RUNNER_TEMP&&path.join(process.env.RUNNER_TEMP,'out'));
                if(dir){fs.mkdirSync(dir,{recursive:true});for(const theme of ['light','dark']){await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`);fs.writeFileSync(path.join(dir,`inbox-review-read-${width}-${theme}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));}}
                // a failed save: the item keeps counting and the reason is said
                await ev(`window.__tagFail=true;true`);
                await click('Read me 2.txt','Open'); await waitFor(`document.body.textContent.includes('Review preview text')`,'the preview'); await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                await waitFor(`Array.from(document.querySelectorAll('.toast')).some(t => /Could not mark the file read: Tag save failed/.test(t.textContent))`,'a refused tag write is said on the page, in a toast, not only in the live region');
                assert.equal(await badge(),'2','a failed save leaves the item counting');
                await ev(`window.__tagFail=false;true`);
                // opened from anywhere (the viewer, a link): a for-review artifact is read, with the tags as the server has them now (a tag added meanwhile is kept); any other artifact is never tagged
                await ev(`window.__reviewItems[2].tags=['for review','team-tag'];true`);
                const before3 = await ev(`window.__tagWrites.length`);
                await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer(window.__reviewItems[2].id,{filename:'Read me 3.txt',board:${JSON.stringify(team)}})); true`);
                await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent==='1'`,'a for-review artifact opened in the viewer, not from Needs you, is read');
                assert.deepEqual((await ev(`window.__tagWrites.at(-1)`)).sort(),['for review','read','team-tag'],'the tag added meanwhile is kept');
                await ev(`document.querySelector('.artifact-viewer-close').click();true`);
                const writes3 = await ev(`window.__tagWrites.length`);
                await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${'ab'.repeat(32)}',{filename:'other.txt'})); true`);
                await ev(`new Promise(r=>setTimeout(r,600))`); // sleep-ok: nothing is to happen, so there is nothing to wait for
                assert.equal(await ev(`window.__tagWrites.length`),writes3,'an artifact that is not for review is never tagged');
                await ev(`document.querySelector('.artifact-viewer-close')?.click();true`);
                assert.ok(writes3 === before3 + 1, 'one write for the open, however many places render the artifact: ' + (writes3 - before3));
                // Keep file 3's acknowledged read and team tags on the fixture server.
                // Gmail's marks (task #27668): on the row's hover group Save, Mark read or Mark unread and Dismiss are icon buttons, in that order, then the ⋯; the words are the name and the tooltip, not the button's text
                const marks = (name) => ev(`(() => { const r = ${row(name)}; return [...r.querySelectorAll('.ir-hover > button')].map(b => ({ name: (b.getAttribute('aria-label') || '').split(':')[0], title: b.title, text: b.textContent.trim(), svg: !!b.querySelector('svg'), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) })); })()`);
                { const src = fs.readFileSync(require('path').join(__dirname, '../../coral-go/pkg/frontend/static/inbox_row.js'), 'utf8').split('\n').filter(l => l.includes(' fold: [')); assert.ok(src.length === 1 && !/\/\/[^\n]*\bintake: \[/.test(src[0].split(' fold: [')[0]), 'a comment must not swallow the ICON table (intake, person, team, fold stay drawn)'); }
                if (width === 1280) {
                    const read1 = await marks('Read me 1.txt'), fresh2 = await marks('Read me 2.txt');
                    assert.deepEqual(read1.slice(0, 3).map(b => b.name), ['Save for later', 'Mark unread', 'Dismiss'], 'a read file: Save, Mark unread, Dismiss: ' + JSON.stringify(read1));
                    assert.deepEqual(fresh2.slice(0, 3).map(b => b.name), ['Save for later', 'Mark read', 'Dismiss'], 'an unread file: Save, Mark read, Dismiss: ' + JSON.stringify(fresh2));
                    for (const b of [...read1.slice(0, 3), ...fresh2.slice(0, 3)]) assert.ok(b.svg && b.text === '' && b.title.startsWith(b.name) && b.w >= 28 && b.h >= 28, 'an icon button with the words as its name and tooltip: ' + JSON.stringify(b));
                    assert.equal(fresh2.at(-1).name, 'More actions', 'the ⋯ stays last');
                }
                { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { const at = await ev(`(() => { const r = ${row('Read me 2.txt')}; const b = r.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y }); await ev(`new Promise(r => setTimeout(r, 60))`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/row-actions-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } } // the hover group, for the before/after shots (#27668)
                // mark unread: it counts again
                await click('Read me 1.txt','Mark unread');
                await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent==='2'`,'the badge counts it again (the viewer-opened item stays read)');
                assert.deepEqual(await ev(`window.__tagWrites.at(-1)`),['for review'],'the read tag is taken off');
                assert.ok(await ev(`(() => { const r = ${row('Read me 1.txt')}; return !!r.querySelector('.nl-new'); })()`),'marked unread, the row is styled and spoken as unread again (#11668)');
                // Approve replaced Mark reviewed (#136584): the server swaps the tags (a tag added meanwhile is kept there: board store tests), the row goes, one decision is sent
                await click('Read me 2.txt','Approve');
                await waitFor(`!(${row('Read me 2.txt')})`,'the approved row goes');
                assert.deepEqual(await ev(`window.__decisions.map(d=>d.decision)`),['approve'],'one approve was sent');
                console.log('PASS review read '+width);
            } catch(error){failures.push(width+': '+error.message);console.error(failures.at(-1));}
        }
        assert.equal(failures.length,0,failures.join('\n'));
    } finally {await removeBoards(ev,[team]).catch(()=>{});await client.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
