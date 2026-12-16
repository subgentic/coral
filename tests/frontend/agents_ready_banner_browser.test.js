// Task #26872 (the Operator: "when we load coral, lets put a getting coral ready banner while we load things in. It takes 15 seconds or so before my agents show up in the agents tab, which is confusing,
// we don't indicate its doing anything"): from the first draw until the first agents list is in, the Agents list (the sidebar at 1280, the Agents page at 390) shows a "Getting Coral ready…" banner
// with a quiet progress cue, in one polite live region. The first list answer is held for 2.5 s here: the banner shows the whole time, "No live sessions" and the welcome cards never flash, and
// the banner goes when the list comes in (rows with agents; the empty state with none).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { framesJs } = require('./helpers/wait');

const HOLD_MS = 2500;
// After the harness's mock (PRELOAD): the page's GET /api/sessions/live waits until __releaseLive(), and what the list showed meanwhile is recorded from document start (parser inserts included).
const HOLD = `(() => {
    const kind = sessionStorage.getItem('ready-banner-kind') || 'agents';
    if (kind === 'agents') window.__qaSeed = [{ name: 'Lead', prefix: 'A', n: 2, sleeping: false, board_project: 'Harbor', display_name: 'Lead' }, { name: 'Solo', prefix: 'S', n: 2, sleeping: false, display_name: 'Solo' }];
    let release; const gate = new Promise(r => { release = r; });
    window.__liveHeld = 0; window.__released = false;
    window.__releaseLive = () => { window.__released = true; release(); };
    const inner = window.fetch;
    window.fetch = (url, opts = {}) => {
        if (/^\\/api\\/sessions\\/live(\\?.*)?$/.test(String(url)) && (opts.method || 'GET').toUpperCase() === 'GET' && !window.__released) { window.__liveHeld++; return gate.then(() => inner(url, opts)); }
        return inner(url, opts);
    };
    window.__flash = []; window.__bannerSeen = 0; window.__t0 = performance.now();
    const look = () => {
        const list = document.getElementById('live-sessions-list') || document.getElementById('mobile-session-list');
        if (!list) return;
        if (list.querySelector('.agents-loading')) window.__bannerSeen++;
        if (window.__released) return;
        for (const li of list.querySelectorAll('.empty-state, .empty-welcome, .session-group-item')) window.__flash.push((li.className + ': ' + li.textContent.trim()).slice(0, 80));
    };
    new MutationObserver(look).observe(document, { childList: true, subtree: true });
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const problems = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
        await Page.addScriptToEvaluateOnNewDocument({ source: HOLD });
        for (const width of [1280, 390]) {
            const mobile = width === 390;
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const kind of ['agents', 'none']) {
                const tag = `${width}-${kind}`;
                await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired();
                await ev(`sessionStorage.setItem('ready-banner-kind', '${kind}'); true`);
                await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired();
                console.log(tag, 'loaded');
                await waitFor('window.__liveHeld > 0', tag + ': the page asked for the agents list', 10000);
                const banner = `[...document.querySelectorAll('#live-sessions-list .agents-loading, #mobile-session-list .agents-loading')].find(e => e.getClientRects().length)`;
                const read = () => ev(`(() => { const b = ${banner}, n = b && b.querySelector('[role="status"]'); const r = b && b.getBoundingClientRect();
                    return { shown: !!b, text: b ? b.innerText.trim() : null, live: n ? n.getAttribute('aria-live') : null, regions: b ? b.querySelectorAll('[aria-live]').length : 0,
                        cue: !!(b && b.querySelector('.startup-spinner')), w: r ? Math.round(r.width) : 0, span: n ? (() => { const l = b.parentElement.getBoundingClientRect(), m = n.getBoundingClientRect(), cs = e => { const c = getComputedStyle(e); return [e.tagName, e.className, c.display, c.width, c.marginLeft, c.paddingLeft, c.paddingRight, c.justifyContent, c.alignItems].join(' '); }; return { list: [Math.round(l.left), Math.round(l.right)], notice: [Math.round(m.left), Math.round(m.right)], styles: [cs(b.parentElement), cs(b), cs(n)] }; })() : null, flash: window.__flash.slice(0, 3) }; })()`);
                await ev(`new Promise(r => setTimeout(r, ${HOLD_MS}))`);
                const held = await read();
                console.log(tag, 'held', JSON.stringify(held));
                if (!held.shown) problems.push(`${tag}: no "Getting Coral ready" banner in the Agents list while the first list is loading`);
                else {
                    if (!/^Getting Coral ready…$/.test(held.text)) problems.push(`${tag}: the banner says ${JSON.stringify(held.text)}`);
                    if (held.live !== 'polite' || held.regions !== 1) problems.push(`${tag}: the banner should be one polite live region (${held.live}, ${held.regions})`);
                    if (!held.cue) problems.push(`${tag}: the banner has no progress cue`);
                    if (held.span.notice[0] - held.span.list[0] > 16 || held.span.list[1] - held.span.notice[1] > 16) problems.push(`${tag}: the banner should span the list (within 16 px of each edge, the phone's gutter): ${JSON.stringify(held.span)}`);
                }
                if (held.flash.length) problems.push(`${tag}: the list showed something else before the agents list came in: ${JSON.stringify(held.flash)}`);
                if (kind === 'agents') for (const theme of ['dark', 'light']) {
                    await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`); await ev(framesJs(3));
                    await shot(`ready-banner-${width}-${theme}`);
                }
                await ev(`document.documentElement.setAttribute('data-theme', 'dark'); window.__releaseLive(); true`);
                if (kind === 'agents') await waitFor(`!!document.querySelector('#live-sessions-list .session-group-item, #mobile-session-list .session-group-item')`, tag + ': the agents are listed once the list is in', 10000);
                else await waitFor(`!!document.querySelector(':is(#live-sessions-list, #mobile-session-list) :is(.empty-state, .empty-welcome)')`, tag + ': the empty state once an empty list is in', 10000);
                await ev(framesJs(3));
                const after = await read();
                if (after.shown || await ev(`!!document.querySelector('.agents-loading')`)) problems.push(`${tag}: the banner stayed after the list came in`);
                if (kind === 'agents') for (const theme of ['dark', 'light']) {
                    await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`); await ev(framesJs(3));
                    await shot(`ready-banner-${width}-${theme}-loaded`);
                }
                await ev(`document.documentElement.setAttribute('data-theme', 'dark'); true`);
            }
        }
        await ev(`sessionStorage.removeItem('ready-banner-kind'); true`);
        // Task #27162: a phone was blank until app.js arrived (seconds through a Hub). With app.js never arriving, the page still says what it is doing.
        const boot = `(() => { const n = [...document.querySelectorAll('.agents-loading-notice')].filter(e => e.getClientRects().length); return { shown: n.length, text: n[0]?.innerText.trim() || null, cue: !!n[0]?.querySelector('.startup-spinner') }; })()`;
        await client.Network.enable();
        await client.Network.setCacheDisabled({ cacheDisabled: true });
        await client.Network.setBlockedURLs({ urls: ['*/app.js', '*/app.js?*'] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        const before = await ev(boot);
        console.log('390-no-app', JSON.stringify(before));
        await shot('ready-banner-390-before-app');
        if (before.shown !== 1 || before.text !== 'Getting Coral ready…' || !before.cue) problems.push(`390: before app.js runs the phone should show one "Getting Coral ready…" notice: ${JSON.stringify(before)}`);
        await client.Network.setBlockedURLs({ urls: [] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
        await waitFor(`!!document.getElementById('mobile-session-list') && !document.querySelector('.phone-boot-notice')`, '390: the list takes over from the first notice');
        assert.deepEqual(problems, []);
        console.log('PASS agents_ready_banner: "Getting Coral ready…" shows in the Agents list until the first list is in, at 1280 and 390, with no empty-state flash; it goes with agents and with none');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
