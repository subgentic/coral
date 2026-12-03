// Geometry from the approved Goals v5 mock (#23923), deliberately separate
// from the two-band row grammar still used by Team Goals and Flat tasks.
const assert = require('node:assert/strict');
async function assertGoalColumns(ev, scope, width) {
 const m = await ev(`(()=>{const root=document.querySelector(${JSON.stringify(scope)}),q=s=>root.querySelector(s),visible=e=>!!(e.getClientRects().length&&e.getBoundingClientRect().width>0),r=e=>e?.getBoundingClientRect(),rows=[...root.querySelectorAll('.gc-row')].filter(visible),heads=rows.filter(e=>e.classList.contains('goal-decision-head'));
 return{headers:[...root.querySelectorAll('.gc-heading>span')].map(e=>e.textContent),headerVisible:visible(q('.gc-heading')),overflow:root.scrollWidth>root.clientWidth+1,
 rows:rows.map(e=>({height:r(e).height,status:r(e.querySelector('.ir-status'))?.left,title:e.querySelector('.ir-name')?.textContent,radius:getComputedStyle(e).borderRadius,line:getComputedStyle(e).borderBottomWidth})),
 goals:heads.map(e=>({id:e.querySelector('.ir-title>.ir-id')?.textContent,phone:e.querySelector('.gc-phone-meta')?.textContent,fold:visible(e.querySelector('.ir-fold')),target:r(e.querySelector('.ir-name')).height,expanded:e.getAttribute('aria-expanded')})),
 reviews:[...root.querySelectorAll('.ir-item .gc-review-action')].filter(visible).map(e=>({height:r(e).height,width:r(e).width,text:e.textContent}))};})()`);
 assert.deepEqual(m.headers,['Goal','Status','Tasks','To review','Team','Age','Updated'],'approved column order');
 assert.equal(m.overflow,false,`${width}: list stays within the page`);
 assert.ok(m.goals.length,'goals are present');
 assert.ok(m.goals.every(g=>/^#G-\d+$/.test(g.id)&&!g.fold&&/^(true|false)$/.test(g.expanded)),`${width}: grey goal identities, no chevron, explicit expansion state`);
 assert.ok(m.rows.every(r=>r.title&&parseFloat(r.line)===1&&parseFloat(r.radius)===0),`${width}: named rows and thin separators, no nested boxes`);
 if(width<768){assert.equal(m.headerVisible,false);assert.ok(m.goals.every(g=>g.phone&&g.target>=44),`${width}: one metadata strip and accessible title targets ${JSON.stringify(m.goals)}`);assert.ok(m.rows.every(r=>r.height>=44),`${width}: touch row targets`);assert.ok(m.reviews.every(r=>r.height>=44&&r.width>=44),`${width}: direct review touch targets`);}
 else {assert.equal(m.headerVisible,true);assert.ok(m.rows.every(r=>r.height>=34&&r.height<=40),`${width}: compact 38px goals and 34px children`);const starts=m.rows.map(r=>r.status);assert.ok(Math.max(...starts)-Math.min(...starts)<=1,`${width}: shared Status column across goal/task/file`);}
}
module.exports = { assertGoalColumns };
