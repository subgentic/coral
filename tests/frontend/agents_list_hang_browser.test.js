// Task #26921 (UI Accessibility's SHOULD on #26872): a first agents list that neither arrives nor fails keeps "Getting Coral ready…" for ever (the fetch has no timeout). After 30 s the banner
// says "Still loading your agents." with a Reload button, in the same one polite live region with its progress cue. Here the page's GET /api/sessions/live never answers, and the banner's own
// 30 s timer (only that one: its callback names .agents-loading-notice) is cut to 600 ms. A list that comes in first leaves no such text when the timer fires.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { framesJs } = require('./helpers/wait');

const HANG = `(() => {
    const kind = sessionStorage.getItem('hang-kind') || 'hang';
    window.__qaSeed = [{ name: 'Lead', prefix: 'A', n: 2, sleeping: false, display_name: 'Lead' }];
    const st = window.setTimeout;
    window.setTimeout = (fn, ms, ...a) => typeof fn === 'function' && ms === 30000 && String(fn).includes('agents-loading-notice') ? st(() => { fn(); window.__hangFired = 1; }, 600) : st(fn, ms, ...a);
    window.__liveAsked = 0;
    const inner = window.fetch;
    window.fetch = (url, opts = {}) => {
        if (/^\\/api\\/sessions\\/live(\\?.*)?$/.test(String(url)) && (opts.method || 'GET').toUpperCase() === 'GET') {
            window.__liveAsked++;
            if (kind === 'hang') return new Promise(() => {});
        }
        return inner(url, opts);
    };
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const problems = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
        await Page.addScriptToEvaluateOnNewDocument({ source: HANG });
        const banner = `[...document.querySelectorAll('#live-sessions-list .agents-loading, #mobile-session-list .agents-loading')].find(e => e.getClientRects().length)`;
        for (const width of [1280, 390]) {
            const mobile = width === 390;
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const kind of ['hang', 'arrives']) {
                const tag = `${width}-${kind}`;
                await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired();
                await ev(`sessionStorage.setItem('hang-kind', '${kind}'); true`);
                await Page.navigate({ url: BASE + '/agents' }); await Page.loadEventFired();
                await waitFor('window.__liveAsked > 0', tag + ': the page asked for the agents list', 10000);
                await waitFor('window.__hangFired === 1', tag + ': the banner\'s 30 s timer (cut to 600 ms) ran', 10000);
                const seen = await ev(`(() => { const b = ${banner}, n = b && b.querySelector('[role="status"]'), btn = n && n.querySelector('button');
                    return { shown: !!b, text: b ? b.innerText.trim() : null, live: n ? n.getAttribute('aria-live') : null, regions: b ? b.querySelectorAll('[aria-live]').length : 0, cue: !!(b && b.querySelector('.startup-spinner')),
                        button: btn ? { text: btn.textContent.trim(), type: btn.type, w: Math.round(btn.getBoundingClientRect().width), h: Math.round(btn.getBoundingClientRect().height) } : null,
                        still: document.body.innerText.includes('Still loading your agents') }; })()`);
                console.log(tag, JSON.stringify(seen));
                if (kind === 'arrives') {
                    if (seen.shown || seen.still) problems.push(`${tag}: a list that came in must leave no loading banner when the timer fires: ${JSON.stringify(seen)}`);
                    continue;
                }
                if (!seen.shown) { problems.push(`${tag}: no loading banner while the list hangs`); continue; }
                if (seen.text !== 'Still loading your agents. Reload') problems.push(`${tag}: after the wait the banner says ${JSON.stringify(seen.text)}`);
                if (seen.live !== 'polite' || seen.regions !== 1) problems.push(`${tag}: still one polite live region (${seen.live}, ${seen.regions})`);
                if (!seen.cue) problems.push(`${tag}: the progress cue should stay while it is still loading`);
                if (!seen.button || seen.button.text !== 'Reload' || seen.button.type !== 'button') problems.push(`${tag}: no Reload button: ${JSON.stringify(seen.button)}`);
                else if (mobile && seen.button.h < 24) problems.push(`${tag}: the Reload button is ${seen.button.h} px tall (24 px minimum target)`);
                await ev(framesJs(3));
                await shot(`list-hang-${width}`);
                await ev(`window.__beforeReload = 1; (${banner}).querySelector('button').focus(); true`);
                await ev(`(${banner}).querySelector('button').click(); true`);
                await Page.loadEventFired();
                if (await ev(`window.__beforeReload === 1`)) problems.push(`${tag}: Reload did not reload the page`);
            }
        }
        await ev(`sessionStorage.removeItem('hang-kind'); true`);
        assert.deepEqual(problems, []);
        console.log('PASS agents_list_hang: a first list that never answers turns "Getting Coral ready…" into "Still loading your agents." with a Reload that reloads, at 1280 and 390; a list that comes in leaves no such text');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
