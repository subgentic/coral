// Busy redraws share a page glossary request, including failures; a change invalidates it.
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
                if (p === '/api/glossaries') { const gone = !window.__reads.ready; window.__reads[gone ? 'gone' : 'team']++; return Promise.resolve(gone ? new Response('{"error":"not found"}', {status:404}) : Response.json({teams:{'rate-team':[{id:1,term:'slice',meaning:'One small part',scope:'team'}], 'rate-other':[{id:2,term:'slice',meaning:'Another team meaning',scope:'team'}]}})); }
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

        await ev(`window.__reads.ready=true;document.dispatchEvent(new Event('coral-glossary-changed'));true`);
        await busy('rate-team');
        await ev(`(async()=>{const r=document.createElement('article');r.id='rate-other';r.textContent='slice';document.body.append(r);await (await import(${S}+'glossary.js')).decorateGlossary(r,{server:'local',board:'rate-other'});r.querySelector('.glossary-word').focus();return true})()`);
        await waitFor(`document.querySelector('.glossary-card')?.textContent.includes('Another team meaning')`,'team meaning stays distinct');
        const team = await ev(`window.__reads.team`);
        console.log(`MEASURE with words: ${team} glossary request(s) in 6 s of 100 chat changes`);
        assert.equal(team, 1, 'with words the glossary is asked once in 6 s (at most once per 30 s)');
        await waitFor(`document.querySelectorAll('#rate-rate-team .glossary-word').length === 1`, 'the cached word is drawn (a word is marked at its first use only)', 4000);

        const h = await ev(`(() => { const lines = [...document.querySelectorAll('#rate-rate-team .rate-line')]; const plain = document.createElement('p'); plain.className = 'rate-line'; plain.textContent = 'Line x: another plain line of the busy chat.'; document.getElementById('rate-rate-team').append(plain);
            const hs = new Set(lines.map(l => Math.round(l.getBoundingClientRect().height))); if (!lines[0].querySelector('.glossary-word')) return { wrapped: ['first line not wrapped'], plain: 0 }; const p = Math.round(plain.getBoundingClientRect().height); plain.remove(); return { wrapped: [...hs], plain: p }; })()`);
        console.log(`MEASURE line height: wrapped ${JSON.stringify(h.wrapped)} px, plain ${h.plain} px`);
        assert.deepEqual(h.wrapped, [h.plain], 'a line with a glossary word is as tall as a plain one ' + JSON.stringify(h));
    } finally { await client.close(); }
    console.log('PASS glossary reads: once after a 404, once across teams with words, over 100 chat changes; line height unchanged');
})().catch(e => { console.error(e); process.exit(1); });
