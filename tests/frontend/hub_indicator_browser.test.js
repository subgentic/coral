// The Coral Hub indicator in the header (#3544), with a mocked /api/cloud/status: each state
// shows its look and says it (tooltip and accessible name: the state, the hub's host, the time;
// never a token, code or id); it's hidden when this Coral isn't enrolled, and when the status
// can't be read (it then stops polling); the connecting pulse stops under prefers-reduced-motion;
// a click opens the hub in a new tab when connected and the Connect to Coral Hub screen when not (#4566); it fits at phone width.
// HUB_SHOTS=<dir> also saves a screenshot of each state, light and dark, for the operator.
'use strict';

const CDP = require('chrome-remote-interface');
const fs = require('node:fs');
const path = require('node:path');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

const results = [];
const check = (label, ok, detail) => { results.push(!!ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };

const SECRET_ID = 'srv_9f2e7c_secret';
const SECRET_CODE = 'WXYZ-1234';
const base = { configured: true, hub_url: 'https://app.coralhub.dev', server_id: SECRET_ID, user_code: SECRET_CODE, label: 'Work Mac', max_mode: 'interact' };
const STATES = {
    connected: { ...base, state: 'connected', connected_at: new Date(Date.now() - 3600e3).toISOString() },
    connecting: { ...base, state: 'connecting' },
    retrying: { ...base, state: 'retrying', last_error: 'the hub is unreachable; retrying' },
    revoked: { ...base, state: 'revoked', last_error: 'the hub rejected the token' },
    idle: { configured: true, hub_url: 'https://app.coralhub.dev', state: 'idle', max_mode: 'interact' },
    enrolling: { ...base, state: 'enrolling' },
    off: { configured: false, state: 'off', max_mode: 'interact' },
    movedFailed: { configured: true, hub_url: 'https://app.coralhub.dev', state: 'idle', hub_moved: true, last_error_code: 'rate_limited', max_mode: 'interact',
        last_error: 'Coral Hub is busy: try again in 1m30s' },
    moved: { configured: true, hub_url: 'https://app.coralhub.dev', state: 'idle', last_error_code: 'hub_moved', max_mode: 'interact',
        last_error: "this server is enrolled with a different hub (https://app.coralai.ai); run 'coral cloud connect --force' to enroll with https://app.coralhub.dev" },
};

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => {
        const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
    };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const until = (expr, what) => waitFor(expr, what, { timeout: 6000, soft: true });
    const shots = process.env.HUB_SHOTS || '';
    try {
        await Page.enable();
        // The page's own requests for the status answer from window.__hubStatus (or its HTTP status).
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => {
            const real = window.fetch.bind(window);
            window.__hubCalls = 0;
            window.__hubStatus = ${JSON.stringify(STATES.connected)};
            window.fetch = (u, o) => {
                if (new URL(String(u), location.href).pathname === '/api/cloud/status') {
                    window.__hubCalls++;
                    const s = window.__hubStatus;
                    if (typeof s === 'number') return Promise.resolve(new Response('{"error":"refused"}', { status: s, headers: { 'Content-Type': 'application/json' } }));
                    return Promise.resolve(new Response(JSON.stringify(s), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                }
                return real(u, o);
            };
        })()` });
        const loaded = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/' });
        await loaded;
        await coralReady();
        await ev(`window.switchNavTab('agents'); true`); // a bare start is the Inbox now (#11594): this suite is about the Agents page
        const mod = `import((window.__coralStatic || '/static/') + 'hub_indicator.js')`;
        // Show a state and let the button's 0.15 s colour transition finish before it is read.
        const show = async name => { await ev(`(async () => { window.__hubStatus = ${JSON.stringify(STATES[name])}; (await ${mod}).renderIndicator(window.__hubStatus); return true; })()`);
            await ev(`new Promise(r => setTimeout(() => r(true), 250))`); }; // sleep-ok: the CSS colour transition (0.15 s)
        const look = () => ev(`(() => { const b = document.getElementById('hub-indicator'); if (!b) return null;
            const cs = getComputedStyle(b); const r = b.getBoundingClientRect();
            return { hidden: b.hidden || cs.display === 'none', state: b.dataset.state || null, title: b.title, aria: b.getAttribute('aria-label'),
                color: cs.color, anim: cs.animationName, inBar: !!b.closest('.top-bar-actions'), x: r.right, w: r.width,
                success: getComputedStyle(document.documentElement).getPropertyValue('--success').trim(), warning: getComputedStyle(document.documentElement).getPropertyValue('--warning').trim(),
                dom: document.documentElement.outerHTML.includes(${JSON.stringify(SECRET_ID)}) || document.documentElement.outerHTML.includes(${JSON.stringify(SECRET_CODE)}) }; })()`);
        const rgb = hex => { const h = hex.replace('#', ''); return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`; };

        console.log('1. The page start reads the status and shows it');
        await until(`!!document.getElementById('hub-indicator') && document.getElementById('hub-indicator').dataset.state === 'connected'`, 'the indicator');
        let l = await look();
        check('connected: shown in the header, success colour (green)', l && !l.hidden && l.inBar && l.state === 'connected' && l.color === rgb(l.success), JSON.stringify(l));
        check('its name: the state, the hub host and since when', l && /^Open Coral Hub \(connected to app\.coralhub\.dev since .*\)$/.test(l.aria) && l.title === l.aria, l && l.aria);
        check('no id or code anywhere in the page', l && !l.dom);

        console.log('2. Each state');
        await show('connecting'); l = await look();
        check('connecting: muted, pulsing', !l.hidden && l.state === 'connecting' && l.anim === 'hub-indicator-pulse' && l.aria === 'Connect to Coral Hub (connecting to app.coralhub.dev)', JSON.stringify(l));
        await show('retrying'); l = await look();
        check('retrying: the same look, says reconnecting', !l.hidden && l.state === 'connecting' && l.aria === 'Connect to Coral Hub (reconnecting to app.coralhub.dev)', JSON.stringify(l));
        await show('revoked'); l = await look();
        check('enrolled but disconnected: warning tint and why', !l.hidden && l.state === 'disconnected' && l.color === rgb(l.warning) && /disconnected from app\.coralhub\.dev \(/.test(l.aria), JSON.stringify(l));
        const homeHub = `((document.querySelector('#editions-home [data-editions="home-hub"] .editions-home-copy') || {}).textContent || '').replace(/\\s+/g, ' ').trim()`;
        const offer = await ev(homeHub);
        await show('moved'); l = await look();
        check('enrolled with the old host (hub_moved): amber, saying where it moved and what to run', !l.hidden && l.state === 'disconnected' && l.color === rgb(l.warning)
            && l.aria === 'Connect to Coral Hub (Coral Hub moved to app.coralhub.dev: connect this computer again)', JSON.stringify(l));
        const movedHome = await ev(homeHub);
        check('the home section says to connect again, not the never-enrolled offer', /^Coral Hub moved Connect this computer again at app\.coralhub\.dev\. Reconnect$/.test(movedHome) && !/coral cloud|--force|run /.test(movedHome) && movedHome !== offer, movedHome);
        await ev(`document.querySelector('#editions-home [data-editions="home-hub"] button[data-editions="home-hub"]').click(); true`);
        await waitFor(`!!document.getElementById('editions-modal') && getComputedStyle(document.getElementById('editions-modal')).display !== 'none' && /Connect to Coral Hub/.test(document.getElementById('editions-modal').textContent)`, 'Reconnect opens the Connect flow');
        await ev(`document.getElementById('editions-modal').style.display = 'none'; true`);
        await show('movedFailed'); l = await look();
        check('after a failed attempt to enroll again (its own code): still amber, still "connect again"', !l.hidden && l.state === 'disconnected'
            && l.aria === 'Connect to Coral Hub (Coral Hub moved to app.coralhub.dev: connect this computer again)' && (await ev(homeHub)) === movedHome, JSON.stringify(l));
        await show('connected');
        check('and the offer comes back with any other status', (await ev(homeHub)) === offer, await ev(homeHub));
        for (const name of ['idle', 'enrolling', 'off']) {
            await show(name); l = await look();
            check(`not enrolled (${name}): hidden, with no state, title or name left`, l && l.hidden && !l.state && !l.title && l.aria === null, JSON.stringify(l));
        }

        console.log('3. Reduced motion stops the pulse');
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await show('connecting'); l = await look();
        check('no animation with prefers-reduced-motion', l.anim === 'none', l.anim);
        await Emulation.setEmulatedMedia({ features: [] });

        console.log('4. A click: the hub in a new tab when connected, the Connect to Coral Hub screen when not');
        await ev(`window.__opened = []; window.open = (...a) => { window.__opened.push(a); return null; }; true`);
        await show('connected');
        // #20813: connected, the indicator is a real link to the hub (the app window sends a link, not a script's window.open, to the system browser).
        const link = await ev(`(() => { const a = document.getElementById('hub-indicator'); let prevented = null; a.addEventListener('click', e => { prevented = e.defaultPrevented; e.preventDefault(); }, { once: true }); a.click(); return { tag: a.tagName, href: a.getAttribute('href'), target: a.target, rel: a.rel, name: a.getAttribute('aria-label'), role: a.getAttribute('role'), prevented, opened: window.__opened.length }; })()`);
        check('connected: the indicator is a link to the hub that opens in a new tab, with noopener and noreferrer', link.tag === 'A' && link.href === 'https://app.coralhub.dev' && link.target === '_blank' && /\bnoopener\b/.test(link.rel) && /\bnoreferrer\b/.test(link.rel), JSON.stringify(link));
        check('connected: its accessible name is Open Coral Hub (with the address)', /^Open Coral Hub \(.*app\.coralhub\.dev/.test(link.name), link.name);
        check('connected: a click is left to the link (no script opens a window)', link.opened === 0, JSON.stringify(link.opened));
        const tab = [];
        check('and Settings did not open', await ev(`!document.getElementById('settings-modal') || getComputedStyle(document.getElementById('settings-modal')).display === 'none'`));
        const modalShown = () => ev(`(() => { const m = document.getElementById('editions-modal'); return !!m && getComputedStyle(m).display !== 'none'; })()`);
        check('and the Connect screen did not open', !(await modalShown()));
        await show('revoked');
        const btn = await ev(`(() => { const a = document.getElementById('hub-indicator'); return { href: a.getAttribute('href'), focusable: a.tabIndex >= 0 }; })()`);
        check('not connected: the link goes nowhere (#), is reached by the keyboard, and opens no tab', btn.href === '#' && btn.focusable, JSON.stringify(btn));
        for (const name of ['revoked', 'connecting']) {
            await show(name);
            await ev(`window.__opened.length = 0; document.getElementById('hub-indicator').click(); true`);
            await until(`(() => { const m = document.getElementById('editions-modal'); return !!m && getComputedStyle(m).display !== 'none'; })()`, 'the Connect to Coral Hub screen');
            const connect = await ev(`({ title: document.getElementById('editions-title').textContent, opened: window.__opened.length, tip: document.getElementById('hub-indicator').title.split(' (')[0] })`);
            check(`${name}: the Connect to Coral Hub screen opens, no tab`, connect.title === 'Connect to Coral Hub' && connect.opened === 0 && connect.tip === 'Connect to Coral Hub', JSON.stringify(connect));
            await ev(`document.getElementById('editions-modal').style.display = 'none'; true`);
        }
        await show('connected');

        console.log('5. Phone width');
        await Emulation.setDeviceMetricsOverride({ width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
        await show('connected');
        // the Agents page has no top bar under 601 px (its header is its first row, #11096): the hub's state is a dot on the account button there, with its words; the other pages keep the indicator
        const dot = await ev(`(() => { const a = document.querySelector('#mobile-agent-list .phone-account-btn'); if (!a || !a.getClientRects().length) return null; return { state: document.body.getAttribute('data-hub-state'), after: getComputedStyle(a, '::after').content, words: (document.querySelector('#mobile-agent-list .phone-hub-state') || {}).textContent }; })()`);
        check('the Agents page shows the hub state as a dot on the account button, named in words', dot && dot.state === 'connected' && dot.after === '""' && /connected/.test(dot.words || ''), JSON.stringify(dot));
        // each state sets the dot (its own colour) and fills the hidden words; no state (not enrolled) draws no dot and clears the words
        const seen = {};
        for (const [name, want, rx] of [['connected', 'connected', /connected/i], ['connecting', 'connecting', /connecting|reconnecting/i], ['revoked', 'disconnected', /disconnected/i]]) { // revoked: the hub refused the token, a disconnected state
            await show(name);
            const d = await ev(`(() => { const a = document.querySelector('#mobile-agent-list .phone-account-btn'); const cs = getComputedStyle(a, '::after'); return { state: document.body.getAttribute('data-hub-state'), after: cs.content, bg: cs.backgroundColor, words: (document.querySelector('#mobile-agent-list .phone-hub-state') || {}).textContent }; })()`);
            check(`the Agents page's dot for ${name}: set, drawn and named in words`, d.state === want && d.after === '""' && rx.test(d.words || ''), JSON.stringify(d));
            seen[want] = d.bg;
        }
        check('the three states draw three different dot colours (green, muted, amber)', new Set(Object.values(seen)).size === Object.keys(seen).length && Object.keys(seen).length === 3, JSON.stringify(seen));
        await show('off');
        const gone = await ev(`({ state: document.body.getAttribute('data-hub-state'), after: getComputedStyle(document.querySelector('#mobile-agent-list .phone-account-btn'), '::after').content, words: (document.querySelector('#mobile-agent-list .phone-hub-state') || {}).textContent })`);
        check('not enrolled (or loading): no dot and no words', gone.state === null && gone.after === 'none' && !gone.words, JSON.stringify(gone));
        await show('connected');
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await until(`(() => { const b = document.querySelector('#top-phone-bar .phone-account-btn'); return !!b && b.getBoundingClientRect().width > 0 && getComputedStyle(b, '::after').content !== 'none'; })()`, 'the phone bar\'s account button and its dot'); // the page is drawn when its button is, not after a fixed 400 ms that a slower box outran (task #23695)
        const phone = await ev(`(() => { const b = document.querySelector('#top-phone-bar .phone-account-btn'); const r = b.getBoundingClientRect(); /* on a phone the hub's state is the dot on the shared bar's account button (phone_bar.js, #11236), not a button of its own */
            return { visible: r.width > 0 && getComputedStyle(b, '::after').content !== 'none', inside: r.left >= 0 && r.right <= innerWidth, overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
        check('visible and inside the viewport at 375 px, no overflow', phone.visible && phone.inside && phone.overflow <= 0, JSON.stringify(phone));
        await Emulation.clearDeviceMetricsOverride();

        if (shots) {
            fs.mkdirSync(shots, { recursive: true });
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 720, deviceScaleFactor: 2, mobile: false });
            for (const theme of ['light', 'dark']) {
                // As Settings switches it: inline custom-theme variables would override data-theme.
                await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'settings_core.js'); m.clearCustomThemeVars(); m.applyTheme('${theme}'); return true; })()`);
                for (const name of ['connected', 'connecting', 'revoked']) {
                    await show(name);
                    await ev(framesJs(1));
                    const clip = await ev(`(() => { const r = document.querySelector('.top-bar-actions').getBoundingClientRect(); return { x: Math.max(0, r.left - 140), y: 0, width: Math.min(innerWidth, r.width + 160), height: Math.max(48, r.bottom + 8), scale: 1 }; })()`);
                    const shot = await Page.captureScreenshot({ format: 'png', clip });
                    fs.writeFileSync(path.join(shots, `hub-indicator-${name}-${theme}.png`), Buffer.from(shot.data, 'base64'));
                }
            }
            await Emulation.clearDeviceMetricsOverride();
            console.log(`screenshots in ${shots}`);
        }

        console.log('6. A status it may not read (not this computer): hidden, and polling stops');
        await show('connected');
        // One poll step, as the 15 s interval runs it, answered 403 (a dashboard that isn't this computer's).
        const before = await ev(`(async () => { window.__hubStatus = 403; const m = await ${mod}; await m.refresh(); return window.__hubCalls; })()`);
        l = await look();
        check('a 403 hides it, with no state, title or name left', l && l.hidden && !l.state && !l.title && l.aria === null, JSON.stringify(l));
        const after = await ev(`(async () => { window.__hubStatus = ${JSON.stringify(STATES.connected)}; const m = await ${mod}; await m.refresh(); return window.__hubCalls; })()`);
        check('and it stops asking (no further status request)', after === before && (await look()).hidden, `${before} -> ${after}`);
    } catch (e) {
        check('no error', false, e.message);
    } finally {
        await client.close();
    }
    const failed = results.filter(x => !x).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
