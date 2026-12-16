// Esc in a comment box keeps what was typed (task #26952, beta walk #26630 M2: "Esc in the Needs you comment box closes the review window and throws away the typed text"). On a real file for review, at 1280 and 390,
// for each box a person can type in (the whole document, a passage, a reply, an edit, What should change?): the first Esc leaves the box with its words, the second closes the window, and the file opened again shows the
// words in that box. Another file opened in between does not show them. Cancel still drops them.
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards, killSessions } = require('./helpers/board_cleanup');
const { guardSettings } = require('./helpers/settings_guard');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, B = 'esc-' + Date.now().toString(36), failures = [], check = require('./helpers/browser_check')(failures), shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const key = async (k, code) => { for (const type of ['keyDown', 'keyUp']) await Input.dispatchKeyEvent({ type, key: k, code: k, windowsVirtualKeyCode: code }); await ev(framesJs(3)); };
    const esc = () => key('Escape', 27);
    const guard = await guardSettings();
    let sid = null, sname = null;
    const V = `document.querySelector('#artifact-viewer:not([hidden])')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 800, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!sid) {
                const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Esc Writer' });
                sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name; if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
                await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Esc Writer', job_title: 'Writer', session_name: sname });
            }
            const upload = async name => { const up = await api('POST', `/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this%3F`, `# ${name} ${Date.now()}\n\nShip on Friday.\n\nThe owner is Sam.\n`, { 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown' }); if (up.status >= 300) throw new Error(JSON.stringify(up)); return String(up.body.uri || up.body.id).match(/[0-9a-f]{64}/)[0]; };
            const hex = await upload(`esc-a-${w}.md`), other = await upload(`esc-b-${w}.md`);
            const posted = await api('POST', `/api/artifacts/${hex}/comments?board=${B}`, { body: 'Is Friday firm?', anchor: { whole: true } }); check(posted.status < 300, `${w}: a comment to reply to`);
            const open = async id => {
                await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${id}', { filename: 'esc.md', board: '${B}' })).then(() => true)`);
                await waitFor(`!!${V}?.querySelector('.artifact-review-approve:not([hidden]):not(:disabled)') && !${V}.dataset.contentPending && !!${V}.querySelector('.ac-panel .ac-composer, .ac-panel .ac-whole')`, `${w}: the file is open with its comments`, 15000); await ev(framesJs(5));
            };
            const sheet = async () => { await ev(`(() => { const p = ${V}.querySelector('.ac-panel'); if (!p.classList.contains('ac-sheet-open')) [...${V}.querySelectorAll('button')].find(b => /^Comments/.test(b.getAttribute('aria-label') || b.textContent))?.click(); return true; })()`); await ev(framesJs(5)); };
            const press = sel => ev(`(() => { const b = ${V}.querySelector(${JSON.stringify(sel)}); b?.click(); return !!b; })()`);
            const byText = word => ev(`(() => { const b = [...${V}.querySelectorAll('.ac-card button')].find(x => (x.getAttribute('aria-label') || x.textContent).trim().startsWith('${word}')); b?.click(); return !!b; })()`);
            const kinds = {
                'whole document': { box: '.ac-composer .ac-input', start: async () => { await sheet(); if (!(await ev(`!!${V}.querySelector('.ac-composer')`))) await press('.ac-whole'); } },
                passage: { box: '.ac-composer .ac-input', quote: true, start: async () => {
                    if (mobile) { // no keyboard: the words are selected, then the Comment button over them
                        await ev(`(() => { const p = [...${V}.querySelectorAll('.artifact-viewer-body p')].find(x => /Friday/.test(x.textContent)), r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); return true; })()`);
                        await waitFor(`!!document.querySelector('.ac-selbtn') && !document.querySelector('.ac-selbtn').hidden`, `${w}: Comment on the selection`, 5000); await ev(`document.querySelector('.ac-selbtn').click(); true`); await ev(framesJs(5)); return;
                    }
                    await ev(`${V}.querySelector('.artifact-viewer-body').focus(); true`); await key('Enter', 13); await key('Enter', 13); } },
                reply: { box: '.ac-card .ac-composer .ac-input', start: async () => { await sheet(); await press('.ac-card .ac-replybox'); } },
                edit: { box: '.ac-card .ac-composer .ac-input', start: async () => { await sheet(); await byText('Edit'); } },
                'What should change?': { box: '#artifact-review-text', start: () => press('.artifact-review-changes') },
            };
            for (const [kind, k] of Object.entries(kinds)) {
                const at = `${w} ${kind}`, words = `kept ${kind}`, box = `${V}?.querySelector(${JSON.stringify(k.box)})`;
                await open(hex); await k.start();
                if (!(await waitFor(`!!${box} && ${box}.getClientRects().length > 0`, at + ': the box', 5000).then(() => true, () => false))) { check(false, `${at}: the box opens`); continue; }
                await ev(`${box}.focus(); ${box}.select(); true`); await Input.insertText({ text: words }); await ev(framesJs(3));
                await esc();
                check(await ev(`!!${V} && ${box}?.value === ${JSON.stringify(words)}`), `${at}: the first Esc keeps the window and the words`);
                check(await ev(`document.activeElement !== ${box} && !!${V}?.contains(document.activeElement)`), `${at}: the first Esc leaves the box, and the focus stays in the window`);
                if (kind === 'whole document') await shot(`esc-first-${w}`);
                for (let i = 0; i < 2 && await ev(`!!${V}`); i++) await esc(); // a phone's sheet is a layer of its own: it may take one more
                check(await ev(`!${V}`), `${at}: Esc again closes the window`);
                if (await ev(`!!${V}`)) await ev(`${V}.querySelector('.artifact-viewer-close').click(); true`);
                await open(other);
                check(await ev(`![...${V}.querySelectorAll('textarea')].some(t => t.value.trim())`), `${at}: another file does not show the words`);
                await ev(`${V}.querySelector('.artifact-viewer-close').click(); true`);
                await open(hex);
                check(await waitFor(`${box}?.value === ${JSON.stringify(words)} && ${box}.getClientRects().length > 0`, at + ': back', 5000).then(() => true, () => false), `${at}: opened again, the words are in the box`);
                if (k.quote) check(await ev(`/\\S/.test(${V}?.querySelector('.ac-composer .ac-quote')?.textContent || '')`), `${at}: and still on their passage`);
                if (kind === 'whole document') await shot(`esc-again-${w}`);
                await press(kind === 'What should change?' ? '.artifact-review-cancel' : '.ac-composer .ac-cancel');
                await ev(`${V}?.querySelector('.artifact-viewer-close').click(); true`);
                await open(hex);
                check(await ev(`![...${V}.querySelectorAll('textarea')].some(t => t.value.trim())`), `${at}: Cancel drops them`);
                await ev(`${V}.querySelector('.artifact-viewer-close').click(); true`);
            }
        }
    } finally {
        if (sid) await killSessions(ev, [{ id: sid, name: sname, type: 'terminal' }]).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('review_esc_keeps_comment: ok');
})().catch(e => { console.error(e); process.exit(1); });
