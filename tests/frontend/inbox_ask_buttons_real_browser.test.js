// Buttons an agent put on a question to the Operator (#11445, #11643), end to end against the REAL server: a stood-in agent with a real session token posts asks with buttons; the Operator's Needs you opens the
// question with each button and what it DOES in the app's own words (the agent's label is text); a wake of an agent that is not asleep fails and is given back; opening a file or task keeps the question pending and reusable; a reply
// is posted by the server as a click on the agent's own label and closes its question; an agent's token cannot claim. 1280 and 390 px. No stubs.
const assert = require('node:assert/strict');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE;
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

async function httpJson(method, path, body, headers = {}) {
    const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null; try { data = await r.json(); } catch { /* no body */ }
    return { status: r.status, data };
}

(async () => {
    const B = 'ab-' + Date.now().toString(36);
    let standIn = null, client = null, evp = null;
    try {
        const c = await connect(); client = c.client; const { Page, Emulation, ev, waitFor, PRELOAD, install } = c; evp = ev;
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const S = `(window.__coralStatic || '/static/')`;
        const person = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, data: await r.json().catch(() => null) }))`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        standIn = await launchStandIn(httpJson, { displayName: 'Button Walker' });
        if (!standIn.sid) throw new Error('no stand-in agent: ' + standIn.diag);
        const tok = { 'X-Coral-Session-Token': standIn.token };
        // a member's session name is "<cli>-<session id>", as an agent that joins a team has it
        const liveList = await (await fetch(BASE + '/api/sessions/live')).json().catch(() => []);
        const live = (Array.isArray(liveList) ? liveList : liveList.sessions || []).find(x => x.session_id === standIn.sid) || {};
        assert.ok(live.agent_type, 'the stand-in is in the live list: ' + JSON.stringify(live));
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Button Walker', job_title: 'Backend Dev', session_name: `${live.agent_type}-${standIn.sid}` })).status < 300);
        assert.ok((await person('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Operator', job_title: 'Operator' })).status < 300);
        const t = await person('POST', `/api/board/${B}/tasks`, { title: 'Look here', body: 'a task to open', created_by: 'Operator', subscriber_id: 'Operator', assigned_to: 'Button Walker' });
        assert.ok(t.status < 300, 'a task to point at: ' + JSON.stringify(t));
        const taskId = t.data.id || (t.data.task && t.data.task.id);
        assert.ok(taskId, JSON.stringify(t.data));
        const ask = async (text, buttons) => { const r = await httpJson('POST', `/api/board/${B}/messages`, { subscriber_id: 'Button Walker', content: text, ask: true, buttons }, tok); assert.equal(r.status, 200, JSON.stringify(r)); return r.data.id; };
        const mine = async () => { const r = await person('GET', '/api/operator-asks'); assert.equal(r.status, 200); return r.data.filter(a => a.board === B); };

        // #13735: explicit yes/no pair only; wording alone never creates a decision.
        const binary = await ask('@Operator May I publish the approved release? (yes-no)', ['Yes=reply', 'No=reply']);
        const ambiguous = await ask('@Operator Send it as is, or re-shoot? Yes or no? (unmarked)', []);
        const binaryAsk = (await mine()).find(a => a.id === binary);
        const geometryFailures = [];
        for (const width of [1280, 390, 320, 1440]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
            await Emulation.setTouchEmulationEnabled({ enabled: width < 768 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(()=>{const original=window.fetch;window.__maskAskButtons=true;window.fetch=async(u,o)=>{const mask=window.__maskAskButtons&&new URL(String(u),location.href).pathname==='/api/operator-asks',r=await original(u,o);if(!mask||!r.ok)return r;const rows=await r.json();for(const a of rows)if(a.id===${binary})delete a.buttons;return Response.json(rows);};return true;})()`);
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
            await ev(`window.__maskAskButtons=false;true`);
            const row = `[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].find(r => r.textContent.includes('(yes-no)'))`;
            await waitFor(`!!(${row})`, width + ': explicit question in phone/desktop list', 15000);
            if(width===390) await ev(`(${row}).querySelector('.nl-file-open,.nl-title,.inbox-review-name').click();true`);
            else if(width===320) await ev(`import(${S}+'inbox_link.js').then(m=>m.openNeed({kind:'ask',server:'',team:'${B}',id:'${binary}'})).then(()=>true)`);
            else if(width===1440) { const stale={...binaryAsk};delete stale.buttons;await ev(`import(${S}+'operator_ask_dialog.js').then(m=>m.openAskDialog(${JSON.stringify(stale)})).then(()=>true)`); }
            else await ev(`(${row}).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'yes/no question opens', 6000);
            await waitFor(`document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button').length===2`, 'fresh stored Yes/No choices', 6000).catch(()=>{});
            await waitFor(`document.querySelector('dialog.inbox-ask-dialog').getAnimations({ subtree: true }).every(a => a.playState !== 'running')`, width + ': the dialog\'s colour fades have finished', 6000); // measure the settled colours, not a fade's midpoint
            const geometry = await ev(`(() => { const d = document.querySelector('dialog.inbox-ask-dialog'), buttons = [...d.querySelectorAll('.inbox-ask-offer button')], box = d.querySelector('textarea').getBoundingClientRect(), send = d.querySelector('.inbox-ask-send').getBoundingClientRect(); return { layout: { className:d.querySelector('.inbox-ask-sendrow').className, sendHeight:send.height, sendTop:send.top, buttonTop:buttons[0]?.getBoundingClientRect().top, minHeight:getComputedStyle(d.querySelector('.inbox-ask-send')).minHeight, rules:[...document.styleSheets].filter(s=>s.href?.includes('operator_ask_dialog.css')).flatMap(s=>[...s.cssRules].filter(r=>r.cssText.includes('has-binary-choices')).map(r=>r.cssText)) }, labels: buttons.map(b => b.getAttribute('aria-label').split(',')[0]), shown: buttons.map(b => b.textContent.trim()), tip: buttons.some(b => b.title), hint: !!d.querySelector('.inbox-ask-offers-hint, .inbox-ask-offers-head'), primarySend: d.querySelector('.inbox-ask-send').classList.contains('btn-primary') || getComputedStyle(d.querySelector('.inbox-ask-send')).backgroundColor !== getComputedStyle(d.querySelector('.ac-add-image') || d.querySelector('.inbox-ask-offer .btn')).backgroundColor, sizes: [...d.querySelectorAll('.inbox-ask-sendrow .btn')].map(b => getComputedStyle(b.querySelector('.inbox-ask-yn-word') || b).fontSize).filter((v, i, all) => all.indexOf(v) === i), buttons: buttons.map(b => { const r = b.getBoundingClientRect(); return { h: r.height, w: r.width, right: r.right, left: r.left, below: r.top >= box.bottom && Math.abs(r.top - send.top) <= 2 }; }), compose: !!d.querySelector('.inbox-ask-compose .inbox-ask-offers'), box: !!d.querySelector('textarea'), scrolls: document.documentElement.scrollWidth > innerWidth }; })()`);
            if (geometry.layout.sendHeight < 44 || JSON.stringify(geometry.labels) !== JSON.stringify(['Approve', 'Deny']) || JSON.stringify(geometry.shown) !== JSON.stringify(['Approve', 'Deny']) || geometry.hint || geometry.tip || geometry.primarySend || geometry.sizes.length !== 1 || !geometry.compose || !geometry.box || geometry.scrolls || geometry.buttons.some(b => b.h < 44 || b.w < 44 || !b.below)) geometryFailures.push(width + ': ' + JSON.stringify(geometry));
            if ([390, 1280].includes(width) && process.env.CORAL_SCREENSHOT_DIR) { await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 }); const fs = require('node:fs'); fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR + '/yes-no-' + width + '.png', Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-buttons .btn')].find(b => b.textContent === 'Close').click(); true`); // Close by its label: an older question has Dismiss first (#15078)
        }
        assert.deepEqual(geometryFailures, [], 'explicit yes/no icon decisions sit below the reply box beside Send reply, with 44px targets');
        await ev(`import(${S} + 'operator_ask_dialog.js').then(m => m.openAskDialog(${JSON.stringify((await mine()).find(a => a.id === ambiguous))})); true`);
        assert.equal(await ev(`document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button').length`), 0, 'an unmarked alternative, even saying Yes or no, has no quick decisions');
        await ev(`document.querySelector('dialog.inbox-ask-dialog textarea').value = 'Re-shoot'; document.querySelector('dialog.inbox-ask-dialog .inbox-ask-send').click(); true`);
        await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'ordinary written reply remains available', 6000);
        await ev(`import(${S} + 'operator_ask_dialog.js').then(m => m.openAskDialog(${JSON.stringify(binaryAsk)})); true`);
        await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'ready for real approval', 6000);
        assert.equal(await ev(`(() => { const b = [...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.getAttribute('aria-label')?.startsWith('Approve,')); b.focus(); return document.activeElement === b; })()`), true, 'Approve is keyboard reachable');
        await ev(`(() => { const original = window.fetch; window.__yesNoClaims = 0; window.fetch = function(u, ...args) { if (String(u).endsWith('/claim')) window.__yesNoClaims++; return original.call(this, u, ...args); }; const b = [...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.getAttribute('aria-label')?.startsWith('Approve,')); b.dispatchEvent(new MouseEvent('click', { bubbles: true })); b.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; })()`);
        await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'real Yes reply closes the panel', 6000);
        assert.equal(await ev('window.__yesNoClaims'), 1, 'double click claims only once');
        assert.ok(!(await mine()).some(a => a.id === binary), 'real Yes reply closes the ask');
        const delivered = await httpJson('GET', '/api/board/' + B + '/messages?subscriber_id=Button%20Walker', undefined, tok);
        assert.equal(delivered.status, 200, JSON.stringify(delivered));
        assert.equal(delivered.data.filter(m => m.subscriber_id === 'Operator' && m.content.includes('button labelled "Yes"')).length, 1, 'the agent receives exactly one real Yes reply');
        const activity = await person('GET', '/api/activity');
        assert.ok(activity.data.actions.some(a => a.item_kind === 'question' && String(a.item_id) === String(binary) && a.note === 'Yes'), 'approval appears in real Activity: ' + JSON.stringify(activity.data));
        const noId = await ask('@Operator May I delete the temporary screenshots? (deny)', ['Yes=reply', 'No=reply']);
        const noAsk = (await mine()).find(a => a.id === noId);
        await ev(`import(${S} + 'operator_ask_dialog.js').then(m => m.openAskDialog(${JSON.stringify(noAsk)})); true`);
        await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'ready for real denial', 6000);
        await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.getAttribute('aria-label')?.startsWith('Deny,')).click(); true`);
        await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'No closes the panel', 6000);
        assert.ok(!(await mine()).some(a => a.id === noId), 'Deny closes the real question');
        const noMessages = await httpJson('GET', '/api/board/' + B + '/messages?subscriber_id=Button%20Walker', undefined, tok);
        assert.equal(noMessages.data.filter(m => m.subscriber_id === 'Operator' && m.content.includes('button labelled "No"')).length, 1, 'Deny delivers the real No reply to the asker');
        const qualification = await ev(`import(${S} + 'operator_asks.js').then(m => [
            { kind: 'ask', text: 'Yes or no?' },
            { kind: 'wait', buttons: ${JSON.stringify(binaryAsk.buttons)} },
            { kind: 'ask', buttons: [{ id: 1, state: 'pending', label: 'Approve', action: 'reply' }, { id: 2, state: 'pending', label: 'Deny', action: 'reply' }] },
            { kind: 'ask', buttons: [{ id: 1, state: 'pending', label: 'Yes', action: 'open:new-agent' }, { id: 2, state: 'pending', label: 'No', action: 'reply' }] }
        ].map(a => m.yesNoButtons(a)))`);
        assert.deepEqual(qualification, [false, false, false, false], 'only complete explicit Yes/No replies qualify');
        // #13735 draft follow-up: genuine Tab/Enter activation keeps words and images.
        const key = async (name, shift = false) => { const code = name === 'Tab' ? 9 : 13, args = { key: name, code: name, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0 }; await client.Input.dispatchKeyEvent({ type: 'keyDown', ...args, ...(name === 'Enter' ? { text: '\r' } : {}) }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...args }); };
        for (const [draft, image, decision] of [['Keep the original filename.', false, 'Approve'], ['', true, 'Deny'], ['Keep both my explanation and screenshot.', true, 'Approve']]) {
            const draftId = await ask('@Operator May I proceed? (draft preservation)', ['Yes=reply', 'No=reply']);
            const draftAsk = (await mine()).find(a => a.id === draftId);
            await ev(`import(${S} + 'operator_ask_dialog.js').then(m => m.openAskDialog(${JSON.stringify(draftAsk)})); true`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'draft question opens', 6000);
            await ev(`document.querySelector('dialog.inbox-ask-dialog textarea').value = ${JSON.stringify(draft)}; true`);
            if (image) {
                await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog input[type=file]')`, 'image picker ready', 6000);
                await ev(`(() => { const original = window.fetch; window.fetch = (u, o) => { if (String(u).includes('/goal-images') && o?.method === 'POST') { window.fetch = original; return new Promise(resolve => { window.__releaseDraftUpload = () => resolve(original(u, o)); }); } return original(u, o); }; return true; })()`);
                await ev(`(async () => { const c = document.createElement('canvas'); c.width = 8; c.height = 8; c.getContext('2d').fillRect(0,0,8,8); const blob = await new Promise(r => c.toBlob(r, 'image/png')); const dt = new DataTransfer(); dt.items.add(new File([blob], 'draft.png', { type: 'image/png' })); const input = document.querySelector('dialog.inbox-ask-dialog input[type=file]'); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
                await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog .ac-thumb-uploading') && !!window.__releaseDraftUpload`, 'image upload deliberately in flight', 6000);
                assert.ok(await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].every(b => b.disabled)`), 'quick decisions wait for pending pictures');
                await ev(`window.__releaseDraftUpload(); true`);
                await waitFor(`document.querySelector('dialog.inbox-ask-dialog .ac-thumb-ready') && !document.querySelector('dialog.inbox-ask-dialog .inbox-ask-send').disabled`, 'real uploaded screenshot ready', 10000);
            }
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog .ac-add-image')`, 'attachment button ready for stable tab order', 6000);
            await ev(`document.querySelector('dialog.inbox-ask-dialog textarea').focus(); true`);
            if (image) {
                await key('Tab');
                assert.equal(await ev(`document.activeElement.getAttribute('aria-label')`), 'Mark up draft.png', 'Tab reaches picture markup above the action row');
                await key('Tab');
                assert.equal(await ev(`document.activeElement.getAttribute('aria-label')`), 'Remove draft.png', 'Tab reaches named picture removal');
            }
            await key('Tab');
            assert.equal(await ev(`document.activeElement.title`), 'Add image', 'real Tab reaches the attachment button below the draft');
            await key('Tab');
            assert.match(await ev(`document.activeElement.getAttribute('aria-label')`), /^Approve, sends Yes/, 'real Tab reaches Approve');
            await key('Tab');
            assert.match(await ev(`document.activeElement.getAttribute('aria-label')`), /^Deny, sends No/, 'real Tab reaches Deny');
            if (decision === 'Approve') { await key('Tab', true); assert.match(await ev(`document.activeElement.getAttribute('aria-label')`), /^Approve, sends Yes/, 'real Shift+Tab returns to Approve'); }
            await key('Enter');
            await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'Enter sends the decision and draft', 6000);
            const expected = decision === 'Approve' ? 'Yes' : 'No';
            let sent, replies; // the box closes when the reply starts out, not when the server has it: poll the board (bounded) for it (task #28163)
            for (const end = Date.now() + 8000; ;) {
                sent = await httpJson('GET', '/api/board/' + B + '/messages?subscriber_id=Button%20Walker', undefined, tok);
                replies = sent.data.filter(m => m.subscriber_id === 'Operator' && m.content.startsWith('@Button Walker ' + expected));
                if (replies.length || Date.now() > end) break;
                await new Promise(r => setTimeout(r, 100)); // timer-ok: bounded poll of the server's board, not a UI wait
            }
            assert.equal(replies.length, 1, 'one complete reply is delivered, not a button click that loses the draft: ' + JSON.stringify(sent.data));
            if (draft) assert.ok(replies[0].content.includes(draft), 'the complete typed draft is delivered');
            if (image) assert.match(replies[0].content, /coral:\/\/artifacts\/[a-f0-9]{64}/, 'the real uploaded image is included');
            assert.ok(!(await mine()).some(a => a.id === draftId), 'the draft reply closes its question');
        }
        const denied = await httpJson('POST', '/api/board/' + B + '/asks/' + binary + '/buttons/' + binaryAsk.buttons[1].id + '/claim', {}, tok);
        assert.equal(denied.status, 403, 'an agent cannot send a decision as the Operator');
        // an agent's token cannot use a button, and a bad declaration is refused whole
        const bad = await httpJson('POST', `/api/board/${B}/messages`, { subscriber_id: 'Button Walker', content: '@Operator no?', ask: true, buttons: ['Run it=run:rm -rf /'] }, tok);
        assert.equal(bad.status, 400, 'a bad button refuses the post: ' + JSON.stringify(bad));
        const q1 = await ask('@Operator Which way? (one)', ['Go <b>ahead</b>=reply', `Look at it=open:task:${taskId}`, 'Wake it=wake:Button Walker']);
        const q2 = await ask('@Operator Ship it? (two)', ['Yes, ship it=reply']);
        await ask('@Operator Which way, on a phone? (three)', ['Go <b>ahead</b>=reply', `Look at it=open:task:${taskId}`, 'Wake it=wake:Button Walker']);
        let asks = await mine();
        assert.equal(asks.length, 3, JSON.stringify(asks));
        const first = asks.find(a => a.id === q1);
        assert.equal(first.buttons.length, 3);
        const claim403 = await httpJson('POST', `/api/board/${B}/asks/${q1}/buttons/${first.buttons[0].id}/claim`, {}, tok);
        assert.equal(claim403.status, 403, 'an agent token cannot claim: ' + JSON.stringify(claim403));

        // A real document button must leave both choices reusable. Wait for the action's final
        // refresh before asserting: checking as soon as the viewer opens missed the old settle race.
        const upload = await ev(`fetch('/api/board/${B}/operator-artifacts?session_id=${standIn.sid}', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'design.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: '# Document button regression\\nRead this design before deciding.' }).then(async r => ({ status: r.status, data: await r.json() }))`);
        assert.equal(upload.status, 201, JSON.stringify(upload));
        const documentQuestion = await ask('@Operator Read the design before deciding (document review)', [`Open document=open:artifact:${upload.data.id}`, 'Build the design=reply']);
        await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
        const documentRow = `[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].find(r => r.textContent.includes('(document review)'))`;
        await waitFor(`!!(${documentRow})`, 'the document question in Needs you', 15000);
        await ev(`(() => { const original = window.fetch; window.__askRefreshes = 0; window.__buttonSettles = 0; window.fetch = async function(u, ...args) { const r = await original.call(this, u, ...args); const path = String(u); if (path.includes('/api/operator-asks')) window.__askRefreshes++; if (/buttons\\/\\d+\\/settle/.test(path)) window.__buttonSettles++; return r; }; })()`);
        const reopenFromActivity = async () => {
            const record = await person('GET', '/api/activity');
            const action = record.data.actions.find(r => r.item_kind === 'question' && String(r.item_id) === String(documentQuestion));
            assert.ok(action, 'the question has an Activity record: ' + JSON.stringify(record));
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('activity')).then(() => true)`);
            const activityRow = `document.querySelector('#group-table-view .al-row[data-key="${action.id}"]')`;
            await waitFor(`!!(${activityRow})`, 'the question in Activity', 10000);
            assert.ok(await ev(`!!(${activityRow}).querySelector('button.ir-name')`), 'the question in Activity can be opened');
            await ev(`(${activityRow}).querySelector('button.ir-name').click(); true`);
            // an answered question opens as a thread (#15724); its Open on the Board button goes to the original message
            await waitFor(`!!document.querySelector('dialog.activity-thread-dialog[open] .activity-thread-board')`, 'the thread dialog opens', 10000);
            await ev(`document.querySelector('.activity-thread-board').click(); true`);
            await waitFor(`!!document.querySelector('.mb-message[data-message-id="${documentQuestion}"] [data-on-click="mb-msg-reply"]')`, 'Activity opens the original board question with Reply', 15000);
            assert.ok(await ev(`document.querySelector('.mb-message[data-message-id="${documentQuestion}"]').textContent.includes('(document review)')`), 'the original question can still be read');
        };
        for (let opening = 0; opening < 2; opening++) {
            await ev(`(${documentRow}).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
            await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'reopen the same question', 6000);
            assert.equal(await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].filter(b => !b.disabled).length`), 2, 'both choices remain usable');
            const reads = await ev('window.__askRefreshes');
            await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.textContent === 'Open document').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-body')?.textContent.includes('Read this design before deciding.')`, 'the actual document opens', 10000);
            await waitFor(`window.__askRefreshes > ${reads}`, 'the action finishes refreshing Needs you', 10000);
            const pending = (await mine()).find(a => a.id === documentQuestion);
            assert.ok(pending && pending.buttons.length === 2 && pending.buttons.every(b => b.state === 'pending'), 'opening a document leaves the question and both buttons pending: ' + JSON.stringify(pending));
            assert.equal(await ev('window.__buttonSettles'), 0, 'navigation never sends a settle request');
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
            await waitFor(`!!(${documentRow})`, 'the question remains in Needs you', 8000);
        }
        await reopenFromActivity(); // the same route works while the question is still pending
        assert.ok((await mine()).some(a => a.id === documentQuestion), 'opening Activity does not answer it');
        await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`!!(${documentRow})`, 'return to the unanswered question', 10000);
        await ev(`(${documentRow}).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
        await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'answer after reading', 6000);
        await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.textContent === 'Build the design').click(); true`);
        await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'the reply finishes', 6000);
        assert.ok(!(await mine()).some(a => a.id === documentQuestion), 'the reply settles the question');
        await reopenFromActivity(); // settled questions stay readable and replyable

        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w} px: `, which = mobile ? '(three)' : '(one)';
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
            const rowOf = text => `[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].find(r => r.textContent.includes(${JSON.stringify(text)}))`;
            await waitFor(`!!(${rowOf(which)})`, at + 'the question is in Needs you', 15000);
            const answer = text => ev(`(${rowOf(text)}).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
            const open = async text => { await answer(text); await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, at + 'the question opens', 6000); };
            const toast = () => ev(`[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ')`);

            // the dialog: every button, with what it does in the app's words; the label is text
            await open(which);
            const offers = await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer')].map(o => ({ label: o.querySelector('button').textContent, what: o.querySelector('.inbox-ask-offer-what').textContent, aria: o.querySelector('button').getAttribute('aria-label'), html: o.querySelector('button').innerHTML }))`);
            assert.equal(offers.length, 3, at + JSON.stringify(offers));
            assert.deepEqual(offers.map(o => o.what), ['Replies "Go <b>ahead</b>" as you', `Opens task #${taskId}`, 'Wakes Button Walker'], at + 'what each does, in our words');
            assert.ok(offers[0].html.includes('&lt;b&gt;') && !offers[0].html.includes('<b>'), at + 'the label is text, never markup: ' + offers[0].html);
            assert.ok(offers.every(o => o.aria.endsWith(': ' + o.what)), at + 'the accessible name says what it does');
            assert.ok(await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].every(b => b.getBoundingClientRect().height >= 44) && document.documentElement.scrollWidth <= innerWidth`), at + 'targets of 44 px, no sideways scroll');

            if (w === 1280) {
                await waitFor(`import(${S} + 'state.js').then(m => (m.state.liveSessions || []).some(s => s.session_id === ${JSON.stringify(standIn.sid)}))`, at + 'the agent is in the page\'s live list', 8000).catch(() => {}); // best effort: either way the wake cannot run (the agent is not asleep, or the page has not heard of it and the server says it is running, #14420 yet) and must be given back
                // Wake an agent that is not asleep: it fails in words and the button is given back (the question stays, all three buttons still there)
                // The harness answers the page's /api/sessions/live from its mocked agents, so the page cannot see the real stand-in there. "Wake it" asks the SERVER's own list before it would resume anything (#14420: a session that is running is never resumed): that one read goes to the real server (XMLHttpRequest, which the harness does not stub).
                await ev(`(() => { const f = window.fetch; window.fetch = function (u, o) { if (/^\\/api\\/sessions\\/live(\\?.*)?$/.test(String(u)) && ((o && o.method) || 'GET').toUpperCase() === 'GET') return new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('GET', String(u)); x.onload = () => res(new Response(x.responseText, { status: x.status, headers: { 'content-type': 'application/json' } })); x.onerror = () => rej(new TypeError('network')); x.send(); }); return f.apply(this, arguments); }; return true; })()`);
                await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.textContent === 'Wake it').click(); true`);
                await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, at + 'the dialog closes on a click', 6000);
                await waitFor(`/ is running|not asleep|not running on this computer/.test([...document.querySelectorAll('.toast')].map(t => t.textContent).join(' '))`, at + 'it says why: ' + await toast(), 8000);
                asks = await mine();
                const again = asks.find(a => a.id === q1);
                assert.ok(again && again.buttons.every(b => b.state === 'pending'), at + 'the failed wake was given back: ' + JSON.stringify(again));
                // Open the task: navigation keeps the question pending
                await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
                await waitFor(`!!(${rowOf('(one)')})`, at + 'the question is still in Needs you', 8000);
                await open('(one)');
                await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.textContent === 'Look at it').click(); true`);
                await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, at + 'closes', 6000);
                const stillPending = (await mine()).find(a => a.id === q1);
                assert.ok(stillPending && stillPending.buttons.every(b => b.state === 'pending'), at + 'opening the task keeps all choices pending');
            } else {
                await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-buttons .btn')].find(b => b.textContent === 'Close').click(); true`); // Close by its label (Dismiss, no reply is first now, #16371): nothing runs on a phone walk of the layout
                await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, at + 'closes', 6000);
            }
        }

        // a reply button: the server posts the stored label as a click and closes the question
        await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false }); // a desktop with a mouse, as the 1280 pass above (the 390 pass left touch on: a hover-less row since task #27128 has no hover Answer)
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, BASE + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => import(${S} + 'inbox_tab.js')).then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].some(r => r.textContent.includes('(two)'))`, 'the second question', 15000);
        await ev(`[...document.querySelectorAll('#group-table-view :is(.nl-row,tbody tr)')].find(r => r.textContent.includes('(two)')).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
        await waitFor(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'the second question opens', 6000);
        await ev(`[...document.querySelectorAll('dialog.inbox-ask-dialog .inbox-ask-offer button')].find(b => b.textContent === 'Yes, ship it').click(); true`);
        await waitFor(`!document.querySelector('dialog.inbox-ask-dialog[open]')`, 'closes', 6000);
        let reply = null;
        for (let i = 0; i < 40 && !reply; i++) {
            const m = await person('GET', `/api/board/${B}/messages/all`);
            reply = (m.data || []).find(x => x.subscriber_id === 'Operator' && /clicked the button labelled/.test(x.content) && x.content.includes('\"Yes, ship it\"'));
            if (!reply) await new Promise(r => setTimeout(r, 250)); // sleep-ok: the click's post
        }
        assert.ok(reply, 'the server posted the reply');
        assert.ok(reply.content.includes('@Button Walker') && reply.content.includes('"Yes, ship it"') && reply.content.includes('not a typed reply'), reply.content);
        assert.ok(!(await mine()).some(a => a.id === q2), 'the question is closed');
        console.log('inbox_ask_buttons_real_browser: ok');
    } finally { try { await restoreLaunchNotice(evp); } catch (e) {} if (standIn) await standIn.stop().catch(() => {}); if (evp) await removeBoards(evp, [B]).catch(() => {}); if (client) await client.close().catch(() => {}); }
})().catch(e => { console.error(e); process.exit(1); });
