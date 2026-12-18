// Task #27115 (Operator: "Hard to tell which one is selected"): the Agents | Teams view buttons differed only by a slightly darker border. The selected one is filled: its fill is 3:1 or better
// against what the other button shows and its label 4.5:1 on that fill, dark and light, at 1280 and 390; in forced colours it alone has the Highlight edge. aria-pressed says which.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const BUTTONS = mobile ? `[...document.querySelectorAll('#mobile-agent-list .phone-teams-toggle button')]` : `[...document.querySelectorAll('.desktop-team-choice [data-desktop-view]')]`;
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.switchNavTab('agents'); true`);
            if (!mobile) await ev(`[...document.querySelectorAll('[data-on-click="display-panel-toggle"]')].find(b => b.getClientRects().length).click(); true`);
            await waitFor(`${BUTTONS}.filter(b => b.getClientRects().length).length === 2`, `${width}: the two view buttons`, 10000);
            for (const theme of ['dark', 'light']) for (const pick of [1, 0]) { // Teams, then Agents
                await setTheme(ev, theme);
                await ev(`${BUTTONS}[${pick}].click(); document.activeElement?.blur(); true`);
                await ev(framesJs(3));
                if (!mobile && !(await ev(`${BUTTONS}.some(b => b.getClientRects().length)`))) await ev(`[...document.querySelectorAll('[data-on-click="display-panel-toggle"]')].find(b => b.getClientRects().length).click(); true`);
                const got = await ev(`(() => {
                    const rgb = c => (c.match(/[\\d.]+/g) || []).map(Number), solid = c => { const v = rgb(c); return v.length === 3 || v[3] === 1 ? v : null; };
                    const behind = e => { for (; e; e = e.parentElement) { const c = solid(getComputedStyle(e).backgroundColor); if (c) return c; } return rgb(getComputedStyle(document.body).backgroundColor); };
                    const fill = b => solid(getComputedStyle(b, '::before').content === 'none' ? 'transparent' : getComputedStyle(b, '::before').backgroundColor) || behind(b);
                    const lum = c => { const [r, g, b] = c.slice(0, 3).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
                    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return +((x + 0.05) / (y + 0.05)).toFixed(2); };
                    const all = ${BUTTONS}, on = all.find(b => b.getAttribute('aria-pressed') === 'true'), off = all.find(b => b !== on);
                    return { on: all.indexOf(on), apart: ratio(fill(on), fill(off)), label: ratio(rgb(getComputedStyle(on).color), fill(on)) };
                })()`);
                const at = `${width} ${theme} ${pick ? 'Teams' : 'Agents'}`;
                if (got.on !== pick) problems.push(`${at}: aria-pressed is on button ${got.on}`);
                if (got.apart < 3) problems.push(`${at}: the selected button is ${got.apart}:1 against the other`);
                if (got.label < 4.5) problems.push(`${at}: its label is ${got.label}:1`);
                if (pick) await shot(`view-choice-${theme}-${width}`);
            }
            await client.Emulation.setEmulatedMedia({ features: [{ name: 'forced-colors', value: 'active' }] });
            await ev(framesJs(3));
            const edges = await ev(`${BUTTONS}.map(b => { const s = getComputedStyle(b, ${mobile} ? '::before' : null); return [b.getAttribute('aria-pressed'), s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth)]; })`);
            if (!edges.every(([p, w]) => (p === 'true' ? w >= 2 : w === 0))) problems.push(`${width} forced colours: edges ${JSON.stringify(edges)}`);
            // Task #27160: the Highlight edge of the selected button must not hide its focus ring. Focused, its outline differs from resting and is still there.
            const ring = await ev(`(() => { const b = ${BUTTONS}.find(b => b.getAttribute('aria-pressed') === 'true');
                const look = () => [null, '::before'].map(p => { const s = getComputedStyle(b, p); return s.outlineStyle === 'none' ? 'none' : s.outlineWidth + ' ' + s.outlineOffset; }).join(' | ');
                b.style.transition = 'none'; b.blur(); const rest = look(); b.focus({ focusVisible: true }); return { rest, focused: look(), seen: b.matches(':focus-visible') }; })()`);
            await ev(framesJs(3));
            await shot(`view-choice-forced-focus-${width}`);
            if (!ring.seen || ring.rest === ring.focused) problems.push(`${width} forced colours: focus on the selected button shows no change ${JSON.stringify(ring)}`);
            await client.Emulation.setEmulatedMedia({ features: [] });
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS the selected view button is filled and readable, dark, light and forced colours, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message || e); process.exit(1); });
