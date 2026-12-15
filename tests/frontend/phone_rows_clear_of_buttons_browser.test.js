// Task #26866 (coral-hub's v2.1.47 screens at 390x844 in the Hub's Inbox): on a phone a row's words never run under its buttons. With two computers a row's team slot says "team · computer"; the computer words are
// a text node after the team's link, and the slot let them run on under the Answer / Review pill (Needs you). A goal head's "N to review" chip was placed at a fixed spot on the line its team and computer use (Goals).
// The check: every word drawn in a row, cut where the page cuts it (an ancestor that clips), against every button, the ⋯ and the review chip of that row: no box overlaps another. The stubbed two-computer Hub
// (helpers/hub_world.js) with the computers named as coral-hub's were, a question from each, a file for review on the goal. 390 and 360 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld } = require('./helpers/hub_world');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

// in the page: [row label, word, obstacle] for each word of `rowSel` rows that overlaps one of the row's `obstacles`
const OVERLAPS = (rowSel, obstacles) => `(() => {
    const out = [], R = r => [r.left, r.top, r.right, r.bottom].map(Math.round), hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    for (const row of document.querySelectorAll(${JSON.stringify(rowSel)})) {
        if (!row.getClientRects().length) continue;
        const obs = [...row.querySelectorAll(${JSON.stringify(obstacles)})].filter(o => o.getClientRects().length && getComputedStyle(o).visibility !== 'hidden');
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let t = walker.nextNode(); t; t = walker.nextNode()) {
            const host = t.parentElement; if (!t.textContent.trim() || !host || getComputedStyle(host).visibility === 'hidden' || obs.some(o => o.contains(host))) continue;
            const range = document.createRange(); range.selectNodeContents(t);
            for (let box of range.getClientRects()) {
                box = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
                for (let a = host; a && a !== row.parentElement; a = a.parentElement) { const cs = getComputedStyle(a); if (cs.overflowX !== 'visible') { const c = a.getBoundingClientRect(); box.left = Math.max(box.left, c.left); box.right = Math.min(box.right, c.right); } if (cs.overflowY !== 'visible') { const c = a.getBoundingClientRect(); box.top = Math.max(box.top, c.top); box.bottom = Math.min(box.bottom, c.bottom); } }
                if (box.right - box.left < 1 || box.bottom - box.top < 1) continue;
                for (const o of obs) if (hit(box, o.getBoundingClientRect())) out.push([row.querySelector('.ir-name')?.textContent.trim().slice(0, 40), t.textContent.trim().slice(0, 40), (o.className || o.tagName) + ' ' + o.textContent.trim().slice(0, 20), R(box), R(o.getBoundingClientRect())]);
            }
        }
    }
    return out; })()`;

// in the page: what of the goal head with the chip is drawn in the chip's height band (words, icons, chips); empty when the chip has its own line
const SHARES_CHIP_LINE = `(() => {
    const h = [...document.querySelectorAll('.goal-decision-head')].find(h => h.querySelector('[data-col=review] .chip')?.getClientRects().length);
    const col = h.querySelector('[data-col=review]'), c = col.querySelector('.chip').getBoundingClientRect(), out = [], band = r => Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top) > 1 && r.right - r.left > 1;
    const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const host = t.parentElement; if (!t.textContent.trim() || !host || col.contains(host) || getComputedStyle(host).visibility === 'hidden') continue;
        const range = document.createRange(); range.selectNodeContents(t);
        for (const r of range.getClientRects()) if (band(r)) out.push(t.textContent.trim().slice(0, 30));
    }
    for (const el of h.querySelectorAll('svg, img, .chip, .ir-avatar')) { // what is drawn; a button's 44 px touch area is not a line
        if (col.contains(el) || el.contains(col) || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
        if (band(el.getBoundingClientRect())) out.push((el.className?.baseVal ?? el.className) || el.tagName);
    }
    return out; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`, problems = [], shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h] of [[390, 844], [360, 780]]) {
            const at = `${w} px: `;
            await setupHubWorld({ client, Page, Emulation, width: w, height: h, mobile: true, inbox: 'native', needs: true, hubPages: true });
            await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const NAMES = ['Review server', 'Build workstation']; if (window.__computers) window.__computers.forEach((c, i) => { c.label = NAMES[i] || c.label; }); })()` });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'settings');
            await ev(`(() => { const original = window.fetch.bind(window), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
                const ask = (id, text) => ({ board: 'same-team', kind: 'ask', id, asker: 'Orchestrator', text, cut: false, at: new Date(Date.now() - id * 1000).toISOString() });
                const file = { id: 'e'.repeat(64), uri: 'coral://artifacts/' + 'e'.repeat(64), name: 'help-centre-draft.md', goal_id: 1, goal_title: 'Goal from m1', produced_by: 'Writer', media_type: 'text/markdown', available: true, provenance: 'uploaded', created_at: new Date().toISOString(), tags: ['for review'], review_question: 'Is this draft ready for the next step?' };
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href), mm = u.pathname.match(/^\\/api\\/remote\\/(m1|m2)(\\/api\\/.*)$/); if (!mm) return original(url, opts);
                    if (mm[2] === '/api/board/same-team/tasks' && u.searchParams.get('goal') === '1') return json({ tasks: [], next_cursor: '' });
                    if (mm[2] === '/api/operator-asks' && u.searchParams.get('state') === 'answered') return json({ asks: [], next_cursor: '' });
                    if (mm[2] === '/api/board/same-team/artifacts' && u.searchParams.get('goal') === '1') { const rows = mm[1] === 'm1' ? [file] : []; return json({ project: 'same-team', artifacts: rows, total: rows.length, all: rows.length, has_more: false, next_cursor: '' }); }
                    if (mm[2] === '/api/operator-asks') return json(mm[1] === 'm1' ? [ask(7, 'Which phone should we include in the final release check?')] : [ask(8, 'May we publish the reviewed help-centre draft?')]);
                    if (mm[1] === 'm1' && mm[2] === '/api/team-artifacts' && /tag=|waiting=|goal/.test(u.search)) { const page = window.__reviewFixturePage(u.href, location.href, { 'same-team': [file] }); if (page) return json(page); }
                    return original(url, opts); }; return true; })()`);
            // Needs you: each question's meta line (asker, Waiting, "team · computer") against its Answer and ⋯
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row.nl-question').length >= 2`, `${at}the two questions`, 15000);
            await ev(framesJs(6));
            await shot(`phone-rows-needs-${w}`);
            const needs = await ev(OVERLAPS('#group-table-view .nl-row', '.nl-actions .btn:not([hidden]), .ir-more, .nl-review-inline'));
            const team = await ev(`[...document.querySelectorAll('#group-table-view .nl-row.nl-question .ir-team')].map(t => t.textContent.trim())`);
            if (!team.some(t => /Review server/.test(t))) problems.push(`${at}Needs you: no row says its computer, the check proves nothing: ${JSON.stringify(team)}`);
            if (needs.length) problems.push(`${at}Needs you: words under a button: ${JSON.stringify(needs)}`);
            // Goals: the goal head's "1 to review" chip against the words of its lines
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('goals')).then(() => true)`);
            await waitFor(`[...document.querySelectorAll('.goal-decision-head [data-col=review] .chip')].some(c => c.getClientRects().length)`, `${at}a goal head with its "to review" chip`, 15000);
            await ev(framesJs(6));
            await shot(`phone-rows-goals-${w}`);
            const goals = await ev(OVERLAPS('.goal-decision-head', '[data-col=review] .chip, .ir-more, .ir-actions .btn:not([hidden])'));
            const head = await ev(`(() => { const h = [...document.querySelectorAll('.goal-decision-head')].find(h => h.querySelector('[data-col=review] .chip')?.getClientRects().length); return h.querySelector('.ir-team')?.textContent.trim() || ''; })()`);
            if (!/·/.test(head)) problems.push(`${at}Goals: the head with the chip shows no "team · computer" line, the check proves nothing: ${JSON.stringify(head)}`);
            if (goals.length) problems.push(`${at}Goals: words under the chip or a button: ${JSON.stringify(goals)}`);
            // the chip has a line of its own: no other word, button or mark of the head shares its height band
            const shared = await ev(SHARES_CHIP_LINE);
            if (shared.length) problems.push(`${at}Goals: the "to review" chip shares its line with: ${JSON.stringify(shared)}`);
            const wide = await ev(`document.documentElement.scrollWidth - innerWidth`);
            if (wide > 0) problems.push(`${at}the page is ${wide} px wider than the screen`);
        }
        assert.equal(problems.join('\n'), '', 'phone rows keep their words clear of their buttons');
        console.log('PASS phone_rows_clear_of_buttons: Needs you and Goals rows at 390 and 360 px');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
