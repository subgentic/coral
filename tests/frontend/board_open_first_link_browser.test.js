// Task #23654 (coral-hub, msg #301532): an open Board row hides its message's first paragraph when more follow, because the row title already shows that text (mock v4). The title is plain text, so a
// first paragraph holding a link (an artifact named in an 'edit, version N' post) left the link unreachable. A first paragraph with a link stays in the open row, visible and focusable; a plain first
// paragraph is still hidden. 1280 and 390, dark. Real board over the API.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

const HEX = 'ab'.repeat(32);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const B = 'b1l-' + Date.now().toString(36);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const post = async content => { const r = await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Frontend Dev', content }); assert.equal(r.status, 200, JSON.stringify(r)); return r.body.id || (r.body.message && r.body.message.id); };
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Frontend Dev', job_title: 'Frontend Dev', session_name: 'fd-s' })).status, 200);
        const linked = await post(`Mock edit, version 3: coral://artifacts/${HEX}\n\nThe header spacing now matches the approved mock.`);
        const plain = await post('The plain first paragraph is the row title.\n\nAnd this second paragraph is the rest of the message.');
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await ev(`(() => { try { localStorage.setItem('coral.board.view', 'table'); } catch {} return true; })()`);
            await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await Page.loadEventFired(); await install(); await coralReady();
            const row = id => `document.querySelector('#mb-messages > .mb-message[data-message-id="${id}"]')`;
            await waitFor(`!!${row(linked)} && !!${row(plain)}`, at + 'the two rows', 15000);
            for (const id of [linked, plain]) await ev(`(() => { const r = ${row(id)}; if (!r.classList.contains('mb-open')) r.querySelector(':scope > .mb-row-toggle').click(); return true; })()`);
            await waitFor(`${row(linked)}.classList.contains('mb-open') && ${row(plain)}.classList.contains('mb-open')`, at + 'both rows open', 5000);
            await settle(200);
            const r = await ev(`(() => { const first = id => { const p = document.querySelector('#mb-messages > .mb-message[data-message-id="' + id + '"] > .mb-message-body > p'); return p && { shown: p.getClientRects().length > 0, text: p.textContent }; };
                const a = document.querySelector('#mb-messages > .mb-message[data-message-id="${linked}"] > .mb-message-body > p:first-child a[href]'); let focused = false; if (a) { a.focus(); focused = document.activeElement === a; }
                return { linked: first(${linked}), plain: first(${plain}), link: a && { shown: a.getClientRects().length > 0, w: Math.round(a.getBoundingClientRect().width), focused } }; })()`);
            console.log(at + JSON.stringify(r));
            check(r.link && r.link.shown && r.link.w > 0, `${at}the artifact link in the first paragraph is on screen in the open row: ${JSON.stringify(r.link)}`);
            check(r.link && r.link.focused, `${at}the artifact link takes focus: ${JSON.stringify(r.link)}`);
            check(r.linked && r.linked.shown, `${at}a first paragraph with a link is not hidden: ${JSON.stringify(r.linked)}`);
            check(r.plain && !r.plain.shown, `${at}a plain first paragraph is still hidden, the row title says it (mock v4): ${JSON.stringify(r.plain)}`);
        }
        assert.deepEqual(problems, [], 'Open row first paragraph:\n  ' + problems.join('\n  '));
        console.log('PASS an open row keeps a first paragraph with a link, visible and focusable; a plain first paragraph stays hidden, at 1280 and 390');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
