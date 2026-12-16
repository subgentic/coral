// Task #23920 (the Operator, 2026-12-03 on v2.1.25: "I keep getting asked to Resolve comments after clicking Approve. That seems unnecessary."): Approve approves, with no question about the open
// comments. Against the real server: a document for review with 2 open comments, opened from its Needs you row (a Needs you row has no Approve of its own: a file is approved in its viewer),
// is approved (1) with the viewer's Approve and (2) with the Approve with comment of its Request changes form. No dialog opens, the file is approved, and its 2 comments stay open (approving
// never resolves them on the server). Before, both asked "Approve this version?" with a choice to resolve the open threads.
// At 1280 and 390. CORAL_SCREENSHOT_DIR=<dir> saves the list after the approval.
const os = require('node:os');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards, killSessions } = require('./helpers/board_cleanup');
const { guardSettings } = require('./helpers/settings_guard');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'approve-' + Date.now().toString(36);
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    const shoot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const dialogOpen = `(() => { const m = document.getElementById('confirm-modal'); return !!m && getComputedStyle(m).display !== 'none' || !!document.querySelector('dialog[open]'); })()`;
    const guard = await guardSettings(); // the first comment on a computer makes its comment identity (artifact_comments_owner_id): put back at the end
    let sid = null, sname = null;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!sid) {
                const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Plan Writer' });
                sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
                if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
                check((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Plan Writer', job_title: 'Writer', session_name: sname })).status < 300, 'subscribed');
            }
            const docs = {};
            for (const how of ['viewer', 'note']) {
                const name = `plan-${how}-${w}.md`, up = await api('POST', `/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this%3F`, `# Plan ${how} ${w}\n\nShip on Friday.\n<!-- ${Date.now()} -->\n`, { 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown' });
                const hex = up.body.id || (String(up.body.uri || '').match(/[0-9a-f]{64}/) || [])[0];
                check(up.status < 300 && !!hex, at + `uploaded ${name}: ` + JSON.stringify(up.body).slice(0, 160));
                for (const words of ['Is Friday firm?', 'Name the owner.']) check((await api('POST', `/api/artifacts/${hex}/comments?board=${B}`, { body: words, anchor: { whole: true } })).status < 300, at + `comment on ${name}`);
                docs[how] = { name, hex };
            }
            const open = async hex => (((await api('GET', `/api/artifacts/${hex}/comments?board=${B}`)).body.comments) || []).filter(c => !c.resolved && !c.deleted && c.parent_id == null).length;
            const state = async name => (((await api('GET', `/api/board/${B}/artifacts`)).body.artifacts || []).find(a => a.name === name) || {}).tags || [];
            check(await open(docs.viewer.hex) === 2 && await open(docs.note.hex) === 2, at + 'each document has 2 open comments');
            const fileRow = n => `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.textContent.includes(${JSON.stringify(n)}))`;
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!(${fileRow(docs.viewer.name)}) && !!(${fileRow(docs.note.name)})`, at + 'both files in Needs you', 20000);

            // (1) the viewer, opened from the row: Approve, and nothing is asked
            await ev(`(${fileRow(docs.viewer.name)}).querySelector('.nl-file-open').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]) .artifact-review-approve:not([hidden])')`, at + 'the viewer offers Approve', 15000);
            await waitFor(`/^2 open/.test(document.querySelector('#artifact-viewer .ac-count')?.textContent || '')`, at + 'the viewer shows the 2 open comments', 10000); // Approve with the threads loaded: the old question counted them
            await ev(`document.querySelector('#artifact-viewer .artifact-review-approve').click(); true`);
            const approved = await waitFor(`document.getElementById('artifact-viewer').hidden`, at + 'the viewer closes', 6000).then(() => true, () => false);
            check(!(await ev(dialogOpen)), at + 'the viewer\'s Approve asks no question about the open comments: ' + await ev(`(document.querySelector('#confirm-modal') || {}).textContent || ''`));
            check(approved, at + 'the viewer\'s Approve closes the window');
            await shoot(`approve-no-prompt-${w}`);
            await ev(`(() => { const m = document.getElementById('confirm-modal-no') || document.querySelector('#confirm-modal .btn-secondary'); if (m && m.getClientRects().length) m.click(); document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); return true; })()`);
            await waitFor(`fetch('/api/board/${B}/artifacts').then(r => r.json()).then(b => (b.artifacts || []).some(a => a.name === '${docs.viewer.name}' && (a.tags || []).includes('approved')))`, at + 'the server has it approved', 6000).catch(() => {}); // the window closes as the approval is sent (task #26937)
            check((await state(docs.viewer.name)).includes('approved'), at + 'the server has the viewer\'s file approved: ' + JSON.stringify(await state(docs.viewer.name)));
            check(await open(docs.viewer.hex) === 2, at + 'its 2 comments stay open');

            // (2) Approve with comment, in the Request changes form of the viewer opened from the row: nothing is asked
            await waitFor(`!!(${fileRow(docs.note.name)})`, at + 'the second file still waits', 8000);
            await ev(`(${fileRow(docs.note.name)}).querySelector('.nl-file-open').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]) .artifact-review-changes:not([hidden])')`, at + 'the viewer offers Request changes', 15000);
            await waitFor(`/^2 open/.test(document.querySelector('#artifact-viewer .ac-count')?.textContent || '')`, at + 'the viewer shows the 2 open comments', 10000); // Approve with the threads loaded: the old question counted them
            await ev(`document.querySelector('#artifact-viewer .artifact-review-changes').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-review-text') && document.querySelector('#artifact-review-text').getClientRects().length > 0`, at + 'the Request changes form', 6000);
            await ev(`(() => { const t = document.querySelector('#artifact-review-text'); t.value = 'Fine as it is.'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`!document.querySelector('#artifact-viewer .artifact-review-approve-note').disabled`, at + 'Approve with comment ready', 6000);
            await ev(`document.querySelector('#artifact-viewer .artifact-review-approve-note').click(); true`);
            const noted = await waitFor(`document.getElementById('artifact-viewer').hidden`, at + 'the viewer closes after the comment', 6000).then(() => true, () => false);
            check(!(await ev(dialogOpen)), at + 'Approve with comment asks no question about the open comments: ' + await ev(`(document.querySelector('#confirm-modal') || {}).textContent || ''`));
            check(noted, at + 'Approve with comment closes the window');
            await ev(`(() => { const m = document.getElementById('confirm-modal-no') || document.querySelector('#confirm-modal .btn-secondary'); if (m && m.getClientRects().length) m.click(); document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); return true; })()`);
            await waitFor(`fetch('/api/board/${B}/artifacts').then(r => r.json()).then(b => (b.artifacts || []).some(a => a.name === '${docs.note.name}' && (a.tags || []).includes('approved')))`, at + 'the server has it approved', 6000).catch(() => {}); // the window closes as the approval is sent (task #26937)
            check((await state(docs.note.name)).includes('approved'), at + 'the server has the commented file approved: ' + JSON.stringify(await state(docs.note.name)));
            check(await open(docs.note.hex) === 2, at + 'its 2 comments stay open');
        }
    } finally {
        if (sid) await killSessions(ev, [{ id: sid, name: sname, type: 'terminal' }]).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close();
    }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS Approve asks nothing about open comments, in the viewer opened from Needs you, by Approve and by Approve with comment; approved, the 2 comments stay open, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
