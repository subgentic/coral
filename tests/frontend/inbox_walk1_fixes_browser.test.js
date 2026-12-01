// Task #23300 (beta walk 1, task #23289, on the v2.1.23 candidate): what a new user met in Needs you, Activity and Saved.
//  2. A saved board message names its team by the team's name, not the board id ("b-qli23gjru3"), and its avatar is who wrote it, not the team.
//  3. Saving a message is ONE Activity row, with the message's words, its team and who wrote it (it said only "a message" + "Saved").
//  4. Saved's Files view, empty, says where a file is saved from (mock v4: Save for later on a Needs you row; Artifacts rows have no Save).
//  5. A search that finds nothing waiting says where the words ARE ("1 in Activity", "1 in Artifacts", each opening that view with the search), and names
//     only the search: no "Try clearing the active Team, Goal, or Kind filter" when none is set.
//  7. A settings change in Activity names the setting by its label ("CLI paths"), not its key (cli_path_claude) under "a row in Needs you".
//  9. One row in Needs you is "1 item". 10. Activity's status chips are whole at 1280 ("Quill asked you to re" was cut). 11. The sidebar's Saved count follows a save at once.
// The real isolated server: a board renamed so its label is not its id, an agent (a terminal session) on it, its message, a file and a file for review. 1280 and 390, light and dark.
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const ts = Date.now().toString(36), B = 'w1-' + ts, LABEL = 'harbor-' + ts, Q = 'lampw' + ts, R = 'pierw' + ts, WHO = 'Quill W' + ts;
    const failures = [], check = (ok, what) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${what}`); if (!ok) failures.push(what); };
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const S = `(window.__coralStatic || '/static/')`;
    const SB = `import(${S} + 'inbox_sidebar.js')`;
    let sid = '', sname = '', savedId = 0;
    const guard = await guardSettings(); // the settings write below is put back at the end
    const load = async (w, h, mobile, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); localStorage.removeItem('coral-inbox-activity-filters'); window.switchNavTab('hub-inbox'); true`);
        await waitFor(`!!document.querySelector('[data-view-list="inbox-folders"] .view-list-item[data-key="needs"]')`, 'the Inbox folders', 15000);
    };
    const folder = async key => {
        await ev(`document.querySelector('[data-view-list="inbox-folders"] .view-list-item[data-key="${key}"]').click(); true`);
        await waitFor(`document.getElementById('group-table-view')?.dataset.group === 'hub-inbox:${key}'`, `the ${key} folder on screen`, 15000);
    };
    const search = text => ev(`${SB}.then(m => { m.setInboxSearch(${JSON.stringify(text)}); return true; })`);
    const savedCount = `(() => { const m = /(\\d+)\\+?\\s*$/.exec(((document.querySelector('[data-view-list="inbox-folders"] .view-list-item[data-key="saved"]') || {}).textContent || '').trim()); return m ? Number(m[1]) : -1; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await load(1280, 900, false, 'light');
        // ── the world: an agent on a board whose label is not its id, its message, a file whose name has Q, a file for review whose name has R, a settings save ──
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: WHO });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
        if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
        await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: WHO, job_title: WHO, session_name: sname });
        const said = `${Q} check: warm light on the east pier, please.`;
        const msg = await api('POST', `/api/board/${B}/messages`, { subscriber_id: WHO, content: said });
        if (!msg.body?.id) throw new Error('message: ' + JSON.stringify(msg));
        const renamed = await api('PATCH', `/api/board/${B}`, { label: LABEL });
        if (renamed.status >= 300) throw new Error('rename: ' + JSON.stringify(renamed));
        const up1 = await api('POST', `/api/agent/artifacts?session_id=${sid}`, `# The ${Q} plan\n\nWarm light first.\n`, { 'X-Artifact-Name': `${Q}-plan.md`, 'X-Artifact-Media-Type': 'text/markdown' });
        if (up1.status >= 300) throw new Error('upload: ' + JSON.stringify(up1.body));
        const up2 = await api('POST', `/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Is+the+pier+plan+right%3F`, `# The ${R} plan\n`, { 'X-Artifact-Name': `${R}-review.md`, 'X-Artifact-Media-Type': 'text/markdown' });
        if (up2.status >= 300) throw new Error('review upload: ' + JSON.stringify(up2.body));
        const cur = (await api('GET', '/api/settings')).body || {};
        const put = await api('PUT', '/api/settings', { cli_path_claude: String((cur.settings || cur).cli_path_claude || '') });
        if (put.status >= 300) throw new Error('settings: ' + JSON.stringify(put));

        // ── 11: the save, as the message's Save button makes it (POST /api/saved, then coral:saved-changed); the sidebar's count follows without Saved being opened ──
        await load(1280, 900, false, 'light');
        await waitFor(`${savedCount} >= 0`, 'the Saved count in the sidebar', 15000);
        const before = await ev(savedCount);
        const saved = await ev(`fetch('/api/saved', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ kind: 'board', ref: B, key: String(msg.body.id), title: LABEL, snippet: said, said_at: new Date().toISOString(), team: '', author: WHO, agent_type: '' }))} }).then(r => r.json()).then(j => { document.dispatchEvent(new CustomEvent('coral:saved-changed')); return j; })`);
        savedId = Number(saved?.id) || 0;
        if (!savedId) throw new Error('save: ' + JSON.stringify(saved));
        const live = await waitFor(`${savedCount} === ${before + 1}`, 'the count', 8000).then(() => true, () => false);
        check(live, `11: the sidebar's Saved count goes from ${before} to ${before + 1} after the save, without a reload or Saved opened (it reads ${await ev(savedCount)})`);

        // ── 3: one Activity record for the save, with the words, the team and who wrote it ──
        const acts = ((await api('GET', '/api/activity?limit=200')).body?.actions || []).filter(a => a.action === 'saved_add' && String(a.item_id) === String(savedId));
        check(acts.length === 1, `3: saving one message is one Activity record (${acts.length})`);
        const rec = acts[0] || {};
        check(String(rec.title || '').includes(Q) && /(^|\/)w1-/.test(String(rec.team || '')) && rec.asker === WHO, `3: the record keeps the message's words, its team and who wrote it: ${JSON.stringify({ title: rec.title, team: rec.team, asker: rec.asker })}`);

        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) for (const theme of ['light', 'dark']) {
            const at = `${w} ${theme}`;
            const shot = async name => { if (!process.env.CORAL_SCREENSHOT_DIR) return; await new Promise(r => setTimeout(r, 250)); require('fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('fs').writeFileSync(require('path').join(process.env.CORAL_SCREENSHOT_DIR, `walk1-${name}-${w}-${theme}.png`), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; // sleep-ok: the repaint before a picture
            await load(w, h, mobile, theme);

            // ── 2: the Saved row names the team and the writer ──
            await folder('saved');
            const row = `[...document.querySelectorAll('#group-table-view .sl-row')].find(r => r.textContent.includes(${JSON.stringify(Q)}))`;
            await waitFor(`!!${row}`, `${at}: the saved message's row`, 15000).catch(e => failures.push(e.message));
            const sv = await ev(`(() => { const r = ${row}; if (!r) return null; const t = r.querySelector('.ir-team'), a = r.querySelector('.ir-agent'); return { team: t ? t.textContent.trim() : '', agent: a ? a.getAttribute('aria-label') : '', text: r.textContent.replace(/\\s+/g, ' ') }; })()`);
            check(!!sv && sv.team === LABEL && !sv.text.includes(B), `2 ${at}: the saved row's team is the team's name (${LABEL}), not the board id (${B}): ${JSON.stringify(sv)}`);
            check(!!sv && sv.agent === `Open ${WHO}`, `2 ${at}: the saved row's avatar is who wrote it: ${JSON.stringify(sv)}`);
            await shot('saved');

            // ── 4: Files, empty, says where a file is saved from ──
            const files = await ev(`(() => { const b = [...document.querySelectorAll('#group-table-view button, #group-table-view [role="radio"], #group-table-view label')].find(x => /^Files\\s*\\d+$/.test(x.textContent.trim())); return b ? Number(/\\d+/.exec(b.textContent)[0]) : -1; })()`);
            if (files === 0) {
                await ev(`[...document.querySelectorAll('#group-table-view button, #group-table-view [role="radio"], #group-table-view label')].find(x => /^Files\\s*\\d+$/.test(x.textContent.trim())).click(); true`);
                await waitFor(`/No saved files/.test(document.querySelector('#group-table-view')?.textContent || '')`, `${at}: the empty Files view`, 8000).catch(e => failures.push(e.message));
                const words = await ev(`(document.querySelector('#group-table-view .empty-state')?.textContent || document.querySelector('#group-table-view')?.textContent || '').replace(/\\s+/g, ' ')`);
                check(/Save for later/.test(words) && /Needs you/.test(words), `4 ${at}: an empty Files view says a file is saved with Save for later in Needs you: ${words.slice(0, 300)}`);
            } else console.log(`[SKIP] 4 ${at}: this server holds ${files} saved files, so Files is not empty`);
            await ev(`(() => { const b = [...document.querySelectorAll('#group-table-view button, #group-table-view [role="radio"], #group-table-view label')].find(x => /^All\\s*\\d+$/.test(x.textContent.trim())); if (b) b.click(); return true; })()`); // the kind chip is remembered: the next theme starts on All

            // ── 9: one row in Needs you is "1 item" ──
            await folder('needs');
            await search(R);
            // Goal/group summaries repeat review filenames (#23399); only leaf rows are items.
            await waitFor(`[...document.querySelectorAll('#group-table-view .nl-file')].filter(r => r.getClientRects().length && !r.closest('[hidden]') && r.textContent.includes(${JSON.stringify(R)})).length === 1`, `${at}: the one file for review`, 15000).catch(e => failures.push(e.message));
            const one = await ev(`(() => { const n = [...document.querySelectorAll('#group-table-view .nl-row')].filter(r => r.getClientRects().length && !r.closest('[hidden]')).length; const c = document.querySelector(${JSON.stringify(mobile ? '.nl-phone-count' : '#group-table-view .nl-summary strong')}); return { n, count: c ? c.textContent.trim() : '' }; })()`);
            check(one.n === 1 && (mobile ? /^1 ·/.test(one.count) : one.count === '1 item'), `9 ${at}: one row is counted "1 item": ${JSON.stringify(one)}`);

            // ── 5: a search that finds nothing waiting says where the words are, and names only the search ──
            await search(Q);
            await waitFor(`!!document.querySelector('#group-table-view .empty-state')`, `${at}: the empty result`, 15000).catch(e => failures.push(e.message));
            const elsewhere = await waitFor(`document.querySelectorAll('#group-table-view .inbox-empty-elsewhere button').length >= 2`, 'the other views', 15000).then(() => true, () => false);
            const em = await ev(`(() => { const e = document.querySelector('#group-table-view .empty-state'); if (!e) return null; const hints = [...e.querySelectorAll('.empty-state-hint')].map(h => getComputedStyle(h, '::before').content).join(' '); return { text: e.textContent.replace(/\\s+/g, ' ').trim(), before: hints, buttons: [...e.querySelectorAll('.inbox-empty-elsewhere button')].map(b => { const r = b.getBoundingClientRect(); return { t: b.textContent.trim(), h: Math.round(r.height), w: Math.round(r.width), on: r.width > 0 && r.right <= innerWidth + 1 }; }) }; })()`);
            check(elsewhere && !!em && em.buttons.some(b => /^1 in Activity$/.test(b.t)) && em.buttons.some(b => /^1 in Artifacts$/.test(b.t)), `5 ${at}: the empty result names the matches elsewhere: ${JSON.stringify(em)}`);
            check(!!em && !/Team, Goal, or Kind/.test(em.text + em.before) && em.text.includes(`“${Q}”`) && !/Filtered by/.test(em.text), `5 ${at}: it names the search, and no filter that is not set: ${JSON.stringify(em && { text: em.text, before: em.before })}`);
            check(!!em && em.buttons.length >= 2 && em.buttons.every(b => b.on && (!mobile || b.h >= 44)), `5 ${at}: the buttons are on screen${mobile ? ', 44 px tall' : ''}: ${JSON.stringify(em && em.buttons)}`);
            await shot('search-elsewhere');
            if (em && em.buttons.some(b => /in Activity$/.test(b.t))) {
                await ev(`[...document.querySelectorAll('#group-table-view .inbox-empty-elsewhere button')].find(b => /in Activity$/.test(b.textContent.trim())).click(); true`);
                const went = await waitFor(`document.getElementById('group-table-view')?.dataset.group === 'hub-inbox:activity' && [...document.querySelectorAll('#group-table-view .al-row')].some(r => r.textContent.includes(${JSON.stringify(Q)}))`, 'Activity with the search', 15000).then(() => true, () => false);
                check(went, `5 ${at}: "1 in Activity" opens Activity with the search, the saved message's row on it`);
            }

            // ── 3 and 7 on screen: the save is one row with its words, team and writer; the settings row names the setting ──
            await search('');
            if (await ev(`document.getElementById('group-table-view')?.dataset.group`) !== 'hub-inbox:activity') await folder('activity');
            await search(Q);
            await waitFor(`[...document.querySelectorAll('#group-table-view .al-row')].some(r => r.textContent.includes(${JSON.stringify(Q)}))`, `${at}: the save's row`, 15000).catch(e => failures.push(e.message));
            const ar = await ev(`[...document.querySelectorAll('#group-table-view .al-row')].filter(r => r.textContent.includes(${JSON.stringify(Q)})).map(r => ({ text: r.textContent.replace(/\\s+/g, ' ').trim(), team: (r.querySelector('.ir-team') || {}).textContent || '', agent: (r.querySelector('.ir-agent') || { getAttribute: () => '' }).getAttribute('aria-label') }))`);
            check(ar.length === 1 && ar[0].team.trim() === LABEL && ar[0].agent === `Open ${WHO}` && /Saved/.test(ar[0].text), `3 ${at}: one Activity row for the save, with its words, ${LABEL} and ${WHO}: ${JSON.stringify(ar)}`);
            await shot('activity-saved');
            await search('');
            await waitFor(`[...document.querySelectorAll('#group-table-view .al-row')].some(r => /Changed settings|CLI paths/.test(r.textContent))`, `${at}: the settings row`, 15000).catch(e => failures.push(e.message));
            const st = await ev(`[...document.querySelectorAll('#group-table-view .al-row')].filter(r => /Changed settings|CLI paths|cli_path/.test(r.textContent)).map(r => r.textContent.replace(/\\s+/g, ' ').trim()).slice(0, 4)`);
            check(st.some(t => /CLI paths/.test(t)) && !st.some(t => /cli_path_claude|a row in Needs you/.test(t)), `7 ${at}: the settings row names CLI paths, not the key or "a row in Needs you": ${JSON.stringify(st)}`);
            await shot('activity-settings');

            // ── 10: Activity's status chips are whole, an agent's long ones included ──
            const fit = await ev(`(async () => {
                const L = await import(${S} + 'activity_ledger.js'), A = await import(${S} + 'inbox_activity.js'), I = await import(${S} + 'inbox_row.js');
                const list = document.querySelector('#group-table-view .ir-list'); if (!list) return { error: 'no list' };
                const x = { parts: A.partsOf, opens: () => false, openRow: () => {}, moreFor: () => [], fromWords: r => r.asker ? 'from ' + r.asker : '', keyOf: r => 'probe-' + r.id, agentName: r => r.asker };
                const probes = [['file_review'], ['file_reply'], ['file_version'], ['saved_add', 'message'], ['saved_remove', 'message'], ['saved_update', 'message']].map(([action, kind], i) => ({ id: 9e9 + i, action, item_kind: kind || 'file', item_id: 'probe' + i, title: 'lamp-plan-v2-final.md', asker: 'Quill the Writer', team: '', at: new Date().toISOString() }));
                for (const r of probes) { const row = I.rowOf(L.toRow(r, x)).row; row.classList.add('w1-probe'); list.prepend(row); }
                const chips = [...list.querySelectorAll('.w1-probe .ir-status .chip, .w1-probe .ir-status [class*="chip"]')].filter(c => c.getClientRects().length);
                const cut = chips.filter(c => c.scrollWidth > c.clientWidth + 1 || [...c.children].some(k => k.scrollWidth > k.clientWidth + 1)).map(c => c.textContent.trim());
                const probesText = [...list.querySelectorAll('.w1-probe .ir-status')].map(s => s.textContent.trim());
                list.querySelectorAll('.w1-probe').forEach(n => n.remove());
                return { n: chips.length, cut, probes: probesText };
            })()`);
            check(!fit.error && fit.n === 6 && fit.cut.length === 0, `10 ${at}: the status chips of an agent's file rows and of saved messages are whole: ${JSON.stringify(fit)}`);
        }
    } finally {
        if (savedId) await api('DELETE', `/api/saved/${savedId}`).catch(() => {});
        if (sname) await api('POST', `/api/sessions/live/${encodeURIComponent(sname)}/kill`, { session_id: sid, agent_type: 'terminal' }).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close();
    }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('inbox_walk1_fixes_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
