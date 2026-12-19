// Task #27992: Provider picker layout when an OS-unsupported provider returns a note
// (e.g. "Hermes isn't offered on Windows yet: it has not been tried with Coral there.").
// Verifies on desktop (1280x900) and phone (390x844):
// 1. Agent settings / Restart modal (Model > Provider): the 5 offered options sit in one tidy
//    equal-size grid sharing the group's left edge with even wrap and no text clipping; the
//    unsupported note sits on its own line BELOW the radiogroup as muted help text, never inside it.
// 2. New agent (Agent > Provider) and New team > Edit member: no note sits inside the option strip.
// Supports CORAL_SCREENSHOT_DIR + CORAL_SHOT_TAG for before/after visual review.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installNA, openNewAgent, stubModels, stubCliChecks, stepLine } = require('./helpers/new_agent');
const { install: installNT, openNewTeam, T, N } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const WHY = "Hermes isn't offered on Windows yet: it has not been tried with Coral there.";

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const tag = process.env.CORAL_SHOT_TAG || 'after';
    const shot = async name => {
        const d = process.env.CORAL_SCREENSHOT_DIR;
        if (!d) return;
        fs.mkdirSync(d, { recursive: true });
        const clip = await ev(`(() => { const el = document.querySelector('#restart-modal .modal-content'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.min(innerWidth, r.width), height: Math.min(innerHeight, r.height), scale: 1 }; })()`);
        const img = await Page.captureScreenshot({ format: 'png', ...(clip && clip.width > 0 && clip.height > 0 ? { clip } : {}) });
        fs.writeFileSync(`${d}/${tag}-${name}.png`, Buffer.from(img.data, 'base64'));
    };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });

            // 1. Agent settings / Restart modal (Model > Provider) — exact scenario from Operator screenshot
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await stubModels(ev);
            // Claude, Codex, Antigravity installed; Pi, OpenCode not installed; Hermes unsupported on Windows
            await stubCliChecks(ev, ['pi', 'opencode'], ['hermes']);
            await ev(`(async () => {
                const st = await import(${S} + 'state.js'), rf = await import(${S} + 'restart_flow.js');
                st.state.currentSession = { type: 'live', name: 'Agent X', display_name: 'Agent X', session_id: 'aaaaaaaa-2799-4000-8000-000000000001', agent_type: 'agy' };
                rf.restartSession();
                return true;
            })()`);
            await waitFor(`document.querySelector('#restart-modal .acf-agent-pick')?.dataset.probed === '1'`, at + 'Restart provider picker probed', 15000);
            await ev(`import(${S} + 'restart_flow.js').then(m => { m.restartStage('agent'); return true; })`);
            await waitFor(`(() => { const g = document.querySelector('#restart-modal .acf-agent-pick'); return !!g && g.getClientRects().length > 0; })()`, at + 'Restart Model pane visible', 8000);

            await shot(`restart-provider-${w}`);

            const restartLayout = await ev(`(() => {
                const pane = document.querySelector('#restart-acf .settings-pane[data-section="agent"]');
                const g = pane?.querySelector('.acf-agent-pick');
                if (!g) return null;
                const gr = g.getBoundingClientRect();
                const opts = [...g.querySelectorAll('.launch-agent-opt')].map(l => {
                    const r = l.getBoundingClientRect();
                    const miss = l.querySelector('.launch-agent-missing');
                    let clipped = false;
                    if (miss && miss.textContent.trim()) {
                        const range = document.createRange();
                        range.selectNodeContents(miss);
                        const tr = range.getBoundingClientRect();
                        clipped = range.getClientRects().length > 1 || miss.scrollWidth > miss.clientWidth + 1 || tr.right > r.right + 1 || tr.right > gr.right + 1;
                    }
                    return {
                        val: l.querySelector('input')?.value || '',
                        left: Math.round(r.left * 10) / 10,
                        right: Math.round(r.right * 10) / 10,
                        top: Math.round(r.top * 10) / 10,
                        bottom: Math.round(r.bottom * 10) / 10,
                        w: Math.round(r.width * 10) / 10,
                        h: Math.round(r.height * 10) / 10,
                        clipped,
                    };
                });
                const note = pane.querySelector('.launch-agent-unsupported');
                const nr = note ? note.getBoundingClientRect() : null;
                const nonOptChildren = [...g.children].filter(el => !el.classList.contains('launch-agent-opt')).map(el => el.tagName + '.' + el.className);
                return {
                    groupLeft: Math.round(gr.left * 10) / 10,
                    groupRight: Math.round(gr.right * 10) / 10,
                    groupOver: g.scrollWidth - g.clientWidth,
                    pageOver: document.scrollingElement.scrollWidth - innerWidth,
                    hermesOption: !!pane.querySelector('.acf-agent-type option[value="hermes"]'),
                    describedBy: g.getAttribute('aria-describedby') || '',
                    nonOptChildren,
                    opts,
                    note: note ? {
                        text: note.textContent.trim(),
                        insideGroup: g.contains(note),
                        noteParentId: note.parentElement?.id || '',
                        left: Math.round(nr.left * 10) / 10,
                        top: Math.round(nr.top * 10) / 10,
                        bottom: Math.round(nr.bottom * 10) / 10,
                    } : null,
                };
            })()`);

            check(!!restartLayout, at + 'Restart provider layout found');
            if (restartLayout) {
                const { opts, note, groupLeft, groupRight, groupOver, pageOver, hermesOption, nonOptChildren, describedBy } = restartLayout;
                check(opts.length === 5 && !opts.some(o => o.val === 'hermes') && !hermesOption, at + '5 offered options and no Hermes: ' + JSON.stringify(opts.map(o => o.val)));
                check(nonOptChildren.length === 0, at + 'radiogroup contains only option chips (no note inside option row): ' + JSON.stringify(nonOptChildren));
                check(!!note && note.text === WHY, at + 'unsupported note text rendered: ' + JSON.stringify(note));
                if (note) {
                    const maxBottom = Math.max(...opts.map(o => o.bottom));
                    check(!note.insideGroup, at + 'unsupported note is outside the option radiogroup');
                    check(note.top >= maxBottom - 1, at + `unsupported note sits below options (note.top=${note.top}, maxOptBottom=${maxBottom})`);
                    check(Math.abs(note.left - groupLeft) <= 2, at + `unsupported note aligns with group left edge (note.left=${note.left}, group.left=${groupLeft})`);
                    if (note.noteParentId) check(describedBy.split(/\s+/).includes(note.noteParentId), at + `radiogroup aria-describedby includes note container (${describedBy} vs ${note.noteParentId})`);
                }
                // Group options into visual rows by top coordinate
                const rows = [];
                for (const o of opts) {
                    let row = rows.find(r => Math.abs(r[0].top - o.top) <= 4);
                    if (!row) { row = []; rows.push(row); }
                    row.push(o);
                }
                for (const row of rows) row.sort((a, b) => a.left - b.left);
                rows.sort((a, b) => a[0].top - b[0].top);
                // First option of every row shares the group's left edge
                for (let r = 0; r < rows.length; r++) {
                    check(Math.abs(rows[r][0].left - groupLeft) <= 2, at + `row ${r} starts at group left edge (${rows[r][0].left} vs ${groupLeft}): ` + JSON.stringify(rows[r].map(x => [x.val, x.left])));
                }
                // Even column alignment across wrapped rows
                for (let r = 1; r < rows.length; r++) {
                    for (let c = 0; c < rows[r].length && c < rows[0].length; c++) {
                        check(Math.abs(rows[r][c].left - rows[0][c].left) <= 2, at + `row ${r} col ${c} (${rows[r][c].val}) aligns with row 0 col ${c} (${rows[0][c].val}): ${rows[r][c].left} vs ${rows[0][c].left}`);
                    }
                }
                // Same size across options
                const minW = Math.min(...opts.map(o => o.w)), maxW = Math.max(...opts.map(o => o.w));
                const minH = Math.min(...opts.map(o => o.h)), maxH = Math.max(...opts.map(o => o.h));
                check(maxW - minW <= 2, at + `all provider options share equal width (${minW}..${maxW}): ` + JSON.stringify(opts.map(o => [o.val, o.w])));
                check(maxH - minH <= 2, at + `all provider options share equal height (${minH}..${maxH}): ` + JSON.stringify(opts.map(o => [o.val, o.h])));
                if (mobile) check(minH >= 44, at + `phone options are >=44px tall (min=${minH})`);
                // No clipping or horizontal overflow
                for (const o of opts) {
                    check(!o.clipped && o.right <= groupRight + 1, at + `${o.val} not clipped and inside group: ` + JSON.stringify(o));
                }
                check(groupOver <= 1 && pageOver <= 1, at + `no horizontal overflow (group=${groupOver}, page=${pageOver})`);
            }

            // 2. New agent (Step 3 Agent > Provider): verify no note inside .provider-strip and aligned left edge
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await installNA(ev);
            await stubModels(ev);
            await stubCliChecks(ev, ['pi', 'opencode'], ['hermes']);
            await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
            await openNewAgent(ev, waitFor);
            for (let i = 0; i < 4 && !/Step 3 of 3/.test(await stepLine(ev)); i++) {
                await ev(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find(x => /^(Next|Choose model)$/.test(x.textContent.trim()) && x.getClientRects().length); const f = document.getElementById('launch-dir'); if (f && !f.value) { f.value = '/work/payments-app'; f.dispatchEvent(new Event('input', { bubbles: true })); } if (b) b.click(); return true; })()`);
                await waitFor(`/Step ${i + 2} of 3|Step 3 of 3/.test(document.querySelector('[role=dialog]')?.textContent || '')`, at + 'New agent next step', 4000).catch(() => {});
            }
            await waitFor(`document.getElementById('launch-agent-pick')?.dataset.probed === '1'`, at + 'New agent provider cards probed', 8000);
            const newAgentCheck = await ev(`(() => {
                const strip = document.querySelector('#launch-agent-pick .provider-strip');
                const setup = document.querySelector('#launch-agent-pick .provider-setup');
                if (!strip) return null;
                const sr = strip.getBoundingClientRect();
                const heads = [...strip.querySelectorAll('.provider-card-head')].map(h => ({ type: h.dataset.type, left: Math.round(h.getBoundingClientRect().left), top: Math.round(h.getBoundingClientRect().top), bottom: Math.round(h.getBoundingClientRect().bottom) }));
                const badChild = [...strip.children].some(c => !c.classList.contains('provider-card-head'));
                return { badChild, heads, stripLeft: Math.round(sr.left), setupBelow: !setup || setup.getBoundingClientRect().top >= Math.max(...heads.map(h => h.bottom)) - 1 };
            })()`);
            check(!!newAgentCheck && !newAgentCheck.badChild && newAgentCheck.setupBelow && newAgentCheck.heads.length === 3 && Math.abs(newAgentCheck.heads[0].left - newAgentCheck.stripLeft) <= 2, at + 'New agent provider strip tidy with no inline notes: ' + JSON.stringify(newAgentCheck));

            // 3. New team > Edit member: verify provider strip has no inline note
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await installNT(ev);
            await stubModels(ev);
            await stubCliChecks(ev, ['pi', 'opencode'], ['hermes']);
            await openNewTeam(ev, waitFor);
            const t = T(ev, waitFor);
            await t.to(2, { name: `pick-${w}`, folder: '/work/payments-app' });
            await ev(`(() => { const b = window.__nt.rows(window.__nt.dlg(${N.team})).find(x => window.__na.name(x) === 'Edit Orchestrator'); if (b) b.click(); return !!b; })()`);
            await waitFor(`document.getElementById('launch-agent-pick')?.dataset.probed === '1'`, at + 'Edit member provider cards probed', 8000);
            const memberCheck = await ev(`(() => {
                const strip = document.querySelector('#launch-agent-pick .provider-strip');
                if (!strip) return null;
                const heads = [...strip.querySelectorAll('.provider-card-head')];
                return { badChild: [...strip.children].some(c => !c.classList.contains('provider-card-head')), count: heads.length, firstLeft: Math.round(heads[0]?.getBoundingClientRect().left || 0), stripLeft: Math.round(strip.getBoundingClientRect().left) };
            })()`);
            check(!!memberCheck && !memberCheck.badChild && memberCheck.count === 3 && Math.abs(memberCheck.firstLeft - memberCheck.stripLeft) <= 2, at + 'Edit member provider strip tidy with no inline notes: ' + JSON.stringify(memberCheck));
        }
    } finally {
        await client.close();
    }

    assert.deepEqual(problems, [], 'Provider picker note & option layout (#27992):\n  ' + problems.join('\n  '));
    console.log('PASS Provider picker #27992: options sit in one equal-size grid, unsupported note sits below the group, New agent & Edit member clean at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
