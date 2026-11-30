// #13092: a folder whose live git updates are paused (#13079) says so where its change count is shown, with the last count and where to turn the updates on again: the agent header's git chip, the folder group's badge in the
// sidebar and the session card's tooltip. A folder that is not paused is as it was. Drives Chrome over CDP; the live list is the page's mock.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const S = `(window.__coralStatic || '/static/')`;
        const html = await ev(`(async () => {
            const m = await import(${S} + 'session_state.js');
            const paused = m._gitStateSummary({ is_worktree: false, base_branch: '', ahead: 0, behind: 0, dirty: 3, paused: { changes: 35000, took_ms: 3200 } });
            const plain = m._gitStateSummary({ is_worktree: false, base_branch: 'main', ahead: 1, behind: 0, dirty: 3 });
            const clean = m._gitStateSummary({ is_worktree: false, base_branch: 'main', ahead: 0, behind: 0, dirty: 0, paused: { changes: 20, took_ms: 2500 } });
            return { paused, plain, clean };
        })()`);
        assert.match(html.paused, /●3</, `the chip keeps the uncommitted count (3): ${html.paused}`);
        assert.ok(!/●35000/.test(html.paused), `and does not show the comparison's total as uncommitted files: ${html.paused}`);
        assert.match(html.paused, /class="gs-paused"[^>]*>paused</, `the paused marker is the one word, no file count or sentence (task #23179, the Operator: too much at the top): ${html.paused}`);
        assert.match(html.paused, /title="[^"]*35000 files in the comparison[^"]*"/, `its tooltip keeps the comparison's count: ${html.paused}`);
        assert.ok(html.paused.includes('Refresh') && html.paused.includes('Turn on live updates'), `its hover words say where to go: ${html.paused}`);
        assert.ok(!/gs-paused/.test(html.plain) && /●3/.test(html.plain), `a folder that is not paused is as it was: ${html.plain}`);
        // UI Reviewer's MUST: a clean worktree (dirty 0) with a comparison total is not given uncommitted files
        assert.ok(!/gs-dirty/.test(html.clean) && !/uncommitted/.test(html.clean), `a clean worktree shows no uncommitted count: ${html.clean}`);
        assert.match(html.clean, /class="gs-paused"[^>]*>paused</, `only the paused marker: ${html.clean}`);
        assert.match(html.clean, /title="[^"]*20 files in the comparison/, `its total in the tooltip: ${html.clean}`);
        // the sidebar's folder group badge
        await ev(`(() => { localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.agents = {};
            window.__m.add('pausedrepo', 'P', 2, { sleeping: false, session_id: 'pm-1-id' }); window.__m.add('plainrepo', 'Q', 2, { sleeping: false, session_id: 'pm-2-id' });
            window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => { const e = window.__m.entry(a);
                return a.session_id === 'pm-1-id' ? { ...e, changed_file_count: 4, git_state: { is_worktree: false, base_branch: '', ahead: 0, behind: 0, dirty: 4, paused: { changes: 35000, took_ms: 3200 } } } : { ...e, changed_file_count: 2 }; })); return true; })()`);
        await waitFor(`document.querySelectorAll('#live-sessions-list .group-changes').length >= 2`, 'the folder groups draw their badges', 10000);
        const badges = await ev(`[...document.querySelectorAll('#live-sessions-list .group-changes')].map(b => ({ text: b.textContent.trim(), cls: b.className, title: b.title }))`);
        const pausedBadge = badges.find(b => /paused/.test(b.text));
        assert.ok(pausedBadge, `the paused folder's group badge says paused: ${JSON.stringify(badges)}`);
        assert.match(pausedBadge.title, /Refresh or Turn on live updates/, `with where to turn it on: ${pausedBadge.title}`);
        assert.ok(badges.some(b => /^2 changed$/.test(b.text) && !/paused/.test(b.cls)), `and the other folder is as it was: ${JSON.stringify(badges)}`);
        // the agent header itself (task #23179): paused is one short muted word beside the counts, not an italic sentence; focusable, its help in the tooltip and the name; the branch keeps the width. 1280 and 390, both themes
        const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        for (const [w, mobile] of [[1280, false], [390, true]]) for (const theme of ['dark', 'light']) {
            const tag = `${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => { const m = await import(${S} + 'settings_core.js'); m.clearCustomThemeVars && m.clearCustomThemeVars(); m.applyTheme(${JSON.stringify(theme)}); window.__m.add('gp-agent', 'G', 4, { sleeping: false, session_id: 'gp-sid' }); return true; })()`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.session_id === 'gp-sid')`, tag + ': the agent', 8000);
            await ev(`window.selectLiveSession('gp-agent', 'claude', 'gp-sid', 'local'); true`);
            await waitFor(`!!document.getElementById('terminal-header-label') && document.getElementById('terminal-header-label').textContent.length > 0`, tag + ': the header', 8000);
            await ev(`T.render.updateSessionBranch('HEAD', 'subgentic/coral', { is_worktree: false, base_branch: 'main', ahead: 0, behind: 0, dirty: 10, paused: { changes: 4, took_ms: 3200 } }, '63f86a6a01'); true`);
            const hdr = await ev(`(() => { const out = []; for (const id of ['terminal-header-branch', 'session-branch']) { const host = document.getElementById(id), p = host && host.querySelector('.gs-paused'); if (!p || !p.getClientRects().length) continue; const cs = getComputedStyle(p);
                out.push({ id, text: p.textContent.trim(), italic: cs.fontStyle, tab: p.tabIndex, title: p.title, label: p.getAttribute('aria-label'), w: Math.round(p.getBoundingClientRect().width) }); } return out; })()`);
            if (!hdr.length) { const shown = await ev(`!!document.querySelector('#terminal-header-branch:not([hidden]) .branch-git-state, #session-branch .branch-git-state')`); assert.ok(w < 640 || !shown, `${tag}: a header that draws the git line draws its paused marker`); await shot(`git-paused-header-${tag}`); continue; } // under 640 px the branch is in the Details card
            for (const p of hdr) {
                assert.ok(/^(paused)?$/.test(p.text) && p.text.length <= 6, `${tag} ${p.id}: the header's paused marker is one short word, no count or sentence: ${JSON.stringify(p)}`);
                assert.equal(p.italic, 'normal', `${tag} ${p.id}: not italic: ${JSON.stringify(p)}`);
                assert.ok(p.tab === 0 && /Refresh/.test(p.title) && /4 files in the comparison/.test(p.title) && /^Live updates paused\./.test(p.label), `${tag} ${p.id}: focusable, its help and count in the tooltip and its name: ${JSON.stringify(p)}`);
            }
            await shot(`git-paused-header-${tag}`);
        }
        console.log('PASS');
    } finally { try { client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
