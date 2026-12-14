// Mobile Beta Tester's v2.1.46 follow-ups (task #26473, from task #26450): on a phone (390 px, touch) the controls the walk found small are 44 px targets (a box or a transparent ::after of 44 px: helpers/touch_area.js), and at 200% text (the root
// font at 32 px, and body.large-text which the app sets from that font on each view switch: view_switch.js) the Needs you row, the team tabs and the bottom bar keep every piece apart and whole. Real isolated dev server; the Needs you rows are stubbed as in needs_phone_row_browser.test.js.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const shotOf = require('./helpers/browser_shot');
const { install: installTP, seed, agentsUp, openTeam } = require('./helpers/team_page');

// the controls under `root` that a finger cannot hit at 44 x 44 px
const SMALL = root => `(() => { const vis = e => { if (!e.getClientRects().length) return false; for (let p = e; p; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.visibility === 'hidden' || cs.display === 'none' || p.hidden || p.inert) return false; } return true; };
    const d = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\\s+/).join('.') : '') + ' "' + (e.getAttribute('aria-label') || e.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 24) + '"';
    const out = []; for (const e of document.querySelectorAll(${JSON.stringify(root)} + ' button, ' + ${JSON.stringify(root)} + ' a[href], ' + ${JSON.stringify(root)} + ' [role=tab], ' + ${JSON.stringify(root)} + ' select, ' + ${JSON.stringify(root)} + ' input:not([type=hidden])')) {
        if (!vis(e) || e.disabled || e.closest('.sr-only')) continue; let a = (${TOUCH_AREA})(e); if (e.tagName === 'INPUT' && /checkbox|radio/.test(e.type)) { const l = e.closest('label') || (e.labels && e.labels[0]); if (l) { const b = l.getBoundingClientRect(); if (b.width * b.height > a.w * a.h) a = { w: b.width, h: b.height }; } } /* a checkbox is its label, as in the census */ if (a.w < 43.5 || a.h < 43.5) out.push(d(e) + ' ' + Math.round(a.w) + 'x' + Math.round(a.h)); } return out; })()`;
// pieces of one row whose words run through each other (a text's line boxes, not the boxes of a full-width button)
const CLASH = root => `(() => { const vis = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const out = [], d = e => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\\s+/)[0] : '') + ' "' + (e.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 16) + '"';
    const lines = e => { const r = document.createRange(); r.selectNodeContents(e); return [...r.getClientRects()].filter(b => b.width > 1 && b.height > 1); };
    for (const row of document.querySelectorAll(${JSON.stringify(root)})) { const leaves = [...row.querySelectorAll('button, a[href], [role=tab], time, .chip, .tab-count')].filter(e => vis(e) && !e.querySelector('button, a[href], .chip') && (e.textContent || '').trim());
        for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) { if (leaves[i].contains(leaves[j]) || leaves[j].contains(leaves[i])) continue; const A = lines(leaves[i]), B = lines(leaves[j]);
            if (A.some(a => B.some(b => a.left < b.right - 2 && b.left < a.right - 2 && a.top < b.bottom - 2 && b.top < a.bottom - 2))) out.push(d(leaves[i]) + ' over ' + d(leaves[j])); } } return out; })()`;
const CUT = `(() => [...document.querySelectorAll('.phone-nav-label')].filter(e => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()))()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], T = '#group-table-view .needs-ledger', team = 'npf-' + Date.now().toString(36);
    const check = require('./helpers/browser_check')(failures), shot = shotOf(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const phone = async (w, big) => { await ev(`document.documentElement.style.fontSize = ${JSON.stringify(big ? '32px' : '')}; document.body.classList.toggle('large-text', ${!!big}); true`); await Emulation.setDeviceMetricsOverride({ width: w, height: big ? 1900 : 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true }); await ev(framesJs(2)); };
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'W', job_title: 'Writer' }) }).then(r => r.status)`);
        await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0'), made = n => new Date(Date.now() - n * 3600000).toISOString();
                const item = (n, name, extra) => ({ id: hex(n), name, media_type: 'text/html', size: 30, created_at: made(n), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(n), ...extra });
                const items = { '${team}': [item(1, 'Plan 1 - review the release notes for the tag run.html', { session_id: 'w-a', produced_by: 'Lead Developer of the platform team with a very long title' }), item(2, 'Plan 2 - review the release notes for the tag run.html', { session_id: 'w-b', produced_by: 'DevOps Engineer' })] };
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, items) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), m = u.pathname.match(/^\\/api\\/board\\/([^/]+)\\/artifacts$/);
                    if (m && items[m[1]]) return json({ project: m[1], artifacts: !u.searchParams.has('tag') || u.searchParams.get('tag') === 'for review' ? items[m[1]] : [], has_more: false });
                    if (u.pathname === '/api/proposals') return json({ proposals: [{ id: 11, board_id: '${team}', kind: 'task', title: 'Fix the login page on Safari', proposer: 'Backend Dev of the platform team', state: 'pending', created_at: new Date(Date.now() - 5400000).toISOString(), payload: { title: 'Fix the login page on Safari', body: 'It fails on Safari.' } }] });
                    if (u.pathname === '/api/operator-asks') return json([{ board: '${team}', board_label: 'Acme web', kind: 'ask', id: 41, asker: 'Lead Developer', text: '@Operator Ship batch-120 tonight, or wait for the phone check on the new release candidate?', at: new Date(Date.now() - 7 * 60000).toISOString() }]);
                    return original(url, opts); };
                return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`['Plan 1', 'Plan 2', 'batch-120', 'Fix the login'].every(n => [...document.querySelectorAll('${T} .nl-row')].some(r => r.textContent.includes(n)))`, 'the four rows', 15000);
        await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded=false]').forEach(b => b.click()); true`); await ev(framesJs(2));
        // 1. Needs you at 390: Answer, Review, More, the filter pills and the header controls are 44 px targets
        await phone(390, false);
        check((await ev(SMALL('#group-table-view'))).length === 0, '390 px Needs you: small targets: ' + JSON.stringify(await ev(SMALL('#group-table-view'))));
        // 2. At 200% text on 360 px nothing in a row runs through another, and the bottom bar words are whole
        await phone(360, true); await shot('needs-360-200');
        check((await ev(CLASH(T + ' .nl-row'))).length === 0, '360 px 200% Needs you: overlaps: ' + JSON.stringify(await ev(CLASH(T + ' .nl-row'))));
        check((await ev(CUT)).length === 0, '360 px 200% bottom bar: cut labels: ' + JSON.stringify(await ev(CUT)));
        await waitFor(`!document.querySelector('.phone-nav').getAnimations({ subtree: true }).length`, 'the bar slots\' size transition (base.css: a button eases all) has ended', 5000);
        const small = await ev(`[...document.querySelectorAll('.phone-nav-label')].filter(e => e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < 1.6 * 11).map(e => e.textContent.trim() + ' ' + getComputedStyle(e).fontSize)`);
        check(small.length === 0, '360 px 200% bottom bar: words that did not grow 1.6x from 11 px, the text200 suites\' rule (task #26531: .66em grew 1.32x): ' + JSON.stringify(small));
        await phone(390, false);
        // 3. The team page: its tabs are 44 px targets, and at 200% text they do not run through each other
        await installTP(ev); await seed(ev, team + 't'); await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
        await agentsUp(ev); await openTeam(ev, waitFor, team + 't').catch(() => {});
        await waitFor(`!!document.querySelector('[role=tablist] [role=tab]')`, 'the team tabs', 10000);
        check((await ev(SMALL('[role=tablist]'))).length === 0, '390 px team tabs: small targets: ' + JSON.stringify(await ev(SMALL('[role=tablist]'))));
        await phone(360, true); await shot('team-360-200');
        check((await ev(CLASH('[role=tablist]'))).length === 0, '360 px 200% team tabs: overlaps: ' + JSON.stringify(await ev(CLASH('[role=tablist]'))));
        check((await ev(CUT)).length === 0, '360 px 200% team page bottom bar: cut labels: ' + JSON.stringify(await ev(CUT)));
        await phone(390, false);
        // 4. Settings: every section's switches, Reset links and checkboxes are 44 px targets
        for (const sec of ['general', 'notifications', 'glossary', 'agents', 'providers', 'chief', 'updates', 'cleanup', 'files', 'security', 'network']) {
            await ev(`(async () => { await window.showSettingsModal(${JSON.stringify(sec)}); return true; })()`); await ev(framesJs(3));
            const small = await ev(SMALL('#settings-modal'));
            check(small.length === 0, `390 px Settings, ${sec}: small targets: ` + JSON.stringify(small));
            await ev(`(() => { const m = document.getElementById('settings-modal'); if (m) { const c = m.querySelector('.modal-close, [data-dialog-close], .settings-close, button[aria-label=Close]'); if (c) c.click(); else m.style.display = 'none'; } return true; })()`);
        }
    } finally { await ev(`fetch('/api/board/${team}', { method: 'DELETE' }).then(r => r.status)`).catch(() => {}); await ev(`fetch('/api/board/${team}t', { method: 'DELETE' }).then(r => r.status)`).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS phone follow-ups: 44 px targets at 390 and no overlaps or cut words at 200% text');
})().catch(e => { console.error(e); process.exit(1); });
