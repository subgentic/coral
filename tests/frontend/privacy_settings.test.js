const assert = require('node:assert/strict');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;

(async () => {
  const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
  const { Page, Runtime } = client;
  const ev = async expression => {
    const result = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  try {
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/team_grouping').SOURCE }); // the Team view: the list is grouped by status unless chosen (#21466)
    await Page.enable(); await Page.navigate({ url: BASE }); await Page.loadEventFired();
    await ev(`(() => {
      const ids=['settings-theme','settings-renderer-select','settings-agent-type','settings-permission-mode','settings-working-dir','settings-fit-pane-width','settings-notify-needs-input','settings-check-updates','settings-show-scrollbars','settings-proxy-enabled','settings-proxy-enabled-codex','settings-file-search-mode','settings-file-search-limit','settings-git-diff-mode','settings-git-poll-interval','settings-telemetry-enabled','settings-remote-access-enabled'];
      document.body.innerHTML=ids.map(id=>id.includes('enabled')||id.includes('check')||id.includes('scrollbars')||id.includes('proxy')||id.includes('fit')||id.includes('notify')?'<input type="checkbox" id="'+id+'">':'<input id="'+id+'">').join('')+'<div id="settings-remote-access-status"></div><div id="settings-modal"></div>';
      window.__settingsPut=[]; window.__settingsStatus=200; window.fetch=async (url,opts={})=>{const u=String(url);if(u.endsWith('/api/settings')&&opts.method==='PUT'){if(window.__settingsStatus===200)window.__settingsPut.push(JSON.parse(opts.body));return new Response('{}',{status:window.__settingsStatus});}if(u.endsWith('/api/settings'))return new Response(JSON.stringify({settings:{telemetry_enabled:false,remote_access_enabled:false}}));if(u.includes('/api/system/privacy'))return new Response(JSON.stringify({telemetry_enabled:false,remote_access_enabled:false,remote_access_effective:true,remote_access_restart_required:true}));if(u.includes('/api/themes/'))return new Response(JSON.stringify({theme:{base:'dark',variables:{}}}));return new Response('{}');};
    })()`);
    await ev(`import((window.__coralStatic||'/static/')+'modals.js').then(m=>m.loadSettings())`);
    assert.deepEqual(await ev(`({telemetry:document.getElementById('settings-telemetry-enabled').checked,remote:document.getElementById('settings-remote-access-enabled').checked,status:document.getElementById('settings-remote-access-status').textContent})`), { telemetry:false, remote:false, status:'Saved: off. Running: on. Restart to apply. Not encrypted: the API key, login and terminal traffic cross the network as plain HTTP. Use Coral Hub, a TLS proxy, or --tls-cert and --tls-key.' });
    // #3355: remote access says whether it is encrypted; local-only says nothing about it.
    const note = st => ev(`import((window.__coralStatic||'/static/')+'settings_remote_status.js').then(m=>{m.renderRemoteAccessStatus(${JSON.stringify(st)});const el=document.getElementById('settings-remote-access-status');return {text:el.textContent,unencrypted:el.dataset.unencrypted||''};})`);
    assert.deepEqual(await note({remote_access_enabled:true,remote_access_effective:true,remote_access_tls:true}), {text:'Encrypted (HTTPS).',unencrypted:''});
    assert.match((await note({remote_access_enabled:true,remote_access_effective:false})).text, /Restart to apply.*Not encrypted: the API key/);
    assert.deepEqual(await note({remote_access_enabled:false,remote_access_effective:false}), {text:'',unencrypted:''});
    // #21527: a proxy seen while remote access is off is a warning, red without a password.
    const proxy = st => ev(`import((window.__coralStatic||'/static/')+'settings_remote_status.js').then(m=>{m.renderRemoteAccessStatus(${JSON.stringify(st)});const el=document.getElementById('settings-remote-access-status');return {text:el.textContent,proxy:el.dataset.proxy||''};})`);
    assert.deepEqual(await proxy({remote_access_enabled:false,remote_access_effective:false,proxy_warning:{message:'A proxy was seen in front of Coral since Coral started; set a password',red:true,detail:'Why it is red.'}}), {text:'A proxy was seen in front of Coral since Coral started; set a password. Why it is red.',proxy:'red'});
    assert.equal((await proxy({remote_access_enabled:false,remote_access_effective:false,proxy_warning:{message:'A proxy was seen in front of Coral since Coral started; set a password',red:false}})).proxy, 'warn');
    assert.equal((await proxy({remote_access_enabled:false,remote_access_effective:false})).proxy, '');
    // #21558: hub-only is shown, read-only.
    assert.match((await proxy({remote_access_enabled:false,remote_access_effective:false,hub_only:true})).text, /Hub-only is on: this Coral is reached through Coral Hub only\. To change it, run on this computer: coral hub-only off/);
    assert.equal((await note({remote_access_enabled:true,remote_access_effective:true})).unencrypted, 'true');
    await ev(`(async()=>{document.getElementById('settings-telemetry-enabled').checked=true;document.getElementById('settings-remote-access-enabled').checked=true;const {readSettingsForm}=await import((window.__coralStatic||'/static/')+'settings_form.js');const {saveSettingsRow}=await import((window.__coralStatic||'/static/')+'settings_save.js');const p=readSettingsForm(true).payload;await saveSettingsRow({telemetry_consent:p.telemetry_consent,remote_access_enabled:p.remote_access_enabled});})()`);
    const payload = await ev(`window.__settingsPut[0]`);
    assert.equal(payload.telemetry_consent, 'yes'); // the switch saves the install's answer (task #25263)
    assert.equal(payload.remote_access_enabled, true);
    await ev(`window.__settingsStatus=403`);
    await ev(`document.getElementById('settings-modal').style.display='flex'`);
    const threw = await ev(`import((window.__coralStatic||'/static/')+'settings_save.js').then(m=>m.saveSettingsRow({remote_access_enabled:true}).then(()=>false,()=>true))`);
    assert.equal(threw, true, '403 refuses the row save');
    assert.equal(await ev(`document.getElementById('settings-modal').style.display`), 'flex');
    console.log('PASS privacy settings load, save, effective-state notice');
  } finally { await client.close(); }
})().catch(error => { console.error(error); process.exit(1); });
