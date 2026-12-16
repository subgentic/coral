// Task #26958 (the v2.1.48 search walk, MUSTs 1 and 2): what is picked in the Cmd/Ctrl+K box is what opens. On a busy team (130 messages, 64 files: the picked ones are far past the first page of 50), with the real
// search, uploads and board of an isolated server: a File row opens the team's Artifacts with that file open and its row in view; "See all files" is the list for the words; a Message row opens the Board at that message,
// marked, focused and in view, with the older pages loaded; "See all messages" searches the Board for the words; "See all tasks" searches the Tasks. An older version of a file, which the list does not have, opens by its
// id, and the Questions pill left on does not hide a picked message. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { guardSettings } = require('./helpers/settings_guard');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, guard = await guardSettings(), B = 'jump-open-' + Date.now().toString(36), W = 'qz' + Date.now().toString(36).slice(-5), problems = [];
    const shot = require('./helpers/browser_shot')(Page);
    let author;
    const api = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    const upload = async (name, text, of) => {
        const r = await fetch(`${BASE}/api/agent/artifacts?session_id=${author.sid}`, { method: 'POST', headers: { 'X-Coral-Session-Token': author.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown', ...(of ? { 'X-Artifact-New-Version-Of': of } : {}) }, body: Buffer.from(text) });
        const d = await r.json(); assert.equal(r.status, 201, JSON.stringify(d)); return String(d.digest).replace(/^sha256:/, '');
    };
    const check = (ok, what, st) => { if (!ok) problems.push(`${what}: ${JSON.stringify(st)}`); };
    const soft = (cond, what, dump = 'null') => waitFor(cond, what, 8000).catch(async () => { problems.push(`${what}: timed out, ${JSON.stringify(await ev(dump)).slice(0, 500)}`); }); // every case is reported, not only the first
    const home = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings'); };
    /** Types the words in the box, chooses the scope, and opens the row whose text matches. */
    const pick = async (words, scope, row) => {
        await ev(`import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => m.openJumpTo('jump')); true`);
        await waitFor(`document.activeElement?.id === 'jump-input'`, 'the search box', 8000);
        await Input.insertText({ text: words });
        await ev(`document.getElementById('jump-tab-${scope}').click(); true`);
        const hit = `[...document.querySelectorAll('#jump-list [role=option]')].find(o => ${row})`;
        await waitFor(`!!(${hit})`, `the row of ${scope} for ${words}`, 8000, `document.getElementById('jump-list').textContent.slice(0, 400)`);
        await ev(`(${hit}).click(); true`);
    };
    const IN_VIEW = `(e => { if (!e) return false; const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1; })`;
    const FILES = `({ q: document.querySelector('#team-page-view .list-bar-search')?.value, pane: document.querySelector('.detail-pane:not([hidden]) .detail-title, #team-detail-pane .detail-title')?.textContent, rows: document.querySelectorAll('#team-page-view [data-artifact-id]').length })`;
    const paneShows = text => `[...document.querySelectorAll('.detail-title')].some(h => h.getClientRects().length && h.textContent.includes(${JSON.stringify(text)}))`;
    const BOARD = `({ q: document.getElementById('bm-search')?.value, marked: document.querySelector('#mb-messages .chat-search-target')?.dataset.messageId || null, rows: document.querySelectorAll('#mb-messages [data-message-id]').length, path: location.pathname })`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await home();
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        author = await launchStandIn((m, p, b) => api(m, p, p === '/api/sessions/launch' ? { ...b, board_id: B } : b), { displayName: 'Writer' });
        const reply = (await api('GET', '/api/sessions/live')).data, live = (Array.isArray(reply) ? reply : reply.sessions || []).find(s => s.session_id === author.sid); assert.ok(live, 'the stand-in agent is live');
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer', session_name: `${live.agent_type}-${author.sid}` });
        // the items to find are the oldest; what comes after them fills more than a page
        await upload(`${W}-screen-14.md`, `# ${W} screen 14`); const file = `${W}-screen-28.md`, hex = await upload(file, `# ${W} screen 28`);
        const old = await upload(`${W}-plan.md`, `# ${W} plan, first`), second = Math.floor(Date.now() / 1000);
        while (Math.floor(Date.now() / 1000) === second) await ev(framesJs(3)); // an upload's time is kept to the second, and the newest version is told by it
        await upload(`${W}-plan.md`, `# ${W} plan, second`, old);
        for (let i = 0; i < 60; i++) await upload(`live-${i}.md`, `# live ${i} ${B}`);
        let msg = 0;
        for (let i = 0; i < 130; i++) { const r = await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Writer', content: i === 5 || i === 60 ? `${W} note ${i}: the billing export moved` : `Update ${i}: still working` }); assert.ok(r.status < 300, JSON.stringify(r)); if (i === 5) msg = r.data.id; }
        assert.ok(msg, 'the message has an id');
        for (const t of [`${W} chore`, 'Something else']) assert.ok((await api('POST', `/api/board/${B}/tasks`, { title: t, created_by: 'Operator' })).status < 300, 'a task');

        for (const w of [1280, 390]) {
            const mobile = w === 390;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await home();
            // 1. a file
            await pick(`${W}-screen`, 'artifacts', `o.textContent.includes(${JSON.stringify(file)})`);
            await soft(paneShows(file), `${w} file: the picked file is open`, FILES);
            await soft(`document.querySelector('#team-page-view [data-artifact-id="${hex}"]')?.closest('[data-key]').getAttribute('aria-current') === 'true'`, `${w} file: its row is the selected one`, FILES);
            await ev(framesJs(3)); await shot(`jump-file-${w}`);
            await ev(`[...document.querySelectorAll('.detail-close, .detail-back')].find(b => b.getClientRects().length)?.click(); true`); // the open file covers the list: closed, the person is at its row
            await soft(`(() => { const b = document.querySelector('#team-page-view [data-artifact-id="${hex}"]'); return ${IN_VIEW}(b) && !!b.closest('[data-key]')?.contains(document.activeElement); })()`, `${w} file: closing it leaves the person at its row, in view`, `({ f: document.activeElement.outerHTML.slice(0, 200) })`);
            // 2. all the files for the words
            await home(); await pick(`${W}-screen`, 'artifacts', `/^See all files/.test(o.textContent)`);
            await soft(`document.querySelectorAll('#team-page-view [data-artifact-id]').length === 2 && document.querySelector('#team-page-view .list-bar-search').value === '${W}-screen'`, `${w} See all files: the two files for the words, with the words in the search`, FILES);
            await ev(framesJs(3)); await shot(`jump-files-all-${w}`);
            // 3. an older version of a file is not in the list: it opens by its id
            await ev(`window.openTeamPage('${B}', { tab: 'artifacts', query: '${W}-plan', file: '${old}', fileName: '${W}-plan.md' }); true`);
            await soft(`(v => !!v && !v.hidden && v.textContent.includes('${W} plan, first') && v.textContent.includes('${W}-plan.md'))(document.getElementById('artifact-viewer'))`, `${w} an older version opens`, `document.body.innerText.slice(0, 400)`);
            // 4. a message, on a Board left on Questions
            await home(); await ev(`window.openTeamPage('${B}', { tab: 'messages' }); true`);
            await waitFor(`document.querySelectorAll('#mb-messages > .mb-message').length >= 40`, `${w}: the Board's latest page`, 8000);
            await ev(`document.querySelector('#mb-tools .mb-pill[data-pill="questions"]')?.click(); true`);
            await pick(`${W} note 5`, 'messages', `o.textContent.includes(${JSON.stringify(W)}) && !/^See all/.test(o.textContent)`);
            const at = `document.querySelector('#mb-messages [data-message-id="${msg}"]')`;
            await soft(`!!${at} && ${at}.classList.contains('chat-search-target') && document.activeElement === ${at}`, `${w} message: the picked message is marked and has the focus`, BOARD);
            await soft(`${IN_VIEW}(${at})`, `${w} message: it is in view`, BOARD);
            check((await ev(BOARD)).path.endsWith(`/board/${msg}`), `${w} message: the address names it`, await ev(BOARD));
            await ev(framesJs(3)); await shot(`jump-message-${w}`);
            // 5. all the messages for the words
            await home(); await pick(`${W} note`, 'messages', `/^See all messages/.test(o.textContent)`);
            await soft(`document.getElementById('bm-search')?.value === '${W} note' && /^1 of 2 /.test(document.querySelector('#mb-tools .mb-search-results')?.textContent || '')`, `${w} See all messages: the Board is searched for the words`, BOARD);
            await soft(`document.querySelectorAll('#mb-messages mark.mb-hit').length > 0`, `${w} See all messages: the matches are marked`, BOARD);
            await ev(framesJs(3)); await shot(`jump-messages-all-${w}`);
            // 6. all the tasks for the words
            await home(); await pick(W, 'tasks', `/^See all tasks/.test(o.textContent)`);
            await soft(`document.querySelectorAll('#team-page-view [data-task-id]').length === 1 && document.querySelector('#team-panel-tasks .list-bar-search, #team-page-view .team-tasks-body .list-bar-search')?.value === '${W}'`, `${w} See all tasks: the one task for the word`, `({ rows: [...document.querySelectorAll('#team-page-view [data-task-id]')].length, q: [...document.querySelectorAll('#team-page-view .list-bar-search')].map(e => [e.id, e.value]) })`);
        }
        assert.equal(problems.join('\n'), '', 'what is picked in the search box is what opens');
        console.log('PASS jump_open_item: a picked file, message and "See all" open that item or that search, 1280 and 390');
    } finally {
        await author?.stop?.().catch(() => {});
        await removeBoards(ev, [B]).catch(() => {});
        await guard?.restore?.();
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
