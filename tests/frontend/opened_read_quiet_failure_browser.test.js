// Task #26642: opening a review file marks it read. A timeout, a cut connection or a Hub that does not open
// the route is no red toast (the sentence stays in the live region, the write is tried again later); a refusal
// with Coral's own reason keeps the toast.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'quietread-' + Date.now().toString(36);
    const hexes = ['a', 'b', 'c', 'd'].map(c => c.repeat(64));
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(()=>{
            const original = window.fetch; window.__puts = []; window.__mode = {}; // hex -> 'timeout' | '504' | '403' | 'ok'
            window.fetch = (input, options) => {
                const u = new URL(String(input), location.href);
                if (u.pathname.endsWith('/api/team-artifacts') && u.searchParams.get('digest')) {
                    const hex = u.searchParams.get('digest');
                    return Promise.resolve(Response.json({ artifacts: [{ id: hex, digest: hex, uri: 'coral://artifacts/' + hex, board_id: ${JSON.stringify(B)}, team: 'T', name: 'f.txt', available: true, tags: ['for review'] }], has_more: false, total: 1 }));
                }
                if (/\\/artifacts\\/[0-9a-f]{64}\\/tags$/.test(u.pathname) && options && options.method === 'PUT') {
                    const hex = u.pathname.split('/').at(-2), mode = window.__mode[hex];
                    window.__puts.push({ hex, mode });
                    if (mode === 'timeout') return Promise.reject(new DOMException('signal timed out', 'TimeoutError'));
                    if (mode === '504') return Promise.resolve(new Response('', { status: 504 }));
                    if (mode === '403') return Promise.resolve(Response.json({ error: 'This file is not a review file.' }, { status: 403 }));
                    return Promise.resolve(Response.json({ tags: JSON.parse(options.body).tags }));
                }
                return original(input, options);
            };
            return true;
        })()`);
        const open = (hex, extra = '') => ev(`import((window.__coralStatic||'/static/')+'inbox_reviews.js').then(M=>{window.__say=window.__say||[];return M.markOpenedReadVisibly(${JSON.stringify(hex)},t=>window.__say.push(t),${JSON.stringify(B)});}).then(()=>true)`);
        const toasts = () => ev(`Array.from(document.querySelectorAll('.toast')).filter(t=>/Could not mark the file read/.test(t.textContent)).length`);
        // 1. a timeout: no toast, the sentence is in the live region, and the next open of any file tries it again
        await ev(`window.__mode[${JSON.stringify(hexes[0])}]='timeout';true`);
        await open(hexes[0]); await ev(framesJs(3));
        assert.equal(await toasts(), 0, 'a timeout is no red toast');
        assert.match(await ev(`window.__say.join('|')`), /Could not mark the file read: signal timed out/, 'the live-region sentence is still said');
        await ev(`window.__mode[${JSON.stringify(hexes[0])}]='ok';true`);
        await open(hexes[1]); // another file is opened: the first read is tried again
        await waitFor(`window.__puts.filter(p=>p.hex===${JSON.stringify(hexes[0])}&&p.mode==='ok').length===1`, 'the timed-out read is retried once and goes through', 8000);
        assert.equal(await toasts(), 0, 'still no toast');
        // 2. a Hub that does not open the route (504): no toast
        await ev(`window.__mode[${JSON.stringify(hexes[2])}]='504';true`);
        await open(hexes[2]); await ev(framesJs(3));
        assert.equal(await toasts(), 0, 'a 504 from the Hub is no red toast');
        // 3. a refusal with Coral's own reason keeps the toast
        await ev(`window.__mode[${JSON.stringify(hexes[3])}]='403';true`);
        await open(hexes[3]);
        await waitFor(`Array.from(document.querySelectorAll('.toast')).some(t=>/Could not mark the file read: This file is not a review file/.test(t.textContent))`, 'a refusal with a reason is a toast', 8000);
        console.log('PASS opened_read_quiet_failure');
    } finally { try { await client.close(); } catch (_) {} }
})().catch(e => { console.error(e); process.exit(1); });
