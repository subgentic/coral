// Task #27677 & #28051: under a message in the agent chat, the time and the buttons beside it (Save for later, Copy, the Message actions menu) sit side by side and never on one another,
// AND the footer row takes its own vertical height so it never intersects the next bubble (or sits on the rounded phone bubble edges), on your own messages and on replies,
// at rest and on hover, at 1280 and at 390 (touch and non-coarse phone), in both themes and at default and 175% text size (Settings > Appearance).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect(); const { Input } = client;
    const shot = require('./helpers/browser_shot')(Page);
    const fails = [];
    const profiles = [
        { name: '1280', width: 1280, mobile: false, coarse: false, features: [{ name: 'hover', value: 'hover' }, { name: 'pointer', value: 'fine' }] },
        { name: '390-touch', width: 390, mobile: true, coarse: true, features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] },
        { name: '390-narrow', width: 390, mobile: false, coarse: false, features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'fine' }] },
    ];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const p of profiles) {
            const width = p.width;
            await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile: p.mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: p.coarse });
            await Emulation.setEmulatedMedia({ features: p.features });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            const actualCoarse = await ev(`matchMedia('(pointer: coarse)').matches`);
            assert.equal(actualCoarse, p.coarse, `${p.name}: expected pointer:coarse=${p.coarse}, got ${actualCoarse}`);
            await ev(`(() => {
                const a = window.__m.add('footer', 'R', 6, { sleeping: false });
                a.msgs.forEach((m, i) => { m.key = 'key-' + i; m.timestamp = new Date(Date.UTC(2026, 11, 17, 22, 49)).toISOString(); });
                window._coralSetLiveSessions([window.__m.entry(a)]);
                localStorage.setItem('coral-live-view-mode', 'chat'); return true;
            })()`);
            await select('footer');
            const bubbles = '#live-history-messages .chat-bubble:is(.human, .assistant)';
            await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble.human .chat-save-btn').length >= 1 && document.querySelectorAll('#live-history-messages .chat-bubble.assistant .chat-save-btn').length >= 1`, 'keyed messages of both kinds', 12000);
            await waitFor(`document.querySelectorAll('${bubbles}[data-kids~="k-msg-time"]').length >= 2`, 'timestamps', 8000);
            for (const [theme, large] of [['dark', false], ['light', false], ['dark', true], ['light', true]]) {
                await ev(`document.documentElement.dataset.theme = '${theme}'; document.documentElement.style.fontSize = ${large} ? '175%' : ''; true`);
                await ev(framesJs(4));
                await waitFor(`[...document.querySelectorAll('${bubbles} button')].every(b => !b.getAnimations().length)`, 'footer settled');
                for (const kind of ['human', 'assistant']) {
                    const sel = `#live-history-messages .chat-bubble.${kind}`;
                    for (const state of p.coarse ? ['rest'] : ['rest', 'hover']) {
                        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: 2 });
                        await ev(`document.activeElement?.blur?.(); document.querySelector('${sel}').scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
                        if (state === 'hover') {
                            const at = await ev(`(() => { const r = document.querySelector('${sel} .message-text').getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; })()`);
                            await Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.y });
                        }
                        await ev(framesJs(3));
                        await waitFor(`[...document.querySelectorAll('${sel} button, ${sel} .message-time')].every(b => !b.getAnimations().length)`, 'opacity settled');
                        const m = await ev(`(() => {
                            const b = document.querySelector('${sel}');
                            const nxt = b.nextElementSibling?.matches('.chat-bubble') ? b.nextElementSibling : null;
                            const rect = e => { const x = e.getBoundingClientRect(); return { l: x.left, r: x.right, t: x.top, b: x.bottom }; };
                            const box = q => { const e = b.querySelector(':scope > ' + q); if (!e) return null; const x = e.getBoundingClientRect(), cs = getComputedStyle(e); return { l: x.left, r: x.right, t: x.top, b: x.bottom, shown: cs.display !== 'none' && x.width > 0 && +cs.opacity > 0 }; };
                            const tm = b.querySelector(':scope > .message-time'), rg = document.createRange(); rg.selectNodeContents(tm);
                            return {
                                self: rect(b),
                                next: nxt ? rect(nxt) : null,
                                controls: { time: { ...box('.message-time'), lines: new Set([...rg.getClientRects()].map(x => Math.round(x.top))).size }, save: box('.chat-save-btn'), copy: box('.chat-copy-btn'), menu: box('.chat-msg-menu-btn') },
                            };
                        })()`);
                        const r = m.controls;
                        const tag = `${p.name} ${theme}${large ? ' large' : ''} ${kind} ${state}`;
                        const names = Object.keys(r).filter(n => r[n]);
                        // Every box is laid out whether or not it shows (opacity 0 still takes a tap on some screens), so none may cross another.
                        for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
                            const a = r[names[i]], c = r[names[j]];
                            if (a.l < c.r - 0.5 && c.l < a.r - 0.5 && a.t < c.b - 0.5 && c.t < a.b - 0.5) fails.push(`${tag}: ${names[i]} intersects ${names[j]} ${JSON.stringify([a, c])}`);
                        }
                        // #28051: the footer box under the bubble must take its own vertical height so the next bubble starts below it.
                        if (m.next) {
                            for (const n of names) {
                                const a = r[n];
                                if (a.b > m.next.t + 0.5) fails.push(`${tag}: ${n} extends into next bubble (bottom=${Math.round(a.b)} > next.top=${Math.round(m.next.t)})`);
                                const insideCopy = n === 'copy' && p.name === '390-touch' && kind === 'assistant';
                                if (width === 390 && !insideCopy && a.t < m.self.b - 0.5) fails.push(`${tag}: ${n} overlaps own bubble edge (top=${Math.round(a.t)} < self.bottom=${Math.round(m.self.b)})`);
                            }
                        }
                        if (r.time.lines !== 1) fails.push(`${tag}: the time wraps (${r.time.lines} lines)`);
                        if (width === 1280 && state === 'rest' && r.menu?.shown) fails.push(`${tag}: the Message actions menu shows at rest`);
                        if (width === 1280 && state === 'hover' && !(r.menu?.shown && r.time.shown)) fails.push(`${tag}: hover shows the menu and the time ${JSON.stringify(r)}`);
                        if (kind === 'assistant' && theme === 'dark' && !large && ((p.name === '390-touch' && state === 'rest') || (p.name === '390-narrow' && state === 'hover'))) await shot(`chat-footer-${p.name}-${theme}`);
                        if (kind === 'assistant' && theme === 'dark' && large && p.name === '1280' && state === 'hover') await shot(`chat-footer-1280-dark-large`);
                    }
                }
            }
            await ev(`document.documentElement.dataset.theme = 'dark'; document.documentElement.style.fontSize = ''; true`);
        }
        assert.deepEqual(fails, [], '\n' + fails.join('\n'));
        console.log('chat_footer_no_overlap_browser: time, Save, Copy and the menu never intersect each other or the next bubble (1280 and 390; dark, light, default and 175% text)');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
