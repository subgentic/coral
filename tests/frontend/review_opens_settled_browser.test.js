// Task #26939 (the Operator: "it seems to open a bunch of different modals before settling on the final one"): a review opens in its final size and layout at once. From the click on a Needs-you row
// to settled, exactly one review window mounts, and every frame it is visible in has the same box (size and position), the same header height and the same layout marks. Loading happens inside
// that frame. Each review kind at 1280 and 390: a Markdown file, a plan, a picture, an HTML page, a file at v2, and Compare v1/v2 pressed in that window (the box holds while the comparison draws).
// Builds on QA Engineer's probe from task #26936 (a MutationObserver on dialogs), with the box read every animation frame.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
// The marks that give the window its shape: its size (full screen, a picture's taller box, the comments column's width, a version series' width) and its layout (the review's header, toolbar and comments).
// The opening stage (av-opening) is not one: it hides what is still loading in place, inside the same box.
const MARKS = ['av-fullscreen', 'is-image', 'is-markdown', 'ac-on', 'vc-on', 'av-keep-wide', 'av-draft-document'];
const ATTRS = ['data-document-review', 'data-review-pending'];
// A slow link (a Hub, a remote computer): while a review opens, each read the window makes answers on its own, 250 ms after the one before, so every stage of the open is on screen for a while.
const INSTR = `(() => { if (window.__so) return; const m = window.__so = { on: false, frames: [], headers: [], dialogs: [], n: 0 };
    const origFetch = window.fetch.bind(window);
    window.fetch = async (u, o) => { if (m.on && /\\/api\\//.test(String(u && u.url || u)) && !/POST|PUT|DELETE|PATCH/i.test((o && o.method) || '')) await new Promise(r => setTimeout(r, Math.min(1500, 250 * ++m.n))); return origFetch(u, o); }; // sleep-ok: the slow link under test, each read later than the last
    const sel = 'dialog, [role=dialog], .modal, .modal-content';
    new MutationObserver(list => { if (!m.on) return; for (const r of list) for (const n of r.addedNodes) if (n.nodeType === 1 && (n.matches(sel) || n.querySelector(sel))) m.dialogs.push((n.id ? '#' + n.id : '') + ' ' + n.className); }).observe(document.documentElement, { childList: true, subtree: true });
    const frame = () => { const v = document.querySelector('#artifact-viewer');
        if (!v || v.hidden || getComputedStyle(v).visibility === 'hidden') return null;
        const c = v.querySelector('.artifact-viewer-content'), h = v.querySelector('.artifact-viewer-header'), r = c.getBoundingClientRect(), hr = h ? h.getBoundingClientRect() : { height: 0 };
        const b = v.querySelector('.artifact-viewer-body'), br = b ? b.getBoundingClientRect() : { x: 0, y: 0, width: 0 }; // where the document sits: a toolbar row or a comments column arriving late moves it
        const marks = ${JSON.stringify(MARKS)}.filter(k => v.classList.contains(k)).concat(${JSON.stringify(ATTRS)}.filter(a => v.hasAttribute(a)));
        const parts = h ? [...h.querySelectorAll(':scope > *, :scope > * > *')].filter(e => e.getClientRects().length).map(e => { const q = e.getBoundingClientRect(); return (getComputedStyle(e).visibility === 'hidden' ? '~' : '') + (e.className || e.tagName).toString().split(' ')[0] + '@' + Math.round(q.x) + ',' + Math.round(q.y) + '+' + Math.round(q.width) + 'x' + Math.round(q.height); }).join(' ') + ' pad ' + getComputedStyle(h).padding : '';
        const main = v.querySelector('.artifact-viewer-main'), sides = main ? [...main.children].filter(e => e.getClientRects().length).map(e => { const q = e.getBoundingClientRect(); return (e.className || e.tagName).toString().split(' ')[0] + '@' + Math.round(q.x) + '+' + Math.round(q.width); }).join(' ') : '';
        m.parts = parts + ' | main ' + (main ? [main.clientWidth, main.scrollWidth, main.clientHeight, main.scrollHeight].join('/') + ' ' : '') + sides; // what the header and the main row hold, said with a failure
        return 'box ' + [r.x, r.y, r.width, r.height].map(Math.round).join(',') + ' header ' + Math.round(hr.height) + ' body ' + [br.x, br.y, br.width].map(Math.round).join(',') + ' main ' + Math.round(main ? main.getBoundingClientRect().height : 0) + ' [' + marks.join(' ') + ']'; };
    const tick = () => { if (m.on) { const f = frame(); if (f && m.frames[m.frames.length - 1] !== f) { m.frames.push(f); m.headers.push(m.parts); } } requestAnimationFrame(tick); }; tick(); })()`; // raf-ok: the box is read on every frame the window draws; the page is shown (CDP), and settled waits use waitFor

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'so-' + Date.now().toString(36), failures = [];
    const check = require('./helpers/browser_check')(failures);
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    let sid = '', sname = '', token = '', standIn = null;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        // A stand-in agent with its own token: its uploads count in its own hourly window, not the shared token-less one the other suites on this server use (100 an hour).
        standIn = await launchStandIn(async (m, p, b) => { const r = await api(m, p, b); return { status: r.status, data: r.body }; }, { displayName: 'Settled Probe' });
        sid = standIn.sid; sname = standIn.name; token = standIn.token;
        if (!sid || !token) throw new Error('no stand-in: ' + standIn.diag);
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Settled Probe', job_title: 'Writer', session_name: sname });
        // returns [status, digest]; previous: the digest this upload is the next version of
        const upload = (name, type, body, previous) => ev(`(() => { const body = ${type === 'image/png' ? `Uint8Array.from(atob(${JSON.stringify(PNG)}), c => c.charCodeAt(0))` : JSON.stringify(body)};
            return fetch(${JSON.stringify(`/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this%3F`)}, { method: 'POST', headers: { 'X-Coral-Session-Token': ${JSON.stringify(token)}, 'X-Artifact-Name': ${JSON.stringify(name)}, 'X-Artifact-Media-Type': ${JSON.stringify(type)}${previous ? `, 'X-Artifact-New-Version-Of': ${JSON.stringify(previous)}` : ''} }, body })
                .then(async r => { const d = await r.json().catch(() => ({})); return [r.status, String(d.digest || d.hex || d.id || '').replace(/^sha256:/, '')]; }); })()`);
        const KINDS = [
            { kind: 'md', ext: 'md', type: 'text/markdown', text: s => `# ${s}\n\nA review.\n` },
            { kind: 'plan', name: s => `plan-goal-${s.length}${Date.now() % 1000}.md`, type: 'text/markdown', text: s => `# Plan ${s}\n\n1. Build it.\n` },
            { kind: 'picture', ext: 'png', type: 'image/png' },
            { kind: 'html', ext: 'html', type: 'text/html', text: s => `<!DOCTYPE html><title>${s}</title><h1>${s}</h1><p>A page.</p>` },
            { kind: 'v2', ext: 'md', type: 'text/markdown', text: s => `# ${s}\n\nversion ${Date.now()}\n`, versions: 2, compare: true },
        ];
        const only = (v, list) => !process.env[v] || process.env[v].split(',').includes(String(list)); // SO_WIDTHS=390 SO_KINDS=md: a part of the run, while working on it
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]].filter(([w]) => only('SO_WIDTHS', w))) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(INSTR);
            for (const k of KINDS.filter(k => only('SO_KINDS', k.kind))) {
                const stem = `so-${w}-${k.kind}-${Date.now().toString(36)}`, name = k.name ? k.name(stem) : `${stem}.${k.ext}`;
                const keysBefore = await ev(`[...document.querySelectorAll('${T} .nl-row.nl-file')].map(r => r.closest('[data-key]')?.dataset.key || r.dataset.needsKey || r.textContent)`);
                let previous = '';
                for (let v = 1; v <= (k.versions || 1); v++) { const [st, hex] = await upload(name, k.type, k.text ? k.text(stem) : '', previous); if (st >= 300) throw new Error(`upload ${name}: ${st}`); previous = hex; }
                await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true, () => true)`);
                await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
                const row = k.name // a plan's row says the goal (or Plan), not its file name: it is the one row that was not there before the upload
                    ? `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => !${JSON.stringify(keysBefore)}.includes(r.closest('[data-key]')?.dataset.key || r.dataset.needsKey || r.textContent) && /Plan/.test(r.textContent))`
                    : `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.textContent.includes(${JSON.stringify(stem)}))`;
                await waitFor(`!!(${row})`, `row ${name}`, 20000);
                await ev(`(() => { const m = window.__so; m.frames = []; m.headers = []; m.dialogs = []; m.n = 0; localStorage.removeItem('coral.review.view'); m.on = true; (${row}).querySelector('.nl-file-open').click(); return true; })()`);
                if (process.env.SO_STRIP) { // a frame strip of the open for the Operator's before/after: a picture every 200 ms from the click
                    const fs = require('node:fs'), path = require('node:path'); fs.mkdirSync(process.env.SO_STRIP, { recursive: true });
                    for (let t = 0; t <= 4000; t += 250) { const at = Date.now(); const { data } = await client.Page.captureScreenshot({ format: 'jpeg', quality: 70, clip: { x: 0, y: 0, width: w, height: h, scale: mobile ? 0.6 : 0.4 } }); fs.writeFileSync(path.join(process.env.SO_STRIP, `${w}-${k.kind}-${String(t).padStart(4, '0')}.jpg`), Buffer.from(data, 'base64')); await sleep(Math.max(0, 250 - (Date.now() - at))); }
                }
                await waitFor(`(() => { const v = document.querySelector('#artifact-viewer:not([hidden])'), b = v?.querySelector('.artifact-review-approve:not([hidden])'); return !!(b && !b.disabled && !v.dataset.contentPending && !v.classList.contains('av-opening') && !v.classList.contains('av-toolbar-pending')); })()`, `${w} ${k.kind}: review ready`, 20000);
                await sleep(600); // sleep-ok: the watch window itself; comments, versions and sharing answer after the content: none of them may move the window
                const opened = await ev(`(() => { const m = window.__so; m.on = false; return { frames: m.frames.slice(), headers: m.headers.slice(), dialogs: m.dialogs.slice() }; })()`);
                console.log(`${w} ${k.kind}: ${opened.frames.length} shape(s)\n    ${opened.frames.join('\n    ')}`);
                const others = opened.dialogs.filter(d => !/artifact-viewer/.test(d));
                check(others.length === 0, `${w} ${k.kind}: no other window mounts while the review opens (saw: ${others.join(' | ')})`);
                check(opened.dialogs.length <= 1, `${w} ${k.kind}: exactly one review window mounts (saw ${opened.dialogs.length})`);
                check(opened.frames.length === 1, `${w} ${k.kind}: the review window opens in its final size and layout (it showed ${opened.frames.length} shapes:\n    ${opened.frames.map((f, i) => f + '\n      header: ' + opened.headers[i]).join('\n    ')})`);
                if (k.compare) { // Compare v1/v2: Changes draws what changed since v1 in the same window
                    const cmp = `document.querySelector('#artifact-viewer .vc-changes')`;
                    if (await ev(`!!(${cmp}) && (${cmp}).getClientRects().length > 0`)) {
                        const before = opened.frames[opened.frames.length - 1].replace(/ header .*$/, '');
                        await ev(`(() => { const m = window.__so; m.frames = []; m.n = 0; m.on = true; (${cmp}).click(); return true; })()`);
                        await waitFor(`!!document.querySelector('#artifact-viewer .vc-baseline:not([hidden])')`, `${w}: Changes since v1 draws`, 10000).catch(async e => { throw new Error(e.message + ': ' + await ev(`(document.querySelector('#artifact-viewer .vc-toolbar')?.outerHTML || 'no toolbar').slice(0, 1500)`)); }); await sleep(600); // sleep-ok: the watch window after Compare; the box must not move
                        const f = await ev(`(() => { const m = window.__so; m.on = false; return m.frames.slice(); })()`);
                        const boxes = [...new Set(f.map(x => x.replace(/ header .*$/, '')))];
                        check(boxes.every(b => b === before), `${w} v2: Compare with v1 keeps the window's box (${before} then:\n    ${f.join('\n    ')})`);
                    } else check(false, `${w} v2: the window offers Changes (Compare with v1)`);
                }
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`); await waitFor(`!document.querySelector('#artifact-viewer:not([hidden])')?.getClientRects().length`, `${w} ${k.kind}: closed`, 5000);
            }
        }
    } finally {
        if (standIn) await standIn.stop().catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('PASS');
})().catch(e => { console.error(e); process.exit(1); });
