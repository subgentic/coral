// #26747: on desktop Teams the fold follows the menu, while Agents and
// grouped sidebar tabs use a leading chevron. Highlight just the glyph.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady, framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const problems = [];
    const mouse = (x, y) => client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
        for (const [width, teams] of [[1280, true], [1280, false], [390, false]]) {
            const mobile = width === 390;
            const tag = (teams ? 'teams' : 'agents') + '-' + width;
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/agents' });
            await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-desktop-agent-view', '${teams ? 'teams' : 'agents'}'); localStorage.setItem('coral-show-summary', 'true'); true`);
            await Page.navigate({ url: BASE + '/agents' });
            await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => {
                window.__m.agents = {};
                for (const [i,name] of ['Lead','Designer'].entries()) window.__m.add(name, 'A', 2, { board_project: 'Harbor', display_name: name, board_is_orchestrator: i === 0, sleeping: false });
                T.state.liveSessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), summary: 'Review the navigation for Past chats' }));
                T.render.renderLiveSessions(T.state.liveSessions);
                window.syncMobileAgentList?.();
                document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
                return true;
            })()`);
            const selector = teams ? '.desktop-team-fold' : 'button.group-chevron';
            const button = `[...document.querySelectorAll('${selector}')].find(b => b.getClientRects().length)`;
            await waitFor(`!!(${button})`, tag + ' visible fold', 10000);
            if (teams) await ev(`(${button}).click(); true`);
            await mouse(width - 2, 2);
            await ev(framesJs(4));
            const look = () => ev(`(() => {
                const b = ${button}, s = getComputedStyle(b), r = b.getBoundingClientRect();
                const range = document.createRange(); range.selectNodeContents(b);
                const icon = b.querySelector('svg')?.getBoundingClientRect() || range.getBoundingClientRect();
                const x = icon.left + icon.width / 2, y = icon.top + icon.height / 2;
                const row = b.closest('.desktop-team-line'), menu = row?.querySelector('.group-kebab-btn');
                return { x, y, hit: (${TOUCH_AREA})(b), bg: s.backgroundColor, color: s.color, shadow: s.boxShadow,
                    hover: b.matches(':hover'), focus: b.matches(':focus-visible') && s.outlineStyle !== 'none',
                    inset: row && row.closest('.desktop-team-row').getBoundingClientRect().right - x,
                    clear: !row || (menu.getBoundingClientRect().right <= r.left + 1 && row.querySelector('strong').getBoundingClientRect().right <= row.querySelector('.desktop-team-tools').getBoundingClientRect().left + 1) };
            })()`);
            const rest = await look();
            await mouse(rest.x, rest.y);
            await ev(framesJs(5));
            const hover = await look();
            await shot('fold-' + tag);
            await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
            await ev(`(${button}).focus(); true`);
            const focused = await look();
            console.log(tag, JSON.stringify({ rest, hover, focus: focused.focus }));
            if (!hover.hover || hover.bg !== 'rgba(0, 0, 0, 0)' || hover.shadow !== 'none' || rest.color === hover.color) problems.push(tag + ' hover should only brighten the icon');
            if (!teams && (!focused.focus || focused.bg !== 'rgba(0, 0, 0, 0)')) problems.push(tag + ' keyboard focus needs a ring without fill'); // the Teams fold is decorative since task #27667 (aria-hidden, no tab stop): the name is the control
            if (!teams && (hover.hit.w < 43.5 || hover.hit.h < 43.5)) problems.push(tag + ' target smaller than 44px');
            // Task #26605's two-button row (88 px, re-applied by task #26809): the fold's 44 px target ends at the row's edge and its › sits 6 px in from the target's left, beside the menu's ⋯, so the glyph's middle is 31 px from the edge.
            if (teams) { // the menu's ⋯ beside it: the same glyph-only hover (QA2 on task #26809)
                const kebab = `document.querySelector('.desktop-team-tools .group-kebab-btn')`;
                const kLook = () => ev(`(() => { const k = ${kebab}, s = getComputedStyle(k), r = k.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bg: s.backgroundColor, color: s.color, hover: k.matches(':hover') }; })()`);
                const kRest = await kLook(); await mouse(kRest.x, kRest.y); await ev(framesJs(5)); const kHover = await kLook();
                console.log(tag + ' menu', JSON.stringify({ kRest, kHover }));
                if (!kHover.hover || kHover.bg !== 'rgba(0, 0, 0, 0)' || kRest.color === kHover.color) problems.push(tag + ' menu hover should only brighten the dots');
                await mouse(rest.x, rest.y); await ev(framesJs(5));
            }
            if (teams && !hover.clear) problems.push(tag + ' trailing icon inset or menu overlap');
        }
        assert.deepEqual(problems, []);
        console.log('PASS Teams and sidebar folds highlight without a fill, with 44px targets and keyboard focus');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
