// Task #23139 (Fable's review of task #23131: the real cause of the Operator's "ver" at the right edge): on a Needs you file row, a version label follows the file's name and the team sits in the same place whether or not the row has goal or task numbers, at 1760, 1280 and 390 px (a row with numbers against one without). Drives Chrome over CDP through agent_view_harness.js.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const stamp = Date.now().toString(36), t1 = 'resource-queue-and-machines-working-group-' + stamp, t2 = 'windows-study-and-installer-handoff-team-' + stamp, t3 = 'rf3-' + stamp;
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const T = '#group-table-view';
    // On the ledger (#22094) a file row is an article.nl-row: the file's name is its title button, and who sent it is the row library's avatar at its right (.ir-agent, titled with the name and labelled "Open <name>"; task #22474)
    const rowsOf = () => ev(`[...document.querySelectorAll('${T} .nl-row.nl-file')].map(r => { const who = [...r.querySelectorAll('.ir-agent')].filter(e => e.getBoundingClientRect().width > 0); return { text: r.textContent.replace(/\\s+/g, ' ').trim(), sub: who.map(e => e.title).join('|'), label: who.map(e => e.getAttribute('aria-label') || '').join('|'), visible: who.length === 1 }; })`);
    const expand = () => ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); // files with no goal sit in the closed 'Not tied to a goal' group until a question is waiting
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1760, 900, false], [1280, 800, false], [390, 800, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            for (const t of [t1, t2, t3]) await ev(`fetch('/api/board/${t}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Review Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0'), made = n => new Date(Date.now() - n * 3600000).toISOString();
                const item = (n, name, extra) => ({ id: hex(n), name, media_type: 'text/html', size: 30, created_at: made(n), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(n), ...extra });
                const names = ['resource-queue-blog.html','automatic-test-runs.md','windows-study-page-text.md','pricing-page-copy.html','release-notes-draft.md','pricing-page-copy-two.html','onboarding-script.md'];
                const mk = (tm, k) => Array.from({ length: k }, (_, i) => item(i + 1 + (tm === '${t1}' ? 0 : tm === '${t2}' ? 20 : 40), names[(i + (tm === '${t1}' ? 0 : 3)) % names.length], { version: 1 + (i % 4), task_id: i % 2 ? 100 + i : undefined, task_title: i % 2 ? 'A task with a rather long title that keeps going for the question line ' + i : undefined, session_id: 'w' + i, produced_by: 'Frontend Developer With A Very Long Display Name', review_question: i % 3 !== 2 ? 'Resource queue blog: approve this account of how we use our machines, and should the queue stay on for the whole team? ' + i : undefined }));
                const items = { '${t1}': mk('${t1}', 5), '${t2}': mk('${t2}', 4), 'rf3-${stamp}': mk('${stamp}', 4) };
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, items) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), m = u.pathname.match(/^\\/api\\/board\\/([^/]+)\\/artifacts$/);
                    if (m && items[m[1]]) return json({ project: m[1], artifacts: !u.searchParams.has('tag') || u.searchParams.get('tag') === 'for review' ? items[m[1]] : [], has_more: false });
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row.nl-file').length >= 8 || [...document.querySelectorAll('${T} .nl-row')].length >= 8`, at + 'the rows', 15000); await expand();
            await ev(`document.documentElement.setAttribute('data-theme','dark'); true`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row.nl-file .ir-ver')].filter(v => v.getClientRects().length).length >= 8`, at + 'the version labels', 15000);
            const o = await ev(`(() => { const R = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; }; const rows = [...document.querySelectorAll('${T} .nl-row.nl-file')].filter(r => r.getClientRects().length && r.querySelector('.ir-ver')); return rows.map(r => { const nm = r.querySelector('.ir-title > .ir-name'), v = r.querySelector('.ir-ver'), tm = [...r.querySelectorAll('.ir-team')].find(e => e.getClientRects().length), ti = r.querySelector('.ir-title'); return { refs: r.classList.contains('ir-has-refs'), gap: (() => { const g = document.createRange(); g.selectNodeContents(nm); return Math.round(v.getBoundingClientRect().left - g.getBoundingClientRect().right); })(), teamLine: tm ? (tm.getBoundingClientRect().top >= ti.getBoundingClientRect().bottom - 2 ? 'below the title' : 'in the title') : 'none', inSide: tm ? !!tm.closest('.ir-side') : null, teamR: tm ? Math.round(tm.getBoundingClientRect().right) : null }; }); })()`);
            check(o.some(x => x.refs) && o.some(x => !x.refs), at + 'the fixture has rows with and without numbers: ' + JSON.stringify(o));
            check(o.every(x => x.gap <= 12), at + 'the version follows the name on every row (gap in px): ' + JSON.stringify(o.map(x => [x.refs, x.gap])));
            if (w >= 768) check(new Set(o.map(x => x.teamR)).size === 1, at + 'the team ends at the same x on every row (right of the title, before the avatar): ' + JSON.stringify(o.map(x => [x.refs, x.teamR])));
            if (w < 768) check(new Set(o.map(x => x.teamLine + '/' + x.inSide)).size === 1, at + 'the team is on the same line on every row: ' + JSON.stringify(o.map(x => [x.refs, x.teamLine, x.inSide])));
            await shot('rows-' + w);
        }
    } finally { await removeBoards(ev, [t1, t2, t3]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('needs_version_follows_name_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
