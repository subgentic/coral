// Task #26741 (the Operator chose option A of task #26739's mock): a "Your messages" toggle in the chat header (phone: "Yours") folds each finished agent turn to one 44 px <details> row (its first line and
// "N lines · M tools") while the person's own messages stay in full. A row opens its turn in place; Find in chat opens the turn of the match it steps to; the turn still running (the Working row) is not folded;
// off is today's chat. 1280 and 390 px, isolated dev server, no live agent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const msgs = [
    { type: 'user', content: 'Audit why webhook retries cluster after a 503 burst.', coral_notice: false },
    { type: 'assistant', text: 'Looking at the dispatcher first.', tool_uses: [{ id: 't1', name: 'Bash', input: { command: 'go test ./internal/webhook/...' } }] },
    { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
    { type: 'assistant', text: 'Found fixed 2 s / 4 s / 8 s retry steps with zero jitter.\n\nEvery failed batch wakes on the same second.\n\n- dispatcher.go:118\n- poller.go:74' },
    { type: 'user', content: 'Add decorrelated full jitter with a 30 s cap.', coral_notice: false },
    { type: 'assistant', text: 'Added full jitter (cap 30 s) in retry_backoff.go.' },
    { type: 'user', content: 'Expose a Prometheus histogram for retry waits.', coral_notice: false },
    { type: 'assistant', text: 'Registered the webhook_retry_backoff_seconds histogram with 9 buckets.' },
];
const SHOTS = process.env.CHAT_MINE_SHOTS; // a folder: the side-by-side screenshots for the review (task #26741 step 5)

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    let failed = 0;
    // the toggle: the header button, or on a phone its check item in More (⋯) (task #26796), opened and pressed like a person would
    const toggleMine = mobile => ev(mobile ? `(async () => { document.getElementById('phone-agent-more-btn').click(); await ${framesJs(2)}; document.querySelector('.phone-agent-menu [data-agent-action="chat-mine-btn"]').click(); return true; })()` : `document.getElementById('chat-mine-btn').click(), true`);
    const check = (name, ok, detail = '') => { if (ok) console.log('PASS', name); else { failed++; console.log('FAIL', name, detail); } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [mode, width, height, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(async () => { Object.defineProperty(document, 'hidden', { get: () => false }); localStorage.setItem('coral-live-view-mode', 'chat');
                window.__m.add('mine', 'mine', 0, { sleeping: false }); window.__m.agents['mine-id'].msgs = ${JSON.stringify(msgs)};
                await window.selectLiveSession('mine', 'claude', 'mine-id', 'local'); return true; })()`);
            await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble.human').length === 3 && !!document.querySelector('#live-history-messages .turn-final')`, `${mode}: the chat is drawn`, 10000);
            if (!mobile) {
                await waitFor(`(b => b && b.getClientRects().length)(document.getElementById('chat-mine-btn'))`, `${mode}: the Your messages button shows in the chat view`, 6000);

                const btn = await ev(`(() => { const b = document.getElementById('chat-mine-btn'), r = b.getBoundingClientRect(), f = document.getElementById('chat-find-btn'); const hd = b.closest('.terminal-header'), em = hd.getBoundingClientRect().width / parseFloat(getComputedStyle(hd).fontSize); return { em, wide: em > 45, narrow: em <= 42,  text: [...b.querySelectorAll('.chat-mine-word, .chat-mine-short')].filter(x => x.getBoundingClientRect().width > 1).map(x => x.firstChild.textContent).join('').trim(), pressed: b.getAttribute('aria-pressed'), w: r.width, h: Math.max(r.height, parseFloat(getComputedStyle(b, '::after').height) || 0), inHeader: !!b.closest('.terminal-header'), rows: document.querySelectorAll('.chat-turn-fold').length }; })()`);
                check(`${mode}: the toggle is in the chat header, off, with no folded rows`, btn.inHeader && btn.pressed === 'false' && btn.rows === 0, JSON.stringify(btn));
                { const { DOM, Accessibility } = client; await DOM.enable(); await Accessibility.enable(); const doc = await DOM.getDocument({ depth: 0 });
                  const { nodeId } = await DOM.querySelector({ nodeId: doc.root.nodeId, selector: '#chat-mine-btn' }); const { nodes } = await Accessibility.getPartialAXTree({ nodeId, fetchRelatives: false }); btn.name = nodes[0].name?.value?.replace(/\s+,/g, ','); } // the hidden words are their own box, so the tree joins them with a space; a screen reader reads the same
                check(`${mode}: its label is "Your messages" in a wide header, "Yours" on a phone or from 42 to 45em, the icon alone under 42em`, btn.text === (mobile ? 'Yours' : btn.wide ? 'Your messages' : btn.narrow ? '' : 'Yours'), JSON.stringify(btn));
                check(`${mode}: its name holds the words it shows: "Your messages" when wide, else "Yours, your messages"`, btn.name === (!mobile && btn.wide ? 'Your messages' : 'Yours, your messages'), JSON.stringify(btn));
                check(`${mode}: the toggle is at least 44 x 44 px`, btn.w >= 44 && btn.h >= 44, JSON.stringify(btn));
                const header = await ev(`(() => { const h = () => Math.round(document.querySelector('#live-session-view .terminal-header').getBoundingClientRect().height), b = document.getElementById('chat-mine-btn'), shown = h(); b.hidden = true; const without = h(); b.hidden = false; return { shown, without }; })()`);
                check(`${mode}: the toggle does not make the header taller`, header.shown === header.without, JSON.stringify(header));
            } else { // a phone: the toggle is a check item in More (⋯), the header keeps two quick actions and More on one row (task #26796)
                check(`${mode}: no Your messages button in the phone's header`, await ev(`!document.getElementById('chat-mine-btn').getClientRects().length`));
                const item = await ev(`(async () => { document.getElementById('phone-agent-more-btn').click(); await ${framesJs(2)}; const i = [...document.querySelectorAll('.phone-agent-menu [data-agent-action="chat-mine-btn"]')][0]; const r = i && i.getBoundingClientRect(); const out = i && { text: i.textContent.trim(), role: i.getAttribute('role'), checked: i.getAttribute('aria-checked'), shown: !i.hidden && r.height > 0, h: r.height }; document.getElementById('phone-agent-more-btn').click(); return out; })()`);
                check(`${mode}: More has "Your messages" as a check item, off, 44 px`, item && item.text === 'Your messages' && item.role === 'menuitemcheckbox' && item.checked === 'false' && item.shown && item.h >= 44, JSON.stringify(item));
            }

            await toggleMine(mobile);
            await waitFor(`document.querySelectorAll('#live-history-messages > .chat-turn-fold').length === 3`, `${mode}: on, each agent turn folds to one row`, 6000);
            const on = await ev(`(() => { const c = document.getElementById('live-history-messages'), seen = el => el.getClientRects().length > 0;
                const rows = [...c.querySelectorAll(':scope > .chat-turn-fold')];
                return { pressed: document.getElementById('chat-mine-btn').getAttribute('aria-pressed'),
                    mine: [...c.querySelectorAll('.chat-bubble.human')].map(seen), agent: [...c.querySelectorAll('.chat-bubble.assistant, .work-group, .work-rollup')].map(seen),
                    rows: rows.map(r => ({ first: r.querySelector('.chat-turn-fold-first').textContent, count: r.querySelector('.chat-turn-fold-count').textContent, h: Math.round(r.querySelector('summary').getBoundingClientRect().height), open: r.open })),
                    said: document.getElementById('chat-reply-status').textContent.trim() }; })()`);
            check(`${mode}: the toggle says it is on`, on.pressed === 'true', JSON.stringify(on));
            check(`${mode}: your messages stay in full`, on.mine.length === 3 && on.mine.every(Boolean), JSON.stringify(on.mine));
            check(`${mode}: the agent's replies and steps are folded away`, on.agent.length > 0 && on.agent.every(v => !v), JSON.stringify(on.agent));
            check(`${mode}: a row is its turn's reply's first line and "N lines · M tools"`, on.rows[0].first.startsWith('Found fixed 2 s / 4 s / 8 s retry steps') && /^\d+ lines · 1 tool$/.test(on.rows[0].count) && on.rows[1].first === 'Added full jitter (cap 30 s) in retry_backoff.go.' && on.rows[1].count === '1 line', JSON.stringify(on.rows));
            check(`${mode}: every row is closed and 44 px tall`, on.rows.every(r => !r.open && r.h >= 44), JSON.stringify(on.rows));
            check(`${mode}: switching is said once, politely`, /^Your messages view on: 3 prompts, agent turns collapsed$/.test(on.said), on.said);
            if (SHOTS) {
                fs.mkdirSync(SHOTS, { recursive: true });
                for (const theme of ['dark', 'light']) {
                    await ev(`document.documentElement.dataset.theme = '${theme}', true`); await ev(framesJs(2));
                    const { data } = await Page.captureScreenshot({}); fs.writeFileSync(`${SHOTS}/${mode}-on-${theme}.png`, Buffer.from(data, 'base64'));
                }
                if (mobile) { // the More menu with the item checked (task #26796)
                    await ev(`document.getElementById('phone-agent-more-btn').click(), true`); await ev(framesJs(2));
                    check(`${mode}: on, More shows "Your messages" checked`, await ev(`document.querySelector('.phone-agent-menu [data-agent-action="chat-mine-btn"]').getAttribute('aria-checked') === 'true'`));
                    const { data } = await Page.captureScreenshot({}); fs.writeFileSync(`${SHOTS}/${mode}-more-on.png`, Buffer.from(data, 'base64'));
                    await ev(`document.getElementById('phone-agent-more-btn').click(), true`); await ev(framesJs(2));
                }
                if (!mobile) { // the wide header, with its words: the side panel closed (1280 with it open shows the icon alone, above)
                    const frames = framesJs(2);
                    for (const theme of ['dark', 'light']) {
                        await ev(`document.documentElement.dataset.theme = '${theme}', window.toggleAgenticPanel?.(false), true`); await ev(frames);
                        const { data } = await Page.captureScreenshot({}); fs.writeFileSync(`${SHOTS}/${mode}-wide-${theme}.png`, Buffer.from(data, 'base64'));
                    }
                    await ev(`window.toggleAgenticPanel?.(true), true`); await ev(frames);
                }
                await ev(`document.documentElement.dataset.theme = 'dark', true`);
            }

            // a row opens its turn in place: the row does not move, its turn shows under it, the others stay folded
            const before = await ev(`Math.round(document.querySelectorAll('#live-history-messages > .chat-turn-fold')[1].getBoundingClientRect().top)`);
            await ev(`document.querySelectorAll('#live-history-messages > .chat-turn-fold summary')[1].click(), true`);
            await waitFor(`document.querySelectorAll('#live-history-messages > .chat-turn-fold')[1].open`, `${mode}: the row opens`, 4000);
            const opened = await ev(`(() => { const c = document.getElementById('live-history-messages'), rows = c.querySelectorAll(':scope > .chat-turn-fold');
                const reply = [...c.querySelectorAll('.chat-bubble.assistant')].find(b => b.textContent.includes('Added full jitter'));
                const other = [...c.querySelectorAll('.chat-bubble.assistant')].find(b => b.textContent.includes('Registered the webhook'));
                return { top: Math.round(rows[1].getBoundingClientRect().top), shown: reply.getClientRects().length > 0, below: reply.getBoundingClientRect().top >= rows[1].getBoundingClientRect().bottom - 1, other: other.getClientRects().length > 0 }; })()`);
            check(`${mode}: the turn opens in place under its row`, opened.shown && opened.below && Math.abs(opened.top - before) <= 1, JSON.stringify({ before, ...opened }));
            check(`${mode}: the other turns stay folded`, !opened.other, JSON.stringify(opened));
            await ev(`document.querySelectorAll('#live-history-messages > .chat-turn-fold summary')[1].click(), true`);
            await waitFor(`!document.querySelectorAll('#live-history-messages > .chat-turn-fold')[1].open`, `${mode}: the row closes again`, 4000);

            // the rows are rebuilt inside the 0.8 s after a row opens (a new message, a history page): the removed row's keep must not scroll anything (task #26784). A removed row's top is 0 and it has
            // no parent, so the page itself would be scrolled by minus where the row was; the page's scrollTop writes are counted
            const rebuilt = await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'chat_my_messages.js'), c = document.getElementById('live-history-messages');
                const doc = document.scrollingElement, proto = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'); let writes = 0;
                Object.defineProperty(doc, 'scrollTop', { configurable: true, get() { return proto.get.call(this); }, set(v) { writes++; proto.set.call(this, v); } });
                const old = c.querySelectorAll(':scope > .chat-turn-fold')[0]; const toggled = new Promise(r => old.addEventListener('toggle', r, { once: true })); old.querySelector('summary').click();
                await toggled; m.apply(c); // inside the window: the old row is gone
                const grow = document.createElement('div'); grow.style.height = '40px'; c.append(grow); // a resize of the chat while the old row's observer still listens
                await ${framesJs(4)}; grow.remove();
                delete doc.scrollTop; return { gone: !old.isConnected, writes, open: c.querySelectorAll(':scope > .chat-turn-fold')[0].open }; })()`);
            check(`${mode}: rows rebuilt while an opened row settles: the removed row scrolls nothing`, rebuilt.gone && rebuilt.writes === 0, JSON.stringify(rebuilt));
            await ev(`(r => { if (r.open) r.querySelector('summary').click(); return true; })(document.querySelectorAll('#live-history-messages > .chat-turn-fold')[0])`);
            await waitFor(`!document.querySelectorAll('#live-history-messages > .chat-turn-fold')[0].open`, `${mode}: the first row closes again`, 4000);

            // Find in chat opens the folded turn of the match it steps to
            await ev(`window.toggleChatFind(), true`);
            await waitFor(`!!document.querySelector('.chat-find-bar') && !document.querySelector('.chat-find-bar').hidden`, `${mode}: Find opens`, 4000);
            await ev(`(() => { const i = document.querySelector('.chat-find-input'); i.value = 'buckets'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('#live-history-messages > .chat-turn-fold')[2].open`, `${mode}: Find opens the folded turn its match is in`, 4000)
                .then(() => check(`${mode}: Find opens the folded turn its match is in`, true), e => check(`${mode}: Find opens the folded turn its match is in`, false, e.message));
            const found = await ev(`(() => { const c = document.getElementById('live-history-messages'), rows = c.querySelectorAll(':scope > .chat-turn-fold'); return { count: document.querySelector('.chat-find-count').textContent, first: rows[0].open, view: c.classList.contains('chat-mine-view') }; })()`);
            check(`${mode}: one match (the row's own words are not counted again), the other turns stay folded`, found.count === '1 of 1' && !found.first, JSON.stringify(found));
            if (SHOTS) { const { data } = await Page.captureScreenshot({}); fs.writeFileSync(`${SHOTS}/${mode}-find.png`, Buffer.from(data, 'base64')); }
            await ev(`document.querySelector('.chat-find-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
            await waitFor(`document.querySelector('.chat-find-bar').hidden`, `${mode}: Esc closes Find`, 4000);
            check(`${mode}: Esc closes Find and leaves the view on`, await ev(`document.getElementById('chat-mine-btn').getAttribute('aria-pressed') === 'true' && document.getElementById('live-history-messages').classList.contains('chat-mine-view')`));

            // the turn still running is not folded; it folds when it ends
            const live = await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'chat_my_messages.js'), c = document.getElementById('live-history-messages');
                const w = document.createElement('div'); w.className = 'chat-working'; c.append(w); m.apply(c);
                const during = { rows: c.querySelectorAll(':scope > .chat-turn-fold').length, last: [...c.querySelectorAll('.chat-bubble.assistant')].pop().getClientRects().length > 0 };
                w.remove(); m.apply(c);
                return { during, after: c.querySelectorAll(':scope > .chat-turn-fold').length }; })()`);
            check(`${mode}: the running turn is not folded while the agent works`, live.during.rows === 2 && live.during.last, JSON.stringify(live));
            check(`${mode}: it folds when the turn ends`, live.after === 3, JSON.stringify(live));

            // off is today's chat
            await toggleMine(mobile);
            await waitFor(`!document.querySelector('#live-history-messages > .chat-turn-fold')`, `${mode}: off removes the rows`, 4000);
            const off = await ev(`(() => { const c = document.getElementById('live-history-messages'); return { pressed: document.getElementById('chat-mine-btn').getAttribute('aria-pressed'), hidden: [...c.querySelectorAll('.chat-bubble')].filter(b => !b.getClientRects().length).length, parts: c.querySelectorAll('.cmm-part').length }; })()`);
            check(`${mode}: off, the chat is shown in full again`, off.pressed === 'false' && off.hidden === 0 && off.parts === 0, JSON.stringify(off));
        }
    } finally { await client.close(); }
    if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
    console.log('PASS chat Your messages view');
})().catch(e => { console.error(e.message); process.exit(1); });
