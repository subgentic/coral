// The right sidebar's Info tab (#13917, goals #217 and #218): everything the Info dialog (#4684) showed, in one tab of the agent's page, and under it the agent's MCP servers (#9769), the skills it loaded and its instruction and memory
// files (#13209), read-only. The dialog is gone; the Info button of an agent's menu opens this tab.
// Pins: the tab is on the agent page and in its URL sub-tabs; the fields fill from the info route (the prompt and the message board only when there are some, the board as a link, the own-terminal note, an error answer says so);
// the three sections fill from their routes and a file opens only on a click, as text; a refusal or a failure leaves a section out; an agent with no session id (the path a remote computer takes) has its fields and asks for no section;
// a stale answer (another agent, the tab shown again) writes nothing; out-of-order files show the one clicked last; the Copy button copies the attach command; openInfoTab opens the dock on the tab; at 390 px with the root text at
// 100% and 200%, in both themes, the file buttons are 32 px, nothing runs past the panel or sideways, and a file opens from the keyboard. There is no Info dialog left in the page.
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const PV = "document.getElementById('preview-body')";

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // #26351: a failed optional jobs import must leave MCP, skills and files usable.
        let failedJobsImports = 0;
        await client.Fetch.enable({ patterns: [{ urlPattern: '*/info_background_jobs.js*' }] });
        safePaused(client, p => { failedJobsImports++; return client.Fetch.failRequest({ requestId: p.requestId, errorReason: 'Failed' }); });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => {
            const st = window.__coralStatic || '/static/';
            window.__state_ = (await import(st + 'state.js')).state; window.__routes_ = await import(st + 'routes.js'); window.__tab_ = await import(st + 'info_tab.js');
            window.__answer = { body: { agent_name: 'tab a', agent_type: 'claude', tmux_command: 'tmux attach -t tm-1' }, status: 200 };
            window.__mcp = { body: { supported: true, servers: [{ name: 'github', transport: 'http', scope: 'user' }, { name: 'files', transport: 'stdio', scope: 'project' }] }, status: 200 };
            window.__sk = { body: { skills: [{ name: 'release-notes', version: 2, loads: 3, status: 'approved' }, { name: 'old', version: 1, loads: 1, status: 'removed' }] }, status: 200 };
            window.__mem = { body: { files: [{ id: 'a'.repeat(32), file: 'CLAUDE.md', kind: 'instructions', level: 'project' }] }, status: 200 };
            window.__file = { body: { text: 'Be <b>brief</b>.', truncated: false }, status: 200 };
            window.__reqs = []; window.__files = null; window.__gateSk = null; window.__selected = []; window.__copied = [];
            Object.defineProperty(navigator, 'clipboard', { value: { writeText: t => { window.__copied.push(t); return Promise.resolve(); } }, configurable: true });
            window.selectBoardProject = key => window.__selected.push(key);
            const prev = window.fetch, reply = r => Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status }));
            window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/sessions\\/live\\/[^/]+\\/info\\?/.test(url)) { window.__reqs.push(url); return reply(window.__answer); }
                if (/\\/api\\/sessions\\/live\\/[^/]+\\/mcp-servers\\?/.test(url)) { window.__reqs.push(url); return reply(window.__mcp); }
                if (/\\/loaded-skills\\?/.test(url)) { window.__reqs.push(url); const snap = window.__sk; return (window.__gateSk || Promise.resolve()).then(() => reply(snap)); } // the answer is the one given when it was asked: a held answer for an earlier agent still says that agent's skills
                if (/\\/memory\\/[0-9a-f]{32}\\?/.test(url)) { window.__reqs.push(url); const id = url.match(/memory\\/([0-9a-f]{32})\\?/)[1], f = window.__files && window.__files[id]; return f ? f.gate.then(() => reply({ body: { text: f.text }, status: 200 })) : reply(window.__file); }
                if (/\\/memory\\?/.test(url)) { window.__reqs.push(url); return reply(window.__mem); }
                return prev(u, o); };
            return true; })()`);
        const live = (name, sid) => ev(`window.__state_.currentSession = { type: 'live', name: ${JSON.stringify(name)}, agent_type: 'claude', session_id: ${JSON.stringify(sid)}, server: 'local' }; true`);
        const show = () => ev(`window.__tab_.showInfoTab().then(() => true)`);
        const hidden = id => ev(`document.getElementById(${JSON.stringify(id)}).hidden`);
        const text = id => ev(`document.getElementById(${JSON.stringify(id)}).textContent`);
        const turns = () => ev(`new Promise(r => setTimeout(() => setTimeout(() => r(true), 0), 0))`);
        const askedCount = () => ev(`window.__reqs.length`);
        const toasts = () => ev(`[...document.querySelectorAll('.toast .toast-message')].map(t => t.textContent)`);
        const sections = path => ev(`window.__reqs.filter(u => /loaded-skills|\\/memory|mcp-servers/.test(u)).length`);

        console.log('The tab is on the agent page and in its URL sub-tabs; there is no Info dialog left');
        assert.equal(await ev(`document.getElementById('agentic-tab-info').getAttribute('aria-label')`), 'Info');
        assert.equal(await ev(`document.querySelector('#agentic-tab-info .agentic-tab-word').textContent`), 'Info');
        assert.equal(await ev(`!!document.getElementById('agentic-panel-info')`), true);
        assert.equal(await ev(`window.__routes_.AGENT_SUBTABS.includes('info')`), true);
        assert.equal(await ev(`!!document.getElementById('info-modal') || !!document.querySelector('template[data-lazy="info-modal"]') || typeof window.showInfoModal === 'function'`), false, 'no dialog, no template, no opener');

        console.log('Switching to the tab fills it: the fields, then the three sections');
        await live('tab a', 'sid-1');
        await ev(`window.__answer.body = { agent_name: 'tab a', agent_type: 'claude', tmux_session_name: 'tm-1', tmux_command: 'tmux attach -t tm-1', working_directory: '/work/x', log_path: '/logs/x.log', pane_title: 'pane', git_repo: 'repo', git_branch: 'main', git_commit_hash: '0123456789abcdef', git_commit_subject: 'Fix it', prompt: 'You are a helper', board_name: 'team-a', board_label: 'Team A' }; window.switchAgenticTab('info', 'top'); true`);
        await waitFor(`document.getElementById('info-mcp-label').hidden === false && document.getElementById('info-skills-label').hidden === false && document.getElementById('info-memory-block').hidden === false`, 'the three sections');
        assert.equal(await ev(`document.getElementById('agentic-panel-info').classList.contains('active')`), true, 'switching to Info opens its panel');
        assert.match(await ev(`window.__reqs[0]`), /\/api\/sessions\/live\/tab%20a\/info\?agent_type=claude&session_id=sid-1$/);
        assert.deepEqual(await Promise.all(['info-agent-name', 'info-agent-type', 'info-tmux-session', 'info-tmux-command', 'info-working-dir', 'info-log-path', 'info-pane-title', 'info-git-branch', 'info-git-hash', 'info-git-commit', 'info-prompt'].map(text)),
            ['tab a', 'Claude Code', 'tm-1', 'tmux attach -t tm-1', '/work/x', '/logs/x.log', 'pane', 'repo : main', '01234567', 'Fix it', 'You are a helper']);
        assert.equal(await text('info-folder'), '/work/x', 'a folder outside the home folder is shown whole');
        assert.equal(await hidden('info-prompt-block'), false); assert.equal(await hidden('info-row-board'), false);
        assert.equal(await ev(`document.querySelector('#info-board a').textContent`), 'Team A');
        await ev(`document.querySelector('#info-board a').click(); true`);
        assert.deepEqual(await ev(`window.__selected`), ['team-a'], 'the board link opens the board');
        assert.equal(await hidden('info-attach-note'), true); assert.equal(await hidden('info-copy-btn'), false); assert.equal(await text('info-copy-btn'), 'Copy command');

        console.log('Copy: the attach command goes to the clipboard');
        await ev(`document.getElementById('info-copy-btn').click(); true`);
        await waitFor(`window.__copied.length === 1`, 'the copy'); assert.deepEqual(await ev(`window.__copied`), ['tmux attach -t tm-1']);
        assert.ok((await toasts()).includes('Copied to clipboard'));

        console.log('A bare agent on Coral\'s own terminal: no prompt, no team, no commit row, the note says why there is nothing to attach to');
        await ev(`window.__answer.body = { agent_name: 'tab a', agent_type: 'claude', git_branch: 'dev' }; true`); await show();
        assert.equal(await hidden('info-prompt-block'), true); assert.equal(await hidden('info-row-board'), true);
        assert.equal(await text('info-git-branch'), 'dev'); assert.equal(await hidden('info-row-commit'), true, 'no commit: no row, not a dash'); assert.equal(await text('info-task'), 'No task');
        assert.equal(await hidden('info-attach-note'), false); assert.equal(await hidden('info-copy-btn'), true); assert.equal(await hidden('info-tmux-command'), true);
        assert.match(await text('info-attach-note'), /nothing to attach to/);
        await ev(`window.__answer.body = { agent_name: 'x' }; true`); await show();
        assert.equal(await hidden('info-row-branch'), true, 'no git: no Branch row, not a dash');
        await ev(`window.__answer.body = { agent_name: 'tab a', agent_type: 'claude', tmux_command: 'tmux attach -t tm-1' }; true`);

        console.log('The info route refuses or fails: a toast and a line in the tab, no fields');
        await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); window.__answer = { body: { error: 'No such agent' }, status: 200 }; true`); await show();
        assert.deepEqual(await toasts(), ['No such agent']); assert.equal(await text('info-tab-note'), 'No such agent'); assert.equal(await hidden('info-tab-grid'), true);
        await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); window.__answer = { body: { agent_name: 'tab a', agent_type: 'claude', tmux_command: 'tmux attach -t tm-1' }, status: 200 }; const f = window.fetch; window.fetch = (u, o) => /\\/info\\?/.test(String(u)) ? Promise.reject(new Error('down')) : f(u, o); window.__restoreFetch = () => { window.fetch = f; }; true`); await show();
        assert.deepEqual(await toasts(), ['Failed to load session info']); assert.match(await text('info-tab-note'), /Could not load/);
        await ev(`window.__restoreFetch(); true`); await show();
        assert.equal(await hidden('info-tab-grid'), false, 'the next look shows the fields again'); assert.equal(await hidden('info-tab-note'), true);

        console.log('The sections: MCP servers, skills, memory files; a file opens only on a click, as text, read-only');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#info-mcp div')].map(d => d.textContent)`), ['github: http, user', 'files: stdio, project']);
        assert.deepEqual(await ev(`[...document.querySelectorAll('#info-skills div')].map(d => d.textContent)`), ['release-notes v2, loaded 3 times', 'old v1, loaded 1 time, removed']);
        assert.deepEqual(await ev(`[...document.querySelectorAll('#info-memory button')].map(d => d.textContent)`), ['CLAUDE.md']);
        assert.equal(await ev(`document.querySelector('#info-memory .info-meta').textContent`), 'Instructions · project');
        assert.equal(await ev(`!document.querySelector('.preview-tab, #preview-tabs [data-tab-id]') && !document.getElementById('info-memory-text')`), true, 'a file is opened only on a click, in the preview pane (task #23911), not inline');
        await ev(`document.querySelector('#info-memory button').click(); true`);
        await waitFor(`${PV}?.querySelector('.preview-pane-markdown')?.textContent.trim() === 'Be <b>brief</b>.'`, 'the file, rendered as Markdown, in the preview');
        assert.equal(await ev(`${PV}.querySelector('b')`), null, 'the text is text, never markup');
        assert.equal(await ev(`document.getElementById('preview-toolbar').textContent.trim()`), 'CLAUDE.md: instructions, project', 'the preview names the file');
        assert.equal(await ev(`!!document.querySelector('#preview-toolbar button, #preview-body textarea, #preview-body .cm-editor, #preview-body [contenteditable]')`), false, 'read-only: no Edit, Save or editor');
        assert.match(await ev(`window.__reqs[window.__reqs.length - 1]`), /\/memory\/a{32}\?session_id=sid-1$/);
        assert.equal(await ev(`document.querySelectorAll('#info-tab-grid input, #info-tab-grid textarea, #info-tab-grid [contenteditable]').length`), 0, 'read-only: nothing to edit');

        console.log('Refusals and failures: a section is left out and keeps nothing from the last look; an empty answer says none');
        await ev(`window.__mcp = { body: { error: 'no' }, status: 403 }; window.__sk = { body: { error: 'no' }, status: 403 }; window.__mem = { body: { error: 'no' }, status: 403 }; true`);
        await show();
        assert.equal(await ev(`['info-mcp', 'info-skills', 'info-memory'].every(id => document.getElementById(id).childElementCount === 0) && ['info-mcp-label', 'info-skills-label', 'info-memory-block'].every(id => document.getElementById(id).hidden)`), true, 'a refusal shows no section');
        assert.equal(await hidden('info-tab-grid'), false, 'the fields stay');
        await ev(`window.__mcp = { body: { supported: false, servers: [] }, status: 200 }; window.__sk = { body: { skills: [] }, status: 200 }; window.__mem = { body: { files: [] }, status: 200 }; true`);
        await show();
        assert.equal(await hidden('info-mcp-label'), true, 'a CLI Coral does not read has no MCP row');
        assert.equal(await text('info-skills'), 'None yet'); assert.equal(await text('info-memory'), 'None found');

        console.log('No session id (what a remote computer\'s agent has): the fields, and no request for a section; no live agent: one line');
        await ev(`window.__mcp = { body: { supported: true, servers: [{ name: 'x', transport: 'stdio', scope: 'user' }] }, status: 200 }; window.__sk = { body: { skills: [{ name: 's', version: 1, loads: 1 }] }, status: 200 }; true`);
        const before = await sections();
        await live('tab remote', ''); await show();
        assert.equal(await sections(), before, 'no section request for an agent without a session id');
        assert.equal(await hidden('info-tab-grid'), false); assert.equal(await text('info-agent-name'), 'tab a', 'its fields came from the info route'); assert.equal(await hidden('info-mcp-label'), true);
        await ev(`window.__state_.currentSession = null; true`); await show();
        assert.match(await text('info-tab-note'), /Pick an agent/); assert.equal(await hidden('info-tab-grid'), true);

        console.log('Stale answers: an answer for an earlier look (another agent, the tab shown again) writes nothing');
        await ev(`window.__mem = { body: { files: [] }, status: 200 }; window.__sk = { body: { skills: [{ name: 'only-a', version: 1, loads: 1, status: 'approved' }] }, status: 200 };
            window.__gateSk = new Promise(r => { window.__releaseSk = r; }); true`);
        await live('tab a', 'sid-1');
        const held = await askedCount();
        const lookA = ev(`window.__tab_.showInfoTab().then(() => true)`);
        await waitFor(`window.__reqs.filter(u => /loaded-skills/.test(u)).length > 0 && window.__reqs.length > ${held + 1}`, 'the held skills request'); // A's answer is still on its way
        await live('tab b', ''); await show(); // the tab shown for another agent that gets no sections
        await ev(`window.__releaseSk(); true`); await lookA; await turns();
        assert.equal(await hidden('info-skills-label'), true, 'A\'s answer arrives after the look for B: no skills row');
        await ev(`window.__gateSk = new Promise(r => { window.__releaseSk = r; }); true`);
        await live('tab a', 'sid-1');
        const held2 = await askedCount();
        const first = ev(`window.__tab_.showInfoTab().then(() => true)`);
        await waitFor(`window.__reqs.length > ${held2 + 1}`, 'the first held request');
        await ev(`window.__sk = { body: { skills: [{ name: 'newer', version: 9, loads: 9, status: 'approved' }] }, status: 200 }; window.__gateSk = null; true`);
        await show(); // the tab shown again: the newest look
        await ev(`window.__releaseSk(); true`); await first; await turns();
        assert.deepEqual(await ev(`[...document.querySelectorAll('#info-skills div')].map(d => d.textContent)`), ['newer v9, loaded 9 times'], 'the older look\'s answer does not overwrite the newer');

        console.log('Real selection with Info open (UI Reviewer, #13917): picking agent B through selectLiveSession drops A at once and reads B, and A\'s late answers never land under B');
        await ev(`window.__m.add('sel-a', 'A', 3, { sleeping: false }); window.__m.add('sel-b', 'A', 3, { sleeping: false }); true`);
        await waitFor(`!!window.selectLiveSession`, 'the page\'s live view');
        const infoOf = name => ({ agent_name: name, agent_type: 'claude', tmux_session_name: 'tm-' + name, tmux_command: 'tmux attach -t tm-' + name, working_directory: '/work/' + name, prompt: 'prompt of ' + name, board_name: 'team-' + name, board_label: 'Board ' + name });
        await ev(`window.__held = {}; window.__infoBy = ${JSON.stringify({ 'sel-a': infoOf('sel-a'), 'sel-b': infoOf('sel-b') })};
            window.__sk = { body: { skills: [{ name: 'skill-of-a', version: 1, loads: 1, status: 'approved' }] }, status: 200 };
            window.__mem = { body: { files: [{ id: 'a'.repeat(32), file: 'A-memory.md', kind: 'memory', level: 'user' }] }, status: 200 };
            { const prev = window.fetch; window.fetch = (u, o) => { const m = String(u).match(/\\/api\\/sessions\\/live\\/([^/]+)\\/info\\?/); if (m && window.__infoBy[decodeURIComponent(m[1])]) { const body = window.__infoBy[decodeURIComponent(m[1])], gate = window.__held[decodeURIComponent(m[1])] || Promise.resolve(); return gate.then(() => new Response(JSON.stringify(body), { status: 200 })); } return prev(u, o); }; } true`);
        await ev(`window.selectLiveSession('sel-a', 'claude', 'sid-a', 'local'); window.switchAgenticTab('info', 'top'); true`);
        await waitFor(`document.getElementById('info-agent-name').textContent === 'sel-a' && document.querySelectorAll('#info-memory button').length === 1`, 'A\'s fields and memory file');
        assert.equal(await text('info-skills'), 'skill-of-a v1, loaded 1 time');
        // B is picked while Info stays the open tab: A must be gone before B's answer is in, and A's held answers must not land
        await ev(`window.__held['sel-b'] = new Promise(r => { window.__releaseB = r; }); window.__gateSk = new Promise(r => { window.__releaseSkA = r; }); true`);
        await ev(`window.selectLiveSession('sel-b', 'claude', 'sid-b', 'local'); true`);
        await waitFor(`document.getElementById('info-agent-name').textContent === '' && document.getElementById('info-tab-grid').hidden`, 'A dropped the moment B is picked (the grid hidden, no field left)');
        assert.equal(await ev(`['info-mcp', 'info-skills', 'info-memory'].every(id => document.getElementById(id).childElementCount === 0) && ['info-mcp-label', 'info-skills-label', 'info-memory-block'].every(id => document.getElementById(id).hidden)`), true, 'no section of A is left');
        assert.equal(await ev(`document.querySelector('#info-board a')`), null, 'A\'s board link is gone');
        await ev(`window.__sk = { body: { skills: [{ name: 'skill-of-b', version: 2, loads: 2, status: 'approved' }] }, status: 200 }; window.__mem = { body: { files: [{ id: 'b'.repeat(32), file: 'B-memory.md', kind: 'memory', level: 'user' }] }, status: 200 }; window.__releaseSkA(); window.__gateSk = null; true`);
        await turns();
        assert.equal(await text('info-agent-name'), '', 'a late answer for A (the skills it had held) does not put A back under B');
        await ev(`window.__releaseB(); true`);
        await waitFor(`document.getElementById('info-agent-name').textContent === 'sel-b' && document.querySelectorAll('#info-memory button').length === 1`, 'B\'s fields and memory file');
        assert.equal(await text('info-prompt'), 'prompt of sel-b'); assert.equal(await ev(`document.querySelector('#info-board a').textContent`), 'Board sel-b');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#info-memory button')].map(b => b.textContent)`), ['B-memory.md'], 'the memory files are B\'s');
        assert.equal(await text('info-skills'), 'skill-of-b v2, loaded 2 times');
        assert.equal(await ev(`!document.getElementById('preview-body')?.querySelector('.preview-pane-markdown, .preview-pane-code')`), true, 'no file of A is open under B');
        // A's own info answer, held and released after B is picked, is dropped too
        await ev(`window.__held['sel-a'] = new Promise(r => { window.__releaseA = r; }); window.selectLiveSession('sel-a', 'claude', 'sid-a', 'local'); true`);
        await waitFor(`document.getElementById('info-agent-name').textContent === ''`, 'cleared for the pick');
        await ev(`window.__held['sel-b'] = Promise.resolve(); window.selectLiveSession('sel-b', 'claude', 'sid-b', 'local'); true`);
        await waitFor(`document.getElementById('info-agent-name').textContent === 'sel-b'`, 'B again');
        await ev(`window.__releaseA(); true`); await turns();
        assert.equal(await text('info-agent-name'), 'sel-b', 'A\'s info answer arrives after B was picked and writes nothing');
        await ev(`window.__held = {}; window.__infoBy = {}; true`);

        console.log('Two files: each opens in its own tab with its own text, whatever order the answers come in; the pressed button follows the open file');
        await ev(`window.__sk = { body: { skills: [] }, status: 200 };
            window.__mem = { body: { files: [{ id: 'a'.repeat(32), file: 'one.md', kind: 'memory', level: 'user' }, { id: 'b'.repeat(32), file: 'two.md', kind: 'memory', level: 'user' }] }, status: 200 };
            window.__files = {}; for (const [c, t] of [['a', 'FIRST file'], ['b', 'SECOND file']]) { const f = { text: t }; f.gate = new Promise(r => { f.release = r; }); window.__files[c.repeat(32)] = f; } true`);
        await live('tab a', 'sid-1'); await show();
        await waitFor(`document.querySelectorAll('#info-memory button').length === 2`, 'two files');
        await ev(`const [b1, b2] = document.querySelectorAll('#info-memory button'); b1.click(); b2.click(); true`);
        await waitFor(`window.__reqs.some(u => u.includes('b'.repeat(32))) || window.__reqs.some(u => u.includes('a'.repeat(32)) && u.includes('/memory/'))`, 'a file request');
        await ev(`window.__files['b'.repeat(32)].release(); window.__files['a'.repeat(32)].release(); true`);
        await waitFor(`${PV}?.textContent.includes('SECOND file')`, 'the file clicked last is the one shown');
        assert.equal(await ev(`document.getElementById('preview-toolbar').textContent.trim()`), 'two.md: memory, user');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#info-memory button')].map(b => b.getAttribute('aria-pressed'))`), ['false', 'true']);
        await ev(`window.__files = null; true`);

        console.log('The Info button: openInfoTab opens the dock on the Info tab');
        await ev(`document.getElementById('agentic-state').classList.add('collapsed'); window.switchAgenticTab('files', 'top'); window.__infoOpen = import((window.__coralStatic || '/static/') + 'info_tab.js').then(m => m.openInfoTab()); true`);
        await ev(`window.__infoOpen.then(() => true)`);
        await waitFor(`document.getElementById('agentic-panel-info').classList.contains('active') && !document.getElementById('agentic-state').classList.contains('collapsed')`, 'the dock open on Info');

        console.log('Phone: at 390 px with the root text at 100% and at 200% (32 px), in both themes: the files and their text stay inside the panel, nothing runs sideways, a file opens from the keyboard and is read-only');
        await ev(`window.__file = { body: { text: 'Be careful with the memory text.\\nSecond line.' }, status: 200 }; window.__sk = { body: { skills: [{ name: 'release-notes', version: 2, loads: 3, status: 'approved' }] }, status: 200 };
            window.__mem = { body: { files: [{ id: 'a'.repeat(32), file: 'CLAUDE.md', kind: 'instructions', level: 'project' }, { id: 'b'.repeat(32), file: 'notes.md', kind: 'memory', level: 'user' }] }, status: 200 };
            window.__answer = { body: { agent_name: 'tab a', agent_type: 'claude', tmux_session_name: 'tm-1', tmux_command: 'tmux attach -t a-rather-long-session-name-so-the-line-has-to-wrap', working_directory: '/' + 'x'.repeat(80), log_path: '/logs/tab-a.log', pane_title: 'tab a pane', git_repo: 'repo', git_branch: 'main', git_commit_hash: '0123456789abcdef', git_commit_subject: 'Fix the thing', prompt: 'You are a helper with a prompt long enough to wrap onto several lines of a narrow screen.' }, status: 200 }; true`);
        await ev(`window.__m.add('tab-bot', 'A', 3, { sleeping: false }); true`);
        await waitFor(`!!window.selectLiveSession`, 'the page\'s live view');
        await ev(`window.selectLiveSession('tab-bot', 'claude', 'sid-1', 'local'); true`); // the agent's page is on screen: the side panel belongs to it
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await ev(`window.toggleAgenticPanel(true); window.switchAgenticTab('info', 'top'); true`); // a phone's side panel is a sheet: open it on the Info tab
        await waitFor(`document.getElementById('agentic-panel-info').getBoundingClientRect().width > 0`, 'the sheet is on screen with the Info panel', 8000);
        for (const rootPx of [null, '32px']) {
            for (const theme of ['light', 'dark']) {
                const tag = `390 px, ${rootPx ? 'text 200% (root ' + rootPx + ')' : 'text 100%'}, ${theme}`;
                await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); document.documentElement.style.fontSize = ${JSON.stringify(rootPx || '')}; true`);
                await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); true`); // the earlier cases' toasts are not part of this look
                await show(); await waitFor(`document.querySelectorAll('#info-memory button').length === 2`, `${tag}: two files`);
                await ev(`document.getElementById('info-sec-tech-toggle').getAttribute('aria-expanded') === 'true' || document.getElementById('info-sec-tech-toggle').click(); true`); // the long path is under Technical, closed until it is opened
                if (rootPx) {
                    // A person's wheel must reach the long path and final section; scrollIntoView also scrolls overflow:hidden and hid this regression.
                    const wheel = await ev(`(() => {
                        const panel = document.getElementById('agentic-panel-info'), sc = document.querySelector('#info-tab');
                        panel.scrollTop = 0; sc.scrollTop = 0;
                        const box = sc.getBoundingClientRect(), path = document.getElementById('info-working-dir').getBoundingClientRect();
                        return { x: box.left + box.width / 2, y: Math.max(box.top + 10, Math.min(box.bottom - 10, box.top + box.height / 2)), delta: Math.max(80, path.top - box.top - 20) };
                    })()`);
                    await client.Input.dispatchMouseEvent({ type: 'mouseWheel', x: wheel.x, y: wheel.y, deltaX: 0, deltaY: wheel.delta });
                    await waitFor(`document.querySelector('#info-tab').scrollTop > 0 || document.getElementById('agentic-panel-info').scrollTop > 0`, `${tag}: a wheel scrolls Info rather than the clipped page`, 3000);
                    const path = await ev(`(() => {
                        const el = document.getElementById('info-working-dir'), box = document.getElementById('agentic-panel-info').getBoundingClientRect();
                        const range = document.createRange(); range.selectNodeContents(el);
                        return { text: el.textContent, rects: [...range.getClientRects()].map(r => ({left:r.left,right:r.right,top:r.top,bottom:r.bottom})), box:{left:box.left,right:box.right,top:box.top,bottom:box.bottom} };
                    })()`);
                    assert.equal(path.text, '/' + 'x'.repeat(80), `${tag}: the unbroken path is present`);
                    assert.ok(path.rects.length > 1 && path.rects.every(r => r.left >= path.box.left - 1 && r.right <= path.box.right + 1 && r.top >= path.box.top - 1 && r.bottom <= path.box.bottom + 1), `${tag}: every wrapped path line is reachable without clipping: ${JSON.stringify(path)}`);
                    await client.Input.dispatchMouseEvent({ type: 'mouseWheel', x: wheel.x, y: wheel.y, deltaX: 0, deltaY: 10000 });
                    await waitFor(`(() => { const b = document.getElementById('info-copy-btn').getBoundingClientRect(), p = document.getElementById('agentic-panel-info').getBoundingClientRect(); return b.top >= p.top && b.bottom <= p.bottom; })()`, `${tag}: a wheel reaches the last row of the Technical section`, 3000);
                }
                await ev(`document.querySelector('#info-memory button').focus(); true`);
                assert.equal(await ev(`document.activeElement === document.querySelector('#info-memory button')`), true, `${tag}: the file button takes the focus (the sheet is open on the Info tab)`);
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); // a real key event through the browser, not a script click
                await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                await waitFor(`${PV}?.textContent.startsWith('Be careful')`, `${tag}: the file text after Enter, in the preview`);
                const m = await ev(`(() => {
                    const vw = window.innerWidth, body = document.getElementById('preview-body'), r = body.getBoundingClientRect(), bar = document.getElementById('preview-toolbar');
                    return { bodyIn: r.width > 0 && r.left >= -1 && r.right <= vw + 1, wide: document.documentElement.scrollWidth > vw + 1, file: bar.textContent.trim(), editable: !!body.querySelector('input, textarea, [contenteditable]') || !!bar.querySelector('button'), fs: getComputedStyle(document.documentElement).fontSize };
                })()`);
                assert.ok(m.bodyIn, `${tag}: the preview is on screen and inside the phone: ${JSON.stringify(m)}`);
                assert.equal(m.wide, false, `${tag}: no sideways scroll: ${JSON.stringify(m)}`);
                assert.equal(m.file, 'CLAUDE.md: instructions, project', `${tag}: Enter opened the first file`);
                assert.equal(m.editable, false, `${tag}: read-only`);
                await ev(`(async () => { (await import((window.__coralStatic || '/static/') + 'preview_pane.js')).closeAllTabs(); return true; })()`); // closing the preview returns to the Info tab, its file button focused
                await waitFor(`document.getElementById('agentic-panel-info').getBoundingClientRect().width > 0 && document.activeElement === document.querySelector('#info-memory button')`, `${tag}: Close returns to the Info tab with the file's button focused`);
                {
                    const bs = await ev(`(() => { const panel = document.getElementById('agentic-panel-info'), box = panel.getBoundingClientRect(); const b = [...document.querySelectorAll('#info-memory button')]; return { h: b.map(x => Math.round(x.getBoundingClientRect().height)), inBox: b.every(x => { const r = x.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }), pressed: b.map(x => x.getAttribute('aria-pressed')) }; })()`);
                    assert.ok(bs.h.length === 2 && bs.h.every(h => h >= 32) && bs.inBox, `${tag}: both file buttons are 32 px or taller (the approved mock) and inside the panel: ${JSON.stringify(bs)}`);
                }
                if (rootPx) assert.equal(m.fs, rootPx, `${tag}: the page really is at 200% text`);
                if (process.env.INFO_TAB_SHOTS) require('node:fs').writeFileSync(`${process.env.INFO_TAB_SHOTS}/info-tab-390-${rootPx ? 'text200' : 'text100'}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); // evidence for a reviewer, not part of the check
            }
        }
        await ev(`document.documentElement.removeAttribute('data-theme'); document.documentElement.style.fontSize = ''; true`);
        await Emulation.clearDeviceMetricsOverride();
        assert.ok(failedJobsImports > 0, 'the optional Background jobs import actually failed');
        console.log('PASS info tab, including failed Background jobs import');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
