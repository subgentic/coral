// Task #27235 (the Operator, chasing chat jumps): a message you send paints its box larger, then shrinks when the transcript takes it (22 px at 390:
// the pending bubble's "Sending…" / "Sent" line sat inside it, and its dashed edge was a border the sent message does not have).
// Now, in the Chat view, from Send to the message in the transcript, every frame: the box of your message has one height and one top, and the pane's
// scroll does not move. A one-line message, five sentences, a list and a code block, at 1280 and 390; each to an idle agent ("Sent"), then again at once to the same
// agent, now busy with the first ("Waiting for the agent to finish": Beta Tester 1 saw 105 -> 196 -> 83 px). And a message to an agent waiting on a question, which
// the server holds (the composer's Queued line says so): no bubble of it is ever drawn in the chat (it painted for 30-130 ms, then went).
// The send's answer is held a moment (no bubble until the server takes it, #27230), then "Sent" or the queued line; the transcript then lists the message (the 1 s poll) and it settles.
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');

const HOLD = `(() => {
    const prev = window.fetch;
    const hold = window.__hold = { send: [] };
    window.fetch = (url, opts = {}) => {
        if (/\\/api\\/sessions\\/live\\/cs-[^/]+\\/send$/.test(String(url)) && (opts.method || 'GET').toUpperCase() === 'POST')
            return new Promise(res => hold.send.push((body = { ok: true }) => res(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))));
        return prev(url, opts);
    };
})()`;

// What the page draws each frame for the message holding the token: its box's height and top in the pane, which bubble it is, its label, and the pane's scroll.
const RECORD = token => `(() => {
    const c = document.getElementById('live-history-messages'), log = window.__frames = [];
    const step = () => {
        const b = [...c.querySelectorAll('.chat-bubble.human')].filter(x => x.textContent.includes(${JSON.stringify(token)})).pop();
        if (b) { const r = b.getBoundingClientRect(), p = c.getBoundingClientRect(); log.push({ h: Math.round(r.height * 10) / 10, top: Math.round((r.top - p.top) * 10) / 10, st: Math.round(c.scrollTop), pending: b.classList.contains('pending'), label: b.querySelector('.pending-label')?.textContent || '' }); }
        if (!window.__stopFrames) requestAnimationFrame(step); // raf-ok: the test records the bubble's box on every frame the page paints
    };
    window.__stopFrames = false; requestAnimationFrame(step); // raf-ok: the first frame of the record
    return true;
})()`;

const MESSAGES = [
    ['one line', 'one line'],
    ['five sentences', 'The first sentence is here. The second one follows it. A third keeps going for a while. The fourth is short. The fifth ends the message.'],
    ['a list', 'A list:\n\n- first item\n- second item\n- third item'],
    ['a code block', 'Some code:\n\n```\nconst a = 1;\nconst b = 2;\nconsole.log(a + b);\n```'],
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const failures = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: HOLD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); true`);
            const sendAndSettle = async (agent, what, text, token, label) => {
                await ev(`(() => { const i = document.getElementById('command-input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                await ev(RECORD(token));
                await ev(`window.sendCommand(); true`);
                await waitFor(`window.__hold.send.length === 1`, `${what}: the send request`);
                await ev(`window.__hold.send.shift()(); true`);
                await waitFor(`window.__frames.some(f => f.label === ${JSON.stringify(label)})`, `${what}: ${label} drawn`, 5000, `JSON.stringify(window.__frames.slice(-1))`);
                await ev(framesJs(6));
                await ev(`window.__m.agents[${JSON.stringify(agent)}].msgs.push({ type: 'user', content: ${JSON.stringify(text)}, timestamp: new Date().toISOString() }); true`);
                await waitFor(`window.__frames.length > 0 && !window.__frames[window.__frames.length - 1].pending`, `${what}: the message in the transcript (the 1 s poll)`, 6000, `JSON.stringify(window.__frames.slice(-2))`);
                await ev(framesJs(12));
                const frames = await ev(`(() => { window.__stopFrames = true; return window.__frames; })()`);
                const settled = frames[frames.length - 1];
                const off = frames.filter(f => Math.abs(f.h - settled.h) > 0.5 || Math.abs(f.top - settled.top) > 0.5 || f.st !== settled.st);
                const kinds = [...new Set(frames.map(f => (f.pending ? f.label || 'pending' : 'in the transcript')))];
                const tallest = frames.reduce((a, f) => (f.h > a.h ? f : a), frames[0]);
                console.log(`${what}: ${frames.length} frames (${kinds.join(' → ')}); tallest ${JSON.stringify(tallest)}, settled ${JSON.stringify(settled)}`);
                if (!frames.some(f => f.pending) || settled.pending) failures.push(`${what}: did not see both the pending and the settled message: ${kinds.join(', ')}`);
                if (off.length) failures.push(`${what}: ${off.length} of ${frames.length} frames differ from the settled box (height ${settled.h}, top ${settled.top}, scroll ${settled.st}), e.g. ${JSON.stringify(off[0])} (task #27235: the box painted larger, then shrank)`);
            };
            let k = 0;
            for (const [what, words] of MESSAGES) {
                const agent = `cs-${width}-${++k}`;
                await ev(`window.__m.add(${JSON.stringify(agent)}, 'A', 4, { sleeping: false, session_id: ${JSON.stringify(agent)} }); true`);
                await select(agent);
                await waitFor(`window.__rendered().length > 0`, `${agent}: the conversation`);
                await sendAndSettle(agent, `${width} ${what}, idle`, `probe ${width} ${what} idle: ${words}`, `probe ${width} ${what} idle`, 'Sent');
                await sendAndSettle(agent, `${width} ${what}, busy`, `probe ${width} ${what} busy: ${words}`, `probe ${width} ${what} busy`, 'Waiting for the agent to finish');
            }
            // held: the agent waits on a question; the server holds the message
            const held = `cs-${width}-held`, token = `probe ${width} held`;
            await ev(`(() => { const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), ...(a.name === ${JSON.stringify(held)} ? { waiting_for_input: true, waiting_kind: 'permission' } : {}) }); return true; })()`); // every read of the live list says it waits
            await ev(`window.__m.add(${JSON.stringify(held)}, 'A', 4, { sleeping: false }); true`); // its session id is the name + '-id', as the chat opened by name sends to
            await select(held);
            await waitFor(`window.__rendered().length > 0`, `${held}: the conversation`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.session_id === ${JSON.stringify(held + '-id')} && s.waiting_for_input) && window.__qaState.currentSession?.session_id === ${JSON.stringify(held + '-id')}`, `${held}: the list says it waits on a question`, 15000);
            await ev(`(() => { const i = document.getElementById('command-input'); i.value = ${JSON.stringify(token + ': one line')}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await ev(RECORD(token));
            await ev(`window.sendCommand(); true`);
            await waitFor(`window.__hold.send.length === 1`, `${width} held: the send request`);
            await ev(framesJs(6));
            await ev(`window.__hold.send.shift()({ held: true, held_id: 7, note: 'Held until the agent answers.' }); true`);
            await ev(framesJs(12));
            const heldFrames = await ev(`(() => { window.__stopFrames = true; return window.__frames; })()`);
            console.log(`${width} held: ${heldFrames.length} frames drew a bubble of it`);
            if (heldFrames.length) failures.push(`${width} held: a bubble of a held message was drawn in ${heldFrames.length} frames, e.g. ${JSON.stringify(heldFrames[0])} (task #27235: it painted, then went)`);
        }
        if (failures.length) { console.error('FAIL\n' + failures.join('\n')); process.exitCode = 1; } else console.log('PASS sent_bubble_settle: a sent message keeps its box from Send to the transcript');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
