// Jump to first on a long board says how far it has got (task #23166, QA Engineer 2's SHOULD on task #23113): the pages are fetched before the board is drawn once, and
// while they come "Loading earlier messages… N of M" floats over the box, counting up by page, on one line, on screen and on top of the rows and the day line, taking no room (the rows and the scroll do not move),
// and it is gone once the board is drawn. A real board of 600 posts over the isolated server's API, each earlier page held back 250 ms so the wait can be watched:
// the Table at 1280 dark and 390 light, and the Chat at 1280 light (at its bottom pin when Jump to first is pressed). CORAL_SCREENSHOT_DIR=<dir> saves the pill.
// Where it floats (task #23178): the Table lists the newest first, so earlier posts arrive at the bottom and the pill is at the bottom of the box; the Chat keeps it at the top.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const CDP = require('chrome-remote-interface');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { safePaused } = require('./helpers/paused');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');

const B = 'earlier-progress-' + Date.now().toString(36), TOTAL = 600, HOLD_MS = 250;

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation, Fetch } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    let launchAcked = false;
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady();
        launchAcked = await quietLaunchNotice(Page, ev, BASE + '/'); if (launchAcked) await coralReady();
        for (const sid of ['w', 'v']) assert.equal(await ev(`fetch('/api/board/${B}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: '${sid}', job_title: '${sid === 'w' ? 'Worker' : 'Viewer'}' }) }).then(r => r.status)`), 200);
        // Replies now and then: a board with threads is drawn whole, the path Jump to first takes (task #23113).
        assert.equal(await ev(`(async () => { const ids = []; for (let i = 1; i <= ${TOTAL}; i++) { const b = { subscriber_id: i % 3 ? 'w' : 'v', content: 'post ' + i };
            if (i % 9 === 4 && ids.length) b.reply_to = ids[ids.length - 1]; const j = await fetch('/api/board/${B}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json()); ids.push(j.id || j.message.id); } return ids.length; })()`), TOTAL);
        // Each earlier page is held back, so the fetches take long enough to see what the person sees meanwhile.
        safePaused(client, async ({ requestId, request }) => { if (/[?&]before_id=/.test(request.url)) await new Promise(r => setTimeout(r, HOLD_MS)); await Fetch.continueRequest({ requestId }); }); // sleep-ok: a slow earlier page is the thing under test
        await Fetch.enable({ patterns: [{ urlPattern: `*/api/board/${B}/messages/all*` }] });
        for (const [label, w, h, mobile, theme, view] of [['Table 1280 dark', 1280, 800, false, 'dark', 'table'], ['Table 390 light', 390, 844, true, 'light', 'table'], ['Chat 1280 light', 1280, 800, false, 'light', 'chat']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await ev(`(async () => { localStorage.setItem('coral.board.view', '${view}'); const sc = await import((window.__coralStatic || '/static/') + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme('${theme}'); return true; })()`);
            const loaded = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await loaded; await coralReady();
            await waitFor(`window.__coral && window.__coral.boardCounts && window.__coral.boardCounts().shown === 50 && document.querySelectorAll('#mb-messages > .mb-message').length >= 40`, `${label}: the newest page`, { timeout: 20000 });
            await waitFor(`document.getElementById('mb-earlier-loading').hidden`, `${label}: nothing loading at rest`, { timeout: 8000 });
            const left = await ev(`window.__coral.boardCounts().notLoaded`);
            // Where the reader is when they press it: the row at the top of the box and the scroll (the Chat: its bottom pin).
            const where = `(() => { const c = document.getElementById('mb-messages'), b = c.getBoundingClientRect(); const r = [...c.querySelectorAll(':scope > .mb-message')].find(x => x.getBoundingClientRect().bottom > b.top + 1); return { id: r && r.dataset.messageId, top: r && Math.round(r.getBoundingClientRect().top), st: Math.round(c.scrollTop), sh: c.scrollHeight }; })()`;
            const before = await ev(where);
            // Sample the pill every 20 ms while the pages come: what it says, its box against the box of the messages and the window, and the reader's place.
            await ev(`(() => { const s = window.__pillSamples = [], c = document.getElementById('mb-messages'); const tick = () => { const el = document.getElementById('mb-earlier-loading'); if (!el || window.__coral.boardCounts().notLoaded === 0 && el.hidden) { window.__pillDone = true; return; }
                if (!el.hidden) { const r = el.getBoundingClientRect(), b = c.getBoundingClientRect(), lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.6;
                    el.style.pointerEvents = 'auto'; const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); el.style.pointerEvents = ''; /* the pill takes no clicks, and a hit test skips it: let it be hit for this one test of what is drawn on top */ s.push({ text: el.textContent.trim(), over: !!top && !!top.closest('.mb-earlier-loading'), under: top ? (top.className || top.tagName).toString().slice(0, 60) : null, l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height, lh, boxT: b.top, boxB: b.bottom, vw: innerWidth, st: Math.round(c.scrollTop), sh: c.scrollHeight }); }
                setTimeout(tick, 20); }; window.__pillDone = false; setTimeout(tick, 20); return true; })()`);
            await ev(`document.querySelector('#mb-tools .list-bar-more-btn').click(); true`);
            await waitFor(`[...document.querySelectorAll('#mb-tools .list-bar-more-menu [role=menuitem]')].some(x => /Jump to first/.test(x.textContent))`, `${label}: the More menu`, { timeout: 5000 });
            await ev(`[...document.querySelectorAll('#mb-tools .list-bar-more-menu [role=menuitem]')].find(x => /Jump to first/.test(x.textContent)).click(); true`);
            await waitFor(`!document.getElementById('mb-earlier-loading').hidden && /\\d/.test(document.getElementById('mb-earlier-loading').textContent)`, `${label}: the pill counts`, { timeout: 8000 }).catch(() => {});
            await shot(`earlier-progress-${label.replace(/ /g, '-').toLowerCase()}`);
            await waitFor(`window.__pillDone === true`, `${label}: every page loaded and drawn`, { timeout: 60000 });
            const s = await ev(`window.__pillSamples`), at = label;
            const counts = s.map(x => /(\d[\d,]*) of (\d[\d,]*)/.exec(x.text)).filter(Boolean).map(m => [Number(m[1].replace(/,/g, '')), Number(m[2].replace(/,/g, ''))]);
            check(s.length > 0 && s.every(x => /^Loading earlier messages…/.test(x.text)), `${at}: the pill says "Loading earlier messages…" while the pages come: ${JSON.stringify([...new Set(s.map(x => x.text))].slice(0, 4))}`);
            const steps = [...new Set(counts.map(c => c[0]))];
            check(counts.length > 0 && counts.every(c => c[1] === left) && steps.length >= 3 && steps.every((x, i) => i === 0 || x > steps[i - 1]) && steps[steps.length - 1] <= left,
                `${at}: it counts the earlier messages loaded, up by page, out of the ${left} not loaded: ${JSON.stringify(steps.slice(0, 15))} of ${JSON.stringify([...new Set(counts.map(c => c[1]))])}`);
            check(s.every(x => x.h <= x.lh * 1.5 + 6), `${at}: the pill is one line: heights ${JSON.stringify([...new Set(s.map(x => Math.round(x.h)))])}`);
            check(s.every(x => x.l >= 0 && x.r <= x.vw && x.t >= x.boxT - 1 && x.b <= x.boxB + 1), `${at}: the pill is on screen, over the box of the messages: ${JSON.stringify(s.find(x => !(x.l >= 0 && x.r <= x.vw && x.t >= x.boxT - 1 && x.b <= x.boxB + 1)) || {})}`);
            const atEnd = x => view === 'table' ? x.b >= x.boxB - 16 : x.t <= x.boxT + 16; // the Table's earlier posts come in at the bottom, the Chat's at the top
            check(s.every(atEnd), `${at}: the pill is at the ${view === 'table' ? 'bottom' : 'top'} of the box, where the earlier posts come in: ${JSON.stringify(s.filter(x => !atEnd(x)).slice(0, 1).map(x => ({ t: Math.round(x.t), b: Math.round(x.b), boxT: Math.round(x.boxT), boxB: Math.round(x.boxB) })))}`);
            check(s.every(x => x.over), `${at}: the pill is drawn over the rows and the day line, not under them: ${JSON.stringify([...new Set(s.filter(x => !x.over).map(x => x.under))].slice(0, 3))}`);
            check(s.every(x => x.st === before.st && x.sh === before.sh), `${at}: nothing moves while the pages come (the scroll and the rows stay; the pill takes no room): ${JSON.stringify({ before, during: [...new Set(s.map(x => x.st + '/' + x.sh))].slice(0, 5) })}`);
            const after = await ev(`(() => { const el = document.getElementById('mb-earlier-loading'); return { hidden: el.hidden, shown: el.getClientRects().length > 0, counts: window.__coral.boardCounts() }; })()`);
            check(after.hidden && !after.shown && after.counts.notLoaded === 0 && after.counts.shown === after.counts.total, `${at}: once the board is drawn the pill is gone and every message is there: ${JSON.stringify(after)}`);
        }
        assert.deepEqual(problems, [], 'Loading earlier progress:\n  ' + problems.join('\n  '));
        console.log('PASS Jump to first counts the earlier messages as they load, on one line, nothing moving, gone once drawn, at the bottom in the Table and the top in the Chat (Table 1280 dark, 390 light; Chat 1280 light)');
    } finally {
        try { await Fetch.disable(); } catch (e) {}
        try { await ev(`localStorage.removeItem('coral.board.view'); true`); } catch (e) {}
        try { if (launchAcked) await restoreLaunchNotice(ev); } catch (e) {}
        try { await removeBoards(ev, [B]); } catch (e) {}
        try { await client.close(); } catch (e) {}
    }
})().catch(e => { console.error(e); process.exit(1); });
