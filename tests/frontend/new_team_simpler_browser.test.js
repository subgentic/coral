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
    const shot = async name => { // each picture of the dialog in dark and light (task #24358's side-by-side with the mock)
        if (!shotDir) return; fs.mkdirSync(shotDir, { recursive: true }); await Page.bringToFront();
        for (const theme of ['dark', 'light']) {
            await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`); await settle(300);
            const r = await ev(`(() => { const e = document.querySelector('#launch-modal [role=dialog]:not(#dir-browser-team)') || document.getElementById('launch-modal'), b = e.getBoundingClientRect(); return { x: Math.max(0, b.x), y: Math.max(0, b.y), width: Math.min(b.width, innerWidth), height: Math.min(b.height, innerHeight) }; })()`);
            const { data } = await Page.captureScreenshot({ format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { ...r, scale: 1 } }); fs.writeFileSync(path.join(shotDir, `${name}-${theme}.png`), Buffer.from(data, 'base64'));
        }
        await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
    };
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
                    if (p.pathname === '/api/filesystem/list' && ((p.searchParams.get('path') || '').startsWith('/work/') || (window.__projects && (p.searchParams.get('path') || '').startsWith(window.__projects)))) return json({ path: p.searchParams.get('path'), entries: [] });
                    if (p.pathname === '/api/filesystem/list' && (p.searchParams.get('path') || '') === (document.getElementById('launch-team-dir') || {}).dataset?.coralRoot) return json({ path: p.searchParams.get('path'), entries: ['Desktop', 'Documents', 'Downloads', 'Projects', 'src'] });
                    if (p.pathname === '/api/filesystem/is-git') return json({ is_git: false });
                    if (p.pathname === '/api/filesystem/trust-probe') return json({ checked: true, files: { '.claude/settings.json': false, '.claude/settings.local.json': false, '.mcp.json': false, '.codex/config.toml': false } });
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
            // task #24358 (mock v4): one question, the folder Coral makes as a path with Browse beside it, nothing else to pick
            assert.equal(await ev(`document.querySelector('#team-where legend').textContent`), 'Where does this team work?', at + 'the one question');
            assert.equal(await ev(`document.querySelectorAll('#team-where input[type=radio]').length`), 0, at + 'no radio choices');
            assert.equal(await ev(`(() => { const b = document.getElementById('btn-browse-team'); return b.getClientRects().length > 0 && b.closest('.team-where-field') === document.getElementById('team-where-path').closest('.team-where-field'); })()`), true, at + 'Browse is on the path row');
            assert.equal(await txt('#team-where-hint'), 'The team gets a new folder here.', at + 'the unnamed folder hint');
            await ev(`(() => { const n = document.getElementById('team-board-name'); n.value = 'harbor-web'; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await settle(300);
            const box = () => ev(`(() => { const c = document.querySelector('#launch-modal .modal-content').getBoundingClientRect(); return [Math.round(c.width), Math.round(c.height)]; })()`);
            await settle(500);
            assert.deepEqual(await box(), width === 1280 ? [680, 540] : [390, await ev('innerHeight')], at + "step 1 is the Operator's size (680 x 540 at 1280, full screen at 390 like the other steps, task #26287)");
            await shot(`step1-${width}`);
            // macOS and Linux say ~ for the home folder; Windows shows the path as the field holds it (tildeFolder, #11865)
            const root = await ev(`document.getElementById('launch-team-dir').dataset.coralRoot`), where = root.includes('\\') ? root.replace(/[\\/]+$/, '') + '\\Coral\\harbor-web' : '~/Coral/harbor-web';
            assert.equal(await txt('#team-where-path'), where, at + 'the path follows the team name');
            assert.equal(await txt('#team-where-hint'), 'Coral makes this folder and starts git in it.', at + 'the named folder hint');
            const sep = root.includes('\\') ? '\\' : '/', RH = root.replace(/[\\/]+$/, '') + sep + 'Projects' + sep + 'harbor-web', RN = root.replace(/[\\/]+$/, '') + sep + 'Projects' + sep + 'notes';
            await ev(`window.__projects = ${JSON.stringify(root.replace(/[\\/]+$/, '') + sep + 'Projects')}; localStorage.setItem('coral-recent-dirs', JSON.stringify([${JSON.stringify(RH)}, ${JSON.stringify(RN)}])); true`); // recent folders under the home folder, as a person has them (shown as ~/Projects/...)
            // the recent folders are the picker's: by name with the path, the home folder not offered
            await ev(`document.getElementById('btn-browse-team').click(); true`); await settle(500);
            { // Browse straight from the default ~/Coral/<name> (not on disk yet) opens at the home folder: a list of folders, no 'access denied', the home shown as ~
                const st = await ev(`(() => { const p = document.getElementById('dir-browser-team'), r = p.querySelector('.dir-browser-header'); const crumb = p.querySelector('.dir-browser-crumb'), li = [...p.querySelectorAll('.dir-browser-list > li')]; return { list: p.querySelector('.dir-browser-list').textContent, rows: li.length, selected: p.querySelector('.dir-browser-selected code').textContent, crumb: crumb.textContent, closeH: Math.round(p.querySelector('.dir-browser-title .btn-icon').getBoundingClientRect().height), rowH: li.length ? Math.round(li[0].getBoundingClientRect().height) : 0, upH: Math.round(p.querySelector('.dir-browser-upbtn').getBoundingClientRect().height) }; })()`);
                assert.ok(st.rows > 0 && !/access denied/i.test(st.list), at + 'Browse from the default path lists the home folder: ' + JSON.stringify(st));
                if (!root.includes('\\')) assert.ok(st.selected === '~' && st.crumb.trim() === '~', at + 'the home folder is ~ in the bar and in Selected: ' + JSON.stringify(st));
                if (width === 390) assert.ok(st.closeH >= 44 && st.rowH >= 44 && st.upH >= 44, at + 'the phone targets are 44 px: ' + JSON.stringify(st));
            }
            const recents = await ev(`[...document.querySelectorAll('#dir-browser-team .dir-browser-recent')].map(b => [b.querySelector('.dir-name').textContent, b.dataset.dir])`);
            assert.deepEqual(recents, [['harbor-web', RH], ['notes', RN]], at + 'recent folders by name in Browse: ' + JSON.stringify(recents));
            assert.ok(!/detached|changed|behind/.test(await ev(`document.getElementById('team-where').textContent`)), at + 'no detached, N changed or N behind');
            // task #24369: the list is its own window inside the dialog: title, Recent (and Places on a wide screen), the folders, the chosen folder with Cancel and Use this folder
            const w = await ev(`(() => { const p = document.getElementById('dir-browser-team'), d = document.getElementById('launch-modal'), r = p.getBoundingClientRect(), o = d.getBoundingClientRect(), vis = e => !!e && e.getClientRects().length > 0, q = s => p.querySelector(s);
                return { role: p.getAttribute('role'), title: (q('.dir-browser-title b') || {}).textContent, inside: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1, size: [Math.round(r.width), Math.round(r.height)], dlg: (() => { const c = document.querySelector('#launch-modal .modal-content').getBoundingClientRect(); return [Math.round(c.width), Math.round(c.height)]; })(), crumb: vis(q('.dir-browser-crumb')) && q('.dir-browser-crumb').textContent, filterInBar: !!q('.dir-browser-header .dir-browser-search') && vis(q('.dir-browser-header .dir-browser-search')), typedHidden: !vis(q('#team-where-typed-path')), recentInSide: !!q('.dir-browser-side .dir-browser-recents'), places: [...p.querySelectorAll('.dir-browser-place')].filter(vis).map(e => e.textContent), use: vis(q('.dir-browser-foot .dir-browser-use')) && q('.dir-browser-use').getBoundingClientRect().bottom <= o.bottom, cancel: vis(q('.dir-browser-foot .btn')), selected: (q('.dir-browser-selected code') || {}).textContent, }; })()`);
            await shot(`browse-${width}`);
            assert.ok(width === 1280 ? (w.size[0] === 626 && w.size[1] === 486) : (w.size[0] >= 370 && w.size[1] === 576 || w.size[1] > 400), at + "the window is the mock's frame: " + JSON.stringify(w.size));
            assert.ok(w.role === 'dialog' && w.title === 'Choose a folder' && w.inside && w.recentInSide && w.use && w.cancel && w.crumb && w.filterInBar && w.typedHidden, at + 'the Browse window (path bar with the filter beside it, the typed path behind a press on the path): ' + JSON.stringify(w));
            // a Recent row with no data-dir (nothing a person can pick) is skipped by the home-folder filter, not a thrown error, and the real rows stay
            await ev(`window.__errs = []; window.addEventListener('error', e => window.__errs.push(e.message)); const r = document.createElement('div'); r.className = 'dir-browser-recent'; r.textContent = 'no folder'; document.querySelector('#dir-browser-team .dir-browser-recent').parentElement.append(r); true`); await settle(300);
            assert.deepEqual(await ev(`window.__errs`), [], at + 'a Recent row with no data-dir throws nothing');
            assert.ok(await ev(`document.querySelectorAll('#dir-browser-team .dir-browser-recent[data-dir]').length`) >= 1, at + 'the recent folders stay beside it');
            await ev(`document.querySelector('#dir-browser-team .dir-browser-recent:not([data-dir])').remove(); true`);
            if (width === 1280) assert.deepEqual(w.places.slice(0, 1), ['Home'], at + 'Places starts with Home: ' + JSON.stringify(w));
            await shot(`browse-${width}`);
            { // standing in a recent folder under home: ~ > Projects > notes in the bar, ~/Projects/notes in Selected, that Recent row marked
                await ev(`import((window.__coralStatic || '/static/') + 'browser.js').then(m => m.loadBrowserEntries(${JSON.stringify(RN)})).then(() => true)`); await settle(500);
                const cur = await ev(`(() => { const p = document.getElementById('dir-browser-team'); return { crumb: p.querySelector('.dir-browser-crumb').textContent.replace(/\\s+/g, ' ').trim(), sel: p.querySelector('.dir-browser-selected code').textContent, now: [...p.querySelectorAll('.dir-browser-recent.is-current .dir-name')].map(e => e.textContent) }; })()`);
                if (!root.includes('\\')) assert.deepEqual(cur, { crumb: '~›Projects›notes', sel: '~/Projects/notes', now: ['notes'] }, at + 'in a folder under home: ' + JSON.stringify(cur));
                await shot(`browse-notes-${width}`);
                await ev(`import((window.__coralStatic || '/static/') + 'browser.js').then(m => m.loadBrowserEntries(${JSON.stringify(RN.replace(/notes$/, 'deep' + sep + 'nested' + sep + 'folder-name-check'))})).then(() => true)`); await settle(500);
                const deep = await ev(`(() => { const c = document.querySelector('#dir-browser-team .dir-browser-crumb'), b = c.querySelector('b'), r = c.getBoundingClientRect(), q = b.getBoundingClientRect(); return { last: b.textContent, shown: q.right <= r.right + 1 && q.left >= r.left - 1 }; })()`);
                assert.deepEqual(deep, { last: 'folder-name-check', shown: true }, at + 'a deep path keeps its last folder in view: ' + JSON.stringify(deep));
                await ev(`import((window.__coralStatic || '/static/') + 'browser.js').then(m => m.loadBrowserEntries(${JSON.stringify(RN)})).then(() => true)`); await settle(400);
            }
            await ev(`document.querySelector('#dir-browser-team .dir-browser-foot .btn').click(); true`); await settle(300); // Cancel puts the folder back and closes the window
            assert.equal(await ev(`getComputedStyle(document.getElementById('dir-browser-team')).display`), 'none', at + 'Cancel closes the window');
            assert.equal(await ev(`(d => d.dataset.whereMode === 'new' && d.value.endsWith('harbor-web'))(document.getElementById('launch-team-dir'))`), true, at + 'Cancel leaves the folder as it was (the new ~/Coral/<name>)');
            await ev(`document.getElementById('btn-browse-team').click(); true`); await settle(500);
            // the path bar is where a path is typed: pressing it shows the field with the path, Escape puts the bar back and leaves the window open
            await ev(`document.querySelector('#dir-browser-team .dir-browser-crumb').click(); true`); await settle(200);
            assert.equal(await ev(`(() => { const i = document.getElementById('team-where-typed-path'); return i.getClientRects().length > 0 && i.value === document.getElementById('browser-current-path-team').textContent && document.activeElement === i; })()`), true, at + 'pressing the path shows the typed field, with the path, in focus');
            await ev(`document.getElementById('team-where-typed-path').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await settle(200);
            assert.equal(await ev(`getComputedStyle(document.getElementById('dir-browser-team')).display !== 'none' && document.querySelector('#dir-browser-team .dir-browser-crumb').getClientRects().length > 0`), true, at + 'Escape in the typed field puts the path bar back, the window stays');
            // point 7: no setup check when nothing needs the person
            assert.equal(await ev(`(() => { const w = document.querySelector('[data-launch-where="team"]'); return !!w && !w.hidden && w.getClientRects().length > 0; })()`), false, at + 'no setup check shown: ' + await ev(`(document.querySelector('[data-launch-where="team"]') || {}).textContent`));
            await ev(`document.querySelector('#dir-browser-team .dir-browser-recent').click(); true`); await settle(600);
            assert.equal(await ev(`document.getElementById('launch-team-dir').value`), RH);
            assert.equal(await txt('#team-where-hint'), 'The team works in this folder. Use ' + where + ' instead', at + 'the line after a folder is picked: the team works in it, no new folder is made (task #28052), with the way back');
            assert.equal(await ev(`(() => { const l = document.getElementById('launch-team-trust-line'); return !!l && l.getClientRects().length > 0 && l.textContent.trim() !== ''; })()`), false, at + 'no always-on warning line under the folder');
            await shot(`step1-project-${width}`);
            if (shotDir) { // the step 1 to step 2 resize, for the side-by-side: the dialog's rectangle and its title's position every frame, and four pictures while it runs
                await ev(`window.__rs = []; (() => { const t0 = performance.now(), d = document.querySelector('#launch-modal .modal-content'), f = () => { const r = d.getBoundingClientRect(), h = d.querySelector('h2, .launch-wizard-title, [role=heading]'), q = h ? h.getBoundingClientRect() : { left: 0, top: 0 }; window.__rs.push([Math.round(performance.now() - t0), +r.left.toFixed(1), +r.top.toFixed(1), +r.width.toFixed(1), +r.height.toFixed(1), +(q.left - r.left).toFixed(1), +(q.top - r.top).toFixed(1)]); if (performance.now() - t0 < 700) requestAnimationFrame(f); }; window.__rsGo = () => requestAnimationFrame(f); })(); true`); // raf-ok: samples the resize frame by frame for the side-by-side (a screenshot run, the page is visible)
                await ev(`window.__rsGo(); document.getElementById('launch-team-next').click(); true`);
                for (let i = 0; i < 4; i++) { const { data } = await Page.captureScreenshot({ format: 'png', fromSurface: true }); fs.writeFileSync(path.join(shotDir, `resize-${width}-${i}.png`), Buffer.from(data, 'base64')); }
                await settle(700); const rs = await ev(`window.__rs`); fs.writeFileSync(path.join(shotDir, `resize-${width}.json`), JSON.stringify(rs));
                if (width === 1280) assert.ok(rs.every(f => Math.abs(f[1] + f[3] / 2 - 640) <= 1 && Math.abs(f[2] + f[4] / 2 - 400) <= 1) && rs.every((f, i) => i === 0 || (f[3] >= rs[i - 1][3] - 0.5 && f[4] >= rs[i - 1][4] - 0.5)), at + 'step 1 to 2 grows from the middle of the screen, never shrinking: ' + JSON.stringify(rs.slice(0, 3)));
                if (width === 390) assert.ok(rs.every(f => f[2] + f[4] >= 843), at + 'the phone sheet grows from the foot of the screen, its bottom edge never leaves it: ' + JSON.stringify(rs.filter(f => f[2] + f[4] < 843).slice(0, 2)));
                await ev(`document.getElementById('launch-team-back') && document.getElementById('launch-team-back').click(); true`); await settle(500);
            }
            await ev(`document.getElementById('launch-team-next').click(); true`); await settle(800); await waitFor(`document.getElementById('launch-step-team').dataset.stage === 'members'`, at + 'Next goes to members', 8000); await settle(500);
            // point 3: Run settings is a closed expander with its current values on one line
            const runs = await ev(`(() => { const d = document.getElementById('team-runs-panel'); return { tag: d.tagName, open: d.open, values: document.getElementById('team-runs-values').textContent.trim() }; })()`);
            assert.ok(runs.tag === 'DETAILS' && runs.open === false && /·/.test(runs.values), at + 'Run settings is closed with its values on one line: ' + JSON.stringify(runs));
            await settle(600); assert.deepEqual(await box(), width === 1280 ? [1120, 720] : [390, 844], at + 'step 2 keeps the team dialog height (its wider page)'); await shot(`step2-${width}`);
            await ev(`document.getElementById('launch-team-next').click(); true`); await settle(800); await waitFor(`document.getElementById('launch-step-team').dataset.stage === 'start'`, at + 'Next goes to start', 8000); await settle(500);
            // points 8-12: Launch is on with no goal; no goal switch, no Additional instructions, no Teach link; Advanced divider with Skills below Start
            const s3 = await ev(`(() => ({ go: document.getElementById('launch-team-go').disabled, goal: document.getElementById('team-goal').value, teach: /Teach me Coral/.test(document.getElementById('launch-modal').textContent), save: /Also save this as the team/.test(document.getElementById('launch-modal').textContent), extra: /Additional instructions/.test(document.getElementById('launch-modal').textContent),
                tabs: [...document.querySelectorAll('#team-start-host .settings-tab, #team-start-host .team-advanced-divider')].map(e => e.classList.contains('team-advanced-divider') ? '--' + e.textContent : e.getAttribute('aria-label')) }))()`);
            assert.equal(s3.go, false, at + 'Launch team is on with an empty box'); assert.equal(s3.goal, '');
            assert.ok(!s3.teach && !s3.save && !s3.extra, at + 'no Teach link, goal switch or Additional instructions: ' + JSON.stringify(s3));
            assert.deepEqual(s3.tabs, ['First task', '--Advanced', 'How agents work', 'Check on agents', 'Share with other teams', 'Reusable instructions', 'Workers'], at + 'Start, then the Advanced divider with the rest under it');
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
