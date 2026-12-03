// Task #23203 adds the task row over its items (.nl-task, Show tasks On): it is organization too, so its title is muted like a goal head's. Task #23171 (the Operator: mute the group titles so the items stand out): in Needs you a goal (or not-tied) group head's title and count are the muted secondary colour, not bold, no underline at rest, contrast 4.5:1, 1280 and 390, light and dark, while a file row's title stays strong. Drives Chrome over CDP through agent_view_harness.js.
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
    const expand = () => ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); // files under a closed goal head; a file with no goal is its own row (task #23894)
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, theme] of [[1280, 800, false, 'light'], [1280, 800, false, 'dark'], [390, 800, true, 'light'], [390, 800, true, 'dark']]) {
            const at = `${w} px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            for (const t of [t1, t2, t3]) await ev(`fetch('/api/board/${t}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Review Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0'), made = n => new Date(Date.now() - n * 3600000).toISOString();
                const item = (n, name, extra) => ({ id: hex(n), name, media_type: 'text/html', size: 30, created_at: made(n), source: 'upload', available: true, tags: ['for review', 'internal'], uri: 'coral://artifacts/' + hex(n), ...extra });
                const names = ['resource-queue-blog.html','automatic-test-runs.md','windows-study-page-text.md','pricing-page-copy.html','release-notes-draft.md','pricing-page-copy-two.html','onboarding-script.md'];
                const mk = (tm, k) => Array.from({ length: k }, (_, i) => item(i + 1 + (tm === '${t1}' ? 0 : tm === '${t2}' ? 20 : 40), names[(i + (tm === '${t1}' ? 0 : 3)) % names.length], { version: 1 + (i % 4), goal_id: i % 3 ? 334 : undefined, goal_title: i % 3 ? 'First social drafts: X, LinkedIn, Bluesky and Hacker News' : undefined, task_id: i % 2 ? 100 + i : undefined, task_title: i % 2 ? 'A task with a rather long title that keeps going for the question line ' + i : undefined, session_id: 'w' + i, produced_by: 'Frontend Developer With A Very Long Display Name', review_question: i % 3 !== 2 ? 'Resource queue blog: approve this account of how we use our machines, and should the queue stay on for the whole team? ' + i : undefined }));
                const items = { '${t1}': mk('${t1}', 5), '${t2}': mk('${t2}', 4), 'rf3-${stamp}': mk('${stamp}', 4) };
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, items) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin), m = u.pathname.match(/^\\/api\\/board\\/([^/]+)\\/artifacts$/);
                    if (m && items[m[1]]) return json({ project: m[1], artifacts: !u.searchParams.has('tag') || u.searchParams.get('tag') === 'for review' ? items[m[1]] : [], has_more: false });
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row.nl-file').length >= 8 || [...document.querySelectorAll('${T} .nl-row')].length >= 8`, at + 'the rows', 15000); await expand();
            await ev(`document.documentElement.setAttribute('data-theme','${theme}'); true`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-row.nl-file .ir-ver')].filter(v => v.getClientRects().length).length >= 8`, at + 'the version labels', 15000);
            await waitFor(`(() => { const p = document.createElement('span'); document.body.append(p); const col = v => { p.style.color = 'var(' + v + ')'; return getComputedStyle(p).color; }; const pri = col('--text-primary'), sec = col('--text-secondary'); p.remove(); const row = [...document.querySelectorAll('${T} .nl-row.nl-file .ir-name')].find(e => e.getClientRects().length), ctx = document.querySelector('${T} .nl-group-head .ir-context'); return !!row && !!ctx && getComputedStyle(row).color === pri && getComputedStyle(ctx).color === sec; })()`, at + 'the ${theme} colours have settled (no theme transition running)', 10000);
            const o = await ev(`(() => { const probe = document.createElement('span'); probe.style.color = 'var(--text-secondary)'; document.body.append(probe); const sec = getComputedStyle(probe).color; probe.remove();
                const lum = c => { const k = c.startsWith('color(') ? 255 : 1; const [r, g, b] = c.match(/[\\d.]+/g).slice(0, 3).map(Number).map(v => v * k).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
                const bgOf = e => { for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; const m = c.match(/[\\d.]+/g); if (m && (m.length < 4 || Number(m[3]) > 0.9)) return c; } return 'rgb(255, 255, 255)'; };
                const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
                const heads = [...document.querySelectorAll('${T} .nl-group-head')].filter(e => e.getClientRects().length), row = [...document.querySelectorAll('${T} .nl-row.nl-file')].find(e => e.getClientRects().length), rn = row.querySelector('.ir-name');
                const tasks = [...document.querySelectorAll('${T} .nl-task')].filter(e => e.getClientRects().length); return { sec, n: heads.length, tasks: tasks.map(t => { const n = t.querySelector('.ir-title > .ir-name'), c = t.querySelector('.ir-context strong, .ir-context'); return { name: [getComputedStyle(n).color, Number(getComputedStyle(n).fontWeight), getComputedStyle(n).textDecorationLine], ratio: Math.round(ratio(getComputedStyle(n).color, bgOf(t)) * 10) / 10, count: c ? [getComputedStyle(c).color, Number(getComputedStyle(c).fontWeight)] : null }; }), rowName: [getComputedStyle(rn).color, getComputedStyle(rn).fontWeight], heads: heads.map(h => { const n = h.querySelector('.ir-title > .ir-name'), c = h.querySelector('.ir-context strong, .ir-context'); return { goal: h.classList.contains('nl-goal'), name: [getComputedStyle(n).color, Number(getComputedStyle(n).fontWeight), getComputedStyle(n).textDecorationLine], bg: bgOf(h), ratio: Math.round(ratio(getComputedStyle(n).color, bgOf(h)) * 10) / 10, count: [getComputedStyle(c).color, Number(getComputedStyle(c).fontWeight)] }; }) };
            })()`);
            check(o.n >= 2 && o.heads.every(x => x.goal), at + 'the fixture has goal heads (a file with no goal is its own row, no not-tied head, task #23894): ' + JSON.stringify(o.heads));
            check(o.heads.every(x => x.name[0] === o.sec && x.name[1] <= 500 && x.name[0] !== o.rowName[0]), at + 'a group head title is the muted secondary colour, lighter than a row title (secondary ' + o.sec + ', row ' + JSON.stringify(o.rowName) + '): ' + JSON.stringify(o.heads.map(x => x.name)));
            check(o.heads.every(x => x.name[2] === 'none' && x.ratio >= 4.5), at + 'no underline at rest, contrast >= 4.5: ' + JSON.stringify(o.heads.map(x => [x.name[2], x.ratio, x.bg])));
            check(o.heads.every(x => x.count[0] === o.sec && x.count[1] <= 500), at + 'the count line is muted too: ' + JSON.stringify(o.heads.map(x => x.count)));
            check(o.tasks.length >= 1 && o.tasks.every(x => x.name[0] === o.sec && x.name[1] <= 500 && x.name[2] === 'none' && x.ratio >= 4.5 && (!x.count || (x.count[0] === o.sec && x.count[1] <= 500))), at + 'a task row over its items is muted like a group head (secondary, regular weight, no underline, contrast >= 4.5): ' + JSON.stringify(o.tasks));
            check(o.rowName[1] >= 500, at + 'an item row title stays strong: ' + JSON.stringify(o.rowName));
        }
    } finally { await removeBoards(ev, [t1, t2, t3]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('needs_group_head_muted_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
