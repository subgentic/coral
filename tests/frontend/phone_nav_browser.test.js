// The phone's floating nav and + (#11116, slice C), and the card's preview (slice B): at 390 px on the Agents page a pill holds Home, Inbox (the waiting count on it), Tasks and More (the menu, opening above it) and a separate + opens
// New agent and New team; 44 px targets; hidden while the keyboard is up and at 700 px; chat retains navigation (#25095); the list keeps room under both. The preview says "You: ..." for the person's words and the agent's own words bare (last_message; task #24652: the card's name says who), else
// the goal, else "No messages yet"; a row whose last_message is null (an agent's token never gets the person's text) shows the goal. 100% and 200% text, light and dark. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const box = e => `(() => { const b = ${e}.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; })()`;
    const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
    const open = async (w, fs, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`for (const n of ['Ada', 'Bo', 'Cy', 'Di']) window.__m.add(n, 'A', 2, { sleeping: false, session_id: n + '-id', board_project: 'team-a' }); true`);
        await waitFor(`(window.__qaState.liveSessions || []).length >= 4`, 'the agents', 10000);
        await ev(`(async () => { const s = await import((window.__coralStatic || '/static/') + 'state.js'); const lm = { Ada: { role: 'user', text: 'please ship  it\\n today', at: 'x' }, Bo: { role: 'assistant', text: 'Done: the suite passes', at: 'x' }, Cy: null, Di: null };
            for (const r of s.state.liveSessions) { r.last_message = lm[r.name]; if (r.name === 'Di') r.summary = 'Fix the cold start'; if (r.name === 'Ada') r.waiting_for_input = true; if (r.name === 'Bo') r.working = true; } const r = await import((window.__coralStatic || '/static/') + 'render.js'); r.renderLiveSessions(s.state.liveSessions); return true; })()`);
        await ev(`document.documentElement.style.fontSize = '${fs}px'; document.documentElement.setAttribute('data-theme', '${theme}'); true`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
        await waitFor(`document.querySelectorAll('#mobile-session-list .session-group-item').length >= 4 && getComputedStyle(document.getElementById('phone-nav')).display !== 'none'`, `${w}@${fs}: the cards and the nav`, 10000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [fs, theme] of [[16, 'light'], [16, 'dark'], [32, 'light']]) {
            await open(390, fs, theme);
            const tag = `390@${fs} ${theme}`;
            // B: the preview
            const pv = await ev(`Object.fromEntries([...document.querySelectorAll('#mobile-session-list .session-group-item')].map(li => [li.querySelector('.session-label').textContent.trim(), li.querySelector('.session-preview').textContent.trim()]))`);
            assert.deepEqual(pv, { Ada: 'You: please ship it today', Bo: 'Done: the suite passes', Cy: 'No messages yet', Di: 'Fix the cold start' }, `${tag}: the preview: ` + JSON.stringify(pv));
            // C: the pill and the +
            const items = await ev(`[...document.querySelectorAll('#phone-nav .phone-nav-slot')].map(b => [b.getAttribute('aria-label'), b.getBoundingClientRect().width, b.getBoundingClientRect().height])`);
            assert.deepEqual(items.map(i => i[0]), ['Agents page', 'Inbox page', 'Automations page', 'Analytics page'], `${tag}: Agents, Inbox, Automations, Analytics (#11535: the operator's four tabs, no More slot)`);
            assert.ok(items.every(i => i[1] >= 44 && i[2] >= 44), `${tag}: 44 px targets: ` + JSON.stringify(items));
            const nav = await ev(box(`document.getElementById('phone-nav')`)), fab = await ev(box(`window.__phoneCreate()`)), fabIsFab = await ev(`window.__phoneCreate().id === 'phone-fab'`);
            assert.ok(nav.b === 844 && nav.l === 0 && nav.r === 390 && nav.h >= 56 && fab.b <= nav.t && fab.r <= 390 && fab.w >= (fabIsFab ? 56 : 44), `${tag}: the bar is docked at the bottom, full width, and the + sits above it; the floating + is the mock's 56 px, the Teams header + 44 px (#11472, task #26221, task #26217): ` + JSON.stringify({ nav, fab, fabIsFab }));
            assert.equal(await ev(`document.querySelector('.phone-nav-slot.active').dataset.phoneNav`), 'nav-agents', `${tag}: Home is the one that is on`);
            // the list keeps room: the last card can scroll above the pill
            const room = await ev(`(() => { const l = document.getElementById('mobile-session-list'), c = getComputedStyle(l); return parseFloat(c.paddingBottom); })()`);
            assert.ok(room >= 56, `${tag}: the list has room under the pill: ${room}`);
            // the slice A lows: one title row with both chips (New is in the + menu), no grey strip, no clipped crescent
            const hdr = await ev(`(() => { const r = e => { const b = e.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom), l: Math.round(b.left), r: Math.round(b.right) }; }, h = document.querySelector('#mobile-agent-list .phone-bar-title'), chips = [...document.querySelectorAll('#mobile-agent-list .phone-chip')].filter(c => !c.hidden), nw = document.querySelector('#mobile-agent-list .mobile-list-header > .btn-small.btn-primary'); return { title: r(h), chips: chips.map(r), n: chips.length, newShown: nw ? getComputedStyle(nw).display !== 'none' : false, display: r(document.querySelector('#mobile-agent-list [data-display-button]')), group: (g => g && g.getClientRects().length ? r(g) : null)(document.querySelector('#mobile-agent-list .group-toggle-btn')) }; })()`);
            assert.equal(hdr.n, 2, `${tag}: filter chips remain in the model`);
            assert.equal(hdr.newShown, false, `${tag}: New is not in the header (it is in the + menu)`);
            if (fs === 16) assert.ok(fab.t >= 0 && fab.b <= nav.t, `${tag}: the header title is first, controls and chips follow below: ` + JSON.stringify(hdr));
            assert.ok(await ev(`(() => { const l = document.getElementById('mobile-agent-list'); return l.offsetHeight - l.clientHeight === 0 && getComputedStyle(l).overflowX === 'hidden'; })()`), `${tag}: the Agents page draws no horizontal scrollbar (the grey strip under it)`);
            assert.equal(await ev(`[...document.querySelectorAll('#mobile-session-list .session-dot')].map(d => getComputedStyle(d, '::before').content).join()`), 'none,none,none,none', `${tag}: no moon glyph in a card's badge`);
            await new Promise(r => setTimeout(r, 450)); // sleep-ok: the theme's colour transition settles before the picture
            await shot(`phone-nav-${theme}-${fs}`);
            if (fs === 16 && theme === 'light') {
                // the + menu
                await ev(`window.__phoneCreate().click(); true`);
                await waitFor(`!document.getElementById('phone-fab-menu').hidden && window.__phoneCreate().getAttribute('aria-expanded') === 'true'`, 'the + menu', 4000);
                const items2 = await ev(`[...document.querySelectorAll('#phone-fab-menu [role=menuitem]')].map(b => b.textContent.trim())`);
                assert.deepEqual(items2, ['New agent', 'New team'], 'the + menu: New agent, New team');
                const m = await ev(box(`document.getElementById('phone-fab-menu')`));
                assert.ok(m.t >= fab.b && m.r <= 390 && m.l >= 0, `the menu opens below the header +: ` + JSON.stringify({ m, fab }));
                await ev(`[...document.querySelectorAll('#phone-fab-menu [role=menuitem]')][1].click(); true`);
                await waitFor(`document.getElementById('phone-fab-menu').hidden && !!document.getElementById('launch-modal') && getComputedStyle(document.getElementById('launch-modal')).display !== 'none'`, 'New team opens the launch dialog', 6000);
                await ev(`window.hideLaunchModal(); true`);
                // no More slot (the ☰ in the top bar is the menu, phone_top_menu_browser); Analytics opens and is the one that is on (Tasks and Chats are the drawer's rows, #11535)
                assert.equal(await ev(`document.querySelectorAll('.phone-nav-slot[data-phone-nav=nav-more]').length`), 0, 'no More slot on the bar');
                // Automations keeps the floating +: the mock's 56 px, above the 56 px bar (task #26221; the Teams home's + is in its header, task #26217)
                await ev(`document.querySelector('.phone-nav-slot[data-phone-nav=nav-automations]').click(); true`);
                await waitFor(`document.querySelector('.phone-nav-slot.active')?.dataset.phoneNav === 'nav-automations' && getComputedStyle(document.getElementById('phone-fab')).display !== 'none'`, 'Automations and its +', 8000);
                const afab = await ev(box(`document.getElementById('phone-fab')`)), anav = await ev(box(`document.getElementById('phone-nav')`));
                assert.ok(afab.w >= 56 && afab.h >= 56 && afab.b <= anav.t && afab.r <= 390 && anav.h >= 56, 'Automations: the floating + is 56 px or more and sits above the bar: ' + JSON.stringify({ afab, anav }));
                await ev(`document.querySelector('.phone-nav-slot[data-phone-nav=nav-analytics]').click(); true`);
                await waitFor(`document.querySelector('.phone-nav-slot.active')?.dataset.phoneNav === 'nav-analytics'`, 'Analytics is lit', 8000);
                // Inbox: the page opens, the nav stays, Inbox is the one on, no + there
                await ev(`document.querySelector('.phone-nav-slot[data-phone-nav=nav-inbox]').click(); true`);
                await waitFor(`document.querySelector('.phone-nav-slot.active')?.dataset.phoneNav === 'nav-inbox' && (getComputedStyle(document.getElementById('inbox-view')).display !== 'none' || document.getElementById('group-table-view')?.dataset.group === 'hub-inbox:needs')`, 'the Inbox', 8000);
                assert.equal(await ev(`getComputedStyle(document.getElementById('phone-nav')).display`), 'flex', 'the nav stays on the Inbox');
                assert.equal(await ev(`getComputedStyle(window.__phoneCreate()).display`), 'none', 'the + is the Agents page\'s');
                await ev(`document.querySelector('.phone-nav-slot[data-phone-nav=nav-agents]').click(); true`);
                await waitFor(`document.querySelector('.phone-nav-slot.active')?.dataset.phoneNav === 'nav-agents' && getComputedStyle(window.__phoneCreate()).display !== 'none'`, 'Home again', 6000);
                // the keyboard hides both
                await ev(`document.body.classList.add('keyboard-open'); true`);
                assert.deepEqual(await ev(`['phone-nav', 'phone-fab'].map(i => getComputedStyle(document.getElementById(i)).display)`), ['none', 'none'], 'with the keyboard up both are gone');
                await ev(`document.body.classList.remove('keyboard-open'); true`);
                // an open chat keeps the nav, with no create button (#25095)
                await ev(`window.selectLiveSession('Ada', 'claude', 'Ada-id', 'local'); true`);
                await waitFor(`document.body.classList.contains('live-session-active')`, 'the chat', 8000);
                await waitFor(`!!document.getElementById('phone-agent-more-btn')`, 'compact agent chrome');
                assert.deepEqual(await ev(`['phone-nav', 'phone-fab'].map(i => getComputedStyle(document.getElementById(i)).display)`), ['none', 'none'], 'an agent drilldown has Back and no global navigation or create button');
            }
        }
        // Desktop rows may omit lazy phone-card markup entirely after the resize redraw.
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev); await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
        await waitFor(`(() => {
            const nav = document.getElementById('phone-nav');
            if (!nav || getComputedStyle(nav).display !== 'none') return false;
            const rows = ['Ada', 'Bo', 'Cy', 'Di'].map(name => document.querySelector('#live-sessions-list .session-group-item[data-session-id="' + name + '-id"]'));
            if (!rows.every(li => li && li.querySelector('.session-time'))) return false;
            // Read this complete snapshot in the same evaluation as the presence checks.
            window.__qaDesktopRows = rows.map(li => {
                const avatar = li.querySelector('.session-avatar'), time = li.querySelector('.session-time'), preview = li.querySelector('.session-preview');
                return { id: li.dataset.sessionId, avatar: avatar ? getComputedStyle(avatar).display : 'absent', time: getComputedStyle(time).display, preview: preview ? getComputedStyle(preview).display : 'absent', h: Math.round(li.getBoundingClientRect().height), avatarHidden: !avatar || avatar.getAttribute('aria-hidden') === 'true', previewHidden: !preview || preview.getAttribute('aria-hidden') === 'true' };
            });
            return true;
        })()`, '1280: the sidebar rows are drawn with their parts', 15000);
        const d = await ev(`window.__qaDesktopRows`);
        assert.deepEqual(d.map(r => r.id), ['Ada-id', 'Bo-id', 'Cy-id', 'Di-id'], '1280: all four fixture rows are checked');
        assert.ok(d.every(r => ['none', 'absent'].includes(r.avatar) && r.time !== 'none' && ['none', 'absent'].includes(r.preview) && r.avatarHidden && r.previewHidden), '1280: the sidebar rows draw no avatar or preview and show their time (the approved sidebar mock, #22105; the cards are the phone\'s, task #24652): ' + JSON.stringify(d));
        assert.deepEqual(await ev(`['phone-nav', 'phone-fab'].map(i => getComputedStyle(document.getElementById(i)).display)`), ['none', 'none'], '1280: no floating nav and no +');
        await Emulation.setDeviceMetricsOverride({ width: 700, height: 844, deviceScaleFactor: 1, mobile: true });
        await waitFor(`getComputedStyle(document.getElementById('phone-nav')).display === 'none'`, '700 px: no floating nav', 6000);
        console.log('PASS the phone nav, the + and the preview');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
