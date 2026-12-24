// A Save made before the Settings dialog has filled its fields must not clear the CLI paths (v1.4.80 gate: a suite opened
// the dialog without waiting for it and saved at once, and the program Coral runs for an agent type was cleared for the
// rest of the run). The CLI path fields are filled late in opening (after two requests); until then they are empty, and an
// empty field the person never touched is not a change. A field the person types into is still sent.
// The shard's own CLI paths are put back at the end.
// Two programs that exist: Coral refuses a CLI path that is not an executable file.
const { cliFixture, cliFixtureDir } = require('./helpers/cli_fixture');
const FIXTURES = cliFixtureDir(), EXE1 = cliFixture(FIXTURES, 'claude'), EXE2 = cliFixture(FIXTURES, 'codex'); // programs that answer --version: a CLI path is checked on save (task #24752)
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
  const put = body => ev(`fetch('/api/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(r=>r.status)`);
  const server = () => ev(`fetch('/api/settings').then(r=>r.json()).then(d=>d.settings)`);
  let original = {};
  const guard = await require('./helpers/settings_guard').guardSettings(); // the settings this suite changes are put back in its finally (#4849)
  try {
    await Page.enable(); await Page.navigate({ url: BASE }); await Page.loadEventFired();
    await ev(`new Promise(r=>{const t=setInterval(()=>{if(window.__coralStatic||document.readyState==='complete'){clearInterval(t);r(true)}},50)})`);
    // Clearing cli_path_codex triggers recheckProviderCard('codex') -> /api/system/cli-check, which on an empty path would probe PATH codex and trip #4354.
    await ev(`(() => { const orig = window.fetch; window.fetch = (u, o) => { if (new URL(String(u), location.href).pathname === '/api/system/cli-check') return Promise.resolve(new Response(JSON.stringify({ found: false, status: 'missing' }), { status: 200, headers: { 'Content-Type': 'application/json' } })); return orig(u, o); }; return true; })()`);
    original = await server();
    // This page knows the paths: they are in the settings it loaded.
    assert.equal(await put({ cli_path_claude: EXE1, cli_path_codex: EXE2 }), 200);
    await ev(`import(${MOD}+'settings_core.js').then(m=>m.loadSettings()).then(()=>true)`);

    // Open the dialog and save another row in the same breath, before the CLI path fields have filled.
    const filled = await ev(`(async () => {
      const m = await import(${MOD}+'modals.js');
      const { saveSettingsRow } = await import(${MOD}+'settings_save.js');
      m.showSettingsModal();                       // not awaited
      const before = document.getElementById('settings-cli-path-claude').value;
      const box = document.getElementById('settings-fit-pane-width');
      box.checked = !box.checked;
      await saveSettingsRow({ fit_pane_width: box.checked });
      return before;
    })()`);
    assert.equal(filled, '', 'the CLI path field is not filled yet when the Save is made');
    const s = await server();
    assert.equal(s.cli_path_claude, EXE1, 'a Save before the fields are filled leaves the CLI paths alone');
    assert.equal(s.cli_path_codex, EXE2);

    // A path cleared on purpose (after the dialog filled it) is cleared via row autosave, leaving others untouched.
    await ev(`import(${MOD}+'modals.js').then(m=>m.showSettingsModal()).then(()=>true)`);
    await ev(`new Promise(r=>{const t=setInterval(()=>{if(document.getElementById('settings-cli-path-claude').value===${JSON.stringify(EXE1)}){clearInterval(t);r(true)}},50)})`);
    await ev(`(async()=>{const e=document.getElementById('settings-cli-path-codex');e.focus();e.value='';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('focusout',{bubbles:true}));for(let i=0;i<200&&(e.dataset.saving==='1'||e.closest('.sv-row')?.querySelector('.settings-save-status')?.textContent!=='Saved');i++)await new Promise(r=>setTimeout(r,20));return true;})()`);
    const s2 = await server();
    assert.equal(s2.cli_path_codex || '', '', 'a path cleared on purpose is cleared');
    assert.equal(s2.cli_path_claude, EXE1, 'and the other is untouched');
    console.log('PASS a Save before the dialog is filled does not clear the CLI paths');
  } finally {
    require('./helpers/cli_fixture').removeFixtureDir(FIXTURES);
    try {
      const back = {};
      for (const k of ['cli_path_claude', 'cli_path_codex']) back[k] = original[k] || '';
      await put(back);
    } catch { /* the page is gone */ }
    await guard.restore().catch(e => console.error('settings restore: ' + (e && e.message)));
    await client.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
