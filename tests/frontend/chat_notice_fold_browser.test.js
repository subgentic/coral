// Coral's own notices fold into the steps group, and EVERY reply stays on the page, short or not, whoever started the turn (#4171 folded the short replies to notice turns; #7419, the operator: a Codex agent's replies sat behind "9 steps"). Fixture in
// the shape of the operator's screenshot: a reply to the user, then (unread-messages notice, a board read, a short reply), (health check, a
// read, a short reply), (a notice and a LONG reply), (stop-hook feedback, a read, a short reply), a notice inside the user's own turn, and a
// user message with a short reply. Checks what is folded, what shows, the group labels, the order inside an expanded group, and that
// user messages never fold. Set FOLD_SHOT_DIR to save a screenshot. Run against an isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');

const call = (id, name, label) => [{ type: 'assistant', text: '', tool_uses: [{ name, tool_use_id: id, input_summary: label, description: label }] }, { type: 'tool_result', tool_use_id: id, tool_name: name, content: 'ok' }];
const NOTICE = "You have 2 unread messages on the message board. Run 'coral-board read' to see them.";
const HEALTH = '[Coral health check] Team health check for coral-go-team: 1 unread message include a health-monitor summary.';
const HOOK = 'Stop hook feedback:\n- [board check]: New board messages';
const LONG = 'The health check shows two things that need a decision. First, the review of the notifier change has been waiting for a second reviewer for a long time and nobody has picked it up, so I am going to reassign it. Second, one agent has been idle since the last release and has no task, so I will queue the next item for it as well.';
const fixture = [
    { type: 'user', content: 'Is the Windows failure gone?' },
    ...call('t1', 'Bash', 'Check the release notes'),
    { type: 'assistant', text: 'DevOps confirmed the Windows timing-test fix is in v1.4.71, so that failure goes away once the release lands.' },
    { type: 'user', content: NOTICE },
    ...call('t2', 'Bash', 'Read new board messages'),
    { type: 'assistant', text: 'Both were routine task-queue notices. Nothing needs action.' },
    { type: 'user', content: HEALTH },
    ...call('t3', 'Bash', 'Read health check and list open tasks'),
    { type: 'assistant', text: 'All six agents are working, and each has its next task queued. Nothing is blocked.' },
    { type: 'user', content: NOTICE },
    { type: 'assistant', text: LONG },
    { type: 'user', content: HOOK },
    ...call('t4', 'Bash', 'Read the board'),
    { type: 'assistant', text: 'Nothing new for me.' },
    { type: 'user', content: 'Please check the build' },
    ...call('t5', 'Bash', 'Run the build'),
    { type: 'user', content: NOTICE },
    ...call('t6', 'Bash', 'Read new board messages'),
    { type: 'assistant', text: 'Build is green.' },
    { type: 'user', content: 'Thanks. Anything else?' },
    { type: 'assistant', text: 'No, that is all.' },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`import((window.__coralStatic || '/static/') + 'live_chat.js').then(m => {
            const box = document.createElement('div'); box.id = 'fold-box'; box.className = 'chat-messages chat-prose';
            box.style.cssText = 'position:fixed;left:0;top:0;width:860px;height:880px;overflow:auto;background:var(--bg-primary);z-index:99999;padding:12px';
            document.body.appendChild(box); m.renderTranscript(${JSON.stringify(fixture)}, box, 'claude'); return true; })`);
        const top = await ev(`(() => { const box = document.getElementById('fold-box');
            const vis = el => el.checkVisibility({ checkVisibilityCSS: true });
            return [...box.children].map(el => el.classList.contains('work-rollup') ? { kind: 'rollup', count: el.querySelector('.work-group-count').textContent } : el.classList.contains('work-group')
                ? { kind: 'group', open: el.open, count: el.querySelector('.work-group-count').textContent, label: el.querySelector('.work-group-latest').textContent,
                    inside: [...el.querySelectorAll(':scope > .work-group-body > *')].map(c => c.classList.contains('chat-system') ? 'notice' : c.classList.contains('tool-call') ? 'tool' : c.classList.contains('chat-bubble') ? 'bubble' : c.className) }
                : { kind: el.classList.contains('human') ? 'user' : 'reply', text: (el.querySelector('.message-text') || el).innerText.trim().slice(0, 40), visible: vis(el) }); })()`);
        if (process.env.FOLD_SHOT_DIR) require('node:fs').writeFileSync(`${process.env.FOLD_SHOT_DIR}/chat.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
        const kinds = top.map(x => x.kind).join(',');
        // user, group(t1), reply(DevOps), group[notice,t2], reply, group[health,t3], reply, group[notice], reply(LONG), group[hook,t4], reply, user, group[t5,notice,t6], reply(Build), user, reply
        assert.equal(kinds, 'user,group,reply,group,reply,group,reply,group,reply,group,reply,user,group,reply,user,reply', kinds + '\n' + JSON.stringify(top, null, 1));
        const g = top.filter(x => x.kind === 'group');
        assert.equal(top.filter(x => x.kind === 'rollup').length, 0, 'every reply ends a run, so no two groups are neighbours and nothing is rolled up');
        assert.deepEqual(g[1].inside, ['notice', 'tool'], 'unread notice, read: the steps of the turn');
        assert.equal(g[1].count, '2 steps'); assert.equal(g[1].label, 'Read new board messages');
        assert.deepEqual(g[2].inside, ['notice', 'tool']); assert.equal(g[2].count, '2 steps'); assert.equal(g[2].label, 'Read health check and list open tasks');
        assert.deepEqual(g[3].inside, ['notice']); assert.equal(g[3].count, 'Coral reminder'); assert.ok(/^You have 2 unread messages/.test(g[3].label), 'a notice alone labels its group with its text');
        assert.deepEqual(g[4].inside, ['notice', 'tool']); assert.equal(g[4].label, 'Read the board'); // stop-hook feedback folds as a notice
        assert.deepEqual(g[5].inside, ['tool', 'notice', 'tool']); assert.equal(g[5].count, '3 steps'); // a notice inside the user's own turn is one of its steps
        assert.ok(g.every(x => !x.open), 'groups are collapsed');
        const replies = top.filter(x => x.kind === 'reply');
        assert.ok(replies.every(r => r.visible), 'every reply on the page is visible: ' + JSON.stringify(replies));
        assert.deepEqual(replies.map(r => r.text.slice(0, 12)), ['DevOps confi', 'Both were ro', 'All six agen', 'The health c', 'Nothing new ', 'Build is gre', 'No, that is '], 'the short replies to notice turns are on the page, in order, with the long one and the replies to the user');
        assert.equal(top.filter(x => x.kind === 'user').length, 3, 'user messages (not notices) stay');
        // no notice or hook text stands on its own
        assert.equal(await ev(`[...document.getElementById('fold-box').children].some(el => el.classList.contains('chat-system'))`), false, 'no notice pill outside a group');
        assert.equal(await ev(`/Stop hook feedback/.test([...document.querySelectorAll('#fold-box > .chat-bubble.human')].map(e => e.innerText).join('|'))`), false, 'stop-hook feedback is not shown as a user message');
        // Expanded: the notice and the step, in order
        const opened = await ev(`(() => { const gs = document.querySelectorAll('#fold-box > .work-group'); gs[1].open = true; return gs[1].innerText; })()`);
        const i1 = opened.indexOf('unread messages'), i2 = opened.lastIndexOf('Read new board messages');
        assert.ok(i1 >= 0 && i2 > i1, 'expanding shows the notice, then the step, in order: ' + JSON.stringify(opened));
        // Expanded, each notice keeps its pill: the bell 'Coral' pill, the shield 'Coral · Health check' pill, in its place among the steps (operator).
        const pills = await ev(`(() => { document.querySelectorAll('#fold-box > .work-group').forEach(g => { g.open = true; });
            return [...document.querySelectorAll('#fold-box .work-group-body > .chat-system')].map(p => { const cs = getComputedStyle(p); const r = p.getBoundingClientRect();
                return { health: p.classList.contains('chat-system-health'), icon: p.querySelector('.material-icons').textContent.trim(), label: p.querySelector('.chat-system-label').textContent.trim(),
                    radius: parseFloat(cs.borderTopLeftRadius) >= 100 || cs.borderTopLeftRadius.includes('%'), border: cs.borderTopWidth !== '0px', visible: r.width > 0 && r.height > 0, text: p.querySelector('.chat-system-text').textContent.slice(0, 20) }; }); })()`);
        if (process.env.FOLD_SHOT_DIR) require('node:fs').writeFileSync(`${process.env.FOLD_SHOT_DIR}/expanded.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
        assert.equal(pills.length, 5, 'five notices in groups: ' + JSON.stringify(pills));
        assert.ok(pills.every(p => p.radius && p.border && p.visible), 'each is a visible bordered pill: ' + JSON.stringify(pills));
        assert.deepEqual(pills.map(p => [p.icon, p.label]), [['notifications', 'Coral reminder'], ['health_and_safety', 'Coral · Health check'], ['notifications', 'Coral reminder'], ['notifications', 'Coral reminder'], ['notifications', 'Coral reminder']], 'the bell pill and the shield health-check pill');
        // #7419 / #28879 / #29906: a Codex agent's chat: all assistant prose (final_answer, standalone commentary, and prose emitted on a message that also carries tool_uses) stays visible outside .work-group and splits consecutive work groups; only notices and tool calls fold.
        const codex = [
            { type: 'user', content: 'Introduce yourself to the team' },
            { type: 'assistant', text: 'Posted my introduction. Awaiting Orchestrator instructions.', phase: 'final_answer' },
            { type: 'user', content: NOTICE },
            ...call('c1', 'exec_command', 'Read the board'),
            { type: 'assistant', text: 'Reading the design guidelines now.', phase: 'commentary' },
            ...call('c2', 'exec_command', 'Read the guidelines'),
            { type: 'assistant', text: 'Recorded the Coral design guidelines.', phase: 'final_answer' },
            { type: 'user', content: HOOK },
            ...call('c3', 'exec_command', 'Post the findings'),
            { type: 'assistant', text: 'Posted 11 UX/accessibility findings to the Orchestrator.', phase: 'final_answer' },
            { type: 'user', content: NOTICE },
            { type: 'assistant', text: "I'll check the latest release handoff and see whether we can start CI.", phase: 'commentary' },
            ...call('c4', 'exec_command', 'Check the release handoff'),
            { type: 'assistant', text: "I've reviewed the Artifacts screenshot.", phase: 'final_answer' },
            { type: 'assistant', text: "I'll check the latest board messages and release evidence, then give you a go or no-go recommendation for the beta.", phase: 'commentary', tool_uses: [{ name: 'exec_command', tool_use_id: 'c5', input_summary: 'Run check', description: 'Run check' }] },
            { type: 'tool_result', tool_use_id: 'c5', tool_name: 'exec_command', content: 'ok' },
            { type: 'assistant', text: 'Running composite exec check.', tool_uses: [{ name: 'exec', tool_use_id: 'c6', input_summary: 'tool call', description: 'tool call' }] },
            { type: 'tool_result', tool_use_id: 'c6', tool_name: 'exec', content: 'ok' },
            { type: 'assistant', text: 'Checks finished.', phase: 'final_answer' },
        ];
        await ev(`import((window.__coralStatic || '/static/') + 'live_chat.js').then(m => {
            const box = document.createElement('div'); box.id = 'codex-box'; box.className = 'chat-messages chat-prose';
            box.style.cssText = 'position:fixed;left:0;top:0;width:860px;height:880px;overflow:auto;background:var(--bg-primary);z-index:100000;padding:12px';
            document.body.appendChild(box); m.renderTranscript(${JSON.stringify(codex)}, box, 'codex'); return true; })`);
        const ctop = await ev(`(() => { const box = document.getElementById('codex-box'); const vis = el => el.checkVisibility({ checkVisibilityCSS: true });
            return [...box.children].map(el => el.classList.contains('work-group')
                ? { kind: 'group', open: el.open, count: el.querySelector('.work-group-count').textContent, inside: [...el.querySelectorAll(':scope > .work-group-body > *')].map(c => c.classList.contains('chat-system') ? 'notice' : c.classList.contains('tool-call') ? 'tool' : c.classList.contains('chat-bubble') ? 'preamble' : c.className) }
                : { kind: el.classList.contains('human') ? 'user' : 'reply', commentary: el.classList.contains('commentary'), final: el.classList.contains('turn-final'), opacity: getComputedStyle(el).opacity, textColor: getComputedStyle(el.querySelector('.message-text') || el).color, text: (el.querySelector('.message-text') || el).innerText.trim(), visible: vis(el) }); })()`);
        assert.equal(ctop.map(x => x.kind).join(','), 'user,reply,group,reply,group,reply,group,reply,group,reply,group,reply,reply,group,reply,group,reply', JSON.stringify(ctop, null, 1));
        const creplies = ctop.filter(x => x.kind === 'reply');
        assert.ok(creplies.every(r => r.visible && r.final), 'every Codex assistant reply (including commentary and messages with tool_uses) is visible as a top-level reply: ' + JSON.stringify(creplies));
        assert.deepEqual(creplies.map(r => r.text), [
            'Posted my introduction. Awaiting Orchestrator instructions.',
            'Reading the design guidelines now.',
            'Recorded the Coral design guidelines.',
            'Posted 11 UX/accessibility findings to the Orchestrator.',
            "I'll check the latest release handoff and see whether we can start CI.",
            "I've reviewed the Artifacts screenshot.",
            "I'll check the latest board messages and release evidence, then give you a go or no-go recommendation for the beta.",
            'Running composite exec check.',
            'Checks finished.',
        ]);
        const cCommentary = creplies.filter(r => r.commentary);
        const cNormal = creplies.find(r => !r.commentary);
        assert.equal(cCommentary.length, 3, 'all three Codex commentary replies (standalone and with tool_uses) rendered outside work groups');
        assert.ok(cCommentary.every(r => r.opacity === '1' && r.textColor === cNormal.textColor), 'Codex commentary replies are not dimmed and match normal assistant reply styling: ' + JSON.stringify({ cCommentary, cNormal }));
        const cg = ctop.filter(x => x.kind === 'group');
        assert.deepEqual(cg[0].inside, ['notice', 'tool'], 'work before commentary is its own group'); assert.equal(cg[0].count, '2 steps');
        assert.deepEqual(cg[1].inside, ['tool'], 'work after commentary starts a new group'); assert.equal(cg[1].count, '1 step');
        assert.deepEqual(cg[2].inside, ['notice', 'tool']);
        assert.deepEqual(cg[3].inside, ['notice'], 'notice before standalone commentary stays a separate Coral reminder group'); assert.equal(cg[3].count, 'Coral reminder');
        assert.deepEqual(cg[4].inside, ['tool'], 'tool call after standalone commentary starts a new group'); assert.equal(cg[4].count, '1 step');
        assert.deepEqual(cg[5].inside, ['tool'], 'exec_command tool call stays folded in its work group while its assistant prose renders outside (#29906)'); assert.equal(cg[5].count, '1 step');
        assert.deepEqual(cg[6].inside, ['tool'], 'composite exec tool call stays folded in its work group while its assistant prose renders outside (#29906)'); assert.equal(cg[6].count, '1 step');
        assert.ok(cg.every(x => !x.inside.includes('preamble')), 'no Codex assistant prose is folded inside any work group');
        assert.equal(await ev(`document.getElementById('codex-box').innerText.includes("I'll check the latest board messages and release evidence")`), true, 'Codex prose on message with exec_command stays visible while collapsed');
        assert.equal(await ev(`document.getElementById('codex-box').innerText.includes('Running composite exec check.')`), true, 'Codex prose on message with exec stays visible while collapsed');
        console.log('   ✓ a Codex agent: assistant prose stays visible outside work groups even when tool_uses are present');
        console.log('   ✓ expanded groups keep the Coral pill styling');
        console.log('   ✓ ' + kinds);
        console.log('\nPASS notices fold into steps and every reply stays on the page');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
