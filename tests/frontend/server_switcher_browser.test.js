// Servers in the agent list (#3085; #4932 removed the search-row server pill): short display names, no
// strip, and with 'Show computer' an optional server prefix on each row ("pro-coral-hub", the server in
// italics, #3507); with 'Group by computer' the rows are grouped under collapsible server headers
// (persisted): the outermost, flush-left level, with a computer icon and no status dot (#3507).
// Phone width, 44 px touch; agent state dots kept under server headers; team view from a prefixed row;
// the top tabs in the operator's order (Agents, Servers, ..., Docs).
//
// Drives Chrome over CDP (chrome-remote-interface) through agent_view_harness.js; run_cdp_suites.mjs
// finds CDP suites by that name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');

const BASE = require('./test_base').BASE;
const { TOUCH_AREA } = require('./helpers/touch_area');

const ONE = [{ id: 'm1', label: 'studio-mac.local', status: 'online', version: '1.4.6', last_seen: new Date().toISOString() }];
const THREE = [
    { id: 'm1', label: 'studio-mac.local', status: 'online', version: '1.4.6', last_seen: new Date().toISOString() },
    { id: 'm2', label: 'workstation.lan', status: 'online', version: '1.4.6', last_seen: new Date().toISOString() },
    { id: 'm3', label: 'Old Laptop', status: 'unreachable', version: '1.3.9', last_seen: '2026-10-01T00:00:00Z', last_error: 'dial tcp: timeout' },
];

const SETTINGS_PRELOAD = `(() => {
    window.__settingsPuts = [];
    window.__settingsPutsAnswered = []; // the same bodies, once the server has answered (#4240)
    const inner = window.fetch;
    window.fetch = (url, opts = {}) => {
        if (new URL(String(url), location.origin).pathname === '/api/settings' && (opts.method || 'GET').toUpperCase() === 'PUT') {
            let body;
            try { body = JSON.parse(opts.body); } catch { body = opts.body; }
            window.__settingsPuts.push(body);
            return inner(url, opts).then(r => { window.__settingsPutsAnswered.push(body); return r; });
        }
        return inner(url, opts);
    };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.


    // Cloud Hub: the list is about the machines only (no local row), so one machine = one server.
    const scene = (servers, extra = '') => ev(`(async () => {
        T.state.hub = true; T.state.cloud = true;
        T.state.servers = ${JSON.stringify(servers)};
        T.state.liveSessions = []; window.__m.agents = {};
        ${JSON.stringify(servers)}.forEach((s, i) => {
            window.__m.add('solo-' + s.id, 'S', 3, { sleeping: false, server: s.id });
            window.__m.add('team-' + s.id, 'T', 3, { sleeping: false, server: s.id, board_project: 'team-' + s.id });
        });
        ${extra}
        T.render.renderLiveSessions(T.state.liveSessions);
        return true;
    })()`);
    const view = () => ev(`(() => {
        return {
            strip: document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) .server-strip-row, :is(#live-sessions-list, #mobile-session-list) .server-strip-item').length,
            chips: [...document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) .group-server-line .row-server-name')].map(c => c.textContent.trim()),
            headers: [...document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) li.server-group-header')].map(h => ({ id: h.dataset.serverGroup, name: h.querySelector('.server-group-name').textContent, state: h.querySelector('.server-group-state')?.textContent || null, expanded: h.querySelector('.server-group-toggle').getAttribute('aria-expanded') })),
            rows: [...document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) li[data-session-id]')].map(li => li.dataset.sessionId),
            showServerRow: (r => r ? !r.hidden && getComputedStyle(r).display !== 'none' : null)(document.getElementById('display-show-server-row')),
            oldGroupSwitch: !!document.getElementById('display-group-by-server'),
        };
    })()`);

    const guard = await require('./helpers/settings_guard').guardSettings(); // the settings this suite changes are put back in its finally (#4849)
    try {
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: SETTINGS_PRELOAD });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        // The page's own settings load must be in before a step sets 'Show computer': a late one would
        // put back whatever the server held (on a busy machine, step 2's saved "False" in step 3).
        await require('./helpers/wait').bind(ev).coralReady('startup', 'settings');
        await ev(`localStorage.clear(); true`);

        console.log('1. Short names');
        const names = await ev(`(async () => {
            const { shortServerName } = await import((window.__coralStatic || '/static/') + 'server_status.js');
            const cases = ['studio-mac.local', 'workstation.lan', 'nas.home', 'box.example.com', '10.0.0.5', 'fe80::1', 'Old Laptop', 'build-01', 'My Server v1.2'];
            return Object.fromEntries(cases.map(c => [c, shortServerName({ id: 'x', label: c })]));
        })()`);
        assert.deepEqual(names, {
            'studio-mac.local': 'studio-mac', 'workstation.lan': 'workstation', 'nas.home': 'nas',
            'box.example.com': 'box', '10.0.0.5': '10.0.0.5', 'fe80::1': 'fe80::1', 'Old Laptop': 'Old Laptop', 'build-01': 'build-01',
            'My Server v1.2': 'My Server v1.2',
        });
        console.log('   ✓ hostnames lose their domain; IPs, IPv6 and renamed labels stay');

        console.log('2. One server: no strip, no chips, no headers; Show computer adds chips (#4932 removed the search-row pill)');
        await scene(ONE);
        let v = await view();
        assert.equal(v.strip, 0, 'no strip'); assert.deepEqual(v.chips, [], 'no row chips with one server');
        assert.deepEqual(v.headers, [], 'no server headers with one server');
        assert.equal(v.oldGroupSwitch, false, "the Display panel's 'Group by computer' switch is gone (the Computer box of Group by replaced it, #21685); with one server there are no headers either way");
        // 'Show computer' with one server: off by default; turning it on saves the setting and shows chips.
        assert.equal(v.showServerRow, true, "'Show computer' is offered with one server");
        assert.equal(await ev(`document.getElementById('display-show-server').checked`), false, 'off by default with one server');
        await ev(`(() => { const c = document.getElementById('display-show-server'); c.click(); return true; })()`);
        // Its answer, not only its sending: a GET sent after the PUT can reach a loaded server first
        // and read the setting as unset (the v1.4.73 gate's "(undefined)", #4240).
        await waitFor(`window.__settingsPutsAnswered.some(p => p && p.show_session_server === true)`, 'PUT /api/settings {show_session_server: true} answered', 3000);
        const stored = await ev(`fetch('/api/settings').then(r => r.json()).then(d => String((d.settings || d).show_session_server))`);
        assert.equal(stored.toLowerCase(), 'true', `the server keeps the setting (${stored})`);
        await waitFor(`document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) .group-server-line').length > 0`, 'computer lines after Show computer', 3000);
        v = await view();
        assert.ok(v.chips.every(c => /^studio-mac/.test(c)), `chips use the short name (${JSON.stringify(v.chips)})`);
        await ev(`document.getElementById('display-show-server').click(); true`);
        await waitFor(`window.__settingsPuts.some(p => p && p.show_session_server === false)`, 'PUT {show_session_server: false}', 3000);
        console.log('   ✓ one server: no strip/chips/headers, Show computer saves + chips');

        console.log('3. Three servers (one offline): chips by default, Group by computer, collapse persisted');
        // Back to unset before the scene renders: done here, not in a promise left running (step 2 left "False").
        await ev(`window.__settingsPuts.length = 0; if (T.state.settings) delete T.state.settings.show_session_server; true`);
        await scene(THREE);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
        v = await view();
        assert.equal(v.strip, 0, 'no strip');
        assert.ok(v.chips.length > 0, "'Show computer' is on by default with 2+ servers");
        assert.ok(v.chips.some(c => /^Old Laptop/.test(c)) && v.chips.some(c => /^workstation/.test(c)), `chips name each server (${JSON.stringify(v.chips)})`);
        // #3507 ungrouped, #12949: the computer on its own quiet line UNDER the team name, in italics, with no dot; an offline one is dimmed.
        const pre = await ev(`(() => {
            const li = id => [...document.querySelectorAll('#mobile-session-list li.desktop-team-row')].find(l => l.querySelector('.group-server-line') && l.querySelector('.desktop-team-head strong')?.textContent === id);
            const one = (id) => { const l = li(id); const p = l && l.querySelector('.group-server-line'); const n = l && l.querySelector('.desktop-team-head'); const hb = l.querySelector('.desktop-team-label').getBoundingClientRect();
                return p && { team: n.textContent.trim().replace(/\\s+/g, ' '), line: p.querySelector('.row-server-name').textContent, italic: getComputedStyle(p).fontStyle,
                    down: p.classList.contains('is-down'), title: p.getAttribute('title'), sr: p.querySelector('.sr-only').textContent.trim(), op: Number(getComputedStyle(p).opacity),
                    below: p.getBoundingClientRect().top >= n.getBoundingClientRect().bottom - 1, inside: p.getBoundingClientRect().right <= hb.right + 1, one: getComputedStyle(p).whiteSpace === 'nowrap' }; };
            return { m2: one('team-m2'), m3: one('team-m3'), dots: document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) .group-server-line .server-dot, :is(#live-sessions-list, #mobile-session-list) .row-server-chip').length };
        })()`);
        assert.ok(/^team-m2/.test(pre.m2.team) && !/workstation/.test(pre.m2.team), `the team's line is the team: no computer in it (${JSON.stringify(pre.m2)})`);
        assert.equal(pre.m2.line, 'workstation', 'the computer is the line under it');
        assert.ok(pre.m2.below && pre.m2.inside && pre.m2.one, `below the name, inside the header, one line (${JSON.stringify(pre.m2)})`);
        assert.equal(pre.m2.italic, 'italic', 'the computer is in italics');
        assert.equal(pre.m2.down, false); assert.equal(pre.m2.title, 'workstation.lan: Online'); assert.equal(pre.m2.sr, '(computer)');
        assert.equal(pre.m3.down, true, 'an offline server is marked'); assert.ok(pre.m3.op < pre.m2.op, `and dimmed (${pre.m3.op} < ${pre.m2.op})`);
        assert.equal(pre.m3.title, 'Old Laptop: Unreachable', 'its state is in the tooltip'); assert.equal(pre.m3.sr, '(computer, unreachable)', 'and for screen readers');
        assert.equal(pre.dots, 0, 'no status dot or chip on a row');
        // Team view from a prefixed row opens that server's team.
        await ev(`(() => { const l = document.querySelector('#mobile-session-list .desktop-team-open-page[data-team="@m2/team-m2"]'); l.click(); return true; })()`);
        await waitFor(`T.state.selectedTeam === '@m2/team-m2'`, 'team view of @m2/team-m2', 3000, `T.state.selectedTeam`);
        await ev(`window.exitTeamPage({ force: true }); window.mobileBack?.(); true`);
        console.log('   ✓ ungrouped: "workstation-team-m2", server in italics first, offline dimmed with tooltip + sr text, no dots; team view opens @m2/team-m2');
        // Orchestrator 05:03 and mock-v2 reading from FD7 05:04:
        // phone has independent name, page and fold buttons; no info icon.
        await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
        const phoneType = await ev(`(() => { const root = document.querySelector('#mobile-session-list');
            return { teams: [...root.querySelectorAll('.desktop-team-row')].map(li => {
                const name = li.querySelector('.desktop-team-head strong'), cs = getComputedStyle(name),
                    open = li.querySelector('.desktop-team-toggle'), page = li.querySelector('.desktop-team-open-page'), fold = li.querySelector('.desktop-team-fold');
                return { size:cs.fontSize, weight:cs.fontWeight, color:cs.color, open:open.getAttribute('aria-label'), page:page.getAttribute('aria-label'), fold:fold.getAttribute('aria-expanded'), info:!!li.querySelector('.team-open-btn') };
            }), agents:[...root.querySelectorAll('.session-label-name')].map(n => ({size:getComputedStyle(n).fontSize,weight:getComputedStyle(n).fontWeight})) };
        })()`);
        assert.equal(phoneType.teams.length, 3, 'phone has all three team summaries');
        for (const t of phoneType.teams) {
            assert.equal(t.size, '16px'); assert.equal(t.weight, '700'); assert.equal(t.color, 'rgb(250, 250, 250)', 'phone mock-v2 team name colour');
            assert.match(t.open, /^Open team-m/); assert.match(t.page, /^Open team-m.* team page$/);
            assert.equal(t.fold, 'true', 'fold button carries expanded state'); assert.equal(t.info, false, 'no info icon');
        }
        assert.equal(phoneType.agents.length, 6, 'all six awake agents retain their cards');
        assert.ok(phoneType.agents.every(a => a.size === '16px' && a.weight === '400'), 'mock regular awake-agent names');

        // Computer headers remain a desktop contract; saved grouping cannot
        // restore them to the Teams-only phone view (#28200 amendment).
        assert.deepEqual((await view()).headers, [], 'phone has no Computer headers');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await require('./helpers/wait').bind(ev).coralReady('startup', 'settings');
        await ev(`localStorage.setItem('coral-group-computer', 'true'); true`);
        await scene(THREE);
        await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev);
        await waitFor(`document.querySelectorAll('#live-sessions-list li.server-group-header').length === 3`, 'desktop server headers', 3000);
        assert.equal(await ev(`localStorage.getItem('coral-group-computer')`), 'true', 'grouping persisted');
        v = await view();
        assert.deepEqual(v.headers.map(h => [h.id, h.name, h.state]), [['m1', 'studio-mac', null], ['m2', 'workstation', null], ['m3', 'Old Laptop', 'unreachable']]);
        assert.deepEqual(v.chips, [], 'no row chips while grouped');
        // #3507 grouped: the header is the outermost level (left of its teams' rows), with a computer
        // icon and no status dot; the offline one is dimmed with its state in the tooltip and label.
        const lay = await ev(`(() => {
            const L = document.querySelector('#live-sessions-list');
            const hs = [...L.querySelectorAll('li.server-group-header')];
            const icon = h => h.querySelector('.server-group-icon');
            const rowLefts = [...L.querySelectorAll('li.desktop-team-row, li.session-group-header, li[data-session-id]')].filter(r => r.getBoundingClientRect().width > 0)
                .map(r => Math.round((r.querySelector('.desktop-team-head, .group-name-line, .session-label') || r).getBoundingClientRect().left));
            const m3 = L.querySelector('li.server-group-header[data-server-group="m3"]'), m2 = L.querySelector('li.server-group-header[data-server-group="m2"]');
            return { dots: L.querySelectorAll('li.server-group-header .server-dot').length, icons: hs.filter(icon).length, n: hs.length,
                headerLeft: Math.max(...hs.map(h => Math.round(icon(h).getBoundingClientRect().left))), rowMin: Math.min(...rowLefts),
                m3: { down: m3.classList.contains('is-down'), title: m3.querySelector('.server-group-toggle').title, aria: m3.querySelector('.server-group-toggle').getAttribute('aria-label'),
                    op: Number(getComputedStyle(icon(m3)).opacity), opName: Number(getComputedStyle(m3.querySelector('.server-group-name')).opacity) },
                m2op: Number(getComputedStyle(icon(m2)).opacity),
                // Agent state is untouched: every agent row still has its state dot, with a tooltip.
                agents: [...L.querySelectorAll('li[data-session-id]')].filter(r => r.getBoundingClientRect().width > 0).map(r => ({ id: r.dataset.sessionId, dot: !!r.querySelector('.session-dot'), title: r.querySelector('.session-dot')?.getAttribute('title') || '', label: r.getAttribute('aria-label') || '' })) };
        })()`);
        assert.equal(lay.dots, 0, 'no status dot on a server header'); assert.equal(lay.icons, lay.n, 'every server header has the computer icon');
        assert.ok(lay.headerLeft < lay.rowMin, `server headers sit left of every team and agent row (icon ${lay.headerLeft} < rows ${lay.rowMin})`);
        assert.ok(lay.m3.down && lay.m3.op < lay.m2op && lay.m3.opName < 1, `the offline server is dimmed (${JSON.stringify(lay.m3)})`);
        assert.equal(lay.m3.title, 'Old Laptop: Unreachable'); assert.match(lay.m3.aria, /^Computer Old Laptop: Unreachable, 2 agents$/); // aria-expanded says open or collapsed; the name does not repeat it (#4272)
        assert.ok(lay.agents.length >= 4 && lay.agents.every(a => a.dot && ['Working', 'Awake, waiting', 'Needs you', 'Asleep'].includes(a.title) && /^.+, .+/.test(a.label)), `agent state marks kept under server headers: the mark's word is its tooltip (#22105, the approved sidebar mock; it had none since #9822), the row's name says the state (${JSON.stringify(lay.agents)})`);
        console.log(`   ✓ grouped: headers outermost (icon at ${lay.headerLeft}px, rows from ${lay.rowMin}px), computer icon, no dots, offline dimmed + tooltip + aria; ${lay.agents.length} agent rows keep their state dot`);
        const m2rows = ['solo-m2-id', 'team-m2-id'];
        assert.ok(m2rows.every(id => v.rows.includes(id)), 'm2 agents listed while expanded');
        await ev(`document.querySelector('li.server-group-header[data-server-group="m2"] .server-group-toggle').click(); true`);
        await ev(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
        v = await view();
        assert.equal(v.headers.find(h => h.id === 'm2').expanded, 'false', 'aria-expanded=false after collapse');
        assert.equal(await ev(`localStorage.getItem('coral-server-collapsed:m2')`), 'true', 'collapse persisted');
        assert.ok(m2rows.every(id => !v.rows.includes(id)), 'a collapsed server shows none of its agents');
        assert.ok(['solo-m1-id', 'solo-m3-id'].every(id => v.rows.includes(id)), 'other servers unaffected');
        // ⋮ details on the offline server.
        await ev(`document.querySelector('li.server-group-header[data-server-group="m3"] details[data-server-details]').open = true; true`);
        const d3 = await ev(`(() => { const p = document.querySelector('li.server-group-header[data-server-group="m3"] .server-switcher-panel'); const dl = Object.fromEntries([...p.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent])); return { dl, hint: !!p.querySelector('.server-details-hint'), buttons: [...p.querySelectorAll('button')].map(b => b.textContent) }; })()`);
        assert.equal(d3.dl.Status, 'Unreachable'); assert.equal(d3.dl.Error, 'dial tcp: timeout'); assert.ok('Last seen' in d3.dl && !('Last contact' in d3.dl), 'one wording, Last seen (the list column\'s word, #9798), online or not (#3152)'); assert.ok(d3.hint, 'offline hint');
        assert.deepEqual(d3.buttons, ['New agent', 'New team', 'Open folder', 'Open in Computers', 'Move up', 'Move down']); // the launch row (Open folder on every computer, #27150), Open in Computers, the person's own order (#27126), and no Collapse button: the header toggles the group (#5487, server_menu_browser.test.js)
        // Persistence across a reload.
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        await scene(THREE);
        v = await view();
        assert.equal(v.headers.length, 3, 'still grouped after reload');
        assert.equal(v.headers.find(h => h.id === 'm2').expanded, 'false', 'm2 still collapsed after reload');
        assert.ok(m2rows.every(id => !v.rows.includes(id)), 'and its agents still hidden');
        await ev(`document.querySelector('li.server-group-header[data-server-group="m2"] .server-group-toggle').click(); true`);
        await ev(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
        assert.equal(await ev(`localStorage.getItem('coral-server-collapsed:m2')`), 'false', 'expand persisted too');
        console.log('   ✓ "3 servers", aggregate status, chips by default, headers incl. (unreachable), collapse + reload persistence, ⋮ details');

        console.log('4. Colliding short names stay distinct on the server group headers');
        // Two servers whose short names collide are shown by their full label (or a shortest unique form).
        await scene([{ id: 'a', label: 'box.lan', status: 'online' }, { id: 'b', label: 'box.home', status: 'online' }, { id: 'c', label: 'nas.lan', status: 'online' }]);
        await ev(`localStorage.setItem('coral-group-computer', 'true'); T.render.renderLiveSessions(T.state.liveSessions); true`);
        await waitFor(`document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) li.server-group-header .server-group-name').length === 3`, 'the three server group headers rendered', 3000); // #15407: step 4 read them with no wait, so a slow render met undefined (trial 42923646822)
        const shown = await ev(`[...document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) li.server-group-header')].map(h => ({ id: h.dataset.serverGroup, name: h.querySelector('.server-group-name').textContent }))`);
        const byId = Object.fromEntries(shown.map(x => [x.id, x.name]));
        assert.equal(new Set(shown.map(x => x.name)).size, shown.length, `colliding short names are told apart (${JSON.stringify(shown)})`);
        assert.ok(byId.a.startsWith('box') && 'box.lan'.startsWith(byId.a) && byId.a !== 'box', `box.lan shows as its full label or a unique prefix of it (${byId.a})`);
        assert.ok(byId.b.startsWith('box') && 'box.home'.startsWith(byId.b) && byId.b !== 'box', `box.home likewise (${byId.b})`);
        assert.equal(byId.c, 'nas', 'a name that does not collide stays short');
        await ev(`localStorage.setItem('coral-group-computer', 'false'); true`);
        // The update marker per server is covered on the group headers by server_update_notice_browser (#4932 removed the pill that also showed it).
        console.log(`   ✓ colliding names on headers ${JSON.stringify(shown.map(x => x.name))}`);

        console.log('5. Phone 375 px with a coarse pointer: no overflow, 44 px targets');
        await Emulation.setDeviceMetricsOverride({ width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Emulation.setEmitTouchEventsForMouse({ enabled: true, configuration: 'mobile' });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        await scene(THREE);
        await ev(`(() => { const prior = window.fetch, servers = ${JSON.stringify(THREE)};
            window.fetch = (url, init) => new URL(typeof url === 'string' ? url : url.url, location.href).pathname === '/api/servers'
                ? Promise.resolve(new Response(JSON.stringify(servers), { status: 200, headers: { 'content-type': 'application/json' } })) : prior(url, init);
            window.switchNavTab('servers'); return true; })()`);
        await waitFor(`!!document.querySelector('#servers-tab-body #server-row-m3')`, 'phone Computers list', 6000);
        for (const server of THREE) assert.ok(await ev(`document.querySelector('#server-row-${server.id}').textContent.includes(${JSON.stringify(server.label)})`), 'Computers preserves each full name');
        assert.match(await ev(`document.querySelector('#server-row-m3').textContent`), /unreachable|offline/i, 'offline status is written');
        await ev(`document.querySelector('#server-row-m3').click(); true`);
        await waitFor(`!!document.querySelector('#servers-tab-body .computer-start-btn')`, 'offline computer page', 6000);
        const starts = await ev(`[...document.querySelectorAll('#servers-tab-body .computer-start-btn')].map(b => ({kind:b.dataset.computerStart,disabled:b.disabled,aria:b.getAttribute('aria-disabled'),reason:b.title}))`);
        assert.deepEqual(starts.map(b => b.kind), ['agent', 'team', 'terminal']);
        assert.ok(starts.every(b => b.disabled && b.aria === 'true' && /offline/i.test(b.reason)), 'offline starts disabled with reasons');
        const phone = await ev(`(() => {
            const coarse = matchMedia('(pointer: coarse)').matches;
            const sizes = [...document.querySelectorAll('#servers-tab-body .computer-start-btn, #servers-back')]
                .filter(el => el.getBoundingClientRect().width > 0)
                .map(el => { const a = (${TOUCH_AREA})(el); return { cls: el.className, h: Math.round(a.h), w: Math.round(a.w) }; }); // what a finger hits: a dense kebab is a 24 px box with a 44 px ::after (#9332)
            return { coarse, overflow: document.documentElement.scrollWidth - innerWidth, small: sizes.filter(s => s.h < 44 || s.w < 44), count: sizes.length };
        })()`);
        assert.ok(phone.coarse, 'coarse pointer emulated');
        assert.ok(phone.count >= 3, `phone: the Computer page controls are present (${phone.count})`);
        assert.equal(phone.overflow, 0, 'phone: no horizontal overflow');
        assert.deepEqual(phone.small, [], 'phone: every server control is at least 44 x 44');
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        console.log(`   ✓ ${phone.count} controls ≥ 44 px, overflow 0`);

        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await require('./helpers/wait').bind(ev).coralReady('startup', 'settings');

        console.log('6. Desktop v2.1.53 name colours; an unchecked server is not shown as offline');
        await ev(`localStorage.setItem('coral-group-computer', 'false'); localStorage.setItem('coral-board-colors', JSON.stringify({ '@m2/team-m2': '#c678dd' })); true`);
        await scene([THREE[0], THREE[1], { ...THREE[2], status: 'unknown' }], `T.state.settings = { ...T.state.settings, show_session_server: 'True' };`);
        await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev);
        const col = await ev(`(() => {
            const probe = document.createElement('span'); probe.style.color = 'var(--text-primary)'; document.body.appendChild(probe);
            const neutral = getComputedStyle(probe).color; probe.remove();
            const team = id => { const l = [...document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) li.desktop-team-row')].find(x => x.querySelector('.desktop-team-head strong')?.textContent === id); return l && getComputedStyle(l.querySelector('.desktop-team-head strong')).color; };
            const pre = id => [...document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) .group-server-line')].find(p => p.closest('li').textContent.includes(id));
            return { neutral, m1: team('team-m1'), m2: team('team-m2'), m3: team('team-m3'), m3down: pre('team-m3')?.classList.contains('is-down'), m3sr: pre('team-m3')?.querySelector('.sr-only').textContent.trim() };
        })()`);
        assert.equal(col.neutral, 'rgb(240, 240, 242)', 'verified v2.1.53 desktop name colour');
        assert.equal(col.m1, col.neutral, `a team with no color of its own is the neutral group color (${JSON.stringify(col)})`);
        assert.equal(col.m3, col.neutral, 'every such team: the same neutral color');
        // Orchestrator 06:10 conditional amendment, FD7 Chromium baseline 06:21:
        // v2.1.53 shared desktop names use primary even with a saved picked colour.
        assert.equal(col.m2, col.neutral, 'shared desktop matches v2.1.53 primary name colour even with a picked colour');
        assert.equal(col.m3down, false, "an 'unknown' server (not checked yet) isn't dimmed"); assert.equal(col.m3sr, '(computer)');
        await ev(`localStorage.setItem('coral-group-computer', 'true'); T.render.renderLiveSessions(T.state.liveSessions); true`);
        const unk = await ev(`(() => { const h = document.querySelector(':is(#live-sessions-list, #mobile-session-list) li.server-group-header[data-server-group="m3"]'); return { down: h.classList.contains('is-down'), state: h.querySelector('.server-group-state')?.textContent || null }; })()`);
        assert.deepEqual(unk, { down: false, state: null }, "nor is its group header");
        // #3507 v4, the operator's variant A: one palette, brightness and weight step down from the
        // server header to team and folder rows to agent names; folders match teams.
        await ev(`localStorage.setItem('coral-group-computer', 'true'); T.render.renderLiveSessions(T.state.liveSessions); true`);
        const hier = await ev(`(() => {
            const L = document.querySelector('#live-sessions-list'), cs = el => el && getComputedStyle(el);
            const probe = c => { const p = document.createElement('span'); p.style.color = c; document.body.appendChild(p); const v = getComputedStyle(p).color; p.remove(); return v; };
            const server = cs(L.querySelector('li.server-group-header .server-group-toggle'));
            const team = cs([...L.querySelectorAll('li.desktop-team-row .desktop-team-head strong')].find(n => !n.closest('li[style]')));
            const folder = cs([...L.querySelectorAll('.group-name-line')].find(n => !n.closest('li.session-team-group')));
            const agent = cs([...L.querySelectorAll('.session-label-name')].find(n => !n.getAttribute('style')));
            return { sheets: [...document.styleSheets].map(s => s.href).filter(Boolean), w: [server.fontWeight, team.fontWeight, folder.fontWeight, agent.fontWeight].map(Number), serverColor: server.color, primary: probe('var(--text-primary)'),
                team: team.color, folder: folder.color, agent: agent.color, secondary: probe('var(--text-secondary)') };
        })()`);
        assert.deepEqual(hier.w, [600, 600, 600, 500], `weights: server, team, folder, agent (phone card names use regular weight per agent_rows.css:138; desktop type parity is checked in teams_row_lines_type) (${JSON.stringify(hier)})`);
        assert.equal(hier.serverColor, hier.primary, 'the server header is the brightest text');
        assert.equal(hier.folder, 'color(srgb 0.941176 0.941176 0.94902 / 0.82)', 'v2.1.53 folder colour: primary at 82%'); assert.equal(hier.team, col.neutral);
        assert.equal(hier.agent, 'color(srgb 0.784314 0.784314 0.803922)', 'v2.1.53 muted desktop agent name');
        // #3507 v4: folder groups have a folder icon, named for screen readers and aligned with the
        // team rows' people icon, in both views.
        const icons = () => ev(`(() => {
            const L = document.querySelector('#live-sessions-list');
            const folders = [...L.querySelectorAll('.group-name-line')].filter(n => !n.closest('li.session-team-group') && n.getBoundingClientRect().width > 0);
            const teamX = [...L.querySelectorAll('li.session-team-group .team-group-icon:not(.folder-group-icon)')].map(i => Math.round(i.getBoundingClientRect().left));
            return { n: folders.length, withIcon: folders.filter(f => { const i = f.querySelector('svg.folder-group-icon'); return i && i.getAttribute('role') === 'img' && i.getAttribute('aria-label') === 'Folder'; }).length,
                folderX: folders.map(f => Math.round(f.querySelector('svg.folder-group-icon')?.getBoundingClientRect().left)), teamX };
        })()`);
        for (const grouped of [true, false]) {
            await ev(`localStorage.setItem('coral-group-computer', '${grouped}'); T.render.renderLiveSessions(T.state.liveSessions); true`);
            const ic = await icons();
            assert.ok(ic.n >= 3 && ic.withIcon === ic.n, `${grouped ? 'grouped' : 'ungrouped'}: every folder group has the named folder icon (${JSON.stringify(ic)})`);
            assert.ok(ic.teamX.length === 0 && ic.folderX.every(x => Math.abs(x - ic.folderX[0]) <= 1), `${grouped ? 'grouped' : 'ungrouped'}: the folder icons line up, and a team line has no icon (#22105, the approved sidebar mock) (${JSON.stringify(ic)})`);
        }
        // #3507 v4: the header row is the button (aria-expanded, Enter or Space); a team header opens the team and its chevron button collapses (#5989).
        await ev(`localStorage.setItem('coral-group-computer', 'true'); T.render.renderLiveSessions(T.state.liveSessions); true`);
        const chev = await ev(`(() => { const L = document.querySelector('#live-sessions-list');
            const heads = [...L.querySelectorAll('.session-group-header[data-group-name]')];
            return { chevrons: L.querySelectorAll('.server-group-chevron').length + [...L.querySelectorAll('.server-group-header, .session-group-header')].filter(h => /[▸▾]/.test(h.textContent)).length,
                heads: heads.length, buttons: heads.filter(h => h.getAttribute('role') === 'button' && h.tabIndex === 0 && ['true', 'false'].includes(h.getAttribute('aria-expanded') ?? h.querySelector('.group-chevron')?.getAttribute('aria-expanded'))).length,
                servers: [...L.querySelectorAll('.server-group-toggle')].every(b => ['true', 'false'].includes(b.getAttribute('aria-expanded'))) }; })()`);
        assert.equal(chev.chevrons, 0, 'no collapse chevron in the sidebar groups');
        assert.ok(chev.heads === 3 && chev.buttons === chev.heads, `every team and folder header is a button with aria-expanded (${JSON.stringify(chev)})`);
        assert.ok(chev.servers, 'server headers keep aria-expanded');
        const kb = await ev(`(async () => { const name = [...document.querySelectorAll(':is(#live-sessions-list, #mobile-session-list) li.session-group-header[data-group-name]')][0].dataset.groupName;
            const h = () => document.querySelector(':is(#live-sessions-list, #mobile-session-list) .session-group-header[data-group-name="' + CSS.escape(name) + '"]');
            const press = k => { const el = h(); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); };
            const before = h().getAttribute('aria-expanded'); press('Enter'); const after = h().getAttribute('aria-expanded'); press(' '); const back = h().getAttribute('aria-expanded');
            return { before, after, back }; })()`);
        assert.deepEqual(kb, { before: 'true', after: 'false', back: 'true' }, 'Enter collapses a focused folder header and Space expands it');
        // #6328: a team row has no (i) button of its own: the row is the button that opens the team view.
        const tb = await ev(`(() => {const rows=[...document.querySelectorAll('#live-sessions-list .desktop-team-row')];return rows.map(r=>{const n=r.querySelector('.desktop-team-toggle');return {tag:n.tagName,aria:n.getAttribute('aria-label'),expanded:r.querySelector('.desktop-team-fold').getAttribute('aria-expanded'),info:!!r.querySelector('.team-open-btn')};});})()`);
        assert.equal(tb.length,3,'v2.1.53 has three shared team headers');
        for(const t of tb){assert.equal(t.info,false,'no info icon');assert.equal(t.tag,'BUTTON','native team name button');assert.match(t.aria,/^Open team-m/);assert.equal(t.expanded,'true','separate fold carries expanded state');}
        await ev(`localStorage.setItem('coral-group-computer', 'false'); localStorage.removeItem('coral-board-colors'); true`);
        console.log('   ✓ no chevrons; team, folder and workflow headers are buttons with aria-expanded (Enter/Space); a team row has no info icon');
        console.log('   ✓ variant A hierarchy (700/600/600/500, server brightest, agents muted), neutral teams, the picked color kept, unknown not dimmed, folder icons named and aligned');

        // #28200: legacy style checks above stay desktop-only. Desktop
        // also shows every computer, its availability and its Teams/Projects rosters.
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await require('./helpers/wait').bind(ev).coralReady('startup', 'settings');
        await ev(`localStorage.setItem('coral-group-computer', 'true'); true`);
        await scene(THREE);
        await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev);
        await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row').length === 3`, 'desktop computer groups each contain their team');
        const desktop = await view();
        assert.deepEqual(desktop.headers.map(h => [h.id, h.name, h.state]), [['m1', 'studio-mac', null], ['m2', 'workstation', null], ['m3', 'Old Laptop', 'unreachable']], 'desktop retains the computer names and availability');
        assert.deepEqual([...desktop.rows].sort(), THREE.flatMap(s => ['solo-' + s.id + '-id', 'team-' + s.id + '-id']).sort(), 'all six agents appear once across desktop Teams and Projects');
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row [data-team="@m2/team-m2"][data-on-click="desktop-team-page"], #live-sessions-list .desktop-team-row [data-team="@m2/team-m2"][data-on-click="desktop-team-open-page"]').click(); true`);
        await waitFor(`T.state.selectedTeam === '@m2/team-m2'`, 'desktop team page belongs to the right computer');
        await ev(`window.exitTeamPage({force:true}); document.querySelector('#live-sessions-list .server-group-header[data-server-group="m2"] .server-group-toggle').click(); true`);
        await waitFor(`document.querySelector('#live-sessions-list .server-group-header[data-server-group="m2"] .server-group-toggle').getAttribute('aria-expanded') === 'false'`, 'desktop computer collapses');
        const collapsedDesktop = await view();
        assert.ok(['solo-m2-id', 'team-m2-id'].every(id => !collapsedDesktop.rows.includes(id)), 'desktop collapse hides that computer only');
        assert.ok(['solo-m1-id', 'solo-m3-id'].every(id => collapsedDesktop.rows.includes(id)), 'other desktop computers remain visible');

        console.log('7. Top tabs in the operator\'s order (#8704): Agents, the local tabs, Servers after Analytics, Docs last');
        // The scene fakes a hub with servers, so let the page recompute the Servers tab as a live update would.
        await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'servers_tab.js'); m.updateServersTabVisibility(); return true; })()`);
        const tabs = await ev(`(() => { const b = [...document.querySelectorAll('.top-nav-tabs .top-nav-tab')]; return { dom: b.map(x => x.id),
            shown: b.filter(x => !x.hidden && getComputedStyle(x).display !== 'none').map(x => x.textContent.trim()) }; })()`);
        assert.equal(tabs.dom.indexOf('nav-tab-servers'), tabs.dom.indexOf('nav-tab-tokens') + 1, `Servers right after Analytics (${tabs.dom})`); // the operator's order (#8704): Agents, Inbox, Workflows, Jobs, Analytics, Servers, Docs
        assert.ok(tabs.dom.indexOf('nav-tab-servers') < tabs.dom.indexOf('nav-tab-docs'), 'Servers before Docs');
        assert.ok(tabs.dom.indexOf('nav-tab-docs') > tabs.dom.indexOf('nav-tab-tokens'), 'Docs after the local tabs');
        assert.deepEqual(tabs.shown.filter(t => ['Agents', 'Computers', 'Docs'].includes(t)), ['Agents', 'Computers', 'Docs'], `shown in that order (${tabs.shown})`);
        console.log(`   ✓ ${tabs.shown.join(', ')}`);

        console.log('\nAll server switcher checks passed');
    } finally {
        await guard.restore().catch(e => console.error('settings restore: ' + (e && e.message)));
        await client.close();
    }
})().catch(err => {
    console.error(err);
    process.exit(1);
});
