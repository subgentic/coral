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
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'UTC' }); // the pictures' version times read in UTC, as the mock's do
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            for (const theme of ['dark', 'light']) {
                const at = `${w} ${theme}: `, name = `README-${w}-${theme}.md`;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Emulation.setEmulatedMedia({ media: '', features: [{ name: 'prefers-color-scheme', value: theme }] });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`localStorage.removeItem('coral.review.view'); true`); // a pass starts with no remembered choice: every file opens on File (task #23889)
                if (!sid) {
                    const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Version Writer' });
                    sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
                    if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
                    check((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Version Writer', job_title: 'Writer', session_name: sname })).status < 300, 'subscribed');
                }
                // one version: the first-version explanation, File open
                const one = await upload(`first-${w}-${theme}.md`, V1 + `\n<!-- ${Date.now()} -->`, 'text/markdown');
                const hexOne = hexOf(one);
                await ev(`window.switchNavTab('hub-inbox'); true`);
                await open(hexOne, `first-${w}-${theme}.md`, at);
                await waitFor(`!!${q('.vc-toolbar:not([hidden]) .vc-version option')}`, at + 'a first version has the version toolbar', 10000);
                check(await ev(`${q('.vc-file')}.getAttribute('aria-pressed') === 'true' && ${q('.vc-changes')}.getAttribute('aria-pressed') === 'false'`), at + 'a first version opens on File: ' + await ev(`JSON.stringify({ o: [...${q('.vc-version')}.options].map(x => x.textContent), m: ${q('.vc-file')}.getAttribute('aria-pressed'), shown: document.querySelector('#artifact-viewer').dataset.shownVersion })`));
                check(await ev(`${q('.vc-version')}.options.length === 1`), at + 'a single-version file has one option');
                await ev(`${q('.vc-changes')}.click(); true`);
                check(await waitFor(`/This is the first version/.test(${q('.artifact-viewer-body')}.textContent)`, at + 'Changes on a first version explains there is none before it', 8000).then(() => true, () => false), at + 'the first-version explanation');
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);

                // two versions: opens on File (task #23889); Changes, picked, compares with the previous version
                const tag = `\n<!-- ${w}-${theme}-${Date.now()} -->`; // each pass has bytes of its own: the store keeps one file per set of bytes
                const up1 = await upload(name, V1 + tag, 'text/markdown'), hex1 = hexOf(up1);
                check((await api('POST', `/api/board/${B}/artifacts/${hex1}/review`, { decision: 'changes', comment: 'Add Install and Usage.' })).status < 300, at + 'changes were asked for on v1');
                const cm = await api('POST', `/api/artifacts/${hex1}/comments?board=${B}`, { body: 'Thread on v1 stays with v1.', anchor: { whole: true } });
                check(cm.status < 300, at + 'a comment was left on v1: ' + cm.status);
                const up2 = await upload(name, V2 + tag, 'text/markdown', hex1), hex2 = hexOf(up2);
                check(up2.status < 300 && hex2 && hex2 !== hex1, at + 'uploaded v2: ' + JSON.stringify(up2.body).slice(0, 160));
                await ev(`document.dispatchEvent(new CustomEvent('coral:reviews-changed', { detail: {} })); localStorage.removeItem('coral.review.view'); true`); // forget the first-version Changes pick: this open is a person who never chose
                await open(hex2, name, at);
                await waitFor(`!!${q('.vc-file')} && ${q('.vc-file')}.getAttribute('aria-pressed') === 'true'`, at + 'a resubmission opens on File', 15000);
                check(await ev(`!${q('.vc-diff')}`), at + 'a resubmission shows the file, not a diff, until Changes is picked');
                await ev(`${q('.vc-changes')}.click(); true`);
                await waitFor(`!!${q('.vc-diff .vc-line')}`, at + 'Changes shows the changes', 15000);
                const diff = await ev(`(() => { const d = ${q('.vc-diff')}; const rows = [...d.querySelectorAll('.vc-line')].map(l => ({ add: l.classList.contains('vc-added'), del: l.classList.contains('vc-removed'), nums: [...l.querySelectorAll('.vc-num')].map(n => n.textContent), sign: l.querySelector('.vc-sign')?.textContent, code: l.querySelector('.vc-code')?.textContent })); return { rows, stats: ${q('.vc-stats')}.textContent, pressed: ${q('.vc-changes')}.getAttribute('aria-pressed'), options: [...${q('.vc-version')}.options].map(o => o.textContent), base: [...${q('.vc-compare')}.options].map(o => o.textContent), live: document.querySelector('#artifact-viewer .vc-live')?.textContent || '' }; })()`);
                check(diff.pressed === 'true', at + 'Changes is pressed once picked');
                const removed = diff.rows.filter(r => r.del), added = diff.rows.filter(r => r.add);
                check(removed.length === 1 && removed[0].code === 'A tool for tidying files.' && removed[0].sign === '−' && removed[0].nums[0] === '3' && removed[0].nums[1] === '', at + 'the removed line carries its old number and a minus: ' + JSON.stringify(removed));
                check(added.length === 8 && added[0].sign === '+' && added[0].nums[0] === '' && added[0].nums[1] === '3', at + 'the added lines carry their new numbers and a plus: ' + added.length + ' ' + JSON.stringify(added[0]));
                check(/\+8 added/.test(diff.stats) && /−1 removed/.test(diff.stats) && /\d+ changes?/.test(diff.stats), at + 'the counts are computed from the diff: ' + diff.stats);
                check(diff.options.length === 2 && /^v2 · Latest/.test(diff.options[0]) && /^v1/.test(diff.options[1]), at + 'the version picker lists v2 (latest) and v1: ' + JSON.stringify(diff.options));
                check(diff.base.length === 1 && /^v1/.test(diff.base[0]), at + 'the baseline is v1: ' + JSON.stringify(diff.base));
                check(/Changes since v1: \+8 added, −1 removed|Changes since v1/.test(diff.live) && /8 added/.test(diff.live), at + 'the counts are announced once: ' + diff.live);
                check(await ev(`!!document.querySelector('#artifact-viewer .artifact-review-approve:not([hidden])') && !document.querySelector('#artifact-viewer .artifact-review-approve').disabled`), at + 'Approve is live on the latest version');
                const geo = () => ev(`(() => { const v = document.querySelector('#artifact-viewer'), c = v.querySelector('.artifact-viewer-content').getBoundingClientRect(), a = v.querySelector('.artifact-review-approve'), r = v.querySelector('.artifact-review-changes'), foot = v.querySelector('.artifact-viewer-foot').getBoundingClientRect(), main = v.querySelector('.vc-main'), base = v.querySelector('.vc-baseline'), vis = e => !!e && e.getClientRects().length > 0, t = v.querySelector('.ac-toggle'); return { left: Math.round(c.left), width: Math.round(c.width), vw: innerWidth, vh: innerHeight, approveInFoot: !!a && v.querySelector('.artifact-viewer-foot').contains(a), changesInFoot: !!r && v.querySelector('.artifact-viewer-foot').contains(r), approveShown: vis(a), changesShown: vis(r), approveOff: !!a && a.disabled, changesOff: !!r && r.disabled, footBottom: Math.round(foot.bottom), mainH: Math.round(main.getBoundingClientRect().height), baseH: vis(base) ? Math.round(base.getBoundingClientRect().height) : 0, toggle: vis(t), phoneMq: matchMedia('(max-width: 768px)').matches, acOn: v.classList.contains('ac-on'), keep: v.classList.contains('av-keep-wide'), kids: [...main.children].map(e => e.className + ':' + Math.round(e.getBoundingClientRect().height)).join(','), sel: Math.round(v.querySelector('.vc-version').getBoundingClientRect().height), foot: v.querySelector('.artifact-viewer-foot').className + ':' + Math.round(foot.height) + ':' + getComputedStyle(v.querySelector('.artifact-viewer-foot')).display, text: v.textContent.slice(0, 0) + (v.querySelector('.artifact-viewer-main')?.innerText || '') }; })()`);
                const g2 = await geo();
                check(g2.mainH <= 66 || mobile, at + 'the Version row is one inline row, about the mock\'s 59 px: ' + JSON.stringify({ ...g2, text: '' }));
                check(g2.baseH <= 58 || mobile, at + 'the Compare row is one inline row, about the mock\'s 51 px: ' + g2.baseH);
                if (mobile) {
                    const m = await ev(`(() => { const t = ${q('.vc-toolbar')}; const ctl = [...t.querySelectorAll('select,button')].filter(e => e.getClientRects().length); return { over: document.documentElement.scrollWidth > innerWidth, dialog: ${q('.vc-diff')}.scrollWidth > ${q('.vc-diff')}.clientWidth + 1, small: ctl.filter(e => e.getBoundingClientRect().height < 25).map(e => e.className + ':' + e.getBoundingClientRect().height) }; })()`);
                    check(!m.over && !m.dialog && m.small.length === 0, at + 'a phone has no sideways scroll and a one-row 38 px toolbar with controls of 25 px or more (task #26218): ' + JSON.stringify(m));
                }
                if (mobile) {
                    check(g2.width === g2.vw && g2.left === 0, at + 'the phone dialog fills the width: ' + JSON.stringify([g2.left, g2.width, g2.vw]) + await ev(`(() => { const c = document.querySelector('#artifact-viewer .artifact-viewer-content'), p = c.parentElement, a = getComputedStyle(c), b = getComputedStyle(p); return JSON.stringify({ w: a.width, mw: a.maxWidth, m: a.margin, pad: b.padding, pw: p.getBoundingClientRect().width, cls: p.className, tr: a.transform, bs: a.boxSizing, cw: document.documentElement.clientWidth }); })()`));
                    check(g2.approveInFoot && g2.changesInFoot && g2.footBottom >= g2.vh - 1, at + 'Request changes and Approve are in the fixed bottom bar: ' + JSON.stringify({ ...g2, text: '' }));
                    check(g2.toggle, at + 'Comments has its entry on the phone');
                    check(await ev(`(() => { const v = document.querySelector('#artifact-viewer'), t = v.querySelector('.ac-toggle'); t.click(); return true; })()`), at + 'the Comments entry opens');
                    check(await waitFor(`${q('.ac-panel')}.getClientRects().length > 0 && /Thread on v1 stays with v1/.test(${q('.ac-panel')}.innerText)`, at + 'the comments pane shows the thread', 8000).then(() => true, () => false), at + 'the pane has the thread on a phone');
                    await ev(`(document.querySelector('#artifact-viewer .ac-sheet-close, #artifact-viewer .ac-toggle') || {}).click?.(); true`);
                }
                await shoot(`vchg-changes-${w}-${theme}`);

                // File: the rendered document
                await ev(`${q('.vc-file')}.click(); true`);
                await waitFor(`!${q('.vc-diff')} && /Homebrew and pip/.test(${q('.artifact-viewer-body')}.textContent)`, at + 'File shows the rendered document', 12000).catch(async e => { throw new Error(e.message + ' :: ' + await ev(`JSON.stringify({ pending: document.querySelector('#artifact-viewer').dataset.contentPending, mode: ${q('.vc-file')}.getAttribute('aria-pressed'), body: ${q('.artifact-viewer-body')}.textContent.slice(0, 200), host: !!${q('.vc-host')} })`)); });
                check(await ev(`document.activeElement === ${q('.vc-file')}`), at + 'focus stays on File: ' + await ev(`document.activeElement?.tagName + '.' + document.activeElement?.className`));
                await shoot(`vchg-file-${w}-${theme}`);
                await ev(`${q('.vc-changes')}.click(); true`);
                await waitFor(`!!${q('.vc-diff .vc-line')}`, at + 'Changes again', 12000);

                // the older version: decisions off, Back to latest
                await ev(`(() => { const s = ${q('.vc-version')}; s.value = '1'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
                await waitFor(`!!${q('.vc-older')} && !${q('.vc-older')}.hidden`, at + 'an older version says so', 12000);
                await waitFor(`!!${q('.artifact-review-state, .vc-older')} && document.querySelector('#artifact-viewer').dataset.contentPending === ''`, at + 'v1 has drawn', 12000);
                await waitFor(`!!${q('.vc-older:not([hidden])')}`, at + 'the older notice stays once the review of v1 has answered', 12000);
                const g3 = await geo();
                check(g3.width === g2.width && g3.left === g2.left, at + 'an older version keeps the same dialog shell: ' + JSON.stringify([g2.left, g2.width, g3.left, g3.width]));
                check(g3.approveShown && g3.changesShown && g3.approveOff && g3.changesOff, at + 'an older version keeps the decisions in place, off: ' + JSON.stringify(g3));
                if (mobile) {
                    check(g3.width === g2.width && g3.approveShown && g3.approveInFoot, at + 'the phone keeps its shell and bottom decisions on an older version');
                    const approvalFit = await ev(`(() => { const a = document.querySelector('#artifact-viewer .artifact-review-approve'), r = a.getBoundingClientRect(), c = getComputedStyle(a), p = getComputedStyle(a, '::after'); return { fits: a.scrollWidth <= a.clientWidth + 1 && a.textContent.trim().length <= 12, text: a.textContent, client: a.clientWidth, scroll: a.scrollWidth, width: r.width, height: r.height, font: c.font, padding: c.padding, border: c.borderWidth, after: { left: p.left, width: p.width, height: p.height, content: p.content }, viewer: document.querySelector('#artifact-viewer').className }; })()`);
                    check(approvalFit.fits, at + 'the older-version Approve is short and fits its 44 px control: ' + JSON.stringify(approvalFit));
                }
                await waitFor(`/Thread on v1 stays with v1/.test(${q('.artifact-viewer-main')}.innerText)`, at + 'the thread left on v1 is in the dialog on v1', 12000).catch(async e => { throw new Error(e.message + ' :: ' + await ev(`JSON.stringify({ main: ${q('.artifact-viewer-main')}.innerText.slice(0, 200), panel: [...document.querySelectorAll('#artifact-viewer .ac-panel')].map(p => p.className + '|hidden=' + p.hidden + '|disp=' + getComputedStyle(p).display + '|par=' + p.parentElement.className + '|w=' + p.getBoundingClientRect().width), cls: document.querySelector('#artifact-viewer').className, rp: document.querySelector('#artifact-viewer').hasAttribute('data-review-pending'), dd: document.querySelector('#artifact-viewer').hasAttribute('data-document-review') })`)); });
                const old = await ev(`(() => { const v = document.querySelector('#artifact-viewer'); const a = v.querySelector('.artifact-review-approve'), r = v.querySelector('.artifact-review-changes'); return { note: v.querySelector('.vc-older').textContent, approve: a ? (a.disabled || a.hidden) : true, request: r ? (r.disabled || r.hidden) : true, focus: document.activeElement === v.querySelector('.vc-version'), back: !!v.querySelector('.vc-latest') }; })()`);
                check(/Viewing v1/.test(old.note) && /Review decisions apply to the latest version/.test(old.note), at + 'the older notice: ' + old.note);
                check(old.approve && old.request && old.back, at + 'an older version has decisions off and a Back to latest: ' + JSON.stringify(old));
                check(old.focus, at + 'focus stays on the version picker: ' + await ev(`document.activeElement?.tagName + '.' + document.activeElement?.className`));
                check(/This is the first version/.test(await ev(`${q('.artifact-viewer-body')}.textContent`)), at + 'v1 on Changes explains it is the first version');
                // #23702: an older version still accepts private comments and replies on its exact digest.
                // A control is activated in the page (its own click), once it exists: a pointer click aimed at its place is lost when the layout moves under it (the composer grows, the phone tab bar slides over it) between the aim
                // and the press, and the page then does nothing (task #23702, QA's reject). The test is of what the page does with the comment and the reply, not of where a pointer lands.
                const click = async selector => {
                    await waitFor(`!!document.querySelector(${JSON.stringify(selector)})`,at+'control drawn: '+selector,8000);
                    await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({block:'center',behavior:'instant'}); e.click(); return true; })()`);
                };
                if (mobile && await ev(`${q('.ac-toggle')}.getAttribute('aria-expanded') !== 'true'`)) await click('#artifact-viewer .ac-toggle');
                const oldDrafts = () => api('GET', `/api/artifacts/${hex1}/review-drafts?board=${B}`);
                // The text is typed into the focused input and the send is the button's own activation: a pointer click aimed at the button's place is lost when the composer grows from the text and the phone tab bar slides over
                // it between the aim and the press (the page then saved nothing: task #23702, QA's reject). What is waited for is what the page did: the input holds the text, and the save is the draft on the server.
                const saveText = async (selector,text) => {
                    await waitFor(`!!document.querySelector(${JSON.stringify(selector+' .ac-input')}) && !!document.querySelector(${JSON.stringify(selector+' .ac-send:not(.ac-save-send)')})`,at+'composer drawn: '+selector,8000);
                    await ev(`(() => { const i = document.querySelector(${JSON.stringify(selector+' .ac-input')}); i.scrollIntoView({block:'center',behavior:'instant'}); i.focus(); return true; })()`);
                    await waitFor(`document.activeElement === document.querySelector(${JSON.stringify(selector+' .ac-input')})`,at+'composer focused: '+selector,8000);
                    await client.Input.insertText({text});
                    await waitFor(`document.querySelector(${JSON.stringify(selector+' .ac-input')}).value === ${JSON.stringify(text)}`,at+'text typed: '+selector,8000);
                    await ev(`(() => { const b = document.querySelector(${JSON.stringify(selector+' .ac-send:not(.ac-save-send)')}); b.click(); return true; })()`);
                    for (let i = 0; i < 160 && !(await oldDrafts()).body.drafts.some(d => d.body === text); i++) await new Promise(r => setTimeout(r, 50));
                };
                await waitFor(`!!${q('.ac-panel > .ac-composer .ac-input')}`,at+'older comment composer',8000);
                await saveText('#artifact-viewer .ac-panel > .ac-composer','New comment after v2 exists');
                await waitFor(`!!${q('.ac-draft-card')}`,at+'older comment saved',8000);
                check((await oldDrafts()).body.drafts.some(d=>d.body==='New comment after v2 exists'&&!d.parent_id),at+'new comment stays private on older v1');
                await click('#artifact-viewer .ac-replybox');
                await saveText('#artifact-viewer .ac-card .ac-composer','Reply while viewing v1');
                await waitFor(`${q('.ac-review-drafts')}.textContent.includes('Reply while viewing v1')`,at+'older reply draft saved',8000);
                check((await oldDrafts()).body.drafts.some(d=>d.body==='Reply while viewing v1'&&d.parent_id===cm.body.id),at+'reply draft targets the original v1 thread');
                check(!(await api('GET',`/api/artifacts/${hex2}/review-drafts?board=${B}`)).body.drafts.length,at+'no v1 draft leaks onto v2');
                await shoot(`vchg-older-${w}-${theme}`);
                await ev(`${q('.vc-latest')}.click(); true`);
                await waitFor(`!${q('.vc-older')} || ${q('.vc-older')}.hidden`, at + 'Back to latest', 12000);
                check(await waitFor(`!!${q('.artifact-review-approve')} && !${q('.artifact-review-approve')}.disabled`, at + 'Approve is back on the latest version', 8000).then(() => true, () => false), at + 'Approve is live again on the latest version');
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);

                // equal text: No text changes (two stored versions whose text is the same cannot be uploaded: the earlier one's bytes are served as the later one's here)
                const same = await upload(`same-${w}-${theme}.md`, V1 + `\n<!-- s${Date.now()} -->`, 'text/markdown'), hexS1 = hexOf(same);
                const same2 = await upload(`same-${w}-${theme}.md`, V2 + `\n<!-- s${Date.now()} -->`, 'text/markdown', hexS1);
                const hexS2 = hexOf(same2);
                await ev(`(() => { const f = window.fetch; window.__vchgFetch = f; window.fetch = function (u, ...r) { const p = String(u).split('?')[0]; return p.endsWith(${JSON.stringify(hexS1)}) ? Promise.resolve(new Response('one text\\n', { status: 200 })) : p.endsWith(${JSON.stringify(hexS2)}) ? Promise.resolve(new Response('one text\\n', { status: 200 })) : f.call(this, u, ...r); }; return true; })()`);
                await open(hexS2, `same-${w}-${theme}.md`, at);
                await waitFor(`!!${q('.vc-toolbar:not([hidden]) .vc-version option')}`, at + 'the toolbar for the equal-text pair', 10000);
                await waitFor(`/No text changes/.test(${q('.artifact-viewer-body')}.textContent)`, at + 'equal text says No text changes', 12000);
                await ev(`window.fetch = window.__vchgFetch; document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);

                // no text: an image
                const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
                const i1 = await upload(`mark-${w}-${theme}.png`, Buffer.from(png, 'base64').toString('binary'), 'image/png'), hexI1 = hexOf(i1);
                const i2 = await upload(`mark-${w}-${theme}.png`, Buffer.from(png, 'base64').toString('binary') + 'x', 'image/png', hexI1);
                await open(hexOf(i2), `mark-${w}-${theme}.png`, at);
                await waitFor(`!!${q('.vc-toolbar:not([hidden]) .vc-version option')}`, at + 'the toolbar for an image', 10000);
                await ev(`${q('.vc-changes')}.click(); true`);
                await waitFor(`/No text comparison for this file/.test(${q('.artifact-viewer-body')}.textContent)`, at + 'an image has the no-text fallback', 12000);
                check(await ev(`!!${q('.vc-view-selected')}`), at + 'the fallback offers View selected version');
                await shoot(`vchg-notext-${w}-${theme}`);
                await ev(`${q('.vc-view-selected')}.click(); true`);
                check(await waitFor(`${q('.vc-file')}.getAttribute('aria-pressed') === 'true'`, at + 'View selected version goes to File', 8000).then(() => true, () => false), at + 'File is pressed after View selected version');
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);

                // the earlier version cannot be loaded: Retry and View file
                await ev(`localStorage.setItem('coral.review.view', 'changes'); true`); // a person who picked Changes (#23845's memory): the default is File since task #23889
                const u1 = await upload(`gone-${w}-${theme}.md`, V1 + `\n<!-- g${Date.now()} -->`, 'text/markdown'), hexU1 = hexOf(u1);
                const u2 = await upload(`gone-${w}-${theme}.md`, V2 + `\n<!-- g${Date.now()} -->`, 'text/markdown', hexU1);
                await ev(`(() => { window.__vchgBlock = ${JSON.stringify(hexU1)}; const f = window.fetch; window.__vchgFetch = f; window.fetch = function (u, ...r) { return window.__vchgBlock && String(u).split('?')[0].endsWith(window.__vchgBlock) ? Promise.resolve(new Response('no', { status: 404 })) : f.call(this, u, ...r); }; return true; })()`);
                await open(hexOf(u2), `gone-${w}-${theme}.md`, at);
                await waitFor(`/Earlier version could not be loaded/.test(${q('.artifact-viewer-body')}.textContent)`, at + 'a missing earlier version says so', 15000);
                check(await ev(`!!${q('.vc-retry')} && !!${q('.vc-keep-file')}`), at + 'the unavailable state offers Try again and View file');
                await shoot(`vchg-unavailable-${w}-${theme}`);
                await ev(`window.__vchgBlock = ''; true`);
                await ev(`${q('.vc-retry')}.click(); true`);
                check(await waitFor(`!!${q('.vc-diff .vc-line')}`, at + 'Try again loads the changes', 12000).then(() => true, () => false), at + 'Try again draws the changes once the file is back');
                await ev(`window.fetch = window.__vchgFetch; document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
            }
        }
    } finally { await killSessions(ev, [{ id: sid, name: sname, type: 'terminal' }]); await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('artifact_version_changes_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
