// #24831: real Inbox artifact footer at desktop/phone widths; shared Share menu, keyboard, copy and source-qualified downloads.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const hex = n => String(n).padStart(64, '0');
const WORLD = `(() => {
    const real = window.fetch; window.__ta = [];
    const at = m => new Date(Date.now() - m * 60000).toISOString();
    const A = [
        { n: 1, name: 'beta-notes.txt', mt: 'text/plain', board: 'beta', m: 5, task: 12, title: 'Write the notes' },
        { n: 2, name: 'alpha-report.md', mt: 'text/markdown', board: 'alpha', m: 20, task: 7, title: 'Build the report' },
        { n: 3, name: 'beta-data.json', mt: 'application/json', board: 'beta', m: 40, task: 11, title: 'Export the data' },
        { n: 4, name: 'alpha-chart.png', mt: 'image/png', board: 'alpha', m: 60, task: 8, title: 'Draw the chart' },
        { n: 5, name: 'alpha-plan.md', mt: 'text/markdown', board: 'alpha', m: 90, task: 6, title: 'Plan the work' },
    ].concat(Array.from({ length: 35 }, (_, i) => ({ n: 6 + i, name: 'report-' + (6 + i) + '.md', mt: 'text/markdown', board: i % 2 ? 'alpha' : 'beta', m: 100 + i * 5, task: 20 + i, title: 'Task number ' + i }))).map(a => ({ id: String(a.n).padStart(64, '0'), name: a.name, media_type: a.mt, size: 1000 * a.n, created_at: at(a.m), task_id: a.task, task_title: a.title, source: 'task', uri: 'coral://artifacts/' + String(a.n).padStart(64, '0'),
        available: true, inline: false, reference_count: 1, board_id: a.board, team: a.board }));
    const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.origin), p = url.pathname, m = (o.method || 'GET').toUpperCase();
        // #26563: existing fixture files have metadata; a real 404 means deleted.
        if (p.endsWith('/meta')) return json({});
        if (p === '/api/team-artifacts' && m === 'GET') {
            window.__ta.push(url.search);
            const teams = url.searchParams.getAll('team'), q = (url.searchParams.get('q') || '').toLowerCase();
            const rows = A.filter(a => (!teams.length || teams.includes(a.board_id)) && (!q || a.name.includes(q)));
            const limit = Number(url.searchParams.get('limit') || 100);
            return json({ artifacts: rows.slice(0, limit), limit, offset: 0, has_more: rows.length > limit, truncated: false, total: rows.length, all: A.length,
                teams: [{ board_id: 'alpha', team: 'alpha', all: 20 }, { board_id: 'beta', team: 'beta', all: 20 }] });
        }
        if (p === '/api/dropbox/status') return json({ connected: window.__db });
        if (p.startsWith('/api/dropbox/share/')) return json({ connected: window.__db, name: 'alpha-report.md', size: 2000, version: 1, shares: [], secret: false });
        if (p.endsWith('/reveal')) return json({ local_operator: true, finder: true });
        if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
        let r = /^\\/api\\/artifacts\\/([0-9a-f]{64})$/.exec(p);
        if (r && m === 'GET') return Promise.resolve(new Response('the text of ' + r[1].replace(/^0+/, ''), { status: 200, headers: { 'content-type': 'text/plain' } }));
        if (/^\\/api\\/artifacts\\/[0-9a-f]{64}\\/(meta|readers|comments)/.test(p)) return json({ error: 'not found' }, 404);
        return real(u, o);
    };
    return true; })()`;


(async () => {
 const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
 const {coralReady}=require('./helpers/wait').bind(ev);
 const shot=async n=>{const d=process.env.CORAL_SCREENSHOT_DIR;if(!d)return;require('node:fs').mkdirSync(d,{recursive:true});require('node:fs').writeFileSync(`${d}/${n}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));};
 const foot=`document.querySelector('.inbox-detail-pane .detail-foot')`;
 const share=`${foot}.querySelector('button[aria-label="Share"]')`;
 const states=[];
 try {
  await Page.enable();await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
  for(const width of [1280,390]) for(const connected of [false,true]){
   await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile:width===390});
   await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady();
   await ev(`localStorage.removeItem('coral.inbox.tab');localStorage.removeItem('coral-team-artifacts-filters:@inbox');${WORLD};window.__db=${connected};true`);
   await ev(`window.switchNavTab('hub-inbox');true`);
   await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m=>m.openInboxGroup('artifacts')).then(()=>true)`);
   await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-name').length>=2`,'artifact rows',10000);
   await ev(`document.querySelectorAll('#group-table-view .ia-table .ir-name')[1].click();true`);
   await waitFor(`!!${foot} && !document.querySelector('.inbox-detail-pane').hidden`,'artifact footer',8000);
   await waitFor(`!!${share}`,'Share button');
   assert.ok(await ev(`!!${share}.querySelector('svg')`),'footer uses the existing share icon');
   await waitFor(`!document.querySelector('#artifact-detail-share-menu [data-share=dropbox]').hidden`,'Dropbox offered connected or not');
   assert.equal(await ev(`document.querySelector('#artifact-detail-share-menu [data-share=dropbox]').textContent`),'Share to Dropbox…');
   await shot('artifact-footer-'+width+'-'+(connected?'connected':'not-connected'));
   await ev(`${share}.click();true`);await waitFor(`${share}.getAttribute('aria-expanded')==='true'`,'Dropbox Share menu');
   await shot('artifact-footer-menu-'+width+'-'+(connected?'connected':'not-connected'));
   await ev(`document.querySelector('#artifact-detail-share-menu [data-share=dropbox]').click();true`);
   await waitFor(connected?`!!document.querySelector('#dropbox-share-dialog[open] .dropbox-share-choices')`:`/Connect Dropbox/.test(document.querySelector('#dropbox-share-dialog[open]')?.textContent||'')`,'existing Dropbox dialog for account state');
   await shot('artifact-footer-dropbox-'+width+'-'+(connected?'connected':'not-connected'));
   await ev(`new Promise(resolve=>{const d=document.querySelector('#dropbox-share-dialog');d.addEventListener('close',()=>resolve(true),{once:true});d.close();})`);
   states.push(await ev(`[...${foot}.querySelectorAll('.btn')].map(b=>b.getAttribute('aria-label')||b.textContent.trim())`));
  }
  for(const labels of states){assert.ok(labels.includes('Share'),'Share replaces Download: '+JSON.stringify(labels));assert.ok(!labels.includes('Download'),'no direct Download');assert.equal(labels.at(-1),'Open','Open stays primary at the same end');}
  assert.equal(await ev(`${share}.getAttribute('aria-haspopup')`),'menu');
  for(const key of ['Enter',' ']){
   await ev(`${share}.focus();true`);
   await client.Input.dispatchKeyEvent({type:'keyDown',key,code:key===' '?'Space':'Enter',windowsVirtualKeyCode:key===' '?32:13,text:key===' '?' ':'\r'});await client.Input.dispatchKeyEvent({type:'keyUp',key,code:key===' '?'Space':'Enter',windowsVirtualKeyCode:key===' '?32:13});
   await waitFor(`${share}.getAttribute('aria-expanded')==='true'`,'Share menu opens');
   await waitFor(`document.activeElement?.getAttribute('role')==='menuitem'`,'first menu item focused');
   const first=await ev(`document.activeElement.textContent.trim()`);
   const entries=await ev(`[...document.getElementById(${share}.getAttribute('aria-controls')).querySelectorAll('[role=menuitem]')].filter(b=>!b.hidden).map(b=>b.textContent.trim())`);
   assert.ok(entries.includes('Copy link'));assert.equal(entries.at(-1),'Download');
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'ArrowDown'});await client.Input.dispatchKeyEvent({type:'keyUp',key:'ArrowDown'});
   assert.equal(await ev(`document.activeElement?.getAttribute('role')`),'menuitem');
   assert.notEqual(await ev(`document.activeElement.textContent.trim()`),first,'ArrowDown moves to another item');
   await shot('artifact-footer-menu-390');
   await client.Input.dispatchKeyEvent({type:'keyDown',key:'Escape'});await client.Input.dispatchKeyEvent({type:'keyUp',key:'Escape'});
   assert.ok(await ev(`document.activeElement===${share}`),'Escape restores Share focus');
  }
  await ev(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__copied=text;}}});true`);
  await ev(`${share}.click();true`);await waitFor(`${share}.getAttribute('aria-expanded')==='true'`,'copy menu');
  await ev(`document.getElementById(${share}.getAttribute('aria-controls')).querySelector('[data-share=copy]').click();true`);
  await waitFor(`window.__copied==='coral://artifacts/'+${JSON.stringify(hex(2))}`,'artifact link copied');
  await ev(`window.__saved=[];document.addEventListener('click',e=>{const a=e.target.closest('a[download]');if(a&&a.href.startsWith('blob:')){e.preventDefault();window.__saved.push(a.download);}},true);${share}.click();true`);
  await waitFor(`${share}.getAttribute('aria-expanded')==='true'`,'download menu');
  await ev(`document.getElementById(${share}.getAttribute('aria-controls')).querySelector('[data-share=download]').click();true`);
  await waitFor(`window.__saved.includes('alpha-report.md')`,'Download saves original file name');
  // Through a linked computer the universal actions remain, and Dropbox shares a copy made here (task #27546); local Finder/Docs are not offered.
  await ev(`(async()=>{const m=await import((window.__coralStatic||'/static/')+'artifact_sharing.js');const real=window.fetch;window.__remoteReads=[];window.fetch=(u,o)=>{if(String(u).includes('/api/remote/other/api/artifacts/')){window.__remoteReads.push(String(u));return Promise.resolve(new Response('remote bytes'));}return real(u,o);};${foot}.replaceChildren(m.artifactFooterShare({hex:'e'.repeat(64),url:'/api/remote/other/api/artifacts/'+'e'.repeat(64),server:'other',filename:'remote.txt'}));return true;})()`);
  await ev(`${share}.click();true`);await waitFor(`${share}.getAttribute('aria-expanded')==='true'`,'remote Share menu');
  assert.deepEqual(await ev(`[...document.getElementById(${share}.getAttribute('aria-controls')).querySelectorAll('[role=menuitem]')].filter(b=>!b.hidden).map(b=>b.dataset.share)`),['dropbox','copy','download'],'a remote file: Share via Dropbox (a copy made here, task #27546), Copy link, Download; no Finder or Docs');
  await ev(`document.getElementById(${share}.getAttribute('aria-controls')).querySelector('[data-share=download]').click();true`);
  await waitFor(`window.__saved.includes('remote.txt')`,'remote download saves bytes');
  assert.ok((await ev(`window.__remoteReads`)).every(u=>u.includes('/api/remote/other/api/artifacts/')));
  console.log('PASS artifact footer Share replaces Download; primary Open, keyboard menu and focus');
 }finally{await client.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
