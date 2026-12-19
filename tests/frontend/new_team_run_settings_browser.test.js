// Task #23238 (the Operator-approved mock v5, task #23236) & task #27947: New team step 2's Run settings: the Orchestrator above the Workers, each with a Provider, Model, Thinking and Permission mode; changes are staged, Apply changes puts
// them on the members that follow these defaults, Discard changes puts the applied values back, and Next stays enabled (applying pending changes on click instead of gating behind Apply). 1280 and 390, light and dark. The dialog is the real one (helpers/new_team.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor), problems = [], tag = process.env.CORAL_SHOT_TAG || 'after';
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${tag}-${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const ID = { orch: 'team-set-orch-', worker: 'team-set-workers-' };
    const set = (kind, what, v) => ev(`(() => { const s = document.getElementById(${JSON.stringify(ID[kind] + what)}); if (!s || ![...s.options].some(o => o.value === ${JSON.stringify(v)})) return false; s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const val = (kind, what) => ev(`document.getElementById(${JSON.stringify(ID[kind] + what)})?.value`);
    const state = () => ev(`(() => { const R = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { t: r.top, b: r.bottom, l: r.left, r: r.right, shown: e.getClientRects().length > 0 }; }, next = document.getElementById('launch-team-next');
        return { apply: R(document.getElementById('team-runs-apply')), next: { disabled: next.disabled, title: next.title }, status: document.getElementById('team-runs-applied')?.hidden === false ? document.getElementById('team-runs-applied').textContent : '', note: document.getElementById('team-runs-note')?.hidden === false,
            rows: [...document.querySelectorAll('#team-agents-list .team-agent-row')].map(r => (r.querySelector('.team-agent-role-name')?.textContent || '') + ' | ' + (r.querySelector('.team-agent-summary')?.textContent || '')),
            groups: ['team-runs-orch', 'team-runs-workers'].map(id => { const g = document.getElementById(id); return g && { ...R(g), selects: [...g.querySelectorAll('select')].map(s => (s.getAttribute('aria-label') || '') + ':' + (s.closest('label')?.querySelector('.team-ra-cap')?.textContent || '')) }; }) }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, theme] of [[1280, 900, false, 'dark'], [1280, 900, false, 'light'], [390, 844, true, 'dark'], [390, 844, true, 'light']]) {
            const at = `${w} px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
            await openNewTeam(ev, waitFor); await settle(400);
            await t.type('input', N.teamName, 'atlas'); await t.type('input', N.folder, '/work/payments-app');
            await t.click('button', N.next); await t.step(2); await settle(600);
            await waitFor(`(() => { const m = document.getElementById('team-set-workers-model'); return !!m && [...m.options].some(o => o.value === 'claude-big'); })()`, at + 'the workers model list', 8000).catch(() => problems.push(at + 'the Workers row has no Model list'));
            // the rows: the Orchestrator above the Workers, each with Provider, Model, Thinking and Permission mode
            const a = await state();
            const want = k => ['provider', 'model', 'thinking', 'permission mode'].map(x => `${k}' ${x}:`);
            const caps = ['Provider', 'Model', 'Thinking', 'Permission mode'];
            if (!a.groups[0] || !a.groups[1] || !(a.groups[0].t < a.groups[1].t)) problems.push(at + 'the Orchestrator row is above the Workers row: ' + JSON.stringify(a.groups.map(g => g && g.t)));
            else if (a.groups.some((g, i) => g.selects.map(x => x.split(':')[1]).join() !== caps.join())) problems.push(at + 'each row has Provider, Model, Thinking and Permission mode: ' + JSON.stringify(a.groups.map(g => g.selects)));
            // the mock's look: one bordered panel holds the heading, both rows and (when staged) Apply changes; the header names the team and the three steps
            const look = await ev(`(() => { const p = document.getElementById('team-runs-panel'), cs = p && getComputedStyle(p), nav = document.getElementById('team-step-nav'), title = document.getElementById('team-title-name'); return { border: cs && parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none', radius: cs && parseFloat(cs.borderTopLeftRadius) > 0, holds: !!p && !!p.querySelector('#team-runs-orch') && !!p.querySelector('#team-runs-workers') && !!p.querySelector('#team-runs-apply') && /Run settings/.test(p.textContent), names: p ? [...p.querySelectorAll('.team-ra-name')].map(x => x.textContent) : [], nav: nav ? [...nav.children].map(x => x.textContent + (x.getAttribute('aria-current') ? '*' : '')) : null, title: title && title.textContent.trim() }; })()`);
            if (!look.border || !look.radius || !look.holds || look.names.join() !== 'Orchestrator,Workers') problems.push(at + 'Run settings is one bordered panel holding both rows: ' + JSON.stringify(look));
            if (!look.nav || look.nav.join('|') !== '\u2713 Name & folder|\u203a|Members*|\u203a|Launch options' || look.title !== '/ atlas') problems.push(at + 'the header names the team and the steps (mock v5): ' + JSON.stringify([look.nav, look.title]));
            // the mock's spacing: the panel sits 20 px under the cards and each field row is 82 px from the next (task #23306, the Designer's measure)
            const sp = await ev(`(() => { const R = e => e.getBoundingClientRect(), tiles = document.getElementById('team-template-tiles'), more = document.getElementById('team-more-panel'), panel = document.getElementById('team-runs-panel'), o = document.getElementById('team-runs-orch'), wk = document.getElementById('team-runs-workers'), above = more && !more.hidden ? more : tiles; return { gap: Math.round(R(panel).top - R(above).bottom), pitch: Math.round(R(wk).top - R(o).top), sel: Math.round(R(document.getElementById('team-set-orch-model')).height) }; })()`);
            if (Math.abs(sp.gap - 20) > 1) problems.push(at + 'the panel sits 20 px under the cards (mock v5): ' + JSON.stringify(sp));
            if (!mobile && Math.abs(sp.pitch - 82) > 1) problems.push(at + 'the field rows are 82 px apart (mock v5): ' + JSON.stringify(sp));
            if (mobile && sp.sel < 44) problems.push(at + 'a phone select keeps its 44 px target: ' + JSON.stringify(sp));
            if (a.apply?.shown || a.next.disabled) problems.push(at + 'nothing staged: no Apply changes, and Next is on: ' + JSON.stringify([a.apply, a.next]));
            // stage a Workers change: Apply changes and Discard changes show, Next stays enabled (task #27947: Next applies pending changes), the members still show what they hold until Apply or Next
            const before = a.rows;
            const okSet = (await set('worker', 'model', 'claude-big')) && (await set('worker', 'thinking', 'high'));
            if (!okSet) { problems.push(at + 'the Workers row offers claude-big and High'); continue; }
            await settle(300);
            const b = await state();
            if (!b.apply?.shown || b.next.disabled || /Apply or discard/.test(b.next.title)) problems.push(at + 'a staged change shows Apply changes and Discard changes while Next stays enabled: ' + JSON.stringify([b.apply, b.next]));
            if (JSON.stringify(b.rows) !== JSON.stringify(before)) problems.push(at + 'the members still show what they hold until Apply: ' + JSON.stringify([before, b.rows]));
            await shot(`run-settings-pending-${w}-${theme}`);
            // Discard changes puts the applied values back
            await ev(`document.getElementById('team-runs-discard').click(); true`); await settle(300);
            const c = await state();
            if (c.apply?.shown || c.next.disabled || (await val('worker', 'model')) !== '' || (await val('worker', 'thinking')) !== '') problems.push(at + 'Discard changes puts the applied values back, hides the buttons and turns Next on: ' + JSON.stringify([c.apply, c.next, await val('worker', 'model'), await val('worker', 'thinking')]));
            // stage again and apply: the workers take the model and thinking, the Orchestrator does not
            await set('worker', 'model', 'claude-big'); await set('worker', 'thinking', 'high'); await settle(200);
            await ev(`document.getElementById('team-runs-apply-btn').click(); true`);
            await waitFor(`document.getElementById('team-runs-applied')?.hidden === false`, at + 'the applied status', 8000).catch(() => problems.push(at + 'Apply changes says it applied'));
            await settle(500);
            const d = await state(), rowOf = n => d.rows.find(r => r.startsWith(n)) || '';
            if (!/Big/i.test(rowOf('Lead')) || !/High/i.test(rowOf('Lead')) || !/Big/i.test(rowOf('Reviewer'))) problems.push(at + 'the workers took the model and thinking: ' + JSON.stringify(d.rows));
            if (/Big|High/i.test(rowOf('Orchestrator'))) problems.push(at + 'the Orchestrator was not touched: ' + JSON.stringify(rowOf('Orchestrator')));
            if (d.apply?.shown || d.next.disabled || !/applied/i.test(d.status)) problems.push(at + 'after Apply: the buttons are gone, Next is on, the status says applied: ' + JSON.stringify([d.apply, d.next, d.status]));
            if ((await val('worker', 'model')) !== 'claude-big' || (await val('worker', 'thinking')) !== 'high') problems.push(at + 'the Workers row shows what it applied');
            await shot(`run-settings-applied-${w}-${theme}`);
            // the Orchestrator's own provider, applied on its own
            const loading = await ev(`(() => { const p = document.getElementById('team-set-orch-provider'); if (![...p.options].some(o => o.value === 'codex')) return null; p.value = 'codex'; p.dispatchEvent(new Event('change', { bubbles: true })); const m = document.getElementById('team-set-orch-model'), t = document.getElementById('team-set-orch-thinking'); return { m: m.disabled && /Loading/.test(m.textContent), t: t.disabled && /Loading/.test(t.textContent), next: document.getElementById('launch-team-next').disabled, apply: document.getElementById('team-runs-apply').hidden === false }; })()`);
            if (!loading || loading.next || !loading.apply) problems.push(at + 'while a staged Provider loads its lists Apply changes shows and Next stays enabled: ' + JSON.stringify(loading));
            if (!loading || !loading.m || !loading.t) problems.push(at + 'a Provider change shows Loading in the Model and Thinking selects while the lists come: ' + JSON.stringify(loading));
            await waitFor(`!document.getElementById('team-set-orch-model').disabled && !document.getElementById('team-set-orch-thinking').disabled`, at + 'the lists arrive and the selects are on again', 8000).catch(() => problems.push(at + 'the selects stay on Loading'));
            { const after = await state(); if (!after.apply?.shown || after.next.disabled) problems.push(at + 'once the lists have come the staged Provider is still pending and Next stays enabled: ' + JSON.stringify([after.apply, after.next])); }
            if (!(await set('orch', 'provider', 'codex'))) { problems.push(at + 'the Orchestrator row offers Codex'); continue; }
            await waitFor(`[...document.getElementById('team-set-orch-model').options].some(o => o.value === 'codex-big')`, at + 'the Orchestrator model list for Codex', 8000).catch(() => problems.push(at + 'a Provider change brings its own Model list'));
            await ev(`document.getElementById('team-runs-apply-btn').click(); true`); await settle(1200);
            const e = await state(), orchRow = e.rows.find(r => r.startsWith('Orchestrator')) || '', leadRow = e.rows.find(r => r.startsWith('Lead')) || '';
            if (!/Codex/i.test(orchRow) || /Codex/i.test(leadRow) || !/Claude/i.test(leadRow)) problems.push(at + 'the Orchestrator runs on Codex and the workers stay on Claude: ' + JSON.stringify(e.rows));
            // a Mode that turns the checks off says so while staged
            await set('worker', 'mode', 'bypassPermissions'); await settle(200);
            if (!(await state()).note) problems.push(at + 'a Bypass permissions choice shows its note');
            await ev(`document.getElementById('team-runs-discard').click(); true`); await settle(200);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'New team Run settings:\n  ' + problems.join('\n  '));
    console.log('PASS New team Run settings: Orchestrator above Workers, four fields each, staged changes with Apply and Discard, Next stays enabled');
})().catch(e => { console.error(e); process.exit(1); });
