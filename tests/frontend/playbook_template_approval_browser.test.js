// #26535: a playbook that names a team template an agent made loads (no "Does not load"), says it waits for approval, and the Operator approves the exact agents shown.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');
const own = '/Users/sam/.coral/playbooks';
const waiting = { slug: 'pagerduty-solo', name: 'pagerduty-solo', created_by: 'Orchestrator', hash: 'h1', approved: false, agents: [{ name: 'Orchestrator', agent_type: 'claude', model: 'opus', prompt: 'Take the alert <img src=x onerror=alert(1)> and fix it.', knowledge: 'Runbook: restart the <b>queue</b> first.', reminders: [{ text: 'Check the pager <i>again</i>', kind: 'daily', at: '09:00' }] }] };
const base = { id: 'pb-' + '1'.padStart(24, '0'), name: 'pagerduty-alert', folder: own, path: own + '/pagerduty-alert.yaml', file_label: 'Coral playbooks folder: pagerduty-alert.yaml', group: 'This Coral', order: 1, state: 'ready', source: 'pagerduty', match: {}, any: true, template: 'pagerduty-solo', models: {}, rules: {}, notes: [], ask_count: 0, last_ask: '' };
(async () => {
  const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
  try {
    await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
    for (const width of [1280, 390]) {
      await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
      await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev);
      await ev(`(()=>{const real=window.fetch;window.__approved=false;window.__posts=[];const row=()=>Object.assign({},${JSON.stringify(base)},window.__approved?{}:{waiting_approval:${JSON.stringify(waiting)}});
        window.fetch=(u,o={})=>{const p=new URL(String(u),location.href).pathname;
          if(p==='/api/team-templates/pagerduty-solo/approve'){window.__posts.push(JSON.parse(o.body));window.__approved=true;return Promise.resolve(Response.json({template:{approved:true}}));}
          if(p==='/api/playbooks/'+${JSON.stringify(base.id)})return Promise.resolve(Response.json({playbook:row(),matching_total:1,text:'name: pagerduty-alert',text_available:true,members:[{name:'Orchestrator',model:'opus',inherited:true}],brief:'Handle it',working_dir:'/Users/sam/Software/coral'}));
          if(p.startsWith('/api/playbooks'))return Promise.resolve(Response.json({playbooks:[row()],matching_total:1,own_folder:${JSON.stringify(own)}}));
          return real(u,o);};return true;})()`);
      await ev(`history.pushState(null,'','/automations/playbooks');window.dispatchEvent(new PopStateEvent('popstate'));true`);
      await waitFor(`!!document.querySelector('.playbooks-list')`, 'Playbooks library');
      const list = await ev(`document.querySelector('.playbooks-list').textContent`);
      assert.match(list, /Waiting for approval/);
      assert.doesNotMatch(list, /Does not load/);
      await ev(`history.pushState(null,'','/automations/playbooks/'+${JSON.stringify(base.id)});window.dispatchEvent(new PopStateEvent('popstate'));true`);
      await waitFor(`document.querySelector('#playbook-detail h2')?.textContent==='pagerduty-alert'`, 'the playbook page');
      const notice = await ev(`document.querySelector('#playbook-detail .notice-info')?.textContent||''`);
      assert.match(notice, /Orchestrator made the team template pagerduty-solo/);
      assert.match(notice, /Take the alert <img src=x onerror=alert\(1\)> and fix it\./, 'the prompt is shown as text');
      assert.equal(await ev(`document.querySelectorAll('#playbook-detail .notice-info img').length`), 0, 'no markup from the prompt');
      assert.match(notice, /Runbook: restart the <b>queue<\/b> first\./, 'the knowledge is shown as text');
      assert.match(notice, /Check the pager <i>again<\/i>/, 'the reminder text is shown as text');
      assert.match(notice, /daily, 09:00/, 'the reminder kind and time are shown');
      assert.equal(await ev(`document.querySelectorAll('#playbook-detail .notice-info pre b, #playbook-detail .notice-info pre i').length`), 0, 'no markup from the knowledge or reminder');
      await ev(`[...document.querySelectorAll('#playbook-detail .notice-info button')].find(b=>b.textContent==='Approve this template').click();true`);
      await waitFor(`window.__posts.length===1`, 'the approval is sent');
      assert.deepEqual(await ev(`window.__posts[0]`), { hash: 'h1' }, 'the approval carries the hash of what was shown');
      await waitFor(`!document.querySelector('#playbook-detail .notice-info')`, 'the approval notice goes once approved');
    }
  } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
