// Shared by page_controls_style_browser (the top-level pages) and page_controls_team_browser (a team's tabs and the menu itself), split so each stays well under the runner's 180 s.
// Task #24554 (the Operator on the style walk: "the specific things that are different but shouldn't be"): every top-level list page uses ONE filter control, the Needs you one (an outline
// "<Name>: <value>" menu button, toggles in the same outline make), and ONE page-title style (size, weight, x and y). Each screen keeps its own list layout. Analytics' Group by is a view switch, not
// a filter, and keeps its segments. Isolated runner server, a seeded test board, no agent launched; 1280 and 390, light and dark.
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('../agent_view_harness');
const { coralReady, framesJs } = require('./wait');
const { install: installTP, seed } = require('./team_page');
const { removeBoards } = require('./board_cleanup');
const { BASE } = require('../test_base');
const TEAM = `style-one-${Date.now() % 100000}`;
const PAGES = [['inbox-needs', '/inbox/needs'], ['inbox-artifacts', '/inbox/artifacts'], ['inbox-saved', '/inbox/saved'], ['inbox-goals', '/inbox/goals'], ['inbox-activity', '/inbox/activity'], ['inbox-chats', '/inbox/chats'], ['inbox-teams', '/inbox/teams'],
    ['automations-jobs', '/automations/jobs'], ['automations-workflows', '/automations/workflows'], ['skills', '/skills'], ['queue', '/queue'], ['queue-spread', '/queue?view=spread'], ['analytics', '/analytics'], ['docs', '/docs']];
const TEAM_TABS = ['goals', 'needs', 'agents', 'tasks', 'artifacts', 'board'];
module.exports.run = ({ pages: only, team: withTeam }) => (async () => { // only: the names of PAGES this part opens (each part keeps under the runner's 180 s); inbox-artifacts, the titles' reference, is always one
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], check = (ok, label, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(label); };
    const shot = async name => { if (!process.env.CORAL_SCREENSHOT_DIR) return; fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // The page's title and every filter control in its toolbar (the line or two above its list), as a person sees them.
    const look = () => ev(`(() => { const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 4;
        const main = [...document.querySelectorAll('main, #main-content, .main-content, [role=main]')].find(shown) || document.body;
        const h = [...main.querySelectorAll('#group-table-title, #skills-title, .queue-tab-title, #cost-view-title')].find(shown);
        const t = h && (() => { const r = h.getBoundingClientRect(), cs = getComputedStyle(h); return { text: h.textContent.trim().slice(0, 40), size: cs.fontSize, weight: cs.fontWeight, x: Math.round(r.left), y: Math.round(r.top) }; })();
        const bar = [...main.querySelectorAll('.list-bar-search-row, .page-header, .team-toolbar-row, .gt-toolbar')].filter(shown);
        const inBar = e => bar.some(b => b.contains(e));
        const kind = e => e.matches('.filter-menu, .filter-menu *') ? 'menu' : e.matches('.toolbar-toggle, .filter-toggle') ? 'toggle' : e.matches('.inbox-kind-control, .inbox-kind-control *') ? 'menu' : e.matches('select') ? 'select' : e.closest('.btn-seg, .eff-seg') ? 'segments' : e.closest('.team-tb-pills, .goals-chips, .gc-states') ? 'pills' : 'other';
        const ctl = [...main.querySelectorAll('select, .team-tb-pills, .goals-chips, .gc-states, .btn-seg, .eff-seg, [aria-pressed], .filter-menu > button, .inbox-kind-control > button, .task-more > button')].filter(e => shown(e) && inBar(e) && !e.closest('.list-bar-menu, dialog, .menu'))
            .map(e => ({ kind: kind(e), cls: String(e.className).slice(0, 60), text: e.textContent.trim().replace(/\\s+/g, ' ').slice(0, 40), border: getComputedStyle(e).borderTopStyle, bg: getComputedStyle(e).backgroundColor, radius: getComputedStyle(e).borderTopLeftRadius }));
        return { t, ctl }; })()`);
    const titles = {};
    const theme = async t => { await require('./theme').swapTheme(ev, t); await ev(`new Promise(r => setTimeout(() => r(true), 400))`); }; // the buttons' colour transition ends before the shot (a shot at once showed light pages with dark buttons)
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); if (withTeam) { await installTP(ev); await seed(ev, TEAM); }
        const pages = withTeam ? TEAM_TABS.map(t => [`team-${t}`, `/inbox/teams/${TEAM}/${t}`]) : PAGES.filter(([n]) => n === 'inbox-artifacts' || (only || []).includes(n));
        for (const [width, height] of [[1280, 800], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            for (const [name, url] of pages) {
                await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await coralReady(ev);
                if (name.startsWith('team-')) { await install(); await installTP(ev); await seed(ev, TEAM); }
                await waitFor(`[...document.querySelectorAll('.list-bar-search-row, .page-header, .team-toolbar-row, .cost-header, #queue-tab-body h2')].some(e => e.getClientRects().length)`, `${name}: its toolbar or title`, 15000).catch(() => console.log(`[INFO] ${name} ${width}: no toolbar after 15 s`)); // Analytics and Queue have a header, not a list bar (each such wait took the whole 15 s)
                await ev(framesJs(8));
                const m = await look(), tag = `${name} ${width}`;
                console.log(`[INFO] ${tag} ${JSON.stringify(m)}`);
                if (m.t && !name.startsWith('team-')) (titles[width] = titles[width] || []).push([name, m.t]); // a team page's header is the team's own (its name, health and tabs)
                if (name !== 'analytics') {
                    const odd = m.ctl.filter(c => c.kind === 'pills' || c.kind === 'select' || c.kind === 'segments');
                    check(odd.length === 0, `${tag}: its filters are the Needs you menu button and toggles, no pill strip, select or segments`, odd);
                }
                if (process.env.CORAL_SCREENSHOT_DIR) for (const t of ['light', 'dark']) { await theme(t); await shot(`page-controls-${name}-${width}-${t}`); } // the theme pair is for the pictures only (no check reads it; each page loads again): skipped without CORAL_SCREENSHOT_DIR (task #27570)
            }
        }
        // The menu itself: one press opens the choices with their counts, the one on is ticked, a pick filters the list and the button says it (team Goals, 1280 and 390).
        for (const [width, height] of withTeam ? [[1280, 800], [390, 844]] : []) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + `/inbox/teams/${TEAM}/goals` }); await Page.loadEventFired(); await coralReady(ev); await install(); await installTP(ev); await seed(ev, TEAM);
            await waitFor(`!!document.querySelector('#team-panel-goals .team-tb-filter > button')`, 'team Goals: the State menu', 15000).catch(() => {});
            await ev(framesJs(4));
            const before = await ev(`(() => { const b = document.querySelector('#team-panel-goals .team-tb-filter > button'); if (!b) return null; b.click(); return { label: b.getAttribute('aria-label'), popup: b.getAttribute('aria-haspopup') }; })()`);
            await ev(framesJs(4));
            const menu = await ev(`(() => { const m = document.querySelector('#team-panel-goals .team-tb-filter [role=menu]'); return m && { open: !m.hidden, items: [...m.querySelectorAll('[role=menuitemcheckbox]')].map(i => ({ text: i.textContent.replace(/\\s+/g, ' ').trim(), on: i.getAttribute('aria-checked') })) }; })()`);
            check(!!before && before.popup === 'menu' && /: Active$/.test(before.label) && !!menu && menu.open && menu.items.some(i => /^All/.test(i.text)) && menu.items.filter(i => i.on === 'true').length === 1 && menu.items.find(i => i.on === 'true').text.startsWith('Active'), `team Goals ${width}: the State menu opens with every state, Active ticked`, { before, menu });
            if (process.env.CORAL_SCREENSHOT_DIR) for (const t of ['light', 'dark']) { await theme(t); await shot(`page-controls-menu-open-${width}-${t}`); } // the theme pair is for the pictures only (no check reads it; each page loads again): skipped without CORAL_SCREENSHOT_DIR (task #27570)
            await ev(`[...document.querySelectorAll('#team-panel-goals .team-tb-filter [role=menuitemcheckbox]')].find(i => /^All/.test(i.textContent.trim()))?.click(); true`);
            await waitFor(`/: All$/.test(document.querySelector('#team-panel-goals .team-tb-filter > button')?.getAttribute('aria-label') || '')`, 'the button says All after the pick', 8000).catch(() => {});
            check(await ev(`/: All$/.test(document.querySelector('#team-panel-goals .team-tb-filter > button')?.getAttribute('aria-label') || '')`), `team Goals ${width}: picking All filters the list and the button says it`);
        }
        for (const [width, list] of Object.entries(titles)) {
            const ref = list.find(([n]) => n === 'inbox-artifacts')?.[1] || list[0][1]; // Needs you's title is its two tabs; the Inbox folders' title is the reference
            const same = t => t.size === ref.size && t.weight === ref.weight && (width === '390' || (Math.abs(t.x - ref.x) <= 1 && Math.abs(t.y - ref.y) <= 1)); // a phone's title is in the top bar; its size and weight still agree
            const off = list.filter(([, t]) => !same(t));
            check(off.length === 0, `${width}: every page title has the Inbox title's style and place (${ref.size} ${ref.weight} x${ref.x} y${ref.y})`, off);
            if (width === '1280' && !withTeam) check(['skills', 'queue', 'queue-spread', 'analytics', 'automations-jobs', 'docs'].filter(n => (only || []).includes(n)).every(n => list.some(([m]) => m === n)), '1280: the titles of the pages of this part were all measured', list.map(([n]) => n));
        }
    } finally {
        if (withTeam) await removeBoards(ev, [TEAM]).catch(() => {});
        await require('./theme').swapTheme(ev, 'dark').catch(() => {});
        await client.close();
    }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
