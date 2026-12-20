// A phone's agent row menu answers real touch taps (task #26646: the Operator could not tap its items on their phone). At 390 x 844 as touch, with Input.dispatchTouchEvent at real coordinates (not element.click()):
// the menu ends above the bottom tab bar, not over it; a tap on an item's label runs it (Rename opens its dialog); a tap on the words drawn under a label (More's "Shows the team's other actions.") runs that item too,
// since they read as part of it; and after the menu scrolls to its end the last item is under the finger's point, above the bar.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`window.__m.add('proj1', 'A', 2, { sleeping: false, session_id: 'w-sid', display_name: 'Writer', board_project: 'team-x' }); window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => window.__m.entry(a))); true`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
        await waitFor(`!!document.querySelector('.session-group-item .sidebar-kebab-btn')`, 'the agent row', 10000);
        const tap = async (x, y) => { await client.Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x, y }] }); await client.Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); };
        const centre = async (js, what) => { const c = await ev(`(() => { const e = ${js}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`); if (!c) throw new Error('nothing to tap: ' + what + ' ' + JSON.stringify(await ev(`[...document.querySelectorAll('.sidebar-kebab-menu')].map(m => [m.style.display, m.style.visibility, [...m.querySelectorAll('.menu-item')].filter(e => e.getClientRects().length).map(e => e.textContent.trim().slice(0, 12))])`))); return c; };
        const OPEN = `[...document.querySelectorAll('.session-group-item .sidebar-kebab-menu')].find(x => getComputedStyle(x).display !== 'none' && getComputedStyle(x).visibility !== 'hidden')`;
        const ITEM = re => `[...(${OPEN}).querySelectorAll('.menu-item')].find(e => ${re}.test(e.textContent.replace(/\\s+/g, ' ').trim()) && e.getClientRects().length)`;
        const open = async () => {
            await ev(`document.querySelector('.session-group-item .sidebar-kebab-btn').scrollIntoView({ block: 'center' }); true`); await ev(framesJs(10)); // the scroll settles before the finger lands
            const b = await centre(`document.querySelector('.session-group-item .sidebar-kebab-btn')`, 'the row\'s ... button');
            await tap(b.x, b.y);
            await waitFor(`!!(${OPEN})`, 'the menu opens and is placed', 10000, `[...document.querySelectorAll('.sidebar-kebab-menu')].map(m => [m.style.display, m.style.visibility, m.children.length])`);
            await ev(framesJs(6));
        };
        await open();
        const fit = await ev(`(() => { const m = ${OPEN}, nav = document.querySelector('.phone-nav'), n = nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : null; return { bottom: Math.round(m.getBoundingClientRect().bottom), nav: n === null ? null : Math.round(n), inner: innerHeight }; })()`);
        if (fit.nav === null) problems.push('the phone tab bar is on screen in this view: ' + JSON.stringify(fit));
        else if (fit.bottom > fit.nav) problems.push(`the menu ends above the tab bar, not over it: ${JSON.stringify(fit)}`);

        // The words under More: a tap on them opens More.
        const help = await centre(`(() => { const i = ${ITEM('/^More/')}; return i && i.nextElementSibling && i.nextElementSibling.classList.contains('menu-help-text') ? i.nextElementSibling : null; })()`).catch(() => null);
        if (!help) problems.push('More has its words under it');
        else {
            await tap(help.x, help.y); await ev(framesJs(8));
            const SEE = `(() => { const m = ${OPEN}; return !!m && [...m.querySelectorAll('.menu-item')].some(e => /Session Info|Set Icon/.test(e.textContent) && e.getClientRects().length); })()`;
            const more = await waitFor(SEE, 'More opens', 2500).then(() => true, () => false);
            if (!more) problems.push('a tap on the words under More opens More: ' + JSON.stringify({ at: help, items: await ev(`(() => { const m = ${OPEN}; return m ? [...m.querySelectorAll('.menu-item')].map(e => e.textContent.trim().slice(0, 10) + (e.getClientRects().length ? '' : '(hidden)')) : 'closed'; })()`) }));
            if (!await ev(`!!(${OPEN})`)) { problems.push('a tap on the words under More leaves the menu open (it ran the row\'s own action instead)'); throw new Error('stop'); }
        }

        // The menu scrolls to its end: the last item is the thing under its own centre, above the bar.
        const last = await ev(`(() => { const m = ${OPEN}; m.scrollTop = m.scrollHeight; const items = [...m.querySelectorAll('.menu-item')].filter(e => e.getClientRects().length), l = items[items.length - 1], r = l.getBoundingClientRect(), nav = document.querySelector('.phone-nav'), n = nav && nav.getClientRects().length ? nav.getBoundingClientRect().top : innerHeight, h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { name: l.textContent.trim().slice(0, 30), bottom: Math.round(r.bottom), nav: Math.round(n), hit: !!h && l.contains(h), height: Math.round(r.height) }; })()`);
        if (!(last.hit && last.bottom <= last.nav)) problems.push(`after scrolling, the last item is under its own centre and above the tab bar: ${JSON.stringify(last)}`);
        if (last.height < 44) problems.push(`the last item is 44 px tall: ${JSON.stringify(last)}`);

        // A tap on an item's label runs it: Rename opens its dialog. (Scrolling the menu may have closed it: open it again.)
        await ev(`window.closeSidebarKebabs(); true`); await open();
        const rn = await centre(ITEM('/^Rename/'), 'Rename');
        await tap(rn.x, rn.y); await ev(framesJs(10));
        const r = await ev(`({ menuOpen: [...document.querySelectorAll('.sidebar-kebab-menu')].some(m => getComputedStyle(m).display !== 'none'), dialog: !!document.querySelector('dialog[open], .modal-overlay, [role=dialog]') })`);
        if (r.menuOpen || !r.dialog) problems.push('a tap on Rename closes the menu and opens its dialog: ' + JSON.stringify(r));
    } catch (e) { if (e.message !== 'stop') throw e; } finally { await client.close(); }
    assert.deepEqual(problems, [], 'the phone agent row menu taps:\n  ' + problems.join('\n  '));
    console.log('PASS a phone row menu answers real taps on its items and on the words under them, above the tab bar');
})().catch(e => { console.error(e.message); process.exit(1); });
