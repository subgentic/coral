// Task #24522 (the Operator, 12-05: "The goals is harder to read with the formatting than we have in the regular inbox. lets try and keep things consistent"): a goal row on the Goals list looks like a
// goal head in Needs you (grouped by goal): the same outline flag, the title in the same colour, weight and size, no goal number drawn, and the same row height. In Compact and Normal at 1280, at 390,
// in light and dark. The header's count counts what the list shows: with Active picked, "N active" is the active rows drawn, not every computer's total (it said "19 goals · 54 active" over 15).
// The goals are stood in at GET /api/goals (with a state_counts total larger than the list), the questions that make the Needs you heads at /api/operator-asks. CORAL_SCREENSHOT_DIR keeps a shot of each.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const TEAM = 'Shop site';
const TITLES = ['Find where agents get stuck', 'First social post', 'Checkout works on a phone'];
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const found = [];
    let checks = 0;
    const check = (label, ok, detail) => { checks++; if (!ok) found.push(`${label}${detail === undefined ? '' : ' - ' + detail}`); };
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // What a goal row shows: its flag's fill, its title's colour, weight and size, the goal number if one is drawn, and the row's height.
    const look = sel => ev(`(() => { const r = [...document.querySelectorAll(${JSON.stringify(sel)})].find(r => r.getClientRects().length && ${JSON.stringify(TITLES)}.some(t => r.textContent.includes(t))); if (!r) return null;
        const name = r.querySelector('.ir-title > .ir-name'), words = name.querySelector('.goal-decision-title, .ir-mode-title') || name, cs = getComputedStyle(words), path = r.querySelector('.ir-kind svg path, .ir-kind-goal path');
        const id = [...r.querySelectorAll('.ir-id')].find(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && e.textContent.trim());
        return { color: cs.color, weight: cs.fontWeight, size: cs.fontSize, fill: path ? getComputedStyle(path).fill : '', stroke: path ? getComputedStyle(path).stroke : '', id: id ? id.textContent.trim() : '', height: Math.round(r.getBoundingClientRect().height) }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `['coral.inbox.tab', 'coral-inbox-group-mode', 'coral-inbox-needs-filters', 'coral-inbox-goals-filters'].forEach(k => localStorage.removeItem(k));` });
        for (const [label, w, h, mobile, mode, theme] of [['1280 Normal dark', 1280, 900, false, 'normal', 'dark'], ['1280 Compact dark', 1280, 900, false, 'compact', 'dark'], ['1280 Normal light', 1280, 900, false, 'normal', 'light'], ['1280 Compact light', 1280, 900, false, 'compact', 'light'], ['390 dark', 390, 844, true, 'normal', 'dark'], ['390 light', 390, 844, true, 'normal', 'light']]) {
            const slug = label.replace(/\s+/g, '-').toLowerCase();
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`try { localStorage.setItem('coral-row-size', '${mode}'); localStorage.setItem('coral-theme', '${theme}'); } catch {} true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await waitFor(`document.documentElement.dataset.theme === '${theme}' || ('${theme}' === 'dark' && document.documentElement.dataset.theme !== 'light')`, `${label}: the theme`, 8000);
            await ev(`(() => { const d = document.documentElement; if ('${mode}' === 'compact') d.dataset.rowSize = 'compact'; else delete d.dataset.rowSize; return true; })()`);
            await ev(`(() => { const now = Date.now(), ago = n => new Date(now - n * 60000).toISOString(), T = ${JSON.stringify(TITLES)}, team = ${JSON.stringify(TEAM)};
                const goals = [{ id: 309, board_id: team, title: T[0], outcome: T[0], state: 'active', driver: 'Orchestrator', updated_at: ago(5), rollup: { done: 1, active: 1, blocked: 0, queued: 1 } },
                    { id: 334, board_id: team, title: T[1], outcome: T[1], state: 'active', driver: 'Orchestrator', updated_at: ago(9), rollup: { done: 0, active: 1, blocked: 0, queued: 0 } },
                    { id: 356, board_id: team, title: T[2], outcome: T[2], state: 'active', driver: 'Orchestrator', updated_at: ago(12), rollup: { done: 2, active: 0, blocked: 0, queued: 1 } },
                    { id: 360, board_id: team, title: 'Idea for later', outcome: 'x', state: 'proposed', driver: 'Orchestrator', updated_at: ago(30), rollup: { done: 0, active: 0, blocked: 0, queued: 0 } }];
                const asks = goals.slice(0, 3).map((g, i) => ({ id: 81 + i, kind: 'ask', board: team, asker: 'Frontend Dev', text: '@Operator Question ' + (i + 1) + ' about ' + g.title + '?', at: ago(4 + i), goal_id: g.id, goal_title: g.title }));
                const orig = window.fetch.bind(window), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const url = new URL(String(u), location.href), p = url.pathname;
                    if (p === '/api/operator-asks') return json(url.searchParams.get('state') === 'answered' ? { asks: [], next_cursor: '' } : asks);
                    if (/\\/artifacts$/.test(p) && url.searchParams.get('goal')) return json({ artifacts: [], has_more: false });
                    if (/\\/tasks$/.test(p) && url.searchParams.get('goal')) return json({ tasks: [], next_cursor: '' });
                    if (p === '/api/goals') { const st = url.searchParams.get('state'); return json({ goals: st ? goals.filter(g => st.split(',').includes(g.state)) : goals.filter(g => g.state !== 'done'), next_cursor: '', state_counts: { active: 54, proposed: 4, blocked: 0, done: 2, dropped: 0 } }); }
                    return orig(u, o); };
                return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
            // Needs you, grouped by goal
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .needs-ledger .nl-group-head.nl-goal').length >= 3`, `${label}: the Needs you goal heads`, 15000); await settle(400);
            const needs = await look('#group-table-view .needs-ledger .nl-group-head.nl-goal');
            await shot(`goal-rows-needs-${slug}`);
            // the Goals list, Active picked (the default)
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('goals')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-head').length >= 3`, `${label}: the Goals rows`, 15000); await settle(400);
            const goal = await look('#group-table-view .goal-decision-head');
            await shot(`goal-rows-goals-${slug}`);
            check(`${label}: both lists drew a goal row`, !!needs && !!goal, JSON.stringify({ needs, goal }));
            if (needs && goal) {
                check(`${label}: the flag is the same (outline)`, goal.fill === needs.fill && goal.stroke === needs.stroke, JSON.stringify({ goals: [goal.fill, goal.stroke], needs: [needs.fill, needs.stroke] }));
                check(`${label}: the title is the same colour`, goal.color === needs.color, `${goal.color} vs Needs you ${needs.color}`);
                check(`${label}: the title is the same weight`, goal.weight === needs.weight, `${goal.weight} vs Needs you ${needs.weight}`);
                check(`${label}: the title is the same size`, goal.size === needs.size, `${goal.size} vs Needs you ${needs.size}`);
                check(`${label}: no goal number is drawn, as on Needs you`, !goal.id && !needs.id, JSON.stringify({ goals: goal.id, needs: needs.id }));
                check(`${label}: the row is as tall as a Needs you goal head`, Math.abs(goal.height - needs.height) <= 4, `${goal.height} vs Needs you ${needs.height}`);
            }
            const shown = await ev(`[...document.querySelectorAll('#group-table-view .goal-decision-head')].filter(r => r.getClientRects().length).length`);
            const count = await ev(`(() => { const e = [...document.querySelectorAll('#group-table-view *')].find(e => e.children.length === 0 && /\\d+ goals? · \\d+ active/.test(e.textContent)); return e ? e.textContent.trim() : ''; })()`);
            check(`${label}: the header counts the rows shown`, count === `${shown} goals · ${shown} active`, `"${count}" over ${shown} rows`);
        }
        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error(`${found.length} of ${checks} checks failed`); }
        console.log(`PASS ${checks} checks: a Goals row looks like a Needs you goal head (outline flag, title colour, weight and size, no number, height) and the header counts the rows shown, in Compact and Normal at 1280 and at 390, light and dark`);
    } finally { await ev(`try { localStorage.removeItem('coral-row-size'); localStorage.removeItem('coral-theme'); } catch {} true`).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
