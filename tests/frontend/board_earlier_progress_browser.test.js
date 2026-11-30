// Jump to first on a long board says how far it has got (task #23166, QA Engineer 2's SHOULD on task #23113): the pages are fetched before the board is drawn once, and
// while they come "Loading earlier messages… N of M" floats over the box, counting up by page, on one line, on screen and on top of the rows and the day line, taking no room (the rows and the scroll do not move),
// and it is gone once the board is drawn. A real board of 600 posts over the isolated server's API, each earlier page held back 250 ms so the wait can be watched:
// the Table at 1280 dark and 390 light, and the Chat at 1280 light (at its bottom pin when Jump to first is pressed). CORAL_SCREENSHOT_DIR=<dir> saves the pill.
// Where it floats (task #23178): the Table lists the newest first, so earlier posts arrive at the bottom and the pill is at the bottom of the box; the Chat keeps it at the top.
// An earlier page that fails (task #23178): one plain line with Retry in the pill's spot, taking no room; Retry loads the rest. Jump to first in the Table at 1280, and one scrolled-for page in the Chat at 390.
// With the notice up (task #23188): the post at the earlier end can be scrolled clear of it (the Chat's first Reply at 390 was under it), the Table's "N new messages" pill and Retry
// are both on top and do not overlap, and a screen reader hears the words once (the status line; on the notice they are hidden from it and Retry is named).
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
        let seen = 0, failOn = 0; // failOn: the earlier-page request (counted by seen) the network drops
        safePaused(client, async ({ requestId, request }) => { if (/[?&]before_id=/.test(request.url)) { seen++; if (failOn && seen === failOn) { failOn = 0; await Fetch.failRequest({ requestId, errorReason: 'Failed' }); return; } await new Promise(r => setTimeout(r, HOLD_MS)); } await Fetch.continueRequest({ requestId }); }); // sleep-ok: a slow earlier page is the thing under test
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
        // A page that does not come: the notice and Retry, in the pill's spot.
        for (const [label, w, h, mobile, theme, view, how] of [['Table 1280 dark, Jump to first', 1280, 800, false, 'dark', 'table', 'first'], ['Chat 390 light, a scrolled-for page', 390, 844, true, 'light', 'chat', 'page']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await ev(`(async () => { localStorage.setItem('coral.board.view', '${view}'); const sc = await import((window.__coralStatic || '/static/') + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme('${theme}'); return true; })()`);
            const loaded = Page.loadEventFired(); await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await loaded; await coralReady();
            await waitFor(`window.__coral && window.__coral.boardCounts && window.__coral.boardCounts().shown === 50 && document.querySelectorAll('#mb-messages > .mb-message').length >= 40`, `${label}: the newest page`, { timeout: 20000 });
            const at = label, shownBefore = await ev(`window.__coral.boardCounts().shown`);
            failOn = seen + (how === 'first' ? 3 : 1); // Jump to first: two pages come, the third does not
            if (how === 'first') {
                await ev(`document.querySelector('#mb-tools .list-bar-more-btn').click(); true`);
                await waitFor(`[...document.querySelectorAll('#mb-tools .list-bar-more-menu [role=menuitem]')].some(x => /Jump to first/.test(x.textContent))`, `${label}: the More menu`, { timeout: 5000 });
                await ev(`[...document.querySelectorAll('#mb-tools .list-bar-more-menu [role=menuitem]')].find(x => /Jump to first/.test(x.textContent)).click(); true`);
            } else await ev(`window.__coral.loadEarlierMessages(); true`);
            const ok = await waitFor(`(() => { const el = document.getElementById('mb-earlier-loading'); return !el.hidden && !!el.querySelector('button'); })()`, `${label}: the notice`, { timeout: 15000 }).then(() => true, () => false);
            await shot(`earlier-failed-${label.split(',')[0].replace(/ /g, '-').toLowerCase()}`);
            const n = await ev(`(() => { const el = document.getElementById('mb-earlier-loading'), c = document.getElementById('mb-messages'), r = el.getBoundingClientRect(), b = c.getBoundingClientRect(), btn = el.querySelector('button');
                const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.6, br = btn && btn.getBoundingClientRect(); const top = br && document.elementFromPoint((br.left + br.right) / 2, (br.top + br.bottom) / 2);
                return { hidden: el.hidden, text: el.textContent.trim(), btn: btn && btn.textContent.trim(), saidOnce: [...el.childNodes].every(x => x === btn || x.nodeType === 1 && x.getAttribute('aria-hidden') === 'true'), btnName: btn && (btn.getAttribute('aria-label') || btn.textContent.trim()), hit: !!top && top === btn, ariaHidden: el.getAttribute('aria-hidden'), said: document.getElementById('mb-earlier-status').textContent, pos: getComputedStyle(el).position,
                    l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height, bh: br && br.height, lh, boxT: b.top, boxB: b.bottom, vw: innerWidth, shown: window.__coral.boardCounts().shown }; })()`);
            check(ok && /^Couldn.t load earlier messages\./.test(n.text) && n.btn === 'Retry', `${at}: a failed page says so, with Retry, in the pill's spot: ${JSON.stringify({ text: n.text, btn: n.btn, hidden: n.hidden })}`);
            check(n.hit && n.ariaHidden === null && /Couldn.t load earlier/.test(n.said), `${at}: Retry can be pressed and the notice is read out: ${JSON.stringify({ hit: n.hit, ariaHidden: n.ariaHidden, said: n.said })}`);
            check(n.pos === 'absolute' && n.l >= 0 && n.r <= n.vw && n.t >= n.boxT - 1 && n.b <= n.boxB + 1 && n.h <= Math.max(n.lh * 1.5 + 6, (n.bh || 0) + 8), `${at}: one line, floating in the box (it takes no room): ${JSON.stringify({ pos: n.pos, l: n.l, r: n.r, t: n.t, b: n.b, h: n.h, boxT: n.boxT, boxB: n.boxB })}`);
            check(view === 'table' ? n.b >= n.boxB - 16 : n.t <= n.boxT + 16, `${at}: the notice is where the earlier posts come in (${view === 'table' ? 'bottom' : 'top'}): ${JSON.stringify({ t: n.t, b: n.b, boxT: n.boxT, boxB: n.boxB })}`);
            if (how === 'first') check(n.shown === shownBefore + 100, `${at}: the two pages that came are drawn: ${n.shown} shown, ${shownBefore} before`);
            check(n.saidOnce && /earlier messages/i.test(n.btnName || ''), `${at}: the words are said once (the status line), and Retry says what it retries: ${JSON.stringify({ saidOnce: n.saidOnce, btnName: n.btnName })}`);
            // The post at the earlier end (the Chat's first, the Table's last): scrolled to, it is clear of the notice, and the Chat's Reply on it can be pressed.
            const edge = await ev(`(async () => { const c = document.getElementById('mb-messages'), tb = c.classList.contains('mb-table'); c.scrollTop = tb ? c.scrollHeight : 0;
                await new Promise(r => setTimeout(r, 150)); /* sleep-ok: one layout after the scroll */ const rows = [...c.querySelectorAll(':scope > .mb-message')], row = tb ? rows[rows.length - 1] : rows[0];
                const reply = [...row.querySelectorAll('button')].find(b => /^Reply$/.test(b.textContent.trim()) && b.getClientRects().length > 0), t = reply || row.querySelector('.mb-row-toggle') || row, r = t.getBoundingClientRect();
                const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2), nr = document.getElementById('mb-earlier-loading').getBoundingClientRect();
                const apart = r.bottom <= nr.top || nr.bottom <= r.top || r.right <= nr.left || nr.right <= r.left; /* no part of it under the notice, not only its middle */
                return { id: row.dataset.messageId, what: reply ? 'Reply' : 'row', clear: !!hit && t.contains(hit) && apart, apart, under: hit ? (hit.className || hit.tagName).toString().slice(0, 60) : null, it: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], notice: [Math.round(nr.left), Math.round(nr.top), Math.round(nr.right), Math.round(nr.bottom)] }; })()`);
            check(edge.clear && (view === 'table' || edge.what === 'Reply'), `${at}: the ${view === 'table' ? 'last row' : 'first post\'s Reply'} at the earlier end can be reached, not under the notice: ${JSON.stringify(edge)}`);
            if (view === 'table') { // a post arrives while the reader is down at the earliest: the "N new messages" pill shows beside the notice
                assert.equal(await ev(`fetch('/api/board/${B}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'w', content: 'post new' }) }).then(r => r.status)`), 200);
                const pillUp = await waitFor(`(() => { const b = document.querySelector('.mb-new-pill-btn'); return !!b && !b.hidden && b.getClientRects().length > 0; })()`, `${label}: the new-messages pill`, { timeout: 20000 }).then(() => true, () => false);
                await shot(`earlier-failed-${label.split(',')[0].replace(/ /g, '-').toLowerCase()}-new-pill`);
                const both = await ev(`(() => { const a = document.querySelector('#mb-earlier-loading button'), p = document.querySelector('.mb-new-pill-btn'), on = e => { const r = e.getBoundingClientRect(), h = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return !!h && e.contains(h); };
                    const ra = document.getElementById('mb-earlier-loading').getBoundingClientRect(), rp = p.getBoundingClientRect(); return { retry: !!a && on(a), pill: on(p), overlap: !(ra.bottom <= rp.top || rp.bottom <= ra.top || ra.right <= rp.left || rp.right <= ra.left), notice: [Math.round(ra.top), Math.round(ra.bottom)], newPill: [Math.round(rp.top), Math.round(rp.bottom)] }; })()`);
                check(pillUp && both.retry && both.pill && !both.overlap, `${at}: Retry and the "N new messages" pill are both on top and apart: ${JSON.stringify({ pillUp, ...both })}`);
            }
            await ev(`(() => { const b = document.querySelector('#mb-earlier-loading button'); if (b) b.click(); return true; })()`);
            const want = how === 'first' ? `window.__coral.boardCounts().notLoaded === 0` : `window.__coral.boardCounts().shown >= ${shownBefore + 50}`;
            const back = await waitFor(`${want} && document.getElementById('mb-earlier-loading').hidden`, `${label}: Retry loads the rest`, { timeout: 60000 }).then(() => true, () => false);
            const end = await ev(`(() => { const el = document.getElementById('mb-earlier-loading'); return { hidden: el.hidden, button: !!el.querySelector('button'), failed: el.classList.contains('mb-earlier-failed'), counts: window.__coral.boardCounts() }; })()`);
            check(back && !end.button && !end.failed, `${at}: Retry loads ${how === 'first' ? 'the rest' : 'the page'} and the notice goes: ${JSON.stringify(end)}`);
        }
        assert.deepEqual(problems, [], 'Loading earlier progress:\n  ' + problems.join('\n  '));
        console.log('PASS Jump to first counts the earlier messages as they load, on one line, nothing moving, gone once drawn, at the bottom in the Table and the top in the Chat; a failed page says so with Retry, which loads the rest (Table 1280 dark, 390 light; Chat 1280 light, 390)');
    } finally {
        try { await Fetch.disable(); } catch (e) {}
        try { await ev(`localStorage.removeItem('coral.board.view'); true`); } catch (e) {}
        try { if (launchAcked) await restoreLaunchNotice(ev); } catch (e) {}
        try { await removeBoards(ev, [B]); } catch (e) {}
        try { await client.close(); } catch (e) {}
    }
})().catch(e => { console.error(e); process.exit(1); });
