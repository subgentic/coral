// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// Light and dark, desktop and phone, of every shared list bar and the Inbox (#4851): each panel is put on screen with its bar's menu open where it has one, in each theme (the way the
// dashboard sets it: settings_core's applyTheme) at 1440 and 390 px, and audited (helpers/contrast.js): text 4.5:1 (3:1 large), the borders of the controls 3:1, the focus ring 3:1. A picture of
// cdp-timeout: 600 (about 60 s at CPU x1 on a Mac for 11 panels x 2 widths x 2 themes; the gate's --stress runs at CPU x4, about 4 minutes, and the 180 s default killed every run: task #26238)
// each state goes to CORAL_SCREENSHOT_DIR when it is set. Panels: Inbox (Needs you, Saved for later), the Saved sidebar, Servers, the agent list, Tasks, Board search, Team Artifacts, Activity,
// History events. Real isolated server, stubbed where a panel needs a hub or a feed (as its own suite does). Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { setTheme, auditRegion } = require('./helpers/contrast');
const { nextFrame } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

const PANELS = require('./helpers/list_bars_panels');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const results = []; const all = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const shot = require('./helpers/browser_shot')(Page);
    let ctx0 = {};
    const only = (process.env.PANELS || '').split(',').filter(Boolean);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const ctx = ctx0 = { boardSuffix: __boardRun, ev, waitFor, Page, Emulation, client, install, BASE, assert, settle: (c, l) => waitFor(c, l, 10000) };
        for (const p of PANELS) {
            if (only.length && !only.includes(p.key)) continue;
            await p.prepare?.(ctx);
            for (const w of [1440, 390]) for (const theme of ['dark', 'light']) {
                const tag = `${p.key} ${theme} ${w}`; ctx.__phone = w < 700;
                await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile: w < 700 }); await Emulation.setTouchEmulationEnabled({ enabled: w < 700 });
                let r;
                try {
                    const roots = await p.show(ctx, { w, theme, phone: w < 700 });
                    if (w < 640 && p.key.startsWith('agents')) await ev(`(() => { const host = document.getElementById('mobile-agent-list'); if (!host.classList.contains('phone-teams-searching')) host.querySelector('[data-on-click="phone-teams-search"]')?.click(); return true; })()`);
                    await setTheme(ev, theme);
                    await nextFrame(ev);
                    r = await auditRegion(ev, roots.roots, { focus: roots.focus || [] });
                    await shot(`bars-${p.key}-${theme}-${w}`);
                } catch (e) { check(`${tag}: shown`, false, String(e.message || e).slice(0, 300)); continue; }
                all.push({ tag, ...r });
                check(`${tag}: ${r.checked} checks, contrast (control borders 3:1: ${r.borders.length} under)`, r.fails.length === 0 && r.borders.length === 0, r.fails.length || r.borders.length ? JSON.stringify([...r.fails, ...r.borders.map(b => ({ ...b, what: 'control border' }))]) : undefined); // a control's border is part of the audit (#4877): it was reported apart while every input shared one 1.3:1 colour
            }
        }
        if (process.env.CONTRAST_REPORT) fs.writeFileSync(process.env.CONTRAST_REPORT, JSON.stringify(all, null, 1));
    } catch (e) {
        console.error(e && e.stack || e);
        results.push(false);
    } finally {
        for (const f of (ctx0.cleanup || [])) { try { await f(); } catch (_) {} }
        try { for (const it of ((await ev(`fetch('/api/saved').then(r => r.json())`)).items || [])) await ev(`fetch('/api/saved/${it.id}', { method: 'DELETE' }).then(() => true)`); } catch (_) {} // the bookmarks the Inbox panel seeded, whichever way the suite ended
        await removeBoards(ev, ["th-a" + __boardRun, "th-b" + __boardRun, ctx0.TBOARD, ctx0.BBOARD]); // the panels' boards (saved: th-a, th-b; tasks and board: themes-t-, themes-b-)
        try { await client.close(); } catch (_) {}
    }
    const failed = results.filter(r => !r).length;
    console.log(failed ? `${failed} FAILED` : `PASS list bars, light and dark: ${results.length} states`);
    process.exitCode = failed ? 1 : 0;
})();
