// Analytics > Operator interaction and Team communication with the page bar's Team at All teams (task #26177, the Operator's v2.1.43 photo): the tab is one team's, and it showed the team that sorts
// first by name, an empty one ("0 / No asks / Nothing in this period"), while the Operator steps into another team many times a day. Real reads on the isolated server, nothing stubbed: two boards,
// one named to sort first with nobody's posts in it, the other with the Operator's posts (the board's composer, from this page: the Operator's actions the Inbox vs chat read counts by team).
// Pinned: with All teams both tabs show the team the Operator stepped into, say why in their one-line note, and its numbers are not zero; choosing the empty team in the page bar still shows it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const stamp = Date.now().toString(36);
    const EMPTY = '0quiet-' + stamp, BUSY = 'zbusy-' + stamp; // EMPTY sorts before every board named with a letter
    const sid = n => 'd1b2c3d4-0000-4000-8000-' + (Date.now() + n).toString(16).padStart(12, '0').slice(-12);
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent || '').replace(/\\s+/g, ' ').trim()`);
    const shot = require('./helpers/browser_shot')(Page);
    const open = key => ev(`import((window.__coralStatic || '/static/') + 'analytics_views.js').then(m => { m.selectView(${JSON.stringify(key)}); return true; })`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        for (const [b, n] of [[EMPTY, 1], [BUSY, 2]]) assert.ok((await api('POST', `/api/board/${b}/subscribe`, { subscriber_id: 'Lead', job_title: 'Lead', session_name: 'claude-' + sid(n) })).status < 300, 'a board for ' + b);
        for (let i = 0; i < 3; i++) {
            const r = await api('POST', `/api/board/${BUSY}/messages`, { subscriber_id: 'Operator', content: `Operator note ${i + 1} for the lead` });
            assert.ok(r.status < 300, 'the Operator posts on ' + BUSY + ': ' + JSON.stringify(r));
        }
        const ivc = await api('GET', '/api/analytics/inbox-vs-chat?days=7');
        assert.ok((ivc.body.counts?.teams || []).some(t => t.team === BUSY && t.inbox + t.chat >= 3), 'the server counts the Operator\'s posts on the busy team: ' + JSON.stringify(ivc.body.counts?.teams));

        await ev(`localStorage.setItem('coral-analytics-period', JSON.stringify({ key: 'week' })); localStorage.removeItem('coral-activity-team'); true`);
        await ev(`window.switchNavTab('tokens'); true`);
        await waitFor(`document.querySelectorAll('#cost-nav-list .row-btn').length >= 4`, 'the list of views', 10000);
        await waitFor(`!!document.getElementById('cost-team')`, 'the page bar\'s Team', 10000);
        assert.equal(await ev(`document.getElementById('cost-team').value`), '', 'the page bar is at All teams');

        for (const [key, tile] of [['operator', /Operator board posts\s*([0-9]+)/], ['comm', null]]) {
            await open(key);
            await waitFor(`/is one team's/.test(document.querySelector('#cost-${key} .atab-team-note')?.textContent || '')`, key + ': the one-team note', 10000);
            await waitFor(`/stepped into most/.test(document.querySelector('#cost-${key} .atab-team-note')?.textContent || '')`, key + ': the touches read is in', 5000).catch(() => {}); // the tab draws at once and moves when the read names the team (task #26203); the checks below say what it settled on
            if (tile) await waitFor(`/Operator board posts\\s*[0-9]/.test(document.getElementById('cost-${key}').textContent.replace(/\\s+/g, ' '))`, key + ': its numbers', 10000);
            await shot('analytics-all-teams-' + key); // before the checks: the shot shows what the tab drew, also when a check fails
            const note = await text(`#cost-${key} .atab-team-note`);
            assert.ok(!note.includes(EMPTY), `${key}: All teams does not show the empty team that sorts first: ${note}`);
            assert.ok(note.includes(BUSY), `${key}: All teams shows the team the Operator stepped into: ${note}`);
            assert.match(note, /the team you stepped into most in this period/, `${key}: the note says why this team`);
            if (tile) {
                await waitFor(`/Operator board posts\\s*[1-9]/.test(document.getElementById('cost-${key}').textContent.replace(/\\s+/g, ' '))`, key + ': the busy team\'s numbers', 10000);
                assert.ok(Number(tile.exec(await text(`#cost-${key}`))[1]) >= 3, `${key}: the Operator's three posts are counted`);
            }
        }

        // A team chosen in the page bar is that team, even the empty one
        // (the bar lists teams with spend or Operator actions; a team with neither is added the way the page adds a saved one)
        await ev(`(() => { const s = document.getElementById('cost-team'); if (![...s.options].some(o => o.value === ${JSON.stringify(EMPTY)})) s.append(new Option(${JSON.stringify(EMPTY)}, ${JSON.stringify(EMPTY)})); s.value = ${JSON.stringify(EMPTY)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await open('operator');
        await waitFor(`/Operator board posts\\s*0/.test(document.getElementById('cost-operator').textContent.replace(/\\s+/g, ' ')) && !document.querySelector('#cost-operator .atab-team-note')`, 'the chosen empty team, with no All-teams note', 10000);
        console.log('PASS All teams shows the team the Operator stepped into, not the empty one that sorts first');
    } finally { await removeBoards(ev, [EMPTY, BUSY]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
