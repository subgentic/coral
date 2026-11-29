// A branch row opens (#17543, walk 77 H1/L17): the row's button shows the commits the branch has over the base and the files they change, read when it is pressed, and the row names its agents
// by what the server calls them. The server's answers are stood in (the real git reads are pinned in the Go tests); 1280 and 390 px.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTheme } = require('./helpers/contrast');
const { connect } = require('./agent_view_harness');
const { safePaused } = require('./helpers/paused');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const boards = [];
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, {method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${JSON.stringify(JSON.stringify(body))}}).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await client.Fetch.enable({ patterns: [{ urlPattern: '*/branches*' }] });
        const seen = [];
        const repo = { remote: { host: 'github.com', owner: 'acme', name: 'harbor-web' }, base: 'main', more: 0, at: new Date().toISOString(), remote_unknown: false, ask: { name: 'beta77-repo', session_id: 'sess-1', agent_type: 'claude' },
            worktrees: [{ branch: 'main', head: 'aaaaaaaaaaaa', ahead: 0, behind: 0, changed: 0, untracked: 0, main: true }, { branch: 'feature/stopwatch', head: 'bbbbbbbbbbbb', ahead: 1, behind: 0, changed: 2, untracked: 0, last_commit: new Date(Date.now() - 6 * 60000).toISOString(), pr: { number: 418, state: 'open', checks: 'passing' }, agents: [{ name: 'Designer', session_id: 'sess-2' }, { name: 'Developer 2', session_id: 'sess-1', agent_type: 'claude' }] }] };
        safePaused(client, async e => {
            const path = new URL(e.request.url).pathname;
            const json = (code, o) => client.Fetch.fulfillRequest({ requestId: e.requestId, responseCode: code, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(o)).toString('base64') });
            if (path.endsWith('/branches/detail')) { seen.push(new URL(e.request.url).searchParams.get('head')); await json(200, { base: 'main', commits: [{ id: 'bbbbbbbbbbbb', author: 'rich', at: '2026-11-14T10:00:00Z', subject: 'Add the stopwatch', added: 40, removed: 2 }], files: [{ path: 'stopwatch.html', added: 40, removed: 2 }] }); }
            else if (path.endsWith('/branches')) await json(200, { available: true, repos: [repo] });
            else await client.Fetch.continueRequest({ requestId: e.requestId });
        });
        const board = 'branches-detail-' + Date.now().toString(36); boards.push(board);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        assert.equal((await api('POST', `/api/board/${board}/subscribe`, { subscriber_id: 'Orchestrator', job_title: 'Orchestrator' })).status, 200);
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            seen.length = 0;
            await Page.navigate({ url: BASE + `/team/${board}/branches` }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await waitFor(`document.querySelectorAll('#team-panel-branches .branches-row').length === 2`, `${w}: the rows`, 4000);
            const rowText = await ev(`document.querySelectorAll('#team-panel-branches .branches-row')[1].textContent`);
            assert.ok(await ev(`[...document.querySelectorAll('#team-panel-branches .branches-row:nth-child(2) .branches-stack [aria-label]')].some(n => n.getAttribute('aria-label') === 'Developer 2')`), `${w}: the avatar names its agent without a duplicate Agents line`);
            assert.ok(!/Agents:|open · checks passing/.test(rowText), `${w}: no duplicate context`);
            assert.ok(await ev(`!document.querySelector('#team-panel-branches .branches-row .branches-detail-body:not([hidden])')`), `${w}: closed until pressed`);
            await ev(`document.querySelectorAll('#team-panel-branches .branches-row')[1].querySelector('.ir-fold').click(); true`);
            await waitFor(`/Add the stopwatch/.test(document.getElementById('team-panel-branches').textContent)`, `${w}: the commit is listed`, 4000);
            const t = await ev(`document.querySelectorAll('#team-panel-branches .branches-row')[1].querySelector('.branches-detail-body').textContent`);
            assert.doesNotMatch(t, /commit over main|file changed/, `${w}: one list of commits, no 'commit over' or 'file changed' blocks (mock v4)`);
            assert.match(t, /bbbbbbb\s*Add the stopwatch\s*\+40\s.2/, `${w}: a row per commit: id, subject, +N -N`);
            assert.deepEqual(await ev(`(() => { const u = document.querySelectorAll('#team-panel-branches .branches-row')[1].querySelector('.branches-detail-body > ul.branches-commits'); return u ? [u.children.length, parseFloat(getComputedStyle(u).borderTopWidth)] : null; })()`), [1, 1], `${w}: the list itself is the one bordered box`);
            const line = await ev(`(() => { const r = document.querySelectorAll('#team-panel-branches .branches-row')[1], p = document.querySelector('#team-panel-branches'), vis = e => [...e.querySelectorAll('*')].reduce((a, n) => a, e.innerText); return { copy: r.querySelector('.ir-context').innerText.trim(), time: r.querySelector('.ir-time').innerText.trim(), remote: p.querySelector('.branches-remote').innerText.trim(), base: p.querySelector('.branches-base').innerText.trim() }; })()`);
            assert.equal(line.copy, '1 commit ahead · 2 uncommitted', `${w}: the row's line leaves out zero parts: ${line.copy}`);
            assert.match(line.time, /^6m ago$|^6 min/, `${w}: the row says when its branch last changed: ${line.time}`);
            assert.equal(line.remote, mobile ? 'acme/harbor-web' : 'harbor-web', `${w}: the repository line`);
            assert.equal(line.base, mobile ? 'vs main' : 'Counted against main', `${w}: the base line`);
            assert.deepEqual(seen, ['bbbbbbbbbbbb'], `${w}: asked once for that branch's head`);
            assert.equal(await ev(`document.querySelectorAll('#team-panel-branches .branches-row')[1].querySelector('.ir-fold').getAttribute('aria-expanded')`), 'true');
            const design = await ev(`(() => { const p = document.querySelector('#team-panel-branches'), rows = [...p.querySelectorAll('.branches-row')], r = rows[1], box = r.querySelector('.branches-detail-body'); return {
                mono: getComputedStyle(r.querySelector('.ir-name')).fontFamily,
                badge: r.querySelector('.ir-badge').textContent,
                icon: getComputedStyle(r.querySelector('.ir-kind')).color,
                status: getComputedStyle(r.querySelector('.ir-status .chip')).color,
                clean: rows[0].querySelector('.ir-status').textContent,
                bordered: parseFloat(getComputedStyle(box.querySelector('ul')).borderTopWidth) >= 1,
                overlap: getComputedStyle(r.querySelector('.branches-stack > :nth-child(2)')).marginLeft,
                copy: r.getAttribute('aria-label'),
                count: p.querySelector('.branches-count').textContent,
                toolbar: !!p.querySelector('.branches-tools .branches-refresh'),
                badgeMargin: parseFloat(getComputedStyle(r.querySelector('.ir-badge')).marginLeft),
                filterRadius: parseFloat(getComputedStyle(p.querySelector('.branches-filters')).borderTopLeftRadius),
                refreshGap: Math.abs(p.querySelector('.branches-refresh').getBoundingClientRect().right - p.querySelector('.branches-list').getBoundingClientRect().right),
                refreshBorder: parseFloat(getComputedStyle(p.querySelector('.branches-refresh')).borderTopWidth)
            }; })()`);
            assert.match(design.mono, /mono/i); assert.equal(design.badge, 'PR #418'); assert.equal(design.clean, 'Clean');
            assert.equal(design.icon, design.status, 'branch icon uses its semantic passing colour');
            assert.ok(design.bordered); assert.equal(design.overlap, '-6px'); assert.equal(design.count, '2 worktrees'); assert.ok(design.toolbar);
            assert.equal(design.badgeMargin, 0, 'wrapped badge aligns with the branch name');
            assert.ok(design.filterRadius > 0, 'filter group has rounded corners');
            assert.ok(design.refreshGap < 1, 'Refresh aligns with the card right edge');
            assert.ok(design.refreshBorder >= 1, 'Refresh is a bordered secondary button');
            if (!mobile) {
                await ev(`document.querySelector('#team-panel-branches [data-filter="dirty"]').click(); true`);
                await waitFor(`document.querySelectorAll('#team-panel-branches .branches-row').length === 1`, 'Uncommitted filter');
                await ev(`document.querySelector('#team-panel-branches [data-filter="all"]').click(); true`);
                await waitFor(`document.querySelectorAll('#team-panel-branches .branches-row').length === 2`, 'All filter');
                await ev(`(() => { const input = document.querySelector('.branches-search'); input.value = 'stopwatch'; input.dispatchEvent(new Event('input')); return true; })()`);
                await waitFor(`document.querySelectorAll('#team-panel-branches .branches-row').length === 1`, 'branch search');
                await ev(`document.querySelector('.branches-refresh').click(); true`);
                await waitFor(`document.querySelectorAll('#team-panel-branches .branches-row').length === 1 && document.querySelector('.branches-search').value === 'stopwatch'`, 'refresh preserves search');
                await ev(`(() => { const input = document.querySelector('.branches-search'); input.value = ''; input.dispatchEvent(new Event('input')); return true; })()`);
                await waitFor(`document.querySelectorAll('#team-panel-branches .branches-row').length === 2`, 'search cleared');
            }
            assert.ok(await ev(`document.documentElement.scrollWidth <= window.innerWidth`), `${w}: no sideways scroll`);
        }
        // Visual contract fixture: all four semantic states from the approved Team mock v4.
        repo.worktrees = [
            { branch: 'feat/promo-validation', last_commit: new Date(Date.now() - 6 * 60000).toISOString(), head: 'bbbbbbbbbbbb', ahead: 3, behind: 0, changed: 2, untracked: 0, pr: { number: 418, state: 'open', checks: 'passing', review: 'approved' }, agents: [{ name: 'API Builder' }, { name: 'UI Designer' }] },
            { branch: 'fix/edge-purge-retry', last_commit: new Date(Date.now() - 48 * 60000).toISOString(), head: 'cccccccccccc', ahead: 2, behind: 0, changed: 0, untracked: 0, pr: { number: 412, state: 'open', checks: 'failing', review: 'review_required' }, agents: [{ name: 'API Builder' }, { name: 'QA Scout' }] },
            { branch: 'feat/recovery-email-sink', last_commit: new Date(Date.now() - 19 * 60000).toISOString(), head: 'dddddddddddd', ahead: 1, behind: 0, changed: 1, untracked: 0, pr: { number: 421, state: 'open', draft: true }, agents: [{ name: 'Release Pilot' }] },
            { branch: 'main', last_commit: new Date(Date.now() - 1440 * 60000).toISOString(), head: 'aaaaaaaaaaaa', main: true, ahead: 0, behind: 0, changed: 0, untracked: 0, agents: [{ name: 'Orchestrator' }] }
        ];
        for (const w of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: w === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: w === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: w === 390 });
            await Page.navigate({ url: BASE + `/team/${board}/branches` }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`document.querySelectorAll('#team-panel-branches .branches-row').length === 4`, 'four semantic branch states');
            assert.equal(await ev(`document.querySelector('.branches-tone-blue .ir-status').textContent`), 'Draft PR');
            assert.equal(await ev(`document.querySelector('.branches-tone-red .ir-badge').textContent`), 'PR #412');
            await ev(`document.querySelector('.branches-row .ir-fold').click(); true`);
            await waitFor(`!!document.querySelector('.branches-detail-body .branches-stats')`, 'expanded diff card');
            if (process.env.CORAL_SCREENSHOT_DIR) {
                fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true });
                for (const theme of ['dark', 'light']) {
                    await setTheme(ev, theme);
                    fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/branches-${w}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
                    if (w === 1280) {
                        const pt = await ev(`(() => { const r = document.querySelectorAll('.branches-row')[1].getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 12 }; })()`);
                        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', ...pt });
                        fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/branches-${w}-${theme}-hover.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
                        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1, y: 1 });
                    }
                }
            }
        }
        console.log('\nPASS a branch row opens to its commits and files');
    } finally { await removeBoards(ev, boards).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
