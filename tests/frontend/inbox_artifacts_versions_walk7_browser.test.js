// Walk 7 (task #23420, S8): a document the team uploaded twice is two rows, and the older one says "Superseded by v2" (never "New comments", never nothing); and the walk's real pair, the Writer's FAQ.md and the Editor's approved FAQ.md (two files, one name), says which is the approved copy. 1280 and 390, light and dark.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const W = require('./helpers/wait');

const WORLD = `(() => {
    const real = window.fetch;
    const at = m => new Date(Date.now() - m * 60000).toISOString();
    const mk = (n, name, version, extra) => ({ id: String(n).padStart(64, '0'), name, media_type: 'text/markdown', size: 4096, created_at: at(n * 10), task_id: n, task_title: 'Task ' + n, goal_id: 1, goal_title: 'Write the chapters', source: 'task', uri: 'coral://artifacts/' + String(n).padStart(64, '0'),
        available: true, inline: false, reference_count: 1, board_id: 'docs7', team: 'docs7', uploader: 'Writer', file_id: 'f' + name.length + name.charCodeAt(0) + '0'.repeat(28), version, versions: 2, ...extra });
    const A = [mk(5, 'FAQ.md', 1, { uploader: 'Editor', tags: ['approved'], file_id: 'e'.repeat(32), versions: 1 }), mk(6, 'FAQ.md', 1, { uploader: 'Writer', file_id: 'd'.repeat(32), versions: 1 }), mk(1, 'chapter-one.md', 2, {}), mk(2, 'chapter-one.md', 1, { new_comments: 2 }), mk(3, 'chapter-two.md', 2, {}), mk(4, 'chapter-two.md', 1, {})];
    const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => {
        const p = new URL(String(u), location.origin).pathname;
        if (p === '/api/team-artifacts') return json({ artifacts: A, limit: 100, offset: 0, has_more: false, truncated: false, total: 6, all: 6, teams: [{ board_id: 'docs7', team: 'docs7', all: 6 }] });
        if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
        return real(u, o);
    };
    return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle } = W.bind(ev), coralReady = W.coralReady;
    const problems = [];
    const check = (ok, what, detail) => { if (!ok) problems.push(what + (detail === undefined ? '' : ' ' + detail)); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, theme] of [['1280 dark', 1280, 800, false, 'dark'], ['1280 light', 1280, 800, false, 'light'], ['390 dark', 390, 844, true, 'dark'], ['390 light', 390, 844, true, 'light']]) {
            const at = label + ': ';
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); localStorage.removeItem('coral-team-artifacts-filters:@inbox'); localStorage.removeItem('coral-artifact-table-sort'); document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`);
            await ev(WORLD);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('artifacts')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length === 6`, `${at}six rows`, 10000);
            await settle(300);
            const rows = await ev(`(() => [...document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]')].filter(r => r.getClientRects().length).map(r => r.textContent.replace(/\\s+/g, ' ')))()`);
            const old = rows.filter(r => /chapter-(one|two)\.md/.test(r) && /Superseded by v2/.test(r)), news = rows.filter(r => /New comments/.test(r));
            check(old.length === 2, `${at}both older versions say Superseded by v2`, JSON.stringify(rows));
            check(news.length === 0, `${at}an older version that has comments still says it is superseded, not New comments`, JSON.stringify(news));
            check(rows.filter(r => /Superseded/.test(r)).length === 2, `${at}the newest version of each file wears no superseded label`, JSON.stringify(rows));
            const faq = rows.filter(r => /^FAQ\.md/.test(r));
            check(faq.length === 2 && faq.filter(r => /Not approved/.test(r)).length === 1 && faq.filter(r => !/Not approved/.test(r) && /✓ Approved/.test(r)).length === 1, `${at}of the walk's two FAQ.md files the Writer's says Not approved and the Editor's (the Approved one) says nothing`, JSON.stringify(faq));
            const names = await ev(`(() => [...document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]')].filter(r => /^FAQ/.test(r.textContent.trim())).map(r => { const t = r.querySelector('.ir-name'); return t ? Math.round(t.getBoundingClientRect().width) : 0; }))()`);
            check(names.length === 2 && names.every(w => w >= 40), `${at}the FAQ.md name keeps room beside the badge (not cut to nothing)`, JSON.stringify(names));
            // task #23504: a superseded row keeps its whole file name beside the badge, and the badge reads whole (neither is cut)
            const cut = await ev(`(() => [...document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]')].filter(r => r.querySelector('.ir-badge') && /Superseded/.test(r.textContent)).map(r => { const t = r.querySelector('.ir-name'), b = r.querySelector('.ir-badge'); return { name: t.textContent.trim(), nameCut: t.scrollWidth > t.clientWidth + 1, badgeCut: b.scrollWidth > b.clientWidth + 1, tw: Math.round(t.getBoundingClientRect().width) }; }))()`);
            check(cut.length === 2 && cut.every(c => !c.nameCut && !c.badgeCut), `${at}the superseded rows show the whole file name and the whole badge`, JSON.stringify(cut));
            await shot('artifacts-walk7-versions-' + label.replace(/ /g, '-'));
        }
    } finally { await client.close(); }
    if (problems.length) { console.error('FAIL\n' + problems.join('\n')); process.exitCode = 1; } else console.log('PASS the older version of a document is labelled Superseded by v2 at 1280 and 390, light and dark');
})().catch(e => { console.error(e); process.exitCode = 1; });
