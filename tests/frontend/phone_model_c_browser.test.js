// The phone's navigation model, slice C (#11236 approved, #11239): Docs and Analytics are top-level screens. The list of topics (Docs) and of views (Analytics) has the floating nav with More lit and room under it; a topic or a view
// opened is a drill-down: a 56 px bar with a 44 px arrow and the title in it, no page pill and no nav, and the arrow goes back to the list. At 390 and 320 px, 100% and 200% text, light and dark. The real docs; the census world's
// analytics. Drives Chrome over CDP through agent_view_harness.js against an isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { DATA_WORLD } = require('./helpers/census_world');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle } = require('./helpers/wait').bind(ev), { coralReady } = require('./helpers/wait');
    const S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    const lit = () => ev(`document.querySelector('.phone-nav-slot.active')?.dataset.phoneNav || null`);
    const state = view => ev(`(() => { const v = document.getElementById('${view}'), cs = getComputedStyle(v), nav = getComputedStyle(document.getElementById('phone-nav')).display, top = getComputedStyle(document.querySelector('header.top-bar')).display, row = v.querySelector('.phone-title-row, .cost-header-left'), back = row && row.querySelector('.back-link, .docs-phone-back, #docs-phone-back, .cost-phone-back'), r = e => { if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { h: Math.round(b.height), w: Math.round(b.width), l: Math.round(b.left) }; };
        return { type: document.body.dataset.phoneType, nav, top, pad: parseFloat(cs.paddingBottom), row: r(row), back: r(back), backTouch: back ? Math.round(back.getBoundingClientRect().height - 2 * parseFloat(getComputedStyle(back, '::after').top || 0)) : null, title: row && row.querySelector('h1, h2') ? Math.round(parseFloat(getComputedStyle(row.querySelector('h1, h2')).fontSize)) : null, item: v.hasAttribute('data-phone-item'), page: document.documentElement.scrollWidth <= innerWidth }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: DATA_WORLD });
        for (const [w, fs, theme] of [[390, 16, 'light'], [390, 16, 'dark'], [390, 32, 'light'], [320, 16, 'dark']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`document.documentElement.style.fontSize = '${fs}px'; document.documentElement.setAttribute('data-theme', '${theme}'); true`);
            const tag = `${w}@${fs} ${theme}`;
            // Docs: the list of topics is a top-level screen
            await ev(`window.switchNavTab('docs'); true`);
            await waitFor(`document.querySelectorAll('#docs-nav-list [data-doc]').length >= 3 && document.getElementById('docs-view').getClientRects().length > 0`, `${tag}: the docs topics`, 15000);
            await settle(300);
            let d = await state('docs-view');
            assert.ok(d.type === 'top-level' && d.nav === 'flex' && !d.item && d.pad >= 100 && d.page, `${tag}: Docs' list is a top-level screen with the nav and room under it: ` + JSON.stringify(d));
            assert.equal(await lit(), null, `${tag}: no tab is lit on Docs: it is a place of the ☰ menu (#11472, the More slot is gone)`);
            await shot(`model-c-docs-list-${w}-${fs}-${theme}`);
            await ev(`window.selectDoc(document.querySelector('#docs-nav-list [data-doc]').dataset.doc); true`);
            await waitFor(`document.getElementById('docs-view').hasAttribute('data-phone-item') && document.querySelectorAll('#docs-content h1, #docs-content h2').length >= 1`, `${tag}: a topic`, 10000);
            await settle(300);
            d = await state('docs-view');
            assert.ok(d.nav === 'none' && d.top === 'none' && d.row && d.row.h >= 56 && d.back && d.back.w >= 44 && d.back.h >= 44 && d.page, `${tag}: an open topic is a drill-down: a 56 px bar with a 44 px arrow, no page pill, no nav: ` + JSON.stringify(d));
            await shot(`model-c-docs-topic-${w}-${fs}-${theme}`);
            // Analytics
            await ev(`window.switchNavTab('tokens'); true`);
            await waitFor(`!!document.getElementById('cost-nav-list') && document.getElementById('cost-dashboard-view').getClientRects().length > 0`, `${tag}: the analytics list`, 10000);
            await settle(500);
            await ev(`document.querySelector('#cost-dashboard-view .cost-phone-back, #cost-dashboard-view .phone-title-row .back-link').click(); true`); // a phone opens Analytics on a page (#10064): the arrow shows the list
            await waitFor(`!document.getElementById('cost-dashboard-view').hasAttribute('data-phone-item')`, `${tag}: the list`, 5000); await settle(300);
            d = await state('cost-dashboard-view');
            assert.ok(d.type === 'top-level' && d.nav === 'flex' && !d.item && d.pad >= 100 && d.page, `${tag}: Analytics' list is a top-level screen with the nav and room under it: ` + JSON.stringify(d));
            assert.equal(await lit(), 'nav-analytics', `${tag}: Analytics is the tab that is lit (#11535: Analytics is one of the bar's four)`);
            for (let i = 0; i < 6; i++) { await ev(`import(${S} + 'analytics_views.js').then(m => { m.selectView('provider'); return true; })`); await settle(500); if (await ev(`document.getElementById('cost-dashboard-view').hasAttribute('data-phone-item')`)) break; }
            await waitFor(`document.getElementById('cost-dashboard-view').hasAttribute('data-phone-item') && document.getElementById('cost-dashboard-view').getClientRects().length > 0`, `${tag}: an analytics view`, 8000);
            await settle(300);
            d = await state('cost-dashboard-view');
            assert.ok(d.nav === 'none' && d.top === 'none' && d.row && d.row.h >= 48 /* Analytics' header is one 48 px row (task #26251, proposal #6 of the approved phone report); was 'd.row.h >= 56' */ && /* Analytics' way back is a 24 px link line with a 44 px touch area (::after, touch_area.js), per the approved mock (task #24410, 3bfce2d7e7); was 'd.back.h >= 44' */ d.back && d.back.w >= 44 && (d.back.h >= 44 || d.backTouch >= 44) && d.title > fs /* the mock's view title is var(--fs-2xl), above body size; was 'd.title === fs' */ && d.page, `${tag}: an open view is a drill-down: the bar with its arrow, no page pill, no nav: ` + JSON.stringify(d));
            await shot(`model-c-analytics-view-${w}-${fs}-${theme}`);
        }
        // Settings is a form screen: the list of sections has its ← in a 56 px bar with the title (it closes Settings), a section has a 56 px bar with its ← to the list, ⋯ and ✕; no Close footer on a phone (task #26252, proposal #9 of the approved phone report: was a pinned Close footer)
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`window.showSettingsModal(); true`);
        await waitFor(`(m => !!m && getComputedStyle(m).display !== 'none' && m.querySelectorAll('.settings-tab').length >= 6)(document.getElementById('settings-modal'))`, 'Settings open', 10000); await settle(400);
        const bx = sel => ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.getClientRects().length); if (!e) return null; const b = e.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height), t: Math.round(b.top), b: Math.round(b.bottom) }; })()`);
        let hd = await bx('#settings-modal .modal-header'), ar = await bx('#settings-modal .settings-bar-back'), ft = await bx('#settings-modal .modal-footer');
        assert.ok(hd && hd.h === 56 && ar && ar.w >= 44 && ar.h >= 44 && !ft, 'the sections\' list has a 56 px bar with a 44 px arrow and no Close footer (task #26252; was a pinned footer, ft.b >= 820): ' + JSON.stringify({ hd, ar, ft }));
        // The arrow's line is the glyph's own size, not the font's tall line: on Windows the "←" of a 200%-text bar was 53 px in a 44 px button (text200_dialogs, text200_light, text200_wide in the v2.0.10 windows-tests, #11402)
        assert.notEqual(await ev(`getComputedStyle(document.querySelector('#settings-modal .settings-bar-back')).lineHeight`), 'normal', 'the settings arrow sets its line height, so a font with a tall line cannot spill out of the 44 px button');
        await ev(`document.querySelector('#settings-modal #settings-tab-agents').click(); true`); await settle(300);
        const bk = await bx('#settings-modal .settings-pane-bar'), bb = await bx('#settings-modal .settings-back');
        assert.ok(bk && bk.h >= 56 && bb && bb.h >= 44 && !(await bx('#settings-modal .settings-bar-back')), 'a section has ONE bar: 56 px with its 44 px way back, and the list\'s arrow is not drawn (task #26252: the bar also holds ⋯ and ✕; was the way back itself 56 px): ' + JSON.stringify({ bk, bb }));
        assert.match(await ev(`document.querySelector('#settings-modal .settings-back').textContent.replace(/\\s+/g, ' ').trim()`), /Defaults$/, 'the section\'s bar names the section beside the arrow (the Agents tab\'s pane is titled Defaults since 428436bb5)');
        assert.ok(bk.t <= 8, 'the section\'s bar is the first row of the screen, not under an empty strip: ' + JSON.stringify(bk));
        await ev(`document.querySelector('#settings-modal .settings-back').click(); true`); await settle(300);
        await ev(`document.querySelector('#settings-modal .settings-bar-back').click(); true`); await settle(300);
        assert.equal(await ev(`getComputedStyle(document.getElementById('settings-modal')).display`), 'none', 'the arrow in the list\'s bar closes Settings');
        // Create task is a form screen as well: the whole screen, a 56 px bar with a 44 px ←, the actions pinned at the bottom; the arrow cancels
        await ev(`window.showCreateTaskModal(); true`);
        await waitFor(`!!document.getElementById('create-task-modal') && getComputedStyle(document.getElementById('create-task-modal')).display !== 'none' && !!document.getElementById('create-task-footer').querySelector('button')`, 'Create task open', 10000); await settle(300);
        const ch = await bx('#create-task-modal .modal-header'), ca = await bx('#create-task-modal .create-task-bar-back'), cf = await bx('#create-task-modal .modal-footer'), cc = await bx('#create-task-modal .modal-content');
        assert.ok(ch && ch.h === 56 && ca && ca.w >= 44 && ca.h >= 44 && cf && cf.b >= 844 - 24 && cc && cc.w >= 389 && cc.h >= 843, 'Create task is a form screen: the whole screen, a 56 px bar with a 44 px arrow, the actions pinned at the bottom: ' + JSON.stringify({ ch, ca, cf, cc }));
        await ev(`document.getElementById('create-task-bar-back').click(); true`); await settle(300);
        assert.equal(await ev(`getComputedStyle(document.getElementById('create-task-modal')).display`), 'none', 'the arrow cancels the form');
        console.log('PASS the phone model, slice C: Docs and Analytics');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
