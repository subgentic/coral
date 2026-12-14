// Settings on a phone without the Close footer (task #26252, proposal #9 of the approved phone report). At 390x844 and 360x780 Settings has no bottom bar: the list of sections has
// only its 56 px bar (← closes Settings), and a section has one 56 px bar of its own: ← and the section's name (back to the list), a ⋯ that holds Copy for an agent, and ✕ that closes
// Settings in one tap. The section's name is said once: its title and a sub-heading that repeats it (Defaults > Defaults) are not drawn, and the robot is in the ⋯, not beside a title.
// At 1280 nothing changes: the Close footer, the title with its robot, no ⋯ or ✕. Drives Chrome over CDP through agent_view_harness.js on the isolated dev server; shots go to CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const shot = require('./helpers/browser_shot')(Page);
    // what is drawn: each part's box (null when not drawn), and the words "Defaults" as drawn text in the open section
    const look = () => ev(`(() => { const m = document.getElementById('settings-modal'), drawn = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && !(e.closest('[hidden]')),
        box = e => { if (!drawn(e) || (e.getBoundingClientRect().width <= 1 && e.getBoundingClientRect().height <= 1)) return null; const r = e.getBoundingClientRect(); return { t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; },
        pane = m.querySelector('.settings-pane:not([hidden])'), content = m.querySelector('.modal-content');
        const tiny = e => { const r = e.getBoundingClientRect(); return r.width <= 1 || r.height <= 1; };
        const said = pane ? [...m.querySelectorAll('.settings-panes *')].filter(e => drawn(e) && !tiny(e) && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim() === pane.dataset.title)).length : 0;
        return { screen: m.dataset.screen || '', open: getComputedStyle(m).display !== 'none', content: box(content), footer: box(m.querySelector('.modal-footer')), close: box(m.querySelector('#settings-cancel-btn')),
            header: box(m.querySelector('.modal-header')), bar: box(m.querySelector('.settings-pane-bar')), back: box(m.querySelector('.settings-back')), backText: (m.querySelector('.settings-back') || {}).textContent || '',
            more: box(m.querySelector('.settings-pane-more')), x: box(m.querySelector('.settings-pane-close')), xLabel: (m.querySelector('.settings-pane-close') || { getAttribute: () => '' }).getAttribute('aria-label'),
            title: pane ? box(pane.querySelector('.settings-pane-title')) : null, robot: pane ? box(pane.querySelector('.agent-copy, .agent-copy-labelled')) : null, said,
            list: box(m.querySelector('.settings-nav')), sideways: document.documentElement.scrollWidth > innerWidth + 1, vh: innerHeight }; })()`);
    let where = '';
    const tap = async sel => { const ok = await ev(`(e => { if (!e) return false; e.click(); return true; })(document.querySelector(${JSON.stringify(sel)}))`); if (!ok) problems.push(`${where}: nothing to tap at ${sel}`); return ok; };
    const open = async group => {
        await ev(`(m => { if (m && getComputedStyle(m).display !== 'none') window.hideSettingsModal(); })(document.getElementById('settings-modal')); window.showSettingsModal(${group ? JSON.stringify(group) : ''}); true`);
        await waitFor(`(m => !!m && getComputedStyle(m).display !== 'none' && m.querySelectorAll('.settings-tab').length >= 6)(document.getElementById('settings-modal'))`, 'Settings open', 10000);
        await waitFor(`(m => !!m.querySelector('.settings-pane-tools') && !!m.dataset.screen && ${group ? `!!m.querySelector('.settings-pane:not([hidden]) .sv-row')` : 'true'})(document.getElementById('settings-modal'))`, 'Settings filled', 10000); // the bar's ⋯ and ✕ come with the dialog (settings_pane_bar.js)
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[390, 844, true], [360, 780, true], [1280, 800, false]]) {
            where = String(w); const check = (ok, msg, s) => { if (!ok) problems.push(`${w}: ${msg}${s ? ' ' + JSON.stringify(s) : ''}`); };
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: mobile ? [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] : [] });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`try { localStorage.removeItem(Object.keys(localStorage).find(k => /settings-group/.test(k)) || 'x'); } catch (e) {} true`);
            await open();
            let s = await look();
            if (mobile) {
                // the list of sections: its bar, no footer, the list runs to the bottom
                check(s.screen === 'sections' && !s.footer && !s.close, 'the list of sections has no Close footer', s);
                check(s.header && s.header.h <= 56 && s.header.t <= s.content.t + 1, 'its one bar is 56 px at the top', s);
                check(s.list && s.content && s.list.b >= s.content.b - 2, 'the list runs to the bottom of Settings (no empty strip where the footer was)', s);
                check(!s.sideways, 'no sideways scroll', s);
                if (w === 390) await shot('settings-chrome-list-390'); else await shot('settings-chrome-list-360');
                // a section: one bar with ←, ⋯, ✕
                await tap('#settings-modal #settings-tab-agents');
                await waitFor(`(m => m.dataset.screen === 'pane' && !!m.querySelector('.settings-pane[data-group="agents"]:not([hidden]) .sv-row'))(document.getElementById('settings-modal'))`, where + ': the section opens', 10000);
                s = await look();
                check(s.screen === 'pane' && !s.footer && !s.close, 'a section has no Close footer', s);
                check(s.bar && s.bar.h <= 56 && s.bar.t <= s.content.t + 1, 'a section has one bar, 56 px, at the top', s);
                check(s.back && s.more && s.x && s.back.r <= s.more.l && s.more.r <= s.x.l && s.x.r <= w, 'in it ← (with the name) at the left, then ⋯, then ✕ at the right', s);
                check([s.back, s.more, s.x].every(b => b && b.w >= 44 && b.h >= 44), 'each a 44 px target', s);
                check(s.backText.trim().endsWith('Defaults') && /close/i.test(s.xLabel || ''), 'the back names the section; ✕ is Close Settings', s);
                check(!s.title && !s.robot, 'the section title and the robot beside it are not drawn (the bar names it; the copy is in the ⋯)', s);
                check(s.said === 1, 'the section name "Defaults" is drawn once, in the bar (not three times)', s);
                check(!s.sideways, 'no sideways scroll', s);
                if (w === 390) await shot('settings-chrome-defaults-390'); else await shot('settings-chrome-defaults-360');
                if (w === 390) {
                    // the ⋯ holds Copy for an agent, and it copies
                    await tap('#settings-modal .settings-pane-more');
                    await waitFor(`!!document.querySelector('#settings-modal .settings-pane-menu:not([hidden])')`, 'the menu opens', 5000);
                    const items = await ev(`[...document.querySelectorAll('#settings-modal .settings-pane-menu [role="menuitem"]')].filter(e => e.getClientRects().length).map(e => e.textContent.trim())`);
                    check(JSON.stringify(items) === JSON.stringify(['Copy for an agent']), 'the ⋯ holds Copy for an agent', items);
                    await shot('settings-chrome-defaults-390-menu');
                    await ev(`window.__copied = []; const o = navigator.clipboard && navigator.clipboard.writeText; try { navigator.clipboard.writeText = t => { window.__copied.push(t); return Promise.resolve(); }; } catch (e) {} (document.querySelector('#settings-modal .settings-pane-menu [role="menuitem"]') || { click() {} }).click(); true`);
                    await waitFor(`(window.__copied || []).length > 0 || /Copied|Could not copy/.test([...document.querySelectorAll('.toast, [role="status"]')].map(e => e.textContent).join(' '))`, 'the copy runs', 5000).catch(() => {}); // the check below says what was missing
                    const copied = await ev(`(window.__copied || []).join('\\n')`), toast = await ev(`[...document.querySelectorAll('.toast, [role="status"]')].map(e => e.textContent).join(' ')`);
                    check(/Defaults/.test(copied) || /Copied|Could not copy/.test(toast), 'Copy for an agent copies the section\'s line', { copied, toast });
                    check(await ev(`!document.querySelector('#settings-modal .settings-pane-menu:not([hidden])')`), 'the menu closes after the pick');
                    // ✕ closes Settings in one tap
                    await tap('#settings-modal .settings-pane-close');
                    await waitFor(`getComputedStyle(document.getElementById('settings-modal')).display === 'none'`, 'the dialog closes', 5000).catch(() => {});
                    s = await look();
                    check(!s.open, '✕ closes Settings from a section', s);
                    // ← in a section goes back to the list; ← on the list closes
                    await open('agents');
                    await tap('#settings-modal .settings-back');
                    await waitFor(`document.getElementById('settings-modal').dataset.screen === 'sections'`, 'back to the list', 5000).catch(() => {});
                    s = await look();
                    check(s.screen === 'sections' && s.open, '← in a section goes back to the list', s);
                    await tap('#settings-modal .settings-bar-back');
                    await waitFor(`getComputedStyle(document.getElementById('settings-modal')).display === 'none'`, 'the dialog closes', 5000).catch(() => {});
                    s = await look();
                    check(!s.open, '← on the list closes Settings', s);
                    // another section: its own name once, the ⋯ there too (Appearance has a labelled copy button, not a robot)
                    await open('general');
                    s = await look();
                    check(s.bar && s.more && s.x && !s.title && !s.robot && s.said === 1 && s.backText.trim().endsWith('Appearance'), 'Appearance: the same bar, its name once, its copy in the ⋯', s);
                }
            } else {
                check(s.footer && s.close, 'the Close footer stays on a desktop', s);
                check(!s.bar && !s.more && !s.x, 'no section bar, ⋯ or ✕ on a desktop', s);
                await ev(`window.showSettingsModal('agents'); true`);
                await waitFor(`!!document.querySelector('#settings-modal .settings-pane[data-group="agents"]:not([hidden]) .sv-row')`, 'the section shows', 10000);
                s = await look();
                check(s.title && s.robot && s.footer && !s.more && !s.x, 'a desktop section keeps its title with the robot and the Close footer', s);
                await shot('settings-chrome-desktop');
            }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Settings on a phone without the Close footer:\n  ' + problems.join('\n  '));
    console.log('PASS Settings on a phone: no Close footer, one bar in a section');
})().catch(e => { console.error(e); process.exit(1); });
