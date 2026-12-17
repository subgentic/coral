// Task #27392 (UI Accessibility's review of #27324): the Analytics page bar with two computers.
// 1. Tab walks the bar's controls in the order they are drawn, row by row, at 390 and 1280 (at 390 the DOM had Period first while Period draws on row 2).
// 2. Each control's focus ring is whole on the screen: nothing covers its top edge and no scrolling box clips it (at 390 the sticky header covered the Computer button's ring).
// 3. At 768, 860 and 1000 px and 100%, 150% and 175% text the bar's controls stay on the screen and do not overlap.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady, framesJs } = require('./helpers/wait');
const { press } = require('./helpers/keyboard_census');

// The bar's tab stops from a real Tab walk, each with its box and whether its ring is whole.
const STOPS = `(() => {
    const bar = document.querySelector('#cost-page .cost-header-actions');
    const SEL = 'button, a[href], input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])';
    const vis = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
    const before = [...document.querySelectorAll(SEL)].filter(e => vis(e) && !bar.contains(e) && (e.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING));
    before[before.length - 1].focus({ preventScroll: true });
    return before.length > 0;
})()`;
const HERE = `(() => {
    const bar = document.querySelector('#cost-page .cost-header-actions'), e = document.activeElement;
    if (!e || !bar.contains(e)) return null;
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    const ow = cs.outlineStyle !== 'none' ? parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset) : 0;
    const top = r.top - Math.max(ow, 0), cx = r.left + r.width / 2;
    const hit = document.elementFromPoint(cx, top + 0.5);
    let clip = '';
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (s.overflowY !== 'visible' || s.overflowX !== 'visible') { const b = p.getBoundingClientRect(); if (b.top > top + 0.5) clip = (p.id || p.className) + ' top ' + b.top.toFixed(1); } }
    const name = (e.getAttribute('aria-label') || e.id || e.textContent).trim().replace(/\\s+/g, ' ').slice(0, 24);
    return { name, top: Math.round(r.top), left: Math.round(r.left), ring: ow, covered: hit && !(hit === e || e.contains(hit) || hit.contains(e)) ? (hit.id || hit.className || hit.tagName) : '', clip };
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const { Input } = client;
    const issues = [];
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false });
        const open = async (width, text = '100%') => {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(async () => { document.documentElement.style.fontSize = '${text}'; window.views = await import((window.__coralStatic || '/static/') + 'analytics_views.js'); window.switchNavTab('tokens'); return true; })()`);
            await waitFor("document.querySelector('#cost-computer-pick .computer-bar-button') && document.querySelector('#cost-team + button')", 'both controls', 12000);
            await ev("views.selectView('overview'); true");
            await ev(framesJs(3));
        };
        for (const width of [390, 1280]) {
            await open(width);
            assert.ok(await ev(STOPS), width + ': a control before the page bar');
            const stops = [];
            for (let i = 0; i < 12; i++) {
                await press(Input, 'Tab');
                const s = await ev(HERE);
                if (!s) { if (stops.length) break; continue; }
                stops.push(s);
            }
            const order = stops.map(s => s.name), drawn = [...stops].sort((a, b) => (Math.abs(a.top - b.top) > 4 ? a.top - b.top : a.left - b.left)).map(s => s.name);
            if (stops.length < 3) issues.push(`${width}: Tab reached ${stops.length} of the bar's controls: ${order.join(', ')}`);
            if (JSON.stringify(order) !== JSON.stringify(drawn)) issues.push(`${width}: Tab goes ${order.join(' > ')}, drawn ${drawn.join(' > ')}`);
            for (const s of stops) if (s.covered || s.clip) issues.push(`${width}: the focus ring of ${s.name} is cut at its top (${s.covered ? 'under ' + s.covered : 'clipped by ' + s.clip})`);
            if (process.env.CORAL_SCREENSHOT_DIR) {
                await ev(`document.querySelector('#cost-computer-pick .computer-bar-button').focus(); true`);
                fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/analytics-header-${width}.png`, Buffer.from((await Page.captureScreenshot()).data, 'base64'));
            }
            console.log(`${width}: Tab ${order.join(' > ')}`);
        }
        for (const width of [768, 860, 1000]) for (const text of ['100%', '150%', '175%']) {
            await open(width, text);
            const m = await ev(`(() => {
                const bar = document.querySelector('#cost-page .cost-header-actions');
                const kids = [...bar.children].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none').map(e => ({ n: e.id || e.className.split(' ')[0] || e.tagName, r: e.getBoundingClientRect() }));
                const out = [];
                for (const k of kids) if (k.r.left < -0.5 || k.r.right > innerWidth + 0.5) out.push(k.n + ' off the screen (' + Math.round(k.r.left) + '-' + Math.round(k.r.right) + ')');
                for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) { const a = kids[i].r, b = kids[j].r; if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) out.push(kids[i].n + ' overlaps ' + kids[j].n); }
                return { out, w: Math.round(bar.getBoundingClientRect().width), sw: bar.scrollWidth, cw: bar.clientWidth };
            })()`);
            if (m.sw > m.cw + 1) m.out.push(`the bar scrolls (${m.sw} in ${m.cw})`);
            for (const o of m.out) issues.push(`${width} at ${text}: ${o}`);
            if (process.env.CORAL_SCREENSHOT_DIR && width === 768 && text === '175%') fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/analytics-header-768-175.png`, Buffer.from((await Page.captureScreenshot()).data, 'base64'));
            console.log(`${width} at ${text}: bar ${m.w} px${m.out.length ? ', ' + m.out.join('; ') : ''}`);
        }
        assert.deepEqual(issues, [], 'the Analytics page bar: Tab in drawn order, whole focus rings, no overflow at 768-1000 and large text');
        console.log('PASS analytics header: Tab follows the drawn order at 390 and 1280, focus rings whole, 768/860/1000 at 100/150/175% text fit');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
