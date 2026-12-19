// Task #27813 (Gemini Beta Tester, v2.1.52 Team view H2): the On a task / No task / Sleeping headings of an open team fold and unfold, but their caret was display:none, so a folded section
// looked the same as an open one, and the Teams view's Sleeping toggle had no caret at all. Each heading now shows a caret that points right when folded and down when open, in step with
// aria-expanded. 1280, light and dark. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { openTeams } = require('./helpers/teams_keyboard_setup');
(async () => {
    const h = await connect(), { client, Page, ev, waitFor } = h;
    const shot = require('./helpers/browser_shot')(Page);
    const carets = `[...document.querySelectorAll('#live-sessions-list .desktop-team-row .status-head-toggle')].filter(b => b.getClientRects().length).map(b => { const c = b.querySelector('.status-caret'), s = c && getComputedStyle(c), r = c && c.getBoundingClientRect(), n = b.querySelector('.status-name').getBoundingClientRect();
        return { name: b.querySelector('.status-name').textContent.trim(), expanded: b.getAttribute('aria-expanded'), caret: !!c, shown: !!c && s.display !== 'none' && r.width > 0 && r.height > 0, down: !!c && parseFloat(s.borderTopWidth) > 0 && s.borderTopColor === s.color, right: !!c && parseFloat(s.borderLeftWidth) > 0 && s.borderLeftColor === s.color, before: !!c && r.right <= n.left, mid: !!c && Math.abs((r.top + r.bottom) / 2 - (n.top + n.bottom) / 2), x: n.left, caretX: r ? r.left : null, teamX: (t => { const g = document.createRange(); g.selectNodeContents(t); return g.getBoundingClientRect().left; })(b.closest('.desktop-team-row').querySelector('.desktop-team-head strong')) }; })`;
    try {
        for (const theme of ['dark', 'light']) {
            await openTeams(h);
            await ev(`(() => { document.documentElement.dataset.theme = '${theme}'; return true; })()`); await ev(framesJs(2));
            const at = theme + ': ';
            let all = await ev(carets);
            assert.deepEqual(all.map(c => c.name), ['On a task', 'Sleeping', 'On a task', 'No task', 'Sleeping'], at + 'the headings of both teams ' + JSON.stringify(all));
            for (const c of all) {
                assert.ok(c.caret && c.shown && c.before, at + c.name + ' shows a caret before its name ' + JSON.stringify(c));
                assert.ok(c.mid <= 3, at + c.name + ': the caret sits on the name line ' + JSON.stringify(c));
                assert.ok(c.expanded === 'true' ? c.down && !c.right : c.right && !c.down, at + c.name + ': the caret follows aria-expanded=' + c.expanded + ' ' + JSON.stringify(c));
            }
            const xs = all.map(c => c.x); assert.ok(Math.max(...xs) - Math.min(...xs) <= 0.5, at + 'every heading name starts at the same x, folded or open ' + JSON.stringify(xs));
            // the caret starts where its team's name starts, not in the gutter (Operator, task #27879); the agent rows stay where they were (#23884: the name 3 px in from the team name), so a heading's words sit right of its rows' names
            for (const c of all) assert.ok(Math.abs(c.caretX - c.teamX) <= 0.5, at + c.name + ': the caret starts at the team name x ' + JSON.stringify(c));
            const rowsX = await ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-agents .session-group-item')].filter(e => e.getClientRects().length).map(e => { const t = e.closest('.desktop-team-row').querySelector('.desktop-team-head strong'), r = document.createRange(), q = document.createRange(); r.selectNodeContents(e.querySelector('.session-label-name, .sln-head')); q.selectNodeContents(t); return Math.round((r.getBoundingClientRect().left - q.getBoundingClientRect().left) * 10) / 10; })`);
            assert.ok(rowsX.length >= 2 && rowsX.every(d => Math.abs(d - 3) <= 1), at + 'the agent names stay 3 px in from the team name ' + JSON.stringify(rowsX));
            if (theme === 'dark') await shot('team-section-carets-1280-dark'); else await shot('team-section-carets-1280-light');
            // fold the first On a task, unfold the first Sleeping: each caret turns with it
            await ev(`(document.querySelector('#live-sessions-list .desktop-team-row .status-sub .status-head-toggle').click(), true)`);
            await waitFor(`(${carets})[0]?.expanded === 'false'`, at + 'On a task folds', 4000);
            await ev(`([...document.querySelectorAll('#live-sessions-list .desktop-team-row .status-head-toggle')].find(b => b.querySelector('.status-name').textContent.trim() === 'Sleeping').click(), true)`);
            await waitFor(`(${carets}).find(c => c.name === 'Sleeping')?.expanded === 'true'`, at + 'Sleeping opens', 4000);
            await ev(framesJs(2));
            all = await ev(carets);
            assert.ok(all[0].right && !all[0].down, at + 'folded On a task points right ' + JSON.stringify(all[0]));
            const xs2 = all.map(c => c.x); assert.ok(Math.max(...xs2) - Math.min(...xs2) <= 0.5, at + 'every heading name starts at the same x, folded or open ' + JSON.stringify(xs2));
            for (const c of all) assert.ok(Math.abs(c.caretX - c.teamX) <= 0.5, at + c.name + ' after the toggle: the caret starts at the team name x ' + JSON.stringify(c));
            const sl = all.find(c => c.name === 'Sleeping');
            assert.ok(sl.down && !sl.right, at + 'open Sleeping points down ' + JSON.stringify(sl));
            if (theme === 'dark') await shot('team-section-carets-1280-dark-folded');
            await ev(`(() => { localStorage.clear(); return true; })()`);
        }
        // touch (UI Accessibility, task #27917): a coarse pointer widens --sb-name to 48px for the 44 px chevron, so the heading starts 14 px further right; its caret must still start at the team name, open and folded
        await h.Emulation.setTouchEmulationEnabled({ enabled: true });
        try {
            await openTeams(h);
            assert.equal(await ev(`matchMedia('(pointer: coarse)').matches`), true, 'touch: the page sees a coarse pointer');
            let all = await ev(carets);
            assert.deepEqual(all.map(c => c.name), ['On a task', 'Sleeping', 'On a task', 'No task', 'Sleeping'], 'touch: the headings of both teams ' + JSON.stringify(all));
            for (const c of all) assert.ok(c.caret && c.shown && c.before && Math.abs(c.caretX - c.teamX) <= 0.5, 'touch: ' + c.name + ': the caret starts at the team name x ' + JSON.stringify(c));
            await shot('team-section-carets-1280-touch');
            await ev(`(document.querySelector('#live-sessions-list .desktop-team-row .status-sub .status-head-toggle').click(), true)`);
            await waitFor(`(${carets})[0]?.expanded === 'false'`, 'touch: On a task folds', 4000);
            await ev(framesJs(2));
            all = await ev(carets);
            const xs = all.map(c => c.x); assert.ok(Math.max(...xs) - Math.min(...xs) <= 0.5, 'touch: every heading name starts at the same x, folded or open ' + JSON.stringify(xs));
            for (const c of all) assert.ok(Math.abs(c.caretX - c.teamX) <= 0.5, 'touch: ' + c.name + ' after the toggle: the caret starts at the team name x ' + JSON.stringify(c));
            await ev(`(() => { localStorage.clear(); return true; })()`);
        } finally { await h.Emulation.setTouchEmulationEnabled({ enabled: false }); }
        // the Agents view keeps its headings without a caret: the ask is the Teams view (UI Accessibility, round 1)
        await openTeams(h, 1280, 'agents');
        const agentsView = await ev(`[...document.querySelectorAll('#live-sessions-list .status-head-toggle')].filter(b => b.getClientRects().length).map(b => { const c = b.querySelector('.status-caret'); return { name: b.querySelector('.status-name')?.textContent.trim(), caret: !!c && getComputedStyle(c).display !== 'none' }; })`);
        assert.ok(agentsView.length >= 2, 'the Agents view draws its headings ' + JSON.stringify(agentsView));
        assert.ok(agentsView.every(c => !c.caret), 'no caret in the Agents view headings ' + JSON.stringify(agentsView));
    } finally { await client.close(); }
    console.log('PASS Teams view section headings: a caret at the team name x before On a task / No task / Sleeping that points right folded and down open, light and dark, and on touch');
})().catch(e => { console.error(e); process.exit(1); });
