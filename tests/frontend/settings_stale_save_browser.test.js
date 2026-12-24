// The Settings dialog opens with the settings the server has NOW and Save sends only what the person changed
// (v1.4.79 gate: a CLI path set elsewhere came back empty after a Save from a page that had loaded earlier).
//   - a path another client saved after this page loaded shows in the dialog (a moment after it opens);
//   - a path another client saves while the dialog is open survives a Save of an unrelated field;
//   - a path changed in the dialog still saves, and one cleared on purpose is cleared.
// The shard's own settings are put back at the end: its CLI paths are the stand-ins the CDP runner set.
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
  const MOD = `(window.__coralStatic||'/static/')`;
  // Another client: a PUT straight to the server, not through this page's dialog.
  const otherClientPut = body => ev(`fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(r=>r.status)`);
  const server = () => ev(`fetch('/api/settings').then(r=>r.json()).then(d=>d.settings)`);
  const saveField = async (id, val) => {
    await ev(`(async()=>{const e=document.getElementById(${JSON.stringify(id)});e.focus();e.value=${JSON.stringify(val)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('focusout',{bubbles:true}));for(let i=0;i<200&&(e.dataset.saving==='1'||e.closest('.sv-row')?.querySelector('.settings-save-status')?.textContent!=='Saved');i++)await new Promise(r=>setTimeout(r,20));return e.value;})()`);
  };
  const value = id => ev(`document.getElementById(${JSON.stringify(id)}).value`);
  const openDialog = () => ev(`Promise.resolve(window.showSettingsModal()).then(()=>true)`);
  const CLAUDE = 'settings-cli-path-claude', CODEX = 'settings-cli-path-codex', WDIR = 'settings-working-dir';
  let original = {};
  const { cliFixture, cliFixtureDir } = require('./helpers/cli_fixture'), fixtures = cliFixtureDir();
  const guard = await require('./helpers/settings_guard').guardSettings(); // the settings this suite changes are put back in its finally (#4849)
  try {
    await Page.enable(); await Page.navigate({ url: BASE }); await Page.loadEventFired();
    await ev(`new Promise(r=>{const t=setInterval(()=>{if(window.__coralStatic||document.readyState==='complete'){clearInterval(t);r(true)}},50)})`);
    // Clearing cli_path_codex in step 4 triggers recheckProviderCard('codex') -> /api/system/cli-check, which on an empty path would probe PATH codex and trip #4354.
    await ev(`(() => { const orig = window.fetch; window.fetch = (u, o) => { if (new URL(String(u), location.href).pathname === '/api/system/cli-check') return Promise.resolve(new Response(JSON.stringify({ found: false, status: 'missing' }), { status: 200, headers: { 'Content-Type': 'application/json' } })); return orig(u, o); }; return true; })()`);
    original = await server();
    const keep = k => original[k] || '';
    const exe1 = cliFixture(fixtures, 'claude'), exe2 = cliFixture(fixtures, 'codex'); // programs that answer --version: a CLI path is checked on save (task #24752)

    // 1. A path another client saved after this page loaded shows when the dialog opens.
    assert.equal(await otherClientPut({ cli_path_claude: exe1 }), 200);
    await openDialog();
    for (let i = 0; i < 60 && await value(CLAUDE) !== exe1; i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(await value(CLAUDE), exe1, 'the dialog shows the settings as the server has them now');

    // 2. A path another client saves while the dialog is open survives a Save of an unrelated field.
    assert.equal(await otherClientPut({ cli_path_codex: exe2, cli_path_claude: exe2 }), 200); // codex new, claude changed again
    await saveField(WDIR, '/tmp/coral-stale-save-test');
    let s = await server();
    assert.equal(s.default_working_dir, '/tmp/coral-stale-save-test', 'the field the person changed is saved');
    assert.equal(s.cli_path_codex, exe2, 'a path another client saved meanwhile is not overwritten');
    assert.equal(s.cli_path_claude, exe2, 'a path the dialog showed (and did not touch) is not written back over the newer one');

    // 3. A path changed in the dialog still saves.
    await openDialog();
    for (let i = 0; i < 60 && await value(CLAUDE) !== exe2; i++) await new Promise(r => setTimeout(r, 50));
    await saveField(CLAUDE, exe1);
    s = await server();
    assert.equal(s.cli_path_claude, exe1, 'a changed path is saved');
    assert.equal(s.cli_path_codex, exe2, 'and the one beside it is as it was');

    // 4. A field cleared on purpose is cleared.
    await openDialog();
    for (let i = 0; i < 60 && await value(CODEX) !== exe2; i++) await new Promise(r => setTimeout(r, 50));
    await saveField(CODEX, '');
    s = await server();
    assert.equal(s.cli_path_codex || '', '', 'a path cleared on purpose is cleared');
    assert.equal(s.cli_path_claude, exe1, 'and the other is untouched');
    // 5. Row status says Saved on a real change; blurring an unchanged field sends nothing.
    assert.equal(await ev(`document.getElementById(${JSON.stringify(CODEX)}).closest('.sv-row').querySelector('.settings-save-status').textContent`), 'Saved', 'a save of a change announces Saved on the row');
    await openDialog();
    for (let i = 0; i < 60 && await value(CLAUDE) !== exe1; i++) await new Promise(r => setTimeout(r, 50));
    const unchangedPuts = await ev(`(async()=>{let n=0;const orig=window.fetch;window.fetch=(u,o={})=>{if(String(u).endsWith('/api/settings')&&o.method==='PUT')n++;return orig(u,o);};try{const e=document.getElementById(${JSON.stringify(CLAUDE)});e.focus();e.dispatchEvent(new Event('focusout',{bubbles:true}));await new Promise(r=>setTimeout(r,100));return n;}finally{window.fetch=orig;}})()`);
    assert.equal(unchangedPuts, 0, 'blurring an unchanged field sends no PUT');
    console.log('PASS settings dialog opens fresh and saves only what changed');
  } finally {
    require('./helpers/cli_fixture').removeFixtureDir(fixtures);
    // Back to the shard's own values.
    try {
      await ev(`fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify({
        cli_path_claude: original.cli_path_claude || '', cli_path_codex: original.cli_path_codex || '', default_working_dir: original.default_working_dir || '' })})}).then(r=>r.status)`);
    } catch { /* the page is gone: nothing to restore through it */ }
    await guard.restore().catch(e => console.error('settings restore: ' + (e && e.message)));
    await client.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
