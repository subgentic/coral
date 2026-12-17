// Task #27072 (UI Accessibility's SHOULD on task #27054): the side panel Board's own anchoring is off (task #27054), so a picture that arrives after the list is drawn
// (slow, or the page before loaded on scroll-up) above the row the reader is on must not push that row: the Chat (oldest first, pictures in the posts above) and the
// Table (newest first, an opened row above with its picture). The pictures are held back by the test and sent once the reader is in place. 390 and 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { framesJs, coralReady } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const BASE = require('./test_base').BASE;
const S = "(window.__coralStatic || '/static/')";
const HEX = i => 'c'.repeat(62) + String(i).padStart(2, '0'); // a file of its own per picture, so none comes from another's cache
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#4a7"/></svg>').toString('base64');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch } = client;
    const B = 'latepics-' + Date.now().toString(36), problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const api = async (p, body) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(r.status < 300, `${p}: ${r.status}`); return r.json().catch(() => ({})); };
    const MSGS = '#board-panel-msgs', ROWS = `document.querySelectorAll('${MSGS} > .mb-message[data-message-id]')`;
    // the pictures: held while `hold`, then all sent
    let hold = true; const held = [];
    const send = id => Fetch.fulfillRequest({ requestId: id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/svg+xml' }, { name: 'Cache-Control', value: 'no-store' }], body: SVG }).catch(() => {});
    safePaused(client, ({ requestId }) => { if (hold) held.push(requestId); else return send(requestId); });
    const release = async () => { hold = false; for (const id of held.splice(0)) await send(id); };
    const reading = () => ev(`(() => { const s = document.querySelector('${MSGS}'), top = s.getBoundingClientRect().top; const r = [...${ROWS}].find(x => x.getBoundingClientRect().top >= top); return r ? { id: r.dataset.messageId, y: Math.round(r.getBoundingClientRect().top - top), st: Math.round(s.scrollTop) } : null; })()`);
    const at = id => ev(`(() => { const s = document.querySelector('${MSGS}'), r = s.querySelector('.mb-message[data-message-id="${id}"]'); return r ? { y: Math.round(r.getBoundingClientRect().top - s.getBoundingClientRect().top), st: Math.round(s.scrollTop) } : null; })()`);
    const PICS = `[...document.querySelectorAll('${MSGS} .mb-message-body img, ${MSGS} img.mb-attachment-thumb')]`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Fetch.enable({ patterns: [{ urlPattern: `*/api/artifacts/cccccccc*`, requestStage: 'Request' }] });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        for (let i = 0; i < 40; i++) await api(`/api/board/${B}/messages`, { subscriber_id: 'Writer', content: `Post ${i}: ${'the next slice is ready for the gate. '.repeat(i === 20 ? 7 : 1 + (i % 3))}${i % 4 === 0 ? `\n\n![shot ${i}](coral://artifacts/${HEX(i)})` : ''}${i === 20 ? '\n\nNotes after the picture.' : ''}` });
        for (const [w, h, mobile, dock] of [[390, 844, true, 390], [1280, 900, false, 420]]) for (const scenario of ['chat', 'table', 'clipped', 'below', 'attachment', 'resize']) {
            const view = scenario === 'table' ? 'table' : 'chat';
            const what = `${w} ${scenario}${view === 'table' ? ', an opened row above' : ''}`;
            hold = true;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            if (scenario === 'attachment') {
                // Only an inbound post carries attachments. Use the same post and real thumbnail renderer,
                // replacing its inline picture with the file in the incoming envelope (#27466).
                await ev(`(() => {
                    const original = window.fetch.bind(window);
                    window.fetch = async (url, options) => {
                        const response = await original(url, options);
                        if (new URL(url.url || url, location.href).pathname !== '/api/board/${B}/messages/all') return response;
                        const data = await response.clone().json();
                        const post = data.messages.find(m => m.content.startsWith('Post 20:'));
                        if (!post) return response;
                        post.content = post.content.split('![shot')[0].trim();
                        post.external = { direction: 'inbound', server_id: 'remote', attachments: [
                            { id: '${HEX(20)}', name: 'shot.svg', media_type: 'image/svg+xml' }
                        ] };
                        return Response.json(data);
                    };
                    return true;
                })()`);
            }
            await ev(`(async () => { const view = document.getElementById('live-session-view'); if (view) view.style.display = ''; try { localStorage.setItem('coral.board.view', '${view}'); } catch {}
                let p = document.getElementById('agentic-panel-board'); if (!p) { p = document.createElement('div'); p.id = 'agentic-panel-board'; } document.body.append(p); p.classList.add('active'); p.hidden = false;
                p.style.cssText = 'display:flex;flex-direction:column;position:fixed;top:0;right:0;bottom:0;width:${dock}px;z-index:50;background:var(--bg-primary)';
                (await import(${S} + 'render.js')).showBoardChatTab('${B}'); return true; })()`);
            await waitFor(`${ROWS}.length >= 30`, `${what}: the panel's rows`, 20000);
            await waitFor(`(() => { const s = document.querySelector('${MSGS}'); if (s.scrollHeight !== window.__h) { window.__h = s.scrollHeight; window.__hAt = Date.now(); } return Date.now() - window.__hAt > 800; })()`, `${what}: the rows settle`, 15000);
            if (view === 'table') { // open the 3 newest rows with a picture (the top of the newest-first list): their pictures are above the reader
                await ev(`(() => { let n = 0; for (const r of ${ROWS}) { if (n >= 3) break; if (/!\\[|shot/.test(r.textContent) || r.querySelector('img, .mb-message-body img')) { r.querySelector('.mb-row-toggle')?.click(); n++; } } return n; })()`);
                await ev(framesJs(5));
            }
            await ev(`(() => { const s = document.querySelector('${MSGS}'); s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.5); return true; })()`); await ev(framesJs(5));
            // In the same clipped post, read either just past the picture or in the text before it.
            // In both positions the next post also starts in view (#27113, #27462).
            let textRow;
            if (['clipped', 'below', 'attachment'].includes(scenario)) {
                const below = scenario !== 'clipped';
                const id = await ev(`(() => {
                    const s = document.querySelector('${MSGS}'), img = ${PICS}[5], r = img.closest('.mb-message');
                    const y = ${below} ? r.querySelector('.mb-message-body').getBoundingClientRect().top + 12 : img.getBoundingClientRect().top + 4;
                    s.scrollTop += y - s.getBoundingClientRect().top;
                    return r.dataset.messageId;
                })()`);
                await ev(framesJs(5));
                check(await ev(`(() => {
                    const box = document.querySelector('${MSGS}').getBoundingClientRect(), img = ${PICS}[5];
                    const row = img.closest('.mb-message'), r = row.getBoundingClientRect();
                    return (${scenario !== 'attachment'} || (img.matches('.mb-attachment-thumb') && !img.closest('.mb-message-body'))) &&
                        r.top < box.top && r.bottom > box.top && !img.complete &&
                        row.nextElementSibling.getBoundingClientRect().top < box.bottom &&
                        (${below} ? img.getBoundingClientRect().top > box.top + 30 : img.getBoundingClientRect().top < box.top);
                })()`), `${what}: the clipped post has a pending picture on the expected side of the reading position`);
                if (below) textRow = { id, ...await at(id) };
            }
            if (scenario === 'resize') {
                // Only text rows rewrap. The picture rows alone cannot signal this panel resize.
                await ev(`(() => {
                    for (const img of ${PICS}) img.closest('.mb-message').style.width = '240px';
                    return true;
                })()`);
                await ev(framesJs(5));
                const prior = await reading();
                await ev(`document.getElementById('agentic-panel-board').style.width = '${dock - 85}px'`);
                await ev(framesJs(5));
                const moved = await at(prior.id);
                check(Math.abs(moved.y + moved.st - prior.y - prior.st) > 2, `${what}: text rewrapped before the pictures arrived`, { prior, moved });
            }
            const before = textRow || await reading();
            const pics = await ev(`(() => { const s = document.querySelector('${MSGS}').getBoundingClientRect().top; const p = ${PICS}; return { all: p.length, above: p.filter(i => i.getClientRects().length && i.getBoundingClientRect().top < s).length, loaded: p.filter(i => i.complete && i.naturalWidth).length, held: ${held.length} }; })()`);
            if (!before || before.st < 200) { problems.push(`${what}: the panel did not scroll ${JSON.stringify(before)}`); continue; }
            await release();
            await waitFor(`(() => { const p = document.querySelector('${MSGS}').getBoundingClientRect(); return ${PICS}.filter(i => i.getClientRects().length && i.getBoundingClientRect().top < p.bottom && i.getBoundingClientRect().bottom > p.top - 800).every(i => i.complete && i.naturalWidth); })()`, `${what}: the pictures near the reader arrive`, 10000, `({ held: ${held.length}, pics: ${PICS}.slice(0, 4).map(i => [i.getAttribute('src'), i.complete, i.naturalWidth]) })`); // lazy pictures far from the view load only when near
            await ev(framesJs(10));
            if (scenario === 'attachment') {
                check(await ev(`${PICS}[5].naturalWidth > 0 && ${PICS}[5].getBoundingClientRect().height > 0`), `${what}: the thumbnail loaded`);
            }
            const after = await at(before.id);
            console.log(`MEASURE ${what}: pictures ${JSON.stringify(pics)}; row ${before.id} at ${before.y} -> ${after?.y} px (scrollTop ${before.st} -> ${after?.st})`);
            check(pics.above > 0, `${what}: a picture waits above the reader`, pics);
            check(after && Math.abs(after.y - before.y) <= 2, `${what}: the row the reader is on stays in place as late pictures load`, { before, after });
        }
        assert.deepEqual(problems, [], 'late pictures do not push the side panel Board reader');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS late pictures above the reader do not move the row in view');
})().catch(e => { console.error(e); process.exit(1); });
