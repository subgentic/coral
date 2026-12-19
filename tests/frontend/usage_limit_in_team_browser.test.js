// Task #22879 (the Operator's report, 2026-11-30: "the gemini agent ... is being pushed out of the team grouping"): an agent waiting for a usage limit to reset stays in its own team's group,
// in its normal place, with its "Usage limit" pill and its reset line (on line 2 since task #22910). There is no separate "Waiting for a usage limit to reset" section. A team whose only agent is limited keeps
// its heading. The dismissable summary of task #21676 stays above the list. Walked in the Team view at 1280 and 390, light and dark (TZ=UTC, invented data); CORAL_SCREENSHOT_DIR saves a shot of each.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { framesJs } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const now = new Date(); now.setUTCHours(12, 0, 0, 0);
    const reset = new Date(now.getTime() + 3 * 3600e3).toISOString();
    const row = (id, name, team, extra = {}) => ({ session_id: id, name, display_name: name, agent_type: 'claude', working_directory: '/work/' + team, working: false, sleeping: false, done: false, awaiting_user: false, board_project: team, ...extra });
    const limit = { kind: 'usage_limit', vendor: 'gemini', reset_at: reset };
    const rows = [
        row('lead', 'Lead Developer', 'coral-go-team', { working: true }),
        row('qa', 'QA Reviewer', 'coral-go-team', { awaiting_user: true, done: true }),
        row('writer', 'Technical Writer', 'coral-go-team', { agent_type: 'gemini', blocked: limit }),
        row('link', 'Windows Link', 'windows-link', { working: true }),
        row('solo', 'Researcher', 'solo-team', { agent_type: 'gemini', blocked: limit }),
    ];
    const shots = process.env.CORAL_SCREENSHOT_DIR;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'UTC' });
        for (const [width, mobile, root] of [[1280, false, '#live-sessions-list'], [390, true, '#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await waitFor(`document.querySelectorAll('${root} .empty-launch').length===3`, 'the empty list shows its launch cards');
            await ev(`localStorage.removeItem('coral-usage-limit-dismissed');localStorage.setItem('coral-agent-grouping','team');localStorage.setItem('coral-group-by-team','true');true`);
            await ev(`(()=>{const start=performance.now();Date.now=()=>${now.getTime()}+performance.now()-start;T.state.liveSessions=${JSON.stringify(rows)};T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            if (!mobile) {
                await waitFor(`document.querySelectorAll('${root} .desktop-team-fold').length >= 3`, `${width}: the team rows`);
                await ev(`(() => { while (document.querySelector('${root} .desktop-team-fold[aria-expanded="false"]')) document.querySelector('${root} .desktop-team-fold[aria-expanded="false"]').click(); return true; })()`);
            }
            await waitFor(`document.querySelector('${root} [data-session-id="writer"]')?.dataset.state==='usage_limit' && !!document.querySelector('${root} .usage-limit-summary')`, `${width}: the limited rows and the summary`);
            for (const theme of ['light', 'dark']) {
                await ev(`import((window.__coralStatic||'/static/')+'settings_core.js').then(m=>m.applyTheme('${theme}'))`); await ev(framesJs(3));
                if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/limit-in-team-${width}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            }
            // which team each row sits in: the team row (desktop) or team group (phone) that holds it, named by its header
            const at = await ev(`(() => { const out = {}; for (const li of document.querySelectorAll('${root} li[data-session-id]')) out[li.dataset.sessionId] = li.closest('li.desktop-team-row')?.querySelector('.desktop-team-head strong')?.textContent.trim() ?? li.closest('li.session-team-group')?.querySelector(':scope > .session-group-header')?.dataset.groupName ?? null;
                const headers = [...document.querySelectorAll('${root} li.desktop-team-row .desktop-team-head strong')].map(e => e.textContent.trim());
                if (!headers.length) headers.push(...[...document.querySelectorAll('${root} li.session-team-group > .session-group-header')].map(h => h.dataset.groupName));
                return { team: out, heading: !!document.querySelector('${root} .usage-limit-heading'), headers, order: [...document.querySelectorAll('${root} li[data-session-id]')].map(li => li.dataset.sessionId) }; })()`);
            assert.ok(!at.heading, `${width}: no separate "Waiting for a usage limit to reset" section: ${JSON.stringify(at)}`);
            assert.equal(at.team.writer, 'coral-go-team', `${width}: Technical Writer (limited) is inside its team's group, not pushed out of it: ${JSON.stringify(at)}`);
            assert.equal(at.team.lead, 'coral-go-team', `${width}: its teammates are in the same group: ${JSON.stringify(at)}`);
            assert.equal(at.team.solo, 'solo-team', `${width}: a team whose only agent is limited keeps its heading: ${JSON.stringify(at)}`);
            assert.ok(at.headers.includes('solo-team') && at.headers.includes('windows-link'), `${width}: every team has its heading: ${JSON.stringify(at.headers)}`);
            const w = await ev(`(() => { const r = document.querySelector('${root} [data-session-id="writer"]'); return { state: r.dataset.state, text: r.textContent.replace(/\\s+/g, ' ').trim(), detail: r.querySelector('.usage-limit-detail')?.textContent.trim() || '', status: r.querySelector('.session-status-line')?.textContent.trim() || '', shown: [...r.querySelectorAll('.session-status-line, .usage-limit-detail, .session-state-pill')].filter(e => e.getClientRects().length && e.getBoundingClientRect().height > 0).map(e => e.className) }; })()`);
            assert.equal(w.state, 'usage_limit', `${width}: the row keeps its usage-limit state`);
            if (mobile) { assert.match(w.status, /^Limit · resets 15:00$/, `${width}: the phone row keeps its compact limit line: ${JSON.stringify(w)}`); assert.ok(w.shown.some(c => /session-status-line/.test(c)), `${width}: and the line is drawn, not hidden by the grouped-row rule: ${JSON.stringify(w)}`); }
            else { assert.match(w.text, /Usage limit ?Resets at 15:00/, `${width}: the row keeps its "Usage limit" pill, on line 2 before the reset words (task #22910): ${JSON.stringify(w)}`); assert.equal(w.detail, 'Resets at 15:00 · in 3 h', `${width}: and its reset line: ${JSON.stringify(w)}`); assert.ok(w.shown.some(c => /usage-limit-detail/.test(c)) && w.shown.some(c => /session-state-pill/.test(c)), `${width}: both are drawn: ${JSON.stringify(w)}`); }
            assert.match(await ev(`document.querySelector('${root} .usage-limit-summary').textContent`), /2 Gemini agents/, `${width}: the dismissable summary (task #21676) stays, naming the vendor`);
        }
        console.log('usage_limit_in_team_browser: ok');
    } finally { try { client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
