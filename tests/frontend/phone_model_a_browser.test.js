// The phone's navigation model, slice A (#11236 approved, #11239): the screen types (phone_screens.js) and ONE tab strip. At 390 and 320 px, 100% and 200% text, light and dark:
//  - Home, Inbox and Automations are top-level screens: the floating nav is on each, with its own slot lit (Inbox, Agents; none for Automations, which the ☰ menu opens: #11472);
//  - the Inbox uses its menu at phone-bar widths. Automations' Jobs / Workflows are a strip of 44 px text tabs under the bar (the current one with an accent underline), not a select and not a drawer's button, and a tab switches the view;
//  - nothing scrolls sideways but the strip itself.
// Drives Chrome over CDP through agent_view_harness.js against an isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const box = e => `(() => { const b = ${e}.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; })()`;
    const open = async (w, fs, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`for (const n of ['Ada', 'Bo', 'Cy', 'Di']) window.__m.add(n, 'A', 2, { sleeping: false, session_id: n + '-id', board_project: 'team-a' }); true`);
        await waitFor(`(window.__qaState.liveSessions || []).length >= 4`, 'the agents', 10000);
        await ev(`(async () => { const s = await import((window.__coralStatic || '/static/') + 'state.js'), r = await import((window.__coralStatic || '/static/') + 'render.js'); r.renderLiveSessions(s.state.liveSessions); return true; })()`);
        await waitFor(` getComputedStyle(document.getElementById('phone-nav')).display !== 'none' && document.querySelectorAll('#mobile-session-list .session-group-item').length >= 1 && getComputedStyle(window.__phoneCreate()).display !== 'none'`, 'the home, its card, the nav and the +', 10000).catch(async e => { throw new Error(e.message + ' ' + JSON.stringify(await ev(`({ cards: document.querySelectorAll('#mobile-session-list .session-group-item').length, fab: getComputedStyle(window.__phoneCreate()).display, body: document.body.className, nav: getComputedStyle(document.getElementById('phone-nav')).display, empty: !!document.querySelector('#mobile-agent-list .empty-launch') })`))); });
        await ev(`document.documentElement.style.fontSize = '${fs}px'; document.documentElement.setAttribute('data-theme', '${theme}'); true`);
    };
    const shot = require('./helpers/browser_shot')(Page);
    const lit = () => ev(`document.querySelector('.phone-nav-slot.active')?.dataset.phoneNav || null`);
    const strip = sel => ev(`(() => { const root = document.querySelector(${JSON.stringify(sel)}); if (!root) return null; const nav = root.querySelector('.view-list-nav'), cs = getComputedStyle(nav), sel = root.querySelector('.view-list-select'), trig = root.querySelector('.view-list-trigger');
        const tabs = [...nav.querySelectorAll('.view-list-item')].filter(b => b.getClientRects().length), cur = tabs.find(b => b.getAttribute('aria-current') === 'true');
        return { dir: cs.flexDirection, shown: cs.display !== 'none', select: !!sel && getComputedStyle(sel).display !== 'none', trigger: !!trig && getComputedStyle(trig).display !== 'none', n: tabs.length, heights: tabs.map(b => Math.round(b.getBoundingClientRect().height)),
            underline: cur ? getComputedStyle(cur).borderBottomWidth + ' ' + getComputedStyle(cur).borderBottomColor : null, titles: [...root.querySelectorAll('.view-list-title')].filter(e => e.getClientRects().length).length, names: tabs.map(b => b.textContent.trim().replace(/\\s+/g, ' ')), current: cur ? cur.dataset.key : null }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, fs, theme] of [[390, 16, 'light'], [390, 16, 'dark'], [390, 32, 'light'], [320, 16, 'dark'], [320, 32, 'light']]) {
            await open(w, fs, theme);
            const tag = `${w}@${fs} ${theme}`;
            // Home
            assert.equal(await ev(`document.body.dataset.phoneType`), 'top-level', `${tag}: Home is a top-level screen`);
            assert.equal(await lit(), 'nav-agents', `${tag}: the nav is on and Home is lit`);
            // the + never covers the nav (the Mobile Beta Tester at 320 px: a tap on More hit New): no two of the nav's slots and the + overlap, each at least 44 px
            const t = await ev(`[...document.querySelectorAll('#phone-nav .phone-nav-slot'), window.__phoneCreate()].filter(e => e && e.getClientRects().length).map(e => { const b = e.getBoundingClientRect(); return { n: e.getAttribute('aria-label') || e.id, l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; })`);
            for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) assert.ok(t[i].r <= t[j].l + 1 || t[j].r <= t[i].l + 1 || t[i].b <= t[j].t + 1 || t[j].b <= t[i].t + 1, `${tag}: ${t[i].n} and ${t[j].n} overlap: ` + JSON.stringify([t[i], t[j]]));
            assert.ok(t.length >= 5 && t.every(x => x.r - x.l >= 44 && x.b - x.t >= 44) && t.every(x => x.r <= w && x.l >= 0), `${tag}: the nav's four and the + are 44 px or more and on the screen: ` + JSON.stringify(t));
            if (fs >= 24) { const bd = await ev(`(() => { const b = document.querySelector('.phone-nav-slot[data-phone-nav=nav-inbox] .phone-nav-badge'); if (!b || b.hidden || !b.getClientRects().length) return null; const r = b.getBoundingClientRect(), i = document.querySelector('.phone-nav-slot[data-phone-nav=nav-inbox] svg').getBoundingClientRect(); const ov = Math.max(0, Math.min(r.right, i.right) - Math.max(r.left, i.left)) * Math.max(0, Math.min(r.bottom, i.bottom) - Math.max(r.top, i.top)); return { w: Math.round(r.width), over: Math.round(ov / (i.width * i.height) * 100) }; })()`); if (bd) assert.ok(bd.over <= 35, `${tag}: the Inbox count badge does not cover the icon at large text: ` + JSON.stringify(bd)); }
            // Phone Inbox: navigate with visible menu buttons, preserving the current folder.
            await ev(`document.querySelector('.phone-nav-slot[data-phone-nav=nav-inbox]').click(); true`);
            await waitFor(`!!document.getElementById('group-table-title') && document.getElementById('group-table-title').getClientRects().length > 0`, `${tag}: the Inbox title`, 10000);
            assert.equal(await ev(`(document.querySelector('#group-table-view .view-list-nav')?.getClientRects().length || 0)`), 0, `${tag}: no phone Inbox strip`);
            await ev(`[...document.querySelectorAll('.phone-menu-btn')].find(e => e.getClientRects().length).click(); true`);
            await waitFor(`!!document.querySelector('#nav-more-menu:not([hidden]) .nav-drawer-folder[aria-current="true"]')`, `${tag}: current folder in menu`, 6000);
            const folders = await ev(`[...document.querySelectorAll('#nav-more-menu .nav-drawer-folder')].map(b => ({ name: b.querySelector('.nav-drawer-label').textContent, current: b.getAttribute('aria-current') === 'true', height: b.getBoundingClientRect().height }))`);
            assert.ok(['Needs you', 'Goals', 'Saved', 'Artifacts', 'Activity', 'All chats'].every(n => folders.some(f => f.name === n)) && folders.filter(f => f.current).length === 1 && folders.every(f => f.height >= 44), `${tag}: all folders reachable with one current item and 44 px targets: ${JSON.stringify(folders)}`);
            await ev(`[...document.querySelectorAll('#nav-more-menu .nav-drawer-folder')].find(b => b.querySelector('.nav-drawer-label').textContent === 'Goals').click(); true`);
            await waitFor(`document.getElementById('group-table-title')?.textContent === 'Goals'`, `${tag}: menu opens Goals`, 8000);
            await ev(`[...document.querySelectorAll('.phone-menu-btn')].find(e => e.getClientRects().length).click(); true`);
            await waitFor(`document.querySelector('#nav-more-menu:not([hidden]) .nav-drawer-folder[aria-current="true"] .nav-drawer-label')?.textContent === 'Goals'`, `${tag}: menu now marks Goals`, 6000);
            await ev(`document.body.click(); true`);
            // Automations: Jobs / Workflows
            await ev(`window.switchNavTab('automations'); true`);
            await waitFor(`[...document.querySelectorAll('#scheduler-view .view-list-item, #group-table-view .view-list-item')].some(b => b.getClientRects().length > 0 && /Jobs|Workflows/.test(b.textContent))`, `${tag}: Automations (its folder is the page, Jobs or Workflows, whichever was open last)`, 10000);
            assert.equal(await ev(`document.body.dataset.phoneType`), 'top-level', `${tag}: Automations is a top-level screen`);
            assert.equal(await lit(), 'nav-automations', `${tag}: the bar is on and Automations is the tab that is lit (#11535: Automations is one of the bar's four)`);
            const host = await ev(`[...document.querySelectorAll('#scheduler-view .view-list, #group-table-view .view-list')].find(v => v.getClientRects().length > 0 && /Jobs/.test(v.textContent)) ? ([...document.querySelectorAll('#scheduler-view .view-list, #group-table-view .view-list')].find(v => v.getClientRects().length > 0 && /Jobs/.test(v.textContent)).closest('#scheduler-view') ? '#scheduler-view .view-list' : '#group-table-view .view-list') : '#group-table-view .view-list'`);
            const s = await strip(host);
            assert.ok(s && s.shown && s.dir === 'row' && !s.select && s.n >= 2 && s.heights.every(h => h >= 44) && s.names.some(n => /Jobs/.test(n)) && s.names.some(n => /Workflows/.test(n)), `${tag}: Jobs and Workflows are tabs, not a select: ` + JSON.stringify(s));
            // the strip brings the open tab into view, hints that it scrolls, and every tab can be tapped (the Mobile Beta Tester: Workflows was off screen and a tap did nothing)
            const fit = await ev(`(() => { const nav = document.querySelector('${host} .view-list-nav'), nr = nav.getBoundingClientRect(), cur = nav.querySelector('.view-list-item[aria-current="true"]'), cr = cur.getBoundingClientRect(), cs = getComputedStyle(nav);
                return { scrolls: nav.scrollWidth > nav.clientWidth + 1, curIn: cr.left >= nr.left - 1 && cr.right <= nr.right + 1, fade: /gradient/.test(cs.maskImage || cs.webkitMaskImage || ''), n: nav.querySelectorAll('.view-list-item').length }; })()`);
            assert.ok(fit.curIn && (!fit.scrolls || fit.fade), `${tag}: the open tab is inside the strip, and a strip that scrolls has a fade at its edge: ` + JSON.stringify(fit));
            // sleep-ok: one frame in the page for the strip's instant scroll (a page evaluate; there is no completion event)
            const taps = await ev(`(async () => { const out = []; const nav = document.querySelector('${host} .view-list-nav'); nav.dispatchEvent(new Event('pointerdown')); for (const b of [...nav.querySelectorAll('.view-list-item')].filter(x => x.getClientRects().length)) { nav.scrollTo({ left: Math.max(0, b.offsetLeft - (nav.clientWidth - b.offsetWidth) / 2), behavior: 'instant' }); await new Promise(r => setTimeout(r, 50)); const r = b.getBoundingClientRect(), hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)); out.push(hit && (hit === b || b.contains(hit)) ? true : [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), hit ? hit.tagName + '.' + hit.className : 'none', Math.round(nav.scrollLeft)].join(',')); } return out; })()`);
            assert.ok(taps.length >= 2 && taps.every(x => x === true), `${tag}: every tab is on screen when scrolled to and takes the tap: ` + JSON.stringify(taps));
            // a counts badge is whole inside its tab (not clipped at 200% text)
            const clipped = await ev(`[...document.querySelectorAll('${host} .view-list-item')].filter(b => b.getClientRects().length).map(b => { const c = b.querySelector('.view-list-count'); if (!c) return false; const tr = b.getBoundingClientRect(), cr = c.getBoundingClientRect(); return cr.top < tr.top - 0.5 || cr.bottom > tr.bottom + 0.5; })`);
            assert.ok(clipped.every(x => !x), `${tag}: a tab's count is whole inside the tab: ` + JSON.stringify(clipped));
            // the + makes a job or a workflow; the toolbar's create buttons are not drawn on a phone
            const fab = await ev(`(() => { const f = window.__phoneCreate(), r = f.getBoundingClientRect(); return { shown: getComputedStyle(f).display !== 'none', w: Math.round(r.width), h: Math.round(r.height), kind: document.body.getAttribute('data-phone-fab'), toolbar: [...document.querySelectorAll('.automations-create')].some(e => e.getClientRects().length > 0) }; })()`);
            assert.ok(fab.shown && fab.w >= 44 && fab.h >= 44 && fab.kind === 'automations' && !fab.toolbar, `${tag}: Automations has the + and no inline create button: ` + JSON.stringify(fab));
            await ev(`window.__phoneCreate().click(); true`);
            await waitFor(`!document.getElementById('phone-fab-menu').hidden`, `${tag}: the + opens its menu`, 4000);
            const menu = await ev(`[...document.querySelectorAll('#phone-fab-menu [role=menuitem]')].map(b => b.textContent.trim())`);
            assert.ok(menu.includes('New job') && menu.includes('New workflow'), `${tag}: the + offers New job and New workflow: ` + JSON.stringify(menu));
            await ev(`document.body.click(); true`);
            await ev(`[...document.querySelectorAll('${host} .view-list-item')].find(b => /Workflows/.test(b.textContent)).click(); true`);
            await waitFor(`[...document.querySelectorAll('${host} .view-list-item')].find(b => /Workflows/.test(b.textContent))?.getAttribute('aria-current') === 'true'`, `${tag}: the Workflows tab is current`, 6000);
            await shot(`model-a-automations-${w}-${fs}-${theme}`);
            // the nav never covers the content: the page keeps room under it
            const room = await ev(`parseFloat(getComputedStyle(document.getElementById('scheduler-view')).paddingBottom) + parseFloat(getComputedStyle(document.getElementById('group-table-view')).paddingBottom)`);
            assert.ok(room >= 100, `${tag}: the Automations page keeps room under the nav (${room})`);
            // Approved proposal #4: wait for the lazy phone workspace chrome before measuring it.
            await ev(`window.selectLiveSession('Ada', 'claude', 'Ada-id', 'local'); true`);
            await waitFor(`document.body.classList.contains('live-session-active')`, `${tag}: the chat`, 8000);
            await waitFor(`!!document.getElementById('phone-agent-more-btn') && getComputedStyle(document.getElementById('phone-nav')).display === 'none'`, `${tag}: full-height phone workspace chrome`, 8000);
            assert.equal(await ev(`getComputedStyle(document.getElementById('phone-nav')).display`), 'none', `${tag}: approved proposal #4 gives chat the full-height workspace without global nav`);
        }
        console.log('PASS the phone model, slice A');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
