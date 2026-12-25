const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');

function fixture() {
    const rows = ['build-box','mac-studio','lab-linux','win-desk','gpu-server','office-mini'].map((id,i) => ({
        id, label:id, transport:i===5?'http':'ssh', ssh_connected:i===4,
        version:'2.1.'+[48,49,48,47,48,50][i], agents:[6,4,0,0,2,1][i],
        last_seen:new Date(Date.now()-(i===2?1200000:172800000)).toISOString(),
        status:i===2||i===3?'unreachable':'online', offline_cause:i===3?'ssh':'coral',
    }));
    const inner = window.fetch, reply = data => Promise.resolve(new Response(JSON.stringify(data), {headers:{'Content-Type':'application/json'}}));
    window.calls = [];
    const plans = {}; // one plan a computer: the page runs up to four at once (task #28908)
    window.fetch = async (url,o={}) => {
        const p = new URL(String(url), location.origin).pathname;
        if (p==='/api/health') return reply({...await (await inner(url,o)).json(),hub:true,version:'2.1.50'});
        if (p==='/api/servers') return reply(rows);
        if (p==='/api/servers/provision') return reply([]);
        if (!p.startsWith('/api/servers/')) return inner(url,o);
        const op=p.split('/').pop(), tok=p.split('/')[4];
        let plan = plans[tok];
        if (op==='reconnect') {
            const id=p.split('/')[3];
            calls.push('reconnect '+id);
            return reply({...rows.find(r=>r.id===id),last_error:'offline'});
        }
        if (op==='plan') {
            const {action,server_id}=JSON.parse(o.body);
            calls.push(action+' '+server_id);
            plan=plans['token-'+server_id]={kind:action,server_id,plan:'token-'+server_id,phase:'planned',hub_version:'2.1.50',remote_version:rows.find(r=>r.id===server_id).version};
        }
        if (op==='connect') Object.assign(plan,{phase:'connected',host_keys:window.newKey?[{fingerprint:'unknown'}]:[]});
        if (op==='run') {
            calls.push('run '+plan.server_id);
            if (plan.server_id==='mac-studio') {
                Object.assign(plan,{phase:'running',steps:[{state:'running',title:'Checking package'}]});
                window.reads=0;
            } else plan.phase='done';
        }
        if (op===tok && tok.startsWith('token-') && o.method==='GET' && plan.phase==='running') {
            // the page shows a step for one second and reads again: the test lets that first read answer once it has seen the step (#28232: at CPU x4 its look came after the second)
            if (++window.reads===1) { if (!window.stepSeen) await new Promise(resolve=>window.nextStep=resolve); plan.steps[0].title='Installing package'; }
            else if (window.reads===3) {
                await new Promise(resolve=>window.resumeJob=resolve);
                Object.assign(plan,{phase:'failed',error:'Signature check failed'});
            }
        }
        return reply(plan);
    };
}

(async()=>{
    const {client,Page,Emulation,ev,waitFor,PRELOAD,install}=await connect();
    const click = sel=>ev(`document.querySelector('${sel}').click();true`);
    const all = async () => {
        assert.ok(await ev("!![...document.querySelectorAll('.batch-all')].find(e=>e.getClientRects().length)"), 'Select all is visible');
        await ev("[...document.querySelectorAll('.batch-all')].find(e=>e.getClientRects().length).click();true");
    };
    const shot = async name=>{
        if (process.env.CORAL_SCREENSHOT_DIR) fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR+'/'+name+'.png',Buffer.from((await Page.captureScreenshot()).data,'base64'));
    };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        await Page.addScriptToEvaluateOnNewDocument({source:'('+fixture+')()'});
        for (const width of [1280,390]) {
            await Page.addScriptToEvaluateOnNewDocument({source: "localStorage.setItem('coral-row-size','" + (width===1280?'compact':'normal') + "');"});
            await Emulation.setDeviceMetricsOverride({width,height:844,mobile:width===390,deviceScaleFactor:1});
            const loaded=Page.loadEventFired();
            await Page.navigate({url:BASE+'/servers'}); await loaded; await install();
            await waitFor("document.querySelector('#server-row-build-box')",'computers');
            assert.equal(await ev("document.querySelectorAll('.batch-item').length"),6,'one checkbox per remote');
            await click('#server-row-gpu-server .batch-item');
            assert.ok(await ev("document.querySelector('.batch-upgrade').disabled && document.querySelector('.batch-start').disabled"));
            await click('.batch-bar .batch-link');
            await all();
            const bar=()=>ev("document.querySelector('.batch-bar').innerText.replace(/\\s+/g,' ')");
            assert.match(await bar(),/6 selected.*Reconnect 6.*Upgrade 3.*Start(?: Coral)? 1/i);
            assert.ok(await ev('document.documentElement.scrollWidth<=innerWidth'));
            if (width===390) {
                await ev("document.querySelector('.batch-table > label').scrollIntoView();true");
                assert.match(await ev("getComputedStyle(document.querySelector('.batch-bar')).backgroundColor"), /^rgb\(/, 'opaque over scrolling rows');
                assert.equal(await ev("document.querySelector('.batch-table .dt-sortbar').getClientRects().length"),0);
            }
            await shot(width+'-selected');
            await click('.batch-start');
            assert.match(await ev("document.querySelector('dialog[open]').innerText"),/Start Coral on 1 computer\?[\s\S]*lab-linux/);
            // The canceled dialog stays in the DOM until its queued close event.
            await click('dialog[open] .batch-cancel');
            await click('.batch-upgrade');
            const prompt=await ev("document.querySelector('dialog[open]').innerText");
            for(const word of ['3 computers','build-box','mac-studio','lab-linux','win-desk','gpu-server','office-mini','2.1.48 → 2.1.50']) assert.ok(prompt.includes(word),word);
            assert.ok(prompt.includes('Coral is not running; it will be started'), prompt);
            assert.deepEqual(await ev('calls'),[]);
            await shot(width+'-confirm');
            await click('dialog[open] .batch-confirm');
            await waitFor("document.querySelector('.batch-live')?.textContent.includes('Checking package')",'first step');
            assert.ok(await ev(`(() => {
                const bar = document.querySelector('.batch-bar'), live = document.querySelector('.batch-live');
                window.changes = [];
                window.stopButton = bar.querySelector('.batch-stop');
                new MutationObserver(() => changes.push(live.textContent)).observe(live,{childList:true,subtree:true,characterData:true});
                return !bar.hasAttribute('role') && !bar.contains(live) && live.getAttribute('aria-live')==='polite';
            })()`));
            await waitFor('!!window.nextStep','the first read after Run');
            await ev('stepSeen=true;nextStep();true'); // the later runs below are not held
            await waitFor('!!window.resumeJob','second upgrade',8000);
            assert.deepEqual(await ev('changes'),['mac-studio · Installing package']);
            assert.ok(await ev('stopButton.isConnected'));
            assert.match(await bar(),/Reloading.*waiting computers/i);
            assert.match(await bar(),/2 done.*1 running.*3 skipped/); // the three upgrades run side by side (task #28908): two have finished while mac-studio is held
            if (width===390) await ev("document.querySelector('.batch-bar').scrollIntoView();true");
            await shot(width+'-running');
            await ev('resumeJob();true');
            const finished=()=>waitFor("!!document.querySelector('.batch-dismiss')",'result');
            await finished();
            assert.match(await bar(),/2 upgraded.*1 failed.*3 skipped/);
            assert.match(await ev("document.querySelector('#server-row-mac-studio').innerText"),/Signature check failed/);
            assert.match(await ev("document.querySelector('.batch-live').textContent"),/Upgrade finished.*2 upgraded.*1 failed/);
            await shot(width+'-finished');
            await click('#server-row-mac-studio .batch-link');
            await waitFor("!!document.querySelector('#servers-back')",'computer details');
            await click('#servers-back'); await finished();
            assert.match(await bar(),/2 upgraded.*1 failed.*3 skipped/);
            await ev('window.newKey=true;calls.length=0');
            await click('.batch-retry'); await click('dialog[open] .batch-confirm'); await finished();
            assert.deepEqual(await ev('calls'),['upgrade mac-studio']);
            assert.match(await ev("document.querySelector('#server-row-mac-studio').innerText"),/Needs you/);
            await click('.batch-dismiss');
            await ev('window.newKey=false;calls.length=0');
            await all(); await click('.batch-start'); await click('dialog[open] .batch-confirm'); await finished();
            assert.deepEqual(await ev('calls'),['start lab-linux','run lab-linux']);
            await click('.batch-dismiss'); await all(); await click('.batch-reconnect'); await finished();
            assert.match(await bar(),/4 online.*2 still offline/);
            await click('.batch-dismiss');
            await ev('window.resumeJob=null;calls.length=0');
            await all(); await click('.batch-upgrade'); await click('dialog[open] .batch-confirm');
            await waitFor('!!window.resumeJob','second upgrade before stop');
            await click('.batch-stop'); await ev('resumeJob();true'); await finished();
            assert.match(await bar(),/2 upgraded.*1 failed.*3 skipped/);
            assert.deepEqual((await ev('calls')).sort(),['run build-box','run lab-linux','run mac-studio','upgrade build-box','upgrade lab-linux','upgrade mac-studio']); // side by side: the order between computers is not fixed (task #28908)
        }
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
