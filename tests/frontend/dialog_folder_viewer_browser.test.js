// #9489 (the visual audit part 2, items 1 and 6): the artifact viewer follows the dialog rule (a labelled Close icon at the right of its header, nothing at its foot, Escape: the approved review toolbar, #24132) and the folder field's Browse button sits in one place with one label:
// at the input's right, in New agent, New team and Open folder alike. 1280 and 390 px. The artifact's bytes are stubbed at the page's fetch; the rest is the real server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const MD_HEX = 'b'.repeat(64);
const MD = '# Report title\n\nSome **bold** text.\n\n## A second heading\n\n- one\n- two\n';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // the folder row's input and Browse: one row, Browse at the right
    const row = (input, button) => ev(`(() => { const i = document.getElementById(${JSON.stringify(input)}), b = document.getElementById(${JSON.stringify(button)}); if (!i || !b || !i.getClientRects().length) return null; const a = i.getBoundingClientRect(), c = b.getBoundingClientRect(); return { sameRow: Math.abs(a.top + a.height / 2 - (c.top + c.height / 2)) < 6, right: c.left >= a.right - 1, text: b.textContent.trim() }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `at ${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            // 1. the viewer: no X, Close at the foot
            await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o) => { if (String(u && u.url || u).includes('/api/artifacts/${MD_HEX}')) return Promise.resolve(new Response(${JSON.stringify(MD)}, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="report.md"' } })); return R(u, o); }; return true; })()`);
            await ev(`(async () => { const u = await import((window.__coralStatic || '/static/') + 'utils.js'); const b = await import((window.__coralStatic || '/static/') + 'board_artifacts.js'); const box = document.createElement('div'); box.id = 'qa-9489'; box.style.cssText = 'position:fixed;left:8px;top:8px;z-index:5'; box.innerHTML = '<div class="mb-message-body">' + u.renderMarkdown('[report.md](coral://artifacts/${MD_HEX})') + '</div>'; document.body.appendChild(box); b.resolveBoardArtifacts(box, 'local'); return true; })()`);
            await waitFor(`!!document.querySelector('#qa-9489 a.board-artifact-link[href^="/api/artifacts/"]')`, at + 'the artifact link', 8000);
            await ev(`document.querySelector('#qa-9489 a.board-artifact-link').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden])')`, at + 'the viewer', 8000);
            const v = await ev(`(() => { const d = document.getElementById('artifact-viewer'), c = d.querySelector('.artifact-viewer-close'), box = d.querySelector('.artifact-viewer-content').getBoundingClientRect(), r = c.getBoundingClientRect(); return { label: c.getAttribute('aria-label'), icon: !!c.querySelector('svg') && c.textContent.trim() === '', inHeader: !!c.closest('.artifact-viewer-header'), footClose: !![...d.querySelectorAll('.artifact-viewer-foot button')].find(b => /^close$/i.test(b.textContent.trim()) || b.classList.contains('artifact-viewer-close')), target: Math.round(Math.min(r.width, r.height)), atRight: r.right <= box.right + 1 && r.left > box.left + box.width / 2, xs: [...d.querySelectorAll('button')].filter(b => /^[✕×x]$/i.test(b.textContent.trim())).length }; })()`);
            // the approved review toolbar (#24132, Operator): Close is the last icon of the header, not a text button at the foot; the glyph X of the old dialog rule stays out
            assert.deepEqual([v.label, v.icon, v.inHeader, v.footClose, v.atRight, v.xs], ['Close', true, true, false, true, 0], at + 'the viewer closes with an icon at the right of its header, labelled Close, and has no Close in its foot: ' + JSON.stringify(v));
            assert.ok(v.target >= (mobile ? 44 : 28), at + 'a real target: ' + JSON.stringify(v));
            await shot(`viewer-${w}`);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
            await waitFor(`!document.querySelector('#artifact-viewer:not([hidden])')`, at + 'Close closes the viewer', 8000);
            // 2. Browse: New agent and New team step 1, and Open folder
            await ev(`window.showLaunchModal(); true`); await waitFor(`!!document.getElementById('launch-modal') && getComputedStyle(document.getElementById('launch-modal')).display !== 'none'`, at + 'the chooser', 8000);
            await ev(`(() => { const c = [...document.querySelectorAll('#launch-modal button')].find(b => /new agent/i.test(b.textContent)); c.click(); return true; })()`);
            await waitFor(`!!document.getElementById('launch-dir') && document.getElementById('launch-dir').getClientRects().length > 0`, at + 'New agent step 1', 8000);
            const a = await row('launch-dir', 'btn-browse');
            assert.ok(a && a.sameRow && a.right && a.text === 'Browse', at + 'New agent: Browse is at the folder input\'s right: ' + JSON.stringify(a));
            await shot(`launch-agent-${w}`);
            // a redraw of the field's values does not put Browse back under it (the form is drawn once; reset and a reopened dialog keep the row, #9489's LOW)
            await ev(`import((window.__coralStatic || '/static/') + 'agent_form.js').then(m => m.agentForm().reset()).then(() => true)`);
            const a2 = await row('launch-dir', 'btn-browse');
            assert.ok(a2 && a2.sameRow && a2.right, at + 'New agent: after the form is reset, Browse is still at the input\'s right: ' + JSON.stringify(a2));
            await ev(`window.hideLaunchModal(); window.showLaunchModal(); true`);
            await waitFor(`!!document.getElementById('launch-modal') && getComputedStyle(document.getElementById('launch-modal')).display !== 'none'`, at + 'the chooser again', 8000);
            await ev(`(() => { const c = [...document.querySelectorAll('#launch-modal button')].find(b => /new agent/i.test(b.textContent)); c.click(); return true; })()`);
            await waitFor(`!!document.getElementById('launch-dir') && document.getElementById('launch-dir').getClientRects().length > 0`, at + 'New agent again', 8000);
            const a3 = await row('launch-dir', 'btn-browse');
            assert.ok(a3 && a3.sameRow && a3.right, at + 'New agent: after closing and reopening the dialog, the same: ' + JSON.stringify(a3));
            await ev(`document.querySelector('#launch-modal .launch-back-btn, #launch-agent-back, [data-on-click="m-select-launch-type"][data-arg="back"]').click(); true`);
            await ev(`(() => { const c = [...document.querySelectorAll('#launch-modal button')].find(b => /new team/i.test(b.textContent)); if (c) c.click(); return true; })()`);
            await waitFor(`!!document.getElementById('launch-team-dir') && document.getElementById('launch-team-dir').getClientRects().length > 0`, at + 'New team step 1', 8000);
            // task #24302: New team has no folder field to sit beside; Browse is under "A project I already have", with the recent folders
            await ev(`document.querySelector('#team-where input[value=existing]').click(); true`);
            const t = await ev(`(() => { const b = document.getElementById('btn-browse-team'); return { inChoice: !!b.closest('#team-where-existing'), shown: b.getClientRects().length > 0, text: b.textContent.trim() }; })()`);
            assert.ok(t.inChoice && t.shown && /^Browse/.test(t.text), at + 'New team: Browse is under "A project I already have": ' + JSON.stringify(t));
            await shot(`launch-team-${w}`);
            await ev(`window.hideLaunchModal && window.hideLaunchModal(); window.showOpenFolderModal(); true`);
            await waitFor(`!!document.getElementById('open-folder-modal') && getComputedStyle(document.getElementById('open-folder-modal')).display !== 'none'`, at + 'Open folder', 8000);
            const o = await row('open-folder-dir', 'open-folder-browse');
            assert.ok(o && o.sameRow && o.right && o.text === 'Browse', at + 'Open folder: the same: ' + JSON.stringify(o));
            assert.equal(await ev(`document.querySelector('label[for="open-folder-dir"]').textContent.trim()`), 'Folder', at + 'its label has no colon');
            await shot(`open-folder-${w}`);
        }
        console.log('PASS viewer without an X and one Browse placement');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
