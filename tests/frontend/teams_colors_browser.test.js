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
            T.state.liveSessions = Object.values(m.agents).map(a => ({ ...m.entry(a), working: /windows-team0$/.test(a.name), summary: 'Doing a thing for ' + (a.board_project || 'nobody') }));
            T.render.renderLiveSessions(T.state.liveSessions); return true; })()`;

        // ---- phone 390
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(needsMock);
        await ev(seed);
        await ev(readAsks);
        await waitFor(`document.querySelectorAll('.phone-team-row').length === 3 && !document.querySelector('.phone-team-pulse').textContent.includes('Loading')`, '390: three team rows with counts', 8000);
        await waitFor(`!!document.querySelector('.phone-team-row.needs-you')`, '390: a team that needs you', 8000);
        const P = await ev(`(() => { const tok = ${tokenJs}, vw = innerWidth, rows = [...document.querySelectorAll('.phone-team-row, .phone-solo-row')];
            const one = b => { const cs = getComputedStyle(b), r = (b.closest('.phone-team-line') || b).getBoundingClientRect() /* a team row and its chevron span the screen (task #27625) */, dot = b.querySelector('.phone-team-dot'), nm = b.querySelector('strong').getBoundingClientRect(), nt = b.querySelector('.phone-team-needs-text'), wk = b.querySelector('.pt-working-count');
                return { name: b.querySelector('strong').textContent, needs: b.classList.contains('needs-you'), left: Math.round(r.left), width: Math.round(r.width), radius: cs.borderTopLeftRadius, bottom: cs.borderBottomWidth, rail: cs.borderLeftWidth + ' ' + cs.borderLeftColor, bg: cs.backgroundColor,
                    avatar: b.querySelectorAll('.phone-team-avatar, .phone-solo-avatar').length, count: b.querySelectorAll('.phone-team-count').length, dot: !!dot, nameInset: Math.round(nm.left - r.left - parseFloat(cs.borderLeftWidth) - parseFloat(cs.paddingLeft)),
                    needsText: nt ? { text: nt.textContent, color: getComputedStyle(nt).color, weight: getComputedStyle(nt).fontWeight } : null, working: wk ? { text: wk.textContent, color: getComputedStyle(wk).color } : null,
                    muted: [...b.querySelectorAll('.pt-muted-seg')].map(e => getComputedStyle(e).color), pulse: b.querySelector('.phone-team-pulse').textContent }; };
            const tg = [...document.querySelectorAll('.phone-teams-toggle button')].find(b => b.getAttribute('aria-pressed') === 'true'), plus = document.querySelector('.phone-teams-tools button:last-child'), cap = document.querySelector('.phone-teams-section');
            return { vw, rows: rows.map(one), warning: tok('--warning'), warningText: tok('--warning-text'), success: tok('--success'), successText: tok('--success-text'), muted: tok('--text-muted'), listPad: getComputedStyle(document.querySelector('.phone-teams-list')).paddingLeft,
                tabInk: getComputedStyle(tg, '::before').backgroundColor, human: tok('--chat-human-bg'), plusBg: getComputedStyle(plus).backgroundColor, plusColor: getComputedStyle(plus).color, text: tok('--text-primary'), capBorder: getComputedStyle(cap).borderBottomWidth, sr: document.documentElement.scrollWidth }; })()`);
        assert.equal(P.rows.length, 4, '390: three teams and a solo agent ' + JSON.stringify(P.rows));
        assert.equal(P.listPad, '0px', '390: the rows run edge to edge');
        for (const r of P.rows) {
            assert.equal(r.left, 0, `390 ${r.name}: starts at the screen edge`); assert.equal(r.width, P.vw, `390 ${r.name}: is the screen's width`);
            assert.equal(r.radius, '0px', `390 ${r.name}: no rounded card`); assert.equal(r.bottom, '1px', `390 ${r.name}: a hairline divider`);
            assert.equal(r.avatar, 0, `390 ${r.name}: no avatar tile`); assert.equal(r.count, 0, `390 ${r.name}: no count pill`);
            assert.equal(r.dot, false, `390 ${r.name}: no status dot (task #27629)`); assert.equal(r.nameInset, 0, `390 ${r.name}: the name starts at the row's left padding`);
            assert.ok(r.muted.every(c => c === P.muted), `390 ${r.name}: every non-working count is grey ${JSON.stringify(r.muted)} vs ${P.muted}`);
        }
        const needs = P.rows.filter(r => r.needs), working = P.rows.filter(r => r.working), idle = P.rows.filter(r => !r.needs && !r.working);
        assert.equal(needs.length, 1, '390: one team needs you');
        const n = needs[0];
        assert.equal(n.rail.replace(/^\S+ /, ''), 'rgba(0, 0, 0, 0)', '390: no amber rail (task #27629) ' + JSON.stringify(n)); assert.ok(idle.length && idle.every(r => r.bg === n.bg), '390: no amber background: the row is as the others (task #27629) ' + JSON.stringify(P.rows.map(r => r.bg)));
        assert.match(n.needsText.text, /^\d+ needs you$/, '390: plain "N needs you" text'); assert.equal(n.needsText.color, P.warningText, '390: in the amber text colour'); assert.ok(Number(n.needsText.weight) >= 600, '390: bold');
        assert.ok(!/needs you/.test(n.pulse.replace(n.needsText.text, '')), '390: the words are not said twice ' + n.pulse);
        assert.equal(working.length, 1, '390: one team is working ' + JSON.stringify(working.map(r => r.name)));
        assert.equal(working[0].working.color, P.successText, '390: the working count is green');
        for (const r of idle) { assert.equal(r.rail.replace(/^\S+ /, ''), 'rgba(0, 0, 0, 0)', `390 ${r.name}: no rail`); assert.equal(r.needsText, null, `390 ${r.name}: no needs text`); }
        assert.equal(P.capBorder, '1px', '390: the section heads have a hairline'); assert.notEqual(P.tabInk, P.human, '390: the active tab is not blue'); assert.equal(P.plusBg, 'rgba(0, 0, 0, 0)', '390: the + is bare'); assert.equal(P.plusColor, P.text, '390: in the text colour');
        assert.ok(P.sr <= P.vw, '390: no sideways scroll');

        // ---- desktop 1280
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); return true; })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(needsMock); await ev(seed); await ev(readAsks);
        await ev(`document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); true`);
        await waitFor(`document.querySelectorAll('.desktop-team-row').length === 3 && document.querySelector('.desktop-team-row').getBoundingClientRect().width > 150`, '1280: three team rows', 8000);
        await waitFor(`!!document.querySelector('.desktop-team-row.needs-you')`, '1280: a team that needs you', 8000);
        // the counts come with team_activity.js, a lazy module: until it loads each row says "Loading counts…" and has no working count (task #27568: read before it, under load, "one team is working" saw 0)
        await waitFor(`[...document.querySelectorAll('.desktop-team-row .desktop-team-pulse')].every(p => p.textContent.trim() && !/Loading/.test(p.textContent))`, '1280: the team counts drawn', 8000);
        const D = await ev(`(() => { const tok = ${tokenJs};
            const one = li => { const cs = getComputedStyle(li), dot = li.querySelector('.desktop-team-dot'), open = li.querySelector('[data-on-click="desktop-team-open"]'), ocs = getComputedStyle(open), nt = li.querySelector('.pt-needs-inline'), wk = li.querySelector('.pt-working-count');
                return { name: li.querySelector('strong').textContent, needs: li.classList.contains('needs-you'), rail: cs.borderLeftWidth + ' ' + cs.borderLeftColor, radius: cs.borderTopLeftRadius, bg: cs.backgroundColor, dot: !!dot, nameInset: Math.round(li.querySelector('strong').getBoundingClientRect().left - open.getBoundingClientRect().left - parseFloat(ocs.paddingLeft)),
                    needsText: nt ? { text: nt.textContent, color: getComputedStyle(nt).color } : null, working: wk ? { text: wk.textContent, color: getComputedStyle(wk).color } : null, muted: [...li.querySelectorAll('.desktop-team-pulse .pt-muted-seg')].map(e => getComputedStyle(e).color), pulse: li.querySelector('.desktop-team-pulse').textContent }; };
            return { rows: [...document.querySelectorAll('.desktop-team-row')].map(one), warning: tok('--warning'), warningText: tok('--warning-text'), success: tok('--success'), successText: tok('--success-text'), muted: tok('--text-muted') }; })()`);
        const dn = D.rows.filter(r => r.needs), dw = D.rows.filter(r => r.working), di = D.rows.filter(r => !r.needs && !r.working);
        assert.equal(dn.length, 1, '1280: one team needs you ' + JSON.stringify(D.rows)); assert.equal(dw.length, 1, '1280: one team is working');
        assert.equal(dn[0].rail.replace(/^\S+ /, ''), 'rgba(0, 0, 0, 0)', '1280: no amber rail (task #27629)'); assert.ok(di.length && di.every(r => r.bg === dn[0].bg), '1280: no amber background (task #27629) ' + JSON.stringify(D.rows.map(r => r.bg))); assert.equal(dn[0].needsText.color, D.warningText, '1280: amber "N needs you"'); assert.match(dn[0].pulse, /^\d+ needs you · \d+ working · \d+ asleep$|^\d+ needs you · \d+ working$/, '1280: needs you leads the line ' + dn[0].pulse);
        assert.equal(dw[0].working.color, D.successText, '1280: the working count is green');
        for (const r of D.rows) { assert.equal(r.dot, false, `1280 ${r.name}: no status dot (task #27629)`); assert.equal(r.nameInset, 0, `1280 ${r.name}: the name starts at the row's left padding`); assert.equal(r.radius, '0px', `1280 ${r.name}: flat, no rounded box`); assert.ok(r.muted.every(c => c === D.muted), `1280 ${r.name}: the other counts are grey ${JSON.stringify(r.muted)} vs ${D.muted}`); }
        for (const r of di) { assert.equal(r.rail.replace(/^\S+ /, ''), 'rgba(0, 0, 0, 0)', `1280 ${r.name}: no rail`); }
        console.log('PASS teams_colors: flat rows, no status dot, amber only for needs you, green only for working, the rest grey (390 and 1280)');
    } finally { await removeBoards(ev, ['coral-go-team', 'coral-windows-team', 'coral-docs-team']); await client.close(); }
})().catch(e => { console.log(e && e.stack || e); process.exitCode = 1; });
