// The team's Board as a table (#7921, goal #33; task #22445, mock v4): one row a message (kind, its first paragraph as the title, the task and mentions under it, sender, status, time, chevron) under
// dated day lines; a row opens in place to the rest of the message (80 characters wide) with Reply, Copy link and More, and its replies are read inside it (a reply is no row of its own); a Table | Chat
// switch (Table is the default, the choice is remembered), the pills All / Questions / Mentions with their counts, Expand all and Collapse all in the search bar's More menu, Reply puts "@Sender " in
// the composer and posts with reply_to, Copy link is the message's own address and opening it lands on the message (a reply's link opens the message it answers). At 1280 px and 390 px (the status,
// sender and time on a second line, 44 px targets), in the dark and the light theme. Real board over the API. Drives Chrome over CDP
// through agent_view_harness.js against the isolated dev server; with CORAL_SCREENSHOT_DIR set it also saves a picture of each.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const Input = client.Input;
    const B = 'tbl-' + Date.now().toString(36);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const tallShot = async (n, width, height, mobile) => { await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await settle(150); await shot(n); await Emulation.setDeviceMetricsOverride({ width, height: mobile ? 640 : 800, deviceScaleFactor: 1, mobile }); await settle(100); };
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const post = async (who, content, extra = {}) => { const r = await api('POST', `/api/board/${B}/messages`, { subscriber_id: who, content, ...extra }); assert.equal(r.status, 200, `${who} posts: ${JSON.stringify(r)}`); return r.body.id || (r.body.message && r.body.message.id); };
    const httpJson = async (method, p, body, headers = {}) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    let asker = null; // a stand-in agent: only the agent that asked may withdraw its question (task #25483)
    const ROWS = `[...document.querySelectorAll('#mb-messages > .mb-message')].sort((a, b) => a.dataset.messageId - b.dataset.messageId)`; // in the order they were posted: a reply is drawn under its message (#12502), the checks below are about each message
    const HEADS = `${ROWS}.filter(r => !r.classList.contains('mb-thread-reply'))`; // the table's rows: a reply is read inside the message it answers (mock v4)
    const open = async (w, h, mobile, theme, view = 'table', path = `/team/${B}/messages`) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
        await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        await ev(`(async () => { const sc = await import((window.__coralStatic || '/static/') + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme(${JSON.stringify(theme)}); try { localStorage.setItem('coral.board.view', ${JSON.stringify(view)}); } catch {} return true; })()`);
        await Page.navigate({ url: BASE + path }); await Page.loadEventFired(); await install(); await coralReady();
        await waitFor(`document.querySelectorAll('#mb-messages > .mb-message').length >= 6`, 'the board rows', 15000);
        await settle(400);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        for (const [id, t] of [['Orchestrator', 'Orchestrator'], ['QA Engineer', 'QA Engineer'], ['Backend Dev', 'Backend Dev'], ['Lead Developer', 'Lead Developer'], ['Operator', 'Operator']]) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: t, session_name: id + '-s' })).status, 200);
        const firstId = await post('QA Engineer', 'Review of the Inbox patch: approved with two small follow-ups for the empty states. @Orchestrator #7740');
        const qid = await post('Lead Developer', 'Question for @Backend Dev: should group posts reach members, or only the ones they tag?\n\nToday a plain read returns tagged messages.\n\n- the read includes the group\'s posts\n- group posts stay tagged-only\n\nI lean to the second. #7757', { ask: true });
        const rid = await post('Backend Dev', 'Agreed with the second; the count already follows the read.', { reply_to: qid });
        await post('Orchestrator', 'Fine. @Operator please look at the plan when you can: ' + 'a long line that goes on and on to be cut by the row and shown whole when open, '.repeat(4) + '#7809');
        await post('Backend Dev', 'Summary posted. #7809');
        await post('Lead Developer', '@Backend Dev @QA Engineer @Orchestrator six marks in one note, task #7790', { ask: true, reply_to: firstId }); // a reply, three mentions, a task and a question: six marks
        const longReplyText = 'A detailed reply should remain available to read in the conversation. '.repeat(4);
        const longReply = await post('Orchestrator', `${longReplyText}[Reference link](https://example.com/reply)`, { reply_to: qid });

        console.log('1. Desktop: Table is the default, one row a message');
        await open(1280, 800, false, 'dark');
        const t = await ev(`(() => { const rows = ${ROWS}.map(r => { const h = r.querySelector(':scope > .mb-row-toggle'), hr = h.getBoundingClientRect(), body = r.querySelector('.mb-message-body'); return { h: Math.round(hr.height), who: h.querySelector('.mb-row-who').textContent, snippetClamped: (() => { const s = h.querySelector('.mb-row-snippet'); return s.scrollHeight > s.clientHeight + 1; })(), ctx: h.querySelector('.mb-row-tags').textContent.trim(), status: h.querySelector('.mb-row-status').textContent.trim(), thread: r.classList.contains('mb-thread-reply'), who500: getComputedStyle(h.querySelector('.mb-row-who')).fontWeight, bodyShown: body.getClientRects().length > 0, expanded: h.getAttribute('aria-expanded'), reply: r.classList.contains('mb-is-reply'), time: !!h.querySelector('time') && getComputedStyle(h.querySelector('time')).opacity }; }); const day = document.querySelector('#mb-messages > .mb-day'); const box = document.getElementById('mb-messages'); return { view: box.dataset.view, rows, day: day && { text: day.textContent, sticky: getComputedStyle(day).position }, sideways: document.documentElement.scrollWidth > innerWidth + 1, switchPressed: [...document.querySelectorAll('.mb-view-btn')].map(b => b.textContent + ':' + b.getAttribute('aria-pressed')), pills: [...document.querySelectorAll('.mb-pill')].map(b => b.firstChild.textContent + ':' + b.getAttribute('aria-pressed')) }; })()`);
        assert.equal(t.view, 'table'); assert.equal(t.rows.length, 7);
        const heads = t.rows.filter(r => !r.thread);
        assert.deepEqual(t.rows.map(r => r.thread), [false, false, true, false, false, true, true], 'the three replies are threads: ' + JSON.stringify(t.rows.map(r => r.thread)));
        assert.ok(heads.every(r => r.h >= 36 && r.h <= 84 && !r.bodyShown && r.expanded === 'false' && r.time === '1'), 'collapsed rows are up to two lines of title and the context line, 36 to 84 px, with no body: ' + JSON.stringify(heads.map(r => [r.h, r.bodyShown, r.expanded])));
        assert.ok(t.rows.filter(r => r.thread).every(r => r.h === 0), 'a reply is no row of its own in the table (mock v4)');
        assert.ok(heads.some(r => r.snippetClamped), 'a long message is clamped at two lines: ' + JSON.stringify(heads.map(r => r.snippetClamped)));
        assert.ok(/#7740/.test(t.rows[0].ctx) && /@Orchestrator/.test(t.rows[0].ctx), 'the context line names the task and the mention (mock v4): ' + JSON.stringify(t.rows[0].ctx));
        assert.ok(heads.every(r => Number(r.who500) <= 500), 'the sender is nothing bolder than 500: ' + JSON.stringify(heads.map(r => r.who500)));
        assert.equal(t.rows[1].status, 'Answered', 'an answered question says Answered in the status column (mock v4)');
        assert.equal(t.rows[3].status, 'Waiting', 'a post that names the Operator and has no reply is Waiting (mock v4)');
        // six marks (#8147): a reply, three mentions, a task and a question, read inside the message it answers
        const six = await ev(`(() => { const r = ${ROWS}[0]; r.querySelector(':scope > .mb-row-toggle').click(); return new Promise(res => setTimeout(() => res({ replies: [...r.querySelectorAll('.mb-row-reply')].map(x => x.textContent.replace(/\\s+/g, ' ').trim()) }), 250)); })()`);
        assert.ok(six.replies.some(x => /six marks in one note/.test(x) && /Lead Developer/.test(x)), 'the six-marks reply is read inside the message it answers: ' + JSON.stringify(six));
        await ev(`${ROWS}[0].querySelector(':scope > .mb-row-toggle').click(); true`); await settle(150);
        const AMBER = `(() => { const probe = document.createElement('i'); probe.style.color = 'var(--warning-text)'; document.body.appendChild(probe); const w = getComputedStyle(probe).color; probe.remove(); return w; })()`;
        const askNow = await ev(`(() => { const q = document.querySelector('#mb-messages .mb-row-status .mb-row-wait'); return { want: ${AMBER}, got: q && getComputedStyle(q).color }; })()`);
        assert.equal(askNow.got, askNow.want, 'Waiting is the warning amber, not blue: ' + JSON.stringify(askNow));
        assert.ok(t.day && /^Today · /.test(t.day.text) && t.day.sticky === 'sticky', 'a sticky day line with its date (mock v4): ' + JSON.stringify(t.day));
        assert.equal(t.sideways, false, 'nothing scrolls sideways');
        const fills = await ev(`${ROWS}.map(r => { const a = getComputedStyle(r.querySelector('.mb-row-avatar')); return [a.backgroundColor, a.color]; })`);
        const lum = c => { const [r, g, b] = c.match(/\d+/g).slice(0, 3).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        for (const [bg, fg] of fills) { assert.ok(!/rgba\(.*, 0\)/.test(bg), 'a solid avatar: ' + bg); const [a, b] = [lum(bg), lum(fg)].sort((x, y) => y - x); assert.ok((a + 0.05) / (b + 0.05) >= 4.5, `the initial reads 4.5:1 on its circle: ${bg} ${fg}`); }
        assert.deepEqual(t.switchPressed, ['Table:true', 'Chat:false']); assert.deepEqual(t.pills, ['All:true', 'Questions:false', 'Mentions:false']);
        await shot('board-table-1280-dark');

        console.log('2. A row opens in place: the whole message in 80 characters, Reply, Copy link, More; the replies are listed');
        await ev(`${ROWS}[1].querySelector('.mb-row-toggle').click(); true`); await settle(200);
        const o = await ev(`(() => { const r = ${ROWS}[1]; const h = r.querySelector(':scope > .mb-row-toggle'), b = r.querySelector('.mb-message-body'), br = b.getBoundingClientRect(); const px = parseFloat(getComputedStyle(b).fontSize); return { expanded: h.getAttribute('aria-expanded'), controls: h.getAttribute('aria-controls'), bodyId: b.id, shown: br.height > 0, ch: br.width / (px * 0.5), actions: [...r.querySelectorAll('.mb-row-actions button')].map(x => x.textContent + ':' + Math.round(x.getBoundingClientRect().height)), replies: r.querySelector('.mb-row-replies').textContent, nReplies: r.querySelectorAll('.mb-row-reply').length, snippetHidden: getComputedStyle(h.querySelector('.mb-row-snippet')).visibility, hasList: !!b.querySelector('ul'), name: h.textContent.replace(/\\s+/g, ' ').trim() }; })()`);
        assert.equal(o.expanded, 'true'); assert.equal(o.controls, o.bodyId); assert.ok(o.shown && o.hasList, 'the whole message with its list is shown');
        assert.ok(o.ch <= 180, 'the column is about 80 characters (box ' + Math.round(o.ch) + ' half-em units)');
        assert.deepEqual(o.actions.map(a => a.split(':')[0]), ['Open task #7757', 'Reply', 'Copy link', 'More']); assert.ok(o.nReplies === 2 && /Backend Dev/.test(o.replies) && !/Replies \(/.test(o.replies), 'the two replies are read inside it, no title over them (mock v4): ' + o.replies);
        assert.equal(o.snippetHidden, 'visible', 'mock v4: the title stays; the box under it has the rest');
        await shot('board-table-open-1280-dark');
        const fullReply = await ev(`(() => { const r = document.querySelector('#mb-messages > .mb-message[data-message-id="${qid}"]'); const item = [...r.querySelectorAll('.mb-row-reply')].find(x => x.textContent.includes(${JSON.stringify(longReplyText.trim().slice(0, 40))})); const text = item?.querySelector('.mb-row-reply-words'); return { found: !!item, text: text?.textContent || '', clamped: text?.classList.contains('is-clamped'), link: text?.querySelector('a')?.href, more: item?.querySelector('.mb-row-reply-more')?.textContent }; })()`);
        assert.ok(fullReply.found && fullReply.clamped && fullReply.text.includes(longReplyText.trim()) && fullReply.link === 'https://example.com/reply' && fullReply.more === 'Show more', 'long reply is present, expandable and keeps its clickable link: ' + JSON.stringify(fullReply));
        await ev(`document.querySelector('#mb-messages > .mb-message[data-message-id="${qid}"] .mb-row-reply-more').click(); true`); await settle(100);
        assert.equal(await ev(`(() => { const w = document.querySelector('#mb-messages > .mb-message[data-message-id="${qid}"] .mb-row-reply-words'); return w.classList.contains('is-clamped') || w.textContent.includes('…'); })()`), false, 'Show more reveals the complete reply in place');
        await tallShot('board-table-reply-expanded-1280-dark', 1280, 1200, false);
        assert.equal(await ev(`!!document.querySelector('#mb-messages .mb-row-reply-open')`), false, 'no Open reply button: the reply is read here (mock v4)');
        await ev(`document.querySelector('#mb-messages > .mb-message[data-message-id="${qid}"] .mb-row-toggle').click(); true`); await settle(150);
        assert.equal(await ev(`${ROWS}[1].querySelector('.mb-row-toggle').getAttribute('aria-expanded')`), 'false', 'a second press closes it');

        console.log('3. Keyboard: Enter and Space open and close a row; one Tab stop a row');
        await ev(`(() => { const h = ${ROWS}[0].querySelector('.mb-row-toggle'); h.focus(); return document.activeElement === h; })()`);
        const key = async (k, code) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, text: k === 'Enter' ? '\r' : ' ' }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code }); await settle(120); };
        await key('Enter', 'Enter');
        assert.equal(await ev(`document.activeElement.getAttribute('aria-expanded')`), 'true', 'Enter opens'); await key(' ', 'Space');
        assert.equal(await ev(`document.activeElement.getAttribute('aria-expanded')`), 'false', 'Space closes');
        assert.equal(await ev(`${HEADS}.every(r => r.querySelectorAll(':scope > .mb-row-toggle').length === 1 && (r.contains(document.activeElement) || getComputedStyle(r.querySelector('.mb-message-header .mb-msg-more')).display === 'none'))`), true, 'the chat\'s per-row buttons are not Tab stops in the table (the row in focus shows its hover actions, mock v4)');

        console.log('4. Pills: Questions and Mentions me');
        await ev(`[...document.querySelectorAll('.mb-pill')].find(b => b.firstChild.textContent === 'Questions').click(); true`); await settle(150);
        assert.equal(await ev(`${ROWS}.filter(r => r.getClientRects().length).length`), 1, 'Questions shows the question (the six-marks question is a reply, read inside its message)');
        await ev(`[...document.querySelectorAll('.mb-pill')].find(b => b.firstChild.textContent === 'Mentions').click(); true`); await settle(150);
        assert.equal(await ev(`${ROWS}.filter(r => r.getClientRects().length).map(r => r.querySelector('.mb-row-who').textContent).join()`), 'Orchestrator', 'Mentions me shows the message that names the Operator');
        await ev(`[...document.querySelectorAll('.mb-pill')].find(b => b.firstChild.textContent === 'All').click(); true`); await settle(150);
        assert.equal(await ev(`${ROWS}.filter(r => r.getClientRects().length).length`), 4, 'All: the four messages (the three replies are read inside theirs)');
        assert.deepEqual(await ev(`[...document.querySelectorAll('.mb-pill')].map(b => b.firstChild.textContent + ' ' + b.lastChild.textContent)`), ['All 4', 'Questions 1', 'Mentions 1'], 'each pill counts its rows (mock v4)');

        console.log('5. Expand all and Collapse all are in the search bar\'s More menu');
        const more = async label => { await ev(`(() => { const b = [...document.querySelectorAll('#mb-tools button')].find(x => x.getAttribute('aria-label') === 'More board actions' || /More/.test(x.getAttribute('aria-label') || '')); b.click(); return true; })()`); await settle(150); await ev(`[...document.querySelectorAll('#mb-tools [role=menuitem], #mb-tools .list-bar-more-menu button, #mb-tools [role=menu] button')].find(x => x.textContent.trim() === ${JSON.stringify(label)}).click(); true`); await settle(250); };
        await more('Expand all');
        assert.equal(await ev(`${HEADS}.every(r => r.classList.contains('mb-open') && r.querySelector('.mb-row-toggle').getAttribute('aria-expanded') === 'true')`), true, 'Expand all opens every row');
        await more('Collapse all');
        assert.equal(await ev(`${ROWS}.every(r => !r.classList.contains('mb-open'))`), true, 'Collapse all closes them');

        console.log('6. Reply puts the name in the composer; the post carries reply_to');
        await ev(`${ROWS}[0].querySelector('.mb-row-toggle').click(); true`); await settle(150);
        await ev(`${ROWS}[0].querySelector('.mb-row-actions').querySelectorAll('button').forEach(b => { if (b.textContent === 'Reply') b.click(); }); true`); await settle(150);
        const c = await ev(`({ value: document.getElementById('mb-post-input').value, focused: document.activeElement === document.getElementById('mb-post-input') })`);
        assert.deepEqual(c, { value: '@QA Engineer ', focused: true });
        await ev(`(() => { const i = document.getElementById('mb-post-input'); i.value += 'thanks, noted'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#mb-board .mb-post-send-btn').click(); return true; })()`);
        // 7 rows are on screen before the send, so a row count passes at once and the read below raced the post: wait for the message itself
        let mine;
        for (let i = 0; i < 100 && !mine; i++) {
            const posted = await ev(`fetch('/api/board/${B}/messages/all?limit=20').then(r => r.json())`);
            mine = (Array.isArray(posted) ? posted : (posted.messages || [])).find(m => /thanks, noted/.test(m.content));
            if (!mine) await settle(100);
        }
        assert.ok(mine && mine.reply_to, 'the post carries reply_to: ' + JSON.stringify(mine));
        assert.ok(await ev(`${ROWS}[0].classList.contains('mb-open')`), 'the open row stayed open when a message arrived');

        console.log('6b. A Question that is answered says so on its collapsed row, without a reload (#8170)');
        const liveQ = await post('Lead Developer', '@Backend Dev is the live question answered yet?', { ask: true });
        const badgeOf = id => ev(`(() => { const r = document.querySelector('#mb-messages > .mb-message[data-message-id="${id}"]'); if (!r) return null; return { head: [...r.querySelectorAll(':scope > .mb-row-toggle .mb-ask-badge')].map(b => b.textContent.trim()), chat: [...r.querySelectorAll(':scope > .mb-message-header .mb-ask-badge')].map(b => b.textContent.trim()), open: r.classList.contains('mb-open') }; })()`);
        await waitFor(`!!document.querySelector('#mb-messages > .mb-message[data-message-id="${liveQ}"]')`, 'the live question', 25000);
        assert.deepEqual(await badgeOf(liveQ), { head: ['Question'], chat: ['Question'], open: false }, 'a Question nobody has answered');
        await post('Backend Dev', 'Yes, answered.', { reply_to: liveQ });
        await waitFor(`(() => { const r = document.querySelector('#mb-messages > .mb-message[data-message-id="${liveQ}"]'); return !!r && /nswered/.test(r.querySelector(':scope > .mb-row-toggle .mb-ask-badge').textContent); })()`, 'the Question says it is answered', 25000);
        assert.deepEqual(await badgeOf(liveQ), { head: ['Answered'], chat: ['Question · answered'], open: false }, 'the collapsed row says Answered (mock v4), the chat header Question · answered, without a reload');
        console.log('   ✓');
        console.log('7. Copy link is the message\'s own address, and opening it lands on the message');
        const link = await ev(`(() => { let got = ''; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { got = t; } } }); ${ROWS}[0].querySelectorAll('.mb-row-actions button').forEach(b => { if (b.textContent === 'Copy link') b.click(); }); return new Promise(r => setTimeout(() => r(got), 200)); })()`);
        const first = await ev(`${ROWS}[0].dataset.messageId`);
        assert.ok(link.endsWith(`/team/${B}/board/${first}`), 'the link: ' + link);
        await open(1280, 800, false, 'dark', 'table', `/team/${B}/messages/${qid}`);
        await waitFor(`document.querySelector('#mb-messages > .mb-message[data-message-id="${qid}"].mb-open')`, 'the linked message opens', 10000);
        await open(1280, 800, false, 'dark', 'table', `/team/${B}/messages/${longReply}`);
        await waitFor(`document.querySelector('#mb-messages > .mb-message[data-message-id="${qid}"].mb-open')`, 'a reply\'s link opens the message it answers (the reply is read there)', 10000);

        console.log('8. Chat view: the same rows, the table\'s head hidden; the choice is remembered');
        await ev(`[...document.querySelectorAll('.mb-view-btn')].find(b => b.textContent === 'Chat').click(); true`); await settle(300);
        const ch = await ev(`({ view: document.getElementById('mb-messages').dataset.view, head: ${ROWS}.some(r => r.querySelector(':scope > .mb-row-toggle').getClientRects().length), body: ${ROWS}.every(r => r.querySelector('.mb-message-body').getClientRects().length), stored: localStorage.getItem('coral.board.view') })`);
        assert.deepEqual(ch, { view: 'chat', head: false, body: true, stored: 'chat' });
        await shot('board-chat-1280-dark');
        await open(1400, 900, false, 'dark', 'chat');
        assert.equal(await ev(`document.getElementById('mb-messages').dataset.view`), 'chat', 'a reload keeps Chat');
        // The Table fills the pane (#8504); Chat keeps its reading width (#8553).
        // Require room beyond the cap so this cannot pass on a narrow column by accident.
        const chatWidth = await ev(`(() => {
            const feed = document.getElementById('mb-messages');
            return { table: feed.classList.contains('mb-table'), feed: Math.round(feed.getBoundingClientRect().width), column: Math.round(document.getElementById('mb-board').getBoundingClientRect().width) };
        })()`);
        assert.equal(chatWidth.table, false, 'the width check measures Chat, not Table');
        assert.ok(chatWidth.column > 840, 'at 1400 px the column leaves room to exercise the Chat cap: ' + JSON.stringify(chatWidth));
        assert.equal(chatWidth.feed, 840, 'Chat caps its feed at 840 px even when its column is wider');

        console.log('9. Light theme');
        await open(1280, 800, false, 'light', 'table');
        await ev(`${ROWS}[1].querySelector('.mb-row-toggle').click(); true`); await settle(200);
        await shot('board-table-open-1280-light');

        console.log('10. Phone: two-line rows (the title, then the status, sender and time), the context with the row, 44 px targets');
        for (const theme of ['dark', 'light']) {
            await open(390, 640, true, theme, 'table'); // 640 px high: the fixture's messages must overflow the board's box for a row to be scrolled under the day line
            const p = await ev(`(() => ({ rows: ${HEADS}.map(r => { const h = r.querySelector(':scope > .mb-row-toggle'), s = h.querySelector('.mb-row-snippet'), lh = parseFloat(getComputedStyle(s).lineHeight) || 16, t = h.querySelector('.message-time').getBoundingClientRect(), c = h.querySelector('.mb-row-chev').getBoundingClientRect(), w = h.querySelector('.mb-row-sender').getBoundingClientRect(); return { h: Math.round(h.getBoundingClientRect().height), lines: Math.round(s.getBoundingClientRect().height / lh), timeRight: Math.round(c.left - t.right), below: w.top >= s.getBoundingClientRect().bottom - 1, save: [...r.querySelectorAll('.mb-save-btn')].filter(b => b.getClientRects().length).length }; }), sideways: document.documentElement.scrollWidth > innerWidth + 1 }))()`);
            assert.ok(p.rows.every(r => r.h >= 44 && r.lines <= 3 && r.below), `${theme}: each row is at least 44 px, its title up to three lines, the sender under it: ` + JSON.stringify(p.rows));
            assert.ok(p.rows.every(r => r.timeRight >= 0 && r.timeRight <= 24), `${theme}: the time sits at the right, by the chevron (mock v4): ` + JSON.stringify(p.rows.map(r => r.timeRight)));
            assert.ok(p.rows.every(r => r.save === 0), `${theme}: no bookmark on a row: Save for later is in its More (mock v4)`);
            assert.equal(p.sideways, false, 'nothing scrolls sideways');
            const tools = await ev(`(() => { const picks = [...document.querySelectorAll('#mb-tools .mb-pick')].filter(x => x.getClientRects().length).map(x => ({ top: Math.round(x.getBoundingClientRect().top), h: Math.round(x.getBoundingClientRect().height), text: x.selectedOptions[0].textContent })); const icons = [...document.querySelectorAll('#mb-tools .list-bar-toggle, #mb-tools .list-bar-more-btn')].filter(x => x.getClientRects().length).map(x => Math.round(x.getBoundingClientRect().top)); return { picks, icons, heads: ${HEADS}.length }; })()`);
            assert.ok(tools.picks.length === 2 && tools.picks[0].text === 'All ' + tools.heads && tools.picks[1].text === 'View: Table' && tools.picks.every(x => x.h >= 44), `${theme}: the phone's two menus, All <rows> and View: Table, 44 px (mock v4): ` + JSON.stringify(tools));
            assert.ok(tools.icons.every(top => Math.abs(top - tools.picks[0].top) <= 8), `${theme}: the filter and More icons are on the menus' line: ` + JSON.stringify(tools));
            await shot(`board-table-390-${theme}`);
            await ev(`${ROWS}[1].querySelector('.mb-row-toggle').click(); true`); await settle(250);
            const q = await ev(`(() => { const r = ${ROWS}[1]; return { ctx: r.querySelector(':scope > .mb-row-toggle .mb-row-tags').getClientRects().length > 0, buttons: [...r.querySelectorAll('.mb-row-actions button')].map(b => Math.round(b.getBoundingClientRect().height)), replies: r.querySelectorAll('.mb-row-reply').length, wide: Math.round(r.querySelector('.mb-message-body').getBoundingClientRect().width) }; })()`);
            assert.ok(q.ctx && q.replies === 2 && q.buttons.length >= 4 && q.buttons.every(h => h >= 44), `${theme}: the open message keeps its context line, reads its replies, and its buttons are 44 px: ` + JSON.stringify(q));
            await shot(`board-table-open-390-${theme}`);
            const FIND = `[...document.querySelector('#mb-messages > .mb-message[data-message-id="${qid}"]').querySelectorAll('.mb-row-reply')].find(x => x.textContent.includes(${JSON.stringify(longReplyText.trim().slice(0, 40))}))`;
            const phoneReply = await ev(`(() => { const item = ${FIND}; return { found: !!item, text: item?.querySelector('.mb-row-reply-words')?.textContent || '', clamped: item?.querySelector('.mb-row-reply-words')?.classList.contains('is-clamped'), target: item?.querySelector('.mb-row-reply-more') && Math.round(item.querySelector('.mb-row-reply-more').getBoundingClientRect().height) }; })()`);
            assert.ok(phoneReply.found && phoneReply.clamped && phoneReply.text.includes(longReplyText.trim()) && phoneReply.target >= 44, `${theme}: phone shows the complete reply text with a 44 px expansion target: ` + JSON.stringify(phoneReply));
            await ev(`(() => { const item = ${FIND}; item.querySelector('.mb-row-reply-more').click(); item.scrollIntoView({ block: 'center' }); return true; })()`); await settle(150);
            assert.equal(await ev(`${FIND}.querySelector('.mb-row-reply-words').classList.contains('is-clamped')`), false, `${theme}: Show more expands in place on phone`);
            await tallShot(`board-table-reply-expanded-390-${theme}`, 390, 1200, true);
            // The open row's tags are not under the sticky day line: a row opened while its top is scrolled under the line is brought into view with 8 px or more below the line.
            await ev(`${ROWS}[1].querySelector('.mb-row-toggle').click(); true`); await settle(200);
            await ev(`(() => { const box = document.getElementById('mb-messages'), r = ${ROWS}[1]; box.scrollTo({ top: r.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop + 12, behavior: 'instant' }); /* by the boxes' own rects, and instant: the board scrolls smoothly, and an animated scroll still running when the row is opened moved the row after the product had measured it */ return true; })()`); await settle(200);
            await ev(`${ROWS}[1].querySelector('.mb-row-toggle').click(); true`); await settle(300);
            await settle(300);
            const under = await ev(`(() => { const r = ${ROWS}[1], d = document.querySelector('#mb-messages > .mb-day').getBoundingClientRect(); return { open: r.classList.contains('mb-open'), gap: Math.round(r.getBoundingClientRect().top - d.bottom) }; })()`);
            assert.ok(under.open && under.gap >= 8, `${theme}: the opened row starts 8 px or more below the day line: ` + JSON.stringify(under));
            await shot(`board-table-open-below-day-390-${theme}`);
        }
        console.log('10b. A Question its asker withdrew says Withdrawn, never Answered (task #25483)');
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Port Asker', job_title: 'Port Asker' });
        asker = await launchStandIn((method, p, body) => httpJson(method, p, p === '/api/sessions/launch' ? { ...body, board_id: B } : body), { displayName: 'Port Asker' });
        assert.ok(asker.sid && asker.token, 'a real stand-in agent token: ' + asker.diag);
        const liveList = await (await fetch(BASE + '/api/sessions/live')).json(), me = (Array.isArray(liveList) ? liveList : liveList.sessions || []).find(x => x.session_id === asker.sid);
        assert.ok(me, 'the stand-in is live');
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Port Asker', job_title: 'Port Asker', session_name: `${me.agent_type}-${asker.sid}` })).status < 300);
        const AS = { 'X-Coral-Session-Token': asker.token };
        const wq = await httpJson('POST', `/api/board/${B}/messages`, { subscriber_id: 'Port Asker', content: '@Operator which port should the preview use?', ask: true }, AS);
        assert.equal(wq.status, 200, 'the agent asks: ' + JSON.stringify(wq));
        const withdrawnQ = wq.data.id || (wq.data.message && wq.data.message.id);
        const wd = await httpJson('POST', `/api/board/${B}/asks/${withdrawnQ}/close`, { withdraw: true, note: 'found it in the docs' }, AS);
        assert.ok(wd.status === 200 && wd.data.withdrawn === true, 'the asker withdraws it: ' + JSON.stringify(wd));
        for (const [w, h, mobile] of [[1280, 800, false], [390, 640, true]]) {
            await open(w, h, mobile, 'dark');
            await waitFor(`!!document.querySelector('#mb-messages > .mb-message[data-message-id="${withdrawnQ}"]')`, 'the withdrawn question', 15000);
            await ev(`document.querySelector('#mb-messages > .mb-message[data-message-id="${withdrawnQ}"]').scrollIntoView({ block: 'center' }); true`); await settle(150);
            await shot(`board-table-withdrawn-${w}-dark`); // before the checks: on the old code this is the before picture
            const wb = await ev(`(() => { const r = document.querySelector('#mb-messages > .mb-message[data-message-id="${withdrawnQ}"]'), words = sel => [...r.querySelectorAll(sel)].map(b => b.textContent.trim()); const b = r.querySelector(':scope > .mb-row-toggle .mb-row-status .is-withdrawn'), a = document.querySelector('#mb-messages > .mb-message[data-message-id="${liveQ}"] > .mb-row-toggle .mb-row-status .mb-ask-badge'); return { head: words(':scope > .mb-row-toggle .mb-row-status .is-withdrawn'), chat: words(':scope > .mb-message-header .is-withdrawn'), asks: r.querySelectorAll('.mb-ask-badge').length, title: b && b.title, color: b && getComputedStyle(b).color, bg: b && getComputedStyle(b).backgroundColor, answeredBg: getComputedStyle(a).backgroundColor, amber: ${AMBER} }; })()`);
            assert.deepEqual([wb.head, wb.chat, wb.asks], [['Withdrawn'], ['Question · withdrawn'], 0], `${w}: the withdrawn question says Withdrawn, never Answered: ` + JSON.stringify(wb));
            assert.equal(wb.title, 'withdrawn by Port Asker: found it in the docs', `${w}: its title is the server's note`);
            assert.ok(wb.color !== wb.amber && wb.bg !== wb.answeredBg, `${w}: neither the amber of an open question nor the green of an answer: ` + JSON.stringify(wb));
            assert.equal(await badgeOf(liveQ).then(x => x.head[0]), 'Answered', `${w}: the answered question still says Answered`);
        }
        console.log('   ✓');
        console.log('11. Reply on an Operator row writes @Operator, not @You (#17960)');
        await open(1280, 800, false, 'dark');
        const opId = await post('Operator', 'Check the release notes before tagging.');
        await waitFor(`!!document.querySelector('#mb-messages > .mb-message[data-message-id="${opId}"]')`, 'the Operator row', 15000);
        const opRow = await ev(`(() => { const r = document.querySelector('#mb-messages > .mb-message[data-message-id="${opId}"]'); const who = r.querySelector('.mb-row-who'); return { text: who.textContent, title: who.getAttribute('title') }; })()`);
        assert.equal(opRow.text, 'You', 'the row says You');
        assert.equal(opRow.title, 'Operator', 'the title is the real sender');
        const qr = await ev(`(() => { const r = document.querySelector('#mb-messages > .mb-message[data-message-id="${opId}"]'); const b = r.querySelector('.mb-qr') || r.querySelector('button[data-on-click="mb-msg-reply"]'); return b ? { sender: b.dataset.sender, label: b.getAttribute('aria-label') } : null; })()`);
        assert.ok(qr, 'the Reply button exists on the Operator row');
        assert.equal(qr.sender, 'Operator', 'Reply targets @Operator, not @You: ' + JSON.stringify(qr));
        assert.match(qr.label, /Reply to Operator/, 'the aria-label names Operator: ' + qr.label);
        console.log('   ✓');
        console.log('PASS the Board as a table');
    } finally { if (asker && asker.stop) await asker.stop().catch(() => {}); await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
