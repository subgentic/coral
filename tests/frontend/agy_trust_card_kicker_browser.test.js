// Antigravity's folder-trust prompt keeps one heading (task #28052, agy beta walk #28041 finding 3): the Lead's card flipped "Needs your input" -> "Permission needed" -> back while the
// prompt sat on the screen, as the server's waiting flag came and went. A trust or approval dialog read from the screen is a permission whether or not the flag is set yet, as Needs you files it.
// The prompt is the walk's ("Do you trust the contents of this project?"), as the server sends it (TestParseAgentScreen_PermissionKind_28052); a stand-in chat reply carries it. 1280 px. Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const TRUST = { question: 'Do you trust the contents of this project?', kind: 'approval', options: [ // kind: as the server marks it (markPermissionKind)
    { n: 1, label: 'Yes, I trust this folder', selected: true, action: 'select' }, { n: 2, label: 'No, exit', action: 'select' }] };
const PICK = { question: 'Which file should I open first?', options: [{ n: 1, label: 'index.html', selected: true, action: 'select' }, { n: 2, label: 'app.js', action: 'select' }] };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => {
            const inner = window.__innerFetch || (window.__innerFetch = window.fetch);
            window.__screen = ${JSON.stringify(TRUST)};
            window.fetch = (url, opts = {}) => {
                const u = String(url);
                if (/\\/api\\/sessions\\/live\\/agy-lead[^/?]*\\/chat\\?/.test(u)) { window.__chats = (window.__chats || 0) + 1; } if (/\\/api\\/sessions\\/live\\/agy-lead[^/?]*\\/chat\\?/.test(u)) return inner(url, opts).then(async r => { const d = await r.clone().json().catch(() => null); if (!d) return r;
                    d.prompt_options = window.__screen; d.pending = null; return new Response(JSON.stringify(d), { status: r.status, headers: { 'content-type': 'application/json' } }); });
                return inner(url, opts);
            };
            const entry = window.__m.entry.bind(window.__m); window.__m.entry = a => ({ ...entry(a), ...(a.extra || {}) }); // the row's waiting flag, as the live list reports it
            return true; })()`);
        await ev(`window.__m.add('agy-lead', 'A', 0, { sleeping: false, agent_type: 'agy', display_name: 'Lead' }); true`);
        await ev(`window.selectLiveSession('agy-lead', 'agy', 'agy-lead-id', 'local'); true`);
        const card = `((document.querySelector('#live-history-messages .chat-needs-input') || {}).textContent || '')`;
        const kicker = `(() => { const c = document.querySelector('#live-history-messages .chat-needs-input'); if (!c) return ''; const k = c.querySelector('.cni-kicker, [class*=kicker]'); return (k || c).textContent.replace(/\\s+/g, ' ').trim(); })()`;
        const flag = on => ev(`window.__feed('agy-lead-id', { extra: ${on} ? { waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Permission needed', waiting_since: new Date().toISOString() } : { waiting_for_input: false, waiting_kind: null, waiting_summary: null, waiting_since: null } }); // a diff merges: the cleared flag is sent as false true`); // the row's waiting flag, as the server's diff brings it
        const polls = async what => { const n = await ev('window.__chats'); await waitFor(`window.__chats >= ${n + 2}`, 'two chat polls ' + what, 15000); }; // the card is drawn again from the chat reply
        const seen = [];
        for (const [step, on] of [['before the waiting flag', false], ['with the waiting flag', true], ['after the flag cleared, prompt still on screen', false]]) {
            await flag(on);
            await waitFor(`/Do you trust the contents of this project/.test(${card}) && window.__qaState.liveSessions.some(s => s.session_id === 'agy-lead-id' && !!s.waiting_for_input === ${on})`, 'the trust card ' + step, 10000);
            await polls(step);
            await waitFor(`/^(Permission needed|Needs your input)/.test(${kicker})`, 'the card heading ' + step, 6000);
            seen.push([step, (await ev(kicker)).match(/^(Permission needed|Needs your input)/)[1]]);
        }
        assert.deepEqual(seen.map(s => s[1]), ['Permission needed', 'Permission needed', 'Permission needed'], 'the trust card keeps one heading, Permission needed, as Needs you files it: ' + JSON.stringify(seen));
        // an agent's own numbered question read from the screen is not a permission: it stays "Needs your input" (no flag), the narrow rule only takes trust and approval dialogs
        await flag(false); await ev(`window.__screen = ${JSON.stringify(PICK)}; true`); await polls('for the plain question');
        await waitFor(`/Which file should I open first/.test(${card})`, 'the plain question card', 10000);
        assert.match(await ev(kicker), /^Needs your input/, 'a plain on-screen question keeps its own heading');
        console.log('PASS agy trust card keeps Permission needed through the waiting flag');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
