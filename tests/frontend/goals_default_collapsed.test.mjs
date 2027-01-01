// Task #30575: Goals ledger defaults to all goals collapsed on open (both Inbox -> Goals and Team -> Goals),
// preserves user-toggled fold state across redraws/refreshes, and reflects collapsed default in Expand all / Collapse all.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const dom = installDom({ mode: 'local' });
const fetchPaths = [];
globalThis.fetch = window.fetch = async url => {
    const p = new URL(String(url), 'https://coral.example').pathname;
    fetchPaths.push(p);
    if (/\/tasks$/.test(p)) return Response.json({ tasks: [{ id: 101, title: 'Verify fold', status: 'in_progress', assigned_to: 'Dev', updated_at: '2026-12-31T00:00:00Z' }], next_cursor: '' });
    if (/\/artifacts$/.test(p)) return Response.json({ artifacts: [], next_cursor: '' });
    if (p === '/api/operator-asks') return Response.json({ asks: [], next_cursor: '' });
    return Response.json({});
};
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
const makeGoals = (team, count) => Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    board_id: team,
    title: `Goal ${i + 1}`,
    outcome: `Outcome ${i + 1}`,
    done_when: `Done ${i + 1}`,
    state: 'active',
    updated_at: `2026-12-31T0${i}:00:00Z`,
    rollup: { done: 0, active: 1, blocked: 0, queued: 0 },
}));
const foldStates = root => [...root.querySelectorAll('.goal-decision-card')].map(c => ({
    id: c.querySelector('.goal-decision-head')?.dataset.goalId,
    collapsedClass: c.classList.contains('is-collapsed'),
    headExpanded: c.querySelector('.goal-decision-head')?.getAttribute('aria-expanded'),
    toggleExpanded: c.querySelector('.goal-decision-toggle')?.getAttribute('aria-expanded'),
    bodyHidden: c.querySelector('.goal-decision-body')?.hidden,
}));

try {
    const { goalTracker } = await importUi('goal_decisions');
    const { mountFoldAll } = await importUi('inbox_fold_all');

    // 1. Inbox -> Goals (teamPage: false) starts with ALL goals collapsed and triggers no eager task/artifact fetches
    const host = document.getElementById('group-table-view') || Object.assign(document.createElement('div'), { id: 'group-table-view' });
    for (let p = host; p; p = p.parentElement) p.hidden = false;
    host.replaceChildren();
    if (!host.isConnected) document.body.append(host);
    const toolbar = document.createElement('div');
    toolbar.className = 'inbox-folder-toolbar';
    const row = document.createElement('div');
    row.className = 'list-bar-search-row';
    const filters = document.createElement('button');
    filters.className = 'list-bar-toggle';
    row.append(filters);
    toolbar.append(row);
    host.append(toolbar);

    const opened = [];
    const inboxGoals = makeGoals('inbox-team', 4);
    let tracker = goalTracker({
        goals: inboxGoals,
        teamOf: () => 'inbox-team',
        openGoal: g => opened.push(g.id),
        openTeam: () => {},
        openFile: () => {},
    });
    host.append(tracker);
    await tick(30);

    const initialInbox = foldStates(tracker);
    assert.equal(initialInbox.length, 4, 'renders all four Inbox goals');
    assert.ok(
        initialInbox.every(s => s.collapsedClass && s.headExpanded === 'false' && s.toggleExpanded === 'false' && s.bodyHidden === true),
        `every Inbox goal must start collapsed on open: ${JSON.stringify(initialInbox)}`,
    );
    assert.equal(fetchPaths.filter(p => /\/(tasks|artifacts)$/.test(p)).length, 0, `collapsed goals must not eagerly fetch tasks/artifacts: ${JSON.stringify(fetchPaths)}`);

    // 2. Expand all / Collapse all reflects collapsed default ('Expand all'), expands all, and collapses all cleanly
    const foldAllBtn = mountFoldAll(toolbar);
    foldAllBtn.sync();
    assert.equal(foldAllBtn.hidden, false, 'fold-all button is shown for collapsible Goals list');
    assert.equal(foldAllBtn.getAttribute('aria-label'), 'Expand all', 'all collapsed shows Expand all');
    assert.equal(foldAllBtn.querySelector('.material-icons')?.textContent, 'unfold_more', 'Expand all uses unfold_more icon');

    foldAllBtn.click();
    await tick(30);
    assert.ok(foldStates(tracker).every(s => !s.collapsedClass && s.headExpanded === 'true' && s.toggleExpanded === 'true' && s.bodyHidden === false), 'Expand all opens every goal');
    assert.equal(foldAllBtn.getAttribute('aria-label'), 'Collapse all', 'all open shows Collapse all');
    assert.equal(foldAllBtn.querySelector('.material-icons')?.textContent, 'unfold_less', 'Collapse all uses unfold_less icon');

    foldAllBtn.click();
    await tick(30);
    assert.ok(foldStates(tracker).every(s => s.collapsedClass && s.headExpanded === 'false' && s.toggleExpanded === 'false' && s.bodyHidden === true), 'Collapse all folds every goal back');
    assert.equal(foldAllBtn.getAttribute('aria-label'), 'Expand all', 'back to Expand all after collapsing');

    // 3. Clicking a goal row toggles it open and remembers fold state across refresh/rebuild
    tracker.querySelector('.goal-decision-head[data-goal-id="2"]').click();
    await tick(30);
    assert.deepEqual(foldStates(tracker).map(s => s.headExpanded), ['false', 'true', 'false', 'false'], 'clicking goal #2 expands only goal #2');
    assert.ok(fetchPaths.some(p => /\/tasks$/.test(p)), 'expanding a goal loads its tasks');

    // Rebuild tracker with updated titles (simulating refresh): goal #2 stays expanded, others stay collapsed
    const refreshedGoals = inboxGoals.map(g => ({ ...g, title: `${g.title} (refreshed)` }));
    const nextTracker = goalTracker({
        goals: refreshedGoals,
        teamOf: () => 'inbox-team',
        openGoal: g => opened.push(g.id),
        openTeam: () => {},
        openFile: () => {},
    });
    tracker.replaceWith(nextTracker);
    tracker = nextTracker;
    await tick(30);
    assert.deepEqual(foldStates(tracker).map(s => s.headExpanded), ['false', 'true', 'false', 'false'], 'refresh preserves user-expanded goal #2 and keeps others collapsed');

    // Clicking title still opens goal detail cleanly
    tracker.querySelector('.goal-decision-head[data-goal-id="1"] .ir-name').click();
    assert.deepEqual(opened, [1], 'clicking goal title opens goal #1');
    assert.deepEqual(foldStates(tracker).map(s => s.headExpanded), ['false', 'true', 'false', 'false'], 'opening a goal via title does not alter fold states');

    // Re-collapsing goal #2 is also remembered across rebuild
    tracker.querySelector('.goal-decision-head[data-goal-id="2"]').click();
    const afterCollapse = goalTracker({
        goals: refreshedGoals,
        teamOf: () => 'inbox-team',
        openGoal: g => opened.push(g.id),
        openTeam: () => {},
        openFile: () => {},
    });
    tracker.replaceWith(afterCollapse);
    await tick(20);
    assert.deepEqual(foldStates(afterCollapse).map(s => s.headExpanded), ['false', 'false', 'false', 'false'], 're-collapsing goal #2 persists across refresh');

    // 4. Team -> Goals (teamPage: true) also starts with all goals collapsed
    const teamTracker = goalTracker({
        goals: makeGoals('team-only', 3),
        teamOf: () => 'team-only',
        openGoal: () => {},
        openTeam: () => {},
        openFile: () => {},
        teamPage: true,
    });
    document.body.append(teamTracker);
    await tick(20);
    const initialTeam = foldStates(teamTracker);
    assert.equal(initialTeam.length, 3, 'renders all three Team goals');
    assert.ok(
        initialTeam.every(s => s.collapsedClass && s.headExpanded === 'false' && s.toggleExpanded === 'false' && s.bodyHidden === true),
        `every Team goal must start collapsed on open: ${JSON.stringify(initialTeam)}`,
    );

    console.log('PASS goals_default_collapsed: Inbox and Team goals default collapsed, fold state persists across refresh, Expand all/Collapse all and title navigation intact');
} catch (e) {
    console.error(e);
    process.exitCode = 1;
} finally {
    dom.window.close();
    setTimeout(() => process.exit(process.exitCode || 0), 50).unref?.();
}
