// Task #28448 (follow-up from #28446 / coral-hub #362373): same-tab Inbox route races at 390 px.
// Covers all three races on /inbox/tasks/<team>/<id> plus the positive control (intentional nav-inbox tap):
//   1. Race 1: in-flight showInbox({ folder: 'needs' }) from /inbox/needs resolves after nav.go(inbox-tasks).
//   2. Race 2: phone bottom-nav Inbox tap (selectInboxTab('needs', ...)) resolves after a[data-route] to /inbox/tasks/... (both cold and warm-cached ESM).
//   3. Race 3: route('inbox-tasks') + late showInbox({ folder: 'tasks' }) must not closePage(false) / blank an open task page.
//   4. Positive control: tapping phone bottom-nav Inbox from an open task page still returns to /inbox/needs.
//   5. Deterministic Fetch hold on *inbox_sidebar.js* (local 390 px) verifying Races 1 and 2 even under arbitrary module delay.
'use strict';

const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady, waitFor, waitStable, framesJs } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const { alone } = require('./helpers/bundle_files');

const HUB_TASK_PATH = '/inbox/tasks/%40m2%2Fsame-team/42';
const LOCAL_TASK_PATH = '/inbox/tasks/alpha/42';
const S = `(window.__coralStatic || '/static/')`;

const HUB_TASK_READY = `location.pathname === ${JSON.stringify(HUB_TASK_PATH)}`
    + ` && document.getElementById('inbox-view')?.hasAttribute('data-phone-item')`
    + ` && !document.getElementById('inbox-page')?.hidden`
    + ` && document.getElementById('team-task-title')?.textContent.includes('#42 Verify phone task nav')`
    + ` && !!document.querySelector('.inbox-item-body .inbox-task-mount .ibx-task-body:not([hidden]):not([aria-busy]) .ibx-panel')`
    + ` && document.querySelector('.inbox-item-body .ibx-panel')?.textContent.includes('Detailed task body for 28448')`;

const LOCAL_TASK_READY = `location.pathname === ${JSON.stringify(LOCAL_TASK_PATH)}`
    + ` && document.getElementById('inbox-view')?.hasAttribute('data-phone-item')`
    + ` && !document.getElementById('inbox-page')?.hidden`
    + ` && document.getElementById('team-task-title')?.textContent.includes('#42 Local phone task')`
    + ` && document.querySelector('.inbox-item-body .team-task-page')?.textContent.includes('Local task body for 28448')`;

const STATE_DIAG = `({
    path: location.pathname,
    navTab: document.body.getAttribute('data-nav-tab'),
    phoneItem: document.getElementById('inbox-view')?.hasAttribute('data-phone-item'),
    inboxPageHidden: document.getElementById('inbox-page')?.hidden,
    groupTableDisplay: getComputedStyle(document.getElementById('group-table-view')).display,
    title: document.getElementById('team-task-title')?.textContent || null,
    hasIbxBody: !!document.querySelector('.inbox-item-body .ibx-panel'),
    hasLocalBody: !!document.querySelector('.inbox-item-body .team-task-page'),
})`;

async function waitInboxSettled(ev) {
    await ev(`import(${S} + 'state.js').then(({ state }) => Promise.resolve(state.inboxShowing).catch(() => {})).then(() => ${framesJs(4)})`);
}

async function runHubChecks() {
    const { client, Page, Emulation, ev } = await connect();
    try {
        await setupHubWorld({ client, Page, Emulation, width: 390, height: 844, mobile: true, inbox: 'native', needs: true, hubPages: true });
        await Page.addScriptToEvaluateOnNewDocument({
            source: `(() => {
                const real = window.fetch;
                window.__computers[0].owner = true;
                window.__computers[0].coral_version = '2.1.55';
                window.__computers[1].owner = true;
                window.__computers[1].coral_version = '2.1.55';
                const taskObj = {
                    id: 42, board_id: 'same-team', board_label: 'Release team',
                    title: 'Verify phone task nav',
                    body: 'Detailed task body for 28448', status: 'in_progress',
                    assigned_to: 'Operator', created_by: 'Orchestrator',
                    updated_at: new Date().toISOString(), revision: 1,
                    goal_id: 1, goal_title: 'Goal from m2',
                };
                window.fetch = (u, o = {}) => {
                    const url = new URL(String(u), location.href);
                    if (url.pathname === '/api/account') {
                        return Promise.resolve(Response.json({
                            artifacts_tab: true, artifacts_frame: true,
                            needs_native: true, tasks_native: true, saved_native: true, inbox_reply: true,
                        }));
                    }
                    const m = url.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/);
                    if (m && m[1] === 'm2') {
                        if (m[2] === '/api/operator-asks') return Promise.resolve(Response.json([]));
                        if (m[2] === '/api/board/same-team/tasks/42') return Promise.resolve(Response.json(taskObj));
                        if (m[2] === '/api/board/tasks') return Promise.resolve(Response.json({ tasks: [taskObj] }));
                        if (m[2] === '/api/board/same-team/messages/all') return Promise.resolve(Response.json([]));
                    }
                    if (m && m[1] === 'm1' && m[2] === '/api/operator-asks') return Promise.resolve(Response.json([]));
                    return real(u, o);
                };
            })()`,
        });

        // Case 1 (Race 1): cold /inbox/needs load immediately followed by nav.go(inbox-tasks) before inboxListDrawn.
        await Page.navigate({ url: BASE + '/inbox/needs' });
        await Page.loadEventFired();
        await ev(`import(${S} + 'nav.js').then(m => { m.go({ view: 'inbox-tasks', sub: 'tasks', id: '@m2/same-team', item: 42 }); return true; })`);
        await waitFor(ev, HUB_TASK_READY, 'Race 1 (Hub 390px): cold /inbox/needs -> nav.go(inbox-tasks)', { timeout: 10000, diag: STATE_DIAG });
        await waitInboxSettled(ev);
        await waitStable(ev, HUB_TASK_READY, 'Race 1 (Hub 390px): task stays open after showInbox settles', 300, { timeout: 4000, accept: Boolean });

        // Case 2a (Race 2, cold): phone bottom-nav Inbox tap followed immediately by synthetic a[data-route] click.
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await coralReady(ev, 'startup', 'settings');
        await ev(`(() => {
            document.querySelector('.phone-nav-slot[data-phone-nav="nav-inbox"]')?.click();
            const a = document.createElement('a');
            a.href = ${JSON.stringify(HUB_TASK_PATH)};
            a.setAttribute('data-route', '');
            document.body.appendChild(a);
            a.click();
            a.remove();
            return true;
        })()`);
        await waitFor(ev, HUB_TASK_READY, 'Race 2 cold (Hub 390px): phone nav-inbox -> a[data-route]', { timeout: 10000, diag: STATE_DIAG });
        await waitInboxSettled(ev);
        await waitStable(ev, HUB_TASK_READY, 'Race 2 cold (Hub 390px): task stays open after openInboxGroup settles', 300, { timeout: 4000, accept: Boolean });

        // Case 2b (Race 2, warm ESM cache): navigate back to Agents, then click phone nav-inbox + a[data-route] in the same turn.
        await ev(`import(${S} + 'nav.js').then(m => { m.go({ view: 'agents' }); return true; })`);
        await waitFor(ev, `document.body.getAttribute('data-nav-tab') === 'agents'`, 'back on agents tab before warm Race 2', { timeout: 5000, diag: STATE_DIAG });
        await ev(`(() => {
            document.querySelector('.phone-nav-slot[data-phone-nav="nav-inbox"]')?.click();
            const a = document.createElement('a');
            a.href = ${JSON.stringify(HUB_TASK_PATH)};
            a.setAttribute('data-route', '');
            document.body.appendChild(a);
            a.click();
            a.remove();
            return true;
        })()`);
        await waitFor(ev, HUB_TASK_READY, 'Race 2 warm (Hub 390px): phone nav-inbox -> a[data-route]', { timeout: 10000, diag: STATE_DIAG });
        await waitInboxSettled(ev);
        await waitStable(ev, HUB_TASK_READY, 'Race 2 warm (Hub 390px): task stays open after microtasks settle', 300, { timeout: 4000, accept: Boolean });

        // Case 3a (Race 3): late showInbox({ folder: 'tasks' }) while task page is open must not call closePage(false) or blank #inbox-page.
        await ev(`import(${S} + 'inbox_sidebar.js').then(async m => { await m.showInbox({ folder: 'tasks', quiet: false }); await m.showInbox({ folder: 'tasks', quiet: true }); return true; })`);
        await ev(framesJs(3));
        assert.equal(await ev(HUB_TASK_READY), true, 'Race 3 (Hub 390px): late showInbox(tasks) wiped task page: ' + JSON.stringify(await ev(STATE_DIAG)));

        // Case 4 (Positive control): intentional phone bottom-nav Inbox tap while viewing task #42 still returns to /inbox/needs.
        await ev(`document.querySelector('.phone-nav-slot[data-phone-nav="nav-inbox"]')?.click(); true`);
        await waitFor(
            ev,
            `location.pathname === '/inbox/needs' && document.getElementById('inbox-page')?.hidden === true && getComputedStyle(document.getElementById('group-table-view')).display !== 'none'`,
            'Positive control (Hub 390px): intentional nav-inbox tap from task returns to /inbox/needs',
            { timeout: 8000, diag: STATE_DIAG },
        );

        // Case 3b (Race 3 cold direct route): direct URL load to /inbox/tasks/%40m2%2Fsame-team/42 stays open.
        await Page.navigate({ url: BASE + HUB_TASK_PATH });
        await Page.loadEventFired();
        await waitFor(ev, HUB_TASK_READY, 'Race 3 cold direct (Hub 390px): direct /inbox/tasks/... load', { timeout: 10000, diag: STATE_DIAG });
        await waitInboxSettled(ev);
        await waitStable(ev, HUB_TASK_READY, 'Race 3 cold direct (Hub 390px): direct task load stays open', 300, { timeout: 4000, accept: Boolean });
    } finally {
        await client.close();
    }
}

async function runDeterministicHeldModuleChecks() {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const { Fetch, Network } = client;
    const held = [];
    let holding = false;
    try {
        await Page.enable();
        await Network.enable();
        await Network.setCacheDisabled({ cacheDisabled: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: alone('inbox_sidebar.js') });
        await Page.addScriptToEvaluateOnNewDocument({
            source: PRELOAD + `;(() => {
                const real = window.fetch;
                const taskObj = {
                    id: 42, board_id: 'alpha', title: 'Local phone task',
                    body: 'Local task body for 28448', status: 'in_progress',
                    assigned_to: 'Operator', created_by: 'Orchestrator',
                    updated_at: new Date().toISOString(), revision: 1,
                };
                window.fetch = (u, o = {}) => {
                    const url = new URL(String(u), location.href);
                    if (url.pathname === '/api/board/alpha/tasks/42') return Promise.resolve(Response.json(taskObj));
                    if (url.pathname === '/api/board/alpha/messages/all') return Promise.resolve(Response.json([]));
                    return real(u, o);
                };
            })()`,
        });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });

        let holdWaiter = null;
        const waitForHold = (what, ms = 8000) => held.length > 0
            ? Promise.resolve()
            : new Promise((resolve, reject) => {
                const timer = setTimeout(() => { holdWaiter = null; reject(new Error(`timed out waiting for ${what}`)); }, ms);
                holdWaiter = () => { clearTimeout(timer); holdWaiter = null; resolve(); };
            });

        safePaused(client, async e => {
            if (holding) {
                held.push(e.requestId);
                holdWaiter?.();
            } else {
                await Fetch.continueRequest({ requestId: e.requestId });
            }
        });
        await Fetch.enable({ patterns: [{ urlPattern: '*inbox_sidebar.js*' }] });

        const releaseHeld = async () => {
            holding = false;
            const ids = held.splice(0);
            for (const requestId of ids) await Fetch.continueRequest({ requestId }).catch(() => {});
            return ids.length;
        };

        // Deterministic Race 1: hold inbox_sidebar.js on /inbox/needs, navigate to task, then release inbox_sidebar.js.
        holding = true;
        await Page.navigate({ url: BASE + '/inbox/needs' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev, 'startup', 'settings');
        await waitForHold('Race 1 deterministic: inbox_sidebar.js pause on /inbox/needs');
        await ev(`import(${S} + 'nav.js').then(m => { m.go({ view: 'inbox-tasks', sub: 'tasks', id: 'alpha', item: 42 }); return true; })`);
        const held1 = await releaseHeld();
        assert.ok(held1 >= 1, `expected inbox_sidebar.js to be held for deterministic Race 1, got ${held1}`);
        await waitFor(ev, LOCAL_TASK_READY, 'Race 1 deterministic (local 390px): task opens after held inbox_sidebar.js releases', { timeout: 10000, diag: STATE_DIAG });
        await waitInboxSettled(ev);
        await waitStable(ev, LOCAL_TASK_READY, 'Race 1 deterministic (local 390px): task stays open', 300, { timeout: 4000, accept: Boolean });

        // Deterministic Race 2: fresh page at /, hold inbox_sidebar.js, click phone nav-inbox, wait for hold, click a[data-route], release.
        holding = true;
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev, 'startup', 'settings');
        await ev(`document.querySelector('.phone-nav-slot[data-phone-nav="nav-inbox"]')?.click(); true`);
        await waitForHold('Race 2 deterministic: inbox_sidebar.js pause after nav-inbox tap');
        await ev(`(() => {
            const a = document.createElement('a');
            a.href = ${JSON.stringify(LOCAL_TASK_PATH)};
            a.setAttribute('data-route', '');
            document.body.appendChild(a);
            a.click();
            a.remove();
            return true;
        })()`);
        const held2 = await releaseHeld();
        assert.ok(held2 >= 1, `expected inbox_sidebar.js to be held for deterministic Race 2, got ${held2}`);
        await waitFor(ev, LOCAL_TASK_READY, 'Race 2 deterministic (local 390px): task opens after held inbox_sidebar.js releases', { timeout: 10000, diag: STATE_DIAG });
        await waitInboxSettled(ev);
        await waitStable(ev, LOCAL_TASK_READY, 'Race 2 deterministic (local 390px): task stays open', 300, { timeout: 4000, accept: Boolean });
    } finally {
        await client.close();
    }
}

(async () => {
    await runHubChecks();
    await runDeterministicHeldModuleChecks();
    console.log('PASS inbox_same_tab_route_races_browser: Races 1-3 and positive control passed at 390px');
})().catch(e => {
    console.error(e);
    process.exit(1);
});
