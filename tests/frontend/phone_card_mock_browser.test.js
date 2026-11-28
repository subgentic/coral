// Phone footer mock #20203 supersedes the original top-right More placement in the approved phone mock on a Needs you card (#14683, ccdb36ff): the three dots sit at the card's top right, on the sender's line with the time, not in the button row; the version is a small pill beside the title, not text in
// the time line. At 390 and 320 px (and 430, 360); the fixture is inbox_phone_cards_browser's (two review files, one at v3 with earlier versions). The star stays (see the task): its place is the card's right edge below the time.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client; const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, theme, font, mobile = true] of [[390, 'dark', 16], [430, 'dark', 16], [390, 'light', 16], [390, 'dark', 32], [320, 'dark', 16], [360, 'dark', 16], [390, 'dark', 16, false]]) {
            const at = `${w} ${theme} ${font}px${mobile ? '' : ' (no touch emulation)'}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(INBOX_WORLD);
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); document.documentElement.style.fontSize = '${font}px'; true`);
            await ev(`(() => { const real = window.fetch, now = Date.now(), hex = n => n.toString(16).padStart(64, '0');
                const rows = [{ id: hex(1), name: 'Desktop film with local voice over (Samantha, v3).mp4', media_type: 'text/html', size: 900, created_at: new Date(now - 10 * 3600e3).toISOString(), available: true, tags: ['for review'], produced_by: 'Developer experience', review_question: 'v3: fuller captions over the whole film, same words spoken. Good? A longer second sentence that must not make the card taller.', version: 3, earlier_digests: [hex(8), hex(9)] },
                    { id: hex(2), name: 'release-plan.md', media_type: 'text/markdown', size: 1200, created_at: new Date(now - 20 * 3600e3).toISOString(), available: true, tags: ['for review'], produced_by: 'Orchestrator', review_question: 'On v2.0.57, do the main pages look consistent on a phone?' },
                    { id: hex(3), name: 'A very long unversioned title that has to run all the way to the right edge of the card and be cut there.md', media_type: 'text/markdown', size: 800, created_at: new Date(now - 30 * 3600e3).toISOString(), available: true, tags: ['for review'], produced_by: 'Docs', review_question: 'Is this short summary fine?' }];
                window.fetch = (u, o = {}) => { if (/\\/api\\/board\\/team-a\\/artifacts\\/[0-9a-f]{64}\\/tags/.test(String(u)) && (o.method || 'GET').toUpperCase() === 'PUT') return Promise.resolve(new Response(JSON.stringify({ tags: ['for review', 'read'] }), { status: 200, headers: { 'Content-Type': 'application/json' } })); const page = window.__reviewFixturePage(u, location.origin, { 'team-a': rows }); if (page) return Promise.resolve(new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } })); return real(u, o); }; return true; })()`);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 3`, `${at}three ledger rows`, 15000);
            await new Promise(r => setTimeout(r, 800)); // sleep-ok: the rows settle after the first paint
            const rows = await ev(`(() => [...document.querySelectorAll('#group-table-view .nl-row')].map(r => { const rc = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
                const title = r.querySelector('.nl-file-open'), version = r.querySelector('.nl-version'), more = r.querySelector('.nl-more-toggle'), meta = r.querySelector('.nl-meta');
                return { row: rc(r), title: title && rc(title), name: title ? title.firstChild.textContent : '', version: version ? { ...rc(version), text: version.textContent.trim() } : null, more: more && rc(more), moreHit: more ? (() => { more.scrollIntoView({ block: 'center', behavior: 'instant' }); const d = more.getBoundingClientRect(), h = document.elementFromPoint((d.left + d.right) / 2, (d.top + d.bottom) / 2); return !!h && (h === more || more.contains(h)); })() : false, metaText: meta ? meta.textContent : '', overflow: r.scrollWidth - r.clientWidth }; }))()`);
            const v3 = rows.filter(x => x.version);
            check(rows.length === 3 && rows.every(x => x.more && x.more.r <= x.row.r + 1 && x.more.l >= x.row.l && x.moreHit), `${at}each row keeps its More button inside the row and reachable: ` + JSON.stringify(rows.map(x => [x.more, x.row, x.moreHit])));
            check(v3.length === 1 && v3[0].version.text === 'version 3' && v3[0].version.r <= v3[0].row.r + 1 && v3[0].version.l >= v3[0].row.l, `${at}only the three-version file says "version 3", inside its row: ` + JSON.stringify(v3.map(x => [x.version, x.row])));
            check(rows.every(x => x.overflow <= 1), `${at}no row is wider than the screen: ` + JSON.stringify(rows.map(x => x.overflow)));
            await shot('phone-card-mock-' + w + '-' + theme + '-' + font + (mobile ? '' : '-notouch'));

        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('phone_card_mock_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
