// Coral's own notices are never drawn as the Operator's chat bubbles (#4306). The transcript records what Coral types into an agent as a user
// turn: (1) every notice form is read by its text, also when a long one arrives as a paste (Claude Code wraps it in pasted_content tags, which
// the old check did not look past); (2) a turn the server flags coral_notice (the automated-input gate delivered it) is a notice whatever its
// text; (3) what the operator typed stays a bubble, even when it quotes a notice. Drives the real dashboard over CDP.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

const FORMS = [
    "[Task #4300 completed by QA Engineer] Outcome: success. Live smoke of v1.4.75: ALL 4 CASES PASS.\nScreenshots: coral://artifacts/7ce9 (banner on).",
    "[Task #4301 in review] Review the patch.", "[Task #4302 approved by QA Engineer] Approved.", "[Task #4303 rejected by QA Engineer] Needs a test.",
    "[Task #4304 cancelled] Not needed.", "[Task #4305 reassigned to you] Fix it — run 'coral-board task claim 4305' to start",
    "[Task #4306 resubmitted] New patch.", "@Orchestrator [Task #4307 (high)] Do the thing — assigned to you, run 'coral-board task claim 4307' to start",
    "@notify-all [New Task #4308 (medium)] Audit — run 'coral-board task claim' to pick it up",
    "[Task #4309 reminder] Still in progress. Continue it.", "You have 2 unread messages on the message board. Run 'coral-board read' to see them.",
    "[Coral health check] Team health check for coral-go-team: 1 unread message include a health-monitor summary.",
    "[Wait resolved] \"QA Engineer\" posted on 'coral-go-team': \"done\". Run 'coral-board read' to see the message.",
];
const wrap = t => `<pasted_content id="1">\n${t}\n</pasted_content id="1">`;
const OPERATOR = 'Operator: keep going';
// operator turns between the notices, so consecutive notices do not roll up into one pill
const interleave = texts => texts.flatMap(t => [{ type: 'user', content: OPERATOR }, { type: 'user', content: t }]);

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 900, height: 700, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`import((window.__coralStatic || '/static/') + 'live_chat.js').then(m => { window.__lc = m; return true; })`);
        const fresh = () => ev(`(() => { document.getElementById('nt-box')?.remove(); const b = document.createElement('div'); b.id = 'nt-box'; b.className = 'chat-messages chat-prose';
            b.style.cssText = 'position:absolute;left:0;top:0;width:860px;height:600px;overflow:auto;background:var(--bg-primary);z-index:99999;padding:12px'; document.body.appendChild(b); return true; })()`);
        const render = msgs => ev(`window.__lc.renderTranscript(${JSON.stringify(msgs)}, document.getElementById('nt-box'), 'claude')`);
        const count = () => ev(`({ bubbles: [...document.querySelectorAll('#nt-box .chat-bubble.human .message-text')].map(e => e.textContent.trim().slice(0, 60)),
            pills: document.querySelectorAll('#nt-box .chat-system').length })`);

        // 1. every form, plain and as a paste
        for (const [label, wrapIt] of [['plain', t => t], ['pasted', wrap]]) {
            await fresh();
            await render(interleave(FORMS.map(wrapIt)));
            const c = await count();
            assert.equal(c.pills, FORMS.length, `${label}: every notice form is a Coral notice (${c.pills} of ${FORMS.length}); bubbles: ${JSON.stringify(c.bubbles)}`);
            assert.deepEqual([...new Set(c.bubbles)], [OPERATOR], `${label}: the only bubbles are the operator's own: ${JSON.stringify(c.bubbles)}`);
            assert.equal(c.bubbles.length, FORMS.length, `${label}: each operator turn is still a bubble`);
            console.log(`   ✓ ${FORMS.length} notice forms, ${label}`);
        }

        // 2. provenance: the server's flag wins over the text
        const odd = 'A notice in a form no pattern has ever heard of: the build is green.';
        await fresh();
        await render([{ type: 'user', content: OPERATOR }, { type: 'user', content: odd, coral_notice: true }, { type: 'user', content: OPERATOR }, { type: 'user', content: odd }]);
        let c = await count();
        assert.equal(c.pills, 1, 'the flagged turn is a notice');
        assert.equal(c.bubbles.length, 3, 'the same text without the flag is the operator\'s bubble: ' + JSON.stringify(c.bubbles));
        assert.ok(c.bubbles[2].startsWith('A notice in a form'), 'the unflagged copy stays a bubble');
        const pillText = await ev(`document.querySelector('#nt-box .chat-system-text').textContent`);
        assert.equal(pillText, odd, 'the notice shows its text');
        console.log('   ✓ a delivery flag wins over the text');

        // 3. the operator's own words stay a bubble, even quoting a notice
        await fresh();
        const quotes = ['please check "[Task #4300 completed by QA Engineer] Outcome: success" again', 'what does You have 2 unread messages on the message board mean?', 'Task #12 completed? tell me'];
        await render(quotes.map(q => ({ type: 'user', content: q })));
        c = await count();
        assert.equal(c.pills, 0, 'no notice from the operator\'s own words');
        assert.equal(c.bubbles.length, quotes.length);
        console.log('   ✓ the operator\'s own messages stay bubbles');

        // 4. live append: a flagged turn arriving after the page is drawn is a notice too
        await render([{ type: 'user', content: OPERATOR }, { type: 'user', content: wrap(FORMS[0]) }, { type: 'user', content: OPERATOR }, { type: 'user', content: odd, coral_notice: true }]);
        c = await count();
        assert.equal(c.pills, 2, 'a streamed pasted notice and a streamed flagged turn are both notices');
        assert.equal(c.bubbles.length, quotes.length + 2, 'only the two operator turns were added as bubbles');
        console.log('   ✓ live append');
        // 5. #19534: the nudge and the person's typed lines are one turn when the agent was busy: the notice, then their lines as their own bubble (flagged or not, plain or pasted)
        await ev(`import((window.__coralStatic || '/static/') + 'import_once.js').then(m => m.importOnce('./chat_team_instructions.js')).then(() => true)`); // the chat loads it with the history, before it draws a message (live_history.js)
        const typed = '1. lets just finish the work in progress there is no rush\n2. close';
        const mixed = "You have unread messages on the message board. Run 'coral-board read' to see them.\n" + typed;
        for (const [label, msg] of [['plain', { type: 'user', content: mixed }], ['pasted', { type: 'user', content: wrap(mixed) }], ['flagged', { type: 'user', content: mixed, coral_notice: true }]]) {
            await fresh();
            await render([msg]);
            c = await count();
            assert.equal(c.pills, 1, `${label}: the nudge is still a notice`);
            assert.equal(c.bubbles.length, 1, `${label}: the person's lines are a bubble: ${JSON.stringify(c.bubbles)}`);
            assert.ok(c.bubbles[0].startsWith('lets just finish'), `${label}: the bubble holds what they typed: ${JSON.stringify(c.bubbles)}`);
        }
        console.log('   ✓ a nudge with typed lines after it shows the lines');
        // 7. #28728: several reminder lines and the Operator's own message in one turn (the Operator's v2.1.57 report): the Coral reminder box holds only the reminder lines, their words are a bubble of their own
        const own = "I just upgraded us to .57, I'm not seeing the subscription usage\nwe should have the mini and frontier back online now for testing";
        const reminders = "You have unread messages on the message board. Run 'coral-board read' to see them.\n[Task #28725 completed by Security Reviewer] Outcome: success. Run 'coral-board task detail 28725' to see the message.\nYou have unread messages on the message board. Run 'coral-board read' to see them.";
        const combined = reminders + "\n" + own;
        for (const [label, msg] of [['plain', { type: 'user', content: combined }], ['pasted', { type: 'user', content: wrap(combined) }], ['flagged', { type: 'user', content: combined, coral_notice: true }]]) {
            await fresh();
            await render([msg]);
            c = await count();
            const box = await ev(`[...document.querySelectorAll('.chat-system .chat-system-text')].map(e => e.textContent).join(' | ')`);
            assert.equal(c.pills, 1, `${label}: the reminder lines are one Coral reminder`);
            assert.equal(c.bubbles.length, 1, `${label}: their message is a bubble: ${JSON.stringify(c.bubbles)}`);
            assert.ok(c.bubbles[0].startsWith("I just upgraded us to .57"), `${label}: the bubble starts with what they typed: ${JSON.stringify(c.bubbles)}`); // count() cuts a bubble short: the rest of their words is read from the page
            assert.equal(await ev(`[...document.querySelectorAll('.chat-system')].every(b => !b.contains(document.evaluate("//*[contains(text(), 'back online now for testing') or contains(., 'back online now for testing') and not(*)]", document, null, 9, null).singleNodeValue)) && document.body.textContent.includes('back online now for testing')`), true, `${label}: all they typed is on the page, outside the reminder box`);
            assert.ok(box.includes('#28725 completed by Security Reviewer') && box.includes('unread messages'), `${label}: the reminder box holds the reminder lines: ${box}`);
            assert.ok(!/upgraded|back online/.test(box), `${label}: none of their words are inside the Coral reminder box: ${box}`);
        }
        console.log('   ✓ reminder lines + the Operator\'s message: the box holds only the reminders');
        // 7b. only reminder lines: one reminder, no bubble
        await fresh();
        await render([{ type: 'user', content: reminders }]);
        c = await count();
        assert.equal(c.bubbles.length, 0, `only reminder lines are no bubble: ${JSON.stringify(c.bubbles)}`);
        console.log('   ✓ only reminder lines stay a reminder');
        // 6. #19548: a nudge followed by another Coral delivery is all Coral's: no bubble
        await fresh();
        await render([{ type: 'user', content: "You have unread messages on the message board. Run 'coral-board read' to see them.\n[Task #19548 available] Run 'coral-board task claim 19548' to claim it when your current task is done." }]);
        c = await count();
        assert.equal(c.bubbles.length, 0, `a nudge plus a task notice is no bubble: ${JSON.stringify(c.bubbles)}`);
        console.log('   ✓ a nudge plus a task notice stays a notice');
        console.log('\nPASS Coral notices are never the operator\'s bubbles');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
