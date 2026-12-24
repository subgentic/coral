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

  const resetPrivacy = () => ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telemetry_consent: 'yes', remote_access_enabled: false }) }).then(r => r.ok)`);
  const guard = await require('./helpers/settings_guard').guardSettings(); // the settings this suite changes are put back in its finally (#4849)
  try {
    await Page.enable();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/team_grouping').SOURCE }); // the Team view: the list is grouped by status unless chosen (#21466)
    await Page.navigate({ url: BASE });
    await Page.loadEventFired();
    // This suite saves telemetry off; a server reused across runs (a --stress shard) would start the next run from
    // that. Start from a yes to usage statistics (task #25263: off until a yes) and remote access off, then reload so the page reads them (#3118).
    assert.ok(await resetPrivacy(), 'privacy settings reset to the defaults');
    await Page.reload(); await Page.loadEventFired();

    // 1. Accessibility and element presence verification on real rendered template
    const elementsExist = await ev(`(async () => {
      await window.__coral.buildAllLazy(); // the Settings dialog is built on first open (#4500)
      const tel = document.getElementById('settings-telemetry-enabled');
      const rem = document.getElementById('settings-remote-access-enabled');
      const status = document.getElementById('settings-remote-access-status');
      const described = el => (el?.getAttribute('aria-describedby') || '').split(' ').filter(Boolean).filter(id => document.getElementById(id)); // the ids that name an element (a note that is not drawn names none)
      const telDesc = described(tel), remDesc = described(rem);
      return {
        telemetryFound: !!tel,
        remoteFound: !!rem,
        statusFound: !!status,
        helpFound: telDesc.length > 0 && /Anonymous product events/.test(document.getElementById(telDesc[0]).textContent), // the usage analytics sentence is the control's own description (settings_view: the sentence, #8219)
        telemetryDescribed: telDesc.length,
        remoteSentence: remDesc.length ? document.getElementById(remDesc[0]).textContent.trim() : '',
        remoteAria: remDesc.slice(1).join(' '),
        statusRole: status?.getAttribute('role'),
      };
    })()`);

    assert.equal(elementsExist.telemetryFound, true, 'telemetry checkbox must exist');
    assert.equal(elementsExist.remoteFound, true, 'remote access checkbox must exist');
    assert.equal(elementsExist.statusFound, true, 'remote access status element must exist');
    assert.equal(elementsExist.helpFound, true, 'telemetry help element must exist');
    assert.equal(elementsExist.telemetryDescribed, 1, 'telemetry is described by one element: its sentence');
    assert.match(elementsExist.remoteSentence, /Remote control of agents and files; unencrypted unless TLS is on/, 'remote access is described by its sentence first (settings_view, #8219)');
    assert.equal(elementsExist.remoteAria, 'settings-remote-access-status net-remote-note', 'then the state, then what a pending change does (#6619)');
    assert.equal(elementsExist.statusRole, 'status', 'status role="status"');

    // 2. Open Settings modal and verify state loading against real server API
    await ev(`(async () => {
      const modals = await import((window.__coralStatic||'/static/')+'modals.js');
      await modals.showSettingsModal();
    })()`);

    const initialModalState = await ev(`(() => {
      const tel = document.getElementById('settings-telemetry-enabled');
      const rem = document.getElementById('settings-remote-access-enabled');
      const status = document.getElementById('settings-remote-access-status');
      return {
        telemetryChecked: tel.checked,
        remoteChecked: rem.checked,
        statusText: status.textContent,
        statusState: status.dataset.state,
      };
    })()`);

    assert.equal(initialModalState.telemetryChecked, true, 'after a yes the switch is on');
    // Remote access is opt-in: it defaults to off, so a loopback server is already running as saved.
    assert.equal(initialModalState.remoteChecked, false, 'remote access defaults to unchecked (explicit opt-in)');
    assert.doesNotMatch(initialModalState.statusText, /restart required/i, 'nothing to restart when saved and running are both local-only');

    // 3. Save telemetry disabled via row autosave (remote access is already false)
    await ev(`(async () => {
      const tel = document.getElementById('settings-telemetry-enabled');
      tel.focus();
      tel.checked = false;
      tel.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 200 && tel.dataset.saving === '1'; i++) await new Promise(r => setTimeout(r, 10));
      for (let i = 0; i < 200 && tel.closest('.sv-row').querySelector('.settings-save-status')?.textContent !== 'Saved'; i++) await new Promise(r => setTimeout(r, 10));
    })()`);

    // Verify status text updated after save
    const afterSaveState = await ev(`(() => {
      const status = document.getElementById('settings-remote-access-status');
      return {
        statusText: status.textContent,
        statusState: status.dataset.state,
      };
    })()`);

    // The proxy warning (#21527) is sticky for the whole server process: an earlier suite in this shard's server that sent a proxied request (a forwarding header or a public Host)
    // leaves "A proxy was seen in front of Coral since Coral started" on the line, whatever this suite does. It is a separate signal, so it is cut off (the line puts it last, after
    // the access text, marked data-proxy) and the rest must be empty: the test no longer depends on which suites ran before it (#21909).
    const proxyAt = afterSaveState.statusText.indexOf('A proxy was seen in front of Coral');
    const accessText = (proxyAt >= 0 ? afterSaveState.statusText.slice(0, proxyAt) : afterSaveState.statusText).trim();
    assert.equal(accessText, '', 'status is empty once it is local only (the switch says it), apart from the sticky proxy warning');
    assert.equal(afterSaveState.statusState, 'current');

    // 4. Verify backend persistence via direct fetch
    const backendPrivacy = await ev(`(async () => {
      const resp = await fetch('/api/system/privacy');
      return await resp.json();
    })()`);

    assert.equal(backendPrivacy.telemetry_enabled, false, 'backend telemetry is off after the switch was turned off');
    assert.equal(backendPrivacy.telemetry_consent, 'no', 'the switch turned off saves the answer no (task #25263)');
    assert.equal(backendPrivacy.remote_access_enabled, false, 'backend remote_access_enabled saved as false');
    assert.equal(backendPrivacy.remote_access_restart_required, false, 'restart not required because both saved and running are local-only');

    // 5. Test failure feedback: simulated save error keeps modal open and rolls back the row
    await ev(`(() => {
      document.getElementById('settings-modal').style.display = 'flex';
      const origFetch = window.fetch;
      window.fetch = async (url, opts = {}) => {
        if (String(url).endsWith('/api/settings') && opts.method === 'PUT') {
          return new Response('{"error":"simulated failure"}', { status: 500 });
        }
        return origFetch(url, opts);
      };
    })()`);

    await ev(`(async () => {
      const tel = document.getElementById('settings-telemetry-enabled');
      tel.focus();
      tel.checked = true;
      tel.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 200 && !(tel.closest('.sv-row').querySelector('.settings-save-status')?.textContent || '').includes('Not saved'); i++) await new Promise(r => setTimeout(r, 10));
    })()`);

    const modalDisplayAfterError = await ev(`document.getElementById('settings-modal').style.display`);
    assert.equal(modalDisplayAfterError, 'flex', 'settings modal must remain open when save fails');
    assert.equal(await ev(`document.getElementById('settings-telemetry-enabled').checked`), false, 'failed row save rolls back');

    console.log('PASS end-to-end privacy UI verification on live dashboard DOM');
  } finally {
    await resetPrivacy().catch(() => {});
    await guard.restore().catch(e => console.error('settings restore: ' + (e && e.message)));
    await client.close();
  }
})().catch(error => {
    console.error(error);
    process.exit(1);
});
