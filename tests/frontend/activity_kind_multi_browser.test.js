// Activity's kinds (#16087; inbox mock v4 and the Orchestrator's ruling on task #22621): the bar is search, Group by, one Important toggle and the Filters icon; the five kinds are a section of the Filters
// panel with their counts, several at once. A kind that is on is a chip and counts on the Filters icon (nothing narrows the list unseen), the counts stay what they were, and the choice is kept for a reload
// as the filters are. The record is stubbed in the page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const open = async (w, theme, keep) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w < 500 }); await Emulation.setTouchEmulationEnabled({ enabled: w < 500 });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(async () => {
            const prefix = window.__coralStatic || '/static/', ago = m => new Date(Date.now() - m * 60000).toISOString(), json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }));
            const row = (id, action, item_kind, item_id, title, note) => ({ id, at: ago(id), team: 'tm', action, item_kind, item_id: String(item_id), title, note, source: 'dashboard' });
            const rows = [row(7, 'answer', 'question', 7, 'Ship it?', 'yes'), row(6, 'task_complete', 'task', 12, 'Ship release', ''), row(5, 'prompt_allow', 'agent', 'claude-ada', 'claude-ada', 'Yes, once'), row(4, 'prompt_reject', 'agent', 'claude-bob', 'claude-bob', 'No'), row(3, 'chat_send', 'chat', 'board:tm', 'tm', 'hello'), row(2, 'approve', 'file', 'a'.repeat(64), 'plan.md', ''), row(1, 'file_star', 'file', 'b'.repeat(64), 'notes.md', '')];
            const original = window.fetch;
            window.fetch = (url, opts = {}) => new URL(String(url), location.origin).pathname === '/api/activity' ? json({ actions: rows, check: { intact: true, rows: rows.length } }) : original(url, opts);
            ${keep ? '' : "localStorage.setItem('coral-inbox-activity-filters', JSON.stringify({ important: false }));"} // Everything, as a browser that kept the earlier default has it (Important is the default of a browser that kept nothing, #19149)
            const m = await import(prefix + 'settings_core.js'); m.applyTheme('${theme}');
            window.switchNavTab('hub-inbox');
            await (await import(prefix + 'inbox_sidebar.js')).openInboxGroup('activity');
        })()`);
        await waitFor(`document.querySelectorAll('#group-table-view .al-row').length > 0`, 'the record is drawn');
    };
    const rowsNow = () => ev(`document.querySelectorAll('#group-table-view .al-row').length`);
    const panelOpen = () => ev(`!!document.querySelector('.al-kind-field') && !!document.querySelector('.al-kind-field').getClientRects().length`);
    const openPanel = async () => { if (await panelOpen()) return; assert.ok(await ev(`(() => { const b = document.querySelector('.al-bar .list-bar-toggle'); if (!b || !b.getClientRects().length) return false; b.click(); return true; })()`), 'the Filters icon is there to press'); await waitFor(`!!document.querySelector('.al-kind-field')?.getClientRects().length`, 'the Filters panel shows the Kind section'); };
    const kinds = () => ev(`[...document.querySelectorAll('.al-kind-field label[data-kind]')].map(l => ({ text: l.querySelector('.al-kind-label').textContent.trim() + ' ' + l.querySelector('.al-kind-count').textContent.trim(), on: l.querySelector('input').checked }))`);
    const tick = async word => { await openPanel(); assert.ok(await ev(`(() => { const l = [...document.querySelectorAll('.al-kind-field label[data-kind]')].find(x => x.textContent.trim().startsWith(${JSON.stringify(word)})); if (!l) return false; l.querySelector('input').click(); return true; })()`), `the ${word} box is there`); await ev(framesJs(4)); };
    const chipText = () => ev(`[...document.querySelectorAll('.al-bar :is(.list-bar-chip, .team-tb-chip)')].filter(e => e.getClientRects().length).map(e => e.textContent.replace(/\\s+/g, ' ').replace(/\u00d7$/, '').trim()).join('|')`); // without the chip's remove mark
    const badge = () => ev(`(() => { const b = document.querySelector('.al-bar .list-bar-toggle .display-badge'); return b && !b.hidden ? b.textContent : ''; })()`);
    const clipped = () => ev(`(() => { const bar = document.querySelector('.inbox-folder-toolbar'), br = bar.getBoundingClientRect(), out = []; for (const e of bar.querySelectorAll('.al-important, .al-visible-group, .list-bar-search-wrap, .list-bar-toggle')) if (e.getClientRects().length) { const r = e.getBoundingClientRect(); if (r.right > br.right + 1 || r.left < br.left - 1) out.push(e.className); } return out; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, theme] of [[1440, 'dark'], [1440, 'light'], [1100, 'dark'], [900, 'light'], [768, 'dark'], [390, 'dark'], [390, 'light']]) {
            const tag = `${w}-${theme}`, phone = w < 768;
            await open(w, theme, false);
            assert.equal(await rowsNow(), 6, `${tag}: with Important off all six show (a send to an agent is in the record but not a row, #18466)`);
            assert.equal(await ev(`!!document.querySelector('.team-tb-pills')?.getClientRects().length`), false, `${tag}: the seven tabs are gone`);
            assert.equal(await ev(`!!document.querySelector('.al-switch, .al-kind-menu, #inbox-activity-kind')`), false, `${tag}: no Important | Everything switch and no Kind button on the bar (mock v4)`);
            await openPanel();
            const counts = (await kinds()).map(i => i.text);
            assert.ok(counts.length === 5 && counts.some(t => /^Permissions \d+$/.test(t)), `${tag}: the panel has the five kinds, each with its count: ${JSON.stringify(counts)}`);
            assert.equal(await badge(), '', `${tag}: no kind on, no badge`);
            await tick('Words sent'); await tick('Permissions');
            assert.equal(await rowsNow(), 2, `${tag}: the two kinds' rows (two permissions; the word has no row, #18466)`);
            assert.deepEqual((await kinds()).map(i => i.text), counts, `${tag}: the counts do not move with the choice`);
            assert.ok(await panelOpen(), `${tag}: the panel stays open while kinds are ticked`);
            const edge = await ev(`(() => { const l = document.querySelector('.al-kind-field label[data-kind]'), c = l.querySelector('.al-kind-count'); return { right: Math.round(l.getBoundingClientRect().right - c.getBoundingClientRect().right), grey: getComputedStyle(c).color !== getComputedStyle(l).color }; })()`);
            assert.ok(edge.right <= 2 && edge.grey, `${tag}: the count sits at the line's right end in grey: ${JSON.stringify(edge)}`);
            await shot(`kinds-panel-open-${tag}`);
            assert.equal(await badge(), '1', `${tag}: the Filters icon counts the kinds as one filter that is on`);
            if (!phone) assert.equal(await chipText(), 'Kind: 2 kinds', `${tag}: a chip says the kinds are on`);
            if (w >= 1100) { const g = await ev(`(() => { const r = e => document.querySelector('.al-bar ' + e)?.getBoundingClientRect(); return { group: Math.round(r('.al-visible-group').right), imp: Math.round(r('.al-important').left) }; })()`); assert.ok(g.imp >= g.group && g.imp - g.group <= 24, `${tag}: with a chip on, Important still sits right after Group by in the left cluster of row 2 (task #23103's layout): ${JSON.stringify(g)}`); }
            assert.deepEqual(await clipped(), [], `${tag}: nothing in the top line is cut`);
            const heights = await ev(`[...document.querySelectorAll('.al-bar :is(.list-bar-toggle, .al-visible-group > button, .al-important)')].filter(b => b.getClientRects().length).map(b => [b.className, Math.round(b.getBoundingClientRect().height)])`);
            assert.ok(heights.length >= 2 && heights.every(([, h]) => h >= (phone ? 44 : 28)), `${tag}: the controls are ${phone ? '44 px' : 'a normal height'}: ${JSON.stringify(heights)}`);
            await shot(`kinds-two-${tag}`);
            await tick('Words sent'); assert.equal(await rowsNow(), 2, `${tag}: Permissions alone`);
            if (!phone) assert.equal(await chipText(), 'Kind: Permissions', `${tag}: the chip names the one kind`);
            await tick('Permissions'); assert.equal(await rowsNow(), 6, `${tag}: no kind ticked is every kind`); assert.equal(await badge(), '', `${tag}: and the badge goes`);
            await tick('Files'); await tick('Decisions'); // the choice is kept: a reload brings the same kinds back
            const kept = await ev(`JSON.parse(localStorage.getItem('coral-inbox-activity-filters') || '{}')`);
            assert.deepEqual([...(kept.kind || [])].sort(), ['decisions', 'files'], `${tag}: kept in the browser: ${JSON.stringify(kept)}`);
            const before = await rowsNow();
            await open(w, theme, true);
            assert.equal(await badge(), '1', `${tag}: after a reload the kept kinds show on the Filters icon, so nothing narrows the list unseen`);
            assert.equal(await rowsNow(), before, `${tag}: and the same rows`);
            await openPanel();
            assert.deepEqual((await kinds()).filter(k => k.on).map(k => k.text.split(' ')[0]), ['Decisions', 'Files'], `${tag}: and the same boxes are ticked`);
            if (phone) { await ev(`document.querySelector('.al-kind-field [data-al-show=important]').click(); true`); await ev(framesJs(4)); assert.equal(await ev(`document.querySelector('.al-kind-field [data-al-show=important]').checked`), true, `${tag}: Important only is on`); }
            else { await ev(`document.querySelector('.al-bar .al-important').click(); true`); await ev(framesJs(4)); assert.equal(await ev(`document.querySelector('.al-bar .al-important').getAttribute('aria-pressed')`), 'true', `${tag}: Important is on`); }
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
