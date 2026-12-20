// Task #26888 (the Operator-approved Teams colors mock, task #26867): the Teams view is flat hairline rows with an 8 px status dot, and colour only says what needs you (amber: the rail,
// the dot, "N needs you") and what is working (green: the dot and the working count). Everything else is grey: no avatar tile, no rounded card, no pill, no blue. At 390 (the phone Teams home)
// and 1280 (the desktop Teams view). The Agents view is not touched. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
// The colour a token resolves to, as the page paints it
const tokenJs = `(n => { const e = document.createElement('i'); e.style.color = 'var(' + n + ')'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; })`;
// coral-go-team's Lead Dev has a question open to the person: a team's row is amber only while an agent is blocked on them (task #27118), so a file in review would not light it
const needsMock = `(() => { const f = window.fetch; window.fetch = (input, init) => { const u = String(input?.url || input); if (u.includes('/api/operator-asks')) return Promise.resolve(new Response(JSON.stringify([{ board: 'coral-go-team', board_label: '', kind: 'ask', id: 7, asker: 'Lead Dev', text: 'Ship it?', at: new Date().toISOString(), buttons: [] }]), { status: 200, headers: { 'Content-Type': 'application/json' } })); return f(input, init); }; return true; })()`;
const readAsks = `(async () => { const base = window.__coralStatic || '/static/'; await (await import(base + 'operator_asks.js')).refreshOperatorAsks(true); T.render.renderLiveSessions(T.state.liveSessions); if (innerWidth < 640) await (await import(base + 'mobile.js')).syncMobileAgentList(); return true; })()`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect({ phoneView: 'teams' });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-phone-agents-view');` }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const seed = `(() => { const m = window.__m; for (const id of Object.keys(m.agents)) delete m.agents[id];
            for (const team of ['coral-go-team', 'coral-windows-team', 'coral-docs-team']) for (const [i, name] of ['Orchestrator', 'Lead Dev', 'DevOps'].entries()) m.add(team + i, name, 3, { board_project: team, display_name: name, board_is_orchestrator: i === 0, sleeping: false });
            m.add('solo', 'Solo Research', 3, { display_name: 'Solo Research', sleeping: false });
            T.state.liveSessions = Object.values(m.agents).map(a => ({ ...m.entry(a), working: /windows-team0$/.test(a.name), board_task: /windows-team0$/.test(a.name) ? { id: 1, title: 'A task' } : null, summary: 'Doing a thing for ' + (a.board_project || 'nobody') }));
            T.render.renderLiveSessions(T.state.liveSessions); return true; })()`;

        // ---- phone 390
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(needsMock);
        await ev(seed);
        await ev(readAsks);
        const root = '#mobile-session-list';
        await waitFor(`document.querySelectorAll('${root} .desktop-team-row').length === 3 && !document.querySelector('${root} .desktop-team-pulse').textContent.includes('Loading')`, '390: three shared team rows', 8000);
        await waitFor(`!!document.querySelector('${root} .pt-needs-inline')`, '390: a team that needs you', 8000);
        const P = await ev(`(() => { const tok=${tokenJs}; return {
            rows:[...document.querySelectorAll('${root} .desktop-team-row')].map(b => { const r=b.getBoundingClientRect(),s=getComputedStyle(b),n=b.querySelector('.pt-needs-inline'),w=b.querySelector('.pt-working-count'); return {name:b.querySelector('strong').textContent,left:r.left,width:r.width,radius:s.borderTopLeftRadius,rail:s.borderLeftWidth,bg:s.backgroundColor,dots:b.querySelectorAll('.desktop-team-dot,.phone-team-avatar').length,needs:n&&{text:n.textContent,color:getComputedStyle(n).color},working:w&&{text:w.textContent,color:getComputedStyle(w).color},pulse:b.querySelector('.desktop-team-pulse').textContent}; }),
            solo:[...document.querySelectorAll('${root} .session-group-item')].filter(b=>!b.closest('.desktop-team-row')).map(b=>({avatar:b.querySelector('.session-avatar')?.getBoundingClientRect().width,left:b.getBoundingClientRect().left,width:b.getBoundingClientRect().width})),
            warning:tok('--warning-text'),working:tok('--working'),vw:innerWidth,wide:document.documentElement.scrollWidth<=innerWidth,
            modes:document.querySelectorAll('.phone-teams-toggle button,[data-on-click="phone-teams-mode"]').length,
            plusBg:getComputedStyle(document.querySelector('[data-phone-teams-new]')).backgroundColor,plusColor:getComputedStyle(document.querySelector('[data-phone-teams-new]')).color,text:tok('--text-primary')
        }; })()`);
        assert.equal(P.rows.length,3,'390: all three teams');
        assert.equal(P.solo.length,1,'390: the solo agent remains under Projects');
        assert.ok(P.solo[0].avatar>=44,'390: Projects uses the full avatar card');
        for(const card of P.solo) { assert.equal(card.left,12,'390: agent card has approved 12px viewport inset'); assert.equal(card.width,P.vw-24,'390: agent card has equal 12px insets'); }
        for(const r of P.rows){
            assert.equal(r.left,0,`${r.name}: team container starts at viewport edge`);assert.equal(r.width,P.vw,`${r.name}: team container spans viewport`);
            assert.equal(r.radius,'0px',`${r.name}: no rounded team card`);assert.equal(r.rail,'0px',`${r.name}: no rail`);
            assert.equal(r.bg,'rgba(0, 0, 0, 0)',`${r.name}: no tint`);assert.equal(r.dots,0,`${r.name}: no team status dot/avatar`);
        }
        const needs=P.rows.filter(r=>r.needs),works=P.rows.filter(r=>r.working);
        assert.equal(needs.length,1,'390: one team needs you');assert.match(needs[0].needs.text,/^1 needs you$/);
        assert.equal(needs[0].needs.color,P.warning,'390: amber needs words');
        assert.equal(needs[0].pulse.match(/needs you/g).length,1,'390: need signal occurs once');
        assert.equal(works.length,1,'390: one team on a task');assert.equal(works[0].working.color,P.working);
        assert.match(works[0].pulse,/^1 on a task$/,'390: one work signal');
        assert.equal(P.modes,0,'390: no view switch');assert.equal(P.plusBg,'rgba(0, 0, 0, 0)','390: bare creation button');assert.equal(P.plusColor,P.text);
        assert.ok(P.wide,'390: no horizontal overflow');

        // ---- desktop 1280
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); return true; })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(needsMock); await ev(seed); await ev(readAsks);
        await ev(`document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); true`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 3 && document.querySelector('.desktop-team-row').getBoundingClientRect().width > 150`, '1280: three team rows', 8000);
        await waitFor(`!!document.querySelector('.desktop-team-row .pt-needs-inline')`, '1280: a team that needs you', 8000);
        await waitFor(`[...document.querySelectorAll('.desktop-team-row .desktop-team-pulse')].every(p => p.textContent.trim() && !/Loading/.test(p.textContent))`, '1280: the team counts drawn', 8000);
        // Task #27667 (the approved Calm Tree list): the desktop team row has no dot, rail or tint; its second line is amber "N needs you" (unseen only) and blue "M working", with Idle or "N asleep" when neither
        const D = await ev(`(() => { const tok = ${tokenJs};
            const one = li => { const cs = getComputedStyle(li), nt = li.querySelector('.pt-needs-inline'), wk = li.querySelector('.pt-working-count');
                return { name: li.querySelector('strong').textContent, needs: !!nt, rail: cs.borderLeftWidth, bg: cs.backgroundColor, dots: li.querySelectorAll('.desktop-team-dot').length,
                    needsText: nt ? { text: nt.textContent, color: getComputedStyle(nt).color } : null, working: wk ? { text: wk.textContent, color: getComputedStyle(wk).color } : null, muted: [...li.querySelectorAll('.desktop-team-pulse .pt-muted-seg')].map(e => getComputedStyle(e).color), pulse: li.querySelector('.desktop-team-pulse').textContent }; };
            return { rows: [...document.querySelectorAll('.desktop-team-row')].map(one), warningText: tok('--warning-text'), working: tok('--working'), muted: tok('--text-muted') }; })()`);
        const dn = D.rows.filter(r => r.needs), dw = D.rows.filter(r => r.working), di = D.rows.filter(r => !r.needs && !r.working);
        assert.equal(dn.length, 1, '1280: one team needs you ' + JSON.stringify(D.rows)); assert.equal(dw.length, 1, '1280: one team is working');
        assert.equal(dn[0].needsText.color, D.warningText, '1280: amber "N needs you"'); assert.match(dn[0].pulse, /^\d+ needs you( · \d+ on a task)?$/, '1280: needs you leads the signal line ' + dn[0].pulse);
        assert.equal(dw[0].working.color, D.working, '1280: the working count is the working blue'); assert.match(dw[0].pulse, /^(\d+ needs you · )?\d+ on a task$/, '1280: the signal line has no ready or asleep counts ' + dw[0].pulse);
        for (const r of D.rows) { assert.equal(r.dots, 0, `1280 ${r.name}: no status dot`); assert.equal(r.rail, '0px', `1280 ${r.name}: no rail`); assert.equal(r.bg, 'rgba(0, 0, 0, 0)', `1280 ${r.name}: no tint`); }
        for (const r of di) assert.match(r.pulse, /^(Idle|\d+ asleep)$/, `1280 ${r.name}: Idle, or how many are asleep ` + r.pulse);
        console.log('PASS teams_colors: 390: flat rows, an 8 px dot, amber for needs you, green for working; 1280: no dot, amber needs you, blue working, Idle');
    } finally { await removeBoards(ev, ['coral-go-team', 'coral-windows-team', 'coral-docs-team']); await client.close(); }
})().catch(e => { console.log(e && e.stack || e); process.exitCode = 1; });
