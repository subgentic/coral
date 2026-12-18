// A phone's agent page is ONE row at the top (#11056, the operator: "the hamburger menu and the agent toolbar should be one line and take up a single row"): under 640 px, while an agent is open, the page's top bar is hidden and its menu button is the
// first of the agent's header: ☰, ←, the dot and the name (the team under it), the Chat/Terminal switch, ⋯. The chat starts right under that row. Search, the panel and the Details (folder, model) are behind ⋯. At 390 px, at 100% and 200% text:
// one row of 44 px controls, nothing overlapping or off the screen; each control works; at 1280 the page is as it was. Drives Chrome over CDP through agent_view_harness.js against an isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: a layout settles over frames; there is no completion event (used once, below)
    const open = async (w, fs, mobile) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`document.documentElement.style.fontSize = '${fs}px'; window.__m.add('orchestrator-with-a-long-name', 'A', 12, { sleeping: false, session_id: 'o-id', board_project: 'a-team-with-a-long-name' }); true`);
        await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === 'orchestrator-with-a-long-name')`, 'the agent', 10000);
        await ev(`window.selectLiveSession('orchestrator-with-a-long-name', 'claude', 'o-id', 'local'); true`);
        await waitFor(`document.getElementById('terminal-header-label')?.textContent === 'orchestrator-with-a-long-name' && document.querySelector('.terminal-header').getClientRects().length > 0`, `${w}@${fs}: the agent's header`, 10000);
        await waitFor(`document.querySelector('#live-session-view .terminal-header').getBoundingClientRect().height > 30`, `${w}@${fs}: the row has its height`, 4000);
        await sleep(400); // sleep-ok: the row settles over frames after the first draw
    };
    const rects = () => ev(`(() => { const h = document.querySelector('#live-session-view .terminal-header'), r = h.getBoundingClientRect(); const vis = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 1;
        const box = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
        const names = ['agent-bar-menu', 'terminal-status-dot', 'terminal-header-identity', 'phone-agent-more-btn'], parts = names.map(n => [n, n === 'terminal-header-identity' ? (document.getElementById('phone-team-chat-identity') || document.getElementById(n)) : document.getElementById(n)]).concat([['back', h.querySelector('.terminal-back-btn')]]);
        const shown = parts.filter(([, e]) => e && vis(e)).map(([n, e]) => [n, box(e)]);
        const more = ['chat-find-btn', 'popout-panel-toggle-btn'].map(n => [n, n === 'terminal-header-identity' ? (document.getElementById('phone-team-chat-identity') || document.getElementById(n)) : document.getElementById(n)]).filter(([, e]) => e && vis(e)).map(([n, e]) => [n, box(e)]);
        const top = document.querySelector('header.top-bar');
        return { header: box(h), shown, more, topBar: top ? getComputedStyle(top).display : 'none', sideways: document.documentElement.scrollWidth - innerWidth, detailsOpen: document.getElementById('agent-phone-details').open, detailsH: Math.round(document.getElementById('agent-phone-details').getBoundingClientRect().height),
            under: (() => { const e = document.elementFromPoint(195, Math.min(innerHeight - 5, r.bottom + 10)); return e ? { tag: e.tagName, inHeader: !!e.closest('.terminal-header'), inDetails: !!e.closest('#agent-phone-details'), inView: !!e.closest('#live-session-view') } : null; })() }; })()`);
    const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const fs of [16, 32]) {
            await open(390, fs, true);
            await waitFor(`!!document.getElementById('phone-agent-more-btn')`, 'compact chrome');
            let m = await rects();
            assert.equal(m.topBar, 'none', 'one header replaces the global top bar');
            const names = m.shown.map(s => s[0]);
            for (const n of ['back', 'terminal-header-identity', 'phone-agent-more-btn']) assert.ok(names.includes(n), `${fs}: ${n} is in the row`);
            if (fs === 16) assert.equal(m.header.b-m.header.t,48,'single 48px header at normal text size');
            else assert.ok(m.header.b-m.header.t >= 48 && m.shown.every(([, b]) => b.t >= m.header.t - 1 && b.b <= m.header.b + 1), 'enlarged text keeps every control inside the expanded header');
            for (const [n,b] of m.shown) if (/back|live-view|more/.test(n)) assert.ok(b.r-b.l>=43 && b.b-b.t>=43, `${n}: 44px target`);
            for (let i=0;i<m.shown.length;i++) for(let j=i+1;j<m.shown.length;j++) assert.ok(!overlap(m.shown[i][1],m.shown[j][1]), `${fs}: ${m.shown[i][0]} and ${m.shown[j][0]} overlap`);
            assert.ok(m.shown.every(([,b])=>b.l>=0&&b.r<=390) && m.sideways<=0,'all controls stay inside the phone');
            await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`);
            await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'quick Terminal opens');
            const phone=require('./helpers/agent_phone_menu')(ev,waitFor);
            await phone.action('live-view-switch-menu');
            await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'More returns to Chat');
            await phone.open();
            assert.ok(await ev(`!!document.querySelector('[data-agent-action="chat-find-btn"]')?.getClientRects().length`),'Find lives in More');
            await phone.action('details');
            await waitFor(`document.getElementById('agent-phone-details').open`, 'Details opens from More');
            m=await rects(); assert.ok(m.detailsOpen && m.detailsH>10,'facts remain available');
            await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); true`);
            await waitFor(`!document.getElementById('agent-phone-details').open`, 'Escape closes Details');
        }
        // a computer: the top bar stays, the header is its one row and Details has no row of its own (the operator, #11056): ⋯ opens the facts as a card over the chat, nothing under it moves, and the paused chip overlaps no header text
        await open(1000, 16, false); // the Details are offered up to 1100 px: wider, the header holds the branch and the folder is the name's tip
        const d = await ev(`({ top: getComputedStyle(document.querySelector('header.top-bar')).display, menu: getComputedStyle(document.getElementById('agent-bar-menu')).display })`);
        assert.deepEqual(d, { top: 'flex', menu: 'none' }, '1000: the top bar is there and the phone row\'s menu button is not');
        const geo = () => ev(`(() => { const h = document.querySelector('#live-session-view .terminal-header').getBoundingClientRect(), p = document.getElementById('pane-capture').getBoundingClientRect(), det = document.getElementById('agent-phone-details'), c = det.getBoundingClientRect(), more = document.getElementById('agent-header-more-btn'), chip = document.getElementById('selection-pause-badge');
            const cb = chip.getBoundingClientRect(); return { headerBottom: Math.round(h.bottom), headerH: Math.round(h.height), paneTop: Math.round(p.top), detailsPos: getComputedStyle(det).position, detailsShown: getComputedStyle(det).display !== 'none', detailsTop: Math.round(c.top), detailsBottom: Math.round(c.bottom), moreShown: !!more && more.getClientRects().length > 0, chipTop: Math.round(cb.top), chipShown: getComputedStyle(chip).display !== 'none' }; })()`);
        await waitFor(`!!document.getElementById('agent-header-more-btn') && document.getElementById('agent-header-more-btn').getClientRects().length > 0`, '1000: header ⋯ button', 8000);
        let g = await geo();
        assert.ok(g.moreShown, `1000: ⋯ is in the header while there are details: ` + JSON.stringify(g));
        assert.ok(!g.detailsShown && g.paneTop - g.headerBottom <= 8, `1000: Details has no row: the chat starts within 8 px of the header's bottom: ` + JSON.stringify(g));
        const before = g.paneTop;
        await ev(`document.getElementById('agent-header-more-btn').click(); true`);
        await waitFor(`!document.getElementById('agent-header-more-btn-menu').hidden`, '1000: header ⋯ menu opens', 4000);
        await ev(`document.querySelector('#agent-header-more-btn-menu [data-header-action="details"]').click(); true`);
        await waitFor(`document.getElementById('agent-phone-details').open && getComputedStyle(document.getElementById('agent-phone-details')).display !== 'none'`, '1000: ⋯ opens the Details', 4000);
        g = await geo();
        assert.equal(g.detailsPos, 'absolute', '1000: the Details are a card over the chat: ' + JSON.stringify(g));
        assert.ok(g.paneTop === before && Math.abs(g.detailsTop - g.headerBottom) <= 2, `1000: opening them moves nothing under the header: ` + JSON.stringify(g));
        await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
        // a chat with nothing said yet (the Mobile Beta Tester's server): ⋯ still opens the card
        await ev(`window.__m.add('empty-chat', 'E', 0, { sleeping: false, session_id: 'e-id', board_project: 'a-team' }); true`);
        await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === 'empty-chat')`, '1000: the empty chat agent', 10000);
        await ev(`window.selectLiveSession('empty-chat', 'claude', 'e-id', 'local'); true`);
        await waitFor(`document.getElementById('terminal-header-label')?.textContent === 'empty-chat' && document.getElementById('agent-header-more-btn')?.getClientRects().length > 0`, '1000: ⋯ for the empty chat', 10000);
        await ev(`document.getElementById('agent-header-more-btn').click(); true`);
        await waitFor(`!document.getElementById('agent-header-more-btn-menu').hidden`, '1000: header ⋯ menu opens', 4000);
        await ev(`document.querySelector('#agent-header-more-btn-menu [data-header-action="details"]').click(); true`);
        await waitFor(`document.getElementById('agent-phone-details').open && getComputedStyle(document.getElementById('agent-phone-details')).display !== 'none'`, '1000: ⋯ opens the card even in a chat with nothing said yet', 4000);
        // the paused chip: under the header, over none of its text
        for (const [w, mobile] of [[1000, false], [390, true]]) {
            if (w === 390) await open(390, 16, true);
            await ev(`document.getElementById('selection-pause-badge').style.display = ''; true`);
            await waitFor(`document.getElementById('selection-pause-badge').getBoundingClientRect().width > 0`, `${w}: the chip`, 4000);
            g = await geo();
            assert.ok(g.chipShown && g.chipTop >= g.headerBottom - 1, `${w}: the "Updates paused" chip is under the header, not over its text: ` + JSON.stringify(g));
            { // overlaps no header control or text, and the header keeps its height with the chip showing (#11085)
                const chipBox = await ev(`(() => { const b = document.getElementById('selection-pause-badge').getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; })()`);
                const hdrNow = await rects();
                for (const [n, b] of hdrNow.shown) assert.ok(!overlap(b, chipBox), `${w}: the chip overlaps no header part (${n}): ` + JSON.stringify({ chipBox, b }));
                await ev(`document.getElementById('selection-pause-badge').style.display = 'none'; true`);
                const hdrOff = await rects();
                assert.equal(hdrNow.header.b - hdrNow.header.t, hdrOff.header.b - hdrOff.header.t, `${w}: the header keeps its height with the chip showing`);
            }
        }
        console.log('PASS the phone agent page is one row');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
