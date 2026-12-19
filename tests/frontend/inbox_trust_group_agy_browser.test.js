// Task #28085 (Security's 7 conditions on #28084): Antigravity (agy) folder trust grouping in Needs you.
// - Groups by resolved folder AND agent type (agy never merges with claude on the same folder, nor with another folder).
// - Symlinked working_directory that resolves to the same trust_folder_resolved groups cleanly under the resolved path.
// - Agy 1.4.4 (missing folder line, trust_offer: false) is not grouped and offers No, exit + plain cannot-read-folder reason.
// - On click, each member is re-read on the server; members whose screen or folder changed are skipped and reported, never answered.
// - No Trust-all-folders option; only the one folder, with lasting Antigravity wording.
const assert = require('node:assert/strict');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

const FOLDER = '/Users/qa/work/agy-proj';
const LINK = '/Users/qa/work/agy-link';
const OTHER = '/Users/qa/work/agy-other';

const AGY_MENU = (askId, folder = FOLDER, resolved = FOLDER) => ({
    ask_id: askId,
    unnumbered: true,
    question: 'Do you trust the contents of this project?',
    trust_offer: true,
    trust_folder: folder,
    trust_folder_resolved: resolved,
    options: [
        { n: 1, label: 'Yes, I trust this folder', selected: true, action: 'select' },
        { n: 2, label: 'No, exit', action: 'select' },
    ],
});

const AGY_144_NO_FOLDER = {
    ask_id: 'agy-144',
    unnumbered: true,
    question: 'Do you trust the contents of this project?',
    trust_offer: false,
    trust_folder: '',
    trust_why: 'Coral could not read which folder this is from the screen.',
    options: [
        { n: 1, label: 'Yes, I trust this folder', selected: true, action: 'select' },
        { n: 2, label: 'No, exit', action: 'select' },
    ],
};

const CLAUDE_MENU = {
    ask_id: 'claude-ask',
    unnumbered: true,
    question: 'Quick safety check: Is this a project you created or one you trust?',
    trust_offer: true,
    trust_folder: FOLDER,
    trust_folder_resolved: FOLDER,
    options: [
        { n: 1, label: 'No, exit', selected: true, action: 'select' },
        { n: 2, label: 'Yes, I trust this folder', action: 'select' },
    ],
};

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await showTasksTab(Page);
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, theme] of [[1280, 'dark'], [390, 'light']]) {
            const at = `${width} ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await ev(`(() => {
                document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)});
                window.__menus = {
                    'agy-a': ${JSON.stringify(AGY_MENU('agy-a', FOLDER, FOLDER))},
                    'agy-b': ${JSON.stringify(AGY_MENU('agy-b', LINK, FOLDER))},
                    'agy-c': ${JSON.stringify(AGY_MENU('agy-c', FOLDER, FOLDER))},
                    'agy-other': ${JSON.stringify(AGY_MENU('agy-other', OTHER, OTHER))},
                    'agy-144': ${JSON.stringify(AGY_144_NO_FOLDER)},
                    'claude-same': ${JSON.stringify(CLAUDE_MENU)},
                };
                window.__posts = [];
                const real = window.fetch;
                window.fetch = (u, o = {}) => {
                    const p = new URL(String(u), location.href).pathname;
                    const json = b => Promise.resolve(Response.json(b));
                    if (p.endsWith('/chat')) {
                        const name = decodeURIComponent(p.split('/').at(-2));
                        return json({ messages: [], prompt_options: window.__menus[name] });
                    }
                    if (p.endsWith('/answer-prompt') && o.method === 'POST') {
                        window.__posts.push(JSON.parse(o.body));
                        return json({ ok: true });
                    }
                    return real(u, o);
                };
                const dirs = { 'agy-a': ${JSON.stringify(FOLDER)}, 'agy-b': ${JSON.stringify(LINK)}, 'agy-c': ${JSON.stringify(FOLDER)}, 'agy-other': ${JSON.stringify(OTHER)}, 'agy-144': ${JSON.stringify(FOLDER)}, 'claude-same': ${JSON.stringify(FOLDER)} };
                const types = { 'agy-a': 'agy', 'agy-b': 'agy', 'agy-c': 'agy', 'agy-other': 'agy', 'agy-144': 'agy', 'claude-same': 'claude' };
                const entry = window.__m.entry.bind(window.__m);
                window.__m.entry = a => ({
                    ...entry(a),
                    agent_type: types[a.name],
                    working_directory: dirs[a.name],
                    waiting_for_input: true,
                    waiting_kind: 'startup',
                    waiting_summary: 'Do you trust the contents of this project?',
                    waiting_since: '',
                });
                for (const name of Object.keys(dirs)) {
                    window.__m.add(name, name, 2, { sleeping: false, agent_type: types[name], board_project: 'agy-team', session_id: name });
                }
                window.switchNavTab('hub-inbox');
                return true;
            })()`);
            await waitFor(`window.__qaState?.liveSessions?.length === 6`, `${at}six waiting agents`, 8000);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);

            // Expect 3 trust group cards:
            // 1) agy + FOLDER (3 agents: agy-a, agy-b via symlink, agy-c)
            // 2) agy + OTHER (1 agent: agy-other)
            // 3) claude + FOLDER (1 agent: claude-same — separate from agy on the same folder!)
            // Plus 1 individual row for agy-144 (no folder line -> not grouped, cannot read folder).
            await waitFor(`document.querySelectorAll('#group-table-view .inbox-trust-group').length === 3`, `${at}3 trust cards (agy FOLDER, agy OTHER, claude FOLDER)`, 8000);

            const cards = await ev(`[...document.querySelectorAll('#group-table-view .inbox-trust-group')].map(c => ({
                text: c.textContent,
                members: c.querySelector('.inbox-trust-members')?.textContent || '',
                path: c.querySelector('.inbox-trust-path')?.textContent || '',
                buttons: [...c.querySelectorAll('button')].map(b => b.textContent),
            }))`);
            const agyMain = cards.find(c => c.path === FOLDER && c.text.includes('Antigravity'));
            const claudeMain = cards.find(c => c.path === FOLDER && c.text.includes('Claude'));
            const agyOther = cards.find(c => c.path === OTHER && c.text.includes('Antigravity'));
            assert.ok(agyMain, `${at}agy group card for ${FOLDER}: ${JSON.stringify(cards)}`);
            assert.ok(claudeMain, `${at}separate claude group card for ${FOLDER}: ${JSON.stringify(cards)}`);
            assert.ok(agyOther, `${at}separate agy group card for ${OTHER}: ${JSON.stringify(cards)}`);
            assert.ok(agyMain.text.includes('3 agents'), `${at}agy group has 3 agents (including symlink): ${agyMain.text}`);
            assert.ok(agyMain.text.includes('lasting') && agyMain.text.includes('trust this folder'), `${at}lasting Antigravity wording: ${agyMain.text}`);
            assert.deepEqual(agyMain.buttons, ['Yes, I trust this folder'], `${at}only the one-folder Yes button, no trust-all`);
            assert.ok(!agyMain.members.includes('claude-same'), `${at}claude agent never merged into agy group`);
            assert.ok(!agyMain.members.includes('agy-other'), `${at}other folder never merged into agy group`);
            assert.ok(!agyMain.members.includes('agy-144'), `${at}1.4.4 missing-folder agent never grouped`);

            // agy-144 row says it cannot read the folder and offers no Yes button.
            await waitFor(`document.querySelector('#group-table-view').textContent.includes('Coral could not read which folder this is from the screen.')`, `${at}agy-144 shows plain cannot-read-folder note`, 8000);
            const row144 = await ev(`(() => {
                const cells = [...document.querySelectorAll('#group-table-view .inbox-answers:not(.inbox-trust-group)')];
                const c = cells.find(x => x.textContent.includes('could not read which folder'));
                return c ? { text: c.textContent, buttons: [...c.querySelectorAll('button')].map(b => b.textContent) } : null;
            })()`);
            assert.ok(row144, `${at}agy-144 row rendered`);
            assert.ok(row144.buttons.includes('No, exit'), `${at}agy-144 offers No, exit: ${JSON.stringify(row144)}`);
            assert.ok(!row144.buttons.includes('Yes, I trust this folder'), `${at}agy-144 never offers Yes: ${JSON.stringify(row144)}`);

            // Condition 6: before clicking the agy group's Yes, agy-b switches to a different menu and agy-c switches folder.
            // Only agy-a may be answered (n=1, agent_type='agy', trust_folder=FOLDER); agy-b and agy-c are skipped and reported.
            await ev(`(() => {
                window.__menus['agy-b'] = { ask_id: 'tool-ask', unnumbered: true, question: 'Run command?', options: [{ n: 1, label: 'Yes, run command', action: 'select' }, { n: 2, label: 'No, cancel', action: 'select' }] };
                window.__menus['agy-c'] = ${JSON.stringify(AGY_MENU('agy-c', OTHER, OTHER))};
                const card = [...document.querySelectorAll('#group-table-view .inbox-trust-group')].find(c => c.querySelector('.inbox-trust-path')?.textContent === ${JSON.stringify(FOLDER)} && c.textContent.includes('Antigravity'));
                card.querySelector('.inbox-trust-go').click();
                return true;
            })()`);
            await waitFor(`document.querySelector('.inbox-trust-results')?.textContent.includes('Answered 1 of 3 agents.') && document.querySelector('.inbox-trust-results')?.textContent.includes('Not answered:')`, `${at}changed members skipped and reported`, 8000);
            const posts = await ev(`window.__posts`);
            assert.equal(posts.length, 1, `${at}only unchanged agy-a answered: ${JSON.stringify(posts)}`);
            assert.equal(posts[0].session_id, 'agy-a');
            assert.equal(posts[0].agent_type, 'agy');
            assert.equal(posts[0].n, 1);
            assert.equal(posts[0].label, 'Yes, I trust this folder');
            assert.equal(posts[0].trust_folder, FOLDER);
            assert.equal(posts[0].ask_id, 'agy-a');
        }
        console.log('PASS agy grouped folder trust: resolved folder + agent type key, 1.4.4 fail-closed, per-member re-read skips mismatches');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
