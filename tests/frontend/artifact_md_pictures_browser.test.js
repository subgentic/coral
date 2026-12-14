// Task #26397 (section 2 of the artifacts-in-Markdown design, task #26390): a Markdown image of a Coral artifact that cannot be shown is a quiet placeholder (alt text and "Image not available",
// still a link), never the browser's broken-image icon; a readable artifact that is not a picture is a card with its name; at most 24 pictures per document (the rest are links, and never asked
// for); every picture is lazy and async; the artifact viewer's and an artifact item's Markdown read pictures from the computer the artifact is on. Checked at 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = n => String(n).padStart(2, '0').repeat(32).slice(0, 64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [], fetched = [];
    client.Network.requestWillBeSent(e => { fetched.push(new URL(e.request.url).pathname + new URL(e.request.url).search); });
    const check = (ok, why) => { if (!ok) problems.push(why); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        const MOD = `(window.__coralStatic || '/static/')`;
        await ev(`window.__host = document.createElement('div'); window.__host.id = 'md-host'; document.body.append(window.__host); true`);

        console.log('1. A picture that cannot be read: the placeholder, not a broken image; lazy and async');
        const A = hexOf(11);
        const first = await ev(`import(${MOD} + 'markdown.js').then(m => { window.__md = m; window.__host.innerHTML = m.renderMarkdownStrict('![the chart](coral://artifacts/${A})'); const i = window.__host.querySelector('img'); return i ? { lazy: i.loading, dec: i.decoding, src: i.getAttribute('src') } : null; })`);
        check(first && first.lazy === 'lazy' && first.dec === 'async', `the picture is lazy and async: ${JSON.stringify(first)}`);
        await waitFor(`!!window.__host.querySelector('.artifact-image-missing')`, 'the placeholder shows', 8000);
        const ph = await ev(`(() => { const a = window.__host.querySelector('.artifact-image-missing'); return { text: a.textContent, href: a.getAttribute('href'), img: !!window.__host.querySelector('img') }; })()`);
        check(/the chart/.test(ph.text) && /Image not available/.test(ph.text), `the placeholder names the alt text and says it is not available: ${ph.text}`);
        check(new URL(ph.href).pathname === `/api/artifacts/${A}`, `the placeholder is a link to the artifact: ${ph.href}`);
        check(!ph.img, 'no broken image is left');

        console.log('2. More than 24 pictures: the first 24 show, the rest are links and are never asked for');
        const md = Array.from({ length: 27 }, (_, i) => `![p${i + 1}](coral://artifacts/${hexOf(20 + i)})`).join('\n\n');
        fetched.length = 0;
        const srcs = await ev(`(() => { window.__host.innerHTML = window.__md.renderMarkdownStrict(${JSON.stringify(md)}); return [...window.__host.querySelectorAll('img')].map(i => i.getAttribute('src')); })()`);
        check(srcs.length === 27 && srcs.filter(s => s.startsWith('/api/artifacts/')).length === 24 && srcs.filter(s => s === 'data:,').length === 3, `24 pictures keep their address, 3 do not: ${JSON.stringify(srcs.map(s => s.slice(0, 20)))}`);
        await waitFor(`window.__host.querySelectorAll('.artifact-card-ref').length === 3`, 'the 3 pictures past the cap become links', 8000);
        const over = await ev(`[...window.__host.querySelectorAll('.artifact-card-ref')].map(a => a.textContent)`);
        check(over.join() === 'p25,p26,p27', `the links keep the alt text: ${over}`);
        await waitFor(`!window.__host.querySelector('img')`, 'every picture settled', 8000);
        for (const i of [24, 25, 26]) check(!fetched.some(p => p.includes(hexOf(20 + i))), `the picture past the cap (${i + 1}) is never asked for: ${fetched.filter(p => p.includes(hexOf(20 + i)))}`);

        console.log('3. A readable artifact that is not a picture is a card with its name');
        const P = hexOf(50);
        await ev(`(() => { const f = window.fetch; window.fetch = (u, o) => String(u && u.url || u).includes('${P}/meta') ? Promise.resolve(new Response(JSON.stringify({ name: 'plan.pdf', media_type: 'application/pdf' }), { status: 200, headers: { 'content-type': 'application/json' } })) : f(u, o); window.__host.innerHTML = window.__md.renderMarkdownStrict('![the plan](coral://artifacts/${P})'); return true; })()`);
        await waitFor(`!!window.__host.querySelector('.artifact-card-ref')`, 'the card shows', 8000);
        const card = await ev(`window.__host.querySelector('.artifact-card-ref').textContent`);
        check(/plan\.pdf/.test(card), `the card carries the artifact's name: ${card}`);

        console.log('4. The viewer and an artifact item read the picture from the computer the artifact is on');
        await ev(`import(${MOD} + 'state.js').then(m => { m.state.servers = [{ id: 'other-computer', label: 'Other computer' }]; return true; })`);
        const B = hexOf(60);
        const item = await ev(`import(${MOD} + 'artifact_item.js').then(m => { const h = document.createElement('div'); document.body.append(h); m.renderText(h, '![x](coral://artifacts/${B})', 'doc.md', 'other-computer'); const s = h.querySelector('img')?.getAttribute('src'); h.remove(); return s; })`);
        check(item && item.includes(`/api/remote/other-computer/api/artifacts/${B}`), `an artifact item on another computer reads the picture there: ${item}`);

        console.log('5. (Security, #26420) A picture an author marks data-artifact but whose source is not an artifact is left alone; a picture on another computer reads its /meta through that computer');
        const F = hexOf(70), R = hexOf(71);
        fetched.length = 0;
        await ev(`(() => { window.__host.innerHTML = '<img id="forged" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-artifact="${F}" alt="forged">'; return true; })()`);
        await ev(`import(${MOD} + 'artifact_image_fallback.js').then(f => f.fallback(window.__forged = document.getElementById('forged'))).then(() => true)`); // the lazy code runs to its end: nothing must happen
        const forged = await ev(`({ img: !!document.getElementById('forged'), link: !!window.__host.querySelector('a') })`);
        check(forged.img && !forged.link, `a forged data-artifact on a non-artifact picture is not replaced: ${JSON.stringify(forged)}`);
        check(!fetched.some(p => p.includes(F)), `no /meta read for a forged data-artifact: ${fetched.filter(p => p.includes(F))}`);
        await ev(`(() => { window.__host.innerHTML = window.__md.renderMarkdownStrict('![r](coral://artifacts/${R})', 'artifact', hex => '/api/remote/other-computer/api/artifacts/' + hex + '?v=2'); return true; })()`);
        await waitFor(`!window.__host.querySelector('img')`, 'the remote picture settled', 8000);
        check(fetched.some(p => p === `/api/remote/other-computer/api/artifacts/${R}/meta`), `the /meta read goes through the other computer's proxy: ${fetched.filter(p => p.includes(R))}`);
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'markdown artifact references:\n  ' + problems.join('\n  '));
    console.log('PASS Markdown artifact pictures: placeholder, card, cap of 24, lazy, and the other computer');
})().catch(e => { console.error(e); process.exit(1); });
