// Task #23138 (a user's request, relayed by the Operator 2026-11-30): "Clicking on a comment on a doc should jump to the location of the comment in the doc." A click on a comment's card (not its
// buttons) scrolls the document so the commented text is on screen, lights that text for a moment and moves the focus to the document; Enter on a focused card does the same. A whole-document
// comment moves nothing; a comment whose text is gone says so ("text changed") and moves nothing. A long Markdown document on the isolated server, a comment anchored far down. At 1280 (the docked
// pane) and 390 (the phone's sheet: the sheet steps aside so the text is not under it). Real mouse and key events over CDP.
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const B = 'jump-' + Date.now().toString(36), failures = [], check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const S = `(window.__coralStatic || '/static/')`;
    const QUOTE = 'Line 55: the plan for the weekend';
    let sid = '', sname = '';
    const guard = await guardSettings(); // the first comment on a computer makes its comment identity: put back at the end
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Jump Writer' });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
        if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Jump Writer', job_title: 'Writer', session_name: sname });
        const text = Array.from({ length: 70 }, (_, i) => `Line ${i + 1}: the plan for the weekend, written out so the document is long enough to scroll.`).join('\n\n');
        const up = await api('POST', `/api/agent/artifacts?session_id=${sid}`, text, { 'X-Artifact-Name': 'weekend.md', 'X-Artifact-Media-Type': 'text/markdown' });
        const hex = String((up.body && (up.body.digest || up.body.id || up.body.hex)) || '').replace(/^sha256:/, '').replace(/^coral:\/\/artifacts\//, '');
        if (up.status >= 300 || hex.length !== 64) throw new Error('upload: ' + JSON.stringify(up.body).slice(0, 200));
        const post = async (body, anchor) => { const r = await api('POST', `/api/artifacts/${hex}/comments`, { body, anchor, board: B }); if (r.status >= 300) throw new Error('comment: ' + JSON.stringify(r.body)); return r.body.id; };
        const far = await post('Far down: is Sunday right?', { quote: QUOTE });
        const whole = await post('The whole plan reads well.', { whole: true });
        const gone = await post('This line was cut.', { quote: 'A sentence that is not in the document any more' });

        for (const [tag, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`import(${S} + 'artifact_viewer.js').then(m => m.openArtifactViewer(${JSON.stringify(hex)}, { board: ${JSON.stringify(B)}, filename: 'weekend.md' })).then(() => true)`);
            await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]) .artifact-viewer-body') && document.querySelector('#artifact-viewer .artifact-viewer-body').textContent.includes('Line 70:')`, `${tag}: the document`, 15000);
            const openPanel = async () => {
                await waitFor(`!!document.querySelector('#artifact-viewer .ac-toggle:not([hidden])')`, `${tag}: the Comments button`, 15000);
                await ev(`(() => { const t = document.querySelector('#artifact-viewer .ac-toggle'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); return true; })()`);
                await waitFor(`document.querySelectorAll('#artifact-viewer .ac-card').length === 3`, `${tag}: the three comment cards`, 15000);
                await ev(framesJs(10));
            };
            await openPanel();
            // the doc's scroller, the commented text, and whether it is on screen and not under the sheet
            const where = `(() => { const body = document.querySelector('#artifact-viewer .artifact-viewer-body'), walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let n; while ((n = walk.nextNode()) && !n.nodeValue.includes(${JSON.stringify(QUOTE)})); if (!n) return { found: false };
                const i = n.nodeValue.indexOf(${JSON.stringify(QUOTE)}), r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${QUOTE.length}); const b = r.getBoundingClientRect();
                let sc = n.parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; const box = sc ? sc.getBoundingClientRect() : { top: 0, bottom: innerHeight };
                const top = document.elementFromPoint(Math.min(b.left + 8, innerWidth - 1), b.top + b.height / 2), a = document.activeElement;
                const hl = window.CSS && CSS.highlights && CSS.highlights.get('ac-flash');
                return { found: true, inView: b.top >= Math.max(0, box.top) && b.bottom <= Math.min(innerHeight, box.bottom), uncovered: !!top && body.contains(top), scrollTop: sc ? Math.round(sc.scrollTop) : -1, focusInDoc: !!a && (a === body || body.contains(a)), flash: !!hl && hl.size > 0 }; })()`;
            const scrollDocTop = `(() => { const body = document.querySelector('#artifact-viewer .artifact-viewer-body'); let sc = body; while (sc && !(sc.scrollHeight > sc.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; if (sc) sc.scrollTop = 0; return true; })()`;
            // the jump scrolls smoothly (instant under reduced motion): read the place once the scroller has stopped
            const settle = async what => waitFor(`(() => { const body = document.querySelector('#artifact-viewer .artifact-viewer-body'); let sc = body; while (sc && !(sc.scrollHeight > sc.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement; const t = sc ? sc.scrollTop : 0, w = window.__acSettle || (window.__acSettle = { t: -1, n: 0 }); if (t === w.t) w.n++; else { w.t = t; w.n = 0; } return w.n >= 8; })()`, `${tag}: ${what}: the document stops scrolling`, 15000).then(() => ev(`delete window.__acSettle; true`));
            const clickCard = async id => {
                const p = await ev(`(() => { const q = document.querySelector('#artifact-viewer .ac-card[data-id="${id}"] .ac-quote'); q.scrollIntoView({ block: 'nearest' }); const b = q.getBoundingClientRect(); return { x: b.left + Math.min(20, b.width / 2), y: b.top + b.height / 2 }; })()`);
                if (mobile) { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
                else { await Input.dispatchMouseEvent({ type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 }); }
            };

            const before = await ev(where);
            check(before.found && !before.inView, `${tag}: the commented text starts off screen: ${JSON.stringify(before)}`);
            await clickCard(far);
            await ev(framesJs(4));
            const flashed = await ev(where); // the light is brief: read it at once
            await settle('the click');
            const jumped = await ev(where);
            const shots = process.env.CORAL_SCREENSHOT_DIR; // CORAL_SCREENSHOT_DIR saves a shot of each width after the click
            if (shots) { require('node:fs').mkdirSync(shots, { recursive: true }); require('node:fs').writeFileSync(`${shots}/comment-jump-${tag}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            check(jumped.inView && jumped.uncovered, `${tag}: a click on the card brings the commented text on screen, not under the sheet: ${JSON.stringify(jumped)}`);
            check(flashed.flash, `${tag}: the commented text is lit for a moment: ${JSON.stringify(flashed)}`);
            check(jumped.focusInDoc, `${tag}: the focus moves to the document: ${JSON.stringify(jumped)}`);

            // Enter on a focused card does the same
            await ev(scrollDocTop); await openPanel();
            const focused = await ev(`(() => { const c = document.querySelector('#artifact-viewer .ac-card[data-id="${far}"]'); c.focus(); return document.activeElement === c && c.tabIndex >= 0; })()`);
            check(focused, `${tag}: a comment card takes the keyboard focus (Tab reaches it)`);
            await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await settle('Enter');
            const keyed = await ev(where);
            check(keyed.inView && keyed.uncovered && keyed.focusInDoc, `${tag}: Enter on a focused card jumps the same way: ${JSON.stringify(keyed)}`);

            // a whole-document comment and one whose text is gone move nothing
            for (const [id, what] of [[whole, 'a whole-document comment'], [gone, 'a comment whose text is gone']]) {
                await ev(scrollDocTop); await openPanel();
                await clickCard(id); await ev(framesJs(30)); await settle(what);
                const still = await ev(where);
                check(still.scrollTop === 0, `${tag}: ${what} does not move the document: ${JSON.stringify(still)}`);
            }
            const said = await ev(`document.querySelector('#artifact-viewer .ac-card[data-id="${gone}"]').textContent`);
            check(/text changed/.test(said), `${tag}: the comment whose text is gone says so: ${said.slice(0, 200)}`);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
        }
    } finally {
        if (sname) await api('POST', `/api/sessions/live/${encodeURIComponent(sname)}/kill`, { session_id: sid, agent_type: 'terminal' }).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close();
    }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('artifact_comment_jump_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
