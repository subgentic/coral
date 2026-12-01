// The Superseded by vN badge in the agent-scoped Artifacts table (artifact_table.js, the .dt-title-cell row) keeps the older file's whole name and is itself whole, at 1280 and 390 (task #23504, Codex Designer: the Inbox and team list were fixed, this renderer was not).
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const shot = async name => { if (!process.env.CORAL_SCREENSHOT_DIR) return; fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR + '/' + name + '.png', Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => { const S = (window.__coralStatic || '/static/'); const { artifactTable } = await import(S + 'artifact_table.js'); const DT = await import(S + 'data_table.js');
                const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = S + 'css/team_artifact_badge.css'; document.head.append(l); await new Promise(r => { l.onload = l.onerror = r; }); // the badge rules the Artifacts page loads (team_artifacts_page.js)
                const host = document.createElement('main'); host.id = 'sup-fixture'; host.style.cssText = 'width:' + (innerWidth > 600 ? '420px' : '100%') + ';max-width:100%;margin:auto'; document.body.replaceChildren(host);
                const at = n => new Date(Date.now() - n * 60000).toISOString(), id = n => String(n).padStart(64, '0');
                const rows = [{ id: id(1), name: 'chapter-one.md', media_type: 'text/markdown', size: 4096, created_at: at(5), tags: [], available: true, uri: 'coral://artifacts/' + id(1), version: 1, versions: 2 }, { id: id(2), name: 'chapter-two-draft.md', media_type: 'text/markdown', size: 4096, created_at: at(9), tags: [], available: true, uri: 'coral://artifacts/' + id(2) }];
                const table = artifactTable({ label: 'Artifacts, 2', rows, details: () => 'Details', nameBadge: item => { if (item.version !== 1) return null; const n = DT.tag('Superseded by v2'); n.classList.add('dt-note', 'team-artifact-badge', 'team-artifact-badge-news'); return n; } });
                host.append(table.el); return true; })()`);
            await ev(framesJs(6));
            const r = await ev(`(() => { const row = [...document.querySelectorAll('#sup-fixture tbody tr')].find(t => /chapter-one/.test(t.textContent)); const p = row.querySelector('.dt-primary, .dt-title-cell a, .dt-title-cell button'), b = row.querySelector('.team-artifact-badge'); const text = el => { const s = el.querySelector('.dt-name, .dt-primary-text') || el; return s; }; return { name: p && p.textContent.trim(), nameCut: !!p && p.scrollWidth > p.clientWidth + 1, nameW: p ? Math.round(p.getBoundingClientRect().width) : 0, badge: b && b.textContent.trim(), badgeCut: !!b && b.scrollWidth > b.clientWidth + 1, overflow: document.documentElement.scrollWidth > innerWidth }; })()`);
            assert.ok(r.name && /chapter-one/.test(r.name), `${label}: the older row is there: ${JSON.stringify(r)}`);
            assert.ok(r.badge === 'Superseded by v2' && !r.badgeCut, `${label}: the badge is whole: ${JSON.stringify(r)}`);
            assert.ok(!r.nameCut && r.nameW >= 60, `${label}: the file name is whole beside the badge: ${JSON.stringify(r)}`);
            assert.ok(!r.overflow, `${label}: the page does not scroll sideways: ${JSON.stringify(r)}`);
            await shot('artifact-table-superseded-' + label);
        }
    } finally { await client.close(); }
    console.log('artifact_table_superseded_name_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
