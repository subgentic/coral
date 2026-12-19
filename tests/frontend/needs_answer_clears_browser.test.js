// Task #27975 (the Codex beta walk, finding 9): after a prompt was answered its "needs your answer" popup stayed up, and the polite lines that had said it ("Lead needs your answer: ...", the Inbox's "Lead needs you: ...")
// stood after the team finished, as if a question were still open. Answering in Coral (a Needs you row, an agent's card, the chat's question card) closes that agent's popup at once and empties the spoken line; the Inbox's
// line is emptied once none of the agents it names still waits; another agent's popup is left alone. 1280 px, a throwaway server, stand-in rows.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable();
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
        const raise = (id, name) => ev(`import(${S} + 'needs_input_alert.js').then(m => { m.raiseNeedsInputAlert({ session_id: '${id}', name: '${name}', display_name: '${name}', agent_type: 'claude', waiting_since: '2026-12-19T01:00:00Z', waiting_summary: 'Wants to run: ls' }, '${id}'); return true; })`);
        const toasts = () => ev(`[...document.querySelectorAll('.notification-toast')].map(t => t.textContent.replace(/\\s+/g, ' ').trim())`);
        await raise('s-lead', 'Lead'); await raise('s-dev', 'Builder');
        await waitFor(`document.querySelectorAll('.notification-toast').length === 2`, 'a popup for each agent', 10000);
        await waitFor(`/needs your answer/.test((document.getElementById('notice-live') || {}).textContent || '')`, 'the polite region says it', 10000);
        await ev(`document.dispatchEvent(new CustomEvent('coral:inbox-answered', { detail: { session_id: 's-lead', said: 'Answered: Yes for Lead.' } })); true`);
        await waitFor(`document.querySelectorAll('.notification-toast').length === 1`, 'the answered agent\'s popup closes at once (it stayed up)', 1500);
        const left = await toasts();
        assert.ok(left.length === 1 && left[0].includes('Builder'), 'the other agent keeps its popup: ' + JSON.stringify(left));
        assert.equal(await ev(`/needs your answer/.test((document.getElementById('notice-live') || {}).textContent || '')`), false, 'the polite region no longer says the answered question');

        // The Inbox's line: said for a waiting agent, emptied once that agent stops waiting.
        await ev(`(() => { for (const [id, live] of [['inbox-local', false], ['inbox-live', true]]) { let e = document.getElementById(id); if (!e) { e = document.createElement('div'); e.id = id; if (live) e.setAttribute('aria-live', 'polite'); document.body.append(e); } e.hidden = false; } return true; })()`); // the Inbox's own nodes when the page has them (hidden until the tab opens), else stand-ins
        const look = (waiting) => ev(`import(${S} + 'state.js').then(async ({ state }) => { const m = await import(${S} + 'inbox_announce.js'); const tab = document.createElement('div'); tab.className = 'active';
            state.liveSessions = [{ session_id: 's-x', name: 'Lead', display_name: 'Lead', agent_type: 'claude', waiting_for_input: ${waiting}, waiting_summary: 'Please approve this plan', waiting_since: '2026-12-19T01:00:00Z' }]; m.announceNewlyWaiting(tab); return (document.getElementById('inbox-live').textContent || '').trim(); })`);
        await look(false);
        const said = await look(true);
        assert.match(said, /needs you/, 'a newly waiting agent is said: ' + said);
        const after = await look(false);
        assert.equal(after, '', 'the line is emptied once the agent no longer waits: ' + after);
        console.log('PASS answering closes the popup and empties the spoken lines');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
