// Task #26748 (the Operator 08:50Z & 08:51Z: "The coral-go-team font is too small. Have it be the same size as the Orchestrator font", "only for the Teams View, not the agents view"):
// In the Teams view (desktop sidebar at 1280 and phone Teams list at 390), a team row's name uses the same font-size and font-weight as an agent row's name (at rest and selected/needs-you),
// long team names still truncate with ellipsis without crowding the count or tools, and the classic Agents view's team group headers remain unchanged. Isolated dev server, stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const failures = [];
    const check = (name, ok, detail = '') => {
        if (ok) console.log(`  ok  ${name}`);
        else { failures.push(`${name}: ${detail}`); console.log(`  FAIL ${name} ${detail}`); }
    };
    const stubNeeds = () => ev(`(() => {
        const f = window.fetch;
        window.fetch = (input, init) => {
            const u = String(input?.url || input);
            if (u.includes('/api/team-artifacts?') && u.includes('team=coral-go-team')) {
                return Promise.resolve(new Response(JSON.stringify({ total: 1, artifacts: [{ name: 'review.md' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            return f(input, init);
        };
        return true;
    })()`);

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // 1. Desktop Teams view at 1280x900
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => {
            localStorage.setItem('coral-desktop-agent-view', 'teams');
            localStorage.setItem('coral-group-team', 'true');
            localStorage.setItem('coral-group-task', 'true');
            localStorage.setItem('coral-show-summary', 'true');
            localStorage.setItem('coral-show-model', 'true');
            localStorage.removeItem('coral-status-folded');
            localStorage.removeItem('coral-sidebar-width');
            return true;
        })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => {
            window.__m.agents = {};
            const longTeam = 'very-long-enterprise-platform-operations-team';
            const addTeam = (team, names, asleep = []) => {
                for (const [i, name] of names.entries()) {
                    window.__m.add(team + ':' + name, name, 3, { board_project: team, display_name: name, board_is_orchestrator: i === 0, sleeping: asleep.includes(name) });
                }
            };
            addTeam('coral-go-team', ['Orchestrator', 'Backend Dev', 'Frontend Dev', 'QA Engineer'], ['QA Engineer']);
            addTeam(longTeam, ['Orchestrator', 'DevOps']);
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({
                ...window.__m.entry(a),
                model: 'claude-opus-5-5',
                working: a.display_name === 'Backend Dev',
                summary: a.display_name === 'Orchestrator' ? 'Add collapsed user-message navigator for finding prompts' : '',
            }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed');
            return true;
        })()`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 2 && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, 'desktop teams rendered', 8000);
        await ev(`document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click(); true`);
        await waitFor(`!!document.querySelector('.desktop-team-row .desktop-team-agents .session-group-item')`, 'desktop team expanded', 4000);
        await ev(framesJs(4));

        // Unselected desktop state: team row name vs unselected agent row name
        const deskRest = await ev(`(() => {
            const row = [...document.querySelectorAll('.desktop-team-row')].find(r => r.querySelector('.desktop-team-head strong')?.textContent.trim() === 'coral-go-team');
            const teamName = row.querySelector('.desktop-team-head strong');
            const agentName = row.querySelector('.desktop-team-agents .session-group-item:not(.active) .session-label');
            const tcs = getComputedStyle(teamName), acs = getComputedStyle(agentName);
            return { team: { size: tcs.fontSize, weight: tcs.fontWeight }, agent: { size: acs.fontSize, weight: acs.fontWeight } };
        })()`);
        check('1280 desktop Teams (rest): team name is 13.5px (the approved Calm Tree list, task #27667) and an agent name 13px', deskRest.team.size === '13.5px' && deskRest.agent.size === '13px', JSON.stringify(deskRest));
        check('1280 desktop Teams (rest): team name is 600 and an agent name 500', deskRest.team.weight === '600' && deskRest.agent.weight === '500', JSON.stringify(deskRest));

        // Selected desktop state (Orchestrator open, matching Operator's screenshot)
        await ev(`(() => { const row = [...document.querySelectorAll('.desktop-team-row')].find(r => r.querySelector('.desktop-team-head strong')?.textContent.trim() === 'coral-go-team'); [...row.querySelectorAll('.desktop-team-agents .session-group-item')].find(li => /Orchestrator/.test(li.textContent)).click(); return true; })()`);
        await waitFor(`T.state.currentSession?.display_name === 'Orchestrator' && T.state.currentSession?.board_project === 'coral-go-team'`, 'desktop Orchestrator opened', 6000);
        await ev(`T.render.renderLiveSessions(T.state.liveSessions); true`);
        await waitFor(`!!document.querySelector('.desktop-team-row.is-selected .desktop-team-agents .session-group-item.active .session-label')`, 'desktop Orchestrator selected', 6000);
        await ev(framesJs(4));
        await shot('teams-name-font-desktop-1280');

        const deskSelected = await ev(`(() => {
            const row = document.querySelector('.desktop-team-row.is-selected');
            const teamName = row.querySelector('.desktop-team-head strong');
            const agentName = row.querySelector('.desktop-team-agents .session-group-item.active .session-label');
            const tcs = getComputedStyle(teamName), acs = getComputedStyle(agentName);
            const teamFont = { size: tcs.fontSize, weight: tcs.fontWeight }, agentFont = { size: acs.fontSize, weight: acs.fontWeight }; // read now: the fold clicks below redraw the row and detach these nodes
            const r = e => e.getBoundingClientRect(), mid = b => (b.top + b.bottom) / 2;
            const n = r(teamName);
            const foldIcon = r(row.querySelector('.desktop-team-tools .desktop-team-fold svg'));
            const kebab = r(row.querySelector('.desktop-team-tools .group-kebab-btn svg, .desktop-team-tools .sidebar-kebab-btn svg'));
            const longRow = [...document.querySelectorAll('.desktop-team-row')].find(x => x.querySelector('.desktop-team-head strong')?.textContent.includes('very-long-'));
            const ls = longRow.querySelector('.desktop-team-head strong'), lc = longRow.querySelector('.desktop-team-count'), lt = longRow.querySelector('.desktop-team-tools');
            const lcs = getComputedStyle(ls);
            const restLong = {
                overflow: lcs.overflowX,
                ellipsis: lcs.textOverflow,
                truncated: ls.scrollWidth > ls.clientWidth,
                countRight: Math.round(r(lc).right),
                rowRight: Math.round(r(longRow).right),
                countVisible: r(lc).width > 0 && r(lc).height > 0,
            };
            longRow.querySelector('[data-on-click="desktop-team-fold"]').click();
            const openRow = [...document.querySelectorAll('.desktop-team-row')].find(x => x.querySelector('.desktop-team-head strong')?.textContent.includes('very-long-'));
            const ols = openRow.querySelector('.desktop-team-head strong'), olc = openRow.querySelector('.desktop-team-count'), olt = openRow.querySelector('.desktop-team-tools');
            const openLong = {
                truncated: ols.scrollWidth > ols.clientWidth,
                countRight: Math.round(r(olc).right),
                toolsLeft: Math.round(r(olt).left),
                countVisible: r(olc).width > 0 && r(olc).height > 0,
            };
            openRow.querySelector('[data-on-click="desktop-team-fold"]').click();
            return {
                team: teamFont,
                agent: agentFont,
                foldDelta: Math.round(Math.abs(mid(foldIcon) - mid(n))),
                kebabDelta: Math.round(Math.abs(mid(kebab) - mid(n))),
                long: { rest: restLong, open: openLong },
                noHScroll: document.documentElement.scrollWidth <= innerWidth + 1,
            };
        })()`);
        check('1280 desktop Teams (selected): team name 13.5px, the open Orchestrator 13px', deskSelected.team.size === '13.5px' && deskSelected.agent.size === '13px', JSON.stringify(deskSelected));
        check('1280 desktop Teams (selected): team name 600, the open Orchestrator 600 (selected)', deskSelected.team.weight === '600' && deskSelected.agent.weight === '600', JSON.stringify(deskSelected));
        check('1280 desktop Teams: tools icons stay level with team name', deskSelected.foldDelta <= 3 && deskSelected.kebabDelta <= 3, JSON.stringify(deskSelected));
        check('1280 desktop Teams: long team name truncates with ellipsis before count and tools', deskSelected.long.rest.overflow === 'hidden' && deskSelected.long.rest.ellipsis === 'ellipsis' && deskSelected.long.rest.truncated && deskSelected.long.rest.countVisible && deskSelected.long.rest.countRight <= deskSelected.long.rest.rowRight + 1 && deskSelected.long.open.truncated && deskSelected.long.open.countVisible && deskSelected.long.open.countRight <= deskSelected.long.open.toolsLeft + 1, JSON.stringify(deskSelected.long));
        check('1280 desktop Teams: no horizontal scroll', deskSelected.noHScroll, JSON.stringify(deskSelected));

        // Desktop classic Agents view unchanged
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'agents'); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await waitFor(`!document.querySelector('.desktop-team-row') && !!document.querySelector('#live-sessions-list .session-team-group > .board-card-header .group-name-text')`, 'desktop Agents view rendered', 4000);
        const deskAgents = await ev(`(() => {
            const h = document.querySelector('#live-sessions-list .session-team-group > .board-card-header .group-name-text');
            const cs = getComputedStyle(h);
            return { size: cs.fontSize, weight: cs.fontWeight };
        })()`);
        check('1280 desktop Agents view: team group header unchanged (14px / 600)', deskAgents.size === '14px' && deskAgents.weight === '600', JSON.stringify(deskAgents));

        // 2. Phone Teams view at 390x844
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => { localStorage.removeItem('coral-phone-agents-view'); return true; })()`);
        await stubNeeds();
        await ev(`(() => {
            window.__m.agents = {};
            for (const team of ['coral-go-team', 'coral-windows-team']) {
                for (const [i, name] of ['Orchestrator', 'Lead Dev', 'Reviewer'].entries()) {
                    window.__m.add(team + i, name, 3, { board_project: team, display_name: name, board_is_orchestrator: i === 0, sleeping: false });
                }
            }
            window.__m.add('solo1', 'Solo Research', 3, { display_name: 'Solo Research', sleeping: false });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => ({
                ...window.__m.entry(a),
                working: a.name === 'coral-go-team0',
                waiting_for_input: a.name === 'coral-go-team1',
                summary: a.board_project ? 'Walk Coral phone UI and team layout.' : 'Compare phone navigation patterns.',
                last_activity: new Date(Date.now() - 60000).toISOString(),
            }));
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        await waitFor(`document.querySelectorAll('.phone-team-row').length === 2 && document.querySelectorAll('.phone-solo-row').length === 1`, 'phone Teams rows rendered', 6000);
        await waitFor(`!!document.querySelector('.phone-team-row.needs-you')`, 'phone Teams needs-you row rendered', 6000);
        await ev(framesJs(4));
        await shot('teams-name-font-phone-390');

        const phoneTeams = await ev(`(() => {
            const read = sel => { const e = document.querySelector(sel); const cs = getComputedStyle(e); return { size: cs.fontSize, weight: cs.fontWeight }; };
            return {
                teamRest: read('.phone-team-row:not(.needs-you) .phone-team-copy strong'),
                teamNeeds: read('.phone-team-row.needs-you .phone-team-copy strong'),
                solo: read('.phone-solo-row .phone-team-copy strong'),
                noHScroll: document.documentElement.scrollWidth <= innerWidth + 1,
            };
        })()`);

        // Switch to Phone Agents view to compare against agent row names and verify Agents view group header unchanged
        await ev(`document.querySelector('.phone-teams-toggle [data-mode="agents"]').click(); true`);
        await waitFor(`document.getElementById('mobile-agent-list')?.dataset.phoneTeams === 'agents' && !!document.querySelector('#mobile-session-list .session-group-item.list-row .session-label') && !!document.querySelector('#mobile-session-list .session-team-group > .board-card-header .group-name-text')`, 'phone Agents view rendered', 6000);
        await ev(framesJs(4));

        const phoneAgents = await ev(`(() => {
            const read = sel => { const e = document.querySelector(sel); if (!e) return null; const cs = getComputedStyle(e); return { size: cs.fontSize, weight: cs.fontWeight }; };
            return {
                agentRest: read('#mobile-session-list .session-group-item.list-row:not(.needs-attention) .session-label'),
                agentNeeds: read('#mobile-session-list .session-group-item.list-row.needs-attention .session-label'),
                agentsGroupHead: read('#mobile-session-list .session-team-group > .board-card-header .group-name-text'),
            };
        })()`);

        check('390 phone Teams (rest): team name font-size equals agent name font-size', phoneTeams.teamRest.size === phoneAgents.agentRest?.size && phoneTeams.teamRest.size === phoneTeams.solo.size, JSON.stringify({ phoneTeams, phoneAgents }));
        check('390 phone Teams (rest): team name font-weight equals agent name font-weight', phoneTeams.teamRest.weight === phoneAgents.agentRest?.weight && phoneTeams.teamRest.weight === phoneTeams.solo.weight, JSON.stringify({ phoneTeams, phoneAgents }));
        check('390 phone Teams (needs-you): team name font-size and weight equal needs-attention agent name', phoneTeams.teamNeeds.size === phoneAgents.agentNeeds?.size && phoneTeams.teamNeeds.weight === phoneAgents.agentNeeds?.weight, JSON.stringify({ phoneTeams, phoneAgents }));
        check('390 phone Teams: no horizontal scroll', phoneTeams.noHScroll, JSON.stringify(phoneTeams));
        check('390 phone Agents view: team group header unchanged (14px / 600)', phoneAgents.agentsGroupHead?.size === '14px' && phoneAgents.agentsGroupHead?.weight === '600', JSON.stringify(phoneAgents));
    } finally {
        try { await client.close(); } catch {}
    }
    if (failures.length) {
        console.error(`teams_view_name_font_browser: ${failures.length} failed:\n` + failures.join('\n'));
        process.exit(1);
    }
    console.log('teams_view_name_font_browser: ok (1280 + 390 Teams view match agent names; Agents view unchanged)');
})().catch(e => { console.error(e); process.exit(1); });
