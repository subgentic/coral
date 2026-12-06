// Task #24652 (the Operator's approved proposal of task #24650): the phone's Agents page has its cards back at 600 px and narrower, and the desktop sidebar keeps the rows of the approved mock (#22103/#22105).
// At 390 with two computers and a team on each, grouped by computer then team: every card has the round avatar with the state as a dot on its corner, the name, the time at the card's right, a preview of
// at most two lines (the agent's own words bare, the person's as "You: ...", else "No messages yet") and the model line with the task's #N (the one link) and "queued" on it; an agent that needs you has an amber
// dot and a bold name; "1 need you" and "2 working" are over the list and filter it. At 1280 the same agents are the sidebar's rows: no avatar, no preview, no chips, "queued" on the name's line. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');

const NOW = Date.now() / 1000;
const AGENTS = [
    { name: 'Orchestrator', server: 'm1', board_project: 'web-shop', board_is_orchestrator: true, model: 'claude-opus-5-5', working: true, staleness_seconds: 60,
      last_message: { role: 'assistant', text: 'Split checkout into three tasks. Frontend Dev has #413, QA gets #415 when it lands, and the review goes to the Orchestrator after both are done.', at: NOW - 60 }, board_task: { id: 412, title: 'Plan the checkout redesign', status: 'in_progress' } },
    { name: 'Frontend Dev', server: 'm1', board_project: 'web-shop', board_is_orchestrator: false, model: 'claude-sonnet-5-5', waiting_for_input: true, waiting_kind: 'question', staleness_seconds: 240,
      last_message: { role: 'assistant', text: 'Should the cart keep its items after the person signs out, or start empty?', at: NOW - 240 }, board_task: { id: 413, title: 'Checkout page layout at 390 and 1280', status: 'in_progress' } },
    { name: 'QA Engineer', server: 'm1', board_project: 'web-shop', board_is_orchestrator: false, model: 'claude-sonnet-5-5', staleness_seconds: 1860,
      last_message: null, board_task: { id: 415, title: 'Test the new checkout', status: 'pending' } },
    { name: 'Orchestrator', session_id: 'orch-dp', server: 'm2', board_project: 'data-pipeline', board_is_orchestrator: true, model: 'claude-opus-5-5', staleness_seconds: 3600,
      last_message: { role: 'user', text: 'Run the nightly import again and tell me how many rows fail.', at: NOW - 3600 } },
    { name: 'Backend Dev', server: 'm2', board_project: 'data-pipeline', board_is_orchestrator: false, model: 'claude-sonnet-5-5', working: true, staleness_seconds: 120,
      last_message: { role: 'assistant', text: 'Import ran: 12,480 rows, 3 rejected for bad dates. Fixing the parser now.', at: NOW - 120 }, board_task: { id: 88, title: 'Fix date parsing in the importer', status: 'in_progress' } },
];
const SERVERS = [{ id: 'm1', label: 'studio-mac', status: 'online' }, { id: 'm2', label: 'workstation', status: 'online' }];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const open = async (width, height, mobile) => {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-group-computer', 'true'); true`);
            await ev(`(async () => {
                const extra = {}, base = window.__m.entry.bind(window.__m);
                window.__m.entry = a => ({ ...base(a), ...(extra[a.session_id] || {}) });
                T.state.hub = true; T.state.cloud = true; T.state.servers = ${JSON.stringify(SERVERS)}; window.__m.agents = {};
                for (const g of ${JSON.stringify(AGENTS)}) {
                    const a = window.__m.add(g.name, 'x', 0, { sleeping: false, server: g.server, board_project: g.board_project, board_is_orchestrator: g.board_is_orchestrator, session_id: g.session_id || null, board_subscriber_id: g.name });
                    const { name, server, board_project, board_is_orchestrator, session_id, ...rest } = g; extra[a.session_id] = rest;
                }
                T.state.liveSessions = Object.values(window.__m.agents).map(a => window.__m.entry(a));
                T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        };

        // ── 390: the cards ──
        await open(390, 844, true);
        await ev(`(() => { const i = document.querySelector('#mobile-agent-list-bar input[data-box="team"]'); if (i && !i.checked) i.click(); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await waitFor(`document.querySelectorAll('#mobile-session-list li.server-group-header').length === 2 && document.querySelectorAll('#mobile-session-list .session-group-item .session-task-line').length >= 3`, 'two computers and the task lines', 6000);
        const cards = () => ev(`(() => {
            const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
            const R = e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
            return [...document.querySelectorAll('#mobile-session-list .session-group-item.list-row')].filter(vis).map(li => {
                const q = s => li.querySelector(s), av = q('.session-avatar'), dot = q('.session-dot'), time = q('.session-time'), pv = q('.session-preview'), model = q('.session-model'), task = q('.session-task-line'), lq = q('.task-line-queued'), nq = q('.session-name-row > .status-queued'), kb = q('.sidebar-kebab-btn'), label = q('.session-label');
                return { name: label.textContent.trim(), sid: li.dataset.sessionId, card: R(li), radius: parseFloat(getComputedStyle(li).borderTopLeftRadius), bg: getComputedStyle(li).backgroundColor,
                    av: vis(av) ? { ...R(av), text: av.textContent.trim(), round: getComputedStyle(av).borderRadius } : null, dot: vis(dot) ? { ...R(dot), bg: getComputedStyle(dot).backgroundColor } : null,
                    time: vis(time) ? { ...R(time), text: time.textContent.trim() } : null, label: { ...R(label), weight: Number(getComputedStyle(label).fontWeight) },
                    pv: vis(pv) ? { ...R(pv), text: pv.textContent.trim(), lh: parseFloat(getComputedStyle(pv).lineHeight) || 20 } : null, model: vis(model) ? { ...R(model), text: model.textContent.trim() } : null,
                    task: vis(task) ? { ...R(task), text: task.textContent.trim(), link: task.querySelector('.task-id-link')?.textContent.trim() || '', links: task.querySelectorAll('a, button, [role=link]').length } : null,
                    lq: vis(lq) ? R(lq) : null, nq: vis(nq), kb: vis(kb) ? R(kb) : null };
            });
        })()`);
        const warning = await ev(`(() => { const d = document.createElement('span'); d.style.color = 'var(--warning)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);
        let c = await cards();
        assert.deepEqual(c.map(x => x.name), ['Orchestrator', 'Frontend Dev', 'QA Engineer', 'Orchestrator', 'Backend Dev'], 'five cards, in their teams');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#mobile-session-list li.server-group-header .server-group-name')].map(e => e.textContent.trim())`), ['studio-mac', 'workstation'], 'grouped by computer');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#mobile-session-list .session-team-group .group-name-text')].map(e => e.textContent.trim())`), ['web-shop', 'data-pipeline'], 'then by team, each under its computer');
        for (const x of c) {
            assert.ok(x.radius >= 12 && x.card.h >= 76, `${x.name}: a rounded card at least 76 high (${x.radius}, ${x.card.h})`);
            assert.ok(x.av && Math.round(x.av.w) === 48 && Math.round(x.av.h) === 48 && x.av.round === '50%' && x.av.text === x.name[0], `${x.name}: a round 48 px avatar with its initial (${JSON.stringify(x.av)})`);
            assert.ok(x.dot && x.dot.l > x.av.l + 24 && x.dot.t > x.av.t + 24 && x.dot.l < x.av.r && x.dot.t < x.av.b, `${x.name}: the state dot sits on the avatar's bottom-right corner`);
            assert.ok(x.time && x.card.r - x.time.r < 32 && x.time.t < x.label.b, `${x.name}: the time (${x.time && x.time.text}) is at the card's right, on the name's line`);
            assert.ok(x.pv && x.pv.l >= x.av.r && x.pv.h <= 2 * x.pv.lh + 2, `${x.name}: a preview of at most two lines beside the avatar (${x.pv && x.pv.h} for line ${x.pv && x.pv.lh})`);
            assert.ok(x.model && x.model.t > x.pv.t, `${x.name}: the model line under the preview`);
            assert.ok(x.kb && x.kb.w >= 44 && x.kb.h >= 44 && x.kb.r <= x.card.r + 1 && x.kb.b <= x.card.b + 1, `${x.name}: a 44 px ⋯ inside the card (${JSON.stringify(x.kb)}, card ${JSON.stringify(x.card)})`);
        }
        const [orch, fe, qa, orch2, be] = c;
        assert.ok(orch.pv.text.startsWith('Split checkout'), `the agent's own words, not "Orchestrator: ..." (${orch.pv.text})`);
        assert.ok(orch2.pv.text.startsWith('You: Run the nightly'), `the person's words say You: (${orch2.pv.text})`);
        assert.equal(qa.pv.text, 'No messages yet');
        assert.ok(orch.pv.h > orch.pv.lh * 1.5, 'a long message fills two lines');
        for (const x of [orch, fe, qa, be]) {
            assert.ok(x.task && Math.abs(x.task.t - x.model.t) < 3 && x.task.l >= x.model.r - 0.5, `${x.name}: the task sits on the model line, after the model (${JSON.stringify(x.task)} vs ${JSON.stringify(x.model)})`);
            assert.equal(x.task.links, 1, `${x.name}: one link on the task line`);
            assert.match(x.task.link, /^#\d+$/, `${x.name}: the link is only the #N`);
        }
        assert.equal(orch.task.link, '#412'); assert.match(orch.model.text, /Opus 5\.5/);
        assert.ok(qa.lq && Math.abs(qa.lq.t - qa.task.t) < 4 && qa.lq.l >= qa.task.r - 1 && !qa.nq, `"queued" is at the end of the model line, not on the name's (${JSON.stringify(qa.lq)})`);
        assert.ok(!orch.lq && !fe.lq, 'a started task has no queued tag');
        assert.equal(fe.dot.bg, warning, 'an agent that needs you has the amber dot');
        assert.ok(fe.label.weight >= 600 && orch.label.weight < 600, `its name is bold, the others are not (${fe.label.weight}, ${orch.label.weight})`);
        assert.equal(await ev(`document.documentElement.scrollWidth - document.documentElement.clientWidth`), 0, 'no horizontal overflow at 390');

        // the chips
        const chips = () => ev(`[...document.querySelectorAll('#mobile-agent-list [data-phone-chip]')].filter(b => b.getClientRects().length).map(b => [b.textContent.trim(), b.getAttribute('aria-pressed'), Math.round(b.getBoundingClientRect().height)])`);
        assert.deepEqual((await chips()).map(x => x.slice(0, 2)), [['1 need you', 'false'], ['2 working', 'false']], 'the two chips over the list');
        assert.ok((await chips()).every(x => x[2] >= 44), 'each chip is a 44 px target');
        await ev(`document.querySelector('#mobile-agent-list [data-phone-chip="needs_input"]').click(); true`);
        await waitFor(`[...document.querySelectorAll('#mobile-session-list .session-group-item.list-row')].filter(e => e.getClientRects().length).length === 1`, 'the need-you filter', 4000);
        c = await cards();
        assert.deepEqual(c.map(x => x.name), ['Frontend Dev'], '"1 need you" shows the agent that needs you');
        assert.equal((await chips())[0][1], 'true', 'and reads pressed');
        await ev(`document.querySelector('#mobile-agent-list [data-phone-chip="needs_input"]').click(); true`);
        await waitFor(`[...document.querySelectorAll('#mobile-session-list .session-group-item.list-row')].filter(e => e.getClientRects().length).length === 5`, 'all the agents again', 4000);

        // ── 1280: the sidebar keeps the approved rows ──
        await open(1280, 800, false);
        await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item .session-task-line').length >= 3`, 'the sidebar rows', 6000);
        const desk = await ev(`(() => {
            const vis = e => !!e && e.getClientRects().length > 0;
            const rows = [...document.querySelectorAll('#live-sessions-list .session-group-item.list-row')].filter(vis);
            return { n: rows.length, avatars: rows.filter(r => vis(r.querySelector('.session-avatar'))).length, previews: rows.filter(r => vis(r.querySelector('.session-preview'))).length,
                lineQueued: rows.filter(r => vis(r.querySelector('.task-line-queued'))).length, nameQueued: rows.filter(r => vis(r.querySelector('.session-name-row > .status-queued'))).length,
                chips: [...document.querySelectorAll('.phone-chips')].filter(vis).length, displays: [...new Set(rows.map(r => getComputedStyle(r).display))],
                taskUnderModel: rows.filter(r => r.querySelector('.session-task-line')).every(r => r.querySelector('.session-task-line').getBoundingClientRect().top >= r.querySelector('.session-model').getBoundingClientRect().bottom - 1) };
        })()`);
        assert.equal(desk.n, 5, 'five sidebar rows');
        assert.deepEqual([desk.avatars, desk.previews, desk.lineQueued, desk.chips], [0, 0, 0, 0], `no avatar, preview, line queued or chips at 1280 (${JSON.stringify(desk)})`);
        assert.equal(desk.nameQueued, 1, '"queued" stays on the name\'s line in the sidebar');
        assert.deepEqual(desk.displays, ['block'], 'the sidebar rows are the mock\'s block rows, not cards');
        assert.ok(desk.taskUnderModel, 'the sidebar\'s task line stays under the model line');
        console.log('PASS phone Agents cards at 390 (avatar, dot, time, preview, model + #N + queued, chips filter), computer then team; sidebar rows unchanged at 1280');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
