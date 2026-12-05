// Task #24554 replaced the chips and the select below with one State menu; the checks follow it. Before, task #22710 (QA Reviewer 2's SHOULD on task #22665): on a phone the Agents toolbar is two chips, All and Working, with the compact select laid over All.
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
            // Task #24554: the states are one "Show: <state>" menu (filter_menu.js) at both widths, in place of the chips and the select laid over All. Picking a state makes the button say it, in its words and its
            // accessible name, and the focus is back on the button after the pick (the menu closed; not lost).
            const options = await ev(`[...document.querySelectorAll('.team-agents-body .filter-menu [role=menuitemcheckbox]')].map(o => [o.dataset.filter, o.querySelector('.more-item-label').textContent.trim(), o.querySelector('.menu-item-count')?.textContent || ''])`);
            assert.ok(options.length >= 4 && options.some(([v]) => v === 'sleeping') && options.some(([v]) => v === 'available'), 'the State menu lists the states: ' + JSON.stringify(options));
            for (const [value, text] of options) {
                await ev(`document.querySelector('.team-agents-body .filter-menu-btn').focus(); document.querySelector('.team-agents-body .filter-menu-btn').click(); true`);
                await waitFor(`!document.querySelector('.team-agents-body .filter-menu [role=menu]').hidden`, width + ': the menu opens');
                await ev(`document.querySelector('.team-agents-body .filter-menu [data-filter=${JSON.stringify(value)}]').click(); true`);
                await waitFor(`document.querySelector('.team-agents-body .filter-menu')?.dataset.value === ${JSON.stringify(value)}`, width + ': ' + value + ' picked');
                await settle(150);
                const m = await ev(`(() => { const w = document.querySelector('.team-agents-body .filter-menu'), b = w.querySelector('.filter-menu-btn');
                    return { text: b.textContent.replace('expand_more', '').trim(), label: b.getAttribute('aria-label'), focus: document.activeElement === b, open: !w.querySelector('[role=menu]').hidden, overflow: document.documentElement.scrollWidth > innerWidth + 1,
                        ticked: [...w.querySelectorAll('[aria-checked=true]')].map(i => i.dataset.filter) }; })()`);
                const name = await axName('.team-agents-body .filter-menu-btn');
                assert.ok(m.text.endsWith(': ' + text) && m.label.endsWith(': ' + text), `${width}: picking ${text} makes the button say it: ${JSON.stringify(m)}`);
                assert.equal(name, m.label, `${width} ${text}: a screen reader hears the filter and its value (task #22729)`);
                assert.deepEqual(m.ticked, [value], `${width} ${text}: only the picked state is ticked`);
                assert.ok(m.focus && !m.open, `${width} ${text}: the menu closes and focus is back on its button, not lost: ${JSON.stringify(m)}`);
                assert.equal(m.overflow, false, `${width} ${text}: no sideways scroll`);
                if (value === 'sleeping') await shot(`agents-chip-pick-${width}-sleeping`);
            }
            await ev(`document.querySelector('.team-agents-body .filter-menu [data-filter=all]').click(); true`);
        }
        console.log('PASS agents State menu: the button says the state picked, in words and name, focus back on it, at 390 and 1280 (task #24554)');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
