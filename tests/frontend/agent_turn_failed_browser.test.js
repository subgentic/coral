// Task #26727 (the Windows team's #688): an agent whose last turn ended on an error is not "Ready for input". The live-list row carries last_turn_failed (task #26726's state) and last_error_words; the row says
// "Last turn failed: <the error in words>" in its name, wears Stuck's dot and the needs-you mark (shape, not colour alone), in the same spot and style at 1280 and at 390 px, its row and targets the size of any other row.
// A question it asks, a sleeping agent and a new turn going on win; a class this page does not know is a plain "Last turn failed", never the server's text. Stubbed rows through the harness, as agent_blocked_browser.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Ship the release plan', model: 'claude-opus-5-5', branch: 'feat/long-branch-name', repo_name: 'coral', working_directory: '/work/coral-project', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, done: false, board_project: '', board_unread: 0 }, o);
    const ROWS = [
        base({ session_id: 'f1', display_name: 'Rate', awaiting_user: true, last_turn_failed: true, last_error_words: 'rate limit', last_turn_failed_at: '2026-12-15T09:00:00Z' }),
        base({ session_id: 'f2', display_name: 'Gateway', awaiting_user: true, last_turn_failed: true, last_error_words: 'HTTP 529' }),
        base({ session_id: 'f3', display_name: 'Asking', waiting_for_input: true, waiting_kind: 'question', last_turn_failed: true, last_error_words: 'rate limit' }),
        base({ session_id: 'f4', display_name: 'Hostile', awaiting_user: true, last_turn_failed: true, last_error_words: '<img src=x onerror=window.__pwned=1>' }),
        base({ session_id: 'f5', display_name: 'Working', working: true, last_turn_failed: true, last_error_words: 'rate limit' }),
        base({ session_id: 'f6', display_name: 'Fine', awaiting_user: true, last_turn_failed: false }),
    ];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, root] of [['1280', 1280, 800, false, '#live-sessions-list'], ['390', 390, 844, true, '#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await ev(`(async () => { T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await waitFor(`document.querySelectorAll('${root} .session-group-item').length >= 5`, `${label}: the first rows`, 6000);
            await ev(`document.querySelector('${root} .folder-more-row .row-btn[aria-expanded="false"]')?.click(); true`); // five awake rows show, the sixth folds under Show more
            await waitFor(`!!document.querySelector('${root} .session-group-item[data-session-id="f6"]')`, `${label}: the sixth row (f6) after Show more`, 6000);
            const r = await ev(`(() => { const out = {}; for (const li of document.querySelectorAll('${root} .session-group-item')) { const dot = li.querySelector('.session-dot'), st = li.querySelector('.session-status-line');
                out[li.dataset.sessionId] = { state: li.dataset.state, aria: li.getAttribute('aria-label') || '', dotClass: dot ? dot.className : '', stuck: li.classList.contains('is-stuck'), status: st && st.getClientRects().length ? st.textContent.trim() : null,
                    h: Math.round(((m => { if (!m) return li.getBoundingClientRect().height; m.style.display = 'none'; const hh = li.getBoundingClientRect().height; m.style.display = ''; return hh; })(li.querySelector('.session-meta-line')))), targets: [...li.querySelectorAll('button, a[href]')].filter(b => b.getClientRects().length).map(b => { const q = b.getBoundingClientRect(); return Math.round(q.width) + 'x' + Math.round(q.height); }).sort().join(' '), imgs: li.querySelectorAll('img').length }; } return out; })()`);
            assert.equal(r.f1.state, 'turn_failed', `${label}: a failed last turn is its own state, not Ready for input: ${JSON.stringify(r.f1)}`);
            assert.match(r.f1.aria, /Last turn failed: rate limit/, `${label}: the row's name says it, the word first, then the error in words: ${r.f1.aria}`);
            assert.doesNotMatch(r.f1.aria, /Ready for input/, `${label}: and not Ready for input: ${r.f1.aria}`);
            assert.match(r.f1.dotClass, /\bstuck\b/, `${label}: Stuck's dot (a shape of its own in forced colours): ${r.f1.dotClass}`);
            assert.match(r.f1.dotClass, /\bmk-need\b/, `${label}: and the needs-you mark: ${r.f1.dotClass}`);
            assert.ok(r.f1.stuck, `${label}: the row is styled as Stuck's and Blocked's are`);
            if (r.f1.status !== null) assert.equal(r.f1.status, 'Last turn failed: rate limit', `${label}: the status line where it shows: ${JSON.stringify(r.f1)}`);
            assert.match(r.f2.aria, /Last turn failed: HTTP 529/, `${label}: an HTTP status is said as one: ${r.f2.aria}`);
            assert.equal(r.f3.state, 'needs_input', `${label}: a question it asks wins: ${JSON.stringify(r.f3)}`);
            assert.equal(r.f4.state, 'turn_failed', `${label}: whatever the words, a failed turn`);
            assert.ok(r.f4.aria.includes('Last turn failed: <img src=x'), `${label}: words are text, never markup: ${r.f4.aria}`);
            assert.equal(r.f4.imgs, 0, `${label}: nothing in the words is markup`);
            assert.equal(await ev(`T.render.sessionStateInfo(${JSON.stringify(base({ last_turn_failed: true }))}).label`), 'Last turn failed', `${label}: no words (a class Coral does not know): said plainly`);
            assert.equal(await ev(`!!window.__pwned`), false, `${label}: nothing in a class ran`);
            assert.equal(r.f5.state, 'working', `${label}: a new turn going on wins (the server clears the flag with the prompt; a stale one never hides work): ${JSON.stringify(r.f5)}`);
            assert.notEqual(r.f6.state, 'turn_failed', `${label}: no failed turn, no failed state`);
            assert.equal(r.f1.h, r.f6.h, `${label}: the failed row is the height of any other row (${r.f1.h} vs ${r.f6.h})`);
            assert.equal(r.f1.targets, r.f6.targets, `${label}: its targets are the sizes of any other row's: ${r.f1.targets} vs ${r.f6.targets}`);
            assert.equal(await ev(`T.render.sessionStateInfo(${JSON.stringify(base({ sleeping: true, last_turn_failed: true }))}).key`), 'sleeping', `${label}: a sleeping agent is asleep, whatever its last turn did`);
            const words = await ev(`(() => { const i = T.render.sessionStateInfo(${JSON.stringify(ROWS[0])}); return { key: i.key, label: i.label, attention: i.attention, dot: i.dot }; })()`);
            assert.deepEqual(words, { key: 'turn_failed', label: 'Last turn failed: rate limit', attention: true, dot: 'stuck' }, `${label}: one resolver says it for every surface`);
            if (mobile) { // the phone's Teams home lists a solo agent as a card: it says so where Ready would be, and the card is the size of any other (task #26727)
                const card = id => `(() => { const b = document.querySelector('#mobile-session-list .session-group-item[data-session-id="${id}"]'); if (!b) return null; const q = b.getBoundingClientRect(); return { pulse: b.querySelector('.session-status-line').textContent.trim(), h: Math.round(((m => { if (!m) return b.getBoundingClientRect().height; m.style.display = 'none'; const hh = b.getBoundingClientRect().height; m.style.display = ''; return hh; })(b.querySelector('.session-meta-line')))), w: Math.round(q.width) }; })()`;
                await waitFor(`!!document.querySelector('#mobile-session-list .session-group-item[data-session-id="f6"]')`, `${label}: the phone's solo cards`, 6000);
                const [c1, c2, c6] = [await ev(card('f1')), await ev(card('f2')), await ev(card('f6'))];
                assert.match(c1.pulse, /^Last turn failed: rate limit$/, `${label}: the solo card says the turn failed, not Ready: ${JSON.stringify(c1)}`);
                assert.match(c2.pulse, /^Last turn failed: HTTP 529/, `${label}: and which error: ${JSON.stringify(c2)}`);
                assert.match(c6.pulse, /^Ready/, `${label}: a fine agent is still Ready: ${JSON.stringify(c6)}`);
                assert.deepEqual([c1.h, c1.w], [c6.h, c6.w], `${label}: the failed card is the size of any other`);
            }
            await shot(`agent_turn_failed_${label}`);
            console.log(`   ok ${label}`);
        }
        console.log('PASS agent_turn_failed: a failed last turn says so in the row at 1280 and 390, in the same spot and style, never Ready for input');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
