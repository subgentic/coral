// Task #22530 (goal #345, team mock v4 frame "0. Teams list"): the Inbox's Teams folder on the shared rows at 1280 and 390, dark and light. A team is a 2-line row (its name; "N active goals · N agents
// (N working)"), its star, its agents as a stack, its status (N need you, Working, All well, Asleep, Archived) and its time; the archived teams follow under "Archived teams · N" with "Open without restoring";
// All, Active and Archived pick which, with counts; "+ New team" is in the folder's head. On a mouse the hover has Open team and Sleep (Restore for an archived team). The history list and the projects list are
// stubbed in the page, the live agents are set in the page's state. With CORAL_SCREENSHOT_DIR set it saves one picture of each size and theme.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const W = require('./helpers/wait');

const TEAMS = [['harbor-web', 6, 4], ['lantern-app', 22, 2], ['billing-hub', 60, 3], ['meadow-ops', 120, 1], ['q2-promo-sprint', 7200, 0]]; // name, minutes ago, open goals
const AGENTS = { 'harbor-web': [['Orchestrator', 'work'], ['UI Designer', 'work'], ['API Builder', 'work'], ['QA Scout', 'wait'], ['Release Pilot', 'wait'], ['Docs Writer', 'idle']],
    'lantern-app': [['Orchestrator', 'work'], ['API Builder', 'work'], ['QA Scout', 'idle'], ['Backend Dev', 'idle']], 'billing-hub': [['Orchestrator', 'idle'], ['Reviewer', 'idle'], ['Backend Dev', 'idle']],
    'meadow-ops': [['Release Pilot', 'sleep'], ['Docs Writer', 'sleep']], 'q2-promo-sprint': [['Orchestrator', 'sleep']] };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const { settle } = W.bind(ev), coralReady = W.coralReady;
    const failures = [];
    const check = (name, ok, detail = '') => { if (ok) console.log(`  ok  ${name}`); else { failures.push(name); console.log(`  FAIL ${name} ${detail}`); } };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); await settle(250); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const stub = () => ev(`(() => { const R = window.fetch; const now = Date.now(), T = ${JSON.stringify(TEAMS)};
        const row = ([id, m]) => ({ session_id: 'board:' + id, type: 'group', title: id, board_label: id, source_type: 'board', message_count: 4, subscriber_count: 2, starred: id === 'harbor-web', updated_at: new Date(now - m * 60000).toISOString(), last_timestamp: new Date(now - m * 60000).toISOString() });
        const sessions = T.map(row);
        const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin);
            if (url.pathname === '/api/launch-disclosure') return Promise.resolve(new Response('', { status: 404 })); // the first-run Auto mode banner is not what this suite measures: it drew between the toolbar and the list when the stub's agents landed before the offer was read (task #26764)
            if (url.pathname === '/api/sessions/history/counts') return json({ all: 0, group: T.length, notes: 0, active: 0, starred: 1, archived: 0, by_agent_type: {}, tags: [] });
            if (url.pathname === '/api/sessions/history') { const g = url.searchParams.get('type') === 'group'; return json({ sessions: g ? sessions : [], total: g ? T.length : 0, page: 1, page_size: 50 }); }
            if (url.pathname === '/api/team-artifacts') return window.__letNeeds ? json({ artifacts: [], total: 0 }) : new Promise(go => (window.__heldNeeds = window.__heldNeeds || []).push(() => go(json({ artifacts: [], total: 0 })))); // a team's Needs you count: held until the test lets it land (task #28153: it raced the row read)
            if (url.pathname === '/api/board/projects') return json(T.map(([p, , open]) => ({ project: p, board_id: p, board_label: p, subscriber_count: 2, message_count: 4, goals_brief: { open, seq: 1 }, ...(p === 'q2-promo-sprint' ? { archived: true, archived_at: '2026-11-17T10:00:00Z', goals_kept: 3 } : {}) })));
            return R(u, o); }; return true; })()`);
    const live = () => ev(`(() => { const A = ${JSON.stringify(AGENTS)}; const rows = [];
        for (const [team, list] of Object.entries(A)) list.forEach(([n, how], i) => rows.push({ session_id: team + '-' + i, name: n, display_name: n, agent_type: 'claude', server: 'local', board_project: team, board_subscriber_id: n, sleeping: how === 'sleep', archived: false, working: how === 'work', status: how === 'sleep' ? 'sleeping' : how === 'work' ? 'working' : 'idle', waiting_for_input: how === 'wait', waiting_kind: how === 'wait' ? 'permission' : null }));
        window.__qaState.liveSessions = rows; return true; })()`);
    const open = async (w, mobile, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub(); await live();
        await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('chats-group')).then(() => true)`);
        await waitFor(`document.querySelectorAll('#group-table-view .ir-row').length === 5`, 'the five team rows', 15000);
        await waitFor(`/need you/.test(document.querySelector('#group-table-view .ir-row')?.textContent || '')`, 'the first team says it needs you', 8000).catch(() => {});
        await waitFor(`!!document.querySelector('#group-table-view .tl-section')`, 'the Archived teams heading (the projects list read)', 10000).catch(() => {});
        // Task #28153: "all caught up" waits for the team's Needs you count. Until it lands the line says no more than it knows; once it lands the row draws again (coral:team-needs-count).
        const billing = `[...document.querySelectorAll('#group-table-view .ir-row')].find(x => x.querySelector('.ir-name')?.textContent === 'billing-hub')?.querySelector('.ir-context')?.textContent || ''`;
        await waitFor(`(window.__heldNeeds || []).length > 0`, 'the Needs you count read', 8000).catch(() => {});
        const before = await ev(billing);
        check(`${w} ${theme}: before its Needs you count lands a quiet team does not say all caught up`, before === '3 active goals · 3 agents', JSON.stringify(before));
        await ev(`window.__letNeeds = true; (window.__heldNeeds || []).splice(0).forEach(go => go()); true`);
        await waitFor(`/all caught up$/.test(${billing})`, 'the count lands and the row says all caught up', 8000).catch(() => {});
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) for (const theme of ['dark', 'light']) {
            const at = `${w} ${theme}: `;
            await open(w, mobile, theme);
            const r = await ev(`(() => { const host = document.getElementById('group-table-view'), rows = [...host.querySelectorAll('.ir-row')];
                const row = n => rows.find(x => x.querySelector('.ir-name')?.textContent === n);
                const info = x => x && ({ ctx: x.querySelector('.ir-context')?.textContent || '', status: x.querySelector('.ir-status')?.textContent.trim() || '', time: x.querySelector('.ir-time')?.textContent || '', stack: x.querySelectorAll('.ir-agent .ir-agent-dot, .tl-stack .ir-agent-dot').length, more: x.querySelector('.tl-more')?.textContent || '', star: !!x.querySelector('.ir-star[aria-pressed=true], .ir-star-mark'), lists: x.closest('.ir-list')?.dataset.list || '' });
                const pills = [...host.querySelectorAll('.team-tb-filter [role=menuitemcheckbox]')].map(b => b.getAttribute('aria-label')); // the one State menu since task #24554 (its choices say Label N)
                const fb = host.querySelector('.team-tb-filter > .filter-menu-btn'); const opts = fb && fb.getClientRects().length ? [fb.getAttribute('aria-label')] : [];
                const head = host.querySelector('.inbox-folder-head')?.textContent.replace(/\\s+/g, ' ').trim() || '';
                const add = [...host.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => b.textContent.trim()).find(t => /^\\+ (New team|Team)$/.test(t)) || '';
                const sec = host.querySelector('.tl-section')?.textContent.replace(/\\s+/g, ' ').trim() || '';
                return { names: rows.map(x => x.querySelector('.ir-name')?.textContent), harbor: info(row('harbor-web')), lantern: info(row('lantern-app')), billing: info(row('billing-hub')), meadow: info(row('meadow-ops')), q2: info(row('q2-promo-sprint')), pills, opts, head, add, sec, wide: document.documentElement.scrollWidth <= innerWidth + 1 }; })()`);
            check(`${at}the teams in order, the archived one last`, JSON.stringify(r.names) === JSON.stringify(['harbor-web', 'lantern-app', 'billing-hub', 'meadow-ops', 'q2-promo-sprint']), JSON.stringify(r.names));
            check(`${at}a team's second line says its goals and agents`, r.harbor?.ctx === '4 active goals · 6 agents (3 working)' && r.billing?.ctx === '3 active goals · 3 agents · all caught up' && r.meadow?.ctx === '1 active goal · 2 agents · all sleeping', JSON.stringify([r.harbor?.ctx, r.billing?.ctx, r.meadow?.ctx]));
            check(`${at}an archived team's line says its kept goals and when`, /^3 kept goals · archived Nov 17$/.test(r.q2?.ctx || ''), JSON.stringify(r.q2));
            check(`${at}the status chips: 2 need you, Working, All well, Asleep, Archived`, r.harbor?.status === '2 need you' && r.lantern?.status === 'Working' && r.billing?.status === 'All well' && r.meadow?.status === 'Asleep' && r.q2?.status === 'Archived', JSON.stringify([r.harbor?.status, r.lantern?.status, r.billing?.status, r.meadow?.status, r.q2?.status]));
            check(`${at}the agents as a stack of three and a +N`, r.harbor?.stack === 3 && r.harbor?.more === '+3' && r.meadow?.stack === 2 && !r.meadow?.more, JSON.stringify([r.harbor, r.meadow]));
            check(`${at}the times`, r.harbor?.time === '6m ago' && r.lantern?.time === '22m ago' && r.meadow?.time === '2h ago' && r.q2?.time === '5d ago', JSON.stringify([r.harbor?.time, r.q2?.time]));
            check(`${at}the starred team shows its star`, r.harbor?.star && !r.lantern?.star, JSON.stringify([r.harbor, r.lantern]));
            check(`${at}the archived team is in its own list under "Archived teams · 1"`, r.q2?.lists === 'teams-archived' && r.harbor?.lists === 'teams' && /^Archived teams · 1\s*Open without restoring/.test(r.sec), JSON.stringify([r.sec, r.q2?.lists]));
            check(`${at}the State menu's choices All 5, Active 4, Archived 1 (task #24554: the pills and a phone's select are one menu)`, JSON.stringify(r.pills) === JSON.stringify(['All 5', 'Active 4', 'Archived 1']), JSON.stringify(r.pills));
            check(`${at}its button is shown and says the choice`, r.opts.length === 1 && /: (All|Active)$/.test(r.opts[0]), JSON.stringify(r.opts));
            if (!mobile) check(`${at}the head says Teams and has + New team`, /^Teams/.test(r.head) && /^\+ New team$/.test(r.add), JSON.stringify([r.head, r.add]));
            else { // the mock's phone head (task #22530 MUST 1): "Teams 4" and + Team in the top bar; under it one small row, All 5, Search and the Filters icon; the bar's search shows only after Search
                const ph = () => ev(`(() => { const bar = document.getElementById('top-phone-bar'), seen = e => !!e && e.getClientRects().length > 0, top = e => Math.round(e.getBoundingClientRect().top), mid = e => { const r = e.getBoundingClientRect(); return Math.round(r.top + r.height / 2); };
                    const title = bar.querySelector('.phone-bar-title'), count = bar.querySelector('.tl-phone-count'), add = bar.querySelector('.tl-phone-new'), row = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row');
                    const ctl = [...row.children].filter(seen).map(e => e.matches('.filter-menu') ? e.querySelector('.filter-menu-btn') : e).filter(e => e && e.matches('select, button')).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
                    return { title: title?.textContent.trim(), count: seen(count) ? count.textContent : '', add: seen(add) ? add.textContent : '', oneLine: seen(count) && seen(add) && Math.abs(mid(count) - mid(title)) <= 3 && Math.abs(mid(add) - mid(title)) <= 3,
                        countRight: seen(count) && count.getBoundingClientRect().left - title.querySelector('.phone-bar-title-text, *')?.getBoundingClientRect().right <= 12, account: seen(bar.querySelector('.phone-account-btn')), search: seen(bar.querySelector('.phone-bar-search')),
                        row: ctl.map(e => e.tagName === 'SELECT' ? e.selectedOptions[0]?.textContent.trim() : (e.getAttribute('aria-label') || e.textContent.trim())), rowTop: new Set(ctl.map(mid)).size, rowH: Math.max(...ctl.map(e => e.getBoundingClientRect().height)), hs: [...row.children].map(e => { const r = e.getBoundingClientRect(); return e.className + ':' + [r.left, r.top, r.width, r.height].map(Math.round).join(','); }), rowLeft: ctl.length ? Math.round(ctl[0].getBoundingClientRect().left - row.getBoundingClientRect().left - (parseFloat(getComputedStyle(row).paddingLeft) || 0)) : 99 }; })()`);
                const h = await ph();
                check(`${at}the top bar says Teams 4 with + Team, in one line, no account button and no search field`, h.title === 'Teams' && h.count === '4' && h.add === '+ Team' && h.oneLine && h.countRight && !h.account && !h.search, JSON.stringify(h));
                check(`${at}under it one small row: the State menu on All at the left, Search, then Filters (task #24554: the menu, a 44 px target, where the All 5 pill was), centred on one line`, /: All$/.test(h.row[0] || '') && JSON.stringify(h.row.slice(1)) === JSON.stringify(['Search teams', 'Filters']) && h.rowTop === 1 && h.rowH <= 44 && h.rowLeft <= 2, JSON.stringify(h));
                await ev(`document.querySelector('#group-table-view .tl-find').click(); true`); await settle(150);
                const o = await ph(); check(`${at}Search shows the bar's search field`, o.search && await ev(`document.activeElement?.classList.contains('phone-bar-search')`), JSON.stringify(o));
                await ev(`document.querySelector('#group-table-view .tl-find').click(); true`); await settle(150);
                check(`${at}Search again puts it away`, !(await ph()).search);
                const lines = await ev(`[...document.querySelectorAll('#group-table-view .tl-list[data-list=teams] .ir-context')].map(e => { const lh = parseFloat(getComputedStyle(e).lineHeight) || 18; return Math.round(e.getBoundingClientRect().height / lh); })`);
                check(`${at}each team's line under its name fits on one line (MUST 2)`, lines.length === 4 && lines.every(n => n === 1), JSON.stringify(lines));
            }
            check(`${at}no sideways scroll`, r.wide);
            const gap = await ev(`(() => { const host = document.getElementById('group-table-view'), bar = host.querySelector('.inbox-folder-toolbar .list-bar-search-row'), list = host.querySelector('.tl-wrap'); if (!bar || !list) return { gap: -1 }; const b = bar.getBoundingClientRect(), l = list.getBoundingClientRect();
                const between = [...host.querySelectorAll('*')].filter(e => { const r = e.getBoundingClientRect(); return r.height > 2 && r.bottom > b.bottom + 1 && r.top < l.top - 1 && !e.contains(list); }).map(e => e.tagName + '.' + String(e.className).replace(/ /g, '.') + ':' + Math.round(e.getBoundingClientRect().height));
                const ctl = [...bar.querySelectorAll('select, button, input')].filter(e => e.getClientRects().length && e.getBoundingClientRect().height > 2), seen = Math.max(...ctl.map(e => e.getBoundingClientRect().bottom));
                const rows = [...list.querySelectorAll('.ir-row')].map(e => Math.round(e.getBoundingClientRect().height));
                return { gap: Math.round(l.top - b.bottom), seenGap: Math.round(l.top - seen), rows, between }; })()`);
            check(`${at}the list sits right under the toolbar`, gap.gap >= 0 && gap.gap <= 20, JSON.stringify(gap));
            check(`${at}the toolbar's controls are 12 px above the list (the mock, Codex Designer's MUST 2; on a phone the State menu is a 44 px target since task #24554, so its bottom is the row's and the gap is 12 there too, not the 18 under 32 px pills)`, Math.abs(gap.seenGap - 12) <= 1, JSON.stringify(gap));
            if (mobile) check(`${at}a phone's team row is 85 px, 86 with its divider (the mock, Codex Designer's MUST 1)`, gap.rows.length >= 4 && gap.rows.every(h => h >= 84 && h <= 86), JSON.stringify(gap.rows));
            await shot(`teams-list-${w}-${theme}`);
            if (!mobile && theme === 'dark') {
                const hov = await ev(`(() => { const rows = [...document.querySelectorAll('#group-table-view .ir-row')]; const words = x => [...x.querySelectorAll('.ir-actions button')].map(b => b.classList.contains('ir-more') ? b.getAttribute('aria-label') : b.textContent.trim()); return { live: words(rows[0]), archived: words(rows.at(-1)) }; })()`);
                check(`${at}the hover: Open team, Sleep, More; an archived team: Open team, Restore, More`, hov.live[0] === 'Open team' && hov.live[1] === 'Sleep' && /^More actions/.test(hov.live.at(-1)) && hov.archived[0] === 'Open team' && hov.archived[1] === 'Restore', JSON.stringify(hov));
                await ev(`(() => { const b = document.querySelector('#group-table-view .team-tb-filter [data-filter="archived"]') || [...document.querySelectorAll('#group-table-view .team-tb-filter [role=menuitemcheckbox]')].find(x => /^Archived/.test(x.getAttribute('aria-label'))); b.click(); return true; })()`);
                await waitFor(`document.querySelectorAll('#group-table-view .ir-row').length === 1`, 'Archived lists the archived team alone', 8000).catch(() => {});
                const only = await ev(`[...document.querySelectorAll('#group-table-view .ir-row .ir-name')].map(n => n.textContent)`);
                check(`${at}Archived lists the archived team alone`, JSON.stringify(only) === '["q2-promo-sprint"]', JSON.stringify(only));
                await ev(`(() => { const b = document.querySelector('#group-table-view .team-tb-filter [data-filter="all"]'); b.click(); return true; })()`);
                await waitFor(`document.querySelectorAll('#group-table-view .ir-row').length === 5`, 'All lists every team again', 8000).catch(() => {});
            }
        }
    } catch (e) { failures.push(String(e && e.stack || e)); console.log(e); }
    await client.close();
    if (failures.length) { console.log(`teams_list_rows: ${failures.length} failed`); process.exit(1); }
    console.log('teams_list_rows: all checks passed'); process.exit(0);
})();
