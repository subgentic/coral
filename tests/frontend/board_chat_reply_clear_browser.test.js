// Reply must keep its own space in Chat, including after switching from Table (#23099).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const { coralReady, settle } = require('./helpers/wait').bind(ev);
    const board = 'replyclear-' + Date.now().toString(36), problems = [];
    const api = (path, body) => ev(`fetch(${JSON.stringify(path)}, {method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(r=>r.json())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        await api(`/api/board/${board}/subscribe`, { subscriber_id:'QA Engineer', job_title:'QA Engineer', session_name:board });
        const m = await api(`/api/board/${board}/messages`, { subscriber_id:'QA Engineer', content:'@Operator Use the short page title "Plan for December" on phones? This first line must stay readable.' });
        const grouped = await api(`/api/board/${board}/messages`, { subscriber_id:'QA Engineer', content:'A short grouped follow-up stays readable.' });
        for (const width of [390, 1280]) for (const surface of ['team','inbox','dock']) {
            await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:false});
            await ev(`localStorage.setItem('coral.board.view','table'); true`);
            await Page.navigate({url:BASE+(surface!=='inbox'?`/team/${board}/messages`:`/inbox/boards/${board}`)});
            await Page.loadEventFired(); await install(); await coralReady();
            if (surface === 'dock') await ev(`(async () => {
                const st=window.__coralStatic||'/static/';
                let p=document.getElementById('agentic-panel-board'); if(!p){p=document.createElement('div');p.id='agentic-panel-board';document.body.append(p);}
                document.body.append(p); p.hidden=false; p.classList.add('active');
                p.style.cssText='display:flex;flex-direction:column;position:fixed;inset:0 0 0 auto;width:${width===390?390:420}px;z-index:50;background:var(--bg-primary)';
                (await import(st+'render.js')).showBoardChatTab(${JSON.stringify(board)}); return true;
            })()`);
            const box = surface==='dock'?'#board-panel-msgs':'#mb-messages';
            const row = `${box} > .mb-message[data-message-id="${m.id}"]`;
            await waitFor(`!!document.querySelector('${row} > .mb-qr')`, 'shared Reply mounted');
            if(surface==='dock') await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'board_table.js');m.saveBoardView('chat');m.applyView(document.querySelector('${box}'),'chat');return true;})()`);
            else await ev(`document.querySelector('.mb-view-btn[data-view="chat"]').click(); true`);
            await waitFor(`!document.querySelector('${box}').classList.contains('mb-table')`, 'Chat');
            await Input.dispatchMouseEvent({type:'mouseMoved',x:1,y:1});
            await ev(`document.activeElement?.blur(); true`); await settle(150);
            // Reply fades with a 0.1 s transition (board_quick_reply.css): the resting and the focused opacity are read once it has finished, not after a fixed wait (a loaded runner read 0.98 mid-fade, #25274).
            if (width === 1280) await waitFor(`getComputedStyle(document.querySelector('${row} > .mb-qr')).opacity === '0'`, 'Reply faded out at rest');
            const rest = await ev(`(() => {const r=document.querySelector('${row}'),b=r.querySelector('.mb-qr');return {height:r.getBoundingClientRect().height,opacity:getComputedStyle(b).opacity,position:getComputedStyle(b).position};})()`);
            if(width===1280 && (rest.opacity!=='0'||rest.position!=='absolute')) problems.push({width,surface,rest});
            if(process.env.CORAL_REPLY_SHOTS && width===1280) {const shot=await Page.captureScreenshot({format:'png'});fs.mkdirSync(process.env.CORAL_REPLY_SHOTS,{recursive:true});fs.writeFileSync(`${process.env.CORAL_REPLY_SHOTS}/${surface}-${width}-rest.png`,Buffer.from(shot.data,'base64'));}
            await ev(`document.querySelector('${row} .mb-qr').focus(); true`); await settle(150);
            if (width === 1280) await waitFor(`getComputedStyle(document.querySelector('${row} > .mb-qr')).opacity === '1'`, 'Reply faded in on focus');
            const result = await ev(`(() => {const r=document.querySelector('${row}'),b=r.querySelector('.mb-qr'),body=r.querySelector('.mb-message-body'),q=b.getBoundingClientRect(),d=body.getBoundingClientRect(); return {overlap:q.left<d.right&&q.right>d.left&&q.top<d.bottom&&q.bottom>d.top,inHead:q.bottom<=d.top+1,height:q.height,target:q.height-parseFloat(getComputedStyle(b,'::after').top)-parseFloat(getComputedStyle(b,'::after').bottom),rowHeight:r.getBoundingClientRect().height,opacity:getComputedStyle(b).opacity,name:b.getAttribute('aria-label'),sideways:document.documentElement.scrollWidth>innerWidth+1};})()`);
            if((width===390&&(result.overlap||!result.inHead||result.height>28||result.target<44))||(width===1280&&(result.height>=44||Math.abs(result.rowHeight-rest.height)>1||result.opacity!=='1'))||result.sideways||result.name!=='Reply to QA Engineer') problems.push({width,surface,...result});
            if(width===390) assert.equal(await ev(`(() => {const r=document.querySelector('${box} > .mb-message[data-message-id="${grouped.id}"]');if(!r?.classList.contains('mb-message-grouped'))return false;const body=r.querySelector('.mb-message-body'),w=document.createTreeWalker(body,NodeFilter.SHOW_TEXT),rects=[];while(w.nextNode()){const q=document.createRange();q.selectNodeContents(w.currentNode);rects.push(...q.getClientRects());}return [...r.querySelectorAll('.mb-qr,.mb-msg-more')].filter(b=>b.getClientRects().length).every(b=>{const q=b.getBoundingClientRect();return rects.every(d=>q.left>=d.right||q.right<=d.left||q.top>=d.bottom||q.bottom<=d.top);});})()`),true, `${surface}: grouped words clear Reply and More`);
            if(process.env.CORAL_REPLY_SHOTS) {const shot=await Page.captureScreenshot({format:'png'}); fs.mkdirSync(process.env.CORAL_REPLY_SHOTS,{recursive:true});fs.writeFileSync(`${process.env.CORAL_REPLY_SHOTS}/${surface}-${width}.png`,Buffer.from(shot.data,'base64'));}
            await ev(`document.querySelector('${row} .mb-qr').click(); true`);
            const input=surface==='dock'?'board-panel-input':'mb-post-input';
            assert.equal(await ev(`document.activeElement.id`),input);
            assert.match(await ev(`document.getElementById('${input}').value`), /^@QA Engineer /);
        }
    } finally {await removeBoards(ev,[board]).catch(()=>{});await client.close();}
    assert.deepEqual(problems,[], 'Reply stays outside the post text');
    console.log('PASS Board Chat Reply has its own space on team, Inbox and dock; phone text clear and desktop compact');
})().catch(e=>{console.error(e);process.exit(1);});
