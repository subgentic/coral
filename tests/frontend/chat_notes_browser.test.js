// Task #25298 (the Operator approved the mock coral://artifacts/ad0e2df3...): notes on the chat. Select words in one reply (or in the person's own earlier message), Ask (the key A on a desktop,
// the bar above the message box on a phone), type a question, Add: the words stay highlighted with a number and a chip sits above the message box. Several notes; a selection across two replies is refused;
// the notes survive a new message arriving and a reload; Send takes them along as one message ("Notes about the chat:" and numbered "> quote" + question); highlights and chips clear after it. What is
// quoted is agent output going back to the agent: it is drawn as text, never as markup. 1280 and 390 px, isolated dev server, no live agent (the in-page mock agent of agent_view_harness).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const MSGS = [
    { type: 'user', key: 'k1', content: 'The nightly backup failed last night. Why, and how do I fix it?', coral_notice: false },
    { type: 'assistant', key: 'k2', text: 'I looked at the log. The disk was not mounted yet, so the job stopped after 3 seconds. Two things stand out:\n\n- The mount takes about 40 seconds after boot.\n- The job has no wait and no retry.' },
    { type: 'assistant', key: 'k3', text: 'Here is the change:\n\n```bash\nuntil mountpoint -q /mnt/backup; do\n  sleep 5\ndone\necho "<b id=pwn>bold</b>"\n```\n\nIt checks every 5 seconds.' },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [tag, width, height, phone] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: phone });
            await ev(`(() => { try { localStorage.clear(); } catch (e) {} return true; })()`).catch(() => {});
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            const open = `(async () => { localStorage.setItem('coral-live-view-mode', 'chat'); Object.defineProperty(document, 'hidden', { get: () => false });
                if (!window.__m.agents['nn-id']) window.__m.add('nn', 'nn', 0, { sleeping: false });
                window.__m.agents['nn-id'].msgs = ${JSON.stringify(MSGS)}.slice(); await window.selectLiveSession('nn', 'claude', 'nn-id', 'local'); return true; })()`;
            await ev(open);
            await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble[data-msg-key]').length >= 3`, `${tag}: the chat is drawn`, 8000);

            // select(bubbleKey, phrase[, bubbleKey2, phrase2]): a real selection over that text, then what the browser sends after one
            const select = (k, ph, k2, ph2) => ev(`(() => { const at = (key, ph, end) => { const root = document.querySelector('#live-history-messages [data-msg-key="' + key + '"] .message-text'), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
                    let joined = ''; while (w.nextNode()) { nodes.push([w.currentNode, joined.length]); joined += w.currentNode.nodeValue; }
                    const i = joined.indexOf(ph); if (i < 0) throw new Error('no ' + ph); const pos = end ? i + ph.length : i;
                    for (let j = nodes.length - 1; j >= 0; j--) if (nodes[j][1] <= pos && (end ? pos > nodes[j][1] : true)) return [nodes[j][0], pos - nodes[j][1]]; throw new Error('no node'); };
                const [n, i] = at(${JSON.stringify(k)}, ${JSON.stringify(ph)}, false), [n2, i2] = at(${JSON.stringify(k2 || k)}, ${JSON.stringify(k2 ? ph2 : ph)}, ${k2 ? 'true' : 'true'}), r = document.createRange(); r.setStart(n, i); r.setEnd(n2, i2);
                const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); document.getElementById('live-history-messages').dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return true; })()`);
            const visibleAsk = phone ? `(() => { const b = document.getElementById('chat-notes-strip'); return !!b && !b.hidden && !!b.querySelector('button') && !b.querySelector('button').hidden; })()`
                : `(() => { const a = document.querySelector('.chat-note-ask'); return !!a && !a.hidden; })()`;
            const addNote = async (key, phrase, question) => {
                await select(key, phrase);
                await waitFor(visibleAsk, `${tag}: Ask appears for "${phrase}"`, 6000);
                if (phone) await ev(`document.querySelector('#chat-notes-strip button').click()`);
                else await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }))`); // the key, with nothing focused
                await waitFor(`!!document.querySelector('.chat-note-pop:not([hidden])')`, `${tag}: the note box opens`, 4000);
                assert.equal(await ev(`document.querySelectorAll('mark.chat-note-hl.pending').length > 0`), true, `${tag}: the passage stays highlighted while the note is typed`);
                await ev(`(() => { const t = document.querySelector('.chat-note-pop textarea'); t.value = ${JSON.stringify(question)}; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.chat-note-pop .btn-primary').click(); return true; })()`);
            };

            await addNote('k2', 'The mount takes about 40 seconds after boot.', 'Does this change after an update?');
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref').length === 1`, `${tag}: one note above the box`, 4000);
            await addNote('k3', 'sleep 5', 'Why 5 seconds?');
            await addNote('k1', 'how do I fix it', 'Does a retry resend the whole file?');
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref').length === 3`, `${tag}: three notes`, 4000);
            const shape = await ev(`(() => ({ marks: document.querySelectorAll('#live-history-messages mark.chat-note-hl:not(.pending)').length, sups: [...document.querySelectorAll('#live-history-messages .chat-note-n')].map(s => s.textContent),
                froms: [...document.querySelectorAll('#chat-notes .chat-note-ref-from')].map(f => f.textContent), qs: [...document.querySelectorAll('#chat-notes .chat-note-ref-q')].map(q => q.textContent), head: document.querySelector('#chat-notes .chat-notes-head').textContent }))()`);
            assert.ok(shape.marks >= 3, `${tag}: the three notes are highlighted (a note over code or several elements is one mark per piece)`);
            assert.equal(shape.sups.length, 3, `${tag}: three numbers in the chat`);
            assert.deepEqual([...shape.sups].sort(), ['1', '2', '3'], `${tag}: numbered 1 to 3`);
            assert.match(shape.froms[0], /^Agent/, `${tag}: from the agent`); assert.match(shape.froms[2], /^You/, `${tag}: from the person's own message`);
            assert.deepEqual(shape.qs, ['Does this change after an update?', 'Why 5 seconds?', 'Does a retry resend the whole file?'], `${tag}: the questions`);
            assert.match(shape.head, /3 notes attached/, `${tag}: the count`);

            assert.equal(await ev(`document.getElementById('command-input').placeholder`), 'Add a message (optional)', `${tag}: the box says its words are optional while notes are attached`);
            // the chip row: one row that scrolls sideways on a phone
            if (phone) assert.equal(await ev(`(() => { const l = document.querySelector('#chat-notes .chat-notes-list'), cs = getComputedStyle(l); return cs.flexWrap === 'nowrap' && cs.overflowX === 'auto' && l.scrollWidth > l.clientWidth && l.clientWidth <= innerWidth; })()`), true, `${tag}: the notes scroll sideways inside the screen`);

            // a selection across two replies is ordinary selecting and copying (#25473, the Operator): no hint, no Ask, no phone strip, and the selection stays
            const tips = `(() => { const h = document.querySelector('.chat-note-hint'), a = document.querySelector('.chat-note-ask'), b = document.getElementById('chat-notes-strip');
                return { hint: !!h && !h.hidden, ask: !!a && !a.hidden, strip: !!b && !b.hidden, text: ${phone} ? (b?.querySelector('.t')?.textContent || '') : (h?.textContent || '') }; })()`;
            await select('k2', 'Two things stand out');
            await waitFor(visibleAsk, `${tag}: Ask appears for one reply`, 4000);
            await select('k2', 'The job has no wait', 'k3', 'Here is the change');
            await waitFor(`!${visibleAsk}`, `${tag}: the selection across two replies is checked (Ask goes)`, 4000);
            const across = await ev(`(() => ({ ...${tips}, sel: getSelection().toString() }))()`);
            assert.deepEqual({ hint: across.hint, ask: across.ask, strip: across.strip }, { hint: false, ask: false, strip: false }, `${tag}: nothing shows for a selection across two replies`);
            assert.ok(across.sel.includes('The job has no wait') && across.sel.includes('Here is the change'), `${tag}: the selection across two replies is kept for copying`);
            assert.equal(await ev(`document.querySelectorAll('#chat-notes .chat-note-ref').length`), 3, `${tag}: still three notes`);
            await ev(`getSelection().removeAllRanges()`);

            // at MAX_NOTES (20) a new selection says so (the kept list filled to 20 in storage, then put back)
            const kept = await ev(`(() => { const k = Object.keys(localStorage).find(k => k.startsWith('coral-chat-notes:')); const v = localStorage.getItem(k), a = JSON.parse(v);
                localStorage.setItem(k, JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ ...a[i % a.length], id: 'max' + i })))); return { k, v }; })()`);
            await select('k2', 'Two things stand out');
            await waitFor(`/Up to 20 notes at a time/.test(${tips}.text)`, `${tag}: the 'Up to 20 notes at a time' hint shows`, 4000);
            assert.equal((await ev(tips)).ask, false, `${tag}: and no Ask at 20 notes`);
            await ev(`(() => { getSelection().removeAllRanges(); localStorage.setItem(${JSON.stringify(kept.k)}, ${JSON.stringify(kept.v)}); return true; })()`);

            // quoted words are text, never markup
            await addNote('k3', '<b id=pwn>bold</b>', 'Is this quoted safely?');
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref').length === 4`, `${tag}: a fourth note`, 4000);
            assert.equal(await ev(`(() => { const c = document.getElementById('chat-notes'); return !c.querySelector('#pwn') && !c.querySelector('.chat-note-ref b') && c.textContent.includes('<b id=pwn>bold</b>') && !document.querySelector('.chat-note-pop #pwn'); })()`), true, `${tag}: the quoted markup is shown as text`);
            await ev(`document.querySelectorAll('#chat-notes .chat-note-ref')[3].querySelector('.chat-note-ref-x').click()`);
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref').length === 3`, `${tag}: the x removes a note`, 4000);
            assert.equal(await ev(`document.querySelectorAll('#live-history-messages .chat-note-n').length`), 3, `${tag}: its number goes with it`); assert.equal(await ev(`document.querySelectorAll('#live-history-messages mark.chat-note-hl').length`), shape.marks, `${tag}: and its highlight`);

            // a new message arriving redraws nothing under the notes
            await ev(`(() => { window.__m.agents['nn-id'].msgs.push({ type: 'assistant', key: 'k4', text: 'One more thing.' }); return true; })()`);
            await waitFor(`!!document.querySelector('#live-history-messages [data-msg-key="k4"]')`, `${tag}: the new reply arrives`, 8000);
            assert.equal(await ev(`document.querySelectorAll('#live-history-messages mark.chat-note-hl').length`), shape.marks, `${tag}: the highlights stay after a poll`);

            // edit a question in place
            await ev(`document.querySelectorAll('#chat-notes .chat-note-ref-q')[1].click()`);
            await ev(`(() => { const i = document.querySelector('#chat-notes .chat-note-ref input'); i.value = 'Why not 1 second?'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref-q')[1]?.textContent === 'Why not 1 second?'`, `${tag}: the question is edited`, 4000);

            // a reload keeps them until sent
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(open);
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref').length === 3 && document.querySelectorAll('#live-history-messages mark.chat-note-hl').length === ${shape.marks}`, `${tag}: the notes are back after a reload`, 10000);

            // Send: one message with the words and the notes
            await ev(`(() => { const t = document.getElementById('command-input'); t.value = 'Please check these first.'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#command-pane [data-on-click="cmd-send"], #command-pane .btn-send').click(); return true; })()`);
            await waitFor(`window.__m.requests.some(r => r.kind === 'send' && r.method === 'POST')`, `${tag}: the message is sent`, 8000);
            const sent = JSON.parse(await ev(`window.__m.requests.filter(r => r.kind === 'send').pop().body`)).command;
            const expected = 'Please check these first.\n\nNotes about the chat:\n\n1. > The mount takes about 40 seconds after boot.\n\n   Does this change after an update?\n\n2. > sleep 5\n\n   Why not 1 second?\n\n3. > how do I fix it\n\n   Does a retry resend the whole file?';
            // the chips keep the order they were made in: 1 is the mount, 2 is sleep 5, 3 is the person's own message
            assert.equal(sent, expected, `${tag}: what the agent receives`);
            // the sent message shows what the agent received, as the mock does (the pending message is drawn from what was sent; the transcript's copy is the same words)
            await ev(`(() => { const m = window.__m.agents['nn-id']; m.msgs.push({ type: 'user', key: 'k9', content: ${JSON.stringify('')} + ${JSON.stringify(expected)}, coral_notice: false }); return true; })()`);
            await waitFor(`!!document.querySelector('#live-history-messages [data-msg-key="k9"] .chat-note-raw pre')`, `${tag}: the sent message has its 'What the agent receives'`, 8000);
            assert.equal(await ev(`document.querySelector('#live-history-messages [data-msg-key="k9"] .chat-note-raw pre').textContent`), expected, `${tag}: and it is the text the agent received`);
            assert.equal(await ev(`document.querySelector('#live-history-messages [data-msg-key="k9"] .chat-note-raw summary').textContent`), 'What the agent receives', `${tag}: the disclosure's words`);
            assert.equal(await ev(`document.querySelectorAll('#chat-notes .chat-note-ref').length + document.querySelectorAll('#live-history-messages mark.chat-note-hl').length + document.querySelectorAll('#live-history-messages .chat-note-n').length`), 0, `${tag}: the highlights and the notes clear after Send`);
            assert.equal(await ev(`document.getElementById('chat-notes').hidden`), true, `${tag}: the notes row is gone`);
            assert.notEqual(await ev(`document.getElementById('command-input').placeholder`), 'Add a message (optional)', `${tag}: the box's own words are back after Send`);
            assert.equal(await ev(`Object.keys(localStorage).filter(k => k.startsWith('coral-chat-notes:')).length`), 0, `${tag}: nothing is kept after Send`);

            // a refused send puts the words and the notes back, as it does the words alone
            await addNote('k2', 'The job has no wait and no retry.', 'Is a wait enough?');
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref').length === 1`, `${tag}: a note to send`, 4000);
            await ev(`(() => { const real = window.fetch; window.__fetchBeforeRefusal = real; window.fetch = (u, o = {}) => /\\/send$/.test(String(u)) && (o.method || 'GET').toUpperCase() === 'POST' ? Promise.resolve(new Response(JSON.stringify({ error: 'held' }), { status: 409, headers: { 'content-type': 'application/json' } })) : real(u, o); return true; })()`);
            await ev(`(() => { const t = document.getElementById('command-input'); t.value = 'Again, please.'; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#command-pane [data-on-click="cmd-send"], #command-pane .btn-send').click(); return true; })()`);
            await waitFor(`document.querySelectorAll('#chat-notes .chat-note-ref').length === 1 && document.getElementById('command-input').value === 'Again, please.'`, `${tag}: a refused send brings the note and the words back`, 8000);
            await ev(`(() => { window.fetch = window.__fetchBeforeRefusal; return true; })()`);
        }
        console.log('PASS chat_notes_browser');
    } finally { try { await client.close(); } catch { /* closed */ } }
})().catch(e => { console.error(e); process.exit(1); });
