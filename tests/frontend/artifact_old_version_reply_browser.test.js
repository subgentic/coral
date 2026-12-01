// Task #23165 (the Operator, 2026-11-30: "Confusing for users"): on v2 of a file, a reply to a comment carried over from v1 failed after the person typed it, with a red "that comment cannot be
// replied to": the comments panel kept the reply as a draft of v2, and v1's thread is not on v2. A reply in an earlier version's thread now goes to that thread on its own version, as a reply
// does outside a review: the composer says so before it is sent, no error, the reply shows under the thread at once, and the server has it in v1's thread. A real isolated server: v1 with a
// comment, v2 published as its new version, the viewer on v2. 1280 (the docked panel) and 390 (the phone's sheet).
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const B = 'oldreply-' + Date.now().toString(36), failures = [], check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const S = `(window.__coralStatic || '/static/')`;
    const QUOTE = 'Ship the pricing page on Friday';
    let sid = '', sname = '';
    const guard = await guardSettings(); // the first comment on a computer makes its comment identity: put back at the end
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Plan Writer' });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
        if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Plan Writer', job_title: 'Writer', session_name: sname });
        const hexOf = up => String((up.body && (up.body.digest || up.body.id || up.body.hex)) || '').replace(/^sha256:/, '').replace(/^coral:\/\/artifacts\//, '');
        const upload = async (name, text, previous) => { const up = await api('POST', `/api/agent/artifacts?session_id=${sid}`, text, { 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown', ...(previous ? { 'X-Artifact-New-Version-Of': previous } : {}) }); const hex = hexOf(up); if (up.status >= 300 || hex.length !== 64) throw new Error('upload: ' + JSON.stringify(up.body).slice(0, 200)); return hex; };

        for (const [tag, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            const name = `plan-${tag}.md`, REPLY = `Yes, Friday still works for the ${tag} plan.`;
            const v1 = await upload(name, `# Plan (${tag})\n\n${QUOTE}, with the team behind it.\n\nThe first step is the folder.\n`);
            const c1 = await api('POST', `/api/artifacts/${v1}/comments`, { body: 'Is Friday right?', anchor: { quote: QUOTE }, board: B });
            if (c1.status >= 300) throw new Error('comment: ' + JSON.stringify(c1.body));
            const parent = c1.body.id;
            const v2 = await upload(name, `# Plan (${tag})\n\n${QUOTE}, with the team behind it.\n\nThe first step is the folder, then the details.\n`, v1);

            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`import(${S} + 'artifact_viewer.js').then(m => m.openArtifactViewer(${JSON.stringify(v2)}, { board: ${JSON.stringify(B)}, filename: ${JSON.stringify(name)} })).then(() => true)`);
            await waitFor(`(document.querySelector('#artifact-viewer:not([hidden]) .artifact-viewer-body')?.textContent || '').includes('then the details')`, `${tag}: v2 is open`, 15000);
            await waitFor(`!!document.querySelector('#artifact-viewer .ac-toggle:not([hidden])')`, `${tag}: the Comments button`, 15000);
            await ev(`(() => { const t = document.querySelector('#artifact-viewer .ac-toggle'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); return true; })()`);
            const card = `document.querySelector('#artifact-viewer .ac-card[data-id="${parent}"]')`;
            await waitFor(`!!${card}?.querySelector('.ac-replybox')`, `${tag}: v1's comment, carried onto v2, offers Reply`, 15000);
            await ev(`${card}.querySelector('.ac-replybox').click(); true`);
            await waitFor(`!!${card}?.querySelector('.ac-composer textarea')`, `${tag}: the reply box`, 5000);
            await ev(`${card}.querySelector('.ac-composer textarea').focus(); true`); await Input.insertText({ text: REPLY });
            const before = await ev(`(() => { const f = ${card}.querySelector('.ac-composer'); return { note: (f.querySelector('.ac-old-reply-note')?.textContent || ''), thread: (${card}.querySelector('.ac-old-thread')?.textContent || ''), buttons: [...f.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => b.textContent.trim()) }; })()`);
            console.log(`${tag} composer ` + JSON.stringify(before));
            check(/^Written on version 1, before this one\. Your reply is added to this comment, on version 1\.$/.test(before.thread) && /posts to that thread now/.test(before.note) && /not kept with your drafts/.test(before.note), `${tag}: before sending, the reply box says the thread is on v1 and the reply goes there now, not with the drafts: ${JSON.stringify(before)}`);
            const shot = async what => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; require('node:fs').mkdirSync(dir, { recursive: true }); require('node:fs').writeFileSync(`${dir}/old-version-reply-${what}-${tag}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; // CORAL_SCREENSHOT_DIR: the reply box, then the thread after Save
            await ev(`${card}.scrollIntoView({ block: 'center' }); true`); await shot('typed');
            await ev(`${card}.querySelector('.ac-composer .ac-send').click(); true`);
            await ev(framesJs(10));
            await waitFor(`!${card}?.querySelector('.ac-composer') || !!document.querySelector('#artifact-viewer .ac-error:not([hidden])')`, `${tag}: the reply is saved or refused`, 10000).catch(() => {});
            const after = await ev(`(() => { const e = [...document.querySelectorAll('#artifact-viewer .ac-error')].find(x => !x.hidden && x.textContent.trim()); return { error: e ? e.textContent.trim() : '', composer: !!${card}?.querySelector('.ac-composer'), typed: ${card}?.querySelector('.ac-composer textarea')?.value || '' }; })()`);
            console.log(`${tag} after ` + JSON.stringify(after));
            check(!after.error, `${tag}: no refusal after the person typed a reply: ${JSON.stringify(after)}`);
            await waitFor(`(${card}?.textContent || '').includes(${JSON.stringify(REPLY)}) && !${card}.querySelector('.ac-composer')`, `${tag}: the reply shows under the thread at once`, 10000).catch(e => failures.push(e.message));
            await shot('saved');
            const onV1 = await api('GET', `/api/artifacts/${v1}/comments?board=${B}`);
            const kept = (onV1.body?.comments || []).find(c => c.parent_id === parent && c.body === REPLY);
            check(!!kept, `${tag}: the server keeps the reply in v1's thread: ${JSON.stringify((onV1.body?.comments || []).map(c => [c.id, c.parent_id, c.body]))}`);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
        }
    } finally {
        if (sname) await api('POST', `/api/sessions/live/${encodeURIComponent(sname)}/kill`, { session_id: sid, agent_type: 'terminal' }).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close();
    }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('artifact_old_version_reply_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
