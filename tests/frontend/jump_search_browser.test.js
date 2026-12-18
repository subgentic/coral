// Task #26571: Cmd/Ctrl+K finds goals, tasks, files and messages of every team (GET /api/jump-search, stubbed here), grouped under headings, each row with its human name, the team's name (never a raw id), state and age;
// the chat rows have no raw id; Up/Down skip the headings and Enter opens the row in place; at 390 px each row is a 44 px target. 1280 and 390 (200% text), isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const key = (k, code, modifiers = 0) => Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, modifiers }).then(() => Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, modifiers }));
    const shoot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
    const STUB = `(() => { const R = window.fetch; window.__opened = []; window.__urls = [];
        const json = o => Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o) => { const url = new URL(String(u && u.url || u), location.origin);
            if (url.pathname === '/api/jump-search') { window.__urls.push(url.search); return json({ q: 'zebra', groups: {
                goals: [{ kind: 'goal', id: '7', board: 'b-p3cgx1', team: 'Alpha Crew', title: 'Zebra goal', state: 'active', at: new Date(Date.now() - 864e5).toISOString() }],
                tasks: [{ kind: 'task', id: '31', board: 'b-p3cgx1', team: 'Alpha Crew', title: 'Zebra task', state: 'completed', at: new Date(Date.now() - 36e5).toISOString() }],
                artifacts: [{ kind: 'artifact', id: 'abc123', board: 'b-q9', team: 'Beta Crew', title: 'zebra notes.md', state: 'text/markdown', at: new Date(Date.now() - 6e5).toISOString() }],
                messages: [{ kind: 'message', id: '99', board: 'b-q9', team: 'Beta Crew', title: 'the zebra answer you asked for', state: 'Lead', at: new Date(Date.now() - 3e5).toISOString() }] } }); }
            if (url.pathname === '/api/sessions/history' && url.searchParams.get('q')) return json({ sessions: [{ session_id: 'board:b-p3cgx1abc', title: '', last_timestamp: new Date().toISOString() }] });
            return R(u, o); };
        window.openTeamPage = (team, o) => { window.__opened.push(team + ' ' + JSON.stringify(o)); return Promise.resolve(); };
        window.selectHistorySession = id => { window.__opened.push('chat:' + id); return Promise.resolve(); };
        return true; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const MOD = 2; // Ctrl: a headless Chrome on a Mac still reads Ctrl+K here (the shortcut accepts either)
        for (const [w, mobile, fs] of [[1280, false, 16], [390, true, 32]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`document.documentElement.style.fontSize = '${fs}px'; ${STUB}`);
            await ev(`document.activeElement && document.activeElement.blur(); import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => m.openJumpTo('jump')); true`);
            await waitFor(`!!document.getElementById('jump-modal') && getComputedStyle(document.getElementById('jump-modal')).display !== 'none' && document.activeElement.id === 'jump-input'`, `${w}: the box`, 8000);
            await Input.insertText({ text: 'zebra' });
            await waitFor(`document.querySelectorAll('#jump-list [role=option]').length >= 5`, `${w}: the rows`, 8000);
            // asking again for the same words (the open goals arriving late, a repeated input event) never blanks the list on screen: every redraw has rows
            await ev(`(() => { const l = document.getElementById('jump-list'), o = l.replaceChildren.bind(l); window.__draws = []; l.replaceChildren = (...n) => { window.__draws.push(n.length); return o(...n); }; document.getElementById('jump-input').dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`window.__draws.length >= 1`, `${w}: the list is drawn again for the same words`, 4000);
            await waitFor(`document.querySelectorAll('#jump-list [role=option]').length >= 5`, `${w}: the rows are back`, 4000);
            assert.ok(await ev(`window.__draws.every(n => n > 0)`), `${w}: a second read of the same words never blanks the list: ${JSON.stringify(await ev('window.__draws'))}`);
            const heads = await ev(`[...document.querySelectorAll('#jump-list .jump-group')].map(h => h.textContent)`);
            assert.deepEqual(heads, ['Goals', 'Tasks', 'Files', 'Messages', 'Chats'], `${w}: one heading per kind, in order`);
            const rows = await ev(`[...document.querySelectorAll('#jump-list [role=option]')].map(o => o.textContent)`);
            assert.ok(rows.every(t => !/\bb-[a-z0-9]{4,}/.test(t)), `${w}: no raw board id in a row: ${JSON.stringify(rows)}`);
            assert.ok(rows.some(t => /Zebra goal.*Alpha Crew.*active/.test(t)), `${w}: a goal row has its team and state: ${JSON.stringify(rows)}`);
            assert.ok(rows.some(t => /Untitled chat/.test(t)), `${w}: a chat without a title is "Untitled chat": ${JSON.stringify(rows)}`);
            assert.equal(await ev(`document.querySelectorAll('#jump-list [role=option]').length`), 5, `${w}: five rows (4 kinds + the chat)`);
            assert.equal(await ev(`document.querySelectorAll('#jump-list .jump-group[role=presentation]').length`), 5, `${w}: the headings are presentation, not options`);
            if (mobile) assert.ok(await ev(`[...document.querySelectorAll('#jump-list [role=option]')].every(o => o.getBoundingClientRect().height >= 43.5)`), `${w}: each row is a 44 px target`);
            await shoot(`jump-${w}-dark`);
            await ev(`document.documentElement.setAttribute('data-theme', 'light'); true`);
            await waitFor(`(() => { const t = document.querySelector('#jump-list .jump-title'); if (!t) return false; const c = getComputedStyle(t).color.match(/\\d+/g).map(Number); return c[0] + c[1] + c[2] < 300; })()`, `${w}: the light theme's text colour has settled (the rows fade over 0.15 s)`, 4000);
            await shoot(`jump-${w}-light`); await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
            // the scope tabs (GoLand's Search Everywhere): All, Goals, Tasks, Files, Messages, Agents & teams; Tab and Shift+Tab cycle them and the words stay
            assert.deepEqual(await ev(`[...document.querySelectorAll('#jump-tabs [role=tab]')].filter(b => !b.hidden).map(b => b.textContent)`), ['All', 'Goals', 'Tasks', 'Files', 'Messages', 'Agents & teams'], `${w}: the tabs`);
            assert.equal(await ev(`document.querySelector('#jump-tabs [aria-selected=true]').textContent`), 'All', `${w}: All is on`);
            if (mobile) {
                assert.ok(await ev(`[...document.querySelectorAll('#jump-tabs [role=tab]')].filter(b => !b.hidden).every(b => b.getBoundingClientRect().height >= 43.5)`), `${w}: each tab is a 44 px target`);
                assert.ok(await ev(`(() => { const t = document.getElementById('jump-tabs'), tops = new Set([...t.children].filter(b => !b.hidden).map(b => Math.round(b.getBoundingClientRect().top))); return tops.size >= 2 && t.scrollWidth <= t.clientWidth + 1; })()`), `${w}: all scopes fit without sideways scrolling`);
            }
            await key('Tab', 'Tab');
            await waitFor(`document.querySelector('#jump-tabs [aria-selected=true]').textContent === 'Goals' && document.querySelectorAll('#jump-list [role=option]').length === 2 && /See all goals in Alpha Crew/.test(document.getElementById('jump-list').textContent)`, `${w}: Tab opens the Goals scope (the goal and "See all goals in Alpha Crew")`, 6000);
            assert.equal(await ev(`document.getElementById('jump-input').value`), 'zebra', `${w}: the words stay when the scope changes`);
            assert.equal(await ev(`document.activeElement.id`), 'jump-input', `${w}: the focus stays in the box`);
            assert.ok(await ev(`/See all goals in Alpha Crew/.test(document.getElementById('jump-list').textContent)`), `${w}: a way to its page`);
            assert.match(await ev(`window.__urls.slice(-1)[0]`), /kind=goals/, `${w}: the scope asks the server for its kind alone`);
            await shoot(`jump-${w}-goals`);
            await key('Tab', 'Tab', 8); // Shift+Tab (modifier 8) back to All
            await waitFor(`document.querySelector('#jump-tabs [aria-selected=true]').textContent === 'All' && document.querySelectorAll('#jump-list [role=option]').length === 5`, `${w}: Shift+Tab is back at All`, 6000);
            // keyboard: Down skips the headings; Enter on the third row (the file) opens its team's Files tab
            await key('ArrowDown', 'ArrowDown'); await key('ArrowDown', 'ArrowDown');
            assert.equal(await ev(`document.getElementById('jump-input').getAttribute('aria-activedescendant')`), 'jump-opt-2', `${w}: Down moves one row at a time across the headings`);
            await key('Enter', 'Enter');
            await waitFor(`window.__opened.length === 1`, `${w}: Enter opens the row`, 4000);
            assert.match(await ev(`window.__opened[0]`), /^b-q9 \{"tab":"artifacts"/, `${w}: the file opens on its team's Files tab`);
            console.log(`   ${w}: ok`);
        }
        console.log('PASS Jump to finds goals, tasks, files and messages');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
