// A question card gets its choices at once (task #27521, walk #27508 finding 4): drawn before the terminal's options were read, it waited for the chat's next poll (0.7 to 2.2 s, a question and "Answer in the
// terminal" first, then 108 px of choices). The card reads for them itself. The chat route is a page stub whose options arrive a moment after the card; the card is the real needs_input_card.js. 1280 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], S = `(window.__coralStatic || '/static/')`;
    const base = { session_id: 'o1', name: 'coral-go', display_name: 'QA Engineer', agent_type: 'claude', summary: 'x', model: 'claude-opus-5-5', branch: 'main', repo_name: 'coral', working_directory: '/work/p', status: 'idle', server: 'local' };
    const TRUST = { title: 'Do you trust the files in this folder?', question: 'Do you trust the files in this folder?', unnumbered: true, ask_id: 'a1', options: [{ n: 1, label: 'No, exit', action: 'select' }, { n: 2, label: 'Yes, I trust this folder', action: 'select' }] };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(() => { const original = window.fetch; window.__reads = 0; window.__po = null;
            window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin);
                if (u.pathname === '/api/sessions/live/coral-go/chat') { const own = u.searchParams.get('limit') === '1' && u.searchParams.get('after') === '0'; if (own) window.__reads++; return Promise.resolve(new Response(JSON.stringify({ prompt_options: own ? window.__po : null }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }
                return original(url, opts); }; return true; })()`);
        await ev(`T.state.liveSessions = ${JSON.stringify([base])}; T.render.renderLiveSessions(T.state.liveSessions); window.selectLiveSession('coral-go', 'claude', 'o1'); true`);
        await waitFor(`!!document.getElementById('live-history-messages')`, 'the chat', 10000);
        await ev(`(async () => { const NI = await import(${S} + 'needs_input_card.js'), st = (await import(${S} + 'state.js')).state;
            const row = { ...${JSON.stringify(base)}, waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Notification: Claude needs your permission to continue' }; st.liveSessions = [row];
            NI.pendingToolBySession.clear(); NI.promptOptionsBySession.clear(); NI.loginBySession.clear();
            NI.syncNeedsInputCard(document.getElementById('live-history-messages'), row); return true; })()`);
        // the chat's own poll reads with another limit and gets no options here: only the card's own read can bring them
        await ev(`window.__po = ${JSON.stringify(TRUST)}; true`);
        await waitFor(`document.querySelectorAll('#live-history-messages .chat-needs-input .cni-answer').length === 2`, 'the choices, with nobody pressing Check again', 3000);
    } catch (e) { problems.push(e.message); } finally { await client.close(); }
    if (problems.length) { console.error('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('needs_input_choices_at_once_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
