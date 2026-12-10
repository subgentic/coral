// #24469: read the real fresh-install seed and first Inbox render, without manufacturing welcome settings.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('./helpers/child_process.js');
const CDP = require('./helpers/cdp');

if (process.platform === 'win32') { console.log('first_run_browser: skipped on Windows (sh stand-ins, /usr/bin PATH)'); process.exit(0); }
const BIN = process.env.CORAL_FIRST_TEAM_BIN || process.env.CORAL_TEST_BIN;
if (!BIN || !fs.existsSync(BIN)) { console.error('CORAL_TEST_BIN is not set to a built coral (run this through run_cdp_suites.mjs)'); process.exit(2); }

const PASSWORD = 'first-team-seed-24469';
const PROMPT = 'hello from the first run';
const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: server start-up poll spacing

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// A fresh install: its own data folder, HOME, stand-in folder and project folder under one short temp dir.
async function freshServer(standIn) {
    const root = fs.mkdtempSync(path.join(require('./helpers/tmp_root'), 'coral-firstrun-'));
    const dirs = { root, home: path.join(root, 'home'), data: path.join(root, 'data'), bin: path.join(root, 'bin'), work: path.join(root, 'project') };
    for (const d of [dirs.home, dirs.data, dirs.bin, dirs.work]) fs.mkdirSync(d);
    const ran = path.join(root, 'ran'), got = path.join(root, 'got'), markerRelease = path.join(root, 'release-marker');
    if (standIn) {
        const banner = standIn === 'login'
            ? "printf 'Welcome to Claude Code\\n\\nSelect login method:\\n\\n 1. Claude account with subscription\\n 2. Anthropic Console account\\n\\n'"
            : "printf 'stand-in claude ready\\n> '";
        fs.writeFileSync(path.join(dirs.bin, standIn), [
            '#!/bin/sh',
            // --version and Coral's sign-in check ("auth status --json", asked once after a launch, #5838) are answered like the CLI does and never taken for a launch ("ran").
            'case "$1" in --version) echo "2.0.0 (stand-in)"; exit 0;; login) echo "You are logged in"; exit 0;; auth) echo \'' + (standIn === 'login' ? '{"loggedIn": false}\'; exit 1' : '{"loggedIn": true}\'; exit 0') + ';; esac',
            // Keep the login scenario's process-start marker pending until the terminal has mounted.
            ...(standIn === 'login' ? [`while [ ! -f '${markerRelease}' ]; do sleep 0.05; done`] : []),
            `: > '${ran}'`,
            banner,
            `while IFS= read -r line; do printf '%s\\n' "$line" >> '${got}'; done`,
            'exec sleep 600', '',
        ].join('\n'), { mode: 0o755 });
    }
    const port = await freePort();
    assert.notEqual(port, 8420);
    const log = path.join(root, 'coral.log');
    const env = { PATH: `${dirs.bin}:/usr/bin:/bin`, HOME: dirs.home, TMPDIR: root, CORAL_DATA_DIR: dirs.data, CORAL_TELEMETRY_DISABLED: '1', CORAL_NO_DEMO_SEED: '1' };
    const proc = spawn(BIN, [...(process.env.CORAL_FIRST_TEAM_BIN ? ['--accept-terms'] : []), '--home', dirs.data, '--host', '127.0.0.1', '--port', String(port), '--no-browser', '--cloud-url', 'off', '--backend', 'pty'],
        { env, stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')], detached: true });
    let exited = null; proc.on('exit', (c, s) => { exited = `exit ${c} ${s}`; }); proc.on('error', e => { exited = String(e); });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 200; i++) {
        if (exited) throw new Error(`the fresh server did not start: ${exited}\n${fs.readFileSync(log, 'utf8').slice(-600)}`);
        try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up yet */ }
        await sleep(100);
    }
    const stop = async () => {
        try { process.kill(-proc.pid, 'SIGTERM'); } catch { /* gone */ }
        for (let i = 0; i < 50 && !exited; i++) await sleep(100);
        try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone */ }
        try { fs.chmodSync(root, 0o700); } catch { /* ok */ }
        if (!process.env.QA_KEEP_FIRST_RUN) fs.rmSync(root, { recursive: true, force: true });
    };
    return { base, dirs, ran, got, markerRelease, log, stop };
}


(async () => {
 const client = await CDP({port:Number(process.env.CDP_PORT || 9222)});
 const {Page,Runtime,Emulation}=client;
 const ev=async expression=>{const r=await Runtime.evaluate({expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const {waitFor,coralReady}=require('./helpers/wait').bind(ev);
 const shot=require('./helpers/scene_shots')(Page,'first-team-seed');
 const failures=[];
 try {
  await Page.enable();
  for(const provider of ['codex','claude']) for(const [width,mobile] of [[1280,false],[390,true]]) {
   const server=await freshServer(provider); let preload;
   try {
    await Emulation.setDeviceMetricsOverride({width,height:900,deviceScaleFactor:1,mobile});
    // Fixed install paths outside the isolated PATH must never run a real provider. The chosen provider's check is the actual isolated stand-in.
    preload=(await Page.addScriptToEvaluateOnNewDocument({source:`(() => { const real=window.fetch.bind(window);window.fetch=(u,o)=>{const p=new URL(String(u),location.origin);if(p.pathname==='/api/system/cli-check'&&p.searchParams.get('type')!==${JSON.stringify(provider)}) return Promise.resolve(new Response(JSON.stringify({found:false,supported:false}),{headers:{'Content-Type':'application/json'}}));return real(u,o);};})();`})).identifier;
    await Page.navigate({url:server.base+'/'});
    await waitFor(`location.origin === ${JSON.stringify(server.base)} && document.readyState === 'complete'`,'fresh page loaded',{timeout:15000});
    // The create form is in the HTML before auth_page.js (a module that first awaits password_rules.js) has enabled #submit and attached its handler: a click before
    // that does nothing, the page stays on the form and __coralReady never comes (#25463, the CI red; #7367). authReady is set when the script has run.
    await waitFor(`(!!document.getElementById('create-form') && document.documentElement.dataset.authReady === 'true') || !!window.__coralReady`,'fresh login with its script run, or dashboard',{timeout:15000});
    if(await ev(`!!document.getElementById('create-form')`)) {
    await ev(`(()=>{for(const id of ['password','confirm']){const e=document.getElementById(id);e.value=${JSON.stringify(PASSWORD)};e.dispatchEvent(new Event('input',{bubbles:true}));}document.getElementById('submit').click();return true;})()`);
    }
    await coralReady();
    if(await ev(`!!document.getElementById('set-password-save')`)){
     await ev(`(()=>{for(const id of ['set-password-new','set-password-confirm']){const e=document.getElementById(id);e.value=${JSON.stringify(PASSWORD)};e.dispatchEvent(new Event('input',{bubbles:true}));}document.getElementById('set-password-save').click();return true;})()`);
     await waitFor(`!document.getElementById('set-password-save')`,'fresh password accepted',{timeout:15000});
    }
    await waitFor(`!!document.querySelector('#group-table-view .nl-row:has(.first-team-content)')`,'first team in Inbox from the real seed',{timeout:15000});
    await waitFor(`!!document.querySelector('.first-team-state:not([data-state=checking])')`,'provider check answered',{timeout:15000});
    const state=await ev(`Promise.all([fetch('/api/settings').then(r=>r.json()),fetch('/api/sessions/live').then(r=>r.json()),fetch('/api/board/projects').then(r=>r.json())]).then(([settings,sessions,teams])=>({settings:settings.settings || settings,sessions,teams,path:location.pathname,title:document.querySelector('.nl-row:has(.first-team-content)')?.innerText.split('\\n').find(t=>t.includes('Launch your first team')),providerText:document.querySelector('.first-team-state')?.textContent,cardVisible:!!document.querySelector('.nl-row:has(.first-team-content)')?.getClientRects().length}))`);
    console.log(provider,width,JSON.stringify(state));
    assert.equal(state.settings.inbox_first_team,'on');assert.match(state.title,/Launch your first team/);assert.equal(state.path,'/inbox/needs');assert.equal(state.cardVisible,true);assert.match(state.providerText,new RegExp(provider==='codex'?'Codex found':'Claude Code found'));
    if(mobile)assert.equal(await ev(`document.querySelector('.nl-phone-title')?.textContent`),'Needs you');
    for(const theme of ['dark','light']) { await require('./helpers/theme').swapTheme(ev,theme); await require('./helpers/wait').nextFrame(ev); await ev(`Promise.allSettled(document.getAnimations().filter(a => a.effect.getComputedTiming().iterations !== Infinity).map(a => a.finished))`); await shot(`${provider}-${width}-${theme}`); }
   }catch(e){
    // Where the page was when it failed (#25463): the address, the title, any error the page shows, its first words and the server's last lines.
    let where='';try{where=JSON.stringify(await ev(`({href:location.href,title:document.title,ready:document.readyState,coralReady:!!window.__coralReady,errors:[...document.querySelectorAll('.err,[role=alert],.error')].map(e=>e.textContent.trim()).filter(Boolean),text:(document.body?.innerText||'').slice(0,300)})`));}catch(pe){where='page not readable: '+pe.message;}
    let logTail='';try{logTail=fs.readFileSync(server.log,'utf8').split('\n').slice(-25).join('\n');}catch{/* no log */}
    failures.push(provider+' '+width+': '+e.message);console.error(failures.at(-1)+'\n  page: '+where+'\n  server log tail:\n'+logTail);
   }
   finally{if(preload)await Page.removeScriptToEvaluateOnNewDocument({identifier:preload});await server.stop();}
  }
 }finally{await client.close();}
 assert.deepEqual(failures,[]);
 console.log('PASS fresh first-team seed: Codex-only and Claude-only, 1280 and 390');
})().catch(e=>{console.error(e);process.exitCode=1;});
