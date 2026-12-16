// Task #27031 (UI Accessibility's two SHOULDs on task #26992), at 1280 and 390. The Answer box kept its typed words when it was closed but not its pictures, so a reply could be sent as if the picture were still on
// it. The Knowledge tab's note form closed with the pane (the phone's Back, the pane's ✕) without a question and lost what was typed. Both now wait: the pictures with the words, the note until Save or Discard.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

const TEAM = `keep-draft-${Date.now() % 100000}`;
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const BOX = `document.querySelector('dialog.inbox-ask-dialog[open] .inbox-ask-box')`, THUMBS = `document.querySelectorAll('dialog.inbox-ask-dialog[open] .ac-thumbs > li').length`;
    const closeBox = async () => { await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog button')].find(b => b.textContent.trim() === 'Close').click(); true`); await waitFor(`!document.querySelector('dialog.inbox-ask-dialog')`, 'the box closes', 5000); };
    const field = l => `document.querySelector('#detail-pane [aria-label="${l}"]')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const w of [1280, 390]) {
            const phone = w < 768, at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile: phone }); await Emulation.setTouchEmulationEnabled({ enabled: phone });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'liveListLoaded', 'settings');
            // The reply's picture. The question, the upload and the reply are stubbed.
            await ev(`(() => { window.__asks = [{ board: '${TEAM}', board_label: '${TEAM}', kind: 'ask', id: 5, asker: 'Orchestrator', text: 'Which of the two designs?', at: new Date().toISOString() }]; window.__posts = []; const orig = window.fetch.bind(window);
                window.fetch = (u, o) => { const url = String(u), json = b => Promise.resolve(Response.json(b));
                  if (url === '/api/operator-asks') return json(window.__asks);
                  if (/goal-images/.test(url)) return json({ hex: 'a'.repeat(64), name: 'shot.png', content_type: 'image/png', size: 70 });
                  if (/\\/(?:messages|asks\\/\\d+\\/answer)$/.test(url) && o && o.method === 'POST') { window.__posts.push(JSON.parse(o.body)); return json({ id: 99 }); }
                  return orig(u, o); }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            const open = async () => { await ev(`document.querySelector('button[aria-label="Answer the question of Orchestrator"]').click(); true`); await waitFor(`!!${BOX}`, at + 'the Answer box', 8000); };
            await waitFor(`!!document.querySelector('button[aria-label="Answer the question of Orchestrator"]')`, at + 'the question row', 10000);
            await open();
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog .ac-picker input[type=file]')`, at + 'the picture picker', 8000);
            await ev(`(() => { const b = ${BOX}; b.value = 'see the picture'; b.dispatchEvent(new Event('input', { bubbles: true }));
                const dt = new DataTransfer(); dt.items.add(new File([Uint8Array.from(atob('${PNG}'), c => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }));
                const i = document.querySelector('dialog.inbox-ask-dialog .ac-picker input[type=file]'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`${THUMBS} === 1`, at + 'the picture is in the tray', 8000);
            await closeBox(); await open();
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog .ac-picker')`, at + 'the box is complete', 8000);
            await settle(600, 300);
            assert.equal(await ev(`${BOX}.value`), 'see the picture', at + 'the words are back');
            assert.equal(await ev(THUMBS), 1, at + 'and so is the picture');
            await ev(`document.querySelector('dialog.inbox-ask-dialog .inbox-ask-send').click(); true`);
            await waitFor(`window.__posts.length === 1 && !document.querySelector('dialog.inbox-ask-dialog')`, at + 'the reply is sent', 8000);
            assert.match(JSON.stringify(await ev(`window.__posts[0]`)), /coral:\/\/artifacts\/a{64}/, at + 'the reply names the picture');
            await ev(`import((window.__coralStatic || '/static/') + 'operator_ask_dialog.js').then(m => m.openAskDialog(window.__asks[0])); true`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open] .ac-picker')`, at + 'the box after the send', 8000);
            assert.equal(await ev(THUMBS), 0, at + 'a sent picture is not kept');
            await closeBox();

            // The note. The knowledge routes are stubbed; the pane is closed by the phone's Back at 390 and by its ✕ at 1280.
            await ev(`fetch('/api/board/${TEAM}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Dev', job_title: 'Developer' }) }).then(r => r.status)`);
            await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o = {}) => /\\/api\\/teams\\/detail\\/[^/]+\\/knowledge$/.test(new URL(String(u), location.origin).pathname) && String(o.method || 'GET') === 'GET' ? Promise.resolve(Response.json({ exists: true, team_name: '${TEAM}', created_at: '2026-11-14T05:00:00Z', index: '# Index', agents: [] })) : R(u, o); return true; })()`);
            await ev(`window.openTeamPage('${TEAM}', { tab: 'knowledge' }); true`);
            const add = async () => { await waitFor(`!!document.querySelector('.team-add-note')`, at + 'Add note', 10000); await ev(`document.querySelector('.team-add-note').click(); true`); await waitFor(`!!${field('Note text')}`, at + 'the form', 8000); };
            const away = async () => { await ev(phone ? `history.back(); true` : `document.querySelector('#detail-pane .detail-close').click(); true`); await waitFor(`document.getElementById('detail-pane').hidden`, at + 'the pane closes', 6000); await settle(400, 200); };
            await add();
            await ev(`(() => { for (const [e, v] of [[${field('Note title')}, 'Release rules'], [${field('Note text')}, 'Tag only when green.']]) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
            await away(); await add();
            assert.deepEqual(await ev(`[${field('Note title')}.value, ${field('Note text')}.value]`), ['Release rules', 'Tag only when green.'], at + 'the note waits');
            await ev(`[...document.querySelectorAll('#detail-pane .detail-foot button')].find(b => b.textContent === 'Cancel').click(); true`);
            await ev(`[...document.querySelectorAll('#detail-pane .detail-foot button')].find(b => b.textContent === 'Discard').click(); true`);
            await waitFor(`document.getElementById('detail-pane').hidden`, at + 'Discard closes the form', 6000);
            await add();
            assert.deepEqual(await ev(`[${field('Note title')}.value, ${field('Note text')}.value]`), ['', ''], at + 'a discarded note is not kept');
            console.log(`PASS ${w}: the reply keeps its picture and the note its text until sent, saved or discarded`);
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
