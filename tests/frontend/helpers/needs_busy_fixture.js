// A busy Needs you, the shape Beta Tester 1 measured on the v2.1.49 desktop walk (task #27014, M1; the freeze is task #27041 and task #27105): 8 teams, 230 questions at the start (most of them
// several lines with numbered points, the words of Coral's glossary in them: slice, gate, pick list, flake...), 40 files for review and goal cards, about 14,000 nodes on the page and a list about
// 25,000 px tall at 1280, and agents asking again about every 2 s. Shared by the glossary suites (task #27041) and the Needs you layout suites (task #27105), so both measure one board.
//   const busy = require('./helpers/needs_busy_fixture');
//   const teams = busy.teamNames();                      // real boards (subscribed through the page): the glossary is read from the server for each
//   await busy.setup(ev, waitFor, teams);                // after coralReady: fakes the questions, files and goals, opens Inbox > Needs you, waits for every row
//   await busy.startAsking(ev);                          // a new question every 2 s, read as a live post is (refreshOperatorAsks(true))
//   const ms = await busy.longTasks(ev);                 // the long tasks since the last call (PerformanceObserver 'longtask')
//   finally { await busy.stopAsking(ev); await busy.removeTeams(ev, teams); }
'use strict';
const { removeBoards } = require('./board_cleanup');

const QUESTIONS = 230, FILES = 40, ASK_EVERY_MS = 2000;
const teamNames = (stamp = Date.now().toString(36)) => ['Shop site', 'Docs team', 'Release crew', 'Mobile app', 'Data jobs', 'Hub bridge', 'Billing', 'Design'].map(t => `${t.toLowerCase().replace(/ /g, '-')}-${stamp}`);

// The page side: questions and files built from a seed, so every run and both widths draw the same list.
const PAGE = `(() => {
    const T = window.__needsBusy, now = Date.now(), ago = m => new Date(now - m * 60000).toISOString();
    const askers = ['Orchestrator', 'Frontend Dev', 'Backend Dev', 'QA', 'DevOps', 'Writer', 'Designer', 'Security Reviewer'];
    const words = ['slice', 'gate', 'fail-fast', 'pick list', 'batch', 'flake', 'MUST', 'red-first', 'golden', 'census', 'start bytes', 'provenance', 'release branch', 'mover', 'mutant'];
    const areas = ['checkout form', 'sign-in page', 'release notes', 'phone layout', 'nightly export', 'Hub link', 'invoice email', 'colour tokens', 'search box', 'upload flow'];
    const goals = T.teams.flatMap((b, t) => [0, 1, 2].map(k => ({ id: 100 + t * 3 + k, board_id: b, title: areas[(t + k) % areas.length].replace(/^./, c => c.toUpperCase()) + ': ' + ['ship the redesign', 'no regressions', 'faster on a phone'][k], state: 'active', rollup: { total: 9, done: 3 + k, active: 6 - k }, updated_at: ago(30 + t * 7 + k) })));
    const w = (i, k) => words[(i * 7 + k * 3) % words.length];
    const text = i => {
        const area = areas[i % areas.length], n = 2 + i % 9;
        if (i % 5 === 0) return '@Operator Is the ' + w(i, 0) + ' for the ' + area + ' good to land (task #' + (27000 + i) + ')?';
        const lines = ['@Operator ' + ['Decision needed', 'Your call', 'Approve or send back', 'Which way'][i % 4] + ' on the ' + area + ' (task #' + (27000 + i) + ', ' + w(i, 0) + ' ' + (i % 3 ? 'is green' : 'failed once') + ').',
            '1. The ' + w(i, 1) + ' ran ' + n + ' times; the last ' + w(i, 2) + ' on the ' + area + ' took ' + (40 + i % 50) + ' min.',
            '2. The ' + w(i, 3) + ' says the ' + area + ' is ' + ['fine', 'slow on a phone', 'one MUST short', 'waiting on review'][i % 4] + '; the ' + w(i, 4) + ' is ' + (i % 2 ? 'open' : 'closed') + '.',
            '3. Recommend: ' + ['land it in this batch', 'hold it for the next release branch', 'split it into a slice per screen', 'rerun the fail-fast first'][i % 4] + ', then put it on the pick list.'];
        if (i % 2) lines.splice(2, 1); // about half of them two points, like an agent's usual ask
        if (i % 4 === 1) lines.splice(1, 1);
        if (i % 6 === 1) lines.push('4. If you say no, the ' + w(i, 5) + ' goes back to ' + askers[(i + 3) % askers.length] + ' and the gate waits about ' + (20 + i % 40) + ' min.');
        return lines.join('\\n');
    };
    const ask = (i, minutes) => {
        const t = i % T.teams.length, g = goals[t * 3 + i % 3], onGoal = i % 5 !== 4;
        return { kind: 'ask', board: T.teams[t], id: 50000 + i, asker: askers[i % askers.length], text: text(i), at: ago(minutes),
            ...(onGoal ? { goal_id: g.id, goal_title: g.title } : {}), ...(onGoal && i % 2 ? { task_id: 30000 + (i % 60), task_title: 'The ' + w(i, 2) + ' for the ' + areas[i % areas.length] } : {}),
            buttons: i % 3 === 0 ? [{ id: 1, label: 'Approve', action: 'reply', state: 'pending' }, { id: 2, label: 'Send back', action: 'reply', state: 'pending' }] : [] };
    };
    T.asks = Array.from({ length: T.questions }, (_, i) => ask(i, 3 + i * 4));
    T.next = T.questions;
    T.ask = () => { T.asks.unshift(ask(T.next++, 0)); };
    const kinds = [['text/markdown', '.md'], ['text/html', '.html'], ['image/png', '.png'], ['text/csv', '.csv']];
    T.files = {};
    for (let i = 0; i < T.fileCount; i++) {
        const t = i % T.teams.length, g = goals[t * 3 + i % 3], [mt, ext] = kinds[i % kinds.length], hex = (0xa000 + i).toString(16).padStart(64, '0');
        (T.files[T.teams[t]] ||= []).push({ id: hex, uri: 'coral://artifacts/' + hex, name: areas[i % areas.length].replace(/ /g, '-') + '-' + w(i, 1).replace(/ /g, '-') + '-' + i + ext, media_type: mt, size: 2000 + i * 37,
            goal_id: g.id, goal_title: g.title, produced_by: askers[i % askers.length], created_at: ago(10 + i * 23), tags: ['for review'], available: true, version: 1 + i % 3,
            review_question: 'Is the ' + w(i, 0) + ' for the ' + areas[i % areas.length] + ' right? The ' + w(i, 3) + ' passed; the ' + w(i, 4) + ' is on the pick list.' });
    }
    T.goals = goals;
    T.reads = 0;
    const real = window.fetch;
    window.fetch = (u, o = {}) => {
        const url = new URL(String(u), location.href), p = url.pathname;
        if (p === '/api/operator-asks') { T.reads++; return Promise.resolve(Response.json(T.asks)); }
        if (p === '/api/goals') return Promise.resolve(Response.json({ goals: T.goals }));
        if (p === '/api/team-artifacts') { const page = window.__reviewFixturePage(u, location.href, T.files); if (page) return Promise.resolve(Response.json(page)); }
        return real(u, o);
    };
    T.long = []; T.observer = new PerformanceObserver(l => T.long.push(...l.getEntries().map(e => Math.round(e.duration)))); T.observer.observe({ type: 'longtask', buffered: false });
    return true;
})()`;

/** Subscribe the teams (real boards, so the server answers their glossaries), fake the questions, files and goals, open Inbox > Needs you and wait until every question is on the page. */
async function setup(ev, waitFor, teams, { questions = QUESTIONS, files = FILES } = {}) {
    for (const b of teams) await ev(`fetch('/api/board/${encodeURIComponent(b)}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Writer',job_title:'Writer'})}).then(r=>r.status)`);
    await ev(`(() => { localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-needs-filters'); window.__needsBusy = { teams: ${JSON.stringify(teams)}, questions: ${questions}, fileCount: ${files} }; T.state.settings = { ...T.state.settings, inbox_welcome: 'off' }; return true; })()`);
    await ev(PAGE);
    await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>import((window.__coralStatic||'/static/')+'inbox_tab.js')).then(m=>m.selectInboxTab('needs')).then(()=>true)`);
    await waitFor(`document.querySelectorAll('.needs-ledger .nl-question').length >= ${questions}`, `Needs you: ${questions} questions`, 60000, `JSON.stringify({ q: document.querySelectorAll('.needs-ledger .nl-question').length, rows: document.querySelectorAll('.needs-ledger [data-needs-key]').length, reads: window.__needsBusy.reads, text: document.querySelector('.needs-ledger')?.innerText.slice(0, 400) })`);
}

/** A new question every 2 s, read the way a live post makes the page read them (refreshOperatorAsks(true)). */
const startAsking = (ev, every = ASK_EVERY_MS) => ev(`(() => { const T = window.__needsBusy; clearInterval(T.timer); T.timer = setInterval(() => { T.ask(); import((window.__coralStatic||'/static/')+'operator_asks.js').then(m => m.refreshOperatorAsks(true)); }, ${every}); return true; })()`);
const stopAsking = ev => ev(`(() => { const T = window.__needsBusy; if (T) clearInterval(T.timer); return true; })()`).catch(() => {});
/** The long tasks (ms) since the last call. */
const longTasks = ev => ev(`(() => { const T = window.__needsBusy; T.long.push(...T.observer.takeRecords().map(e => Math.round(e.duration))); const out = T.long; T.long = []; return out; })()`);
/** What the board looks like: nodes on the page, the list's height, rows. */
const shape = ev => ev(`(() => { const s = document.getElementById('group-table-view'); return { nodes: document.getElementsByTagName('*').length, height: s ? s.scrollHeight : 0, questions: document.querySelectorAll('.needs-ledger .nl-question').length, files: document.querySelectorAll('.needs-ledger .nl-file').length, terms: document.querySelectorAll('.needs-ledger .glossary-word').length }; })()`);
const removeTeams = (ev, teams) => removeBoards(ev, teams);

module.exports = { QUESTIONS, FILES, ASK_EVERY_MS, teamNames, setup, startAsking, stopAsking, longTasks, shape, removeTeams };
