// #27987: an unused stalled CLI must not keep New team's Setup check hidden.
// Scripted checks only; no agent process is launched.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, openNewTeam } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        for (const width of [1280,390]) {
            await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile:width===390});
            await Page.navigate({url:BASE+'/'});await Page.loadEventFired();await install();await coralReady();await installNT(ev);
            await ev(`(async()=>{
                await import((window.__coralStatic||'/static/')+'launch_where.js');
                const real=window.fetch;window.__stalledProvider=false;window.__providerAborted=false;
                window.fetch=(u,o={})=>{const p=new URL(String(u),location.href);
                    if(p.pathname==='/api/system/cli-check'){
                        const type=p.searchParams.get('type');
                        if(type==='pi'){window.__stalledProvider=true;o.signal?.addEventListener('abort',()=>{window.__providerAborted=true;});return new Promise(()=>{});}
                        return Promise.resolve(Response.json({found:type==='claude',supported:true,signed_in:false}));
                    }
                    if(p.pathname==='/api/launch/where')return Promise.resolve(Response.json({path:p.searchParams.get('path')||'/work/project',exists:true,is_repo:false,recent:[]}));
                    return real(u,o);
                };return true;
            })()`);
            await openNewTeam(ev,waitFor);
            await waitFor(`window.__stalledProvider&&document.getElementById('launch-step-team')?.dataset.providersReady==='0'`,'provider probe is pending');
            assert.equal(await ev(`document.querySelector('[data-launch-where="team"]')?.hidden`),true,'no unused provider warning while the team provider is still being selected');
            await waitFor(`document.getElementById('launch-step-team')?.dataset.providersReady==='1'`,'stalled provider probe settles within a bound',12000);
            await waitFor(`(()=>{const h=document.querySelector('[data-launch-where="team"]');return h&&!h.hidden&&/Setup check/.test(h.textContent)&&/Claude is installed but not signed in/.test(h.textContent)})()`,'Setup check uses the answered default provider',5000);
            assert.equal(await ev(`window.__providerAborted`),true,'the stalled request is aborted');
            console.log('PASS '+width+'px stalled unused provider releases Setup check with the answered default');
        }
    } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
