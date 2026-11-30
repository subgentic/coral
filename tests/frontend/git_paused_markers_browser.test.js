// #13092: a folder whose live git updates are paused (#13079) says so where its change count is shown, with the last count and where to turn the updates on again: the folder group's badge in the
// sidebar and the session card's tooltip. The agent header says only repo : branch, none of the git state (task #23179, the Operator). A folder that is not paused is as it was. Drives Chrome over CDP; the live list is the page's mock.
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
        // the agent header and the terminal header (task #23179, the Operator: "I don't want any of that info up there"): only repo : branch, no worktree tag, no ahead/behind, no uncommitted count, no paused marker; that is in the status panel and Files. 1280 and 390, both themes
        const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        for (const [w, mobile] of [[1280, false], [390, true]]) for (const theme of ['dark', 'light']) {
            const tag = `${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => { const m = await import(${S} + 'settings_core.js'); m.clearCustomThemeVars && m.clearCustomThemeVars(); m.applyTheme(${JSON.stringify(theme)}); window.__m.add('gp-agent', 'G', 4, { sleeping: false, session_id: 'gp-sid' }); return true; })()`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.session_id === 'gp-sid')`, tag + ': the agent', 8000);
            await ev(`window.selectLiveSession('gp-agent', 'claude', 'gp-sid', 'local'); true`);
            await waitFor(`!!document.getElementById('terminal-header-label') && document.getElementById('terminal-header-label').textContent.length > 0`, tag + ': the header', 8000);
            await ev(`T.render.updateSessionBranch('feat/header', 'subgentic/coral', { is_worktree: true, base_branch: 'main', ahead: 2, behind: 1, dirty: 10, paused: { changes: 4, took_ms: 3200 } }); true`);
            const hdr = await ev(`['terminal-header-branch', 'session-branch'].map(id => { const host = document.getElementById(id); return host && { id, extra: [...host.querySelectorAll('.branch-git-state, [class^="gs-"], [class*=" gs-"]')].map(n => n.className + ':' + n.textContent.trim()), text: host.textContent.replace(/\\s+/g, ' ').trim() }; }).filter(Boolean)`);
            assert.equal(hdr.length, 2, `${tag}: both headers have their branch chip: ${JSON.stringify(hdr)}`);
            for (const h of hdr) {
                assert.deepEqual(h.extra, [], `${tag} ${h.id}: no git-state summary in the header (worktree, ahead/behind, uncommitted, paused): ${JSON.stringify(h)}`);
                assert.equal(h.text, 'subgentic/coral : feat/header', `${tag} ${h.id}: the header says only repo : branch: ${JSON.stringify(h)}`);
            }
            await shot(`git-header-${tag}`);
        }
        console.log('PASS');
    } finally { try { client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
