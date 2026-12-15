// Task #26638 (coral-hub: a board's glossary was read about 95 times a minute through the Hub, each a 404): a chat whose lines change all the time reads the glossary at most
// once per 30 s while it has words, and not again for 10 minutes after a 404. A chat-like element is bound with the real decorateGlossary, then a line is added every
// 60 ms for 6 s (100 changes, each redraws it 40 ms later), with the glossary answering a 404 and then answering words. The page counts the glossary requests; the
// words are wrapped without changing a line's height. Before the fix: every change after a 404 asked again (about 100 requests in 6 s).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const S = "(window.__coralStatic||'/static/')";

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(() => { const inner = window.fetch; window.__reads = { gone: 0, team: 0 };
            window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname;
                if (p === '/api/board/rate-gone/glossary') { window.__reads.gone++; return Promise.resolve(new Response('{"error":"not found"}', { status: 404, headers: { 'Content-Type': 'application/json' } })); }
                if (p === '/api/board/rate-team/glossary') { window.__reads.team++; return Promise.resolve(window.__reads.team === 1 ? new Response(JSON.stringify({ words: [{ id: 1, term: 'slice', meaning: 'One small part', scope: 'team' }] }), { headers: { 'Content-Type': 'application/json', ETag: '"v1"' } }) : new Response(null, { status: 304 })); }
                return inner(u, o); };
            return true; })()`);
        const busy = board => ev(`(async () => { const root = document.createElement('div'); root.id = 'rate-' + ${JSON.stringify(board)}; root.style.cssText = 'position:fixed;left:20px;top:80px;width:600px;font:14px/20px sans-serif;background:var(--bg-primary)'; root.innerHTML = '<p class="rate-line">The first slice is ready.</p>'; document.body.append(root);
            const m = await import(${S} + 'glossary.js'); await m.decorateGlossary(root, { server: 'local', board: ${JSON.stringify(board)} });
            for (let i = 0; i < 100; i++) { await new Promise(r => setTimeout(r, 60)); const p = document.createElement('p'); p.className = 'rate-line'; p.textContent = 'Line ' + i + ': another slice of the busy chat.'; root.append(p); }
            await new Promise(r => setTimeout(r, 80)); return true; })()`);

        await busy('rate-gone');
        const gone = await ev(`window.__reads.gone`);
        console.log(`MEASURE after a 404: ${gone} glossary request(s) in 6 s of 100 chat changes`);
        assert.equal(gone, 1, 'after a 404 the glossary is asked once, not on every chat change');

        await busy('rate-team');
        const team = await ev(`window.__reads.team`);
        console.log(`MEASURE with words: ${team} glossary request(s) in 6 s of 100 chat changes`);
        assert.equal(team, 1, 'with words the glossary is asked once in 6 s (at most once per 30 s)');
        await waitFor(`document.querySelectorAll('#rate-rate-team .glossary-word').length === 1`, 'the cached word is drawn (a word is marked at its first use only)', 4000);

        const h = await ev(`(() => { const lines = [...document.querySelectorAll('#rate-rate-team .rate-line')]; const plain = document.createElement('p'); plain.className = 'rate-line'; plain.textContent = 'Line x: another plain line of the busy chat.'; document.getElementById('rate-rate-team').append(plain);
            const hs = new Set(lines.map(l => Math.round(l.getBoundingClientRect().height))); if (!lines[0].querySelector('.glossary-word')) return { wrapped: ['first line not wrapped'], plain: 0 }; const p = Math.round(plain.getBoundingClientRect().height); plain.remove(); return { wrapped: [...hs], plain: p }; })()`);
        console.log(`MEASURE line height: wrapped ${JSON.stringify(h.wrapped)} px, plain ${h.plain} px`);
        assert.deepEqual(h.wrapped, [h.plain], 'a line with a glossary word is as tall as a plain one ' + JSON.stringify(h));
    } finally { await client.close(); }
    console.log('PASS glossary reads: once after a 404, once per 30 s with words, over 100 chat changes; line height unchanged');
})().catch(e => { console.error(e); process.exit(1); });
