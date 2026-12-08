// Message Board rows have no initials badge (#7315, the Operator's request): the sender's name and the message text start at the row's left edge, the name keeps its colour, the time and the grouping of
// a run from one sender stay. At 1280 px, 390 px and 200% text, in the dark and the light theme. Real board over the API. Drives Chrome over CDP against the isolated dev server; with CORAL_SCREENSHOT_DIR
// set it also saves a picture of each.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'rows-' + Date.now().toString(36);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: "try { localStorage.setItem('coral.board.view', 'chat'); } catch (e) {}" }); // the chat rows: the team page's Board tab is the table by default (#8129)
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        for (const [id, t] of [['Orchestrator', 'Orchestrator'], ['QA Engineer', 'QA Engineer'], ['Gemini Dev', 'Developer']]) assert.equal(await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: t, session_name: id + '-s' }), 200);
        for (const [who, text] of [['Orchestrator', 'The release is ready for the gate.'], ['Orchestrator', 'A second line from the same sender, grouped under the first.'], ['QA Engineer', 'Gate run is green on the Mac.'], ['Gemini Dev', 'A longer message that wraps onto more than one line at a narrow width, so the left edge of every line can be seen against the row.']]) assert.equal(await api('POST', `/api/board/${B}/messages`, { subscriber_id: who, content: text }), 200);
        const check = async (label, w, h, mobile, zoom, theme) => {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: `${BASE}/board/${B}` }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => { const sc = await import((window.__coralStatic || '/static/') + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme(${JSON.stringify(theme)}); document.documentElement.style.fontSize = ${JSON.stringify(zoom || '')}; return true; })()`);
            await waitFor(`document.querySelectorAll('#mb-messages .mb-message').length >= 4`, `${label}: the messages`, 15000);
            // Theme/text-size changes can settle after the messages arrive (especially Windows font layout). Measure the finished composer, as the attachment check below already does.
            await ev(`(async () => { await document.fonts.ready; await ${framesJs(2)}; return true; })()`);
            const r = await ev(`(() => { const rows = [...document.querySelectorAll('#mb-messages .mb-message')]; const composer = document.getElementById('mb-post-input').closest('.field-pictures').getBoundingClientRect().bottom; const si = document.querySelector('input[placeholder="Search the board"]'), sr = si && si.getBoundingClientRect(), fb = [...document.querySelectorAll('.mb-search-toggle, .list-bar-filter-btn')].find(b => b.getBoundingClientRect().width > 0); const search = sr && sr.width > 0 ? sr.left : fb.getBoundingClientRect().left; /* a phone has the search as a button row (#7183): the bar's own left edge then */ return { below: Math.round(innerHeight - composer), search: Math.round(search), badges: document.querySelectorAll('#mb-messages .mb-avatar').length, rows: rows.map((m, i) => { const mr = m.getBoundingClientRect(), b = m.querySelector('.mb-message-body').getBoundingClientRect(), n = m.querySelector('.mb-agent-name'); const nr = n.getBoundingClientRect(); const prev = rows[i - 1] && rows[i - 1].querySelector('.mb-message-body').getBoundingClientRect(); return { abs: Math.round(b.left), gap: prev ? Math.round(b.top - prev.bottom) : null, grouped: m.classList.contains('mb-message-grouped'), body: Math.round(b.left - mr.left), name: getComputedStyle(n).display === 'none' ? null : Math.round(nr.left - mr.left), color: getComputedStyle(n).color, time: !!m.querySelector('.mb-message-time, .mb-time, time') }; }), sideways: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
            assert.equal(r.badges, 0, `${label}: no initials badge`);
            assert.ok(await ev(`(() => { const ta = document.getElementById('mb-post-input'), f = ta.closest('.field-pictures'), b = document.querySelector('#mb-board .mb-post-send-btn').getBoundingClientRect(), h = f.querySelector('.ac-images-hint').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && f.querySelector('.ac-images-hint').hidden && h.height === 0 && ta.placeholder === 'Message the team (the Orchestrator reads every post)'; })()`), `${label}: Send fits, the empty privacy hint is hidden, and the full placeholder remains visible`);
            assert.equal(r.sideways, false, `${label}: nothing scrolls sideways`);
            // A team page keeps the bottom bar after launch (#25095): the composer sits right above it, so the band under the composer is the bar's height and no more.
            const bar = mobile ? await ev(`(() => { const n = document.querySelector('.phone-nav'); return n && getComputedStyle(n).display !== 'none' ? n.getBoundingClientRect().height : 0; })()`) : 0;
            if (mobile) assert.ok(r.below - bar >= 0 && r.below - bar <= 40, `${label}: the composer, including its picture controls, sits at the bottom of the screen (above the bottom bar when one is shown), not above an empty band (${r.below} px below it, the bar is ${bar} px)`);
            assert.ok(r.rows.some(x => x.grouped), `${label}: a run from one sender is still grouped`);
            for (const x of r.rows) {
                assert.ok(x.abs - r.search >= 0 && x.abs - r.search <= 8, `${label}: the text starts at the search field's left edge (${r.search}), at most the row's 8 px padding inside it (the team page's Board tab, #8129): ${JSON.stringify(x)}`);
                if (x.name !== null) assert.equal(x.name, x.body, `${label}: the name and the text share a left edge: ${JSON.stringify(x)}`);
                if (x.grouped) assert.ok(x.gap !== null && x.gap <= 28, `${label}: a follow-up sits right under the line above it, not a header's height below: ${JSON.stringify(x)}`);
            }
            assert.equal(new Set(r.rows.filter(x => !x.grouped).map(x => x.color)).size > 1, true, `${label}: names keep their colours`);
            await shot(`rows-${label}`);
            await waitFor(`document.getElementById('mb-post-input').dataset.mentionPicker === '1'`, `${label}: mention picker ready`);
            await ev(`(() => { const t=document.getElementById('mb-post-input');t.focus();t.value='@';t.setSelectionRange(1,1);t.dispatchEvent(new Event('input',{bubbles:true}));return true; })()`);
            await waitFor(`!!document.querySelector('#mb-board .mention-list:not([hidden]) .mention-option')`, `${label}: mention list opens`);
            await waitFor(`(() => { const o=document.querySelector('#mb-board .mention-option'),r=o.getBoundingClientRect();return o.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)); })()`, `${label}: the scrolling composer does not clip mention choices`);
            await ev(`(async () => { const t=document.getElementById('mb-post-input');t.value='';t.dispatchEvent(new Event('input',{bubbles:true}));t.blur();await ${framesJs(2)};return true; })()`);
            await ev(`(async () => { const raw = window.fetch.bind(window); window.fetch = (u,o) => String(u).includes('/field-images?') ? Promise.resolve(new Response(JSON.stringify({hex:'a'.repeat(64)}),{status:201})) : raw(u,o); const c=document.createElement('canvas');c.width=32;c.height=32;const file=new File([await new Promise(r=>c.toBlob(r,'image/png'))],'Reference.png',{type:'image/png'}),dt=new DataTransfer();dt.items.add(file);const i=document.querySelector('#mb-board .mb-post-card input[type=file]');i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));return true; })()`); // the picker sits in the card beside Send (task #23098), its tray stays under the text
            await waitFor(`!!document.querySelector('#mb-board .ac-thumb') && !document.querySelector('#mb-board .image-uploading')`, `${label}: the picture is ready`);
            // At enlarged text an attachment makes the composer scroll: reach Send through its own scroller, with the full hint beside it.
            await ev(`(async () => { await document.fonts.ready; await ${framesJs(2)}; const f=document.querySelector('#mb-board .mb-post-form'); f.scrollTop=f.scrollHeight; await ${framesJs(2)}; return true; })()`);
            await waitFor(`(() => { const h=document.querySelector('#mb-board .ac-images-hint'),r=h.getBoundingClientRect(),s=document.querySelector('#mb-board .mb-post-send-btn').getBoundingClientRect();return !h.hidden && h.textContent === "Pictures are shared with this team's agents as they are; nothing is hidden." && r.height>0 && r.top>=0 && r.bottom<=innerHeight && s.left>=0 && s.right<=innerWidth && s.top>=0 && s.bottom<=innerHeight; })()`, `${label}: adding a picture shows the full privacy hint on screen before Send`);
            await shot(`rows-${label}-attached`);
            await ev(`document.querySelector('#mb-board .ac-thumb-remove').click();true`);
            assert.equal(await ev(`document.querySelector('#mb-board .ac-images-hint').hidden`), true, `${label}: removing the last picture hides the board hint again`);
        };
        for (const theme of ['dark', 'light']) {
            console.log(`${theme}: 1280, 390 and 200% text`);
            await check(`${theme}-1280`, 1280, 800, false, '', theme);
            await check(`${theme}-390`, 390, 844, true, '', theme);
            await check(`${theme}-390-200`, 390, 844, true, '200%', theme);
        }
        console.log('PASS Message Board rows have no initials badge');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
