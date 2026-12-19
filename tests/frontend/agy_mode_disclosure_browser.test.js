// #28053: the Antigravity provider switch and the launch disclosure must agree.
// All CLI/model/launch responses are scripted; no agent process is launched.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, openNewTeam, stubModels, T, N } = require('./helpers/new_team');
const { fillFirstTask } = require('./helpers/first_task');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width:1440,height:900,deviceScaleFactor:1,mobile:false });
        await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady();await installNT(ev);await stubModels(ev);
        await ev(`(() => { const real=window.fetch; window.__agyLaunch=null; window.fetch=(u,o={})=>{const p=new URL(String(u),location.href);
            if(p.pathname==='/api/system/cli-check')return Promise.resolve(Response.json({found:true,supported:true,signed_in:true}));
            if(p.pathname==='/api/sessions/launch-team'&&o.method==='POST'){window.__agyLaunch=JSON.parse(o.body);return Promise.resolve(Response.json({code:'launch_disclosure_required',disclosure:{id:'agy-mode-fixture',seen:false,text:'In auto mode, an agent works without stopping to ask you. Each CLI has its own safety checks.'}},{status:409}));}
            return real(u,o);};return true;})()`);
        await openNewTeam(ev,waitFor);const t=T(ev,waitFor);await t.to(2,{name:'agy-mode-proof'});
        await waitFor(`!!document.getElementById('team-set-orch-mode')&&!!document.getElementById('team-set-workers-mode')`,'run settings');
        const before=await ev(`['orch','workers'].map(k=>document.getElementById('team-set-'+k+'-mode').value)`);
        assert.deepEqual(before,['auto','auto'],'the provider switch starts from Auto');
        await ev(`(() => { document.getElementById('team-runs-panel').open=true;for(const kind of ['orch','workers']){const s=document.getElementById('team-set-'+kind+'-provider');s.value='agy';s.dispatchEvent(new Event('change',{bubbles:true}));}return true;})()`);
        await waitFor(`document.getElementById('team-runs-apply')?.hidden===false`,'provider changes staged');
        await ev(`document.getElementById('team-runs-apply-btn').click();true`);
        await waitFor(`document.getElementById('team-runs-apply')?.hidden===true`,'provider changes applied',10000);
        const after=await ev(`['orch','workers'].map(k=>({provider:document.getElementById('team-set-'+k+'-provider').value,mode:document.getElementById('team-set-'+k+'-mode').value}))`);
        assert.ok(after.every(a=>a.provider==='agy'&&a.mode==='auto'),'choosing Antigravity keeps the shown Auto mode: '+JSON.stringify(after));
        // A bulk choice must not turn its followers into individual overrides.
        for (const mode of ['plan','auto']) {
            await ev(`(() => {const s=document.getElementById('team-set-workers-mode');s.value=${JSON.stringify(mode)};s.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('team-runs-apply-btn').click();return true;})()`);
            await waitFor(`document.getElementById('team-runs-apply')?.hidden===true`,'repeated worker mode applied');
            assert.ok((await ev(`[...document.querySelectorAll('#team-agents-list .team-agent-row')].slice(1).map(r=>document.getElementById(r.dataset.acfId).querySelector('.acf-permission-mode').value)`)).every(v=>v===mode),'workers continue following subsequent bulk mode choices');
        }
        await t.click('button',N.next);await t.step(3);await fillFirstTask(ev);await t.click('button',N.launch);
        await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display!=='none'&&document.getElementById('confirm-modal-yes').textContent==='Continue launch'`,'before-launch permissions notice',10000);
        const actual=await ev(`({title:document.getElementById('confirm-modal-title').textContent,message:document.getElementById('confirm-modal-message').textContent,payload:window.__agyLaunch})`);
        console.log('AGY_MODE_PROOF '+JSON.stringify({before,after,...actual}));
        assert.ok(actual.payload.agents.every(a=>a.agent_type==='agy'&&/--permission-mode auto/.test((a.flags||[]).join(' '))&&!(a.flags||[]).includes('--dangerously-skip-permissions')),'Auto sends native Auto, never the bypass flag');
        assert.match(actual.title,/auto mode/i,'the Auto launch has an Auto notice');
        await ev(`document.getElementById('confirm-modal-yes').previousElementSibling.click();true`);
        await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display==='none'`,'cancelled Auto launch');
        await ev(`import((window.__coralStatic||'/static/')+'launch_disclosure.js').then(m=>{window.__bypassNotice=m.confirmLaunchDisclosure('local',{id:'agy-bypass-fixture',seen:false,text:'In auto mode, an agent works without stopping to ask you.'},{agent_type:'agy',agents:[{name:'Orchestrator',agent_type:'agy',flags:['--dangerously-skip-permissions']}]});return true;})`);
        await waitFor(`/Bypass permissions/.test(document.getElementById('confirm-modal-title').textContent)&&/permission checks/.test(document.getElementById('confirm-modal-message').textContent)`,'explicit Bypass is named and explained');
        await ev(`document.getElementById('confirm-modal-yes').previousElementSibling.click();true`);
        assert.equal(await ev(`window.__bypassNotice`),false,'Cancel acknowledges nothing');
        await ev(`(async()=>{window.hideLaunchModal();const m=await import((window.__coralStatic||'/static/')+'first_team.js'),p=m.firstTeamParts(),h=document.createElement('section');h.id='agy-first-card';h.append(p.body,p.actions);document.body.append(h);window.__agyFirstBody=m.launchBody('agy');return true;})()`);
        await waitFor(`[...document.querySelectorAll('#agy-first-card [role=radio]')].some(b=>b.textContent==='Antigravity')`,'first-team provider choice');
        await ev(`[...document.querySelectorAll('#agy-first-card [role=radio]')].find(b=>b.textContent==='Antigravity').click();true`);
        await waitFor(`document.querySelector('#agy-first-card .first-team-agy-auto')?.textContent.includes('otherwise it asks before acting')`,'first-team card describes guarded native Auto');
        assert.deepEqual(await ev(`window.__agyFirstBody.agents[0].flags`),['--permission-mode','auto'],'the first-team card retains its guarded Auto path');
        console.log('PASS Antigravity provider switch preserves Auto; explicit Bypass notice and first-team words match their native modes');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
