// Task #22827: after the Operator sends a file back (Request changes), an agent's plain reply keeps it in Waiting on an agent and its row reads "You asked: ... · Orchestrator replied <time> ago: “On it”"; a reply that asks for
// the Operator (coral-agent artifact reply --needs-you) is news: the row moves to Waiting on you and reads "Orchestrator asked: ...". The server decides (new_comments counts only such a reply on a send-back, tested in
// internal/store); this drives the page's own reading of the row it gets, at 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const out = await ev(`(async () => {
                const R = await import(${S} + 'inbox_review_state.js'), W = await import(${S} + 'inbox_agent_wait.js');
                const at = new Date(Date.now() - 60000).toISOString();
                const back = { hex: 'a'.repeat(64), team: '~x', tags: ['for review', 'changes requested'], version: 2, opened_version: 2 };
                const plain = { ...back, new_comments: 0, agent_reply: { agent: 'Orchestrator', at, body: 'On it' } };
                const asked = { ...back, new_comments: 1, agent_reply: { agent: 'Orchestrator', at, body: 'Keep the guest path?', needs_you: true } };
                for (const [id, row] of [['plain-line', plain], ['asked-line', asked]]) { const l = R.sentBackExcerpt(row, '', '~x'); l.id = id; document.body.append(l); }
                return { plainWaits: W.stillWaitingOnAgent(plain), plainAttention: R.needsReviewAttention(plain), askedWaits: W.stillWaitingOnAgent(asked), askedAttention: R.needsReviewAttention(asked) };
            })()`);
            const lineOf = async id => { await waitFor(`!document.getElementById('${id}').hidden`, id + ' shows its words', 8000); return { hidden: false, text: await ev(`document.getElementById('${id}').textContent`) }; };
            out.plainLine = await lineOf('plain-line'); out.askedLine = await lineOf('asked-line');
            assert.equal(out.plainWaits, true, width + ': a plain reply keeps the file in Waiting on an agent');
            assert.equal(out.plainAttention, false, width + ': and it does not ask for the Operator');
            assert.equal(out.plainLine.hidden, false, width + ': the row shows the reply');
            assert.match(out.plainLine.text, /Orchestrator replied 1 min ago: “On it”/, width + ': "Orchestrator replied 1 min ago: “On it”": ' + out.plainLine.text);
            assert.equal(out.askedWaits, false, width + ': a reply that asks leaves Waiting on an agent');
            assert.equal(out.askedAttention, true, width + ': and waits for the Operator');
            assert.match(out.askedLine.text, /Orchestrator asked: “Keep the guest path\?”/, width + ': the row says the agent asked: ' + out.askedLine.text);
            assert.doesNotMatch(out.askedLine.text, /replied/, width + ': a question is not "replied"');
        }
        console.log('PASS send_back_reply_waits: a plain reply stays waiting, a --needs-you reply moves to Needs you, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
