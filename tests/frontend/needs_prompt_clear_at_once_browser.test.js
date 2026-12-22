// Task #28607 (the Operator: "We are a bit slow in clearing out the Needs you after I've made a selection"): a choice answered from an agent's Needs you row takes the row AND the Inbox badge
// away as the server takes it, in the same frame, while the agents' list still says the agent waits (it is read again 2 to 4 s later). The badge counted the wait until that read.
// A refused answer keeps both: 500 (the toast with Open agent) and 409 ask_changed (the question is read again). 1280 px, isolated dev server; the agent is the harness's stand-in (no agent runs),
// its chat reading and the answer route are stubbed in the page.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], check = require('./helpers/browser_check')(failures), shot = require('./helpers/browser_shot')(Page);
    const T = '#group-table-view', BADGE = `(document.getElementById('nav-tab-hub-inbox-badge')?.textContent || '')`;
    const row = `[...document.querySelectorAll('${T} .nl-row, ${T} tr')].find(r => r.querySelector('.inbox-answer'))`;
    const choices = `document.querySelectorAll('${T} .inbox-answer:not(:disabled)').length`;
    const settled = async what => waitFor(`(() => { const b = document.querySelector('${T} .inbox-answer:not(:disabled)'); if (!b) return false; if (window.__seen !== b) { window.__seen = b; window.__seenAt = performance.now(); return false; } return performance.now() - window.__seenAt > 600; })()`, what, 10000); // past the 400 ms a permission's first choice is armed after it is drawn (inbox_answer.js armYes)
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__mode = 'down';
            const real = window.fetch, json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); window.__answerAt = performance.now();
                    return window.__mode === 'ok' ? json({ ok: true }) : window.__mode === 'changed' ? json({ code: 'ask_changed', error: 'the question changed' }, 409) : json({ error: 'down' }, 500); }
                if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return json({ messages: [], total: 0, prompt_options: { question: 'Pick a color:', ask_id: 'ask-1', multi: false, options: [{ n: 1, label: 'Red', action: 'select' }, { n: 2, label: 'Blue', action: 'select' }] } });
                return real(u, o); };
            const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to know: Pick a color' });
            window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); true`);
        await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, 'the agent', 8000);
        await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
        await waitFor(`${BADGE} === '1'`, 'the badge counts the waiting agent', 8000);
        await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
        await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && ${choices} === 2`, "the row's two choices", 10000);
        await settled('the table has settled');

        // refused (500): the row, its choices and the badge stay, and the toast says what to do
        await ev(`document.querySelector('${T} .inbox-answer').click(); true`);
        const said = () => ev(`JSON.stringify({ answers: window.__answers.length, toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent.trim().slice(0, 80)), cell: (document.querySelector('${T} .inbox-answer')?.closest('td, .nl-row') || {}).textContent?.slice(0, 160) })`);
        try { await waitFor(`window.__answers.length === 1 && [...document.querySelectorAll('.toast')].some(t => /Could not send the answer/.test(t.textContent))`, 'the failure toast', 8000); } catch (e) { throw new Error(e.message + ' ' + await said()); }
        await waitFor(`${choices} === 2`, 'the choices are back after a refusal', 8000);
        check(await ev(`!!(${row})`) && await ev(BADGE) === '1', `500: the row and the badge stay (${await ev(BADGE)})`);

        // the question changed (409 ask_changed): read again, the row and the badge stay
        await ev(`window.__mode = 'changed'; document.querySelectorAll('.toast').forEach(t => t.remove()); true`);
        await settled('the table has settled again');
        await ev(`document.querySelector('${T} .inbox-answer').click(); true`);
        await waitFor(`window.__answers.length === 2 && [...document.querySelectorAll('.toast')].some(t => /question changed/.test(t.textContent))`, 'the question-changed toast', 8000);
        await waitFor(`${choices} === 2`, 'the choices are read again', 8000);
        check(await ev(`!!(${row})`) && await ev(BADGE) === '1', `409: the row and the badge stay (${await ev(BADGE)})`);
        await shot('needs-prompt-refused');

        // accepted: the row and the badge go in the same frame, before the agents' list stops saying the agent waits
        await ev(`window.__mode = 'ok'; document.querySelectorAll('.toast').forEach(t => t.remove()); true`);
        await settled('the table has settled a third time');
        const got = await ev(`new Promise(done => { const frames = []; document.querySelector('${T} .inbox-answer').click();
            const look = () => { frames.push({ at: performance.now(), row: !!(${row}), badge: ${BADGE} }); const gone = frames.find(f => !f.row);
                if ((gone && frames.length > frames.indexOf(gone) + 2) || frames.length > 600) return done({ frames, answerAt: window.__answerAt || null }); ${framesJs(1)}.then(look); }; look(); })`);
        const firstGone = got.frames.find(f => !f.row);
        check(!!firstGone, `200: the row leaves (${JSON.stringify(got.frames.slice(-3))})`);
        if (firstGone) {
            check(firstGone.badge === '', `200: the badge is clear in the frame the row leaves (badge ${JSON.stringify(firstGone.badge)})`);
            check(got.answerAt !== null && firstGone.at - got.answerAt < 300, `200: the row leaves within 300 ms of the server's answer (${Math.round(firstGone.at - (got.answerAt || 0))} ms)`);
        }
        check(await ev(`window.__qaState.liveSessions.every(s => s.waiting_for_input)`), "200: the agents' list still says it waits: nothing waited for its next read");
        await ev(framesJs(10));
        check(!(await ev(`!!(${row})`)) && await ev(BADGE) === '', `200: the row and the badge stay away (${await ev(BADGE)})`);
        await shot('needs-prompt-answered');
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS needs_prompt_clear_at_once: a 500 and a 409 keep the row and the badge; an accepted choice takes both away in the same frame, before the agents are read again');
})().catch(e => { console.error(e); process.exit(1); });
