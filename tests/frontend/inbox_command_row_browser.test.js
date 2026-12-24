// #14173 (the Beta Tester's second run): a permission row shows the command it wants to run, one line cut with an ellipsis, with what Yes allows (the whole command is the tooltip and the card's text); and while a mouse pointer
// rests over the list, a new row that arrives does not move the rows under it (a click opened the wrong item): a line says new items wait, and they appear when the pointer leaves. 1280 and 390 px, real clicks and a real pointer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { openFolded } = require('./helpers/needs_ledger');

const CMD = ['cd /Users/qa/work/app && npm run build -- --mode=production --out-dir=dist/releases/2026-11-07/with/a/very/long/path/that/keeps/going/and/going/and/going/and/going/and/going/and/going', 'npm test -- --reporter=dot', 'git status --short'].join('\n');
const MENU = (extra = {}) => ({ question: 'Bash command Do you want to proceed?', title: 'Bash command', ask_id: 'cmd-ask', target: CMD, options: [{ n: 1, label: 'Yes', action: 'select', selected: true }, { n: 2, label: 'No', action: 'select' }], ...extra });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 600)); /* sleep-ok: the theme colour transition has ended, so the shot is the settled page (#19941) */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__status = 200; window.__po = ${JSON.stringify(MENU())}; window.__ws = 1; window.__waiting = true;
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify(window.__status === 200 ? { ok: true } : { code: 'trust_changed', error: 'The folder to trust changed.' }), { status: window.__status, headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return new Promise(r => setTimeout(() => r(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: window.__po }), { headers: { 'content-type': 'application/json' } })), window.__chatDelay || 0));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: window.__waiting, waiting_kind: 'permission', waiting_summary: window.__sum || 'Notification: Claude needs your permission', waiting_since: 'w' + window.__ws });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, `${at}the agent`, 8000);
            const refresh = () => ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await refresh();
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '1'`, `${at}the waiting badge`, 8000);
            if (mobile) { // the phone's real path: the view menu, then the Inbox's list
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, `${at}Inbox in the view menu`, 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await waitFor(`!!document.querySelector('#mobile-inbox-list .sidebar-pane')`, `${at}the phone list of the Inbox`, 8000);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);

            const rowButtons = () => ev(`[...document.querySelectorAll('#group-table-view .inbox-answers button:not(.inbox-dismiss):not(.inbox-cmd-more)')].map(b => b.textContent)`);
            // a real click on a button of the row: scrolled into view, the point on it is the button itself, never something over it
            const click = async text => {
                const p = await ev(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(x => x.textContent === ${JSON.stringify(text)}); if (!b) return null; b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y); return { x, y, ok: !!hit && (hit === b || b.contains(hit)), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) }; })()`);
                if (!p) return null;
                await Input.dispatchMouseEvent({ type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
                return p;
            };
            // a new ask in the row: the agent stops waiting (the row goes) and waits again on this menu
            let closedRow = null;
            const show = async (po, expect) => {
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 }); // the pointer is off the list: a pointer resting on it holds new rows back (walk 23 M9)
                await ev(`window.__waiting = false; window.__answers = []; window.__status = 200; true`); await refresh();
                await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 0`, `${at}the row leaves`, 8000);
                await ev(`window.__po = ${JSON.stringify(po)}; window.__ws += 1; window.__waiting = true; true`); await refresh();
                await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.querySelectorAll('#group-table-view .inbox-answers button:not(.inbox-dismiss):not(.inbox-cmd-more)').length === ${expect}`, `${at}the row's ${expect} choice(s)`, 10000);
                await new Promise(r => setTimeout(r, 400)); // sleep-ok: the folded table settles after the first paint
                // task #28842: closed, the permission row is one title line and one meta line (as tall as a review row): no command block, no buttons; its Show details opens them
                closedRow = await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row'), vis = n => !!n && n.getClientRects().length > 0; return { h: Math.round(r.getBoundingClientRect().height), block: vis(r.querySelector('.inbox-cmd-block')), buttons: [...r.querySelectorAll('.inbox-answers button')].filter(vis).length }; })()`);
                await openFolded(ev, waitFor);
                await ev(framesJs(3)); // opened, the block is measured again by its size observer: read the row after that report
            };

            // what the row draws: the block (every line of the command, wrapped), Claude's own line under it, the Yes sentence, and whether a Yes is on the row; the invariant: Yes is on the row exactly when the block is not clipped
            const rowState = () => ev(`(() => { const c = document.querySelector('#group-table-view .inbox-answers'); const blk = c && c.querySelector('.inbox-cmd-block'); if (!blk) return null; const r = blk.getBoundingClientRect(); const yes = [...c.querySelectorAll('button:not(.inbox-dismiss):not(.inbox-cmd-more)')].filter(b => b.textContent === 'Yes' && !b.hidden && b.getClientRects().length > 0); return { text: blk.textContent, note: (c.querySelector('.inbox-cmd-note') || {}).textContent || '', sentence: (c.querySelector('.inbox-yes-note') || {}).textContent || '', clipped: blk.scrollHeight > blk.clientHeight + 1, yes: yes.length, no: [...c.querySelectorAll('button')].filter(b => b.textContent === 'No').length, h: Math.round(r.height), lines: Math.round(blk.clientHeight / (parseFloat(getComputedStyle(blk).lineHeight) || 1)), left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth, mono: /mono|courier|menlo|consolas|ui-monospace/i.test(getComputedStyle(blk).fontFamily) }; })()`);
            const consistent = (s, what) => check(s && (s.yes === 1) === !s.clipped && s.no === 1, `${at}${what}: Yes is on the row exactly when the block is not clipped, No always: ` + JSON.stringify(s));
            // the row's parts never lie over one another (#19870 round 3: 'Claude · dir' was drawn over the command box): the code box, the Yes sentence, the answer buttons and the Claude line each have their own place
            const noOverlap = async what => {
                const o = await ev(`(() => { const row = document.querySelector('#group-table-view .inbox-answers')?.closest('.nl-row'); if (!row) return null; const q = s => [...row.querySelectorAll(s)].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'); const parts = [...q('.inbox-cmd-block').map(e => ['code', e]), ...q('.inbox-yes-note').map(e => ['yes-sentence', e]), ...q('.inbox-answers button').map(e => ['button ' + e.textContent, e]), ...q('.inbox-command-runtime').slice(0, 1).map(e => ['claude-line', e])]; const hit = []; for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) { const a = parts[i][1].getBoundingClientRect(), b = parts[j][1].getBoundingClientRect(); if (parts[i][1].contains(parts[j][1]) || parts[j][1].contains(parts[i][1])) continue; if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) hit.push(parts[i][0] + ' over ' + parts[j][0]); } return { n: parts.length, hit }; })()`);
                check(o && o.n >= 3 && o.hit.length === 0, `${at}${what}: no part of the row lies over another: ` + JSON.stringify(o));
            };
            // observers: a command block's ResizeObserver goes when its cell is drawn again, so repeated redraws do not pile them up
            await ev(`(() => { const R = window.ResizeObserver; if (!window.__roLive) { window.__roLive = new Set(); window.ResizeObserver = class extends R { observe(t, o) { if (t && t.classList && t.classList.contains('inbox-cmd-block')) window.__roLive.add(this); return super.observe(t, o); } disconnect() { window.__roLive.delete(this); return super.disconnect(); } }; } return true; })()`);
            // 1) a one-line command, with Claude's own line under it: whole, in code type, Yes and No
            const ONE = 'git status --short';
            await show(MENU({ target: ONE, target_note: 'This command requires approval' }), 2);
            check(closedRow && !closedRow.block && closedRow.buttons === 0 && closedRow.h <= (w === 390 ? 105 : 80), `${at}a closed permission row is one compact line, no command block and no buttons: ` + JSON.stringify(closedRow));
            let st = await rowState();
            check(st && st.text === ONE && st.note === 'This command requires approval' && st.mono && !st.clipped && st.yes === 1 && st.no === 1 && st.left >= 0 && st.right <= st.vw, `${at}a one-line command with Claude's line under it: ` + JSON.stringify(st));
            check(!/Yes lets it run/.test(st.sentence), `${at}mock v3: the permission row has no 'Yes lets it run this once' helper line (#20146): ` + JSON.stringify(st.sentence));
            await noOverlap('a one-line command');
            for (const th of ['light', 'dark']) { await ev(`document.documentElement.setAttribute('data-theme', '${th}'); true`); await shot(`command-row-${w}-${th}`); } await ev(`document.documentElement.removeAttribute('data-theme'); true`); // #19929: both themes for the paired shots
            if (process.env.CORAL_SCREENSHOT_DIR) { await show(MENU({ target: 'git push origin main --tags && gh release view v2.1.1 --json url,tagName' }), 2); for (const th of ['light', 'dark']) { await ev(`document.documentElement.setAttribute('data-theme', '${th}'); true`); await shot(`command-row-two-line-${w}-${th}`); } await ev(`document.documentElement.removeAttribute('data-theme'); true`); await show(MENU({ target: ONE, target_note: 'This command requires approval' }), 2); } // #19941: the mock's two-line command, for the paired shots
            // #19929 (QA2 on #19919, the approved mock's permission card): the card is the command box and the buttons; the agent's own 'This command requires approval' line is not drawn at either width, and the phone does not draw the helper sentence either (the text stays for a screen reader)
            { const o = await ev(`(() => { const row = document.querySelector('#group-table-view .inbox-answers')?.closest('.nl-row'); const seen = e => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none'; }; const leaves = [...row.querySelectorAll('*')].filter(e => !e.children.length && e.textContent.trim() && seen(e)); const n = re => leaves.filter(e => re.test(e.textContent)).length; return { agentLine: n(/This command requires approval/), ask: n(/Do you want to proceed/), yes: n(/Yes lets it run this once/), h: Math.round(row.getBoundingClientRect().height) }; })()`);
              check(o.agentLine === 0 && o.ask === 0 && o.yes === 0, `${at}the card draws no agent line and no 'Do you want to proceed?', and no Yes sentence at any width (mock v3, #20146): ` + JSON.stringify(o)); }
            { const t = await ev(`[...document.querySelectorAll('#group-table-view button.inbox-answer')].find(b => b.textContent === 'Yes')?.title`); check(/once/.test(t || ''), `${at}where the sentence is not drawn, the Yes button says it runs the command once: ` + JSON.stringify(t)); } // Security's INFO on #19929
            if (w === 1280) { // #19941 (QA2 on #19929, the mock's card): the command box, then the sentence UNDER it, then Claude's line at the left of Yes and No on one line
              const g = await ev(`(() => { const row = document.querySelector('#group-table-view .inbox-answers').closest('.nl-row'), r = e => e && e.getBoundingClientRect(), box = r(row.querySelector('.inbox-cmd-block')), sen = r(row.querySelector('.inbox-yes-note')), yes = r([...row.querySelectorAll('button.inbox-answer')].find(b => b.textContent === 'Yes')), meta = r(row.querySelector('.ir-quote-line')); return { sentenceBelowBox: !sen || sen.height < 2 || sen.top >= box.bottom - 1, buttonsBelowSentence: yes.top >= box.bottom - 1, metaAboveCommand: meta.bottom <= box.top + 1, metaFitsBox: meta.left >= r(row).left - 1 && meta.right <= r(row).right + 1, title: row.querySelector('.nl-title').textContent, titleSeen: (() => { const w = row.querySelector('.nl-title'); return getComputedStyle(w).visibility === 'visible' && w.getBoundingClientRect().height > 8; })() }; })()`);
              check(g.sentenceBelowBox && g.buttonsBelowSentence && g.metaAboveCommand && g.metaFitsBox && /^qa (asked for permission|needs permission|wants to run a command)$/.test(g.title) && g.titleSeen, `${at}v19 (the approved Needs you mock): the card's title names the agent and what it asks ('needs permission', or 'wants to run a command' for a Wants to run: line), never a tool's own name, its agent and team line sits above the command, Yes/No below: ` + JSON.stringify(g)); }
            // five cells drawn and thrown away (a row drawn again, a row gone): each one's observer goes with its block
            await ev(`window.__po = ${JSON.stringify(MENU({ target: 'echo one\\necho two' }))}; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'inbox_answer.js'); const s = window.__qaState.liveSessions[0]; for (let i = 0; i < 5; i++) { const c = m.answerCell({ ...s, waiting_since: 'obs' + i }); document.body.append(c); await new Promise(r => setTimeout(r, 500)); /* sleep-ok: the cell reads its ask and draws */ c.remove(); await new Promise(r => setTimeout(r, 250)); /* sleep-ok: the observer reports the removal */ } return true; })()`);
            const live = await ev(`window.__roLive.size`);
            check(live <= 1, `${at}after five cells drawn and removed at most one command-block observer is live (the row's own), not ${live}`);
            // a freshly drawn Yes ignores clicks for about 400 ms, so a row that arrives under a click cannot be approved by it (#14302); a deliberate return of the pointer arms it at once
            await show(MENU({ target: ONE }), 2);
            await ev(`window.__answers = []; window.__ws += 1; true`); await refresh();
            await waitFor(`!!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`, `${at}a freshly drawn Yes is arming`, 4000);
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-answers button')].filter(b => b.textContent === 'Yes').forEach(b => b.click()); true`);
            await new Promise(r => setTimeout(r, 250)); // sleep-ok: a click that is ignored settles
            check((await ev(`window.__answers.length`)) === 0, `${at}a click on a freshly drawn Yes answers nothing`);
            await new Promise(r => setTimeout(r, 450)); // sleep-ok: the 400 ms pass
            check(!(await ev(`!!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`)), `${at}after 400 ms the Yes is armed`);
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-answers button')].filter(b => b.textContent === 'Yes').forEach(b => b.click()); true`);
            await waitFor(`window.__answers.length === 1`, `${at}the Yes answers once armed`, 5000);
            // a redraw of the SAME ask keeps its Yes armed (Needs you redraws often): arm, wait 400 ms, force a real redraw (the list filtered to no row and cleared: a row that matches the filter is
            // kept on the page, its Yes and all, task #27105), click at once: it answers
            await show(MENU({ target: ONE }), 2);
            await ev(`window.__answers = []; true`);
            await new Promise(r => setTimeout(r, 650)); // sleep-ok: the 400 ms of the first drawing pass
            await ev(`window.__oldYes = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(b => b.textContent === 'Yes'); (async () => { const m = await import((window.__coralStatic || '/static/') + 'inbox_sidebar.js'); m.filterInbox('no row matches this'); await new Promise(r => setTimeout(r, 300)); m.filterInbox(''); return true; })()`); // sleep-ok: the list redraws for the filter before it is cleared
            await waitFor(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(x => x.textContent === 'Yes'); return !!b && b !== window.__oldYes; })()`, `${at}the row is drawn again (a new Yes button)`, 6000);
            check(!(await ev(`!!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`)), `${at}the Yes of the same ask is not arming again after a redraw`);
            await ev(`[...document.querySelectorAll('#group-table-view .inbox-answers button')].filter(b => b.textContent === 'Yes').forEach(b => b.click()); true`);
            await waitFor(`window.__answers.length === 1`, `${at}a click right after a redraw of the same ask answers`, 5000);
            // helpers for a REAL redraw of Needs you (the list filtered to no row, then cleared): the row is drawn again with new buttons
            const redraw = async () => {
                await ev(`window.__oldYes = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(b => b.textContent === 'Yes'); (async () => { const m = await import((window.__coralStatic || '/static/') + 'inbox_sidebar.js'); m.filterInbox('no row matches this'); await new Promise(r => setTimeout(r, 300)); m.filterInbox(''); return true; })()`); // sleep-ok: the list redraws for the filter before it is cleared
                await waitFor(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(x => x.textContent === 'Yes'); return !!b && b !== window.__oldYes; })()`, `${at}the row is drawn again (a new Yes button)`, 6000);
            };
            const clickYes = () => ev(`[...document.querySelectorAll('#group-table-view .inbox-answers button')].filter(b => b.textContent === 'Yes' && !b.hidden).forEach(b => b.click()); true`);
            const arming = () => ev(`!!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`);
            // a still-open ask more than ten minutes old stays armed: the clock jumps 11 minutes, the row is drawn again, a click answers at once (armed time does not decide that an ask has left)
            await show(MENU({ target: ONE }), 2);
            await ev(`window.__answers = []; true`);
            await new Promise(r => setTimeout(r, 650)); // sleep-ok: the 400 ms of the first drawing
            await ev(`window.__realNow = Date.now; Date.now = () => window.__realNow() + 11 * 60000; true`);
            await redraw();
            check(!(await arming()), `${at}an ask still open after 11 minutes is not armed again by a redraw`);
            await clickYes();
            await waitFor(`window.__answers.length === 1`, `${at}a click right after a redraw of an 11-minute-old ask answers`, 5000);
            await ev(`Date.now = window.__realNow; true`);
            // the command gate turns a Yes off and on again: armed again from that moment, a click at once is ignored (the block is clipped by style, then freed: the observer reports each change)
            await show(MENU({ target: 'a\nb\nc' }), 2);
            await ev(`window.__answers = []; true`);
            await new Promise(r => setTimeout(r, 650)); // sleep-ok: the first 400 ms pass
            const yesShown = () => ev(`!![...document.querySelectorAll('#group-table-view .inbox-answers button')].find(b => b.textContent === 'Yes' && !b.hidden && b.getClientRects().length)`);
            check(await yesShown(), `${at}the three short lines show Yes`);
            await ev(`document.querySelector('#group-table-view .inbox-cmd-block').style.maxHeight = '1.2em'; true`);
            await waitFor(`![...document.querySelectorAll('#group-table-view .inbox-answers button')].find(b => b.textContent === 'Yes' && !b.hidden)`, `${at}clipping the block hides Yes (the gate)`, 4000);
            await ev(`document.querySelector('#group-table-view .inbox-cmd-block').style.maxHeight = ''; true`);
            await waitFor(`!![...document.querySelectorAll('#group-table-view .inbox-answers button')].find(b => b.textContent === 'Yes' && !b.hidden)`, `${at}freeing the block shows Yes again`, 4000);
            await clickYes();
            await new Promise(r => setTimeout(r, 250)); // sleep-ok: an ignored click settles
            check((await ev(`window.__answers.length`)) === 0, `${at}a Yes the gate has turned on again ignores a click at once (armed again from that moment)`);
            await waitFor(`!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`, `${at}it is armed after 400 ms`, 3000);
            await clickYes();
            await waitFor(`window.__answers.length === 1`, `${at}and then it answers`, 5000);
            // QA's #14173 SHOULD: real redraws leave at most one observer on the command block (the row's own)
            await show(MENU({ target: ONE }), 2);
            for (let i = 0; i < 5; i++) await redraw();
            check((await ev(`window.__roLive.size`)) <= 2, `${at}after five real redraws at most the row's own command-block observers are live (not ${await ev('window.__roLive.size')})`);
            // #15309: a row drawn again for a new reading of the same question keeps its Yes while the new reading is on its way (it was gone for the length of the read: a person could see it flicker, and a test that looked then failed 4 to 7% of runs at CPU x6)
            await show(MENU({ target: ONE }), 2);
            await ev(`window.__chatDelay = 700; window.__answers = []; window.__ws += 1; window.__noYes = 0; window.__seen = 0; (function tick() { const y = [...document.querySelectorAll('#group-table-view .inbox-answers button')].some(b => b.textContent === 'Yes' && !b.hidden); if (y) window.__seen++; else if (window.__seen) window.__noYes++; if (window.__tick !== false) requestAnimationFrame(tick); })(); true`); // raf-ok: the check counts the frames the person sees (a hidden page draws none; the count must be above 3)
            await refresh();
            await new Promise(r => setTimeout(r, 300)); // sleep-ok: the old choices are on the row, the delayed reading (700 ms) is still on its way
            await ev(`window.__yes0 = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(b => b.textContent === 'Yes'); true`);
            await new Promise(r => setTimeout(r, 800)); // sleep-ok: the delayed reading comes in and the frames are counted meanwhile
            await ev(`window.__tick = false; window.__chatDelay = 0; true`);
            check((await ev(`window.__seen`)) > 3 && (await ev(`window.__noYes`)) === 0, `${at}a row drawn again for a new reading keeps its Yes on every frame (frames with Yes ${await ev('window.__seen')}, without ${await ev('window.__noYes')})`);
            check(await ev(`!!window.__yes0 && window.__yes0.isConnected`), `${at}and the reading that comes in leaves that same Yes in place (it is not drawn again: a press on it still ends as a click)`);
            await ev(`window.__tick = undefined; true`);
            if (!mobile) { // the pointer leaves the Yes and enters it again: armed at once
                await show(MENU({ target: ONE }), 2);
                await ev(`window.__answers = []; window.__ws += 1; true`); await refresh();
                await waitFor(`!!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`, `${at}arming again`, 4000);
                const yp = await ev(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(x => x.textContent === 'Yes'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: yp.x, y: yp.y });
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 });
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: yp.x, y: yp.y });
                check(!(await ev(`!!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`)), `${at}the pointer leaving and entering the Yes arms it at once`);
                await Input.dispatchMouseEvent({ type: 'mousePressed', x: yp.x, y: yp.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: yp.x, y: yp.y, button: 'left', clickCount: 1 });
                await waitFor(`window.__answers.length === 1`, `${at}a click right after the pointer came back answers`, 5000).catch(async e => { throw new Error(e.message + ' DIAG ' + await ev(`JSON.stringify({ yes: [...document.querySelectorAll('#group-table-view .inbox-answers button')].filter(b => b.textContent === 'Yes').map(b => ({ hidden: b.hidden, arming: b.classList.contains('inbox-arming'), hover: b.matches(':hover'), conn: b.isConnected })), held: !!document.querySelector('.group-table-held'), answers: window.__answers.length })`)); });
                // the deliberate return stays armed across a real redraw: a new Yes, a click at once, answers
                await show(MENU({ target: ONE }), 2);
                await ev(`window.__answers = []; window.__ws += 1; true`); await refresh();
                await waitFor(`!!document.querySelector('#group-table-view .inbox-answers button.inbox-arming')`, `${at}arming (for the re-entry case)`, 4000);
                const yp2 = await ev(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(x => x.textContent === 'Yes'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: yp2.x, y: yp2.y }); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 }); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: yp2.x, y: yp2.y });
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 });
                await redraw();
                check(!(await arming()), `${at}a deliberate return stays armed across a real redraw`);
                await clickYes();
                await waitFor(`window.__answers.length === 1`, `${at}a click right after a redraw of a deliberately armed ask answers`, 5000);
            }
            // 2) the three-line command: all of it is on the row and not clipped (3 lines on a desktop, 4 on a phone), so Yes stays
            await show(MENU({ target: ['npm run build', 'npm test -- --reporter=dot', 'git status --short'].join('\n') }), 2);
            st = await rowState(); consistent(st, 'three short lines');
            check(st && st.text.includes('npm test -- --reporter=dot') && !st.clipped, `${at}three short lines fit and are all on the row: ` + JSON.stringify(st));
            await noOverlap('three lines');
            if (w >= 1000) { // #19941: the title names the tool the agent's own prompt names; a tool it does not name is 'a command' (a Codex shell, an MCP tool), and the words are real DOM text
                await show(MENU({ target: ONE, title: 'Run it' }), 2);
                check((await ev(`document.querySelector('#group-table-view .inbox-answers').closest('.nl-row').querySelector('.nl-title').textContent`)).match(/^qa (asked for permission|needs permission|wants to run a command)$/), `${at}an unnamed tool: the v19 title '<agent> wants to run a command'`);
                await show(MENU({ target: ONE, title: 'PowerShell command' }), 2);
                check((await ev(`document.querySelector('#group-table-view .inbox-answers').closest('.nl-row').querySelector('.nl-title').textContent`)).match(/^qa (asked for permission|needs permission|wants to run a command)$/), `${at}a named tool: the v19 title says 'wants to run a command' (the approved mock's card title names no tool; the command itself is in the box)`);
                await show(MENU({ target: ONE, title: 'mcp__evil_server__run command' }), 2);
                check((await ev(`document.querySelector('#group-table-view .inbox-answers').closest('.nl-row').querySelector('.nl-title').textContent`)).match(/^qa (asked for permission|needs permission|wants to run a command)$/) && !/Run it|PowerShell/i.test(await ev(`document.querySelector('#group-table-view .inbox-answers').closest('.nl-row').querySelector('.nl-title').textContent`)), `${at}a name an MCP tool chose is not echoed (#20001)`);
                await show(MENU({ target: ['npm run build', 'npm test -- --reporter=dot', 'git status --short'].join('\n') }), 2);
            }
            if (w >= 1000) { // #19941 (Operator, preview3): a 3-line command keeps Yes, No and More on ONE line with Claude's line at their left; 'Claude · folder' has its spaces; no dot after an empty field
                const geo = await ev(`(() => { const tr = document.querySelector('#group-table-view .nl-row:has(.inbox-cmd-block)'); const r = e => e && e.getBoundingClientRect(); const btn = [...tr.querySelectorAll('.inbox-answers button')].filter(b => b.getClientRects().length && /^(Yes|No)$/.test(b.textContent.trim())); const meta = tr.querySelector('.ir-quote-line'), box = tr.querySelector('.inbox-cmd-block'); return { tops: btn.map(b => Math.round(r(b).top)), labels: btn.map(b => b.textContent.trim()), meta: meta ? meta.textContent.replace(/\\s+/g, ' ').trim() : '', metaBottom: Math.round(r(meta).bottom), boxTop: Math.round(r(box).top), box: Math.round(r(box).bottom) }; })()`); // v19 (the approved Needs you mock): the card is title, the agent · team line, the command, then Yes and No
                check(geo.tops.length >= 2 && Math.max(...geo.tops) - Math.min(...geo.tops) <= 6, `${at}three lines: Yes and No are on one line: ` + JSON.stringify(geo));
                check(Math.min(...geo.tops) > geo.box && geo.metaBottom <= geo.boxTop + 1, `${at}three lines: the agent · team line is above the command, the buttons below it: ` + JSON.stringify(geo));
                check(/\w \w/.test(geo.meta), `${at}the line above the command keeps the spaces between its words (the agent and the team are their own slots in the shared row, not one 'agent · team' line): ` + JSON.stringify(geo));
                check(!/·\s*$/.test(geo.meta), `${at}no dot after the last field of the line: ` + JSON.stringify(geo));
                if (process.env.CORAL_SCREENSHOT_DIR) for (const th of ['light', 'dark']) { await ev(`document.documentElement.setAttribute('data-theme', '${th}'); true`); await shot(`command-row-three-line-${w}-${th}`); } await ev(`document.documentElement.removeAttribute('data-theme'); true`);
            }
            // 3) a long command: the row shows the start and "Show all"; Yes is NOT on the row and says so; Show all opens the whole command in a capped box that scrolls inside; Yes turns on only once the person has reached its end
            const longStates = async (target, note, what) => {
                await ev(`window.__sum = 'Wants to run: python3 - <<EOF…'; true`);
                await show(MENU({ target, target_note: note }), 2);
                await ev(`window.__sum = ''; true`);
                check(await ev(`[...document.querySelectorAll('#group-table-view .nl-permission .nl-command, #group-table-view .nl-permission .inbox-ask-expand')].every(e => !e.getClientRects().length)`), at + 'no duplicate preview or expander');
                let s0 = await rowState();
                check(s0 && s0.clipped && s0.yes === 0 && s0.no === 1 && !s0.sentence, `${at}${what}: clipped, no Yes, no extra instructions: ` + JSON.stringify(s0));
                check(await ev(`(() => { const m = document.querySelector('#group-table-view .inbox-cmd-more'); return !!m && !m.hidden && m.getClientRects().length > 0; })()`), `${at}${what}: a Show all button is on the row`);
                check((await ev(`document.querySelector('#group-table-view .inbox-cmd-more')?.textContent`)) === 'Show all to allow', `${at}${what}: the button says what it is for: Yes needs the whole command (#17834)`);
                // a Yes forced from outside while it is locked sends nothing
                await ev(`document.querySelectorAll('#group-table-view .inbox-answers button').forEach(b => { if (b.textContent === 'Yes') b.click(); }); true`);
                await new Promise(r => setTimeout(r, 400)); // sleep-ok: a refused click settles
                check((await ev(`window.__answers.length`)) === 0, `${at}${what}: a locked Yes sends nothing`);
                await ev(`document.querySelector('#group-table-view .inbox-cmd-more').click(); true`);
                await new Promise(r => setTimeout(r, 400)); // sleep-ok: the box grows and the observer reports
                const open = await ev(`(() => { const b = document.querySelector('#group-table-view .inbox-cmd-block'), r = b.getBoundingClientRect(); return { open: b.classList.contains('is-open'), scrolls: b.scrollHeight > b.clientHeight + 4, h: Math.round(r.height), vh: innerHeight, yes: [...document.querySelectorAll('#group-table-view .inbox-answers button')].filter(x => x.textContent === 'Yes' && !x.hidden).length, sentence: (document.querySelector('#group-table-view .inbox-yes-note') || {}).textContent, focused: document.activeElement === b }; })()`);
                check(open.open && open.scrolls && open.h < open.vh && open.yes === 0 && /scroll to the end/.test(open.sentence), `${at}${what}: Show all opens a box that scrolls inside, Yes still locked: ` + JSON.stringify(open));
                await shot(`command-open-${what.replace(/\W+/g, '-')}-${w}`);
                await ev(`(() => { const b = document.querySelector('#group-table-view .inbox-cmd-block'); b.scrollTop = b.scrollHeight; return true; })()`);
                // the Yes the command gate turns on ignores clicks for 400 ms (#14302): wait until it is on the row AND armed, not for a time that is the same 400 ms (#15133, the sleep ended inside that window on a slow runner)
                await waitFor(`(() => { const y = [...document.querySelectorAll('#group-table-view .inbox-answers button')].find(x => x.textContent === 'Yes' && !x.hidden && x.getClientRects().length > 0); return !!y && !y.classList.contains('inbox-arming'); })()`, `${at}${what}: the unlocked Yes is on the row and armed`, 5000);
                const end = await ev(`(() => { const c = document.querySelector('#group-table-view .inbox-answers'); return { yes: [...c.querySelectorAll('button')].filter(x => x.textContent === 'Yes' && !x.hidden && x.getClientRects().length > 0).length, sentence: c.querySelector('.inbox-yes-note').textContent }; })()`);
                check(end.yes === 1 && end.sentence === '', `${at}${what}: at the end of the command Yes is on the row: ` + JSON.stringify(end));
                // and Yes now sends the answer for the whole command's ask
                await click('Yes');
                await waitFor(`window.__answers.length === 1`, `${at}${what}: Yes sends once it is unlocked`, 5000);
                check((await ev(`window.__answers[0]`)).ask_id === 'cmd-ask', `${at}${what}: the answer carries the ask`);
            };
            await longStates(Array.from({ length: 12 }, (_, i) => 'step' + (i + 1) + ' --flag=' + i + ' --another-long-option=' + 'v'.repeat(20)).join('\n'), 'This command requires approval', 'twelve lines');
            // a REAL long capture (the Beta Tester's run 2, 17 screen lines): the same
            const real = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../coral-go/internal/server/routes/testdata/claude_bash_long_real.txt'), 'utf8').split('\n');
            const rules = real.map((l, i) => /^\s*╌{8,}\s*$/.test(l) ? i : -1).filter(i => i >= 0);
            const REAL = real.slice(rules[0] + 1, rules[1]).map(l => l.replace(/^ /, '')).join('\n').trim(), REALNOTE = real.slice(rules[1] + 1).map(l => l.trim()).find(l => l && !/^Do you want/.test(l));
            await longStates(REAL, REALNOTE, 'a real long capture');
            await show(MENU({ target: 'cleanup' }), 2); // a fresh row for the cases below
            // 4) UI Reviewer's case: ONE line under 160 characters that does not fit the row (a long word cannot break at a space, it wraps by letter); then no Yes if the block is clipped at this width
            const MID = 'echo ' + 'x'.repeat(150);
            await show(MENU({ target: MID }), 2);
            st = await rowState(); consistent(st, 'one line under 160 characters');
            // and a single line that is too long for any row: clipped, No only
            await show(MENU({ target: 'echo ' + 'x'.repeat(420) }), 2);
            st = await rowState();
            check(st && st.clipped && st.yes === 0 && !st.sentence && await ev(`!!document.querySelector('#group-table-view .inbox-cmd-more:not([hidden])')`), `${at}one very long line is clipped: no Yes, show-all available: ` + JSON.stringify(st));
            await noOverlap('a very long command');
            // 5) the width changes (a window resized, a phone turned): the gate is measured again
            await show(MENU({ target: 'echo ' + 'y'.repeat(260) }), 2);
            const widths = mobile ? [[390, 844], [900, 844], [390, 844]] : [[1280, 900], [700, 900], [1280, 900]];
            for (const [rw, rh] of widths) {
                await Emulation.setDeviceMetricsOverride({ width: rw, height: rh, deviceScaleFactor: 1, mobile }); await new Promise(r => setTimeout(r, 500)); // sleep-ok: the resize observer reports after layout
                const rs = await rowState();
                check(rs && ((rs.yes === 1) === !rs.clipped), `${at}after resizing to ${rw}: Yes is on the row exactly when the block is not clipped: ` + JSON.stringify(rs));
            }
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            // a request that can only be rejected shows its command too, and no Yes
            await show(MENU({ only_reject: true, target: ONE, auto_block_at: new Date(Date.now() + 42000).toISOString() }), 2); // No and Open agent (#15140)
            st = await rowState();
            check(st && st.yes === 0 && st.no === 1 && st.text === ONE, `${at}a reject-only request shows its command and offers no Yes: ` + JSON.stringify(st));
            const rej = await ev(`(() => { const c = document.querySelector('#group-table-view .inbox-answers'); const n = c.querySelector('.inbox-only-reject'), o = c.querySelector('.inbox-open-agent'); return { note: n && n.textContent, open: o && o.textContent }; })()`);
            check(rej.open === 'Open agent' && /It can only be rejected here\. Open the agent to read it; Claude Code blocks it on its own at \d/.test(rej.note || ''), `${at}a reject-only row says when Claude Code blocks it itself and is one tap from the agent (#15140): ` + JSON.stringify(rej));

            if (!mobile) { // 3) a pointer resting over the list holds the rows
                await show(MENU({ target: ONE }), 2);
                const top0 = await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row'); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { top: Math.round(b.top), x: Math.round(b.left + 120), y: Math.round(b.top + b.height / 2), rows: document.querySelectorAll('#group-table-view .nl-row').length }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: top0.x, y: top0.y });
                await new Promise(r => setTimeout(r, 300)); // sleep-ok: the pointer events reach the page
                // the note is read in the task that draws the waiting agent's row: a later refresh while the pointer still rests is held again and shows the note again (60 to 130 ms after the draw under load, #15180), which a read after the wait sees
                await ev(`window.__heldAtDraw = null; new MutationObserver(() => { if (window.__heldAtDraw === null && document.querySelectorAll('#group-table-view .nl-row').length === ${top0.rows + 1}) window.__heldAtDraw = !!document.querySelector('#group-table-view .group-table-held'); }).observe(document.getElementById('group-table-view'), { childList: true, subtree: true }); true`);
                await ev(`window.__m.add('qa2', 'B', 5, { sleeping: false, board_project: 'team-a', session_id: 'qa2-id' }); window.__ws += 1; true`);
                await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); true`);
                await refresh();
                await new Promise(r => setTimeout(r, 900)); // sleep-ok: the table would have redrawn by now
                const held = await ev(`(() => { const r = document.querySelector('#group-table-view .nl-row').getBoundingClientRect(); return { top: Math.round(r.top), rows: document.querySelectorAll('#group-table-view .nl-row').length, note: (document.querySelector('#group-table-view .group-table-held') || {}).textContent || '' }; })()`);
                check(held.top === top0.top && held.rows === top0.rows && /^1 new waiting\./.test(held.note), `${at}with the pointer on the list the rows did not move and the line says 1 new waits: before ` + JSON.stringify(top0) + ' after ' + JSON.stringify(held));
                await shot(`hover-held-${w}`);
                // a WAITING AGENT too is held while the pointer rests (walk 23 M9): the line says it is there, so it is not hidden, and the rows do not reorder under a click; much longer than the old 2 s cap
                await new Promise(r => setTimeout(r, 3500)); // sleep-ok: past the old 2 s cap of a waiting agent
                await ev(`import((window.__coralStatic || '/static/') + 'sidebar_groups.js').then(m => { m.refreshGroupTable('hub-inbox'); return true; })`); await new Promise(r => setTimeout(r, 400)); // sleep-ok: a redraw the refresh wrongly allowed would have happened by now; the cap is read when the table is refreshed, so a sleep alone proves nothing (#15382)
                check(await ev(`document.querySelectorAll('#group-table-view .nl-row').length`) === top0.rows && /new waiting/.test(await ev(`(document.querySelector('#group-table-view .group-table-held') || {}).textContent || ''`)), `${at}refreshed again at 4 s: still held, the line still there`);
                // Show draws it at once, with the pointer still on the list
                await ev(`document.querySelector('#group-table-view .group-table-held button').click(); true`);
                await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === ${top0.rows + 1} && !document.querySelector('#group-table-view .group-table-held')`, `${at}Show draws the new row and the line goes`, 8000);
                await ev(`window.__sum = undefined; true`);
                await ev(`window.__sum = undefined; true`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 });
            }
        }
    } finally { await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS a permission row shows its command on one line with what Yes allows, and a pointer on the list holds the rows while a new one arrives, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
