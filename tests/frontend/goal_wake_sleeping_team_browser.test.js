// A goal for a sleeping team (task #22812, the Inbox-only walk, High): Create goal asks "Wake <team>'s Orchestrator?" with Wake / Not now when the team's Orchestrator is asleep (the shared confirm dialog, drawn
// over the New goal dialog), Wake uses the wake route and the goal is created as before, Not now creates it without waking, an awake team is never asked, and the open goal's page says "Team asleep" with a Wake
// button until it wakes. Real board and goals on the isolated dev server; the Orchestrator's live row and its wake route are a stub (no agent is started). 1280 and 390, dark and light.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const shot = async (Page, name) => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(require('node:path').join(d, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'gws-' + Date.now().toString(36), SESSION = 'w22812' + Date.now().toString(36);
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const STUB = asleep => `(() => { const real = window.fetch; window.__wakes = 0; window.__created = 0;
        window.__row = { agent_type: 'claude', session_id: ${JSON.stringify(SESSION)}, name: 'Orchestrator', board: ${JSON.stringify(B)}, team: ${JSON.stringify(B)}, sleeping: ${asleep}, status: 'sleeping' };
        const json = (o, status) => Promise.resolve(new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u), method = (o && o.method) || 'GET', path = new URL(url, location.href).pathname;
            if (path === '/api/sessions/live' && method === 'GET') return json([window.__row]);
            if (method === 'POST' && path === '/api/sessions/live/' + ${JSON.stringify(SESSION)} + '/wake') { window.__wakes++; window.__row.sleeping = false; window.__row.status = 'working'; if (window.T && window.T.state) window.T.state.liveSessions = [window.__row]; return json({ ok: true }); }
            if (method === 'POST' && path === '/api/board/${B}/goals') { window.__created++; }
            return real(u, o); };
        const RealWS = window.WebSocket; // the server's own feed: a full coral_update replaces the live list (websocket.js), so its rows are the stub's row too, or the Orchestrator vanishes when the feed's
        function WS(url, protocols) { // first full update lands after the stubbed fetch (a slow runner): no question, no Team asleep note (task #23115)
            const socket = protocols === undefined ? new RealWS(url) : new RealWS(url, protocols);
            if (!String(url).includes('/ws/coral')) return socket;
            const own = Object.getOwnPropertyDescriptor(socket, 'onmessage'); let handler = null;
            const deliver = event => { let data; try { data = JSON.parse(event.data); } catch { handler?.call(socket, event); return; }
                if (data && data.type === 'coral_update' && Array.isArray(data.sessions)) { data.sessions = [{ ...window.__row }]; event = new MessageEvent('message', { data: JSON.stringify(data) }); }
                handler?.call(socket, event); };
            Object.defineProperty(socket, 'onmessage', { configurable: true, get() { return handler; }, set(v) { handler = v; if (own?.set) own.set.call(socket, v ? deliver : null); } });
            if (!own?.set) socket.addEventListener('message', deliver);
            return socket; }
        WS.prototype = RealWS.prototype; for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) WS[k] = RealWS[k]; window.WebSocket = WS;
        return true; })()`; // installed at document start: the page's own reads (the live list, the goal page's Orchestrator check) already see the stub
    const load = async (url, w, h, mobile, theme, asleep) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        if (stubId) await Page.removeScriptToEvaluateOnNewDocument({ identifier: stubId });
        stubId = (await Page.addScriptToEvaluateOnNewDocument({ source: STUB(asleep) })).identifier;
        await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
    };
    let stubId = null;
    const submitGoal = async (title, at) => {
        await waitFor(`!!document.querySelector('#team-panel-goals .goals-new')`, at + 'the New goal button', 15000);
        await ev(`document.querySelector('#team-panel-goals .goals-new').click(); true`);
        await waitFor(`!!document.querySelector('.goals-dialog #goal-new-title')`, at + 'the form', 15000);
        await waitFor(`document.querySelector('.goals-dialog #goal-new-driver').value !== ''`, at + 'the drivers', 15000);
        await ev(`(() => { const t = document.querySelector('.goals-dialog #goal-new-title'); t.value = ${JSON.stringify(title)}; t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.goals-dialog form').requestSubmit(); return true; })()`);
    };
    const asked = `(() => { const m = document.getElementById('confirm-modal'); return !!m && m.style.display === 'flex' && !!m.closest('dialog.goals-dialog'); })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Orchestrator', job_title: 'Orchestrator', session_name: 'claude-' + SESSION })).status < 300);
        const goalCount = async () => (await api('GET', `/api/board/${B}/goals`)).body.goals?.length ?? (await api('GET', `/api/board/${B}/goals`)).body.length;
        let made = 0;
        for (const [w, h, mobile, theme] of [[1280, 800, false, 'dark'], [1280, 800, false, 'light'], [390, 844, true, 'dark'], [390, 844, true, 'light']]) {
            const at = `${w} ${theme}: `;
            // asleep, Wake: asked first (nothing created yet), the wake route runs once, then the goal is created
            await load(`/team/${B}/goals`, w, h, mobile, theme, true);
            await submitGoal('Goal for a sleeping team ' + at, at);
            await waitFor(asked, at + 'the question is shown over the New goal dialog', 15000);
            await shot(Page, `goal-wake-question-${w}-${theme}`);
            assert.equal(await ev('window.__created'), 0, at + 'no goal is created before the answer');
            const q = await ev(`(() => { const m = document.getElementById('confirm-modal'), r = e => e.getBoundingClientRect(), btns = [...m.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => b.textContent.trim()), top = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return { title: document.getElementById('confirm-modal-title').textContent, btns, over: !!top && !!top.closest('#confirm-modal'), yes: Math.round(r(document.getElementById('confirm-modal-yes')).height) }; })()`);
            assert.equal(q.title, `Wake ${B}’s Orchestrator?`, at + 'the question names the team'); assert.deepEqual(q.btns, ['Not now', 'Wake'], at + 'Wake / Not now'); assert.ok(q.over, at + 'the question is on top of the form, not under it'); assert.ok(!mobile || q.yes >= 44, at + 'a 44 px Wake on a phone: ' + q.yes);
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            await waitFor(`window.__created === 1 && !document.querySelector('.goals-dialog')`, at + 'the goal is created after Wake', 8000);
            assert.equal(await ev('window.__wakes'), 1, at + 'Wake used the wake route once');
            assert.equal(await ev(`document.getElementById('confirm-modal').closest('dialog')`), null, at + 'the shared dialog is back where it was'); made++;

            // asleep, Not now: the goal is created, no wake, and its page says Team asleep with a Wake button
            await load(`/team/${B}/goals`, w, h, mobile, theme, true);
            await submitGoal('Goal left asleep ' + at, at);
            await waitFor(asked, at + 'the question again', 15000);
            await ev(`document.getElementById('confirm-modal-yes').previousElementSibling.click(); true`);
            await waitFor(`window.__created === 1 && !document.querySelector('.goals-dialog')`, at + 'the goal is created on Not now', 8000);
            assert.equal(await ev('window.__wakes'), 0, at + 'Not now does not wake'); made++;
            const list = (await api('GET', `/api/board/${B}/goals`)).body, goals = Array.isArray(list) ? list : list.goals, mine = goals.find(g => g.title === ('Goal left asleep ' + at).trim()); assert.ok(mine, at + 'the goal exists: ' + JSON.stringify(list).slice(0, 400));
            await load(`/team/${B}/goals/${mine.id}`, w, h, mobile, theme, true);
            await waitFor(`!!document.querySelector('.goal-main')`, at + 'the goal page', 15000); await waitFor(`!!document.querySelector('.goal-asleep-note:not([hidden])')`, at + 'the goal page says the team is asleep: ' + await ev(`JSON.stringify({ n: !!document.querySelector('.goal-asleep-note'), h: document.querySelector('.goal-asleep-note')?.hidden, loc: location.pathname, rows: JSON.stringify((window.T?.state?.liveSessions || [])).length })`), 15000);
            const note = await ev(`(() => { const n = document.querySelector('.goal-asleep-note'), b = n.querySelector('button'), r = b.getBoundingClientRect(); return { text: n.textContent.trim(), btn: b.textContent, h: Math.round(r.height), inView: r.top >= 0 && r.bottom <= innerHeight }; })()`);
            assert.equal(note.text, 'Team asleep. Wake', at + 'the note'); assert.ok(note.inView, at + 'the note is on screen');
            await shot(Page, `goal-wake-page-note-${w}-${theme}`);
            await ev(`document.querySelector('.goal-asleep-note button').click(); true`);
            await waitFor(`window.__wakes === 1 && document.querySelector('.goal-asleep-note').hidden`, at + 'Wake on the goal page wakes and the note goes', 8000);

            // awake: never asked
            await load(`/team/${B}/goals`, w, h, mobile, theme, false);
            await submitGoal('Goal for an awake team ' + at, at);
            await waitFor(`window.__created === 1 && !document.querySelector('.goals-dialog')`, at + 'an awake team gets its goal at once', 8000);
            assert.equal(await ev(`document.getElementById('confirm-modal').style.display !== 'flex' && window.__wakes === 0`), true, at + 'nothing was asked'); made++;
            console.log(`PASS ${at}Wake, Not now, the page note, an awake team`);
        }
        assert.ok(made >= 12);
    } finally { await removeBoards(ev, [B]); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
