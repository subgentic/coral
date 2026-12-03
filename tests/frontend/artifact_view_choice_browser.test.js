// Task #23845: a review document reopens on the view the person last chose, File or Changes, every time (close and reopen, and after a new version arrives). Task #23889 (the Operator on v2.1.25: 'still
// defaulting to changes over file view'): a person who never chose opens a v2 document from the Inbox (Needs you, the row's Open) and sees File; they pick Changes, reopen it from the Inbox, and see Changes. Fixture from artifact_version_changes_browser (task #23425).
// Task #23425 (the Operator-approved mock of task #23417): the shared review dialog shows a Version picker, File / Changes, the source-line changes of a text or Markdown file against an earlier version
// (old and new line numbers, + and − signs, counts computed from the diff), an older-version guard (decisions off, Back to latest), and the no-text, first-version and unavailable states.
// Real files uploaded by a stood-in terminal session of a real board on the isolated dev server (the second upload names the first with X-Artifact-New-Version-Of); the real versions route; the real review
// route. 1280 and 390, light and dark.
const os = require('node:os');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards, killSessions } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const guard = await guardSettings(); // the first comment on a computer makes its comment identity (artifact_comments_owner_id): put back at the end
    const B = 'vchg-' + Date.now().toString(36), failures = [], check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : JSON.stringify(typeof body === 'string' ? body : JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const S = `(window.__coralStatic || '/static/')`;
    const hexOf = up => String((up.body && (up.body.digest || up.body.id || up.body.hex)) || '').replace(/^sha256:/, '').replace(/^coral:\/\/artifacts\//, '');
    const shots = process.env.CORAL_SCREENSHOT_DIR;
    const shoot = async name => { if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
    let sid = null, sname = null;
    const V1 = ['# Tidepool', '', 'A tool for tidying files.', '', '## Status', 'Tidepool is in early development.', '', '## License', 'Tidepool is licensed under the MIT License.', ''].join('\n');
    const V2 = ['# Tidepool', '', 'Tidepool is an open-source tool for tidying your downloads folder.', '', '## Status', 'Tidepool is in early development.', '', '## Install', 'Homebrew and pip installation are planned.', '', '## Usage', 'Example of the planned command-line interface:', '    tidepool ~/Downloads --dry-run', '', '## License', 'Tidepool is licensed under the MIT License.', ''].join('\n');
    const q = sel => `document.querySelector('#artifact-viewer:not([hidden]) ${sel}')`;
    const upload = (name, body, type, prev) => api('POST', `/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this%3F`, body, { 'X-Artifact-Name': name, 'X-Artifact-Media-Type': type, ...(prev ? { 'X-Artifact-New-Version-Of': prev } : {}) });
    const open = async (hex, name, w) => {
        await ev(`import(${S} + 'artifact_viewer.js').then(m => m.openArtifactViewer(${JSON.stringify(hex)}, { board: ${JSON.stringify(B)}, filename: ${JSON.stringify(name)} })).then(() => true)`);
        await waitFor(`!!${q('.artifact-viewer-body')}`, w + 'the viewer opened', 15000);
    };
    const openFromInbox = async (name, w) => { // the Operator's path: Inbox, Needs you, the file's row, Open (task #23889)
        await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        const row = `[...document.querySelectorAll('#group-table-view .nl-row.nl-file')].find(r => r.getClientRects().length && r.textContent.includes(${JSON.stringify(name)}))`;
        await waitFor(`(() => { const r = ${row}; return !!r && !!r.querySelector('[data-ir-ctl=open]'); })()`, w + 'the file is on Needs you', 20000);
        await ev(`${row}.querySelector('[data-ir-ctl=open]').click(); true`);
        await waitFor(`!!${q('.artifact-viewer-body')}`, w + 'the viewer opened from the Inbox', 15000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'UTC' }); // the pictures' version times read in UTC, as the mock's do
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            for (const theme of ['light']) {
                const at = `${w}: `, name = `pick-${w}-${theme}.md`;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Emulation.setEmulatedMedia({ media: '', features: [{ name: 'prefers-color-scheme', value: theme }] });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`localStorage.removeItem('coral.review.view'); true`); // each width starts as a person who never chose
                if (!sid) {
                    const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Version Writer' });
                    sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
                    if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
                    check((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Version Writer', job_title: 'Writer', session_name: sname })).status < 300, 'subscribed');
                }
                const view = async () => (await ev(`${q('.vc-file')}.getAttribute('aria-pressed') === 'true'`)) ? 'file' : 'changes';
                const closeIt = () => ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
                const tag = `\n<!-- p-${w}-${Date.now()} -->`;
                const up1 = await upload(name, V1 + tag, 'text/markdown'), hex1 = hexOf(up1);
                const up2 = await upload(name, V2 + tag, 'text/markdown', hex1), hex2 = hexOf(up2);
                check(up2.status < 300 && hex2 && hex2 !== hex1, at + 'uploaded v2');
                await ev(`document.dispatchEvent(new CustomEvent('coral:reviews-changed', { detail: {} })); true`);
                await openFromInbox(name, at);
                await waitFor(`!!${q('.vc-file')}`, at + 'the toolbar for v2', 15000);
                await new Promise(r => setTimeout(r, 800)); // sleep-ok: the version list lands late; the default must still hold after it
                check(await view() === 'file' && !(await ev(`!!${q('.vc-diff')}`)), at + 'a person who never chose opens v2 from the Inbox on File');
                await shoot(`inbox-opens-file-${w}`);
                await ev(`${q('.vc-changes')}.click(); true`);
                await waitFor(`!!${q('.vc-diff .vc-line')}`, at + 'Changes picked', 12000);
                await closeIt();
                await openFromInbox(name, at);
                await waitFor(`!!${q('.vc-diff .vc-line')}`, at + 'Changes picked, reopened from the Inbox: Changes', 15000);
                check(await view() === 'changes', at + 'the pick is remembered: Changes');
                await ev(`${q('.vc-file')}.click(); true`);
                await waitFor(`!${q('.vc-diff')}`, at + 'File is shown', 8000);
                await closeIt();
                await open(hex2, name, at);
                await waitFor(`!!${q('.vc-file')}`, at + 'the toolbar is back', 15000);
                await new Promise(r => setTimeout(r, 800)); // sleep-ok: the version list lands late; the choice must still hold after it
                check(await view() === 'file' && !(await ev(`!!${q('.vc-diff')}`)), at + 'File chosen, closed, reopened: File');
                await closeIt();
                const up3 = await upload(name, V2 + tag + '\nmore', 'text/markdown', hex2), hex3 = hexOf(up3);
                await ev(`document.dispatchEvent(new CustomEvent('coral:reviews-changed', { detail: {} })); true`);
                await open(hex3, name, at);
                await waitFor(`!!${q('.vc-file')}`, at + 'the toolbar for v3', 15000);
                await new Promise(r => setTimeout(r, 800)); // sleep-ok: as above
                check(await view() === 'file' && !(await ev(`!!${q('.vc-diff')}`)), at + 'File chosen, a new version arrives, reopened: File');
                await shoot(`file-choice-${w}`);
                await ev(`${q('.vc-changes')}.click(); true`);
                await waitFor(`!!${q('.vc-diff .vc-line')}`, at + 'Changes shown', 12000);
                await closeIt();
                await open(hex3, name, at);
                await waitFor(`!!${q('.vc-diff .vc-line')}`, at + 'Changes chosen is Changes on reopen', 15000);
                await closeIt();
                // #23863: an HTML page opens rendered with no Changes or Compare, whatever the person last chose (Changes is remembered above); a markdown file still offers Changes (checked above)
                const hname = `page-${w}.html`, htag = `<!-- h-${w}-${Date.now()} -->`;
                const h1 = hexOf(await upload(hname, `<!doctype html><title>One</title><h1>Page one</h1>${htag}`, 'text/html'));
                const h2 = hexOf(await upload(hname, `<!doctype html><title>Two</title><h1>Page two</h1><p>${'a long line '.repeat(40)}</p>${htag}`, 'text/html', h1));
                await ev(`document.dispatchEvent(new CustomEvent('coral:reviews-changed', { detail: {} })); true`);
                await open(h2, hname, at);
                await waitFor(`!!${q('.vc-version')}`, at + 'the Version picker stays on an HTML page', 15000);
                await new Promise(r => setTimeout(r, 800)); // sleep-ok: the version list lands late; no diff may appear after it
                check(await ev(`!${q('.vc-diff')} && !${q('.vc-state')}`), at + 'an HTML page shows no diff and no too-long panel');
                check(await ev(`(() => { const v = n => { const e = document.querySelector('#artifact-viewer:not([hidden]) ' + n); return !!e && e.getClientRects().length > 0; }; return !v('.vc-switch') && !v('.vc-changes') && !v('.vc-compare') && !v('.vc-baseline'); })()`), at + 'an HTML page offers no File/Changes switch and no Compare with row');
                check(await ev(`${q('.vc-version')}.options.length === 2`), at + 'an HTML page keeps its two versions in the picker');
                check(await ev(`!!${q('.artifact-viewer-body iframe, .artifact-viewer-body .artifact-viewer-html, .artifact-viewer-body h1')}`), at + 'an HTML page is drawn rendered');
                await shoot(`html-no-compare-${w}`);
                await closeIt();
            }
        }
    } finally { await killSessions(ev, [{ id: sid, name: sname, type: 'terminal' }]); await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('artifact_view_choice_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
