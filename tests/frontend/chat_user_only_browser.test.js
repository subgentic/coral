// Task #30208 (goal #521, approach B): the chat header's "User messages only" toggle shows the messages people typed, read on the server (?user_only=1, one request a page), each with how many messages it
// leaves out and a way into the full chat at that place. Older pages load without the list jumping, a short page fills the window, the 30 messages around one open in the list's place, a computer that
// does not know the parameter (an ordinary page comes back) is filtered here in a few pages. 1280 and 390 px, isolated dev server, stubbed chat reads, no live agent.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

// 600 messages: a person's message every 10th, a Coral notice every 10th+3, the agent's turns between; each message has a key
const sparse = Array.from({ length: 600 }, (_, i) => {
    const m = i % 10 === 0 ? { type: 'user', content: `Person message ${i / 10}`, coral_notice: false }
        : i % 10 === 3 ? { type: 'user', content: `[Task #${i} (high)] a notice`, coral_notice: true }
        : { type: 'assistant', text: `Agent reply ${i}` };
    return { ...m, key: `k${i}`, timestamp: '2026-12-31T10:00:00Z' };
});
const few = Array.from({ length: 12 }, (_, i) => ({ type: i % 6 === 0 ? 'user' : 'assistant', ...(i % 6 === 0 ? { content: `Typed ${i / 6}`, coral_notice: false } : { text: `Reply ${i}` }), key: `f${i}` }));
const none = Array.from({ length: 6 }, (_, i) => ({ type: 'assistant', text: `Only the agent ${i}`, key: `n${i}` }));

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    let failed = 0;
    const check = (name, ok, detail = '') => { if (ok) console.log('PASS', name); else { failed++; console.log('FAIL', name, detail); } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [mode, width, height, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true], ['320', 320, 640, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            // the stub of a Coral that filters on the server (the harness's own mock answers the ordinary pages, as an older computer does)
            await ev(`(() => { Object.defineProperty(document, 'hidden', { get: () => false }); localStorage.setItem('coral-live-view-mode', 'chat');
                window.__uoReqs = [];
                const was = window.fetch;
                window.fetch = (url, opts) => {
                    const u = String(url), m = u.match(/^\\/api\\/sessions\\/live\\/([^/?]+)\\/chat\\?(.*)$/);
                    if (!m || !/(^|&)user_only=1(&|$)/.test(m[2]) || m[1] === 'legacy') { if (m) window.__uoReqs.push({ plain: true, name: m[1], q: m[2] }); return was(url, opts); }
                    const p = new URLSearchParams(m[2]), a = window.__m.byPathSeg(m[1]), all = a.msgs, limit = Math.min(Number(p.get('limit')) || 25, 100);
                    const end = p.has('before') ? Math.min(Number(p.get('before')), all.length) : all.length;
                    window.__uoReqs.push({ plain: false, name: m[1], before: p.get('before'), limit });
                    const found = []; let next = end;
                    for (let i = end - 1; i >= 0 && found.length < limit + 1; i--) if (all[i].type === 'user' && all[i].coral_notice === false) { found.unshift({ ...all[i], index: i, skipped_after: next - i - 1 }); next = i; }
                    const more = found.length > limit; if (more) found.shift();
                    const start = found.length ? found[0].index : 0;
                    return Promise.resolve(new Response(JSON.stringify({ messages: found, user_only: true, total: all.length, start, next_before: start, has_more: more }), { status: 200, headers: { 'content-type': 'application/json' } }));
                };
                window.__m.add('uo', 'uo', 0, { sleeping: false }); window.__m.agents['uo-id'].msgs = ${JSON.stringify(sparse)};
                window.__m.add('legacy', 'lg', 0, { sleeping: false }); window.__m.agents['legacy-id'].msgs = ${JSON.stringify(sparse)};
                window.__m.add('few', 'fw', 0, { sleeping: false }); window.__m.agents['few-id'].msgs = ${JSON.stringify(few)};
                window.__m.add('none', 'nn', 0, { sleeping: false }); window.__m.agents['none-id'].msgs = ${JSON.stringify(none)};
                return true; })()`);
            const select = name => ev(`window.selectLiveSession('${name}', 'claude', '${name}-id', 'local').then(() => true)`);
            const toggle = () => ev(mobile
                ? `(async () => { document.getElementById('phone-agent-more-btn').click(); await ${framesJs(2)}; document.querySelector('.phone-agent-menu [data-agent-action="chat-mine-btn"]').click(); return true; })()`
                : `document.getElementById('chat-mine-btn').click() || true`);
            const items = () => ev(`document.querySelectorAll('#chat-user-only .chat-uo-item').length`);
            await select('uo');
            await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble').length > 0`, `${mode}: the chat is drawn`, 10000);

            const headerFits = () => ev(`(() => {
                const head = document.querySelector('#live-session-view .terminal-header');
                return head.scrollWidth <= head.clientWidth + 1 && head.getBoundingClientRect().right <= innerWidth + 1;
            })()`);
            const appearance = () => ev(`(() => {
                const b = document.getElementById('chat-mine-btn'), style = getComputedStyle(b);
                return { width: b.offsetWidth, color: style.color, background: style.backgroundColor };
            })()`);
            const off = await appearance();
            check(mode + ': header fits', await headerFits());
            // the toggle
            if (!mobile) {
                await waitFor(`(b => b && b.getClientRects().length)(document.getElementById('chat-mine-btn'))`, `${mode}: the button shows in the chat header`, 6000);
                const b = await ev(`(() => {
                    const button = document.getElementById('chat-mine-btn'), r = button.getBoundingClientRect();
                    const find = document.getElementById('chat-find-btn').getBoundingClientRect();
                    return { pressed: button.getAttribute('aria-pressed'), name: button.getAttribute('aria-label'), title: button.title,
                        text: button.textContent.trim(), icon: !!button.querySelector('svg')?.getClientRects().length,
                        aligned: r.width === find.width && r.height === find.height && r.top === find.top && r.left >= find.right };
                })()`);
                check(mode + ': named icon matches Find', b.pressed === 'false' && b.name === 'User messages only' &&
                    b.title.includes(b.name) && b.title.includes('Shift+U') && !b.text && b.icon && b.aligned, JSON.stringify(b));
            } else {
                check(`${mode}: a phone has no toggle in the header`, await ev(`!document.getElementById('chat-mine-btn').getClientRects().length`));
            }
            await toggle();
            await waitFor(`document.querySelectorAll('#chat-user-only .chat-uo-item').length === 25`, `${mode}: the newest 25 of a person's messages`, 10000);
            check(mode + ': filtered header fits', await headerFits());
            if (!mobile) {
                await waitFor(`getComputedStyle(document.getElementById('chat-mine-btn')).backgroundColor !== ${JSON.stringify(off.background)}`, 'pressed background after transition');
                const active = await appearance();
                check(mode + ': pressed icon highlighted without resizing', active.width === off.width &&
                    (active.color !== off.color || active.background !== off.background), JSON.stringify({off, active}));
            }
            const on = await ev(`(() => { const p = document.getElementById('chat-user-only'), c = document.getElementById('live-history-messages');
                return { pressed: document.getElementById('chat-mine-btn').getAttribute('aria-pressed'), chatShown: c.getClientRects().length > 0,
                    texts: [...p.querySelectorAll('.chat-uo-item .message-text')].map(x => x.textContent.trim()), hidden: [...p.querySelectorAll('.chat-uo-context')].slice(-2).map(b => b.textContent),
                    labels: [...new Set([...p.querySelectorAll('.role-label')].map(x => x.textContent))], older: !p.querySelector('.chat-uo-older').hidden,
                    reqs: window.__uoReqs.filter(r => !r.plain).length, plainReqs: window.__uoReqs.filter(r => r.plain && /user_only/.test(r.q)).length,
                    nodes: p.querySelectorAll('*').length, scrolledToEnd: Math.abs(p.scrollHeight - p.scrollTop - p.clientHeight) < 4 }; })()`);
            check(`${mode}: the toggle says it is on and the chat is out of the way`, on.pressed === 'true' && !on.chatShown, JSON.stringify(on));
            check(`${mode}: the page is the newest 25 of the 60 messages people typed, oldest first, as text`, on.texts.length === 25 && on.texts[0] === 'Person message 35' && on.texts[24] === 'Person message 59', JSON.stringify(on.texts.slice(0, 2)));
            check(`${mode}: each says how many messages it leaves out and offers the context`, on.hidden[1] === '9 messages hidden · Show in context', JSON.stringify(on.hidden));
            check(`${mode}: the sender is attributed ("You")`, on.labels.join() === 'You', JSON.stringify(on.labels));
            check(`${mode}: one request for the page, older messages on offer, drawn at the bottom`, on.reqs === 1 && on.older && on.scrolledToEnd, JSON.stringify(on));
            check(`${mode}: only the person's messages are drawn: no agent reply and no notice`, await ev(`!document.querySelector('#chat-user-only .chat-bubble.assistant, #chat-user-only .chat-system')`));

            // older messages: loaded on request, the message being read does not move
            const place = await ev(`(() => { const p = document.getElementById('chat-user-only'); p.scrollTop = 0; const first = p.querySelector('.chat-uo-item'); return { top: Math.round(first.getBoundingClientRect().top - p.getBoundingClientRect().top), idx: first.dataset.index }; })()`);
            await waitFor(`document.querySelectorAll('#chat-user-only .chat-uo-item').length >= 50`, `${mode}: scrolling to the top reads the page above`, 10000);
            const kept = await ev(`(() => { const p = document.getElementById('chat-user-only'), el = p.querySelector('.chat-uo-item[data-index="${place.idx}"]'); return Math.round(el.getBoundingClientRect().top - p.getBoundingClientRect().top); })()`);
            check(`${mode}: the older page is put above and the message being read stays where it was`, Math.abs(kept - place.top) <= 2, `${JSON.stringify(place)} ${kept}`);
            await ev(`document.getElementById('chat-user-only').scrollTop = 0; true`);
            await waitFor(`document.querySelectorAll('#chat-user-only .chat-uo-item').length === 60 && document.querySelector('#chat-user-only .chat-uo-older').hidden`, `${mode}: all 60 are loaded and the button is gone`, 10000);
            check(`${mode}: three requests in all, each of one page`, await ev(`window.__uoReqs.filter(r => !r.plain).length`) === 3);

            // the context of one message: the 30 messages around it, in the list's place
            await ev(`document.querySelector('#chat-user-only .chat-uo-item[data-index="300"] .chat-uo-context').click(); true`);
            await waitFor(`!!document.querySelector('#chat-user-only .chat-uo-context-view .chat-bubble')`, `${mode}: the messages around it are drawn`, 10000);
            const barFits = await ev(`(() => {
                const bar = document.querySelector('.chat-uo-context-head'), body = document.querySelector('.chat-uo-context-body');
                const r = bar.getBoundingClientRect(), style = getComputedStyle(bar);
                const clear = [...bar.querySelectorAll('button')].every(b => {
                    const box = b.getBoundingClientRect();
                    return box.height >= 44 && box.right <= innerWidth && b.contains(document.elementFromPoint(box.left+box.width/2, box.top+box.height/2));
                });
                const top = body.getBoundingClientRect().top;
                const saved = body.scrollTop;
                body.scrollTop += 40;
                const fixed = bar.getBoundingClientRect().top === r.top;
                body.scrollTop = saved;
                return clear && r.bottom <= top && body.scrollHeight > body.clientHeight &&
                    fixed && parseFloat(style.borderBottomWidth)>0;
            })()`);
            check(mode + ': context controls stay above scrolling messages', barFits);
            if (process.env.CORAL_SCREENSHOT_DIR) {
                const fs = require('node:fs'), dir = process.env.CORAL_SCREENSHOT_DIR;
                fs.mkdirSync(dir, {recursive:true});
                fs.writeFileSync(dir + '/context-' + mode + '.png', (await Page.captureScreenshot()).data, 'base64');
            }
            const ctx = await ev(`(() => { const v = document.querySelector('#chat-user-only .chat-uo-context-view'), t = v.querySelector('.chat-search-target'); return { n: v.querySelectorAll('.chat-bubble').length, target: t && t.textContent.trim().slice(0, 30), listHidden: document.querySelector('#chat-user-only .chat-uo-list').hidden, last: window.__m.requests.filter(r => r.kind === 'chat').at(-1) }; })()`);
            check(`${mode}: it is the message with the ones around it, marked, and the list is set aside`, ctx.n >= 20 && /Person message 30/.test(ctx.target || '') && ctx.listHidden, JSON.stringify(ctx));
            await ev(`document.querySelector('#chat-user-only .chat-uo-back').click(); true`);
            await waitFor(`!document.querySelector('#chat-user-only .chat-uo-context-view') && !document.querySelector('#chat-user-only .chat-uo-list').hidden`, `${mode}: Back returns to the list`, 6000);
            check(`${mode}: Back puts the focus on the button it came from`, await ev(`document.activeElement.classList.contains('chat-uo-context')`));
            await ev(`document.querySelector('#chat-user-only .chat-uo-item[data-index="300"] .chat-uo-context').click(); true`);
            await waitFor(`!!document.querySelector('#chat-user-only .chat-uo-open-full')`, `${mode}: the context is open again`, 10000);
            await ev(`document.querySelector('#chat-user-only .chat-uo-open-full').click(); true`);
            await waitFor(`!document.getElementById('chat-user-only') && !!document.querySelector('#live-history-messages [data-msg-key="k300"].chat-search-target')`, `${mode}: Open in the full chat shows the message in the chat itself`, 20000);
            check(`${mode}: the toggle is off again`, await ev(`document.getElementById('chat-mine-btn').getAttribute('aria-pressed')`) === 'false');

            if (!mobile) {
                const shortcut = async () => {
                    const key = {key:'U', code:'KeyU', modifiers:9, windowsVirtualKeyCode:85};
                    await client.Input.dispatchKeyEvent({...key,type:'rawKeyDown'});
                    await client.Input.dispatchKeyEvent({...key,type:'keyUp'});
                };
                await shortcut();
                await waitFor('!!document.querySelector(".chat-uo-context")', 'Alt+Shift+U opens user messages');
                await ev('document.querySelector(".chat-uo-context").click(); true');
                await waitFor('!!document.querySelector(".chat-uo-back")', 'context before shortcut');
                await shortcut();
                await waitFor('!document.getElementById("chat-user-only")', 'shortcut exits context into full chat');
            }
            // a chat with a few messages: no older button, short list; a chat nobody typed in says so
            await select('few'); await toggle();
            await waitFor(`document.querySelectorAll('#chat-user-only .chat-uo-item').length === 2`, `${mode}: a chat of two messages`, 10000);
            check(`${mode}: all of it is there at once, no older button`, await ev(`document.querySelector('#chat-user-only .chat-uo-older').hidden`));
            await select('none');
            await waitFor(`!document.getElementById('chat-user-only')`, `${mode}: opening another agent turns it off`, 6000);
            await toggle();
            await waitFor(`!!document.querySelector('#chat-user-only .chat-uo-nobody')`, `${mode}: a chat nobody typed in`, 10000);
            check(`${mode}: it says so`, (await ev(`document.querySelector('#chat-user-only .chat-uo-nobody').textContent`)) === 'Nobody has typed in this chat yet.');
            await toggle();
            await waitFor(`!document.getElementById('chat-user-only')`, `${mode}: off again`, 6000);

            // a computer that does not filter (the answer is an ordinary page): filtered here, a few pages at most
            await select('legacy'); await ev(`window.__uoReqs.length = 0; true`); await toggle();
            await waitFor(`document.querySelectorAll('#chat-user-only .chat-uo-item').length > 0`, `${mode}: an older computer's chat is filtered by the page`, 20000);
            const leg = await ev(`({ n: document.querySelectorAll('#chat-user-only .chat-uo-item').length, plain: window.__uoReqs.filter(r => r.plain && !/user_only/.test(r.q)).length, tried: window.__uoReqs.filter(r => /user_only/.test(r.q || '')).length, older: !document.querySelector('#chat-user-only .chat-uo-older').hidden, first: document.querySelector('#chat-user-only .chat-uo-item .message-text').textContent.trim(), last: [...document.querySelectorAll('#chat-user-only .chat-uo-item .message-text')].at(-1).textContent.trim() })`);
            check(`${mode}: bounded: at most 6 pages of 200 for one load, never the transcript`, leg.plain <= 6 && leg.n > 0 && leg.n <= 60, JSON.stringify(leg));
            check(`${mode}: the newest are there and older ones are on offer`, leg.last === 'Person message 59' && leg.older, JSON.stringify(leg));
            await toggle();
        }
    } finally { await client.close(); }
    if (failed) { console.error(failed + ' check(s) failed'); process.exit(1); }
    console.log('ok');
})().catch(e => { console.error(e); process.exit(1); });
