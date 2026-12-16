// Task #23891 (the Operator, v2.1.25): a Needs you question whose body is several lines (a bordered box with a command) drew its small
// Answer button on top of the body's first line. No control of a question row may cover any of its words, at rest or under the mouse,
// at 1280 and 390, for every ask shape: a plain question with a 7-line body, a short one-line question, a Yes/No (Approve/Deny),
// a question with options, and a question from another team's Orchestrator. Task #27128 (the Operator 2026-12-16: question rows as tall as any other): the 7-line body is not on the
// row; the row's one Answer (the pill at 390, the hover at 1280) opens the question, where the whole body is, the command included.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

const BOARDS = ['qa23891', 'qa23891-other'];
const BODY = ['Please reboot epoch: the rig and CI are both down since 06:22Z.',
    'Every container command on epoch fails at start (an LXD snap namespace error); nothing was changed by the team.',
    'Likely cause, not proven: an automatic core22 snap update on 12-02 took effect mid-run.',
    'A reboot rebuilds it. No run is in flight that matters.',
    'Command, from a terminal that reaches epoch:',
    'ssh -o ClearAllForwardings=yes epoch sudo reboot',
    'Answer Yes when it is done (or Deny if you would rather not); DevOps then checks it and tells you if anything more is needed.'].join('\n');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            for (const b of BOARDS) await ev(`fetch('/api/board/${b}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Orchestrator', job_title: 'Orchestrator' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })), at = m => new Date(Date.now() - m * 60000).toISOString(), btn = (id, label) => ({ id, label, action: 'reply', state: 'pending' });
                window.__asks = [
                    { board: 'qa23891', kind: 'ask', id: 51, asker: 'Orchestrator', text: ${JSON.stringify(BODY)}, at: at(1) },
                    { board: 'qa23891', kind: 'ask', id: 52, asker: 'Orchestrator', text: 'Ship the short one today?', at: at(2) },
                    { board: 'qa23891', kind: 'ask', id: 53, asker: 'Orchestrator', text: 'Restart the gate on the new head?', at: at(3), buttons: [btn(1, 'Yes'), btn(2, 'No')] },
                    { board: 'qa23891', kind: 'ask', id: 54, asker: 'Orchestrator', text: 'Which port should the preview use?', at: at(4), buttons: [btn(1, '8461'), btn(2, '8462'), btn(3, '8470')] },
                    { board: 'qa23891-other', kind: 'ask', id: 55, asker: 'Orchestrator', text: ['Our team needs the Hub key rotated before the beta.', 'The old key expires on Friday.', 'Rotate it now?'].join('\\n'), at: at(5) },
                ];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href); if (u.pathname === '/api/operator-asks') return json(window.__asks); return original(url, opts); }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row.nl-question').length >= 5`, `${w}: the five questions`, 20000);
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); await ev(framesJs(6));
            // every visible control of a question row, against every line box of the row's own words (text outside its controls)
            const overlaps = i => ev(`(() => { const rows = [...document.querySelectorAll('${T} .nl-row.nl-question')].filter(r => r.getClientRects().length), r = rows[${i}]; if (!r) return null; const r0 = r;
                const seen = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 0;
                const ctl = [...r.querySelectorAll('button, summary, .btn')].filter(seen).filter(b => !b.closest('.menu, [role=menu]') && !b.matches('.ir-name')); // the row's name is its own words, drawn with no box: on a phone its 44 px touch padding reaches the agent line by design
                const words = [], walk = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
                for (let n = walk.nextNode(); n; n = walk.nextNode()) { const p = n.parentElement; if (!n.textContent.trim() || !p || p.closest('button, summary, .btn, .menu, [role=menu], .material-icons') || !seen(p)) continue; const rg = document.createRange(); rg.selectNodeContents(n); const cut = q => { let l = q.left, r = q.right; for (let a = p; a && a !== r0; a = a.parentElement) { if (getComputedStyle(a).overflowX === 'visible') continue; const b = a.getBoundingClientRect(); l = Math.max(l, b.left); r = Math.min(r, b.right); } return { left: l, right: r, top: q.top, bottom: q.bottom, width: r - l, height: q.height }; }; /* a word an ellipsis hides (a long team name cut to fit beside a phone's Answer pill, task #26221) is not drawn: only its shown part counts */
                    for (const q0 of rg.getClientRects()) { const q = cut(q0); if (q.width > 1 && q.height > 1) words.push({ q, t: n.textContent.trim().slice(0, 40) }); } }
                const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
                const bad = []; for (const b of ctl) { const c = b.getBoundingClientRect(); for (const x of words) if (hit(c, x.q)) bad.push({ control: (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 40), covers: x.t, c: [c.left, c.top, c.width, c.height].map(Math.round), text: [x.q.left, x.q.top, x.q.width, x.q.height].map(Math.round) }); }
                return { title: (r.querySelector('.ir-name, .nl-title') || r).textContent.trim().slice(0, 50), controls: ctl.map(b => b.textContent.trim()).filter(Boolean), bad }; })()`);
            const n = await ev(`[...document.querySelectorAll('${T} .nl-row.nl-question')].filter(r => r.getClientRects().length).length`);
            assert.equal(n, 5, `${w}: five question rows`);
            for (let i = 0; i < n; i++) {
                const rest = await overlaps(i);
                assert.deepEqual(rest.bad, [], `${w}: at rest no control of "${rest.title}" covers its words (task #23891): ` + JSON.stringify(rest));
                if (!mobile) { // under the mouse the hover bar shows too
                    const p = await ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row.nl-question')].filter(r => r.getClientRects().length)[${i}]; r.scrollIntoView({ block: 'center', behavior: 'instant' }); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 4 }; })()`);
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await ev(framesJs(2));
                    const hov = await overlaps(i);
                    assert.deepEqual(hov.bad, [], `${w}: under the mouse no control of "${hov.title}" covers its words (task #23891): ` + JSON.stringify(hov));
                }
            }
            const plain = await ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row.nl-question')].find(r => /Please reboot epoch/.test(r.textContent)); const a = [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].filter(b => b.textContent.trim() === 'Answer'); return { answers: a.length, box: !!r.querySelector('.nl-question-box'), command: /ClearAllForwardings/.test(r.textContent) }; })()`);
            assert.ok(plain.answers === 1 && !plain.box && !plain.command, `${w}: the 7-line question is one row with one Answer and no body box: ` + JSON.stringify(plain));
            await ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-row.nl-question')].find(r => /Please reboot epoch/.test(r.textContent)); [...r.querySelectorAll('.nl-answer-only button, .nl-hover-actions button')].find(b => b.textContent.trim() === 'Answer').click(); return true; })()`);
            await waitFor(`/ssh -o ClearAllForwardings=yes epoch sudo reboot/.test(document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-text')?.textContent || '')`, `${w}: Answer opens the question with its whole body, the command included`, 8000);
            await ev(`document.querySelector('dialog.inbox-ask-dialog[open]').close(); true`);
            console.log(`ok ${w}`);
        }
        console.log('PASS no control of a question row covers its words, for every ask shape at 1280 and 390');
    } finally { await removeBoards(ev, BOARDS).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
