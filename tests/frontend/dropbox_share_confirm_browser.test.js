// #24445: public/team/secret confirmations explain an unticked press without sending.
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { PROVIDERS_STUB } = require('./helpers/share_providers_stub');
const { BASE } = require('./test_base');
(async () => {
 const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
 const failures = [];
 const check = (label, ok) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}`); if (!ok) failures.push(label); };
 try {
  await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
  for (const width of [1280, 390]) for (const theme of ['dark', 'light']) {
   await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
   await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await ev(PROVIDERS_STUB);
   await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); window.__sent = []; window.__secret = false;
    const inner = window.fetch;
    window.fetch = (u,o) => {
     const p = new URL(String(u), location.origin).pathname;
     const json = x => Promise.resolve(new Response(JSON.stringify(x), {headers:{'Content-Type':'application/json'}}));
     if (p === '/api/dropbox/share/' + 'a'.repeat(64)) {
      if (o?.method === 'POST') { window.__sent.push(JSON.parse(o.body)); return json({id:1,name:'plan.md',link:'https://www.dropbox.com/scl/fi/test/plan.md'}); }
      return json({connected:true,name:'plan.md',team:'Acme',secret:window.__secret,shares:[]});
     }
     return inner(u,o);
    }; true`);
   for (const [audience, secret] of [['public',false],['team',false],['public',true],['team',true]]) {
    const tag = `${width} ${theme} ${audience} secret=${secret}`;
    await ev(`window.__secret=${secret}; window.__sent=[]; (async()=>{const m=await import((window.__coralStatic||'/static/')+'dropbox_share.js'); await m.openShareDialog({hex:'a'.repeat(64),opener:document.body});})()`);
    await waitFor(`!!document.querySelector('#dropbox-share-dialog .dropbox-share-choices')`, 'share form');
    await ev(`document.querySelector('#dropbox-share-dialog input[value="${audience}"]').click(); true`);
    const go = `document.querySelector('#dropbox-share-dialog .modal-footer button:last-child')`;
    const shot = async suffix => { if (!process.env.CORAL_SCREENSHOT_DIR) return; fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true}); fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR,`confirm-${width}-${theme}-${audience}-${secret}-${suffix}.png`),Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); };
    await shot('before-press');
    check(tag+' pressable dimmed action', await ev(`!${go}.disabled && ${go}.getAttribute('aria-disabled')==='true'`));
    await ev(`${go}.click(); true`);
    check(tag+' no request and checkbox focused', await ev(`window.__sent.length===0 && document.activeElement.id==='dropbox-share-link-ok'`));
    check(tag+' audience notice linked under checkbox', await ev(`(()=>{const c=document.getElementById('dropbox-share-link-ok'), e=document.getElementById(c.getAttribute('aria-describedby')); return !!e && !e.hidden && e.getAttribute('role')==='alert' && e.classList.contains('field-error') && e.textContent.includes('${audience === 'team' ? 'Acme' : 'anyone with the link'}') && e.previousElementSibling.contains(c);})()`));
    await shot('notice');
    await ev(`document.getElementById('dropbox-share-link-ok').click(); true`);
    check(tag+' ticking clears link notice', await ev(`!document.getElementById('dropbox-share-link-ok').hasAttribute('aria-describedby')`));
    if (secret) {
     await ev(`${go}.click(); true`);
     check(tag+' secret blocked with linked notice',await ev(`(()=>{const c=document.getElementById('dropbox-share-secret-ok'),e=document.getElementById(c.getAttribute('aria-describedby'));return window.__sent.length===0 && document.activeElement===c && !!e && !e.hidden && /key or token/.test(e.textContent);})()`));
     await ev(`document.getElementById('dropbox-share-secret-ok').click(); true`);
     check(tag+' ticking clears secret notice', await ev(`!document.getElementById('dropbox-share-secret-ok').hasAttribute('aria-describedby')`));
    }
    await ev(`${go}.click(); true`);
    await waitFor(`window.__sent.length===1`, 'confirmed request');
    check(tag+' explicit server confirmation retained', await ev(`window.__sent[0].confirm===true && window.__sent[0].audience==='${audience}' && ${secret ? 'window.__sent[0].secret_ok===true' : '!Object.hasOwn(window.__sent[0],"secret_ok")'}`));
    await ev(`document.getElementById('dropbox-share-dialog').close(); true`);
   }
  }
 } finally { await client.close(); }
 if (failures.length) throw Error(failures.length+' failed');
})().catch(e=>{console.error(e);process.exit(1);});
