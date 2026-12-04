// The Agent Info tab's layout (task #23924, the approved mock of task #23912): a summary on top (name and state, what it runs on, team, task, folder, branch, last commit), then four sections in this order:
// Reminders (a count and a small + Add), Instructions and memory (the prompt clamped to four lines with Show more, the files it reads as links), Skills and tools, and Technical (closed). Paths and the commit id are the only monospace
// text; a section remembers whether it was open, for every agent; at 390 px the same order in one column with 44 px headings and no sideways scroll. CORAL_SCREENSHOT_DIR keeps the shots for the mock-match review.
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const PROMPT = 'You are the DevOps engineer of this team. You own the release workflow, the test machines and the gate runs. Keep exactly one batch run in flight. When a run is red, trace it to its patch and send it back to its author. Tag a release only when the gate is green on the tagged commit, and post the release summary for the Operator. Never cancel a gate run on the release commit.';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await ev(`document.querySelectorAll('.toast').forEach(t => t.remove()); true`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => {
            const st = window.__coralStatic || '/static/';
            window.__state_ = (await import(st + 'state.js')).state; window.__tab_ = await import(st + 'info_tab.js');
            window.__info = { agent_name: 'DevOps Engineer', agent_type: 'claude', model: 'claude-opus-5-5', tmux_session_name: 'claude-05226c14', tmux_command: 'TERMINFO_DIRS=/Applications/Coral.app/Contents/Resources/terminfo ~/.coral/tmux-bin/tmux-53917dc2fec3da7c -S ~/.coral/tmux.sock attach -t claude-05226c14', working_directory: '/Users/you/Software/coral-hub', log_path: '/Users/you/.coral/logs/claude_coral_05226c14.log', pane_title: 'Release cycle speedup', git_repo: 'subgentic/coral-hub', git_branch: 'HEAD', git_commit_hash: '3d98c197fe0a', git_commit_subject: 'batch-193: Coral v2.1.22 pin, agent docs, alerts, health keys, hop race guard, sidebar selectors (#4759)', prompt: ${JSON.stringify(PROMPT)}, board_name: 'coral-hub', board_label: 'coral-hub' };
            window.__files = [['CLAUDE.md', 'instructions', 'parent'], ['MEMORY.md', 'memory', 'project'], ['feedback-demo-tooling-lives-in-coral-internal.md', 'memory', 'project'], ['reference-elevenlabs-voiceover.md', 'memory', 'project']];
            window.__rem = [];
            window.__selected = [];
            window.selectBoardProject = key => window.__selected.push(key);
            Object.defineProperty(navigator, 'clipboard', { value: { writeText: t => { window.__copied = t; return Promise.resolve(); } }, configurable: true });
            const prev = window.fetch, reply = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200 }));
            window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/sessions\\/live\\/[^/]+\\/info\\?/.test(url)) return reply(window.__info);
                if (/\\/mcp-servers\\?/.test(url)) return reply({ supported: true, servers: [] });
                if (/\\/loaded-skills\\?/.test(url)) return reply({ skills: [] });
                if (/\\/memory\\?/.test(url)) return reply({ files: window.__files.map(([file, kind, level], i) => ({ id: String(i).repeat(32), file, kind, level })) });
                if (/\\/api\\/reminders$/.test(url) && (!o || !o.method || o.method === 'GET')) return reply({ reminders: window.__rem });
                return prev(u, o); };
            return true; })()`);
        await ev(`window.__m.add('devops', 'A', 3, { sleeping: false, board_project: 'coral-hub', session_id: 'sid-devops' }); true`);
        await waitFor(`!!window.selectLiveSession`, 'the live view');
        await ev(`(() => { const row = window.__state_.liveSessions.find(s => s.session_id === 'sid-devops'); Object.assign(row, { model: 'claude-opus-5-5', live_permission_mode: 'auto', keep_full_access: false, staleness_seconds: 240, board_task: { id: 4759, title: 'Release cycle speedup', status: 'in_progress' } }); return true; })()`);
        await ev(`window.selectLiveSession('devops', 'claude', 'sid-devops', 'local'); window.toggleAgenticPanel(true); window.switchAgenticTab('info', 'top'); true`);
        await waitFor(`document.getElementById('info-tab-grid') && !document.getElementById('info-tab-grid').hidden && document.querySelectorAll('#info-memory li').length === 4 && document.querySelector('#info-reminders .agent-rem')`, 'the tab filled', 8000);
        const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent`);
        const hiddenOf = sel => ev(`document.querySelector(${JSON.stringify(sel)}).hidden`);

        console.log('The summary: name and state, what it runs on, team, task, folder, branch, last commit');
        assert.equal(await text('#info-agent-name'), 'DevOps Engineer');
        assert.match(await text('#info-state'), / · 4 min$/, 'the state word and how long');
        assert.deepEqual(await ev(`[...document.querySelectorAll('.info-sum .info-kv:not([hidden]) dt')].map(d => d.textContent)`), ['Runs on', 'Team', 'Task', 'Folder', 'Branch', 'Last commit', 'Permissions']);
        assert.equal(await text('#info-agent-type'), 'Claude Code · Opus 5.5');
        assert.equal(await text('#info-board a'), 'coral-hub'); assert.equal(await text('#info-task a'), 'Release cycle speedup'); assert.match(await text('#info-task'), /task #4759$/);
        assert.equal(await text('#info-folder'), '~/Software/coral-hub'); assert.equal(await ev(`document.getElementById('info-folder').title`), '/Users/you/Software/coral-hub', 'the whole path on hover');
        assert.equal(await text('#info-git-branch'), 'subgentic/coral-hub : HEAD'); assert.equal(await text('#info-git-hash'), '3d98c197');
        assert.equal(await ev(`document.getElementById('info-copy-folder').getAttribute('aria-label')`), 'Copy the folder path');
        assert.equal((await ev(`document.querySelector('#info-row-perm dd').innerText`)).replace(/\s+/g, ' ').trim(), 'Works without asking · not kept on restart', 'Permissions says the mode in words and whether it is kept');
        await ev(`document.querySelector('#info-board a').click(); document.getElementById('info-copy-folder').click(); true`);
        assert.deepEqual(await ev(`window.__selected`), ['coral-hub'], 'Team opens the team');
        await waitFor(`window.__copied === '/Users/you/Software/coral-hub'`, 'the folder path copied');

        console.log('The four sections, in order, all closed (task #24242); Reminders with its count and a small + Add');
        assert.deepEqual(await ev(`[...document.querySelectorAll('.info-sec-title')].map(h => h.querySelector('button > span').textContent)`), ['Reminders', 'Instructions and memory', 'Skills and tools', 'Technical']);
        assert.deepEqual(await ev(`[...document.querySelectorAll('.info-sec-toggle')].map(b => b.getAttribute('aria-expanded'))`), ['false', 'false', 'false', 'false']);
        assert.deepEqual(await ev(`[...document.querySelectorAll('.info-sec-body')].map(b => b.hidden)`), [true, true, true, true], 'every section starts closed');
        if (process.env.CORAL_SCREENSHOT_DIR) { await ev(`document.getElementById('info-tab').scrollTop = 0; document.getElementById('agentic-panel-info').scrollTop = 0; true`); await shot('info-1280-closed'); }
        await ev(`['reminders', 'instr', 'tools'].forEach(k => document.getElementById('info-sec-' + k + '-toggle').click()); true`);
        assert.equal(await text('#info-reminders-count'), '0'); assert.equal(await text('#info-reminders-action button'), '+ Add');
        assert.match(await text('#info-reminders'), /None\. A reminder sends this agent a message at a time you choose\./);
        assert.equal(await ev(`!!document.querySelector('.agent-rem-new.btn-primary')`), false, 'no large blue New reminder button');
        assert.equal(await ev(`document.getElementById('info-sec-tech-body').hidden`), true);
        assert.equal(await text('#info-instr-sub'), '1 prompt · 4 files');
        assert.equal(await text('#info-skills'), 'None yet');

        console.log('Instructions and memory: the prompt is four lines with Show more; the files are links with what they are');
        assert.equal(await ev(`document.getElementById('info-prompt').classList.contains('info-clamp')`), true);
        await waitFor(`!document.getElementById('info-prompt-more').hidden`, 'Show more on a long prompt');
        assert.equal(await text('#info-prompt-more'), 'Show more');
        await ev(`document.getElementById('info-prompt-more').click(); true`);
        assert.equal(await ev(`document.getElementById('info-prompt').classList.contains('info-clamp')`), false); assert.equal(await text('#info-prompt-more'), 'Show less');
        await ev(`document.getElementById('info-prompt-more').click(); true`);
        assert.deepEqual(await ev(`[...document.querySelectorAll('#info-memory li')].map(li => li.querySelector('button').textContent + ' | ' + li.querySelector('.info-meta').textContent)`),
            ['CLAUDE.md | Instructions · parent folder', 'MEMORY.md | Memory · project', 'feedback-demo-tooling-lives-in-coral-internal.md | Memory · project', 'reference-elevenlabs-voiceover.md | Memory · project']);
        assert.equal(await hiddenOf('#info-memory-more'), true, 'four files: no Show all');
        assert.equal(await ev(`getComputedStyle(document.querySelector('#info-memory button')).textDecorationLine`), 'underline', 'a link you can open is underlined');
        assert.equal(await ev(`getComputedStyle(document.querySelector('#info-reminders-action button')).textDecorationLine`), 'none', 'an action that is not a place has no underline');

        console.log('Monospace only for paths, the commit id and the command');
        await ev(`document.getElementById('info-sec-tech-toggle').click(); true`);
        const mono = await ev(`(() => { const bad = [], ok = new Set(['info-path', 'info-cmd']); for (const el of document.querySelectorAll('#info-tab-grid *')) { const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()); if (!own || !el.offsetParent) continue; const mono = /mono|Menlo|Consolas|Courier/i.test(getComputedStyle(el).fontFamily); const isPath = [...el.classList].some(c => ok.has(c)); if (mono !== isPath) bad.push(el.id || el.className || el.tagName); } return bad; })()`);
        assert.deepEqual(mono, [], 'every path, the commit id and the command in monospace, nothing else');
        assert.equal(await text('#info-tmux-session'), 'claude-05226c14');
        assert.equal(await text('#info-open-log'), 'Open log'); assert.equal(await text('#info-copy-log'), 'Copy path'); assert.equal(await text('#info-copy-btn'), 'Copy command');
        assert.equal(await text('#info-working-dir'), '/Users/you/Software/coral-hub', 'Technical has the whole folder path');
        await ev(`document.getElementById('info-sec-tech-toggle').scrollIntoView({ block: 'start' }); true`); await shot('info-1280-technical-open');
        await ev(`document.getElementById('info-tab').scrollTop = 0; document.getElementById('agentic-panel-info').scrollTop = 0; true`);
        await ev(`document.getElementById('info-sec-tech-toggle').click(); true`);

        console.log('Nothing is remembered: an open section is closed again for the next agent and on coming back (task #24242)');
        assert.equal(await ev(`document.getElementById('info-sec-instr-body').hidden`), false);
        await ev(`window.__m.add('other', 'A', 3, { sleeping: false, session_id: 'sid-other' }); window.selectLiveSession('other', 'claude', 'sid-other', 'local'); true`);
        await waitFor(`document.getElementById('info-agent-name').textContent === 'DevOps Engineer' && !document.getElementById('info-tab-grid').hidden`, 'the next agent');
        assert.deepEqual(await ev(`[...document.querySelectorAll('.info-sec-body')].map(b => b.hidden)`), [true, true, true, true], 'all closed for the next agent');
        await ev(`document.getElementById('info-sec-instr-toggle').click(); window.selectLiveSession('devops', 'claude', 'sid-devops', 'local'); true`);
        await waitFor(`!document.getElementById('info-tab-grid').hidden && document.querySelectorAll('#info-memory li').length === 4`, 'back');
        assert.deepEqual(await ev(`[...document.querySelectorAll('.info-sec-body')].map(b => b.hidden)`), [true, true, true, true], 'all closed again on coming back');
        assert.equal(await ev(`localStorage.getItem('coral.info-sections')`), null, 'no open state is kept');
        await ev(`['reminders', 'instr', 'tools'].forEach(k => document.getElementById('info-sec-' + k + '-toggle').click()); true`);

        console.log('Reminders set: the count, the cards; more than six files: Show all');
        await ev(`window.__rem = [{ id: 1, name: 'Check the gate run every 30 min', schedule_kind: 'interval', every_minutes: 30, target_session: 'sid-devops', target_board: 'coral-hub', state: 'open', delivery: 'pending' }, { id: 2, name: 'Post the release summary', schedule_kind: 'daily', at: '18:00', timezone: 'UTC', target_session: 'sid-devops', target_board: 'coral-hub', state: 'open', delivery: 'pending' }];
            window.__files = Array.from({ length: 9 }, (_, i) => ['f' + i + '.md', 'memory', 'project']); true`);
        await ev(`window.__tab_.showInfoTab().then(() => true)`);
        await waitFor(`document.querySelectorAll('#info-memory li').length === 9 && document.getElementById('info-reminders-count').textContent === '2'`, 'two reminders, nine files');
        assert.equal(await ev(`[...document.querySelectorAll('#info-memory li')].filter(li => !li.hidden).length`), 6, 'six files, then Show all');
        assert.equal(await text('#info-memory-more'), 'Show all 9');
        await ev(`document.getElementById('info-memory-more').click(); true`);
        assert.equal(await ev(`[...document.querySelectorAll('#info-memory li')].filter(li => !li.hidden).length`), 9);
        await ev(`document.getElementById('info-memory-more').click(); window.__files = window.__files.slice(0, 4); window.__rem = []; true`);
        await ev(`window.__tab_.showInfoTab().then(() => true)`); await waitFor(`document.querySelectorAll('#info-memory li').length === 4 && document.getElementById('info-reminders-count').textContent === '0'`, 'back to the mock');
        await shot('info-1280');

        console.log('At 390 px: the same order in one column, 44 px headings, 32 px actions, no sideways scroll');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await ev(`window.toggleAgenticPanel(true); window.switchAgenticTab('info', 'top'); true`);
        await waitFor(`document.getElementById('agentic-panel-info').getBoundingClientRect().width > 0`, 'the sheet', 8000);
        await ev(`window.__tab_.showInfoTab().then(() => true)`); await waitFor(`document.querySelectorAll('#info-memory li').length === 4`, 'filled at 390');
        for (const theme of ['dark', 'light']) {
            await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`);
            const m = await ev(`(() => { const vw = window.innerWidth, box = document.getElementById('agentic-panel-info').getBoundingClientRect(); const h = [...document.querySelectorAll('.info-sec-toggle')].map(b => Math.round(b.getBoundingClientRect().height)); const acts = [...document.querySelectorAll('#info-reminders-action button, #info-prompt-more, #info-copy-folder')].filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().height)); return { wide: document.documentElement.scrollWidth > vw + 1, h, acts, inside: [...document.querySelectorAll('#info-tab-grid *')].filter(e => e.offsetParent).every(e => e.getBoundingClientRect().right <= box.right + 1) }; })()`);
            assert.equal(m.wide, false, `${theme}: no sideways scroll: ${JSON.stringify(m)}`); assert.ok(m.inside, `${theme}: everything inside the sheet`);
            assert.ok(m.h.length === 4 && m.h.every(x => x >= 44), `${theme}: section headings 44 px: ${JSON.stringify(m)}`); assert.ok(m.acts.length >= 2 && m.acts.every(x => x >= 32), `${theme}: actions 32 px: ${JSON.stringify(m)}`);
            await shot(`info-390-${theme}`);
        }
        await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
        await ev(`document.getElementById('info-sec-tech-toggle').click(); document.getElementById('info-sec-tech-toggle').scrollIntoView({ block: 'start' }); true`); await shot('info-390-technical-open');
        await ev(`document.getElementById('info-sec-tech-toggle').click(); document.documentElement.removeAttribute('data-theme'); true`);
        await Emulation.clearDeviceMetricsOverride();
        console.log('PASS info layout');
    } finally { try { await client.close(); } catch { /* closed */ } }
})().catch(e => { console.error(e); process.exit(1); });
