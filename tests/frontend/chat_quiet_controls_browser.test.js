// Task #26894 (the Operator, with a screenshot of an agent chat: "we should probably only show these on hover. It's a lot of extra noise. Both on the code render and the text. Same with the Operator (you)
// that shouldn't show when it's just me"). A code block's Wrap and Copy and a reply's Copy are hidden at rest; they show on hover, with focus inside, and for a moment after copying. On a touch screen a tap
// on the block or the reply shows them (44 px targets) and a tap elsewhere hides them. A person's byline on the Operator's own messages shows only when the chat has someone else with another name: one
// person on two keys (here and through a Hub) is still "You" in an agent chat and the plain sender in team chat; a second named person brings the bylines back. The chat is the real code-block markup
// (chat_code_blocks.js) in the page's real styles; /api/people and /api/record-actors are stubbed in the page (no Hub is reached).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const S = `(window.__coralStatic || '/static/')`;
const BUILD = `(async () => {
    document.getElementById('zz-quiet')?.remove();
    const box = document.createElement('div'); box.id = 'zz-quiet'; box.className = 'chat-messages';
    box.style.cssText = 'position:fixed;left:0;top:80px;width:min(600px,100%);z-index:9999;background:var(--bg-primary);padding:12px';
    box.innerHTML = '<div class="chat-bubble assistant" id="zz-reply"><div class="message-text"><p>Run this:</p><pre><code>go test ./internal/... -count=1</code></pre></div>'
        + '<button type="button" class="btn btn-quiet btn-icon btn-xs chat-copy-btn" title="Copy" aria-label="Copy message"><span class="material-icons" aria-hidden="true">content_copy</span></button></div>'
        + '<div class="chat-bubble assistant" id="zz-other"><div class="message-text">Another reply.</div></div>';
    document.body.append(box);
    (await import(${S} + 'chat_code_blocks.js')).addCodeCopyButtons(box);
    if (!document.getElementById('zz-quiet-nt')) { const s = document.createElement('style'); s.id = 'zz-quiet-nt'; s.textContent = '#zz-quiet * { transition: none !important; }'; document.head.append(s); }
    return true; })()`;
// opacity and pointer-events of the three buttons
const STATE = `(() => { const o = q => { const b = document.querySelector('#zz-quiet ' + q), s = getComputedStyle(b), r = b.getBoundingClientRect(); return { o: parseFloat(s.opacity), pe: s.pointerEvents, w: Math.round(r.width), h: Math.round(r.height) }; };
    return { copy: o('.code-copy-btn'), wrap: o('.code-wrap-btn'), msg: o('.chat-copy-btn') }; })()`;
const shown = st => st.o >= 0.99 && st.pe !== 'none', hidden = st => st.o < 0.01 && st.pe === 'none';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, problems = [], shot = require('./helpers/browser_shot')(Page);
    const check = (ok, what, st) => { if (!ok) problems.push(`${what}: ${JSON.stringify(st)}`); };
    const soft = (cond, what) => waitFor(cond, what, 5000).catch(() => problems.push(`${what}: timed out`)); // every check is reported, not only the first
    const move = (x, y) => Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // 1. A mouse at 1280: hidden at rest, shown on hover of the block, with focus inside, and after copying
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(BUILD); await move(1270, 790); await ev(framesJs(3));
        let st = await ev(STATE);
        check(hidden(st.copy) && hidden(st.wrap), '1280 at rest: the code block\'s Wrap and Copy are hidden', st);
        check(hidden(st.msg), '1280 at rest: the reply\'s Copy is hidden', st);
        await shot('quiet-controls-1280-rest');
        const c = await ev(`(() => { const r = document.querySelector('#zz-quiet .code-block').getBoundingClientRect(); return [Math.round(r.left + 40), Math.round(r.top + r.height / 2)]; })()`);
        await move(c[0], c[1]); await ev(framesJs(3));
        st = await ev(STATE);
        check(shown(st.copy) && shown(st.wrap), '1280 hover on the block: Wrap and Copy show', st);
        check(shown(st.msg), '1280 hover on the reply: its Copy shows', st);
        await shot('quiet-controls-1280-hover');
        await move(1270, 790); await ev(framesJs(3));
        st = await ev(STATE);
        check(hidden(st.copy) && hidden(st.wrap) && hidden(st.msg), '1280 the pointer leaves: hidden again', st);
        await ev(`document.querySelector('#zz-quiet .code-wrap-btn').focus(); true`); await ev(framesJs(2));
        st = await ev(STATE);
        check(shown(st.copy) && shown(st.wrap), '1280 keyboard focus in the block: Wrap and Copy show', st);
        check(shown(st.msg), '1280 keyboard focus in the reply: its Copy shows', st);
        await ev(`document.activeElement.blur(); import(${S} + 'chat_code_blocks.js').then(m => { m.flashCopied(document.querySelector('#zz-quiet .code-copy-btn')); return true; })`); await ev(framesJs(2));
        st = await ev(STATE);
        check(shown(st.copy), '1280 just copied: Copy shows its check without hover', st);
        await soft(`!document.querySelector('#zz-quiet .code-copy-btn').classList.contains('copied')`, '1280 the copied mark ends after 1.5 s');
        st = await ev(STATE);
        check(hidden(st.copy) && hidden(st.wrap), '1280 after the copied moment: hidden again', st);

        // 2. A touch screen at 390: hidden at rest; a tap on the block shows its buttons at 44 px; a tap elsewhere hides them
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(BUILD); await ev(framesJs(3));
        st = await ev(STATE);
        check(hidden(st.copy) && hidden(st.wrap) && hidden(st.msg), '390 touch at rest: all hidden', st);
        await shot('quiet-controls-390-rest');
        await ev(`document.querySelector('#zz-quiet .code-block pre').click(); true`);
        await soft(`document.querySelector('#zz-quiet .code-block').classList.contains('code-revealed') && parseFloat(getComputedStyle(document.querySelector('#zz-quiet .code-copy-btn')).opacity) > 0.99`, '390 a tap on the block reveals its buttons');
        st = await ev(STATE);
        check(shown(st.copy) && shown(st.wrap), '390 a tap on the block: Wrap and Copy show', st);
        check(st.copy.w >= 44 && st.copy.h >= 44 && st.wrap.w >= 44 && st.wrap.h >= 44, '390 shown: 44 px targets', st);
        check(shown(st.msg), '390 a tap in the reply: its Copy shows', st);
        await shot('quiet-controls-390-tap');
        await ev(`document.querySelector('#zz-other .message-text').click(); true`);
        await soft(`!document.querySelector('#zz-quiet .code-block').classList.contains('code-revealed') && parseFloat(getComputedStyle(document.querySelector('#zz-quiet .code-copy-btn')).opacity) < 0.01`, '390 a tap elsewhere hides them'); await ev(framesJs(2));
        st = await ev(STATE);
        check(hidden(st.copy) && hidden(st.wrap) && hidden(st.msg), '390 a tap elsewhere: hidden again', st);

        // 3. Bylines: one person on two keys (this computer and a Hub, the same name) is one; a second named person is someone else
        await Emulation.setEmulatedMedia({ features: [] }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        for (const [name, other, want] of [['one person on two keys', 'Alex Kim', false], ['two named people', 'Maya Chen', true]]) {
            const got = await ev(`(async () => {
                const original = window.__zzFetch || window.fetch.bind(window); window.__zzFetch = original;
                const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
                const people = { me: 'local', people: [{ key: 'local', name: 'Alex Kim', kind: 'local', from: 'this computer' }, { key: 'lnk-zz:hub-zz', name: ${JSON.stringify(other)}, kind: 'self-hosted', from: 'team-hub' }] };
                window.fetch = (url, opts) => { const u = new URL(String(url), location.href);
                    if (u.pathname === '/api/people') return json(people);
                    if (u.pathname === '/api/record-actors') return json({ people: ['local', 'lnk-zz:hub-zz'] });
                    return original(url, opts); };
                const P = await import(${S} + 'people.js'); await P.loadPeople(true);
                // agent chat: the Operator's bubble typed here, in an agent both keys typed in
                const session = 'zz-' + ${JSON.stringify(name)}.replace(/ /g, '-'), bub = document.createElement('div');
                bub.className = 'chat-bubble human'; bub.innerHTML = '<div class="role-label">You</div><div class="message-text">Hello</div>'; document.body.append(bub);
                const CP = await import(${S} + 'chat_people.js');
                await CP.decorateBubble(bub, { person: 'lnk-zz:hub-zz' }, undefined, session);
                await CP.decorateBubble(bub, { person: 'local' }, undefined, session);
                await (await import(${S} + 'agent_writers.js')).loadWriters(session, undefined, true);
                document.dispatchEvent(new CustomEvent('coral:agent-writers'));
                const agent = bub.querySelector('.role-label').textContent.replace(/\\s+/g, ' ').trim(); bub.remove();
                // team chat: the Operator's post on a board where both keys posted
                const H = await import(${S} + 'board_row_head.js');
                const all = [{ id: 1, person: 'local', content: 'Mine' }, { id: 2, person: 'lnk-zz:hub-zz', content: 'From the Hub' }];
                const d = document.createElement('div'); d.innerHTML = H.senderHtml(all[0], 'Operator', undefined, all);
                const board = d.textContent.replace(/\\s+/g, ' ').trim(), shows = H.showsPerson(all[0], undefined, all);
                window.fetch = original;
                return { agent, board, shows }; })()`, true);
            const has = got.agent.includes('Alex Kim') && got.board.includes('Alex Kim') && got.shows;
            const none = got.agent === 'You' && got.board === 'Operator' && !got.shows;
            if (want ? !has : !none) problems.push(`byline, ${name}: ${want ? 'the bylines show' : '"You" in the agent chat and the plain sender on the board'}: ${JSON.stringify(got)}`);
        }

        assert.equal(problems.join('\n'), '', 'chat controls are quiet at rest and bylines show only with another person');
        console.log('PASS chat_quiet_controls: buttons hidden at rest (1280 hover/focus/copied, 390 tap), bylines only with another named person');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
