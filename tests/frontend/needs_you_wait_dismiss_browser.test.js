// #22175 (the Orchestrator on the beta walk of task #22141): one press. A Dismiss of a live wait takes it out of Needs you (the dismiss, then the remove of #14312), the number drops, and one one-line notice
// says nothing was sent; where the machine refuses the remove (a sign-in has no time of its own) the card stays, still waiting. A sleeping request is hidden in this browser. Nothing is sent to an agent.
// On the ledger (#22094): each wait is an article.nl-row; the direct Dismiss (#20203) is the row's one-click Dismiss in .nl-hover-actions (the ⋯ menu has it too). A permission prompt must offer it as well
// (Orchestrator, task #22094: a prompt stays counted until it is answered or dismissed); if its row has none, that is recorded as a failure and the bulk Dismiss is used so the machine call is still checked.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const problems = [];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.removeItem('coral-asked-dismissed'); localStorage.removeItem('coral-waits-ignored'); localStorage.removeItem('coral-inbox-needs-filters'); window.__posts = [];
            const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                if (m === 'POST' && /\\/dismiss-wait$/.test(url)) { const body = JSON.parse(o.body); window.__posts.push({ url, body }); const row = window.T.state.liveSessions.find(s => s.session_id === body.session_id), hide = !!row;
                    if (body.remove) { const ok = !!row && row.wait_ignored && row.waiting_kind !== 'login'; if (ok) row.wait_removed = true; return Promise.resolve(new Response(JSON.stringify(ok ? { ok: true, removed: true } : { error: 'Only a request the agent made itself can be removed from Needs you' }), { status: ok ? 200 : 409, headers: { 'content-type': 'application/json' } })); } /* the machine's rule (dismiss_wait.go): a dismissed wait with a time of its own */ if (hide) row.wait_ignored = true; return Promise.resolve(new Response(JSON.stringify(hide ? { ok: true, dismissed: true, hidden: true } : { ok: true, dismissed: true }), { headers: { 'content-type': 'application/json' } })); }
                if (m === 'GET' && /\\/api\\/sessions\\/live(\\?compact=1)?$/.test(url)) return Promise.resolve(new Response(JSON.stringify(window.T.state.liveSessions), { headers: { 'content-type': 'application/json' } })); // the list the page reads again after a Dismiss: the rows it has, with what the machine says
                return real(u, o); }; true`);
        const SINCE = '2026-11-02T01:00:00Z';
        await ev(`(() => {
            window.__m.add('inputter', 'I', 3, { sleeping: false }); window.__m.add('signer', 'S', 3, { sleeping: false }); window.__m.add('sleeper', 'Z', 3, { sleeping: true, sleep_reason: 'coral_stopped' }); window.__m.add('permit', 'P', 3, { sleeping: false });
            const row = id => window.T.state.liveSessions.find(s => s.session_id === id);
            Object.assign(row('inputter-id'), { waiting_for_input: true, waiting_kind: 'other', waiting_summary: 'Needs input: pick a colour', waiting_since: '${SINCE}' });
            Object.assign(row('signer-id'), { waiting_for_input: true, waiting_kind: 'login', waiting_summary: 'Sign in to continue', waiting_since: '${SINCE}' });
            Object.assign(row('permit-id'), { waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: npm test', waiting_since: '${SINCE}' });
            row('sleeper-id').asked_before_restart = { text: 'Wants to know: which font', kind: 'question', at: '${SINCE}', after_restart: true };
            window.T.render.renderLiveSessions(window.T.state.liveSessions); return true; })()`);
        const waiting = () => ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js'); return m.waitingCount(); })()`);
        assert.equal(await waiting(), 4, 'four agents wait on the person');
        await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')); true`);
        const rowOf = who => `[...document.querySelectorAll('#group-table-view .nl-row')].find(r => r.textContent.includes(${JSON.stringify(who)}) || (r.getAttribute('aria-label') || '').includes(${JSON.stringify(who)}))`;
        const directDismiss = words => `[...((${rowOf(words)}) || document.createElement('i')).querySelectorAll('.nl-hover-actions button')].find(b => b.textContent.trim() === 'Dismiss')`;
        await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 4`, 'the four rows', 10000);
        const dismissVia = async words => { // #20203: the sole Dismiss is direct: one click on the row
            if (await ev(`!!(${directDismiss(words)})`)) return ev(`(${directDismiss(words)}).click(); true`);
            // no direct Dismiss (recorded above): Select and the bulk Dismiss, so the machine call is still checked
            await ev(`(() => { const r = ${rowOf(words)}, c = r.querySelector('.nl-check'); if (!c.checked) c.click(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.nl-summary button')].some(b => b.textContent.trim() === 'Dismiss' && !b.disabled)`, `${words}: the bulk Dismiss`, 4000);
            return ev(`[...document.querySelectorAll('.nl-summary button')].find(b => b.textContent.trim() === 'Dismiss').click(); true`);
        };
        for (const [who, words] of [['inputter', 'Needs input: pick a colour'], ['signer', 'Sign in to continue'], ['sleeper', 'Wants to know: which font'], ['permit', 'npm test']]) {
            assert.ok(await ev(`!!(${rowOf(words)})`), `${who}: its row is listed`);
            if (!await ev(`!!(${directDismiss(words)})`)) problems.push(`${who}: its row has direct Dismiss (#20203): ` + await ev(`JSON.stringify([...((${rowOf(words)}) || document.createElement('i')).querySelectorAll('.nl-side button, .nl-menu button')].map(b => b.textContent.trim()))`));
        }
        const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        const toasts = () => ev(`[...document.querySelectorAll('#toast-host .toast')].map(t => { const m = t.querySelector('.toast-message'), lh = parseFloat(getComputedStyle(m).lineHeight) || 20; return { text: m.textContent, action: (t.querySelector('.toast-action') || {}).textContent || '', lines: Math.round(m.getBoundingClientRect().height / lh) }; })`);
        const ids = (id, remove) => remove ? { session_id: id, agent_type: 'claude', remove: true } : { session_id: id, agent_type: 'claude' };
        // an input prompt: one press takes it out of Needs you, the count drops, and it stays out when the list is drawn again
        await dismissVia('Needs input: pick a colour');
        await waitFor(`!(${rowOf('Needs input: pick a colour')})`, 'one press: the live wait leaves Needs you', 6000);
        assert.equal(await waiting(), 3, 'the number drops with it');
        await ev(`window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
        assert.equal(await waiting(), 3, 'it stays out after redraw');
        assert.deepEqual(await ev(`window.__posts.map(p => p.body)`), [ids('inputter-id'), ids('inputter-id', true)], 'the machine was asked to dismiss and remove it (ids only), nothing else');
        await waitFor(`[...document.querySelectorAll('#toast-host .toast')].some(t => /^Removed from Needs you/.test(t.textContent))`, 'the notice', 4000);
        assert.deepEqual(await toasts(), [{ text: 'Removed from Needs you. Nothing was sent to the agent.', action: 'Open agent', lines: 1 }], 'one notice, on one line, with Open agent (the beta walk: 4 lines)');
        await shot('needs-dismiss-one-press-1280');
        // the agent asks something new: that request is its own
        await ev(`Object.assign(window.T.state.liveSessions.find(s => s.session_id === 'inputter-id'), { waiting_since: '2026-11-02T02:00:00Z', waiting_summary: 'Needs input: and the size?', wait_ignored: false, wait_removed: false }); true`); // the machine names the request: a new one is not the removed one
        assert.equal(await waiting(), 4, 'a later request of the same agent is not hidden by it');
        // a sign-in: the machine cannot remove it (no time of its own), so it stays, still waiting, with its Open agent
        await dismissVia('Sign in to continue');
        await waitFor(`!!(${rowOf('Sign in to continue')})?.querySelector('.inbox-open-agent')`, 'sign-in remains reachable', 6000);
        assert.equal(await waiting(), 4, 'a wait the machine keeps stays counted');
        await waitFor(`[...document.querySelectorAll('#toast-host .toast')].some(t => /^Dismissed\./.test(t.textContent))`, 'the kept notice', 4000);
        assert.deepEqual(await toasts(), [{ text: 'Dismissed. Nothing was sent to the agent.', action: 'Open agent', lines: 1 }], 'the next notice takes the place of the one before it: never two stacked');
        await shot('needs-dismiss-kept-1280');
        // a request asked before the agent went to sleep
        await dismissVia('Wants to know: which font');
        await waitFor(`!(${rowOf('Wants to know: which font')})`, 'the asked-before row is gone', 6000);
        assert.equal(await waiting(), 3, 'the sleeping request leaves the count');
        assert.deepEqual(await ev(`window.__posts.map(p => p.body.session_id)`), ['inputter-id', 'inputter-id', 'signer-id', 'signer-id'], 'the sleeping agent\'s request is hidden in this browser: nothing was asked of the machine for it');
        // a permission prompt on an awake agent (the beta walk's row): one press, out of Needs you
        await dismissVia('npm test');
        await waitFor(`window.__posts.length === 6 && !(${rowOf('npm test')})`, 'the permission Dismiss removes it in one press', 6000);
        assert.deepEqual(await ev(`window.__posts.slice(-2).map(p => p.body)`), [ids('permit-id'), ids('permit-id', true)]);
        assert.equal(await waiting(), 2, 'the permission leaves the count');
        assert.deepEqual(problems, [], 'Dismiss on every wait:\n  ' + problems.join('\n  '));
        console.log('PASS one press takes a live wait out of Needs you with one one-line notice; a wait the machine keeps stays reachable; a sleeping request leaves');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
