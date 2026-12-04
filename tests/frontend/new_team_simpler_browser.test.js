// New team, the simpler wizard (task #24302, the Operator's approved mock v6 section 5): step names without numbers, no Trust toggle, Run settings closed with its values on one line, two choices for where the team works with
// its recent folders by name, the setup check only when something needs the person, no goal needed to launch, an Advanced divider in Launch options with Skills under it. 1280 and 390 px; the shots go to CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { install: installNT, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const { existing: recentsExist } = require('./helpers/recent_dirs');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const shotDir = process.env.CORAL_SCREENSHOT_DIR;
    const shot = async name => { if (!shotDir) return; fs.mkdirSync(shotDir, { recursive: true }); await Page.bringToFront(); await settle(300); const { data } = await Page.captureScreenshot({ format: 'png', fromSurface: true, captureBeyondViewport: false }); fs.writeFileSync(path.join(shotDir, name + '.png'), Buffer.from(data, 'base64')); };
    const dlg = `document.querySelector('#launch-step-team')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: width === 390 ? 844 : 800, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await recentsExist(ev); await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/harbor-web', '/work/notes'])); true`);
            await ev(`(() => { window.__launches = []; const real = window.fetch; const json = (b, st = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: st, headers: { 'content-type': 'application/json' } }));
                window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href), m = o.method || 'GET';
                    if (p.pathname === '/api/sessions/launch-team' && m === 'POST') { window.__launches.push(JSON.parse(o.body)); return json({ agents: [{ name: 'Orchestrator', session_id: 's1' }] }); }
                    if (p.pathname === '/api/filesystem/list' && (p.searchParams.get('path') || '').startsWith('/work/')) return json({ path: p.searchParams.get('path'), entries: [] });
                    if (p.pathname === '/api/filesystem/is-git') return json({ is_git: false });
                    if (p.pathname === '/api/filesystem/trust-probe') return json({ checked: true, files: { '.claude/settings.json': false, '.claude/settings.local.json': false, '.mcp.json': (p.searchParams.get('path') || '').endsWith('/notes'), '.codex/config.toml': false } });
                    return real(u, o); }; return true; })()`);
            await openNewTeam(ev, waitFor);
            await settle(600);
            const at = `${width} px: `;
            const txt = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
            // point 1: the steps have no numbers, the finished ones a tick
            assert.equal(await txt('#team-step-nav'), 'Name & folder›Members›Launch options', at + 'the step names, no numbers');
            // point 2: no Trust switch, one plain line
            assert.equal(await ev(`!!document.getElementById('launch-team-trust')`), false, at + 'no Trust switch');
            // point 4 and 11: no "Choose a starting team" heading; one help line per field
            assert.ok(!/Choose a starting team/.test(await ev(`document.getElementById('launch-modal').textContent`)), at + 'no "Choose a starting team" heading');
            // point 6: two choices, a new folder is the default
            assert.deepEqual(await ev(`[...document.querySelectorAll('#team-where .team-where-title')].map(e => e.textContent)`), ['A new folder', 'A project I already have'], at + 'the two choices');
            assert.equal(await ev(`document.querySelector('#team-where input[value=new]').checked`), true, at + 'a new folder is the default');
            assert.equal(await ev(`document.getElementById('team-where-existing').hidden`), true, at + 'recent folders and Browse wait under the second choice');
            await ev(`(() => { const n = document.getElementById('team-board-name'); n.value = 'harbor-web'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await settle(300);
            await shot(`step1-${width}`);
            await ev(`document.querySelector('#team-where input[value=existing]').click(); true`); await settle(400);
            // point 5: recent folders by name with the path under it; no branch or state words
            const recents = await ev(`[...document.querySelectorAll('#launch-team-dir-recents button')].map(b => [b.querySelector('.team-where-recent-name').textContent, b.querySelector('.team-where-recent-path').textContent])`);
            assert.deepEqual(recents, [['harbor-web', '/work/harbor-web'], ['notes', '/work/notes']], at + 'recent folders by name, path under: ' + JSON.stringify(recents));
            assert.ok(!/detached|changed|behind/.test(await ev(`document.getElementById('team-where').textContent`)), at + 'no detached, N changed or N behind');
            // point 7: no setup check when nothing needs the person
            assert.equal(await ev(`(() => { const w = document.querySelector('[data-launch-where="team"]'); return !!w && !w.hidden && w.getClientRects().length > 0; })()`), false, at + 'no setup check shown: ' + await ev(`(document.querySelector('[data-launch-where="team"]') || {}).textContent`));
            await ev(`document.querySelector('#launch-team-dir-recents button').click(); true`); await settle(500);
            assert.equal(await ev(`document.getElementById('launch-team-dir').value`), '/work/harbor-web');
            assert.match(await txt('#launch-team-trust-line'), /^Agents can run commands and change files in this folder\./, at + 'the plain line says what agents can do there');
            await shot(`step1-project-${width}`);
            // task #24327 (UI/UX SHOULDs): the recent folders are a plain list (no boxes), and the new folder's row does not leave a blank gap above the project row
            assert.equal(await ev(`getComputedStyle(document.querySelector('.team-where-recent')).borderTopWidth`), '0px', at + 'recent folders are a plain list, not boxed cards');
            const gap = await ev(`(() => { const a = document.querySelector('#team-where input[value=new]').closest('label').getBoundingClientRect(), b = document.querySelector('#team-where input[value=existing]').closest('label').getBoundingClientRect(); return Math.round(b.top - a.bottom); })()`);
            assert.ok(gap <= 14, at + 'no blank gap between the two choices when a project is picked: ' + gap + ' px');
            await ev(`document.documentElement.setAttribute('data-theme', 'light'); true`); await settle(300); await shot(`step1-project-light-${width}`); await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
            await ev(`document.querySelectorAll('#launch-team-dir-recents button')[1].click(); true`);
            await waitFor(`/Each agent will ask before it uses this folder's own settings and tools/.test(document.getElementById('launch-team-trust-line').textContent)`, at + 'a folder with its own tools says each agent asks');
            await shot(`step1-ask-${width}`);
            await ev(`document.getElementById('btn-browse-team').click(); true`); await settle(700); await shot(`step1-browse-${width}`);
            await ev(`document.getElementById('btn-browse-team').click(); true`); await settle(300);
            await ev(`document.querySelector('#launch-team-dir-recents button').click(); true`); await waitFor(`!/Each agent will ask/.test(document.getElementById('launch-team-trust-line').textContent) && document.getElementById('launch-team-dir').value === '/work/harbor-web'`, at + 'back on the clean folder'); await settle(500);
            await ev(`document.getElementById('launch-team-next').click(); true`); await settle(800); await waitFor(`document.getElementById('launch-step-team').dataset.stage === 'members'`, at + 'Next goes to members', 8000); await settle(500);
            // point 3: Run settings is a closed expander with its current values on one line
            const runs = await ev(`(() => { const d = document.getElementById('team-runs-panel'); return { tag: d.tagName, open: d.open, values: document.getElementById('team-runs-values').textContent.trim() }; })()`);
            assert.match(runs.values, /agents work without asking/, at + 'Run settings says what the mode means, not Auto: ' + runs.values); assert.ok(!/\bAuto\b/.test(runs.values), at + 'no bare Auto'); const counted = await ev(`(() => { const c = document.getElementById('team-agents-count'), l = c.closest('.sv-row').querySelector(':scope > .sr-only'); return { count: c.textContent, hidden: !!l }; })()`); assert.deepEqual(counted, { count: '3 members', hidden: true }, at + 'Members: one line, the number in front: ' + JSON.stringify(counted));
            assert.ok(runs.tag === 'DETAILS' && runs.open === false && /·/.test(runs.values), at + 'Run settings is closed with its values on one line: ' + JSON.stringify(runs));
            await settle(600); await shot(`step2-${width}`);
            await ev(`document.getElementById('launch-team-next').click(); true`); await settle(800); await waitFor(`document.getElementById('launch-step-team').dataset.stage === 'start'`, at + 'Next goes to start', 8000); await settle(500);
            // points 8-12: Launch is on with no goal; no goal switch, no Additional instructions, no Teach link; Advanced divider with Skills below Start
            const s3 = await ev(`(() => ({ go: document.getElementById('launch-team-go').disabled, goal: document.getElementById('team-goal').value, teach: /Teach me Coral/.test(document.getElementById('launch-modal').textContent), save: /Also save this as the team/.test(document.getElementById('launch-modal').textContent), extra: /Additional instructions/.test(document.getElementById('launch-modal').textContent),
                tabs: [...document.querySelectorAll('#team-start-host .settings-tab, #team-start-host .team-advanced-divider')].map(e => e.classList.contains('team-advanced-divider') ? '--' + e.textContent : e.getAttribute('aria-label')) }))()`);
            assert.equal(s3.go, false, at + 'Launch team is on with an empty box'); assert.equal(s3.goal, '');
            assert.ok(!s3.teach && !s3.save && !s3.extra, at + 'no Teach link, goal switch or Additional instructions: ' + JSON.stringify(s3));
            assert.deepEqual(s3.tabs, ['Start', '--Advanced', 'Workflow', 'Health check', 'Messaging', 'Skills'], at + 'Start, then the Advanced divider with the rest under it');
            await settle(600); await shot(`step3-${width}`);
            await ev(`document.getElementById('launch-team-go').click(); true`);
            await waitFor(`window.__launches.length === 1`, at + 'the launch request', 8000);
            const q = await ev(`window.__launches[0]`);
            assert.equal(q.trust_folder, true, at + 'a folder the person picked is trusted by that choice'); assert.equal(q.create_dir, undefined);
            const lead = q.agents.find(a => /orchestrator/i.test(a.name));
            assert.ok(lead && /Hi, I'm the Orchestrator of your team/.test(lead.prompt), at + 'with no first task the Orchestrator is told to introduce itself');
            await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`);
        }
    } finally { await client.close(); }
    console.log('new_team_simpler_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
