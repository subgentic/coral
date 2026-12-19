// Task #26968 (Operator report on v2.1.48 live, desktop Teams view + phone team sheet):
// In an open team's roster in Teams view, asleep members fold behind one "N asleep" row
// (unfolded only on click), even when only 1-3 members are asleep or every agent was put to sleep
// one by one without sleeping the team. A selected/open asleep agent stays visible while the rest fold.
// An all-asleep team never shows a stray "No task N" subgroup header (even if a member has terminal_gone).
// Tested for both a remote computer team (@box/enrichment-router) and a local team, at 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs, waitStable } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const BASE = require('./test_base').BASE;

const makeSession = (overrides) => ({
    name: 'agent',
    display_name: 'Agent',
    agent_type: 'claude',
    server: 'local',
    status: 'Sleeping',
    summary: '',
    model: 'claude-opus-5-5',
    working_directory: '/tmp/work',
    working: false,
    waiting_for_input: false,
    awaiting_user: false,
    not_started: false,
    stuck: false,
    done: false,
    archived: false,
    sleeping: true,
    sleep_reason: null,
    board_unread: 0,
    board_is_orchestrator: false,
    ...overrides,
});

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({
            source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.removeItem('coral-teams-show-all'); localStorage.removeItem('coral-phone-agents-view');`,
        });

        const remoteAllAsleep = [
            makeSession({ session_id: 'rem-orch', name: 'orch', display_name: 'Orchestrator', server: 'box', board_project: 'enrichment-router', board_is_orchestrator: true }),
            makeSession({ session_id: 'rem-lead', name: 'lead', display_name: 'Lead', server: 'box', board_project: 'enrichment-router' }),
            makeSession({ session_id: 'rem-rev', name: 'rev', display_name: 'Reviewer', server: 'box', board_project: 'enrichment-router' }),
            makeSession({ session_id: 'rem-dev', name: 'dev', display_name: 'DevOps Engineer', server: 'box', board_project: 'enrichment-router' }),
            makeSession({ session_id: 'rem-qa', name: 'qa', display_name: 'QA', server: 'box', board_project: 'enrichment-router' }),
        ];
        const localMixed = [
            makeSession({ session_id: 'loc-orch', name: 'loc-orch', display_name: 'Orchestrator', server: 'local', board_project: 'local-mixed', board_is_orchestrator: true, sleeping: false, status: 'Idle' }),
            makeSession({ session_id: 'loc-w1', name: 'loc-w1', display_name: 'Builder', server: 'local', board_project: 'local-mixed', sleeping: false, working: true, status: 'Working', board_task: { id: 1, title: 'Work' } }),
            makeSession({ session_id: 'loc-s1', name: 'loc-s1', display_name: 'Nap One', server: 'local', board_project: 'local-mixed', sleeping: true }),
            makeSession({ session_id: 'loc-s2', name: 'loc-s2', display_name: 'Nap Two', server: 'local', board_project: 'local-mixed', sleeping: true }),
        ];

        // ── 1280: Desktop Teams view ──
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);

        const seed1280 = async (sessions, opts = {}) => {
            await ev(`(() => {
                for (const k of Object.keys(localStorage)) if (k.startsWith('coral-sleeping-expanded:')) localStorage.removeItem(k);
                localStorage.setItem('coral-desktop-agent-view', 'teams');
                localStorage.setItem('coral-teams-show-all', ${JSON.stringify(opts.showAll ? 'true' : 'false')});
                T.state.hub = true;
                T.state.cloud = false;
                T.state.servers = [{ id: 'local', label: 'This computer', status: 'online' }, { id: 'box', label: 'Box', status: 'online' }];
                T.state.selectedTeam = null;
                T.state.atWelcome = false;
                T.state.liveSessions = ${JSON.stringify(sessions)};
                T.state.currentSession = ${opts.selectId ? `(() => { const s = T.state.liveSessions.find(x => x.session_id === ${JSON.stringify(opts.selectId)}); return s ? { ...s, type: 'live' } : null; })()` : 'null'};
                T.render.renderLiveSessions(T.state.liveSessions);
                document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
                return true;
            })()`);
            await ev(`(async()=>{await (await import((window.__coralStatic||'/static/')+'import_once.js')).importOnce('./active_teams.js'); T.render.renderLiveSessions(T.state.liveSessions); return true})()`);
            await ev(framesJs(4));
        };

        const openRoster1280 = async (teamKey) => {
            await waitFor(`!!document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"][data-team=${JSON.stringify(teamKey)}]')`, '1280: team fold button present for ' + teamKey, 6000, `({cloud:T.state.cloud,servers:T.state.servers,rows:T.state.liveSessions.map(s=>[s.session_id,s.server,s.board_project]),html:document.querySelector('#live-sessions-list, #mobile-session-list')?.innerHTML.slice(0,10000)})`);
            await ev(`(() => { const b = document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"][data-team=${JSON.stringify(teamKey)}]'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
            await waitFor(`!!document.querySelector('.desktop-team-row:has([data-team=${JSON.stringify(teamKey)}]) .desktop-team-agents')`, '1280: roster opens for ' + teamKey, 4000);
            await ev(framesJs(3));
        };

        const readRoster1280 = (teamKey) => ev(`(() => {
            const ul = document.querySelector('.desktop-team-row:has([data-team=${JSON.stringify(teamKey)}]) .desktop-team-agents');
            if (!ul) return null;
            const rows = [...ul.querySelectorAll('.session-group-item')].map(li => ({ id: li.dataset.sessionId, current: li.classList.contains('list-row-current'), asleep: li.classList.contains('sleeping') }));
            const subs = [...ul.querySelectorAll('.status-sub[data-status]')].map(li => li.textContent.replace(/\\s+/g, ' ').trim());
            const fold = ul.querySelector('.sleeping-summary-row button');
            return { rows, subs, fold: fold ? { text: fold.textContent.replace(/\\s+/g, ' ').trim(), exp: fold.getAttribute('aria-expanded') } : null };
        })()`);

        // Case 1a: Remote all-asleep team (5 members put to sleep one-by-one), none selected
        await seed1280([...remoteAllAsleep, ...localMixed], { showAll: true });
        await openRoster1280('@box/enrichment-router');
        let r = await readRoster1280('@box/enrichment-router');
        check(r && r.rows.length === 0, '1280 remote all-asleep (unselected): zero unfolded rows, got ' + JSON.stringify(r));
        check(r && r.subs.length === 0, '1280 remote all-asleep (unselected): zero No task / On a task headers, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === 'Sleeping 5' && r.fold.exp === 'false', '1280 remote all-asleep (unselected): folded "Sleeping 5" row, got ' + JSON.stringify(r));
        // Unfold on click, then re-fold
        if (r && r.fold) {
            await ev(`document.querySelector('.desktop-team-row:has([data-team="@box/enrichment-router"]) .sleeping-summary-row button').click(); true`);
            await ev(framesJs(3));
            const open = await readRoster1280('@box/enrichment-router');
            check(open && open.rows.length === 5 && open.fold?.exp === 'true', '1280 remote all-asleep: click unfolds all 5 rows, got ' + JSON.stringify(open));
            await ev(`document.querySelector('.desktop-team-row:has([data-team="@box/enrichment-router"]) .sleeping-summary-row button').click(); true`);
            await ev(framesJs(3));
            const closed = await readRoster1280('@box/enrichment-router');
            check(closed && closed.rows.length === 0 && closed.fold?.exp === 'false', '1280 remote all-asleep: second click re-folds, got ' + JSON.stringify(closed));
        }

        // Case 1b: Remote all-asleep team with Orchestrator selected
        await seed1280([...remoteAllAsleep, ...localMixed], { selectId: 'rem-orch' });
        await openRoster1280('@box/enrichment-router');
        r = await readRoster1280('@box/enrichment-router');
        check(r && r.rows.length === 1 && r.rows[0].id === 'rem-orch' && r.rows[0].current, '1280 remote all-asleep (orch selected): only selected Orchestrator visible, got ' + JSON.stringify(r));
        check(r && r.subs.length === 0, '1280 remote all-asleep (orch selected): no No task header, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === 'Sleeping 4' && r.fold.exp === 'false', '1280 remote all-asleep (orch selected): other 4 fold into "Sleeping 4", got ' + JSON.stringify(r));

        // Case 1c: Remote all-asleep team matching Operator photo (Orchestrator selected + 1 terminal_gone + 3 plain asleep)
        const photoCase = remoteAllAsleep.map(s => s.session_id === 'rem-qa' ? { ...s, sleep_reason: 'terminal_gone' } : s);
        await seed1280([...photoCase, ...localMixed], { selectId: 'rem-orch' });
        await openRoster1280('@box/enrichment-router');
        r = await readRoster1280('@box/enrichment-router');
        check(r && r.subs.length === 0, '1280 photo case (1 terminal_gone + 3 plain asleep): no stray "No task 1" header, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === 'Sleeping 3' && r.fold.exp === 'false', '1280 photo case: 3 plain asleep members fold behind "Sleeping 3" (not left unfolded by <=3 cap), got ' + JSON.stringify(r));
        check(r && r.rows.map(x => x.id).sort().join(',') === 'rem-orch,rem-qa', '1280 photo case: only selected Orchestrator and terminal_gone row visible, got ' + JSON.stringify(r));

        // Case 1d: Local mixed team (both task groups + 2 asleep), unselected asleep -> 2 asleep fold; selected asleep -> stays visible + 1 asleep fold
        await seed1280([...localMixed, makeSession({ session_id: 'loc-w2', display_name: 'Reviewer', board_project: 'local-mixed', sleeping: false, status: 'Idle' })], { selectId: 'loc-orch' });
        await openRoster1280('local-mixed');
        r = await readRoster1280('local-mixed');
        check(r && r.rows.filter(x => x.asleep).length === 0 && r.rows.length === 3, '1280 local mixed: only 3 awake rows visible, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === 'Sleeping 2' && r.fold.exp === 'false', '1280 local mixed: 2 asleep members fold behind "Sleeping 2", got ' + JSON.stringify(r));
        // #27004: compare the actual text and count with the adjacent task headings.
        const card = 'document.querySelector(".desktop-team-open-page[data-team=local-mixed]").closest(".desktop-team-row")';
        const pos = await ev(`(() => {
            const row = ${card}, page = row.querySelector('.desktop-team-open-page');
            row.scrollIntoView({block:'nearest'});
            const box = page.getBoundingClientRect(), rect = row.getBoundingClientRect();
            const heads = [...row.querySelectorAll('.status-sub button')].map(b => {
                const name = b.querySelector('.status-name'), count = b.querySelector('.session-group-count');
                return [name.textContent.trim(), name.getBoundingClientRect().left, getComputedStyle(name).font,
                    getComputedStyle(count).font, getComputedStyle(count).color, count.getBoundingClientRect().left - name.getBoundingClientRect().right];
            });
            const fold = row.querySelector('.sleeping-summary-row button');
            return {heads, label:fold.getAttribute('aria-label'), right:rect.right-box.right, x:box.x+box.width/2, y:box.y+box.height/2,
                clip:{x:rect.x,y:rect.y,width:rect.width,height:rect.height,scale:1}};
        })()`);
        check(pos.heads.map(h => h[0]).join() === 'On a task,No task,Sleeping' &&
            pos.heads.every(h => JSON.stringify(h.slice(1)) === JSON.stringify(pos.heads[0].slice(1))) &&
            pos.label.includes('Sleeping 2'), 'aligned heading and accessible count ' + JSON.stringify(pos));
        check(pos.right > 20 && pos.right < 90, 'Open team page icon sits beside the name, left of the menu and chevron (task #27667), distance from the row edge ' + pos.right);
        const shot = async name => {
            if (!process.env.CORAL_SCREENSHOT_DIR) return;
            const fs = require('node:fs'), dir = process.env.CORAL_SCREENSHOT_DIR;
            fs.mkdirSync(dir, {recursive:true});
            const {data} = await Page.captureScreenshot({clip:pos.clip});
            fs.writeFileSync(require('node:path').join(dir, 'fold-' + name + '.png'), Buffer.from(data,'base64'));
        };
        const face = `(() => {
            const button = ${card}.querySelector('.desktop-team-open-page');
            const s = getComputedStyle(button.firstElementChild || button);
            return [s.color,s.backgroundColor,s.borderTopColor,s.borderTopWidth];
        })()`;
        const rest = await ev(face);
        await shot('rest');
        await client.Input.dispatchMouseEvent({type:'mouseMoved',x:pos.x,y:pos.y});
        await ev(`Promise.all(${card}.getAnimations({subtree:true}).filter(a => a.transitionProperty).map(a => a.finished))`);
        const hover = await ev(face);
        check(rest[0] !== hover[0], 'Team page icon changes colour on hover ' + JSON.stringify({rest,hover}));
        await shot('hover');
        await client.Input.dispatchMouseEvent({type:'mouseMoved',x:900,y:500});
        await ev(`${card}.querySelector('.desktop-team-toggle').focus()`);
        await client.Input.dispatchKeyEvent({type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        await client.Input.dispatchKeyEvent({type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        await ev(`Promise.all(${card}.getAnimations({subtree:true}).filter(a => a.transitionProperty).map(a => a.finished))`);
        check(await ev(`${card}.querySelector('.desktop-team-open-page').matches(':focus-visible')`) &&
            JSON.stringify(await ev(face)) === JSON.stringify(hover), 'Team page keyboard focus matches hover');
        await seed1280([...remoteAllAsleep, ...localMixed], { selectId: 'loc-s1' });
        await openRoster1280('local-mixed');
        r = await readRoster1280('local-mixed');
        check(r && r.rows.some(x => x.id === 'loc-s1' && x.current) && r.rows.filter(x => x.asleep).length === 1, '1280 local mixed (asleep selected): selected asleep member visible, got ' + JSON.stringify(r));
        check(r && r.fold && r.fold.text === 'Sleeping 1' && r.fold.exp === 'false', '1280 local mixed (asleep selected): remaining 1 folds behind "Sleeping 1", got ' + JSON.stringify(r));

        // #27001: rebuilding the roster must keep focus on this team's button.
        const toggle = card + '.querySelector(".sleeping-summary-row button")';
        for (const expanded of ['true', 'false']) {
            await ev(`${toggle}.focus()`);
            for (const type of ['keyDown', 'keyUp']) {
                await client.Input.dispatchKeyEvent({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : '' });
            }
            await ev(framesJs(3));
            check(await ev(`${toggle}.getAttribute('aria-expanded') === '${expanded}'`), '1280: Enter toggles Sleeping, expanded=' + expanded);
            check(await ev(`document.activeElement === ${toggle}`),
                '1280: Enter keeps focus on Sleeping, expanded=' + expanded);
        }
        for (const width of [820, 1280]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: true });
            await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await seed1280(localMixed, { selectId: 'loc-orch' });
            await openRoster1280('local-mixed');
            if (width === 820) {
                await ev(`if (!document.querySelector('.sidebar').classList.contains('tablet-open')) document.querySelector('.tablet-sidebar-toggle').click(); true`);
                await waitFor(`document.querySelector('.desktop-team-row').getBoundingClientRect().left >= 0`, '820: tablet sidebar is on screen', 4000);
                await waitStable(ev, `JSON.stringify(document.querySelector('.desktop-team-row').getBoundingClientRect().toJSON())`, '820: tablet sidebar has stopped sliding', 150);
            }
            const target = await ev(`(() => {
                const b = ${toggle}, r = b.getBoundingClientRect();
                return {coarse: matchMedia('(pointer: coarse)').matches, height: r.height, width: r.width, min: getComputedStyle(b).minHeight};
            })()`);
            check(target.coarse && target.height >= 44 && target.width >= 44,
                width + ' touch: Sleeping is a 44px target ' + JSON.stringify(target));
            const tools = await ev(`(() => {
                const row = document.querySelector('.desktop-team-row:has([data-team="local-mixed"])');
                const box = row.querySelector('.desktop-team-tools');
                const rect = e => { const r = e.getBoundingClientRect(); return {left:r.left, right:r.right, top:r.top, bottom:r.bottom, width:r.width, height:r.height}; };
                return {row:rect(row), box:rect(box), buttons:[...box.querySelectorAll('.group-kebab-btn, .desktop-team-fold')].map(rect)};
            })()`);
            const inside = (b, r) => b.left >= r.left && b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom;
            check(tools.row.left >= 0 && tools.row.right <= width && tools.buttons.length === 2 && tools.buttons.every(b => b.width >= 44 && b.height >= 44 && inside(b, tools.box) && inside(b, tools.row)) && tools.buttons[0].right <= tools.buttons[1].left,
                width + ' touch: both 44px team tools fit inside their container and row without overlap ' + JSON.stringify(tools));
            console.log(width + ' coarse team-tool rects: ' + JSON.stringify(tools));
        }

        // ── 390: Phone Teams roster sheet ──
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => {
            for (const k of Object.keys(localStorage)) if (k.startsWith('coral-sleeping-expanded:')) localStorage.removeItem(k);
            localStorage.removeItem('coral-phone-agents-view');
            T.state.hub = true;
            T.state.servers = [{ id: 'local', label: 'This computer', status: 'online' }, { id: 'box', label: 'Box', status: 'online' }];
            T.state.liveSessions = ${JSON.stringify([...remoteAllAsleep, ...localMixed])};
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        await ev(framesJs(4));

        // Open remote all-asleep team's roster sheet with Orchestrator selected
        await ev(`(async () => {
            const m = await import((window.__coralStatic || '/static/') + 'phone_teams.js');
            const orch = T.state.liveSessions.find(s => s.session_id === 'rem-orch');
            T.state.currentSession = { ...orch, type: 'live' };
            m.syncPhoneTeams();
            m.syncPhoneTeamHeader(T.state.currentSession);
            document.querySelector('#phone-team-chat-identity')?.click();
            return true;
        })()`);
        await waitFor(`!!document.querySelector('.phone-team-sheet[open]')`, '390: phone team sheet opens', 5000);
        await ev(framesJs(3));
        const readSheet = () => ev(`(() => {
            const d = document.querySelector('.phone-team-sheet[open]');
            if (!d) return null;
            const rows = [...d.querySelectorAll('.phone-team-sheet-agent')].map(b => ({ id: b.dataset.sessionId, current: b.classList.contains('is-current') }));
            const fold = d.querySelector('[data-on-click="phone-team-sheet-asleep"]');
            return { rows, fold: fold ? { text: fold.textContent.replace(/\\s+/g, ' ').trim(), exp: fold.getAttribute('aria-expanded'), area: (${TOUCH_AREA})(fold) } : null };
        })()`);
        let s390 = await readSheet();
        check(s390 && s390.rows.length === 1 && s390.rows[0].id === 'rem-orch', '390 remote all-asleep sheet: only selected Orchestrator visible, got ' + JSON.stringify(s390));
        check(s390 && s390.fold && s390.fold.text === '4 asleep' && s390.fold.exp === 'false' && s390.fold.area.h >= 43.5, '390 remote all-asleep sheet: "4 asleep" 44px fold button, got ' + JSON.stringify(s390));
        if (s390 && s390.fold) {
            await ev(`document.querySelector('.phone-team-sheet[open] [data-on-click="phone-team-sheet-asleep"]').click(); true`);
            await ev(framesJs(3));
            const s390Open = await readSheet();
            check(s390Open && s390Open.rows.length === 5 && s390Open.fold?.exp === 'true', '390 remote all-asleep sheet: click unfolds all 5 rows, got ' + JSON.stringify(s390Open));
        }

        // Open local mixed team's roster sheet (2 awake + 2 asleep)
        await ev(`(async () => {
            const m = await import((window.__coralStatic || '/static/') + 'phone_teams.js');
            const orch = T.state.liveSessions.find(s => s.session_id === 'loc-orch');
            T.state.currentSession = { ...orch, type: 'live' };
            m.syncPhoneTeamHeader(T.state.currentSession);
            document.querySelector('#phone-team-chat-identity')?.click();
            return true;
        })()`);
        await waitFor(`!!document.querySelector('.phone-team-sheet[open]')`, '390: local mixed team sheet opens', 5000);
        await ev(framesJs(3));
        s390 = await readSheet();
        check(s390 && s390.rows.length === 2 && s390.fold && s390.fold.text === '2 asleep' && s390.fold.exp === 'false', '390 local mixed sheet: 2 awake + "2 asleep" fold, got ' + JSON.stringify(s390));

        check(await ev(`document.querySelector('.phone-team-sheet[open] .phone-team-full-page').getBoundingClientRect().height >= 44`), '390: full Team page target stays 44px');
        // Enough awake workers to push the toggle below a freshly opened sheet.
        const workers = Array.from({ length: 16 }, (_, i) => makeSession({
            session_id: 'extra-' + i, display_name: 'Worker ' + i, board_project: 'local-mixed', sleeping: false, status: 'Idle',
        }));
        await ev(`(async () => {
            const m = await import((window.__coralStatic || '/static/') + 'phone_teams.js');
            T.state.liveSessions.push(...${JSON.stringify(workers)});
            m.syncPhoneTeams();
            m.syncPhoneTeamHeader(T.state.currentSession);
            document.querySelector('#phone-team-chat-identity').click();
        })()`);
        const phoneToggle = `document.querySelector('.phone-team-sheet[open] [data-on-click="phone-team-sheet-asleep"]')`;
        for (const expanded of ['true', 'false']) {
            await ev(`${phoneToggle}.scrollIntoView({block:'center'}); ${phoneToggle}.click()`);
            await ev(framesJs(3));
            check(await ev(`(() => {
                const b = ${phoneToggle}, box = b.getBoundingClientRect(), sheet = b.closest('dialog').getBoundingClientRect();
                return b === document.activeElement && b.getAttribute('aria-expanded') === '${expanded}' &&
                    box.top >= sheet.top && box.bottom <= Math.min(sheet.bottom, innerHeight);
            })()`), '390: long sheet keeps focused toggle in view, expanded=' + expanded);
        }
        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS teams_asleep_members_fold: asleep members fold behind "N asleep" in open Teams view (local & remote, 1280 & 390)');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e.message || e); process.exitCode = 1; });
