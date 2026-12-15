// #26572: real filter controls and team display at desktop and phone widths.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const WORLD = `(() => {
    const real = window.fetch; window.__ta = []; window.__star = [];
    const at = m => new Date(Date.now() - m * 60000).toISOString();
    const A = [
        { n: 1, name: 'beta-notes.txt', mt: 'text/plain', board: 'beta', m: 5, task: 12, title: 'Write the notes' },
        { n: 2, name: 'alpha-report.md', mt: 'text/markdown', board: 'alpha', m: 20, task: 7, title: 'Build the report' },
        { n: 3, name: 'beta-data.json', mt: 'application/json', board: 'beta', m: 40, task: 11, title: 'Export the data' },
        { n: 4, name: 'alpha-chart.png', mt: 'image/png', board: 'alpha', m: 60, task: 8, title: 'Draw the chart' },
        { n: 5, name: 'alpha-plan.md', mt: 'text/markdown', board: 'alpha', m: 90, task: 6, title: 'Plan the work' },
    ].map(a => ({ id: String(a.n).padStart(64, '0'), name: a.name, media_type: a.mt, size: 1000 * a.n, created_at: at(a.m), task_id: a.task, task_title: a.title, source: 'task', uri: 'coral://artifacts/' + String(a.n).padStart(64, '0'),
        available: true, inline: false, reference_count: 1, board_id: a.board, team: a.board, starred: a.n === 2 }));
    const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.origin), p = url.pathname, m = (o.method || 'GET').toUpperCase();
        if (p === '/api/team-artifacts' && m === 'GET') {
            window.__ta.push(url.search);
            const teams = url.searchParams.getAll('team'), q = (url.searchParams.get('q') || '').toLowerCase();
            const rows = A.filter(a => (!teams.length || teams.includes(a.board_id)) && (!q || a.name.includes(q)));
            const limit = Number(url.searchParams.get('limit') || 100);
            return json({ artifacts: rows.slice(0, limit), limit, offset: 0, has_more: rows.length > limit, truncated: false, total: rows.length, all: A.length,
                teams: [{ board_id: 'alpha', team: 'Atlas design', all: 3 }, { board_id: 'beta', team: 'Harbor studio', all: 2 }] });
        }
        const sr = /^\\/api\\/artifacts\\/([0-9a-f]{64})\\/star$/.exec(p); if (sr && (m === 'PUT' || m === 'DELETE')) { window.__star.push(m + ' ' + sr[1]); return json({ starred: m === 'PUT' }); }
        if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
        let r = /^\\/api\\/artifacts\\/([0-9a-f]{64})$/.exec(p);
        if (r && m === 'GET') return Promise.resolve(new Response('the text of ' + r[1].replace(/^0+/, ''), { status: 200, headers: { 'content-type': 'text/plain' } }));
        if (/^\\/api\\/artifacts\\/[0-9a-f]{64}\\/(meta|readers|comments)/.test(p)) return json({ error: 'not found' }, 404);
        return real(u, o);
    };
    return true; })()`;

(async()=>{
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const shot=require('./helpers/scene_shots')(Page); const failures=[];
 const check=(ok,label)=>{ console.log((ok?'PASS ':'FAIL ')+label);if(!ok)failures.push(label); };
 try{
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady(ev);
   await ev(`localStorage.removeItem('coral.inbox.tab');localStorage.removeItem('coral-team-artifacts-filters:@inbox');${WORLD}`);
   await ev(`window.switchNavTab('hub-inbox');import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('artifacts'))`);
   await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length===5`,'artifact rows',10000);
   await shot('artifact-search-'+width+'-list');
   const btn='#group-table-view .list-bar-toggle';
   const point=await ev(`(()=>{const b=document.querySelector('${btn}'),r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,shown:r.width>0&&r.height>0};})()`);
   check(point.shown,width+' Filters button is visible');
   if(!point.shown) continue;
   const {x,y}=point;
   await client.Input.dispatchMouseEvent({type:'mousePressed',x,y,button:'left',clickCount:1});
   await client.Input.dispatchMouseEvent({type:'mouseReleased',x,y,button:'left',clickCount:1});
   await waitFor(`document.querySelector('${btn}').getAttribute('aria-expanded')==='true'`,'filters opened',5000);
   for(const id of ['ia-kind','ia-team','ia-from','ia-to']){
    const z=await ev(`(()=>{const e=document.getElementById('${id}');e?.scrollIntoView({block:'nearest'});const r=e?.getBoundingClientRect();return !!r&&r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight;})()`);
    check(z,width+' '+id+' reachable in Filters');
   }
   await shot('artifact-search-'+width+'-filters');
   await ev(`document.getElementById('ia-team').value='alpha';document.getElementById('ia-team').dispatchEvent(new Event('change',{bubbles:true}))`);
   await waitFor(`window.__ta.some(q=>new URLSearchParams(q).get('team')==='alpha')`,'team sent to query',5000);
   await ev(`document.querySelector('${btn}').click()`);
   await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length===3`,'team rows',5000);
   await ev(`document.querySelector('#group-table-view .ia-table .ir-row[data-key] .ir-name').click()`);
   await waitFor(`document.querySelector('.inbox-detail-pane .detail-doc')?.textContent.includes('the text')`,'artifact detail',10000);
   await ev(`(()=>{const b=document.querySelector('.inbox-detail-pane .details-toggle');if(b.getAttribute('aria-expanded')!=='true')b.click();})()`);
   await waitFor(`document.querySelector('.inbox-detail-pane .detail-facts')?.getClientRects().length>0`,'visible detail facts',5000);
   await shot('artifact-search-'+width+'-detail');
   check(await ev(`[...document.querySelectorAll('.inbox-detail-pane .detail-chip')].some(e=>e.getClientRects().length>0&&e.textContent==='Team: Atlas design')`),width+' detail shows team name from team choices');
  }
  assert.deepEqual(failures,[]);
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
