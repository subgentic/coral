// Task #22710 (QA Reviewer 2's SHOULD on task #22665): on a phone the Agents toolbar is two chips, All and Working, with the compact select laid over All.
// Picking a state there (Sleeping, Waiting for work, ...) makes that chip say it, "<State> <count> ▾" as team mock v4 writes "Active 4 ▾"; Working leaves it "All 6 ▾".
// A screen reader hears that state alone (task #22729). The select stays as wide as the chip it covers, never reaches the Working chip, and has the focus back after a pick. At 1280 the strip's All pill keeps its own words.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev), team = 'agents-pick-' + Date.now().toString(36);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const axName = async sel => { const { root } = await client.DOM.getDocument({ depth: 0 }); const { nodeId } = await client.DOM.querySelector({ nodeId: root.nodeId, selector: sel }); const { nodes } = await client.Accessibility.getPartialAXTree({ nodeId, fetchRelatives: false }); return nodes[0] && nodes[0].name ? nodes[0].name.value : null; }; // what a screen reader hears (task #22729)
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [390, 1280]) {
            const phone = width === 390;
            await Emulation.setDeviceMetricsOverride({ width, height: phone ? 844 : 800, deviceScaleFactor: 1, mobile: phone });
            await Emulation.setTouchEmulationEnabled({ enabled: phone });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev); await seed(ev, team);
            await ev(`(() => { const real = window.fetch; window.fetch = (u, o) => {
                if (new URL(String(u), location.href).pathname === '/api/board/${team}/status') return Promise.resolve(new Response(JSON.stringify({ agents: [
                    { name: 'Orchestrator', subscriber_id: 'Orchestrator', session_id: 'sid-1', agent_type: 'claude', availability: 'busy', open_tasks: 1, task_since: new Date(Date.now() - 600000).toISOString(), tasks: [{ id: 412, title: 'Promo code validation', status: 'in_progress' }] },
                    { name: 'Backend Dev', subscriber_id: 'Backend Dev', session_id: 'sid-2', agent_type: 'claude', availability: 'sleeping', reason: 'Sleeping', open_tasks: 0, tasks: [] },
                    ...['UI Designer', 'Docs Writer', 'QA Engineer', 'Release Engineer'].map((name, i) => ({ name, subscriber_id: name, session_id: 'sid-x' + i, agent_type: 'claude', availability: 'available', open_tasks: 0, tasks: [] }))
                ] }), { status: 200, headers: { 'content-type': 'application/json' } })); return real(u, o); }; return true; })()`);
            await openTeam(ev, waitFor, team); await goTab(ev, settle, 'Agents');
            await waitFor(`document.querySelectorAll('.agents-row').length === 6`, 'six agents');
            const options = await ev(`[...document.querySelector('.team-agents-body select.team-tb-select').options].map(o => [o.value, o.textContent.trim()])`);
            assert.ok(options.length >= 4 && options.some(([v]) => v === 'sleeping') && options.some(([v]) => v === 'available'), 'the compact select lists the states: ' + JSON.stringify(options));
            for (const [value, text] of options) {
                await ev(`(() => { const s = document.querySelector('.team-agents-body select.team-tb-select'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`(() => { const s = document.querySelector('.team-agents-body select.team-tb-select'); return !!s && s.value === ${JSON.stringify(value)}; })()`, width + ': ' + value + ' picked');
                await settle(150);
                const m = await ev(`(() => { const face = document.querySelector('.team-agents-body .goals-chip[data-filter="all"]'), work = document.querySelector('.team-agents-body .goals-chip[data-filter="working"]'), sel = document.querySelector('.team-agents-body select.team-tb-select');
                    const box = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, w: r.width }; }, before = getComputedStyle(face, '::before').content, after = getComputedStyle(face, '::after').content;
                    const words = before && before !== 'none' && before !== 'normal' ? JSON.parse(before) : face.textContent.trim();
                    return { words, after, text: face.textContent.trim(), face: box(face), work: box(work), sel: box(sel), focusSel: document.activeElement === sel, overflow: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                const name = await axName('.team-agents-body .goals-chip[data-filter="all"]');
                if (phone) {
                    const want = value === 'working' ? options.find(([v]) => v === 'all')[1] : text;
                    assert.equal(m.words, want, `390: picking ${text} makes the All chip say "${want}" (mock v4 "Active 4 ▾"): ${JSON.stringify(m)}`);
                    assert.ok(/▾/.test(m.after), '390: the chip keeps its ▾: ' + m.after);
                    assert.equal(name, want, `390: picking ${text}, the All chip's accessible name is "${want}" alone: not the hidden "All N" words, not the ▾ (task #22729)`);
                    assert.ok(Math.abs(m.sel.l - m.face.l) <= 1 && Math.abs(m.sel.w - m.face.w) <= 1, `390 ${text}: the transparent select covers the chip exactly: ${JSON.stringify([m.face, m.sel])}`);
                    assert.ok(m.sel.r <= m.work.l + 0.5, `390 ${text}: the select does not reach the Working chip: ${JSON.stringify([m.sel, m.work])}`);
                    assert.equal(m.overflow, false, `390 ${text}: no sideways scroll`);
                    if (value !== 'all' && value !== 'working') assert.ok(m.focusSel, `390 ${text}: focus comes back to the select (its own chip is hidden), not lost or on the Working chip`);
                } else {
                    assert.ok(/^All \d+$/.test(m.text) && m.words === m.text, `1280 ${text}: the strip's All pill keeps its words: ${JSON.stringify(m)}`);
                    assert.equal(name, m.text, `1280 ${text}: the All pill is named by its words`);
                }
                if (value === 'sleeping') await shot(`agents-chip-pick-${width}-sleeping`);
            }
        }
        console.log('PASS agents chip: a phone All chip says the state picked in its select (Sleeping 1 ▾), covered exactly by the select; 1280 All pill unchanged');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
