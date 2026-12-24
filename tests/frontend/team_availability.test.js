const assert = require('node:assert/strict');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
(async () => {
 const client = await CDP({port:Number(process.env.CDP_PORT || 9222)});
 const {Page,Runtime,Emulation}=client;
 const ev=async expression=>{const r=await Runtime.evaluate({expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 try {
  await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/team_grouping').SOURCE }); // the Team view: the list is grouped by status unless chosen (#21466)
  await Page.enable();await Page.navigate({url:BASE});await Page.loadEventFired();
  const response=await ev(`fetch('/api/board/empty-availability-test/status').then(async r=>({status:r.status,body:await r.json()}))`);
  assert.equal(response.status,200);assert.deepEqual(response.body.agents,[]);
  const { waitFor } = require('./helpers/wait').bind(ev);
  await ev(`(() => {
    const original = window.fetch;
    window.fetch = (u, o) => {
      if (!String(u).includes('/api/board/empty-availability-test/status') || window.useRealStatus) return original(u, o);
      if (!window.allowStatus) return Promise.resolve(new Response('', {status:503}));
      const agents = [
        {name:'<img src=x onerror="window.availabilityXSS=true">',agent_type:'codex',availability:'available',available:true,reason:'Idle',tasks:[]},
        {name:'QA',availability:'busy',tasks:[{scope:'board',id:12,status:'in_progress',title:'Test candidate'}]}
      ];
      return Promise.resolve(Response.json({agents,summary:{available:1,busy:1}}));
    };
    return true;
  })()`);
  await require('./helpers/agents_tab').openAgents(ev, 'empty-availability-test');
  await waitFor(`!!document.querySelector('.team-agents-body .goals-failed[role=alert]')`, 'status failure');
  await ev(`window.allowStatus=true; document.querySelector('.team-agents-body .goals-failed button').click(); true`);
  await waitFor(`document.querySelectorAll('.team-agents-body .agents-row').length === 2`, 'retry restores both rows');
  const text = await ev(`document.querySelector('.team-agents-body').textContent`);
  assert.ok(text.includes('Test candidate') && text.includes('<img src=x'));
  assert.equal(await ev(`Boolean(window.availabilityXSS)`),false);
  await Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true});
  await waitFor(`innerWidth <= 390 && document.querySelector('.team-agents-body')?.getBoundingClientRect().width <= innerWidth`, 'Agents tab fits phone');
  await ev(`window.useRealStatus=true; true`);
  await require('./helpers/agents_tab').openAgents(ev, 'empty-availability-test-2');
  await waitFor(`document.querySelector('.team-agents-body')?.textContent.includes('No agents on this board yet')`, 'empty board');
  console.log('PASS team availability API, Agents tab, mobile width, escaping, retry and empty state');
 } finally {await Emulation.clearDeviceMetricsOverride();await client.close();}
})().catch(e=>{console.error(e);process.exit(1)});
