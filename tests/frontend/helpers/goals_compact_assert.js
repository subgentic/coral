// Goals uses the shared arrangements. Check geometry for the effective global mode.
const assert = require('node:assert/strict');
async function assertGoalColumns(ev, scope, width) {
 const m=await ev(`(()=>{const root=document.querySelector(${JSON.stringify(scope)}),visible=e=>!!e&&e.getClientRects().length>0&&e.getBoundingClientRect().width>0,rows=[...root.querySelectorAll('.ir-row.ir-mode-row')].filter(visible),goals=rows.filter(e=>e.classList.contains('goal-decision-head'));return{compact:innerWidth>=768&&document.documentElement.dataset.rowSize==='compact',headers:[...root.querySelectorAll('.ir-mode-head .ir-head-text')].map(e=>e.textContent),header:visible(root.querySelector('.ir-mode-head')),overflow:root.scrollWidth>root.clientWidth+1,rows:rows.map(e=>({height:e.getBoundingClientRect().height,status:e.querySelector('.ir-status')?.getBoundingClientRect().left,title:e.querySelector('.ir-name')?.textContent})),goals:goals.map(e=>({id:e.querySelector('.ir-id .ir-mode-compact-text')?.textContent,normal:e.querySelector('.ir-id .ir-mode-normal-text')?.textContent,team:e.querySelector('.ir-team')?.textContent,expanded:e.getAttribute('aria-expanded')}))};})()`);
 assert.deepEqual(m.headers,['Goal','Status','Tasks','To review','Team','Age','Updated'],'shared column order');
 assert.equal(m.overflow,false,`${width}: list fits`);
 assert.ok(m.goals.length&&m.goals.every(g=>!g.id&&!g.normal&&/^(true|false)$/.test(g.expanded)),'no goal number drawn (as a Needs you goal head, task #24522) and an expansion state: '+JSON.stringify(m.goals));
 assert.ok(m.rows.every(r=>r.title),'named rows');
 assert.equal(m.header,m.compact,'headers only in desktop Compact');
 if(m.compact){assert.ok(m.rows.every(r=>r.height>=38&&r.height<=40),'shared 38px rows');const starts=m.rows.map(r=>r.status).filter(Number.isFinite);assert.ok(Math.max(...starts)-Math.min(...starts)<=1,'Status columns align');}
 else assert.ok(m.rows.every(r=>r.height>=44),'Normal touch row targets');
}
module.exports={assertGoalColumns};
