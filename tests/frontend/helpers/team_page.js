// What the team page (the one team page, #7453; UI/UX's doc 7aa984fe and mock 896e13f3, and the text spec for coral-hub) is looked up by in the team_page_* suites: roles and accessible names, never an id or a class.
// install(ev) puts window.__tp in the page: page() is the main region that holds the team's h1, tablist() its tablist named "Team", tabs() its tabs, find(sel, rx) a visible control in the page (not in the sidebar or the
// detail pane), sidebar() the aside named "Agents", pane() the aside named "Details". It builds on helpers/new_agent.js (its __na has name, text, vis, box).
const na = require('./new_agent');
const SOURCE = `(() => {
    const A = window.__na;
    const main = () => [...document.querySelectorAll('main, [role=main]')].filter(A.vis).find(m => [...m.querySelectorAll('h1')].some(A.vis) || (m.querySelector('#team-page-view') && A.vis(m.querySelector('#team-page-view')) && getComputedStyle(m.querySelector('#team-page-head')).display === 'none')) || null; /* a phone's goal, task or agent page is a drill-down with its own bar: the team's h1 is not drawn then (#11314), its own title is the page's */
    const page = () => [...document.querySelectorAll('.team-settings-modal')].find(A.vis) || main(); // team settings are a popout (#8853): while it is open it is the page the settings suites read
    const h1 = () => { const m = main(); return m ? [...m.querySelectorAll('h1')].find(A.vis) || null : null; };
    const tablist = () => { const m = main(); return m ? [...m.querySelectorAll('[role=tablist]')].find(t => /^Team$/i.test(A.name(t))) || null : null; };
    const tabs = () => { const t = tablist(); return t ? [...t.querySelectorAll('[role=tab]')].filter(A.vis) : []; };
    // every tab of the list, including the ones a phone puts behind its More menu (Artifacts, Knowledge, Settings: display none under 761 px)
    const allTabs = () => { const t = tablist(); return t ? [...t.querySelectorAll('[role=tab]')] : []; };
    const tabLabel = e => A.name(e).replace(/\\s*(\\d[\\d,]*|\u2026)\\s*$/, '').trim(); // a count, or the ellipsis a tab shows while its count is still loading (a slower runner sees it)
    const find = (sel, rx) => { const m = page(); return m ? [...m.querySelectorAll(sel)].filter(A.vis).find(e => rx.test(A.name(e))) || null : null; };
    // On a phone the list the sidebar holds is the Agents screen (the bottom bar's Agents tab), not an aside.
    const sidebar = () => [...document.querySelectorAll('aside')].filter(A.vis).find(a => /^Agents$/i.test(A.name(a))) || [...document.querySelectorAll('#mobile-agent-list')].filter(A.vis)[0] || null;
    const pane = () => [...document.querySelectorAll('aside')].filter(A.vis).find(a => /^Details$/i.test(A.name(a))) || null;
    const box = e => e ? A.box(e) : null;
    // The visible table of the page body (a table, or a role=table/grid), its column headers and its body rows as screen-reader text.
    const table = () => { const m = main(); return m ? [...m.querySelectorAll('table, [role=table], [role=grid], .ir-list[role=list]')].find(A.vis) || null : null; };
    const headers = () => { const t = table(); return t ? [...t.querySelectorAll('th, [role=columnheader], .ir-mode-head [data-col]')].filter(A.vis).map(h => A.text(h).replace(/\\s+/g, ' ').trim()) : null; };
    const rows = () => { const t = table(); return t ? [...t.querySelectorAll('tbody tr, [role=row], .ir-list[role=list] > .ir-row')].filter(r => A.vis(r) && !r.querySelector('th, [role=columnheader]')).map(r => A.text(r).replace(/\\s+/g, ' ').trim()) : null; };
    // A named group of filter chips (a role=group, toolbar or fieldset named for what it filters) and its buttons with their pressed state.
    const group = rx => { const m = main(); return m ? [...m.querySelectorAll('[role=group], [role=toolbar], fieldset')].filter(A.vis).find(g => rx.test(A.name(g))) || null : null; };
    // On a phone the toolbar's pills are one compact select with the same name (#7717): its options stand in for the chips, the chosen one pressed. When the select is shown it is the whole list (a phone's Agents
    // sub-bar also shows the Working pill beside it, task #22446), so it is read first; on a computer it is hidden and the group is read.
    const chips = rx => { const m0 = main(), s0 = m0 && [...m0.querySelectorAll('select')].filter(A.vis).find(x => rx.test(A.name(x))); if (s0) return [...s0.options].map(o => ({ name: o.textContent.replace(/\\s+/g, ' ').trim(), pressed: String(o.selected) }));
        const g = group(rx); if (g) return [...g.querySelectorAll('button, [role=button]')].filter(A.vis).map(b => ({ name: A.name(b).replace(/\\s+/g, ' ').trim(), pressed: b.getAttribute('aria-pressed') }));
        // since task #24554 the pills are one filter menu named for what it filters: its choices (in the page while it is closed) stand in for the chips, the ticked one pressed
        const menu = m0 && [...m0.querySelectorAll('[role=menu]')].find(x => rx.test(x.getAttribute('aria-label') || '')); if (menu) return [...menu.querySelectorAll('[role=menuitemcheckbox]')].map(c => ({ name: (c.getAttribute('aria-label') || c.textContent).replace(/\\s+/g, ' ').trim(), pressed: c.getAttribute('aria-checked') }));
        return null; };
    // Every write the page makes after record(): method, path and body, so a suite can say "this click sent something".
    const record = () => { if (window.__writes) return true; window.__writes = []; const R = window.fetch.bind(window); window.fetch = (u, o = {}) => { const m = String((o && o.method) || 'GET').toUpperCase(); if (m !== 'GET') window.__writes.push({ m, p: new URL(String(u), location.origin).pathname, b: String((o && o.body) || '') }); return R(u, o); }; return true; };
    window.__tp = { page, h1, tablist, tabs, allTabs, tabLabel, find, sidebar, pane, box, table, headers, rows, group, chips, record };
    return true;
})()`;
const install = async ev => { await na.install(ev); return ev(SOURCE); };
const TABS = ['Goals', 'Needs you', 'Agents', 'Tasks', 'Artifacts', 'Knowledge', 'Board', 'Branches', 'Linked teams']; // the operator's order (#8791), Needs you second, Branches last after Board; team settings are a popout, not a tab (#8853)

// A team as the sidebar shows it (live agents of one board_project, the way team_header_open does) and the same board's goals and tasks on the real isolated server, made through the page's own fetch.
const post = (ev, url, body) => ev(`fetch(${JSON.stringify(url)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(${JSON.stringify(body)}) }).then(r => r.json().catch(() => ({})))`);
// The rows carry team_health_on, as the live list's do: the team's health icon is there.
async function seed(ev, board) {
    await ev(`(() => { localStorage.removeItem('coral_collapsed_groups'); window.__m.agents = {};
        for (const [i, n] of ['Orchestrator', 'Backend Dev'].entries()) window.__m.add(n, 'A', 1, { sleeping: false, session_id: 'sid-' + (i + 1), board_project: ${JSON.stringify(board)} });
        window.__LIVE = Object.values(window.__m.agents).map(x => ({ ...window.__m.entry(x), team_health_on: true })); T.state.liveSessions = window.__LIVE; T.render.renderLiveSessions(window.__LIVE); return true; })()`);
    const B = `/api/board/${board}`;
    await post(ev, `${B}/subscribe`, { subscriber_id: 'Orchestrator', job_title: 'Orchestrator' });
    await post(ev, `${B}/subscribe`, { subscriber_id: 'Backend Dev', job_title: 'Developer' });
    // The suites seed the same board once per screen size: goals and tasks made already are the ones the next size sees (a second seed would double the counts).
    const made = await ev(`fetch(${JSON.stringify(B + '/goals?state=proposed,active,blocked,done,dropped')}).then(r => r.ok ? r.json() : []).then(j => (Array.isArray(j) ? j : j.goals || []).length).catch(() => 0)`);
    const names = { goals: ['Explore goals with two teams', 'Plan the release notes'], tasks: ['Add the goal filter', 'Check the Settings dialog', 'Review the filter', 'Write the release notes', 'Fix the focus ring'] };
    if (made) return names;
    const g1 = await post(ev, `${B}/goals`, { title: 'Explore goals with two teams', outcome: 'Try goals, task links and cross-team requests.', done_when: 'You have linked tasks and closed a goal.', state: 'active', subscriber_id: 'Orchestrator', created_by: 'Orchestrator' });
    const g2 = await post(ev, `${B}/goals`, { title: 'Plan the release notes', outcome: 'Release notes are drafted and reviewed.', done_when: 'The Orchestrator approved the draft.', state: 'active', subscriber_id: 'Orchestrator', created_by: 'Orchestrator' });
    const id = r => r && (r.id || (r.goal && r.goal.id));
    for (const [title, goal, priority] of [['Add the goal filter', id(g1), 'high'], ['Check the Settings dialog', id(g1), 'medium'], ['Review the filter', id(g1), 'high'], ['Write the release notes', id(g2), 'medium'], ['Fix the focus ring', null, 'high']]) {
        const body = { title, priority, created_by: 'Orchestrator' }; if (goal) body.goal_id = goal;
        await post(ev, `${B}/tasks`, body);
    }
    await post(ev, `${B}/messages`, { subscriber_id: 'Orchestrator', as: 'Orchestrator', content: 'A message for the team page suites.' });
    return { goals: ['Explore goals with two teams', 'Plan the release notes'], tasks: ['Add the goal filter', 'Check the Settings dialog', 'Review the filter', 'Write the release notes', 'Fix the focus ring'] };
}
// Open the team the way a person does: its name in the sidebar. Resolves when a main region with the team's h1 is there (or after the wait, so a failing build says what is missing).
async function openTeam(ev, waitFor, team) {
    if (await ev(`!!window.__tp.h1() && window.__tp.h1().textContent.includes(${JSON.stringify(team)})`)) {
        await goTab(ev, ms => new Promise(resolve => setTimeout(resolve, ms)), 'Goals');
        return;
    }
    // Teams mode: the team row's icon opens the Team page.
    const teamsMode = await ev(`innerWidth < 640 && document.getElementById('mobile-agent-list')?.dataset.phoneTeams === 'teams'`);
    if (teamsMode) {
        await waitFor(`[...document.querySelectorAll('.phone-team-row')].some(b => b.querySelector('strong')?.textContent === ${JSON.stringify(team)})`, 'the phone team card', 8000);
        await ev(`([...document.querySelectorAll('.phone-team-row')].find(b => b.querySelector('strong')?.textContent === ${JSON.stringify(team)})).closest('.phone-team-line').querySelector('.phone-team-open-page').click(); true`); // the row's icon opens the Team page (task #27667: the name only opens the agents)
        // Teams without an Orchestrator already open their full page.
        if (!await ev(`!!window.__tp.h1() && window.__tp.h1().textContent.includes(${JSON.stringify(team)})`)) {
            await waitFor(`!!document.querySelector('[data-phone-team-roster]')`, 'the Orchestrator roster');
            await ev(`document.querySelector('[data-phone-team-roster]').click(); true`);
            await waitFor(`!!document.querySelector('.phone-team-sheet[open] .phone-team-full-page')`, 'the full Team page control');
            await ev(`document.querySelector('.phone-team-full-page').click(); true`);
        }
        await waitFor(`!!window.__tp.h1() && window.__tp.h1().textContent.includes(${JSON.stringify(team)})`, 'the full Team page', 6000);
        await goTab(ev, ms => new Promise(resolve => setTimeout(resolve, ms)), 'Goals');
        return;
    }
    await ev(`(() => { const side = window.__tp.sidebar() || document; const b = [...side.querySelectorAll('button, a, [role=button]')].filter(window.__na.vis).find(x => window.__na.name(x).replace(/^Open team\\s+/i, '').startsWith(${JSON.stringify(team)}) && !/^(Collapse|Expand)/i.test(window.__na.name(x))); if (!b) return false; b.click(); return true; })()`);
    await waitFor(`!!window.__tp.h1() && window.__tp.h1().textContent.includes(${JSON.stringify(team)})`, `the team page of ${team} (a main region with the team's h1)`, 6000);
    await panelDrawn(ev); // (its first tab, Goals, is a lazy page too: #19761)
}
/** The page of the tab on show is drawn: its panel has content (a lazy module draws it; up to 20 s on a slow CPU, then the suite's own check says what is missing). */
const panelDrawn = ev => ev(`new Promise(res => { const t0 = Date.now(); const tick = () => { const p = [...document.querySelectorAll('.team-panel')].find(x => x.getClientRects().length > 0); return ((p && p.childElementCount > 0) || Date.now() - t0 > 20000) ? res(true) : setTimeout(tick, 100); }; tick(); })`);
const goTab = async (ev, settle, name) => { if (name === 'Settings') return openSettings(ev, settle); if (await ev(`!!document.querySelector('.team-settings-modal')`)) await closeSettings(ev, settle); /* another tab: the popout is closed first, as a person would */ await ev(`(() => { const t = window.__tp.tabs().find(x => window.__tp.tabLabel(x) === ${JSON.stringify(name)}); if (t) { t.click(); return true; } const li = [...document.querySelectorAll('#team-tabs-more-menu [role=menuitem]')].find(i => i.textContent.trim().startsWith(${JSON.stringify(name)})); if (!li) return false; li.click(); return true; })()`);
    // A tab's page is a lazy module (a deep chain of top-level awaits): on a slow CPU it is not drawn after a fixed settle (#19761, the pattern of #19755). Its panel is empty until the module draws, so wait for the visible panel to have content.
    await panelDrawn(ev);
    await settle(300); }; // a phone's tabs behind More (Artifacts, Knowledge, Settings) are chosen from its menu: the suite taps its item
/** Team settings: the header's Settings button (a phone's More menu item), then the dialog is up and drawn (#8853: it used to be the Settings tab, goTab(ev, settle, 'Settings')). */
const openSettings = async (ev, settle) => {
    await ev(`(() => { const b = document.getElementById('team-page-settings'); if (b && b.getClientRects().length) { b.focus(); b.click(); return true; } const more = document.getElementById('team-page-more'); more.focus(); more.click(); document.getElementById('team-page-more-settings').click(); return true; })()`); // a mouse click focuses the button: so does the helper
    await ev(`new Promise(res => { const t0 = Date.now(); const tick = () => (document.querySelector('.team-settings-modal #team-settings-workspace .sv[data-ready]') || Date.now() - t0 > 8000) ? res(true) : setTimeout(tick, 100); tick(); })`);
    await settle(300);
};
const closeSettings = async (ev, settle) => { await ev(`(() => { const m = document.querySelector('.team-settings-modal'); if (m) m.querySelector('.sv-cancel').click(); return true; })()`); await settle(300); };
const rect = ev => ev(`(() => { const h = window.__tp.h1(), t = window.__tp.tablist(); return { h1: window.__tp.box(h), tabs: window.__tp.box(t) }; })()`);
// The seeded members have no terminal, so the board's status calls them Ended (offline, #8271) and the Agents tab draws no Remind for them. A suite about Remind's place on a row needs them up: the board's /status answer is read
// as it is, the first offline member made available and the others waiting for input (a team with someone to remind, two statuses and a health icon).
async function agentsUp(ev) {
    await ev(`(() => { const R = window.fetch.bind(window); window.fetch = async (u, o = {}) => { const url = new URL(String(u), location.origin); const r = await R(u, o);
        if (!/^\\/api\\/board\\/[^/]+\\/status$/.test(url.pathname) || !r.ok) return r;
        const d = await r.clone().json().catch(() => null); if (!d || !Array.isArray(d.agents)) return r;
        d.agents = d.agents.map((a, i) => (a.availability === 'offline' ? (i === 0 ? { ...a, availability: 'available', available: true, reason: 'Idle' } : { ...a, availability: 'needs_input', available: false, reason: 'Waiting for user input or approval' }) : a));
        return new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json' } }); }; return true; })()`);
}
// The team page's header counts attention from the live rows and believes a "needs input" status only when a live row agrees (42b847cc3, #14437): otherwise it says "Checking attention status". A suite whose status says an agent waits makes the matching live row wait too (the seeded Backend Dev, sid-2).
const liveWaiting = (ev, on = true, sid = 'sid-2') => ev(`(() => { for (const s of (T.state.liveSessions || [])) if (s.session_id === ${JSON.stringify(sid)}) s.waiting_for_input = ${on ? 'true' : 'false'}; return true; })()`);
module.exports = { SOURCE, install, TABS, seed, agentsUp, liveWaiting, post, openTeam, goTab, panelDrawn, openSettings, closeSettings, rect, scenarios: na.scenarios };
