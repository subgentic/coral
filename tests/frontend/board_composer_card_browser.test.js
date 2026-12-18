// The team board's message box is the chat composer's card (#6239): one rounded box, the UI font, a box that grows with its
// text, the shared picture icon in the editor corner, Send below, and the chat focus ring. Its keys are the chat's
// (Enter sends, Shift+Enter adds a line; the keyboard suite covers them). Desktop and a 390 px phone, light and dark.
// SHOT_DIR=<dir> also saves a screenshot of each state.
// Run against an isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const board = `card-board-${Date.now()}`;
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async name => {
        if (!process.env.SHOT_DIR) return;
        await new Promise(r => setTimeout(r, 300)); // sleep-ok: let the focus ring's transition end before the capture
        fs.writeFileSync(`${process.env.SHOT_DIR}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
    };
    const open = async (width, height, mobile, theme) => {
        await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 2, mobile });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-theme', '${theme}'); document.documentElement.setAttribute('data-theme', '${theme}'); true`);
        await coralReady(ev);
        await ev(`(async () => { for (const c of ['Plan for the release', 'Looks good, shipping it']) await fetch('/api/board/${board}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'card', as: 'QA', content: c }) }); return true; })()`);
        await ev(`window.__m.add('card-agent', 'A', 3, { sleeping: false, board_project: ${JSON.stringify(board)} }); true`);
        await new Promise(r => setTimeout(r, 600)); // sleep-ok: the first live list renders from several answers; no single completion event
        await ev(`window.selectLiveSession('card-agent', 'claude', 'card-agent-id', 'local'); true`);
        await waitFor(`!!document.getElementById('agentic-panel-board')`, 'the panel', 8000);
        if (mobile) await ev(`(document.getElementById('popout-panel-toggle-btn') || document.getElementById('panel-toggle-btn')).click(); true`); // the phone shows the side panel as an overlay
        await ev(`(async () => { const m = await import(${S} + 'render.js'); m.showBoardChatTab(${JSON.stringify(board)}); window.switchAgenticTab('board', 'top'); return true; })()`);
        await waitFor(`document.querySelectorAll('#board-panel-msgs .mb-message').length >= 2 && !!document.getElementById('board-panel-input').offsetParent`, 'the messages and the box', 10000);
    };
    const measure = () => ev(`(() => {
        const r = e => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
        const pane = document.getElementById('board-chat-input-pane'), ta = document.getElementById('board-panel-input');
        const chip = pane.querySelector('.attach-image-btn'), send = pane.querySelector('.btn-send');
        const cs = e => getComputedStyle(e);
        return {
            pane: r(pane), ta: r(ta), chip: r(chip), send: r(send),
            radius: parseFloat(cs(pane).borderTopLeftRadius), paneBorder: cs(pane).borderTopColor,
            taBorder: cs(ta).borderTopWidth, taBg: cs(ta).backgroundColor, taFont: cs(ta).fontFamily, uiFont: cs(document.body).fontFamily,
            placeholder: ta.placeholder, sendRadius: cs(send).borderTopLeftRadius, chipText: chip.textContent.trim(), chipLabel: chip.getAttribute('aria-label') || chip.textContent.trim(),
            sendName: send.getAttribute('aria-label'), handle: !!document.querySelector('.board-chat-resize-handle'),
            focusBorder: cs(pane).borderTopColor, accent: cs(document.documentElement).getPropertyValue('--accent').trim(),
            hscroll: document.documentElement.scrollWidth > innerWidth + 1, winH: innerHeight,
            order: [...pane.querySelectorAll('textarea, .attach-image-btn, .btn-send')].map(e => e.id || e.className.split(' ').pop()),
            agentHasAttachIcon: !!document.querySelector('#command-pane .attach-image-btn'),
            icon: chip.querySelector('.material-icons').outerHTML,
            noteHidden: pane.querySelector('.ac-images-hint').hidden,
        };
    })()`);
    const check = async where => {
        const m = await measure();
        assert.equal(await ev(`!!document.querySelector('#board-chat-input-pane .attach-image-btn .material-icons') && !document.querySelector('#board-chat-input-pane .board-mention-chip')`), true, `${where}: shared image icon and no @all button`);
        assert.equal(m.placeholder, 'Message the team (the Orchestrator reads every post; @ to mention)', `${where}: placeholder`);
        assert.ok(m.radius >= 12, `${where}: one rounded box (radius ${m.radius})`);
        assert.equal(m.taBorder, '0px', `${where}: the text has no box of its own inside the card`);
        assert.equal(m.taBg, 'rgba(0, 0, 0, 0)', `${where}: the text sits on the card`);
        assert.ok(!/mono|courier|consolas|menlo/i.test(m.taFont), `${where}: the UI font, not monospace (${m.taFont})`);
        assert.ok(m.ta.b <= m.send.t + 1, `${where}: Send stays below the text`);
        assert.ok(m.pane.r - m.chip.r < 24 && m.chip.t >= m.ta.t - 1 && m.chip.t < m.ta.b, `${where}: image control is in the text editor right corner`);
        assert.equal(m.chipLabel,'Attach an image to the team board',`${where}: board-specific label approved by Orchestrator`);
        assert.equal(m.agentHasAttachIcon, false, `${where}: agent composer removed its separate image icon (#27640) while team board chat kept its own`);
        assert.ok(m.icon.includes('image'), `${where}: board composer keeps the picture glyph`);
        assert.ok(m.noteHidden,`${where}: privacy note waits for a picture`);
        if(where.startsWith('phone')) assert.ok(m.chip.w>=44 && m.chip.h>=44,`${where}: picture target44px`);
        assert.ok(m.pane.r - m.send.r < 24 && m.send.b <= m.pane.b, `${where}: Send is at the bottom right of the card`);
        assert.ok(Math.abs(m.send.w - m.send.h) < 1 && parseFloat(m.sendRadius) > 0 && parseFloat(m.sendRadius) < m.send.w / 2 - 1, `${where}: Send is the family's square primary icon button, a rounded square (${m.send.w}x${m.send.h}, radius ${m.sendRadius})`); // the composer family moved to the button family (#9570): not the old circle
        assert.equal(m.chipText, 'image', `${where}: icon only`);
        assert.equal(m.sendName, 'Send message', `${where}: Send keeps its name`);
        assert.equal(m.handle, false, `${where}: no fixed-height resize handle`);
        assert.ok(m.pane.h < m.winH * 0.3, `${where}: an empty box is short, not a tall square (${Math.round(m.pane.h)}px)`);
        assert.ok(!m.hscroll, `${where}: no horizontal scroll`);
        assert.deepEqual(m.order, ['board-panel-input', 'attach-image-btn', 'btn-send'], `${where}: Tab order: text, picture, Send`);
        return m;
    };
    const grows = async where => {
        const h0 = (await measure()).ta.h;
        await ev(`document.getElementById('board-panel-input').focus(); true`);
        await Input.insertText({ text: 'line one' });
        for (const l of ['line two', 'line three', 'line four']) { await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8, text: '\r' }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8 }); await Input.insertText({ text: l }); }
        const m = await measure();
        assert.ok(m.ta.h > h0 + 30, `${where}: the box grows with its lines (${h0} -> ${m.ta.h})`);
        assert.ok(m.ta.h <= m.winH * 0.4 + 1, `${where}: and stops at 40% of the window`);
        await shot(where.replace(/\W+/g, '_') + '_typed');
        await ev(`document.getElementById('board-panel-input').value = ''; true`);
        assert.ok((await measure()).ta.h <= h0 + 1, `${where}: clearing it (a send) shrinks the box back`);
    };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of [['desktop', 1280, 900, false], ['phone', 390, 844, true]]) {
            for (const theme of ['dark', 'light']) {
                const where = `${label} ${theme}`;
                console.log(`${where}`);
                await open(w, h, mobile, theme);
                await shot(where.replace(/\W+/g, '_') + '_empty');
                if (process.env.CORAL_CAPTURE_BASELINE) continue;
                await check(where);
                await grows(where);
                // An invented PNG uses the real field-image upload and board message endpoint.
                await ev(`(async()=>{const c=document.createElement('canvas');c.width=24;c.height=16;c.getContext('2d').fillRect(0,0,24,16);const f=new File([await new Promise(r=>c.toBlob(r,'image/png'))],'Reference.png',{type:'image/png'});const dt=new DataTransfer();dt.items.add(f);const input=document.querySelector('#board-chat-input-pane input[type=file]');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
                await waitFor(`!!document.querySelector('#board-chat-input-pane .ac-images img') && !document.querySelector('#board-chat-input-pane .ac-images-hint').hidden`, 'picture and privacy note');
                await waitFor(`!document.querySelector('#board-chat-input-pane .ac-images').textContent.includes('Uploading')`, 'picture uploaded');
                await waitFor(`(()=>{const b=document.querySelector('#board-chat-input-pane .btn-send').getBoundingClientRect();return b.top>=0 && b.bottom<=innerHeight;})()`, 'Send visible after attachment layout settles');
                await shot(where.replace(/\W+/g, '_')+'_attached');
                const words='@all Picture reference '+where;
                await ev(`document.getElementById('board-panel-input').value=${JSON.stringify(words)};document.querySelector('#board-chat-input-pane .btn-send').click();true`);
                await waitFor(`document.getElementById('board-panel-input').value===''`, 'picture message sent');
                const sent=await ev(`fetch('/api/board/${board}/messages/all?limit=50').then(r=>r.json()).then(j=>(Array.isArray(j)?j:j.messages||[]).find(m=>m.content.startsWith(${JSON.stringify(words)})))`);
                assert.ok(sent,`${where}: manually typed @all and words stored`);const links=sent.content.match(/coral:\/\/artifacts\/[a-f0-9]{64}/g)||[];assert.equal(links.length,1,`${where}: picture reference stored with message`);
                const picture=await ev(`fetch('/api/artifacts/'+${JSON.stringify(links[0].split('/').at(-1))}).then(async r=>({ok:r.ok,type:r.headers.get('content-type'),bytes:Array.from(new Uint8Array(await r.arrayBuffer()).slice(0,8))}))`);
                assert.ok(picture.ok && picture.type.startsWith('image/png'),`${where}: real uploaded picture remains readable`);assert.deepEqual(picture.bytes,[137,80,78,71,13,10,26,10],`${where}: PNG bytes preserved`);
                assert.ok(await ev(`document.querySelector('#board-chat-input-pane .ac-images-hint').hidden`),`${where}: privacy note hides again after sending`);
                // The focus ring is the chat's: the card's border turns to the accent while the box has focus.
                await ev(`document.getElementById('board-panel-input').focus(); true`);
                await new Promise(r => setTimeout(r, 300)); // sleep-ok: the border's colour transition (0.15 s) has to end
                const ring = await ev(`(() => { const p = document.getElementById('board-chat-input-pane'); const c = document.createElement('i'); c.style.color = getComputedStyle(document.documentElement).getPropertyValue('--accent'); document.body.appendChild(c); const a = getComputedStyle(c).color; c.remove(); return { border: getComputedStyle(p).borderTopColor, accent: a }; })()`);
                assert.equal(ring.border, ring.accent, `${where}: the card's border is the accent while the box has focus`);
            }
        }
        console.log('\nAll board composer card checks passed');
    } finally { await removeBoards(ev, [board]); await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
