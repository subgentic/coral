// #26411: real Needs you rows, a real answer, and a reviewed artifact keep a visible
// keyboard target through folder entry, dialog removal, decision and viewer close.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const c = await connect(), { client, Page, Emulation, ev, waitFor, PRELOAD, install } = c;
    const board = 'focus-' + Date.now().toString(36), failures = [];
    let stand;
    const http = async (method, path, body, headers = {}) => {
        const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, data: await r.json() };
    };
    const api = (method, path, body, headers = { 'Content-Type': 'application/json' }) => ev(`fetch(${JSON.stringify(path)}, {method:${JSON.stringify(method)},headers:${JSON.stringify(headers)},body:${body === undefined ? 'undefined' : JSON.stringify(typeof body === 'string' ? body : JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json()}))`);
    const check = async (condition, why) => { if (!await ev(condition)) failures.push(why + ': ' + await ev(`document.activeElement.outerHTML.slice(0,250)`)); };
    const key = async k => { const codes = { Enter: 13, Escape: 27 }; await client.Input.dispatchKeyEvent({ type:'keyDown', key:k, code:k, windowsVirtualKeyCode:codes[k] }); await client.Input.dispatchKeyEvent({ type:'keyUp', key:k, code:k, windowsVirtualKeyCode:codes[k] }); };
    const visibleFocus = `(() => {const a=document.activeElement,r=a.getBoundingClientRect();return a!==document.body&&r.width>0&&r.height>0&&!a.closest('[hidden]');})()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width:1280,height:800,deviceScaleFactor:1,mobile:false });
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev,'startup','liveList','liveListLoaded','settings');
        stand = await launchStandIn(http, { displayName:'Focus Writer' }); assert.ok(stand.sid, stand.diag);
        assert.ok((await http('POST',`/api/board/${board}/subscribe`,{subscriber_id:'Focus Writer',job_title:'Writer',session_name:stand.name})).status<300);
        assert.ok((await api('POST',`/api/board/${board}/subscribe`,{subscriber_id:'Operator',job_title:'Operator'})).status<300);
        const ask = await http('POST',`/api/board/${board}/messages`,{subscriber_id:'Focus Writer',content:'@Operator Keep focus after this answer?',ask:true},{'X-Coral-Session-Token':stand.token}); assert.equal(ask.status,200,JSON.stringify(ask));
        const up = await api('POST',`/api/agent/artifacts?session_id=${stand.sid}&tag=for+review&question=Approve+focus+proof%3F`,'# Focus proof\n\nA review to approve.',{'X-Coral-Session-Token':stand.token,'X-Artifact-Name':'focus-proof.md','X-Artifact-Media-Type':'text/markdown'}); assert.ok(up.status<300,JSON.stringify(up));
        await ev(`localStorage.removeItem('coral-inbox-needs-filters');window.switchNavTab('hub-inbox');true`);
        await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>import((window.__coralStatic||'/static/')+'inbox_tab.js')).then(m=>m.selectInboxTab('needs')).then(()=>true)`);
        const question = `[...document.querySelectorAll('#group-table-view .ir-row')].find(r=>r.textContent.includes('Keep focus after this answer?'))`;
        const file = `[...document.querySelectorAll('#group-table-view .ir-row')].find(r=>r.textContent.includes('focus-proof.md'))`;
        await waitFor(`!!(${question})&&!!(${file})`,'question and review rows');
        await ev(`import((window.__coralStatic||'/static/')+'sidebar_groups.js').then(m=>m.openGroupTable('hub-inbox','needs',{focus:true})).then(()=>true)`);
        await check(`!!document.activeElement.closest('.ir-row')`,'folder entry starts on a row, not the hidden heading');
        await ev(`(${question}).focus();true`);await key('Enter');
        await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`,'question dialog');
        await ev(`const d=document.querySelector('dialog.inbox-ask-dialog[open]');d.querySelector('textarea').value='Keep the keyboard in the list.';d.querySelector('.inbox-ask-send').focus();d.querySelector('.inbox-ask-send').click();true`);
        await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')&&!(${question})`,'answer sent and question removed');
        await check(`!!document.activeElement.closest('#group-table-view .ir-row')&&${visibleFocus}`,'answer returns to a surviving row');
        await ev(`(${file}).querySelector('.ir-name').focus();(${file}).querySelector('.ir-name').click();true`);
        await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]) .artifact-review-approve:not([hidden]):not(:disabled)')`,'review enabled');
        await ev(`const b=document.querySelector('#artifact-viewer .artifact-review-approve');b.focus();b.click();true`);
        await waitFor(`(() => {const m=document.getElementById('confirm-modal');if(m&&getComputedStyle(m).display!=='none')document.getElementById('confirm-modal-yes').click();return /^Approved/.test(document.querySelector('#artifact-viewer .artifact-review-state')?.textContent||'');})()`,'review approved');
        await check(`document.activeElement.matches('.artifact-viewer-close')&&${visibleFocus}`,'approval keeps the viewer open and focuses Close');
        await ev(`document.querySelector('#artifact-viewer .ac-resizer')?.focus();true`);
        await key('Escape');await waitFor(`document.getElementById('artifact-viewer').hidden`,'viewer closes');
        await check(`document.activeElement.closest('#group-table-view')&&${visibleFocus}`,'viewer close returns to a visible row or empty list');
        // Explicitly exercise every removal position and the empty-list target,
        // using the same shared row renderer and return snapshot as both dialogs.
        const positions = await ev(`(async()=>{
            const {captureRowReturn}=await import((window.__coralStatic||'/static/')+'row_focus_return.js');
            const IR=await import((window.__coralStatic||'/static/')+'inbox_row.js'),root=document.getElementById('group-table-view'),results=[];
            for(const at of [0,1,2]){
                const list=IR.rowList({label:'Return positions'}),nodes=[0,1,2].map(i=>IR.rowOf({kind:'task',key:'return-'+i,title:'Return '+i}).row);
                list.append(...nodes);root.replaceChildren(list);nodes[at].focus();const restore=captureRowReturn();
                IR.swapRows(list,nodes.filter((_,i)=>i!==at));document.activeElement.blur();restore();results.push(document.activeElement.dataset.rowKey);
            }
            const list=IR.rowList({label:'Empty return'}),row=IR.rowOf({kind:'task',key:'only',title:'Only row'}).row;
            list.append(row);root.replaceChildren(list);row.focus();const restore=captureRowReturn();list.replaceChildren();restore();results.push(document.activeElement===list);
            return results;
        })()`);
        assert.deepEqual(positions,['return-1','return-2','return-1',true]);
        assert.deepEqual(failures,[]);
        console.log('PASS keyboard focus returns: folder first row, answer next row, approved viewer Close, viewer close list');
    } finally { if(stand)await stand.stop().catch(()=>{});await removeBoards(ev,[board]).catch(()=>{});await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
