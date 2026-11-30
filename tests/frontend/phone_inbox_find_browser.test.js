// Task #22717 (UI/UX's task #22716): at 390 an Inbox page (Needs you, Activity, Saved, Goals, Artifacts) has no full-width search pill under its title (mock v4 has none).
// One magnifier button at the right of the phone header, beside the profile icon (a 44 px target), opens the same search field: what is typed goes to the page's own
// search, so the list still filters. Escape or leaving the field closes it, and its words stay. Dark and light.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const PAGES = [['needs', 'Needs you'], ['activity', 'Activity'], ['saved', 'Saved'], ['goals', 'Goals'], ['artifacts', 'Artifacts']];
const STUB = `(() => { const real = window.fetch, at = m => new Date(Date.now() - m * 60000).toISOString();
    const A = [['checkout-mock-v3.html', 'text/html', 'harbor-web'], ['sync-conflict-diagram.png', 'image/png', 'lantern-app'], ['empty-cart-copy.md', 'text/markdown', 'harbor-web']].map(([name, media_type, team], i) => ({ id: String(i + 1).padStart(64, '0'), name, media_type, size: 4096 * (i + 1), created_at: at((i + 1) * 20), task_id: i + 1, task_title: 'Task ' + (i + 1), source: 'task', uri: 'coral://artifacts/' + String(i + 1).padStart(64, '0'), available: true, inline: false, reference_count: 1, board_id: team, team, uploader: 'UI Designer' }));
    const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin), p = url.pathname;
        if (p === '/api/team-artifacts') { const q = (url.searchParams.get('q') || url.searchParams.get('search') || '').toLowerCase(); const rows = q ? A.filter(a => a.name.toLowerCase().includes(q)) : A; return json({ artifacts: rows, limit: 100, offset: 0, has_more: false, truncated: false, total: rows.length, all: 3, teams: [] }); }
        if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
        return real(u, o); };
    return true; })()`;
// Needs you with files waiting for review: the page draws its ledger, which lays out the phone header its own way (needs_ledger.css)
const REVIEW_ROWS = `(() => { const real = window.fetch, rows = { 'harbor-web': [1, 2].map(n => ({ id: String(n).padStart(64, '0'), name: 'Review ' + n + '.md', uri: 'coral://artifacts/' + String(n).padStart(64, '0'), produced_by: 'UI Designer', session_id: 's-' + n, created_at: new Date(Date.now() - n * 60000).toISOString(), media_type: 'text/markdown', available: true, tags: ['for review'], series_id: 'series-' + n, version: 1 })) };
    window.fetch = (u, o = {}) => { const url = new URL(String(u), location.href); if (url.pathname === '/api/team-artifacts') return Promise.resolve(Response.json(window.__reviewFixturePage(url, location.href, rows))); if (url.pathname === '/api/board/harbor-web/artifacts') return Promise.resolve(Response.json({ artifacts: rows['harbor-web'], has_more: false })); return real(u, o); };
    return true; })()`;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        for (const [theme, ledger] of [['dark', false], ['light', false], ['dark', true]]) {
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); ${ledger ? REVIEW_ROWS : STUB}`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            for (const [name, title] of ledger ? [PAGES[0]] : PAGES) {
                const at = `390 ${theme} ${title}${ledger ? ' (two files for review)' : ''}: `;
                await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab(${JSON.stringify(name)})).then(() => true)`);
                if (!ledger) await waitFor(`(() => { const h = document.querySelector('#top-phone-bar .phone-bar-title-text'); return !!h && h.textContent.trim() === ${JSON.stringify(title)}; })()`, at + 'the page is open', 8000);
                await waitFor(`!!document.querySelector('#group-table-view .list-bar-search, #inbox-search')`, at + 'its search box is drawn', 8000);
                if (ledger) await waitFor(`!!document.querySelector('.needs-ledger')`, at + 'the ledger is drawn', 8000);
                await waitFor(`!!document.querySelector('.phone-bar-find')?.getClientRects().length`, at + 'the magnifier is drawn', 8000);
                const tag = `${name}-${theme}${ledger ? '-ledger' : ''}`;
                await shot(`phone-inbox-find-${tag}`);
                const seen = `const seen = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden';`;
                const m = await ev(`(() => { ${seen} const bar = document.getElementById('top-phone-bar'), pill = bar.querySelector('.phone-bar-search'), find = bar.querySelector('.phone-bar-find'), acct = bar.querySelector('.phone-account-btn'), r = e => e ? e.getBoundingClientRect().toJSON() : null;
                    return { pill: seen(pill), find: seen(find) ? r(find) : null, acct: seen(acct) ? r(acct) : null, label: find && find.getAttribute('aria-label'), expanded: find && find.getAttribute('aria-expanded'), title: r(bar.querySelector('.phone-bar-title')) }; })()`);
                if (m.pill) problems.push(at + 'a search pill is drawn under the title');
                if (!m.find) { problems.push(at + 'no magnifier button in the header ' + JSON.stringify(m)); continue; }
                if (!(m.find.width >= 44 && m.find.height >= 44)) problems.push(at + 'the magnifier is under 44 px ' + JSON.stringify(m.find));
                if (m.acct && !(m.find.right <= m.acct.left + 1 && Math.abs((m.find.top + m.find.bottom) / 2 - (m.acct.top + m.acct.bottom) / 2) <= 2)) problems.push(at + 'the magnifier is not just left of the profile icon ' + JSON.stringify([m.find, m.acct]));
                if (m.find.right > 390 - 4) problems.push(at + 'the magnifier is not inside the header ' + JSON.stringify(m.find));
                if (!/^Search/.test(m.label || '') || m.expanded !== 'false') problems.push(at + 'the magnifier is named and closed ' + JSON.stringify([m.label, m.expanded]));
                // a tap opens the field with the focus in it; typing goes to the page's own search
                await ev(`document.querySelector('#top-phone-bar .phone-bar-find').click(); true`);
                const o = await ev(`(() => { ${seen} const bar = document.getElementById('top-phone-bar'), input = bar.querySelector('.phone-bar-search'); return { open: seen(input), focused: document.activeElement === input, expanded: bar.querySelector('.phone-bar-find').getAttribute('aria-expanded'), wide: input ? input.getBoundingClientRect().width : 0, overflow: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                if (!o.open || !o.focused || o.expanded !== 'true' || o.wide < 160 || o.overflow) problems.push(at + 'a tap opens the field, focused and wide enough ' + JSON.stringify(o));
                const word = name === 'artifacts' ? 'conflict' : 'zz-nothing';
                await ev(`(() => { const i = document.querySelector('#top-phone-bar .phone-bar-search'); i.value = ${JSON.stringify(word)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                const routed = await ev(`(() => { const own = [...document.querySelectorAll('#group-table-view .list-bar-search, #inbox-search')].find(e => e.value); return own ? own.value : ''; })()`);
                if (routed !== word) problems.push(at + 'the words reach the page\'s own search ' + JSON.stringify(routed));
                if (ledger) { try { await waitFor(`!document.getElementById('group-table-view').innerText.includes('Review 1.md')`, at + 'the ledger filters its rows out', 6000); } catch (e) { problems.push(at + 'the ledger does not filter: ' + e.message); } }
                if (name === 'artifacts') {
                    try { await waitFor(`(() => { const t = document.getElementById('group-table-view').innerText; return t.includes('sync-conflict-diagram.png') && !t.includes('checkout-mock-v3.html') && !t.includes('empty-cart-copy.md'); })()`, at + 'the list filters to the one match', 6000); } catch (e) { problems.push(at + 'the list does not filter: ' + e.message); }
                }
                await shot(`phone-inbox-find-${tag}-open`);
                // Escape closes it, the focus goes back to the magnifier, and the words stay
                await ev(`document.querySelector('#top-phone-bar .phone-bar-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
                const c = await ev(`(() => { ${seen} const bar = document.getElementById('top-phone-bar'), find = bar.querySelector('.phone-bar-find'); return { open: seen(bar.querySelector('.phone-bar-search')), back: document.activeElement === find, expanded: find.getAttribute('aria-expanded'), kept: [...document.querySelectorAll('#group-table-view .list-bar-search, #inbox-search')].some(e => e.value === ${JSON.stringify(word)}) }; })()`);
                if (c.open || !c.back || c.expanded !== 'false' || !c.kept) problems.push(at + 'Escape closes the field, focus back on the magnifier, words kept ' + JSON.stringify(c));
                // leaving the field closes it too
                await ev(`document.querySelector('#top-phone-bar .phone-bar-find').click(); true`);
                await ev(`document.querySelector('#top-phone-bar .phone-bar-search').blur(); true`);
                const b = await ev(`(() => { ${seen} return seen(document.querySelector('#top-phone-bar .phone-bar-search')); })()`);
                if (b) problems.push(at + 'leaving the field does not close it');
                await ev(`(() => { const i = document.querySelector('#top-phone-bar .phone-bar-search'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); // clear for the next page
            }
        }
        assert.deepEqual(problems, [], 'phone Inbox search:\n  ' + problems.join('\n  '));
        console.log('PASS phone inbox find: no pill on Needs you, Activity, Saved, Goals, Artifacts at 390; a 44 px magnifier beside the profile icon opens the field, filters, closes on Escape or blur');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
