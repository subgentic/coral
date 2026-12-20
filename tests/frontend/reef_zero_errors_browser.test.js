// #28407: opening /reef (cold load or in-app via jump palette, 1280px and 390px,
// with or without a team) must not execute app.js inside the Reef iframe, must
// produce zero uncaught page errors / console errors, and must not request
// /api/board//reef (404) when no team is selected.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
  const { client, Page, Emulation, ev, waitFor } = await connect();
  const { Runtime, Network } = client;
  const pageErrors = [];
  const consoleErrors = [];
  const badResponses = [];
  const reefAppRequests = [];

  Runtime.exceptionThrown((e) => {
    const d = e.exceptionDetails || {};
    const msg = String((d.exception && d.exception.description) || d.text || '').split('\n')[0];
    pageErrors.push(`${msg} (${d.url || 'unknown'}:${d.lineNumber ?? ''})`);
  });
  Runtime.consoleAPICalled((e) => {
    if (e.type === 'error') {
      const msg = (e.args || [])
        .map((a) => String(a.value !== undefined ? a.value : a.description || ''))
        .join(' ');
      consoleErrors.push(msg);
    }
  });
  Network.requestWillBeSent((e) => {
    const u = e.request?.url || '';
    const ref = e.request?.headers?.Referer || '';
    if (ref.includes('/reef/') && /\/app\.js(\?|$)/.test(u)) reefAppRequests.push(u);
  });
  Network.responseReceived((e) => {
    const status = e.response?.status || 0;
    const url = e.response?.url || '';
    if (status >= 400 && !url.includes('/api/system/update')) {
      badResponses.push(`${status} ${url}`);
    }
  });

  const D = "(document.querySelector('#reef-view iframe')?.contentDocument)";
  const W = "(document.querySelector('#reef-view iframe')?.contentWindow)";
  const teamName = 'reef-clean-team-' + process.pid;
  let teamCreated = false;

  const resetLogs = () => {
    pageErrors.length = 0;
    consoleErrors.length = 0;
    badResponses.length = 0;
    reefAppRequests.length = 0;
  };

  const assertClean = (label) => {
    assert.deepEqual(pageErrors, [], `${label}: unexpected uncaught page errors`);
    assert.deepEqual(consoleErrors, [], `${label}: unexpected console errors`);
    assert.deepEqual(badResponses, [], `${label}: unexpected HTTP >= 400 responses`);
    assert.deepEqual(reefAppRequests, [], `${label}: Reef iframe must not load app.js`);
  };

  try {
    await Page.enable();
    // In a multi-suite shard, prior suites may leave teams on the shared server.
    // Force an empty /api/board/projects response only during Part 1 while
    // leaving all /api/board//reef requests unintercepted so any 404 is caught.
    await Page.addScriptToEvaluateOnNewDocument({
      source: `(() => {
        if (!location.pathname.includes('/reef/')) return;
        try { if (window.top.name !== 'reef-empty-projects') return; } catch { return; }
        const real = window.fetch;
        window.fetch = (u, o) => {
          const p = new URL(String(u), location.href).pathname;
          if (p === '/api/board/projects') {
            return Promise.resolve(new Response('[]', { headers: { 'Content-Type': 'application/json' } }));
          }
          return real(u, o);
        };
      })();`,
    });

    // 1. Cold load /reef with NO teams (1280 and 390): zero errors, zero /api/board//reef 404
    await Page.navigate({ url: BASE + '/' });
    await Page.loadEventFired();
    await ev(`window.name = 'reef-empty-projects'; true`);

    for (const width of [1280, 390]) {
      resetLogs();
      await Emulation.setDeviceMetricsOverride({
        width,
        height: width === 390 ? 844 : 800,
        deviceScaleFactor: 1,
        mobile: width === 390,
      });
      await Page.navigate({ url: BASE + '/reef' });
      await Page.loadEventFired();
      await coralReady(ev, 'startup', 'liveList', 'settings');
      await waitFor(
        `${D}?.getElementById('reef-status')?.textContent === 'No teams on this computer.'`,
        `${width} cold /reef (no teams): status shown`,
        8000,
      );
      // Trigger poll (via visibilitychange) and mode/window actions while no team exists:
      // must never issue GET /api/board//reef.
      await ev(`(() => {
        const d = ${D};
        d.dispatchEvent(new Event('visibilitychange'));
        d.getElementById('mReplay')?.click();
        d.getElementById('mLive')?.click();
        const win = d.getElementById('reef-window');
        if (win) { win.value = 'today'; win.dispatchEvent(new Event('change')); }
        return true;
      })()`);
      await waitFor(
        `${D}?.getElementById('reef-status')?.textContent === 'No teams on this computer.'`,
        `${width} cold /reef (no teams): status stays intact after actions`,
        5000,
      );
      const framePath = await ev(`${W}?.location?.pathname || ''`);
      assert.equal(
        framePath.startsWith('/static/bb/'),
        false,
        `${width}: Reef iframe must not load from bundled /static/bb/ (${framePath})`,
      );
      assertClean(`${width} cold /reef (no teams)`);
      console.log(`PASS ${width} cold /reef (no teams): 0 errors, 0 404s`);
    }

    // 2. Create a real team on the server so /api/board/projects & /api/board/<team>/reef* respond 200
    await ev(`window.name = ''; true`);
    await ev(`fetch('/api/board/${teamName}/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscriber_id: 'Orchestrator', job_title: 'Orchestrator' }),
    }).then(r => { if (!r.ok) throw new Error('subscribe failed: ' + r.status); return true; })`);
    teamCreated = true;

    const selectCleanTeamAndWait = async (label) => {
      await waitFor(
        `[...(${D}?.getElementById('reef-team')?.options || [])].some(o => o.value === ${JSON.stringify(teamName)})`,
        `${label}: team option loaded`,
        8000,
      );
      await ev(`(() => {
        const sel = ${D}.getElementById('reef-team');
        if (sel.value !== ${JSON.stringify(teamName)}) {
          sel.value = ${JSON.stringify(teamName)};
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return true;
      })()`);
      await waitFor(
        `!!${D}?.querySelector('[data-agent-name="Orchestrator"]')`,
        `${label}: creature rendered`,
        8000,
      );
    };

    // 3. In-app navigation via jump palette (1280 and 390) WITH a team
    for (const width of [1280, 390]) {
      resetLogs();
      await Emulation.setDeviceMetricsOverride({
        width,
        height: width === 390 ? 844 : 800,
        deviceScaleFactor: 1,
        mobile: width === 390,
      });
      await Page.navigate({ url: BASE + '/' });
      await Page.loadEventFired();
      await coralReady(ev, 'startup', 'liveList', 'settings');
      await ev(
        `import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => m.openJumpTo('commands')); true`,
      );
      await waitFor(`!!document.getElementById('jump-input')`, `${width}: jump palette open`, 5000);
      await ev(
        `(() => { const i = document.getElementById('jump-input'); i.value = 'reef'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`,
      );
      await waitFor(
        `[...document.querySelectorAll('#jump-list li')].some(e => e.textContent === 'Reef')`,
        `${width}: Reef command listed`,
        5000,
      );
      await ev(
        `[...document.querySelectorAll('#jump-list li')].find(e => e.textContent === 'Reef').click(); true`,
      );
      await selectCleanTeamAndWait(`${width} jump->Reef (with team)`);
      const framePath = await ev(`${W}?.location?.pathname || ''`);
      assert.equal(
        framePath.startsWith('/static/bb/'),
        false,
        `${width} jump->Reef: iframe must not load from /static/bb/ (${framePath})`,
      );
      assertClean(`${width} jump->Reef (with team)`);
      console.log(`PASS ${width} jump->Reef (with team): 0 errors, 0 404s`);
    }

    // 4. Cold load /reef with team + verify /, /agents, /inbox/goals, /inbox/needs stay clean
    for (const route of ['/reef', '/', '/agents', '/inbox/goals', '/inbox/needs']) {
      resetLogs();
      await Emulation.setDeviceMetricsOverride({
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await Page.navigate({ url: BASE + route });
      await Page.loadEventFired();
      await coralReady(ev, 'startup', 'liveList', 'settings');
      if (route === '/reef') {
        await selectCleanTeamAndWait(`cold ${route} (with team)`);
      }
      assertClean(`cold ${route}`);
      console.log(`PASS cold ${route}: 0 errors, 0 404s`);
    }
  } finally {
    if (teamCreated) {
      await ev(`fetch('/api/board/${teamName}', { method: 'DELETE' }).catch(() => null)`).catch(() => {});
    }
    await ev(`window.name = ''`).catch(() => {});
    await client.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
