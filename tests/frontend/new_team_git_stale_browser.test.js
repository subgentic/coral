// New team step 1: the worktree option follows the folder that is typed NOW (task #24455, the set-order red of new_team_steps): the server's answer for an earlier folder can arrive after the answer for
// the one typed since, and must not turn the option on (or off) for it. The first folder's answer (a git repo) is held back 900 ms; the second folder (not a repo) answers at once. 1280 px, stubbed is-git.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, T, N, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        await ev(`window.__isGit = []; const real = window.fetch; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href); if (p.pathname === '/api/filesystem/is-git') { const path = p.searchParams.get('path'); window.__isGit.push(path); if (/late-fail/.test(path)) return new Promise((res, rej) => setTimeout(() => rej(new TypeError('network down')), 900)); const slow = /slow-repo/.test(path); const r = new Response(JSON.stringify({ is_git: slow || /fast-repo/.test(path), branch: 'main' }), { status: 200, headers: { 'content-type': 'application/json' } }); return slow ? new Promise(res => setTimeout(() => res(r), 900)) : Promise.resolve(r); } return real(u, o); }; true`); // sleep-ok: the held-back answer is the thing under test
        await openNewTeam(ev, waitFor);
        await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.settings = { ...(m.state.settings || {}), launch_in_worktree: 'true' }; return true; })`);
        await t.type('input', N.folder, '/tmp/slow-repo');
        await waitFor(`window.__isGit.some(p => /slow-repo/.test(p))`, 'the first folder is asked', 4000);
        await t.type('input', N.folder, '/tmp/qa-not-a-repo');
        await waitFor(`window.__isGit.some(p => /qa-not-a-repo/.test(p))`, 'the second folder is asked', 4000);
        await new Promise(r => setTimeout(r, 1500)); // sleep-ok: the held-back answer lands 900 ms after the first ask; there is nothing to wait for when the answer must change nothing
        assert.ok(!(await t.has('input', /worktree/i)), 'the late answer for the first folder did not offer the worktree for the second');
        await t.type('input', N.folder, '/tmp/slow-repo');
        await waitFor(`!!window.__nt.find(window.__nt.dlg(${N.team}), 'input', /worktree/i)`, 'the worktree option for the git folder once its answer arrives', 6000);
        // an older request that FAILS late must not hide the option of the repo typed since
        await t.type('input', N.folder, '/tmp/late-fail');
        await waitFor(`window.__isGit.some(p => /late-fail/.test(p))`, 'the failing folder is asked', 4000);
        await t.type('input', N.folder, '/tmp/fast-repo');
        await waitFor(`!!window.__nt.find(window.__nt.dlg(${N.team}), 'input', /worktree/i)`, 'the worktree option for the repo typed after', 4000);
        await new Promise(r => setTimeout(r, 1500)); // sleep-ok: the held-back failure lands 900 ms after its ask; there is nothing to wait for when it must change nothing
        assert.ok(await t.has('input', /worktree/i), 'the late failure of the earlier folder did not hide the worktree option of the repo typed since');
        console.log('PASS New team step 1: an older folder\'s git answer does not change the worktree option of the folder typed since');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
