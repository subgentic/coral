// The Analytics view Resource queue (#13671, the Operator's ask): how much the queue is used and whether it improves coordination. The read is stubbed (GET /api/analytics/resource-queue, numbers only).
// Pinned: the view is in the sidebar; four KPIs (overlap before and since, slot-request posts, the wait for a machine); the before/after table with the days of each side; a bar a day for the overlap and
// the go-live day marked; the resource table (claims, busy, waits, hook and hand claims, refused, kicked, lease ran out); holds by agent and by command as text; a refused or missing read says one line; the
// queue off says so; nothing is drawn as zero that is not known; a phone does not scroll sideways. Task #24410 (the approved mock of task #24403) re-laid the view out: four tiles (overlap since with its
// change from before, slot posts, the wait, how long the queue has been live), the before/after table, the charts two by two, one number per table cell; the explaining lines moved behind info icons that open
// one modal, and are pinned there. Isolated dev server.
const assert = require('node:assert/strict');
const { coralReady } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const today = new Date().toISOString().slice(0, 10);
const dayAgo = back => new Date(Date.parse(today + 'T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);
const dayWords = day => `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+day.slice(5, 7) - 1]} ${+day.slice(8, 10)}`; // "Dec 3", as the page says a day
// seven days ending today; the queue went live on the day two days ago (so six days before it ends... five before, two since in whole days)
const BODY = () => ({
    days_asked: 7, generated_at: new Date().toISOString(), go_live: dayAgo(2) + 'T16:00:00Z', queue: true, history: true, dropped: 0,
    resources: [{ resource: 'mac-heavy', slots: 1, claims: 23, busy_pct: 61, wait_median_s: 120, wait_p90_s: 660, at_once_pct: 40, auto: 19, hand: 4, refused: 3, kicked: 1, expired: 0 }, { resource: 'mini', slots: 1, claims: 4, busy_pct: 12.5, wait_median_s: 0, wait_p90_s: 30, at_once_pct: 100, auto: 0, hand: 4, refused: 0, kicked: 0, expired: 1 }],
    by_agent: [{ agent: 'Frontend Dev', holds: 9, hours: 4.5 }, { agent: 'QA Engineer', holds: 7, hours: 2 }, { agent: 'Backend Dev', holds: 1, hours: 0.25 }],
    by_pattern: [{ pattern: 'go test ./...', holds: 12 }, { pattern: 'npm run test:cloud', holds: 5 }],
    by_hour: Array.from({ length: 24 }, (_, h) => ({ hour: h, by_resource: h >= 9 && h <= 17 ? { 'mac-heavy': 2, mini: h === 10 ? 1 : 0 } : {} })),
    per_day: Array.from({ length: 7 }, (_, i) => ({ day: dayAgo(6 - i), claims: i, by_resource: { 'mac-heavy': i, mini: i % 2 }, refused: 0, kicked: 0, expired: 0, overlap_mac_min: i < 4 ? 40 + i : 0, overlap_mini_min: i === 1 ? 10 : 0, slot_posts: i < 4 ? 12 - i : 2 })),
    before_after: { cut: dayAgo(2) + 'T16:00:00Z', before: { days: 4.67, overlap_min: 187, slot_posts: 56, overlap_min_per_day: 40, slot_posts_per_day: 12, wait_median_min: 14, wait_samples: 9, runs: 31 }, since: { days: 2, overlap_min: 10, slot_posts: 6, overlap_min_per_day: 5, slot_posts_per_day: 3, wait_median_min: 3, wait_samples: 11, runs: 12 } },
});

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const results = [];
    const run = async (name, fn) => { try { await fn(); results.push(true); console.log('PASS ' + name); } catch (e) { results.push(false); console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    const text = sel => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent.replace(/\\s+/g, ' ').trim() || ''`);
    const refresh = () => ev(`document.getElementById('cost-time-range').dispatchEvent(new Event('change', { bubbles: true })); true`); // the page bar's Period reads the tab again (task #24395)
    const set = body => ev(`window.__rq.body = ${JSON.stringify(body)}; true`);
    // the four tiles as [label, value, the line under it] (task #24410)
    const tiles = () => ev(`[...document.querySelectorAll('#cost-resource-queue .atab-kpi')].map(t => [t.querySelector('.atab-kpi-k').textContent.trim(), t.querySelector('.atab-kpi-v').textContent.trim(), (t.querySelector('.an-tile-d') || {}).textContent || ''])`);
    const card = title => `[...document.querySelectorAll('#cost-resource-queue .atab-card')].find(c => c.querySelector('h3').textContent.trim() === ${JSON.stringify(title)})`;
    // opens the info modal of a card's title, returns its body's text, and shuts it (task #24410)
    const info = async title => { await ev(`${card(title)}.querySelector('h3 .ainfo-btn').click(); true`); await waitFor(`!!document.querySelector('.ainfo-modal')`, 'the info modal of ' + title, 4000);
        const t = await text('.ainfo-modal .ainfo-body'); await ev(`document.querySelector('.ainfo-modal .ainfo-x').click(); true`); await waitFor(`!document.querySelector('.ainfo-modal')`, 'the modal shut', 4000); return t; };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { window.__reqs = []; window.__rq = { status: 200, body: ${JSON.stringify(BODY())} };
            const R = window.fetch.bind(window);
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin), p = url.pathname;
                const ok = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } }));
                if (p === '/api/analytics/resource-queue') { window.__reqs.push(p + url.search); return window.__rq.status === 200 ? ok(window.__rq.body) : ok({ error: 'no' }, window.__rq.status); }
                return R(u, o); };
            return true; })()`);
        await ev(`localStorage.setItem('coral-analytics-period', JSON.stringify({ key: 'week' })); true`); // Last 7 days in the page bar (task #24395: the tab has no Period of its own)
        await ev(`window.switchNavTab('tokens'); true`);
        await waitFor(`document.querySelectorAll('#cost-nav-list .row-btn').length >= 5`, 'the list of views', 10000);
        const open = () => ev(`[...document.querySelectorAll('#cost-nav-list .row-btn')].find(b => /Resource queue/.test(b.textContent)).click(); true`);

        await run('the view is in the sidebar after Inbox vs chat, with its question', async () => {
            const names = await ev(`[...document.querySelectorAll('#cost-nav-list .row-btn')].map(b => b.textContent.trim())`);
            assert.equal(names.indexOf('Resource queue'), names.indexOf('Inbox vs chat') + 1, JSON.stringify(names));
        });
        await open();
        await waitFor(`document.querySelectorAll('#cost-resource-queue .atab-kpi').length === 4 && document.querySelectorAll('#cost-resource-queue svg .atab-bar').length > 0`, 'the view drawn', 10000);

        await run('the request asks for the period and the four KPIs say overlap before and since, slot posts and the wait', async () => {
            assert.ok((await ev(`window.__reqs`)).some(r => /days=7/.test(r)), 'asked for 7 days');
            // the approved mock's tiles (task #24410): the since figure with its change from before, arrow first; the wait with its before; how long the queue has been live
            assert.deepEqual(await tiles(), [['Overlapping heavy runs', '5 min a day', '\u25bc 87% from 40 min a day'], ['Slot-request posts', '3 a day', '\u25bc 75% from 12 a day'], ['Median wait for a slot', '3 min', 'before: about 14 min'], ['Queue live for', '2 days', `since ${dayWords(dayAgo(2))}, 4:00 PM UTC`]]);
            assert.equal(await ev(`document.querySelectorAll('#cost-resource-queue .atab-kpi-d.an-good').length`), 2, 'lower is shown as good');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#cost-resource-queue .atab-kpi .ainfo-btn')].map(b => b.dataset.info)`), ['Heavy runs overlapping', 'Slot-request posts', 'Before and after the queue'], 'the three measures explain themselves behind an icon');
        });
        await run('the four KPI cards and the panels sit inside the view at 1280 and at 390', async () => {
            const inside = () => ev(`(() => { const host = document.getElementById('cost-resource-queue').getBoundingClientRect(); const bad = [...document.querySelectorAll('#cost-resource-queue .atab-kpi, #cost-resource-queue .atab-card')].filter(e => { const r = e.getBoundingClientRect(); return r.right > host.right + 1 || r.left < host.left - 1; }).map(e => e.className + ' ' + Math.round(e.getBoundingClientRect().right) + '>' + Math.round(host.right)); return bad; })()`);
            assert.deepEqual(await inside(), [], 'at 1280');
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await refresh();
            await waitFor(`document.querySelectorAll('#cost-resource-queue .atab-kpi').length === 4`, 'the view on a phone', 10000);
            assert.deepEqual(await inside(), [], 'at 390');
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await refresh();
            await waitFor(`document.querySelectorAll('#cost-resource-queue .atab-kpi').length === 4`, 'back at 1280', 10000);
        });
        await run('the before/after table gives each side its days and its numbers, and says the before is an estimate', async () => {
            const t = await text('#cost-resource-queue .atab-card:has(table), #cost-resource-queue .atab-card');
            const all = await text('#cost-resource-queue');
            assert.match(all, /Before \(4\.67 days\)/); assert.match(all, /Since \(2 days\)/);
            assert.match(all, /Heavy runs overlapping on one computer\s*40 min a day\s*5 min a day/, all.slice(0, 600));
            assert.match(all, /Median wait for a slot\s*about 14 min\s*3 min/);
            assert.ok(!/they are estimates/.test(all), 'the estimate sentence is not a line on the page (task #24410)');
            assert.match(await info('Before and after the queue'), /HEAVY RUN START and END posts and from posts asking for a slot, so they are estimates/, 'it is behind the card\'s icon');
            assert.equal(await ev(`[...document.querySelectorAll('#cost-resource-queue .atab-card')].find(c => /Before and after/.test(c.querySelector('h3').textContent)).querySelector('th, [role=columnheader]').textContent.trim()`), 'Measure', 'the first column is named');
            assert.equal(await ev(`document.querySelectorAll('#cost-resource-queue .atab-say[role=status]').length`), 0, 'the explanations are not live regions');
            assert.match(all, new RegExp('since ' + dayWords(dayAgo(2)) + ', 4:00 PM UTC'), 'the go-live time comes from the read (the Queue live for tile, task #24410)');
            assert.ok(t.length > 0);
        });
        await run('a bar a day for the overlap, the go-live day marked, in words as well as bars', async () => {
            const bars = await ev(`new Set([...document.querySelectorAll('#cost-resource-queue .atab-card')].find(c => /Heavy runs overlapping/.test(c.querySelector('h3').textContent)).querySelectorAll('svg .atab-bar')).size`);
            assert.ok(bars >= 1, 'bars drawn');
            const svgText = await ev(`[...document.querySelectorAll('#cost-resource-queue svg text')].map(t => t.textContent).join(' ')`);
            assert.match(svgText, /queue live/, 'the go-live day is named on the axis');
        });
        await run('claims over time: per day and by hour of the day, by resource', async () => {
            const cards = await ev(`[...document.querySelectorAll('#cost-resource-queue .atab-card')].map(c => c.querySelector('h3').textContent.trim())`);
            assert.ok(cards.includes('Claims per day'), JSON.stringify(cards)); assert.ok(cards.includes('Claims by hour of the day'), JSON.stringify(cards));
            // the old subtitles are behind the titles' icons (task #24410)
            assert.match(await info('Claims per day'), /Slots granted a day, by resource/); assert.match(await info('Claims by hour of the day'), /in each hour \(UTC\), summed over the period/);
            const side = await ev(`(() => { const a = ${card('Claims per day')}.getBoundingClientRect(), b = ${card('Claims by hour of the day')}.getBoundingClientRect(); return Math.abs(a.top - b.top) < 2 && a.right <= b.left; })()`);
            assert.ok(side, 'at 1280 the two claims charts share a row, as the mock draws them');
            const bars = await ev(`(() => { const card = t => [...document.querySelectorAll('#cost-resource-queue .atab-card')].find(c => c.querySelector('h3').textContent.startsWith(t)); return { day: new Set([...card('Claims per day').querySelectorAll('svg .atab-bar')].map(b => b.getAttribute('x'))).size, hour: new Set([...card('Claims by hour').querySelectorAll('svg .atab-bar')].map(b => b.getAttribute('x'))).size, legend: [...card('Claims per day').querySelectorAll('.atab-legend li')].map(l => l.textContent) }; })()`);
            assert.ok(bars.day >= 6, 'a bar for each day with a claim: ' + JSON.stringify(bars)); assert.ok(bars.hour >= 9, 'a bar for each hour with a claim: ' + JSON.stringify(bars));
            assert.deepEqual(bars.legend, ['mac-heavy', 'mini'], 'each resource is named');
        });
        await run('the resource table, the holds by agent and by command', async () => {
            const all = await text('#cost-resource-queue');
            // one number per cell (task #24410, the mock's rule 8): the waits, at once, hook and hand, refused, kicked and lease ran out are each a column
            const t = await ev(`(() => { const c = ${card('Use of each resource')}; return { rows: [...c.querySelectorAll('tbody tr')].map(r => [...r.children].map(td => td.textContent.trim())), heads: [...c.querySelectorAll('th, [role=columnheader]')].filter(h => h.getClientRects().length).map(h => h.textContent.replace(/[\\u2195\\u2191\\u2193]/g, '').trim()), hidden: /\\d+ columns? hidden/.test(c.textContent), hint: !!c.querySelector('.atab-hint:not([hidden])') }; })()`);
            assert.deepEqual(t.heads, ['Resource', 'Claims', 'Busy', 'Median wait', 'Slowest 1 in 10', 'At once', 'By hook', 'By hand', 'Refused', 'Kicked', 'Lease ran out'], 'every column shown at 1280: ' + JSON.stringify(t));
            assert.equal(t.hidden, false, 'the resource table hides no column at 1280 (the singular "1 column hidden" too)');
            assert.equal(t.hint, false, 'and nothing to scroll sideways at 1280, as the mock draws it');
            assert.deepEqual(t.rows, [['mac-heavy', '23', '61%', '2 min', '11 min', '40%', '19', '4', '3', '1', '0'], ['mini', '4', '12.5%', '0 s', '30 s', '100%', '0', '4', '0', '0', '1']]);
            assert.match(all, /Frontend Dev\s*9 holds · 4\.5 h/); assert.match(all, /go test \.\/\.\.\.\s*12 holds/);
            assert.ok(!/never the command itself/.test(all), 'the pattern note is not a line on the page (task #24410)');
            assert.match(await info('Holds by command'), /never the command itself/, 'it is behind the card\'s icon');
            assert.match(await info('Use of each resource'), /share of the time a slot was held/, 'what Busy means is behind the table\'s icon');
        });
        await run('before the queue went live there is no since to compare, said plainly', async () => {
            const b = BODY(); b.before_after.since = { days: 0, overlap_min_per_day: 0, slot_posts_per_day: 0, wait_median_min: -1, wait_samples: 0, runs: 0 };
            await set(b); await refresh();
            await waitFor(`/Not yet/.test(document.getElementById('cost-resource-queue').textContent)`, 'Not yet', 8000);
            const k = await tiles();
            assert.deepEqual(k[0], ['Overlapping heavy runs', 'Not yet', 'before: 40 min a day'], JSON.stringify(k)); assert.ok(!/[\u25b2\u25bc]/.test(JSON.stringify(k)), 'no change is claimed with nothing since');
            await set(BODY()); await refresh();
            await waitFor(`/5 min a day/.test(document.getElementById('cost-resource-queue').textContent)`, 'back', 8000);
        });
        await run('a side shorter than a day shows its totals so far, never a rate or a change', async () => {
            const b = BODY(); b.before_after.since = { days: 0.02, overlap_min: 7, slot_posts: 1, overlap_min_per_day: 350, slot_posts_per_day: 50, wait_median_min: 2, wait_samples: 3, runs: 1 };
            await set(b); await refresh();
            await waitFor(`/7 min so far/.test(document.getElementById('cost-resource-queue').textContent)`, 'so far', 8000);
            const all = await text('#cost-resource-queue');
            assert.ok(!/350/.test(all) && !/50 posts a day/.test(all), 'no extrapolated rate: ' + all.slice(0, 400));
            assert.match(all, /1 post so far/); assert.ok(!/1 posts/.test(all), 'singular for one'); assert.ok(!/% less than before|% more than before/.test(all), 'no change is claimed from minutes of data');
            // a side under a day says "so far" in its value, and the Queue live for tile gives its length (task #24410: the "totals only" note left the tiles)
            const k = await tiles();
            assert.deepEqual(k.slice(0, 2).map(x => x.slice(0, 2)), [['Overlapping heavy runs', '7 min so far'], ['Slot-request posts', '1 post so far']], JSON.stringify(k));
            assert.match(k[3][1], /^\d+ min$/, 'live for minutes, not days: ' + JSON.stringify(k));
            await set(BODY()); await refresh();
            await waitFor(`/5 min a day/.test(document.getElementById('cost-resource-queue').textContent)`, 'back', 8000);
        });
        await run('a refused or missing read says one line, and the queue off or unrecorded says so', async () => {
            for (const code of [403, 404]) {
                await ev(`window.__rq.status = ${code}; true`); await refresh();
                await waitFor(`/for the person at this computer only/.test(document.getElementById('cost-resource-queue').textContent)`, `the refusal line for ${code}`, 8000);
            }
            await ev(`window.__rq.status = 200; true`);
            const off = BODY(); off.queue = false; off.history = false; off.resources = [];
            await set(off); await refresh();
            await waitFor(`/resource queue is off on this computer/.test(document.getElementById('cost-resource-queue').textContent)`, 'queue off', 8000);
            const kOff = await tiles();
            assert.deepEqual(kOff[2].slice(0, 2), ['Median wait for a slot', 'Unavailable'], JSON.stringify(kOff)); assert.ok(!/No samples|no samples/.test(kOff[2].join(' ')), 'unavailable is not "no samples"');
            assert.match(await text('#cost-resource-queue'), /Median wait for a slot\s*about 14 min\s*Unavailable/, 'the table row says unavailable, not 0 or no samples');
            const nohist = BODY(); nohist.history = false;
            await set(nohist); await refresh();
            await waitFor(`/could not be opened on this computer/.test(document.getElementById('cost-resource-queue').textContent)`, 'no history', 8000);
            assert.match(await text('#cost-resource-queue'), /Median wait for a slot\s*about 14 min\s*Unavailable/, 'no record: unavailable');
            await set(BODY()); await refresh();
            await waitFor(`document.querySelectorAll('#cost-resource-queue .atab-kpi').length === 4 && /Holds by agent/.test(document.getElementById('cost-resource-queue').textContent)`, 'back', 8000);
        });
        await run('a phone does not scroll sideways, and the numbers are still all there as text', async () => {
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await refresh();
            await waitFor(`document.querySelectorAll('#cost-resource-queue .atab-kpi').length === 4`, 'the view on a phone', 10000);
            assert.ok(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), 'no sideways scroll of the page');
            const all = await text('#cost-resource-queue');
            for (const w of ['40 min a day', '5 min a day', 'mac-heavy', 'Frontend Dev', 'Holds by command']) assert.ok(all.includes(w), w);
            if (process.env.RQ_SHOTS) for (const [w, h, mob] of [[1280, 1000, false], [390, 844, true]]) for (const theme of ['light', 'dark']) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: mob ? 3600 : 2600, deviceScaleFactor: 1, mobile: mob }); // tall: the view scrolls inside its own box, so the shot shows all of it
                await refresh(); if (mob) await open();
                await waitFor(`document.querySelectorAll('#cost-resource-queue .atab-kpi').length === 4`, 'drawn', 10000);
                await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); window.scrollTo(0, 0); true`);
                await new Promise(r => setTimeout(r, 700)); // sleep-ok: the repaint
                const clip = await ev(`(() => { const r = document.getElementById('cost-resource-queue').getBoundingClientRect(); return { x: 0, y: Math.max(0, r.top - 8), width: innerWidth, height: Math.min(r.height + 16, innerHeight - Math.max(0, r.top - 8)), scale: 1 }; })()`);
                require('node:fs').writeFileSync(`${process.env.RQ_SHOTS}-${w}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip })).data, 'base64'));
            }
        });
    } finally { await ev(`localStorage.removeItem('coral-analytics-period'); true`).catch(() => {}); await client.close(); } // the page's Period is kept in this browser: leave none for the next suite
    if (results.some(r => !r)) process.exitCode = 1; else console.log('PASS resource queue analytics: the view, the before/after, the bars, the tables, the off states, a phone');
})().catch(e => { console.error(e); process.exitCode = 1; });
