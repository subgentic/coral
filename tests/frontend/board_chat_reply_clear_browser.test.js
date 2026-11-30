// Reply must keep its own space in Chat, including after switching from Table (#23099).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady, settle } = require('./helpers/wait').bind(ev);
    const board = 'replyclear-' + Date.now().toString(36), problems = [];
    const api = (path, body) => ev(`fetch(${JSON.stringify(path)}, {method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(r=>r.json())`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        await api(`/api/board/${board}/subscribe`, { subscriber_id:'QA Engineer', job_title:'QA Engineer', session_name:board });
        const m = await api(`/api/board/${board}/messages`, { subscriber_id:'QA Engineer', content:'@Operator Use the short page title "Plan for December" on phones? This first line must stay readable.' });
        for (const width of [390, 1280]) for (const surface of ['team','inbox']) {
            await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:false});
            await ev(`localStorage.setItem('coral.board.view','table'); true`);
            await Page.navigate({url:BASE+(surface==='team'?`/team/${board}/messages`:`/inbox/boards/${board}`)});
            await Page.loadEventFired(); await install(); await coralReady();
            const row = `#mb-messages > .mb-message[data-message-id="${m.id}"]`;
            await waitFor(`!!document.querySelector('${row} > .mb-qr')`, 'shared Reply mounted');
            await ev(`document.querySelector('.mb-view-btn[data-view="chat"]').click(); true`);
            await waitFor(`!document.querySelector('#mb-messages').classList.contains('mb-table')`, 'Chat');
            await ev(`document.querySelector('${row} .mb-qr').focus(); true`); await settle(150);
            const result = await ev(`(() => {const r=document.querySelector('${row}'),b=r.querySelector('.mb-qr'),body=r.querySelector('.mb-message-body'),q=b.getBoundingClientRect(),d=body.getBoundingClientRect(); return {overlap:q.left<d.right&&q.right>d.left&&q.top<d.bottom&&q.bottom>d.top,height:q.height,name:b.getAttribute('aria-label'),sideways:document.documentElement.scrollWidth>innerWidth+1};})()`);
            if(result.overlap||result.sideways||result.height<44||result.name!=='Reply to QA Engineer') problems.push({width,surface,...result});
            if(process.env.CORAL_REPLY_SHOTS) {const shot=await Page.captureScreenshot({format:'png'}); fs.mkdirSync(process.env.CORAL_REPLY_SHOTS,{recursive:true});fs.writeFileSync(`${process.env.CORAL_REPLY_SHOTS}/${surface}-${width}.png`,Buffer.from(shot.data,'base64'));}
            await ev(`document.querySelector('${row} .mb-qr').click(); true`);
            assert.equal(await ev(`document.activeElement.id`),'mb-post-input');
            assert.match(await ev(`document.getElementById('mb-post-input').value`), /^@QA Engineer /);
        }
    } finally {await removeBoards(ev,[board]).catch(()=>{});await client.close();}
    assert.deepEqual(problems,[], 'Reply stays outside the post text');
    console.log('PASS Board Chat Reply has its own space on team and Inbox at 390 and 1280');
})().catch(e=>{console.error(e);process.exit(1);});
