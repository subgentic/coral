// A versioned file opened from Needs you for review (task #28627, the Operator's phone shot): the header's name, For review, the v3 chip, "2 earlier versions", the message icon, File | Changes, ⋯ and ×
// must not lie on top of one another. The review opens as a document review (av-draft-document), which the phone two-row rules of task #26218 did not reach. 360, 390 and 430 px with touch, dark and light;
// 768 and 1280 too: every shown control in the header and the version row keeps its own box, inside the screen, and a phone keeps 44 px targets for the message icon, ⋯ and ×.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    const fails = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const cases = [[390, 844, 'dark'], [390, 844, 'light'], [390, 664, 'dark'], [360, 640, 'dark'], [430, 932, 'dark'], [768, 1024, 'dark'], [1280, 800, 'dark']]; // 664 and 640: Safari with its bars showing
        const LONG = ['# Tool relay POC: results', '', ...Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\nWorth building into Coral, for Claude Code, as an option for each team. Nothing in the checks reached the host, and the sign-in worked (${i + 1}).\n`)].join('\n');
        for (const [w, h, theme] of cases) {
            const phone = w <= 768, tag = `${w}x${h} ${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: phone }); await Emulation.setTouchEmulationEnabled({ enabled: phone });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
            await ev(STUB);
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/team-artifacts/.test(url)) return Promise.resolve(new Response(JSON.stringify(window.__reviewFixturePage(u, location.origin, { 'team-a': [{ id: '${H3}', name: 'poc-results.md', available: true, tags: ['for review'], produced_by: 'Writer A', media_type: 'text/markdown', size: 12000, version: 3, earlier_versions: 2, created_at: new Date().toISOString() }] })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (new RegExp('/api/artifacts/${H3}(\\\\?v=\\\\d+)?$').test(url)) return Promise.resolve(new Response(${JSON.stringify(LONG)}, { status: 200, headers: { 'Content-Type': 'text/markdown' } })); // the Operator's file is long: the document must not squeeze the header
                if (/\\/api\\/board\\/team-a\\/artifacts\\?tag=(approved|reviewed)/.test(url)) return Promise.resolve(new Response(JSON.stringify({ artifacts: [], has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                return orig(u, o); }; return true; })()`);
            // as Needs you opens it (inbox_sidebar reviewViewerOptions): the newest version, a review with its earlier versions
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { openLatest: true, review: { earlier: [], earlier_versions: 2, version: 3 }, filename: 'poc-results.md', mediaType: 'text/markdown', board: 'team-a', from: 'Writer A · team-a', server: 'local' })).then(() => true)`);
            await waitFor(`(() => { const d = document.querySelector('.artifact-viewer'); return !!d && d.hasAttribute('data-document-review') && d.classList.contains('vc-on') && !d.classList.contains('av-holding') && !!document.querySelector('.vc-switch') && !!document.querySelector('.artifact-review-approve:not([hidden])'); })()`, `${tag}: the viewer shows the review with its versions`, 12000);
            let last = '', same = 0;
            for (let i = 0; i < 60 && same < 3; i++) { await ev(framesJs(1)); const now = await ev(`JSON.stringify([...document.querySelectorAll('.artifact-viewer-header *, .vc-toolbar *')].map(e => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width)]; }))`); same = now === last ? same + 1 : 0; last = now; }
            await ev(`document.querySelectorAll('.toast, .toast-container, #toast-container').forEach(e => e.remove()); true`);
            const g = await ev(`(() => { const d = document.querySelector('.artifact-viewer-content') || document.querySelector('.artifact-viewer');
                const shown = e => { if (!e || !e.getClientRects().length) return false; const cs = getComputedStyle(e), b = e.getBoundingClientRect(); return cs.visibility !== 'hidden' && cs.opacity !== '0' && b.width > 1 && b.height > 1; };
                const named = { title: '.artifact-viewer-title', state: '.artifact-viewer-header .artifact-review-state', status: '.vc-status', chip: '.vc-chipface', picker: '.vc-main .vc-field', earlier: '.artifact-review-earlier', comments: '.ac-toggle', file: '.vc-switch .btn:first-child', changes: '.vc-switch .btn:last-child', more: '.artifact-viewer-more', close: '.artifact-viewer-close', share: '.artifact-viewer-header .artifact-share-button', fullscreen: '.artifact-viewer-fullscreen' };
                const out = {};
                for (const [k, s] of Object.entries(named)) { const all = [...d.querySelectorAll(s)].filter(shown); if (!all.length) continue; const e = all[0], b = e.getBoundingClientRect(); out[k] = { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), text: (e.textContent || '').trim().slice(0, 40), clip: e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis' }; }
                return { boxes: out, vw: innerWidth }; })()`);
            await shot(`review-phone-header-${w}x${h}-${theme}`);
            const b = g.boxes, keys = Object.keys(b);
            for (const must of ['title', 'comments', 'more', 'close', 'file', 'changes']) if (!b[must]) fails.push(`${tag}: ${must} is not shown: ${JSON.stringify(keys)}`);
            if (!(b.state || b.status)) fails.push(`${tag}: For review is not shown`);
            if (!(b.chip || b.picker)) fails.push(`${tag}: the version picker is not shown`);
            const over = (p, q) => Math.min(p.r, q.r) - Math.max(p.l, q.l) > 1 && Math.min(p.b, q.b) - Math.max(p.t, q.t) > 1;
            for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
                const [x, y] = [keys[i], keys[j]];
                if ((x === 'chip' && y === 'picker') || (x === 'picker' && y === 'chip')) continue; // the picker is laid over its chip on a phone, on purpose
                if (over(b[x], b[y])) fails.push(`${tag}: ${x} ${JSON.stringify(b[x])} overlaps ${y} ${JSON.stringify(b[y])}`);
            }
            for (const k of keys) if (b[k].l < 0 || b[k].r > g.vw + 1) fails.push(`${tag}: ${k} leaves the screen: ${JSON.stringify(b[k])}`);
            if (phone && w < 768) for (const k of ['comments', 'more', 'close']) if (b[k] && (b[k].r - b[k].l < 44 || b[k].b - b[k].t < 44)) fails.push(`${tag}: ${k} is smaller than a 44 px target: ${JSON.stringify(b[k])}`);
            await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
        }
    } finally { await client.close(); }
    assert.deepEqual(fails, [], 'header controls overlap:\n' + fails.join('\n'));
    console.log('artifact_review_phone_header_overlap_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
