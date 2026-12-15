// Task #23202 (Fable's note on task #23179): the terminal header's repo : branch uses the header's free width. It was capped at 22 characters (#5142), so at 1280 it read
// "subgentic/coral : fe…" with some 150 px empty beside it. Now the agent's name keeps its natural width first, then the branch takes what is left; the ellipsis comes only when the
// header is really full (a very long branch), the whole name still shows on hover, and nothing wraps or leaves the window. At 390 the phone header is as it was: the branch is in
// Details (More), whole. Both themes.
// The past-chat header gets the same desktop rule (task #23224).
// Real isolated server, a mock agent; drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const REPO = 'subgentic/coral';
const MID = 'feat/free-width'; // "subgentic/coral : feat/free-width", 33 characters: the Reminders control is icon-only again (task #24357), so it fits a 1280 header whole
const LONG = 'worktree-agent-a1b2c3d4e5f60718/feature/calm-the-dashboard-remove-dot-rings-and-honour-reduced-motion';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    const settle = () => ev(framesJs(2));
    const geo = () => ev(`(() => { const h = document.querySelector('#live-session-view .terminal-header'), hr = h.getBoundingClientRect(), cs = getComputedStyle(h);
        const left = h.querySelector('.terminal-header-left'), label = document.getElementById('terminal-header-label'), br = document.getElementById('terminal-header-branch'), t = br.querySelector('.terminal-branch-text'), icon = br.querySelector('svg');
        const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none'; };
        const btns = [...h.querySelectorAll('.terminal-header-actions > button, .terminal-header-actions > a, .terminal-header-actions > .live-view-toggle')].filter(vis).map(b => b.getBoundingClientRect());
        const tr = t.getBoundingClientRect(), ir = icon.getBoundingClientRect(), nameRight = (r => { r.selectNodeContents(label); return r.getBoundingClientRect().right; })(document.createRange()); // the drawn end of the name's text: an empty chip beside it has a box but nothing to see
        return { shown: vis(br), text: t.textContent, cut: t.scrollWidth > t.clientWidth + 1, textW: Math.round(tr.width), natural: t.scrollWidth, labelCut: label.scrollWidth > label.clientWidth + 1,
            gapBefore: Math.round(ir.left - nameRight), details: (d => d ? { text: d.textContent, w: d.scrollWidth, cw: d.clientWidth, right: Math.round(d.getBoundingClientRect().right), vis: vis(d) } : null)(document.getElementById('apd-branch')), gapAfter: btns.length ? Math.round(Math.min(...btns.filter(b => b.left >= tr.right - 1).map(b => b.left)) - tr.right) : null,
            headerH: Math.round(hr.height), over: document.documentElement.scrollWidth - innerWidth, btnOut: btns.filter(b => b.left < -0.5 || b.right > innerWidth + 0.5).length, btns: btns.length,
            contentW: Math.round(hr.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) }; })()`);
    const set = async branch => { await ev(`T.render.updateSessionBranch(${JSON.stringify(branch)}, ${JSON.stringify(REPO)}, {}); true`); await settle(); };
    let fails = 0;
    const check = (label, cond, detail) => { if (!cond) fails++; console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) for (const theme of ['dark', 'light']) {
            const tag = `${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => { const m = await import(${S} + 'settings_core.js'); m.clearCustomThemeVars && m.clearCustomThemeVars(); m.applyTheme(${JSON.stringify(theme)}); window.__m.add('fw-agent', 'F', 4, { sleeping: false, session_id: 'fw-sid' }); return true; })()`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.session_id === 'fw-sid')`, tag + ': the agent', 8000);
            await ev(`window.selectLiveSession('fw-agent', 'claude', 'fw-sid', 'local'); true`);
            await waitFor(`!!document.getElementById('terminal-header-label') && document.getElementById('terminal-header-label').textContent.length > 0`, tag + ': the header', 8000);
            await set('fix');
            const one = await geo(); // the header's height with a short branch: one row
            if (!mobile) check(`${tag}: a short branch fits`, one.shown && !one.cut, JSON.stringify(one));
            await set(MID);
            let g = await geo();
            console.log(tag, JSON.stringify(g));
            if (!mobile) {
                // the header's Your messages toggle (task #26741, the approved mock) takes room: beside the open side panel a 33-character repo : branch may end in an ellipsis (its whole text stays, shown on hover);
                // with the panel closed it is whole (the Orchestrator's decision on task #26741)
                check(`${tag}: beside the open side panel a 33-character repo : branch shows, whole or with an ellipsis`, g.shown && g.text === `${REPO} : ${MID}` && g.textW > 0, JSON.stringify([g.cut, g.textW, g.natural, g.gapBefore]));
                await ev(`window.toggleAgenticPanel(false); true`); await settle();
                const closed = await geo();
                check(`${tag}: with the side panel closed a 33-character repo : branch is whole beside the icon-only Reminders control`, closed.shown && !closed.cut && closed.text === `${REPO} : ${MID}`, JSON.stringify([closed.cut, closed.textW, closed.natural, closed.contentW]));
                await ev(`window.toggleAgenticPanel(true); true`); await settle();
                g = await geo();
                check(`${tag}: the name is whole beside it`, !g.labelCut);
                check(`${tag}: the branch sits against the buttons, as before`, g.gapAfter !== null && g.gapAfter <= 12, String(g.gapAfter));
                check(`${tag}: one row, nothing off screen`, g.headerH === one.headerH && g.over <= 0 && g.btnOut === 0 && g.btns > 0, JSON.stringify([one.headerH, g.headerH, g.over, g.btnOut, g.btns]));
                await shot(`branch-free-width-${tag}`);
                // a branch longer than the header: cut with an ellipsis only now, filling the free width (no empty space between the name and the branch), the name still whole
                await set(LONG);
                g = await geo();
                console.log(tag, 'long', JSON.stringify(g));
                check(`${tag}: a branch longer than the header is cut with an ellipsis`, g.shown && g.cut && g.text === `${REPO} : ${LONG}`, JSON.stringify([g.cut, g.textW]));
                check(`${tag}: and it fills the free width: no empty space between the name and the branch, but a clear gap`, g.gapBefore >= 8 && g.gapBefore <= 24, String(g.gapBefore));
                check(`${tag}: the name stays whole, one row, nothing off screen`, !g.labelCut && g.headerH === one.headerH && g.over <= 0 && g.btnOut === 0, JSON.stringify([g.labelCut, g.headerH, g.over, g.btnOut]));
                // hover still shows the whole name
                const tr = await ev(`(() => { const r = document.querySelector('#terminal-header-branch .terminal-branch-text').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: tr.x, y: tr.y });
                await waitFor(`getComputedStyle(document.getElementById('terminal-header-branch'), '::after').content === ${JSON.stringify(JSON.stringify(`${REPO} : ${LONG}`))}`, tag + ': hover shows the whole name', 4000);
                check(`${tag}: hover shows the whole name`, true);
                await shot(`branch-free-width-${tag}-long-hover`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 });
            } else {
                // a phone, as before: the one-row header has no room for the branch (#11056); More opens Details, where the whole repo : branch wraps inside the window
                check(`${tag}: the header leaves the branch to Details, nothing off screen`, !g.shown && g.over <= 0 && g.btnOut === 0, JSON.stringify([g.shown, g.over, g.btnOut]));
                await ev(`document.getElementById('agent-bar-more').click(); true`);
                await settle();
                g = await geo();
                console.log(tag, 'more', JSON.stringify(g));
                check(`${tag}: More shows the whole repo : branch in Details, inside the window`, g.details && g.details.vis && g.details.text === `${REPO} : ${MID}` && g.details.w <= g.details.cw + 1 && g.details.right <= 390 && g.over <= 0, JSON.stringify(g.details));
                await shot(`branch-free-width-${tag}`);
            }
        }
        // the past-chat header (task #23224, Fable on task #23202): the same desktop rule. Its row wraps (title, flags, tags, branch): the branch is the row's last item and takes the
        // rest of the row, whole where it fits, cut with an ellipsis only when the row is full; the tags stay right after the title, where a chat without a branch has them
        const PAST = `${REPO} : feat/past-chat-header-uses-the-free-width`; // 58 characters: past the old 22ch cap of this font, inside a 1280 row
        const hgeo = () => ev(`(() => { const row = document.querySelector('#history-session-view .history-title-row'), rr = row.getBoundingClientRect(), c = document.getElementById('history-session-branch'), t = c.querySelector('.branch-text'), cr = c.getBoundingClientRect(), tags = document.getElementById('history-session-tags').getBoundingClientRect(), title = document.getElementById('history-session-title').getBoundingClientRect();
            return { text: t.textContent, cut: t.scrollWidth > t.clientWidth + 1, w: Math.round(t.getBoundingClientRect().width), natural: t.scrollWidth, rowH: Math.round(rr.height), rowRight: Math.round(rr.right), chipRight: Math.round(cr.right), chipTop: Math.round(cr.top), titleTop: Math.round(title.top), tagsRight: Math.round(tags.right), chipLeft: Math.round(cr.left), over: document.documentElement.scrollWidth - innerWidth }; })()`);
        const past = async branch => { await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.historySessionsList = [{ session_id: 'hist-23224', branch: ${JSON.stringify(branch)}, source_type: 'claude' }]; window.selectHistorySession('hist-23224'); return true; })()`);
            await waitFor(`getComputedStyle(document.getElementById('history-session-branch')).display !== 'none' && document.querySelector('#history-session-branch .branch-text').textContent === ${JSON.stringify(branch)}`, 'the past-chat branch', 8000);
            await ev(`(async () => { const m = await import(${S} + 'tags.js'); m.renderSessionTags([{ id: 1, name: 'review', color: '#3b82f6' }]); document.getElementById('history-session-title').textContent = 'Fix it'; return true; })()`); await settle(); };
        for (const theme of ['dark', 'light']) {
            const tag = `past-chat-1280-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => { const m = await import(${S} + 'settings_core.js'); m.clearCustomThemeVars && m.clearCustomThemeVars(); m.applyTheme(${JSON.stringify(theme)}); return true; })()`);
            await past('fix/header');
            const one = await hgeo();
            await past(PAST);
            let h = await hgeo();
            console.log(tag, JSON.stringify(h));
            check(`${tag}: a 58-character repo : branch is whole where the row has room (it was cut at 22ch)`, !h.cut && h.text === PAST, JSON.stringify([h.cut, h.w, h.natural]));
            check(`${tag}: on the title's row, the row as high as with a short branch, the tags before it`, h.rowH === one.rowH && Math.abs(h.chipTop - one.chipTop) <= 1 && h.tagsRight <= h.chipLeft && h.over <= 0, JSON.stringify([one.rowH, h.rowH, one.chipTop, h.chipTop, h.tagsRight, h.chipLeft]));
            await shot(`branch-free-width-${tag}`);
            await past(LONG);
            h = await hgeo();
            console.log(tag, 'long', JSON.stringify(h));
            check(`${tag}: a branch longer than the row is cut with an ellipsis, filling the row to its end, the row as high as before`, h.cut && h.text === LONG && h.rowRight - h.chipRight <= 2 && h.rowH === one.rowH && h.over <= 0, JSON.stringify([h.cut, h.w, h.rowRight, h.chipRight, h.rowH]));
            await ev(`document.querySelector('#history-session-branch .branch-text').click(); true`);
            check(`${tag}: a tap shows the whole name`, (await ev(`getComputedStyle(document.getElementById('history-session-branch'), '::after').content`)) === JSON.stringify(LONG));
            await shot(`branch-free-width-${tag}-long-open`);
            await ev(`document.body.click(); true`);
        }
    } catch (e) {
        console.error(e && e.stack || e); fails++;
    } finally { try { await client.close(); } catch (_) {} }
    console.log(fails ? `${fails} FAILED` : 'PASS header branch free width');
    process.exitCode = fails ? 1 : 0;
})();
