// #26585: all SSH plans describe automatic work, with passive numbered steps and accessible state.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    const shot = require('./helpers/browser_shot')(Page);
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await ev(`(() => { const real = window.fetch.bind(window); window.fetch = async (url, init) => String(url).startsWith('/api/servers/provision') ? new Response(JSON.stringify(String(url).endsWith('/options') ? {} : window.__progressPlan), {headers:{'Content-Type':'application/json'}}) : real(url, init); return true; })()`);
            for (const theme of ['light', 'dark']) {
                await setTheme(ev, theme);
                for (const kind of ['setup', 'start', 'upgrade', 'remove']) {
                    await ev(`(async () => { window.__progressMount?.unmount(); document.getElementById('progress-fixture')?.remove(); const host = document.createElement('div'); host.id = 'progress-fixture'; host.style.cssText = 'position:fixed;inset:0;overflow:auto;padding:16px;background:var(--bg-primary);z-index:9999'; document.body.append(host); window.__progressPlan = {plan:'progress',target:'alice@build.example.com',label:'Build computer',kind:${JSON.stringify(kind)},phase:'running',steps:[{name:'connect',title:'Connect over SSH',state:'ok',detail:'Repeated technical note'},{name:'install',title:'Install Coral',state:'running',detail:'Repeated technical note'},{name:'verify',title:'Check Coral answers',state:'pending',detail:''}]}; window.__progressMount = (await import((window.__coralStatic || '/static/')+'server_ssh_setup.js')).mountSshSetup(host,{resume:'progress',pollMs:60000}); return true; })()`);
                    await waitFor(`document.querySelectorAll('#progress-fixture .ssh-step').length === 3`, 'three progress rows', 10000);
                    await shot(`ssh-plan-${kind}-${width}-${theme}`);
                    const checks = await ev(`(() => { const root=document.getElementById('progress-fixture'), list=root.querySelector('ol'), rows=[...root.querySelectorAll('.ssh-step')]; return {owner:root.textContent.includes('Coral runs these steps for you'), list:list?.getAttribute('role')==='list', numbers:rows.every((r,i)=>r.querySelector('.ssh-step-glyph')?.textContent===String(i+1)), current:rows[1].getAttribute('aria-current')==='step', pending:rows[2].textContent.includes('Not started yet'), passive:rows.every(r=>!r.querySelector('button,input,[role="button"]') && getComputedStyle(r).cursor!=='pointer' && getComputedStyle(r.querySelector('.ssh-step-glyph')).borderTopStyle==='none'), states:rows.every(r=>r.querySelector('.ssh-step-state')?.textContent.trim()), notes:root.querySelectorAll('.ssh-step-detail').length===1 && !!root.querySelector('details:not([open]) .ssh-step-detail'), fits:root.scrollWidth<=root.clientWidth+1}; })()`);
                    for (const [name, ok] of Object.entries(checks)) { console.log(`${ok?'PASS':'FAIL'} ${kind}/${width}/${theme}: ${name}`); if(!ok) failures.push(`${kind}/${width}/${theme}: ${name}`); }
                    await ev(`(async () => { window.__progressMount.unmount(); window.__progressPlan.error='The computer refused the sign-in: the SSH key or agent is not accepted there.\\n'+ 'Technical detail '.repeat(80); window.__progressPlan.phase='failed'; window.__progressPlan.steps[0].state='failed'; window.__progressPlan.steps[0].detail='SSH refused the sign-in.'; window.__progressMount=(await import((window.__coralStatic||'/static/')+'server_ssh_setup.js')).mountSshSetup(document.getElementById('progress-fixture'),{resume:'progress',pollMs:60000}); return true; })()`);
                    await waitFor(`!!document.querySelector('.ssh-step-failed .ssh-step-detail')`, 'failed step detail', 10000);
                    const failureVisible=await ev(`document.querySelector('.ssh-step-failed details').open`);
                    if(!failureVisible) failures.push(`${kind}/${width}/${theme}: failed detail opens`);
                    const clearFailure=await ev(`(() => { const root=document.getElementById('progress-fixture'); return root.querySelector('.ssh-failure-summary')?.textContent==='SSH refused the sign-in.' && !!root.querySelector('.ssh-failure-detail:not([open])') && root.textContent.includes('Check the SSH user') && root.textContent.includes('alice@build.example.com'); })()`);
                    if(!clearFailure) failures.push(`${kind}/${width}/${theme}: concise failure and folded detail`);
                    const recovery=await ev(`(() => { const labels=[...document.querySelectorAll('#progress-fixture button')].map(b=>b.textContent); return labels.includes('Retry') && labels.includes('Edit'); })()`);
                    if(!recovery) failures.push(`${kind}/${width}/${theme}: Retry and Edit recovery`);
                    if(recovery) {
                        await ev(`[...document.querySelectorAll('#progress-fixture button')].find(b=>b.textContent==='Edit').click()`);
                        await waitFor(`!!document.getElementById('ssh-host')`, 'edit target form', 10000);
                        const kept=await ev(`document.getElementById('ssh-host').value==='alice@build.example.com' && document.getElementById('ssh-label').value==='Build computer'`);
                        if(!kept) failures.push(`${kind}/${width}/${theme}: Edit keeps target and label`);
                    }

                }
            }
        }
        assert.deepEqual(failures, []);
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
