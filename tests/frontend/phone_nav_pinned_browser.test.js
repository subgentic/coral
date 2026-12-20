// The phone's bottom bar and + New stay on the visible screen (task #26255, the Operator on an iPhone: "scrolling up to the top pushes the bottom row down": the nav cut in half below the edge, the + clipped at the right).
// iOS rubber-bands the page at its top (the visual viewport's offsetTop goes negative) and keeps a taller layout viewport under its toolbar; a fixed bar follows the layout viewport. The visual viewport is emulated
// (height, offsetTop, offsetLeft, width and its scroll/resize events) at 390 x 844 and 360 x 780, on the Agents page and the Inbox; the bar's bottom must be the visible screen's bottom and the + inside it. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const FAKE_VV = `(() => { try { delete Navigator.prototype.virtualKeyboard; } catch (e) {} const t = new EventTarget(); let H = null, W = null; const vv = { get height() { return H == null ? innerHeight : H; }, set height(v) { H = v; }, get width() { return W == null ? innerWidth : W; }, set width(v) { W = v; }, scale: 1, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, addEventListener: (...a) => t.addEventListener(...a), removeEventListener: (...a) => t.removeEventListener(...a), dispatchEvent: e => t.dispatchEvent(e) };
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
    window.__vv = (o) => { Object.assign(vv, o); t.dispatchEvent(new Event('scroll')); t.dispatchEvent(new Event('resize')); }; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE });
    const problems = [];
    const check = (label, cond, detail) => { if (!cond) problems.push(`${label}${detail !== undefined ? ': ' + detail : ''}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: FAKE_VV });
        for (const [w, h] of [[390, 844], [360, 780]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`for (const n of ['Ada', 'Bo', 'Cy']) window.__m.add(n, 'A', 2, { sleeping: false, session_id: n + '-id', board_project: 'team-a' }); true`);
            await waitFor(`(window.__qaState.liveSessions || []).length >= 3`, 'the agents', 10000);
            await ev(`(async () => { const s = await import((window.__coralStatic || '/static/') + 'state.js'), r = await import((window.__coralStatic || '/static/') + 'render.js'); r.renderLiveSessions(s.state.liveSessions); return true; })()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await waitFor(`getComputedStyle(document.getElementById('phone-nav')).display !== 'none' && getComputedStyle(window.__phoneCreate()).display !== 'none'`, 'the bar and the + New button', 10000);
            const geo = () => ev(`(() => { const v = window.visualViewport, r = e => { const b = e.getBoundingClientRect(); return { t: Math.round(b.top), b: Math.round(b.bottom), l: Math.round(b.left), r: Math.round(b.right) }; }; return { vis: { t: Math.round(v.offsetTop), b: Math.round(v.offsetTop + v.height), l: Math.round(v.offsetLeft), r: Math.round(v.offsetLeft + v.width) }, cls: document.body.className, disp: getComputedStyle(document.getElementById('phone-nav')).display, nav: r(document.getElementById('phone-nav')), fab: (f => f && getComputedStyle(f).display !== 'none' ? r(f) : null)(document.getElementById('phone-fab')) }; })()`);
            const cases = [
                ['at rest', {}],
                ['the page bounced down 40 px at its top', { offsetTop: -40 }],
                ['the toolbar leaves 80 px less visible', { height: h - 80, offsetTop: 0 }],
                ['bounced and the right edge 24 px out', { offsetTop: -40, offsetLeft: -24, width: w - 24 + 0 }],
            ];
            for (const page of ['Agents', 'Inbox']) {
                if (page === 'Inbox') { await ev(`document.querySelector('#phone-nav .phone-nav-slot[data-phone-nav="nav-inbox"]').click(); true`); await waitFor(`document.querySelector('#phone-nav .phone-nav-slot[data-phone-nav="nav-inbox"]').classList.contains('active')`, 'the Inbox', 10000); }
                for (const [name, vv] of cases) {
                    await ev(`window.__vv(${JSON.stringify({ height: h, width: w, offsetTop: 0, offsetLeft: 0, ...vv })}); true`);
                    await waitFor(`(() => { const v = window.visualViewport, n = document.getElementById('phone-nav').getBoundingClientRect(); return Math.abs(n.bottom - (v.offsetTop + v.height)) <= 1.5; })()`, `${w}x${h} ${page}, ${name}: the bar settles at the visible bottom`, 3000).catch(() => {});
                    const g = await geo(), at = `${w}x${h} ${page}, ${name}: `;
                    check(at + 'the bar\'s bottom is the visible screen\'s bottom', Math.abs(g.nav.b - g.vis.b) <= 1.5, JSON.stringify(g));
                    // the floating + exists only where phone_teams.css leaves it (the Agents home has its + in the header now, #26295); it is checked when drawn
                    if (page === 'Agents' && g.fab) check(at + 'the + New button is inside the visible screen', g.fab.l >= g.vis.l - 1 && g.fab.r <= g.vis.r + 1 && g.fab.b <= g.vis.b + 1 && g.fab.t >= g.vis.t, JSON.stringify(g));
                }
            }
            await ev(`window.__vv({ height: ${h}, width: ${w}, offsetTop: 0, offsetLeft: 0 }); true`);
        }
    } finally { await client.close(); }
    if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
    console.log('phone_nav_pinned_browser: ok');
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
