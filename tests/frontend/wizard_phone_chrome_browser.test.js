// New team and New agent on a phone, one way back and one way out (the phone report's #7, task #26287). At 390 and 360: every step is full screen; the header has the arrow (back one
// step, close on the first) and ✕ (close), each 44 px; "Step 2 of 3 · Members" is the one line under New team's title (no step line); the footer is one 56 px bar with the step's one
// button (Next, Choose model, Launch team): no Cancel, no Back, no recap line. A member row opens Edit member on a tap anywhere on it (no boxed Edit), and Remove is one quiet icon
// with a 44 px target. At 1280 nothing changes: no ✕, the step line, Cancel and Back in the footer, the boxed Edit. Isolated dev server, mock agents; LOOK shots go to CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, stubModels } = require('./helpers/new_team');
const { openNewAgent, stepLine: agentStep } = require('./helpers/new_agent');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const problems = [];
    const shot = async name => { if (!process.env.CORAL_SCREENSHOT_DIR) return; fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // What a person sees of the open wizard step: its box, the header's buttons, the line under the title, the footer's visible buttons and its height.
    const look = () => ev(`(() => {
        const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        const step = [...document.querySelectorAll('#launch-step-team, #launch-step-agent')].find(vis); if (!step) return null;
        const box = e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), b: Math.round(r.bottom), r: Math.round(r.right) }; };
        const panel = step.closest('.modal-content');
        const head = step.querySelector('.sd-step-title-row'), foot = step.querySelector(':scope > .modal-actions');
        const btn = b => ({ name: b.getAttribute('aria-label') || b.textContent.trim(), ...box(b) });
        const count = step.querySelector('#team-step-count'), nav = step.querySelector('#team-step-nav'), recap = step.querySelector('#team-recap');
        return { id: step.id, stage: step.dataset.stage, panel: box(panel), vw: innerWidth, vh: innerHeight, head: [...head.querySelectorAll('button')].filter(vis).map(btn),
            count: vis(count) ? count.textContent.trim() : null, nav: vis(nav), recap: vis(recap) && !!recap.textContent.trim(),
            foot: [...foot.querySelectorAll('button')].filter(vis).map(btn), footBox: box(foot), sideways: document.documentElement.scrollWidth > innerWidth };
    })()`);
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    const arrow = () => ev(`(() => { const s = [...document.querySelectorAll('#launch-step-team, #launch-step-agent')].find(e => e.getClientRects().length); const b = s && s.querySelector('.launch-back-btn'); if (!b) return false; b.click(); return true; })()`);
    const closeX = () => ev(`(() => { const s = [...document.querySelectorAll('#launch-step-team, #launch-step-agent')].find(e => e.getClientRects().length); const b = s && s.querySelector('.launch-close-btn'); if (!b || !b.getClientRects().length) return false; b.click(); return true; })()`);
    const open = () => ev(`(() => { const m = document.getElementById('launch-modal'); return !!m && getComputedStyle(m).display !== 'none'; })()`);
    const teamStage = () => ev(`(document.getElementById('launch-step-team') || {}).dataset?.stage || ''`);
    const phoneWizard = (w, h, l, where) => {
        check(l && l.panel.x === 0 && l.panel.y === 0 && l.panel.w === w && l.panel.h === h, `${where}: the step is full screen (${w}x${h}): ${JSON.stringify(l && l.panel)}`);
        const names = (l?.head || []).map(b => b.name);
        check(names.length === 2 && /^(Back to|Close)/.test(names[0]) && names[1] === 'Close', `${where}: the header has the arrow then ✕: ${JSON.stringify(names)}`);
        check((l?.head || []).every(b => b.w >= 44 && b.h >= 44), `${where}: the header's buttons are 44 px: ${JSON.stringify(l?.head)}`);
        check((l?.head || []).length === 2 && l.head[1].r >= w - 20, `${where}: ✕ is at the right: ${JSON.stringify(l?.head)}`);
        check(l && l.foot.length === 1 && /btn-primary|^(Next|Choose model|Launch|Launch team)$/.test(l.foot[0].name), `${where}: the footer has the step's one button: ${JSON.stringify(l?.foot)}`);
        check(l && !l.foot.some(b => /^(Cancel|Back)$/.test(b.name)), `${where}: no Cancel or Back in the footer: ${JSON.stringify(l?.foot)}`);
        check(l && l.footBox.h <= 56 && l.footBox.b >= h - 1, `${where}: the footer is one bar of 56 px at the foot: ${JSON.stringify(l?.footBox)}`);
        check(l && l.foot.length === 1 && l.foot[0].w >= w - 40 && l.foot[0].h >= 44, `${where}: its button spans the bar: ${JSON.stringify(l?.foot)}`);
        check(l && !l.sideways, `${where}: no sideways scroll`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const t = T(ev, waitFor);
        for (const [w, h] of [[390, 844], [360, 780]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 2, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
            // New team, step 1
            await openNewTeam(ev, waitFor); await settle(300);
            let l = await look(); await shot(`wizard-team-s1-${w}`);
            phoneWizard(w, h, l, `${w} New team step 1`);
            check(l?.count === 'Step 1 of 3 · Name & folder' && !l.nav, `${w} New team step 1: the line under the title is "Step 1 of 3 · Name & folder", no step line: ${JSON.stringify([l?.count, l?.nav])}`);
            check(l?.head?.[0]?.name === 'Close New team', `${w} New team step 1: the arrow closes (named apart from the ✕): ${JSON.stringify(l?.head?.[0])}`);
            // step 2
            await t.to(2, { template: /Coding|\(\d+ members\)/ }); await settle(400);
            l = await look(); await shot(`wizard-team-s2-${w}`);
            phoneWizard(w, h, l, `${w} New team step 2`);
            check(l?.count === 'Step 2 of 3 · Members' && !l.nav && !l.recap, `${w} New team step 2: "Step 2 of 3 · Members", no step line, no recap: ${JSON.stringify([l?.count, l?.nav, l?.recap])}`);
            check(l?.foot?.[0]?.name === 'Next', `${w} New team step 2: the bar's button is Next: ${JSON.stringify(l?.foot)}`);
            check(l?.head?.[0]?.name === 'Back to Name & folder', `${w} New team step 2: the arrow goes back to Name & folder: ${JSON.stringify(l?.head?.[0])}`);
            const rows = await ev(`(() => [...document.querySelectorAll('#launch-step-team .team-agent-row')].filter(r => r.getClientRects().length).map(r => { r.scrollIntoView({ block: 'center' }); const rr = r.getBoundingClientRect(), e = r.querySelector('.team-agent-edit-btn'), d = r.querySelector('.team-agent-delete-btn');
                const at = (x, y) => document.elementFromPoint(x, y); const er = e.getBoundingClientRect(), dr = d.getBoundingClientRect(), dv = getComputedStyle(d).visibility !== 'hidden';
                return { edit: { w: Math.round(er.width), rowW: Math.round(rr.width), op: getComputedStyle(e).opacity, name: e.getAttribute('aria-label') || e.textContent.trim() }, mid: at(rr.left + rr.width * 0.35, rr.top + rr.height / 2) === e, left: at(rr.left + 8, rr.top + rr.height / 2) === e,
                    del: dv ? { w: Math.round(dr.width), h: Math.round(dr.height), hit: at(dr.left - 4, dr.top + dr.height / 2) === d || !!at(dr.left - 4, dr.top + dr.height / 2)?.closest?.('.team-agent-delete-btn'), border: getComputedStyle(d).borderTopColor, bg: getComputedStyle(d).backgroundColor } : null }; }))()`);
            await settle(200); await shot(`wizard-team-s2-members-${w}`);
            check(rows.length >= 3, `${w} New team step 2: the template's members are listed: ${rows.length}`);
            check(rows.every(r => r.edit.op === '0' && r.edit.w >= r.edit.rowW - 1), `${w} New team step 2: no boxed Edit button on a row (the unseen Edit is the whole row): ${JSON.stringify(rows.map(r => r.edit))}`);
            check(rows.every(r => r.mid && r.left), `${w} New team step 2: a tap anywhere on a row's text is its Edit: ${JSON.stringify(rows.map(r => [r.mid, r.left]))}`);
            const dels = rows.map(r => r.del).filter(Boolean);
            check(dels.length >= 2 && dels.every(d => d.w <= 32 && d.h <= 32 && d.hit && (d.bg === 'rgba(0, 0, 0, 0)' || d.bg === 'transparent')), `${w} New team step 2: Remove is one quiet icon (32 px drawn, 44 px to tap, no box): ${JSON.stringify(dels)}`);
            // a tap on a row opens Edit member; its own footer stays
            await ev(`(() => { const r = [...document.querySelectorAll('#launch-step-team .team-agent-row')].filter(r => r.getClientRects().length)[1]; r.scrollIntoView({ block: 'center' }); const rr = r.getBoundingClientRect(); const hit = document.elementFromPoint(rr.left + rr.width * 0.35, rr.top + rr.height / 2); if (!hit) return false; hit.click(); return true; })()`);
            await waitFor(`!!window.__nt.dlg(${N.member})`, `${w}: a tap on a row opens Edit member`, 6000).catch(() => problems.push(`${w}: a tap on a member row did not open Edit member`));
            const mem = await ev(`(() => { const d = window.__nt.dlg(${N.member}); if (!d) return null; return { close: !!d.querySelector('.launch-close-btn') && d.querySelector('.launch-close-btn').getClientRects().length > 0, foot: [...d.querySelectorAll('#launch-step-agent > .modal-actions button')].filter(b => b.getClientRects().length).map(b => b.textContent.trim()) }; })()`);
            check(mem && !mem.close && mem.foot.includes('Cancel'), `${w} Edit member keeps its own footer (Cancel) and has no ✕: ${JSON.stringify(mem)}`);
            await ev(`window.cancelTeamMember ? window.cancelTeamMember() : document.getElementById('launch-agent-cancel').click(); true`);
            await waitFor(`!!window.__nt.dlg(${N.team})`, `${w}: back on the team`, 6000);
            // step 3
            await t.click('button', N.next); await t.step(3); await settle(400);
            l = await look(); await shot(`wizard-team-s3-${w}`);
            phoneWizard(w, h, l, `${w} New team step 3`);
            check(l?.count === 'Step 3 of 3 · Launch options' && l?.foot?.[0]?.name === 'Launch team', `${w} New team step 3: "Step 3 of 3 · Launch options" and Launch team: ${JSON.stringify([l?.count, l?.foot])}`);
            // the arrow: back a step, then back again, then it closes
            await arrow(); await settle(300);
            check(await teamStage() === 'members', `${w}: the arrow on step 3 goes back to Members: ${await teamStage()}`);
            await arrow(); await settle(300);
            check(await teamStage() === 'team', `${w}: the arrow on step 2 goes back to Name & folder: ${await teamStage()}`);
            await arrow(); await settle(400);
            check(!(await open()), `${w}: the arrow on step 1 closes New team`);
            // ✕ closes from a later step
            await openNewTeam(ev, waitFor); await t.to(2, { template: /Coding|\(\d+ members\)/ }); await settle(300);
            check(await closeX(), `${w}: ✕ is there on step 2`); await settle(400);
            check(!(await open()), `${w}: ✕ on step 2 closes New team`);
            // New agent
            await openNewAgent(ev, waitFor); await settle(400);
            l = await look(); await shot(`wizard-agent-s1-${w}`);
            phoneWizard(w, h, l, `${w} New agent step 1`);
            check(/^Step 1 of 3/.test(await agentStep(ev)), `${w} New agent step 1: its step line: ${await agentStep(ev)}`);
            await ev(`(() => { const i = document.getElementById('launch-dir'); i.value = '/work/payments-app'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('launch-agent-next').click(); return true; })()`);
            await waitFor(`(document.getElementById('launch-step-agent') || {}).dataset?.stage === 'persona'`, `${w}: New agent step 2`, 6000).catch(() => problems.push(`${w}: Next did not open New agent's step 2`));
            await settle(300);
            l = await look(); await shot(`wizard-agent-s2-${w}`);
            phoneWizard(w, h, l, `${w} New agent step 2`);
            check(l?.foot?.[0]?.name === 'Choose model', `${w} New agent step 2: the bar's button is Choose model: ${JSON.stringify(l?.foot)}`);
            check(/^Back to /.test(l?.head?.[0]?.name || ''), `${w} New agent step 2: the arrow goes back a step: ${JSON.stringify(l?.head?.[0])}`);
            await arrow(); await settle(300);
            check(await ev(`(document.getElementById('launch-step-agent') || {}).dataset?.stage`) === 'folder' && await open(), `${w}: New agent's arrow on step 2 goes back to step 1`);
            await arrow(); await settle(400);
            check(!(await open()), `${w}: New agent's arrow on step 1 closes it`);
        }
        // 1280: unchanged
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
        await openNewTeam(ev, waitFor); await t.to(2, { template: /Coding|\(\d+ members\)/ }); await settle(400);
        let d = await look(); await shot('wizard-team-s2-desktop');
        check(d && d.head.length === 1 && d.head[0].name === 'Back to the choices', `1280 New team: the header has only the arrow, "Back to the choices": ${JSON.stringify(d?.head)}`);
        check(d && d.nav && d.count === null, `1280 New team: the step line shows, no "Step 2 of 3" line: ${JSON.stringify([d?.nav, d?.count])}`);
        check(d && ['Cancel', 'Back', 'Next'].every(n => d.foot.some(b => b.name === n)), `1280 New team: Cancel, Back and Next in the footer: ${JSON.stringify(d?.foot)}`);
        const editW = await ev(`(() => { const e = [...document.querySelectorAll('#launch-step-team .team-agent-edit-btn')].find(e => e.getClientRects().length); return e ? Math.round(e.getBoundingClientRect().width) : 0; })()`);
        check(editW >= 40, `1280 New team: the boxed Edit stays: ${editW}`);
        await ev(`window.hideLaunchModal(); true`); await settle(300);
        await openNewAgent(ev, waitFor); await settle(300);
        d = await look();
        check(d && d.head.length === 1 && d.foot.some(b => b.name === 'Cancel'), `1280 New agent: no ✕, Cancel in the footer: ${JSON.stringify([d?.head, d?.foot])}`);
        await ev(`window.hideLaunchModal(); true`);
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'New team and New agent on a phone:\n  ' + problems.join('\n  '));
    console.log('PASS the wizards have one way back and one way out on a phone, and are unchanged at 1280');
})().catch(e => { console.error(e); process.exitCode = 1; });
