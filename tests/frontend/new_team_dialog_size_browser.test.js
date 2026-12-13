// The New team dialog never moves or resizes (#7407; UI/UX's final v4 doc ad146b3a, section 2 and the shared rules): one size for every step, every step-3 tab, with and without a template, with the worktree option on,
// with the remote address open, with the More menu open, and the Edit member dialog (and each of its tabs) is the same size and place. Desktop: 960 px wide and the smaller of 720 px and the
// screen minus 32 high; phone: a full-height sheet. Measured at 1280x800, 390x844 and 390x844 at 200% text. Written failing-first by QA (#7415); controls by role and name (helpers/new_team.js). Isolated dev server.
const assert = require('node:assert/strict');
const { execFileSync } = require('./helpers/child_process.js');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { install: installNT, M, N, T, openNewTeam, scenarios, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;

const VIEWS = [['1280x800', 1280, 800, false, false], ['390x844', 390, 844, true, false], ['390x844 at 200% text', 390, 844, true, true]];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios(); const t = T(ev, waitFor);
    const gitDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'qa-team-git-')); execFileSync('git', ['init', '-q', gitDir]);
    // Step 2, the starting-team picker, is the approved mock's wider page (task #23237): 1120 px at 1280, the whole screen on a phone; it keeps every other step's height and top.
    const sameRow = (a, b, what) => { assert.ok(a && b, `${what}: the dialog is open`); for (const k of ['y', 'h']) assert.ok(Math.abs(a[k] - b[k]) <= 0.5, `${what}: dialog ${k} changed from ${a[k]} to ${b[k]}`); assert.ok(b.w >= a.w - 0.5 && b.w <= a.w + 200, `${what}: the page is at least as wide as the other steps (${a.w} to ${b.w})`); };
    const same = (a, b, what) => { assert.ok(a && b, `${what}: the dialog is open`); for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(a[k] - b[k]) <= 0.5, `${what}: dialog ${k} changed from ${a[k]} to ${b[k]}`); };
    const teamRect = (w, h, mobile) => { const H = mobile ? h : Math.min(720, h - 32), W = mobile ? w : 960; return { x: (w - W) / 2, y: (h - H) / 2, w: W, h: H }; }; // the team dialog from step 2 on (step 1 is the mock's smaller one at a desktop); a phone's is the whole screen on every step (task #26287)
    const goSection = async (rx, name, within) => { const used = await ev(`(() => { const d = window.__nt.dlg(${within}); const tab = [...d.querySelectorAll('[role=tab]')].filter(window.__na.vis).find(x => window.__na.name(x) === ${JSON.stringify(name)}); if (tab) { tab.click(); return true; } const s = window.__nt.find(d, 'select', ${N.section}); if (!s) return false; const o = [...s.options].find(o => o.textContent.trim() === ${JSON.stringify(name)}); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); assert.ok(used, `a ${name} tab or section choice`); await settle(300); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, big] of VIEWS) {
            console.log(label);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await ev(`document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.settings = { ...(m.state.settings || {}), launch_in_worktree: 'true' }; return true; })`); // the experimental switch is on (#12746): the worktree option is offered only then, and this suite measures it
            let base = null;
            await S.run(`${label}: New team has the fixed size (desktop 960 wide, min(720, screen - 32) high; phone: a full-height sheet) and the same rectangle on steps 1, 2 (blank and with a template) and 3`, async () => {
                await openNewTeam(ev, waitFor); await settle(400); const s1 = await t.rect(); assert.ok(s1, 'the New team dialog is open'); base = teamRect(w, h, mobile);
                const problem = mobile ? (Math.abs(s1.h - h) <= 2 && s1.w >= w - 1 ? '' : `phone: step 1 is the whole screen like the other steps, task #26287 (dialog ${s1.w}x${s1.h} in ${w}x${h})`) : (Math.abs(s1.w - 680) <= 1 && Math.abs(s1.h - Math.min(540, h - 32)) <= 1 ? '' : `desktop: step 1 is 680 x min(540, ${h - 32}) (dialog is ${s1.w}x${s1.h})`);
                await t.type('input', N.teamName, 'alpha'); await t.type('input', N.folder, '/work/payments-app'); same(s1, await t.rect(), 'step 1 filled');
                await t.click('button', N.next); await t.step(2); await settle(300); sameRow(base, await t.rect(), 'step 2 blank'); const wide = await t.rect();
                await t.pick(N.template, /Coding|\(\d+ members\)/); await settle(500); same(wide, await t.rect(), 'step 2 with a template');
                await t.click('button', N.next); await t.step(3); await settle(300); const t3 = await t.rect(), want = teamRect(w, h, mobile); assert.ok(Math.abs(t3.w - want.w) <= 12 && Math.abs(t3.h - want.h) <= 1 && Math.abs(t3.y - want.y) <= 1, `step 3 is the team dialog size (${t3.w}x${t3.h} at ${t3.x},${t3.y}, wanted ${want.w}x${want.h})`); base = t3;
                assert.equal(problem, '', problem);
            });
            await S.run(`${label}: every step-3 tab (Start, Workflow, Health check, Messaging) has the same rectangle, the footer is on screen, no sideways scroll`, async () => {
                assert.ok(base, 'step 3 reached');
                for (const n of N.tabs) { await goSection(N.section, n, N.team); same(base, await t.rect(), `tab ${n}`); }
                const b = await ev(`window.__nt.buttons(window.__nt.dlg(${N.team}))`); const l = b.find(x => N.launch.test(x.name)); assert.ok(l, 'Launch team is shown'); assert.ok(l.y + l.h <= h + 1, `the footer is on screen (Launch team bottom ${l.y + l.h} of ${h})`);
                assert.ok(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), 'no sideways scroll');
            });
            await S.run(`${label}: the worktree option and the remote address open in their reserved slot: step 1 does not move`, async () => {
                await ev(`window.hideLaunchModal && window.hideLaunchModal(); T.state.hub = true; T.state.cloud = false; T.state.serversKnown = true; T.state.servers = [{ id: 'm1', label: 'build-server', status: 'online', version: '1.4.6', last_seen: new Date().toISOString() }]; true`);
                await openNewTeam(ev, waitFor); await settle(300); const r1 = await t.rect();
                await t.type('input', N.teamName, 'alpha'); await t.type('input', N.folder, '/work/payments-app'); await settle(300); same(r1, await t.rect(), 'step 1 with a folder');
                const viaStep = async value => { await ev(`document.querySelector('#launch-computer-chip [data-launch-computer="change"]').click(); true`); await waitFor(`getComputedStyle(document.getElementById('launch-step-computer')).display !== 'none'`, 'Which computer? again', 6000); const ok = await ev(`(() => { const r = document.querySelector('#launch-computer-list .launch-computer-pick[data-computer="${value}"]'); if (!r || r.disabled) return false; r.click(); return true; })()`); await waitFor(`!!window.__nt.dlg(${N.team})`, 'the New team dialog after Select', 6000); await settle(300); return ok; }; // the computer is chosen on the first step (#15014): Change goes back to it
                assert.ok(await viaStep('__address__'), 'the step has Another computer\'s address'); same(r1, await t.rect(), 'the remote address open');
                assert.ok(await viaStep('local'), 'the step has an entry for this computer'); await t.type('input', N.folder, gitDir);
                await waitFor(`!!window.__nt.find(window.__nt.dlg(${N.team}), 'input', /worktree/i)`, 'the worktree option', 6000); same(r1, await t.rect(), 'the worktree option shown');
                await ev(`window.__nt.find(window.__nt.dlg(${N.team}), 'input', /worktree/i).click(); true`); await settle(300); same(r1, await t.rect(), 'the worktree ticked with its base branch');
                await ev(`window.hideLaunchModal(); T.state.servers = []; T.state.hub = false; T.state.cloud = false; true`);
            });
            await S.run(`${label}: the More menu opens without resizing the dialog, and the Edit member dialog (every tab) is the same rectangle as New team`, async () => {
                await openNewTeam(ev, waitFor); await settle(300); const r0 = teamRect(w, h, mobile);
                await t.to(2, { template: /Coding|\(\d+ members\)/ }); await settle(400); sameRow(r0, await t.rect(), 'step 2 with a template'); const wide2 = await t.rect();
                await ev(`(() => { const b = document.getElementById('team-more-toggle'); if (b.getAttribute('aria-expanded') === 'false') b.click(); return true; })()`); await settle(250); same(wide2, await t.rect(), 'More open'); await t.click('button', /^Template options/i); await settle(250); same(wide2, await t.rect(), 'More menu open');
                await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await settle(200);
                const role = (await ev(`window.__nt.roles(window.__nt.dlg(${N.team}))`))[1];
                await ev(`(() => { const b = window.__nt.rows(window.__nt.dlg(${N.team})).find(x => window.__na.name(x) === 'Edit ' + ${JSON.stringify(role)}); b.click(); return true; })()`);
                await waitFor(`!!window.__nt.dlg(${N.member})`, 'Edit member opens', 5000); await settle(300);
                const m0 = await ev(`window.__na.box(window.__nt.panel(window.__nt.dlg(${N.member})))`); same(wide2, m0, 'Edit member vs New team');
                const mem = M(ev, waitFor);
                for (const n of N.memberTabs) { await mem.section(n); same(m0, await ev(`window.__na.box(window.__nt.panel(window.__nt.dlg(${N.member})))`), `Edit member tab ${n}`); }
                await mem.toPersona(); same(m0, await ev(`window.__na.box(window.__nt.panel(window.__nt.dlg(${N.member})))`), 'Edit member persona page');
                await mem.cancel(); same(wide2, await t.rect(), 'New team after Edit member closes');
            });
            await ev(`window.hideLaunchModal && window.hideLaunchModal(); document.documentElement.style.fontSize = ''; true`);
        }
        S.finish();
    } finally { try { fs.rmSync(gitDir, { recursive: true, force: true }); } catch { /* gone */ } await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
