// Existing table behavior suites explicitly exercise the approved Compact desktop layout.
// Phone layouts still use Normal, regardless of the saved preference.
const COMPACT = `(()=>{const set=()=>document.documentElement&&(document.documentElement.dataset.rowSize='compact');if(document.documentElement)set();else new MutationObserver((_,o)=>{if(document.documentElement){set();o.disconnect();}}).observe(document,{childList:true});document.addEventListener('DOMContentLoaded',set);try{localStorage.setItem('coral-row-size','compact')}catch{}})();`;
module.exports = { COMPACT };

// The mock replaces Uploaded by text with a named avatar, and Type/Size with Version/Task.
const { framesJs } = require('./wait');
async function assertArtifacts(ev, scope, width, Input) {
    const assert = require('node:assert/strict');
    for (const mode of ['normal', 'compact']) {
        const d = await ev(`(async()=>{document.documentElement.dataset.rowSize=${JSON.stringify(mode)};window.dispatchEvent(new CustomEvent('coral:row-size'));await ${framesJs(2)};const root=document.querySelector(${JSON.stringify(scope)}),list=root.matches('.ir-list')?root:root.querySelector('.ir-list'),seen=n=>n&&n.getClientRects().length&&getComputedStyle(n).display!=='none',head=list.querySelector('.ir-head');return {headsFit:[...head.querySelectorAll('.ir-head-text')].filter(n=>seen(n)&&!n.closest('.sr-only')).every(n=>n.scrollWidth<=n.clientWidth+1),headCuts:[...head.querySelectorAll('.ir-head-text')].filter(n=>seen(n)&&!n.closest('.sr-only')&&n.scrollWidth>n.clientWidth+1).map(n=>[n.textContent,n.scrollWidth,n.clientWidth]),noTeam:list.classList.contains('ia-noteam'),group:[...(root.closest('.team-artifacts-body')||document).querySelectorAll('.artifact-table-controls button')].find(b=>/^Group/.test(b.textContent))?.textContent||'',narrow:list.classList.contains('ir-narrow'),mode:list.rowSize,columns:[...head.querySelectorAll('[data-col]')].filter(seen).map(n=>n.dataset.col),rows:[...list.querySelectorAll('.ir-row[data-key]:not(.artifact-goal-head)')].map(r=>{const name=r.querySelector('.ir-name'),b=r.getBoundingClientRect(),n=name.getBoundingClientRect(),a=r.querySelector('.ir-agent'),s=r.querySelector('.ir-status .chip');return {h:b.height,title:name.textContent,name:n.width>0&&n.left>=b.left-1&&n.right<=b.right+1,by:a?.title,accessible:a?.getAttribute('aria-label'),avatar:!!a?.querySelector('.ir-agent-dot'),status:s?.textContent,statusVisible:!s||!!seen(s),phoneMeta:!!r.querySelector('.ir-mode-phone-meta'),overflow:r.scrollWidth>r.clientWidth+1};})};})()`);
        assert.ok(d.headsFit,scope+': full heading words fit their columns '+JSON.stringify(d.headCuts));
        assert.ok(d.rows.length, scope + ': artifact rows exist');
        assert.equal(d.mode, width <= 767 || d.narrow ? 'normal' : mode, scope + ': phone is always Normal');
        if (width > 767 && !d.narrow && mode === 'compact') assert.deepEqual(d.columns.filter(k=>!['sel','fold'].includes(k)), ['name','version','status',...(/Task/.test(d.group)?[]:['task']),...(!d.noTeam&&!/Goal|Task/.test(d.group)?['team']:[]),'agent','updated'], 'mock column order');
        else assert.deepEqual(d.columns, [], 'Normal has no column heading');
        for (const r of d.rows) {
            assert.ok(r.name && !r.overflow, r.title + ': title fits and row does not scroll sideways '+JSON.stringify(r));
            assert.ok(r.avatar && r.by && r.accessible === 'Open '+r.by, r.title + ': avatar retains full uploader name');
            assert.ok(r.statusVisible, r.title + ': status chip is visible when present');
            if (width > 767 && !d.narrow && mode==='compact') assert.ok(r.h>=38&&r.h<50, r.title+': Compact is one line: '+r.h);
            if (width<=767) assert.ok(r.phoneMeta&&r.h>=54, r.title+': phone keeps its metadata line');
        }
    }
    const actions=await ev(`(()=>{const root=document.querySelector(${JSON.stringify(scope)}),r=root.querySelector('.ir-row[data-key]:not(.artifact-goal-head)'),h=r.getBoundingClientRect().height;r.focus({preventScroll:true});const b=r.getBoundingClientRect(),a=[...r.querySelectorAll('.ir-actions .btn')].filter(n=>n.checkVisibility()&&getComputedStyle(n).visibility!=='hidden');return {same:r.getBoundingClientRect().height===h,count:a.length,labels:a.map(n=>n.getAttribute('aria-label')||n.textContent.trim()),fit:a.every(n=>{const x=n.getBoundingClientRect();return x.left>=b.left-1&&x.right<=b.right+1&&x.top>=b.top-1&&x.bottom<=b.bottom+1&&n.scrollWidth<=n.clientWidth+1})};})()`);
    assert.ok(actions.same&&actions.count&&actions.fit,scope+': focused actions stay inside the unchanged row '+JSON.stringify(actions));
    if(Input&&width>767){const got=[];for(let i=0;i<16;i++){await Input.dispatchKeyEvent({type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});await Input.dispatchKeyEvent({type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});const name=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(scope)}).querySelector('.ir-row[data-key]:not(.artifact-goal-head)'),a=document.activeElement;return r.contains(a)?a.getAttribute('aria-label')||a.textContent.trim():null;})()`);if(name===null)break;got.push(name);}assert.ok(actions.labels.every(n=>got.includes(n)),scope+': Tab reaches every visible action '+JSON.stringify({want:actions.labels,got}));}
    await ev(`document.activeElement?.blur();document.documentElement.dataset.rowSize='compact';window.dispatchEvent(new CustomEvent('coral:row-size'));true`);
}
module.exports.assertArtifacts = assertArtifacts;
