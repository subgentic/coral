// Task #22910 (UI/UX's SHOULD on task #22879, and the Operator's own shot: "Technical …"): a usage-limited agent's name is as whole as the same agent's name when it is not limited.
// The "Usage limit" pill no longer sits on the name's line, where it cut "Technical Writer" to "Tec…"; it starts line 2, before the reset words. Phone rows keep their one amber
// "Limit · resets <time>" line under the name. Measured in the Team view at 1280 and 390: the same agent rendered limited and then not limited. TZ=UTC, invented data;
// CORAL_SCREENSHOT_DIR saves a shot of each width and theme (taken before the checks, so a red base still gives its before shot).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { framesJs } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const now = new Date(); now.setUTCHours(12, 0, 0, 0);
    const limit = { kind: 'usage_limit', vendor: 'gemini', reset_at: new Date(now.getTime() + 3 * 3600e3).toISOString() };
    const row = (id, name, team, extra = {}) => ({ session_id: id, name, display_name: name, agent_type: 'claude', working_directory: '/work/' + team, working: false, sleeping: false, done: false, awaiting_user: false, board_project: team, ...extra });
    const rows = on => [
        row('lead', 'Lead Developer', 'coral-go-team', { working: true }),
        row('writer', 'Technical Writer', 'coral-go-team', { agent_type: 'gemini', ...(on ? { blocked: limit } : {}) }),
        row('solo', 'Research Assistant', 'solo-team', { agent_type: 'gemini', ...(on ? { blocked: limit } : {}) }),
    ];
    const shots = process.env.CORAL_SCREENSHOT_DIR;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'UTC' });
        for (const [width, mobile, root] of [[1280, false, '#live-sessions-list'], [390, true, '#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await waitFor(`document.querySelectorAll('${root} .empty-launch').length===3`, 'the empty list shows its launch cards');
            await ev(`localStorage.removeItem('coral-usage-limit-dismissed');localStorage.setItem('coral-agent-grouping','team');localStorage.setItem('coral-group-by-team','true');(()=>{const start=performance.now();Date.now=()=>${now.getTime()}+performance.now()-start;return true})()`);
            const paint = on => ev(`(()=>{T.state.liveSessions=${JSON.stringify(rows(on))};T.render.renderLiveSessions(T.state.liveSessions);return true})()`);
            const measure = id => ev(`(() => { const r = document.querySelector('${root} [data-session-id="${id}"]'), name = r.querySelector('.session-label-name'), line1 = r.querySelector('.session-name-row').getBoundingClientRect();
                const pill = [...r.querySelectorAll('.session-state-pill')].find(e => e.getClientRects().length), p = pill?.getBoundingClientRect();
                return { state: r.dataset.state, width: Math.round(name.getBoundingClientRect().width), cut: [name, ...name.querySelectorAll('span')].some(e => e.scrollWidth > e.clientWidth + 1), // a split name's head ("Resear…") counts too
                    tag: [...r.querySelectorAll('.usage-limit-vendor')].filter(e => e.getClientRects().length).map(e => ({ text: e.textContent.trim(), cut: e.scrollWidth > e.clientWidth + 1 })), pill: pill ? { text: pill.textContent.trim(), onLine1: p.top < line1.bottom - 1 } : null,
                    detail: r.querySelector('.usage-limit-detail')?.textContent.trim() || '', status: r.querySelector('.session-status-line')?.textContent.trim() || '' }; })()`);
            await ev(`T.state.cloud=false; true`);
            await paint(false);
            if (!mobile) await require('./helpers/expand_desktop_teams')(ev);
            else await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await ev(framesJs(3));
            const plain = { writer: await measure('writer'), solo: await measure('solo') };
            await paint(true);
            await waitFor(`document.querySelector('${root} [data-session-id="writer"]')?.dataset.state==='usage_limit'`, `${width}: the limited rows`); await ev(framesJs(3));
            for (const theme of ['light', 'dark']) {
                await ev(`import((window.__coralStatic||'/static/')+'settings_core.js').then(m=>m.applyTheme('${theme}'))`); await ev(framesJs(3));
                if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/limit-name-${width}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            }
            for (const id of ['writer', 'solo']) {
                const m = await measure(id), tag = `${width}: ${id}: `;
                assert.equal(m.state, 'usage_limit', tag + 'the row is limited');
                assert.ok(!plain[id].cut, tag + `the unlimited name is whole: ${JSON.stringify(plain[id])}`);
                assert.ok(!m.cut && Math.abs(m.width - plain[id].width) <= 1, tag + `the limited name is as wide as the same agent's unlimited name, not cut by the pill: ${JSON.stringify({ limited: m, plain: plain[id] })}`);
                assert.ok(m.tag.every(t => !t.cut), tag + `a vendor tag that is drawn is whole, never cut to "Ger": ${JSON.stringify(m)}`);
                if (mobile) assert.match(m.status, /^Limit · resets 15:00$/, tag + `the phone row keeps its amber limit line under the name: ${JSON.stringify(m)}`);
                else {
                    assert.ok(m.pill && !m.pill.onLine1 && m.pill.text === 'Usage limit', tag + `the "Usage limit" pill starts line 2, not the name's line: ${JSON.stringify(m)}`);
                    assert.equal(m.detail, 'Resets at 15:00 · in 3 h', tag + `followed by the reset words: ${JSON.stringify(m)}`);
                }
            }
        }
        console.log('usage_limit_name_width_browser: ok');
    } finally { try { client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
