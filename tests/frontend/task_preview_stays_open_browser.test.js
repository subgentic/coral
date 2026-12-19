// The task preview card stays open while the person is on it through chat output and a sidebar redraw (task #24014): new chat text scrolls the chat, and a status change
// redraws the agent row, replacing the link the card belongs to. The card moves to the new link for the same task and its buttons still work; it still closes on Escape,
// moving away, and when the task line is really gone. Drives Chrome over CDP (agent_view_harness); run_cdp_suites.mjs finds it by its name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const TITLE = 'v2.1.27 trial: merge approved picks';
    const card = `document.querySelector('.ref-preview')`, link = `document.querySelector('#live-sessions-list .task-id-link')`;
    const mouse = async (x, y) => client.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    const centre = async sel => ev(`(() => { const r = ${sel}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const chatOutput = n => ev(`(() => { const c = document.getElementById('chat-sim'); for (let i = 0; i < ${n}; i++) { const p = document.createElement('div'); p.textContent = 'agent output line ' + (c.childElementCount + 1); c.append(p); } c.scrollTop = c.scrollHeight; return ${framesJs(2)}; })()`);
    const pause = ms => ev(`new Promise(r => setTimeout(() => r(true), ${ms}))`);
    const setStatus = status => ev(`(() => { window.__status = '${status}'; const s = T.state.liveSessions.find(x => x.board_task?.id === 412); s.board_task = { ...s.board_task, status: '${status}' }; s.waiting_for_input = '${status}' === 'review_pending'; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => {
            localStorage.clear(); window.__reads = 0; window.__status = 'in_progress';
            const real = fetch; window.fetch = (url, opts) => { const p = new URL(String(url), location.href).pathname; if (p.endsWith('/api/board/ops-team/tasks/412')) { window.__reads++; return Promise.resolve(new Response(JSON.stringify({ id: 412, board_id: 'ops-team', title: ${JSON.stringify(TITLE)}, status: 'in_progress', priority: 'high', assigned_to: 'DevOps Engineer', body: 'Pick list in order.' }), { headers: { 'Content-Type': 'application/json' } })); } return real(url, opts); };
            const m = window.__m, base = m.entry;
            m.entry = a => { const e = base.call(m, a); return a.name === 'ops' ? { ...e, board_task: { id: 412, title: ${JSON.stringify(TITLE)}, status: window.__status }, waiting_for_input: window.__status === 'review_pending' } : e; };
            m.add('ops', 'P', 2, { sleeping: false, board_project: 'ops-team', display_name: 'DevOps Engineer' });
            T.render.renderLiveSessions(T.state.liveSessions);
            const chat = document.createElement('div'); chat.id = 'chat-sim'; chat.style.cssText = 'position:fixed;left:700px;top:80px;width:500px;height:300px;overflow:auto;z-index:5;background:var(--bg-primary)';
            for (let i = 0; i < 40; i++) { const p = document.createElement('div'); p.textContent = 'agent output line ' + (i + 1); chat.append(p); }
            document.body.append(chat); return true;
        })()`);
        await openDesktopTeams(ev); // #27886: the desktop list is Teams; open the roster
        await waitFor(`!!${link}`, 'the sidebar task line is drawn', 5000);
        await waitFor(`performance.getEntriesByType('resource').some(e => /chat_ref_preview\\.css/.test(e.name))`, 'the card is loaded with the task line', 5000);

        // 1. Open from the sidebar link, then move onto the card.
        const at = await centre(link);
        await mouse(at.x, at.y);
        await waitFor(`${card}?.textContent.includes(${JSON.stringify(TITLE)})`, 'hover on the sidebar link opens the card', 5000);
        const onCard = await centre(`${card}.querySelector('.ref-preview-title')`);
        await mouse(onCard.x, onCard.y);

        // 2. New chat output scrolls the chat: the card stays.
        await chatOutput(30); await mouse(onCard.x + 2, onCard.y); await pause(400); // sleep-ok: the card must still be open after the 250 ms hover grace has run out
        assert.ok(await ev(`!!${card}`), 'new chat output (the chat scrolls) leaves the card open');

        // 3. A status change (the agent stops to wait, as when its chat output ends) redraws the agent row and replaces the link: the card moves to the new link.
        const old = await ev(`(window.__oldLink = ${link}, true)`);
        assert.ok(old);
        await setStatus('review_pending');
        assert.ok(await ev(`!window.__oldLink.isConnected && !!${link}`), 'the status change replaced the task link (the case under test)');
        await mouse(onCard.x + 4, onCard.y); await chatOutput(5); await mouse(onCard.x + 6, onCard.y); await pause(400); // sleep-ok: the card must still be open after the 250 ms hover grace has run out
        assert.ok(await ev(`!!${card}`), 'the sidebar redraw leaves the card open');
        assert.equal(await ev(`${link}.getAttribute('aria-expanded')`), 'true', 'the card belongs to the new link');
        assert.equal(await ev(`${link}.getAttribute('aria-controls')`), 'chat-ref-preview', 'the new link controls the card');

        // 3b. The card kept its place while the pointer was on it (task #27984: a row moving into Needs you moved its link); once the pointer leaves, it sits at the new link.
        await mouse(1000, 700);
        const sits = await ev(`(() => { const c = document.querySelector('.ref-preview')?.getBoundingClientRect(), l = ${link}.getBoundingClientRect(); return c ? { c: [c.top, c.bottom].map(Math.round), l: [l.top, l.bottom].map(Math.round) } : null; })()`);
        assert.ok(sits && (Math.abs(sits.c[0] - (sits.l[1] + 10)) <= 1 || Math.abs(sits.c[1] - (sits.l[0] - 10)) <= 1), 'once the pointer leaves the card, the card sits at the new link ' + JSON.stringify(sits));

        // 4. Back on the new link, through another redraw: no reload, no Loading flash.
        const reads = await ev(`window.__reads`);
        const at2 = await centre(link); await mouse(at2.x, at2.y);
        await setStatus('in_progress'); await mouse(at2.x + 1, at2.y); await pause(500); // sleep-ok: the card must still be open after the 250 ms hover grace has run out
        assert.ok(await ev(`${card}?.textContent.includes(${JSON.stringify(TITLE)})`), 'the pointer on the redrawn link keeps the card with its content');
        assert.equal(await ev(`window.__reads`), reads, 'the same task is not read again');

        // 5. Its buttons work after the redraws.
        const onCard2 = await centre(`${card}.querySelector('.ref-preview-title')`); await mouse(onCard2.x, onCard2.y);
        await ev(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t; } } }); true`);
        const copy = await centre(`${card}.querySelector('.ref-preview-copy')`);
        for (const type of ['mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: copy.x, y: copy.y, button: 'left', clickCount: 1 });
        await waitFor(`!!window.__copied`, 'Copy link copies', 3000);
        assert.equal(await ev(`window.__copied`), BASE + '/inbox/tasks/ops-team/412', 'the task\'s own address');

        // 6. Escape still closes it.
        await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await waitFor(`!${card}`, 'Escape closes it', 3000);

        // 7. Moving away still closes it, also after a redraw.
        await ev(`document.activeElement?.blur(); true`); // Escape handed the focus back to the link, and a keyboard-focused link keeps its card open by design; the Teams list's redraw now keeps that focus on the new link (#27886), as the Agents list's redraw dropped it. This step is about the mouse
        await mouse(10, 880); const at3 = await centre(link); await mouse(at3.x, at3.y);
        await waitFor(`!!${card}`, 'the card opens again', 5000);
        await setStatus('review_pending'); await mouse(1000, 700);
        await waitFor(`!${card}`, 'moving away closes it', 3000);

        // 8. A chat link: new output moves the link, and the card follows it while the pointer is on the card.
        await ev(`(async () => { const c = document.getElementById('chat-sim'); const line = document.createElement('div'); line.id = 'chat-ref-line'; line.textContent = 'see task #412'; c.append(line); c.scrollTop = c.scrollHeight; (await import((window.__coralStatic||'/static/') + 'chat_task_refs.js')).linkTaskRefs(line, 'ops-team', 'local'); return true; })()`);
        const chatLink = `document.querySelector('#chat-ref-line a.chat-task-ref')`;
        const at4 = await centre(chatLink); await mouse(at4.x, at4.y);
        await waitFor(`${card}?.textContent.includes(${JSON.stringify(TITLE)})`, 'hover on the chat link opens the card', 5000);
        const onCard3 = await centre(`${card}.querySelector('.ref-preview-title')`); await mouse(onCard3.x, onCard3.y);
        const before = await ev(`${chatLink}.getBoundingClientRect().top`);
        await chatOutput(3); await mouse(onCard3.x + 2, onCard3.y); await pause(400); // sleep-ok: the card must still be open after the 250 ms hover grace has run out
        assert.ok(await ev(`${chatLink}.getBoundingClientRect().top < ${before}`), 'the chat output moved the link');
        assert.ok(await ev(`!!${card}`), 'the card stays open while the pointer is on it');

        // 9. When the task line is really gone, the card closes.
        await ev(`document.getElementById('chat-ref-line').remove(); window.__m.remove ? window.__m.remove('ops') : null; window.__status = null; T.render.renderLiveSessions(T.state.liveSessions); true`);
        await ev(`(() => { document.querySelectorAll('[data-ref-preview][data-id="412"], a.chat-task-ref[data-id="412"]').forEach(n => n.closest('.session-task-line')?.remove() ?? n.remove()); return true; })()`);
        await mouse(onCard3.x + 4, onCard3.y);
        await waitFor(`!${card}`, 'the card closes when no link to the task is left', 3000);
        console.log('PASS task_preview_stays_open_browser: the card stays through chat output and a sidebar redraw, and still closes on Escape, moving away and a gone task');
    } finally {
        await client.close();
    }
})().catch(err => { console.error(err); process.exit(1); });
