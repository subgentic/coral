// Task #27640: Chat composer "+" menu replaces expanded send options, removes the separate image icon,
// wires Add Image / Add Skill / Add Reminder / Add File (including non-image file chip & send),
// moves the 3 old send options into the phone header's ... menu (a computer's header ... is hidden for now, task #27823), and leaves team board chat untouched.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR || '';

const EXPECTED_ITEMS = ['Add Image', 'Add Skill', 'Add Reminder', 'Add File'];
const MOVED_ITEMS = [
    'Send and remind about team messages',
    'Send starting instructions again',
    'Send message-board instructions',
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const key = async (k, code, vk, text) => {
        await Input.dispatchKeyEvent({ type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, text });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
        await ev(framesJs(2));
    };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        for (const [tag, w, h, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: SHOTS ? 2 : 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();

            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('team-dev', 'T', 4, { sleeping: false, session_id: 'team-dev-id', board_project: 'team-alpha', display_name: 'Team Dev', agent_type: 'claude' }); true`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === 'team-dev')`, `${tag}: agent listed`, 10000);
            await ev(`window.selectLiveSession('team-dev', 'claude', 'team-dev-id', 'local'); true`);

            const triggerSel = mobile ? '.mobile-send-options-btn' : '.btn-send-dropdown';
            await waitFor(`!!document.querySelector('${triggerSel}') && document.querySelector('${triggerSel}').getClientRects().length > 0`, `${tag}: + trigger visible`, 10000);
            await ev(framesJs(3));

            // 1. Separate image icon removed from #command-pane
            const imgBtnCount = await ev(`document.querySelectorAll('#command-pane .attach-image-btn').length`);
            assert.equal(imgBtnCount, 0, `${tag}: separate .attach-image-btn must be removed from #command-pane`);

            // 2. Trigger button aria-label is "Add to message" and has menu semantics
            const triggerInfo = await ev(`(() => {
                const b = document.querySelector('${triggerSel}');
                return {
                    label: b.getAttribute('aria-label'),
                    popup: b.getAttribute('aria-haspopup'),
                    expanded: b.getAttribute('aria-expanded'),
                    text: b.textContent.trim(),
                };
            })()`);
            assert.equal(triggerInfo.label, 'Add to message', `${tag}: trigger aria-label`);
            assert.equal(triggerInfo.popup, 'menu', `${tag}: trigger aria-haspopup`);
            assert.equal(triggerInfo.expanded, 'false', `${tag}: trigger starts collapsed`);

            // 3. Keyboard: ArrowDown opens menu on first item, arrows navigate, Escape closes & returns focus
            await ev(`document.querySelector('${triggerSel}').focus(); true`);
            await key('ArrowDown', 'ArrowDown', 40);
            const openInfo = await ev(`(() => {
                const b = document.querySelector('${triggerSel}');
                const m = b.parentElement.querySelector('.send-btn-menu');
                const items = [...m.querySelectorAll('.send-menu-item')].filter(x => x.getClientRects().length > 0);
                return {
                    expanded: b.getAttribute('aria-expanded'),
                    visible: m.style.display !== 'none' && m.getClientRects().length > 0,
                    labels: items.map(x => x.textContent.trim()),
                    focusedLabel: document.activeElement?.textContent?.trim() || '',
                };
            })()`);
            assert.equal(openInfo.expanded, 'true', `${tag}: ArrowDown opens menu`);
            assert.equal(openInfo.visible, true, `${tag}: menu visible`);
            assert.deepEqual(openInfo.labels, EXPECTED_ITEMS, `${tag}: exact 4 items in order`);
            assert.equal(openInfo.focusedLabel, 'Add Image', `${tag}: first item focused on ArrowDown`);
            if (SHOTS) {
                fs.mkdirSync(SHOTS, { recursive: true });
                await ev(framesJs(3));
                const shot = await Page.captureScreenshot({ format: 'png' });
                fs.writeFileSync(path.join(SHOTS, `after-${tag}.png`), Buffer.from(shot.data, 'base64'));
            }

            await key('ArrowDown', 'ArrowDown', 40);
            assert.equal(await ev(`document.activeElement?.textContent?.trim()`), 'Add Skill', `${tag}: ArrowDown moves to Add Skill`);
            await key('ArrowDown', 'ArrowDown', 40);
            assert.equal(await ev(`document.activeElement?.textContent?.trim()`), 'Add Reminder', `${tag}: ArrowDown moves to Add Reminder`);
            await key('ArrowDown', 'ArrowDown', 40);
            assert.equal(await ev(`document.activeElement?.textContent?.trim()`), 'Add File', `${tag}: ArrowDown moves to Add File`);
            await key('ArrowUp', 'ArrowUp', 38);
            assert.equal(await ev(`document.activeElement?.textContent?.trim()`), 'Add Reminder', `${tag}: ArrowUp moves back to Add Reminder`);

            await key('Escape', 'Escape', 27);
            const afterEsc = await ev(`(() => {
                const b = document.querySelector('${triggerSel}');
                const m = b.parentElement.querySelector('.send-btn-menu');
                return {
                    expanded: b.getAttribute('aria-expanded'),
                    closed: m.style.display === 'none',
                    focused: document.activeElement === b,
                };
            })()`);
            assert.deepEqual(afterEsc, { expanded: 'false', closed: true, focused: true }, `${tag}: Escape closes menu and returns focus to + button`);

            // 4. Add Skill flow inserts '$' and opens the skill picker
            await ev(`document.querySelector('${triggerSel}').click(); true`);
            await ev(framesJs(2));
            await ev(`document.querySelector('${triggerSel}').parentElement.querySelector('[data-on-click="composer-add-skill"]').click(); true`);
            await waitFor(`document.getElementById('command-input').value.includes('$') && document.activeElement === document.getElementById('command-input')`, `${tag}: Add Skill inserts $ and focuses composer`, 5000);
            await ev(`document.getElementById('command-input').value = ''; document.getElementById('command-input').dispatchEvent(new Event('input', { bubbles: true })); true`);

            // 4b. Add Reminder opens Info -> Reminders on a local agent
            await ev(`document.querySelector('${triggerSel}').click(); true`);
            await ev(framesJs(2));
            await ev(`document.querySelector('${triggerSel}').parentElement.querySelector('[data-on-click="composer-add-reminder"]').click(); true`);
            await waitFor(`document.querySelector('#agentic-state .agentic-tab[data-tab="info"]')?.classList.contains('active')`, `${tag}: Add Reminder opens Info tab`, 5000);
            if (mobile) {
                await ev(`document.getElementById('popout-panel-toggle-btn')?.click(); true`);
                await ev(framesJs(2));
            }

            // 4c. Team board chat keeps its own image icon untouched
            const boardImgCount = await ev(`document.querySelectorAll('#board-chat-input-pane .attach-image-btn').length`);
            assert.equal(boardImgCount, 1, `${tag}: team board chat (#board-chat-input-pane) keeps its .attach-image-btn`);

            // 5. Add File flow accepts a non-image file (e.g. notes.txt), shows a generic file chip (no broken img), and removes cleanly
            await ev(`(() => {
                const input = document.getElementById('attach-file-input');
                if (!input) throw new Error('missing #attach-file-input');
                const dt = new DataTransfer();
                dt.items.add(new File(['hello from task 27640'], 'notes.txt', { type: 'text/plain' }));
                input.files = dt.files;
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            })()`);
            await waitFor(`document.querySelectorAll('#image-attachments .ac-thumb-ready').length === 1`, `${tag}: non-image file uploaded and shown as chip`, 10000);
            const fileChip = await ev(`(() => {
                const chip = document.querySelector('#image-attachments .ac-thumb-ready');
                return {
                    name: chip.querySelector('.picture-name')?.textContent?.trim(),
                    hasImg: !!chip.querySelector('img'),
                    hasOpenBtn: !!chip.querySelector('.image-attachment-open'),
                    hasFileIcon: !!chip.querySelector('.ac-thumb-file'),
                };
            })()`);
            assert.equal(fileChip.name, 'notes.txt', `${tag}: file chip shows filename`);
            assert.equal(fileChip.hasImg, false, `${tag}: non-image chip has no img thumbnail`);
            assert.equal(fileChip.hasOpenBtn, false, `${tag}: non-image chip has no inline enlarge button`);
            assert.equal(fileChip.hasFileIcon, true, `${tag}: non-image chip renders file icon`);
            await ev(`document.querySelector('#image-attachments .image-attachment-remove').click(); true`);
            await waitFor(`document.querySelectorAll('#image-attachments .ac-thumb').length === 0`, `${tag}: file chip removed`, 4000);

            // 6. The 3 old send options: the phone header's ⋯ menu keeps them; a computer's header ⋯ (More agent actions) is hidden for now (the Operator, task #27823), so no
            // header button offers them and the header keeps no ⋯ for them
            if (mobile) {
                await waitFor(`!!document.querySelector('#phone-agent-more-btn') && document.querySelector('#phone-agent-more-btn').getClientRects().length > 0`, `${tag}: header ... button visible`, 8000);
                await ev(`document.querySelector('#phone-agent-more-btn').click(); true`);
                await waitFor(`!document.querySelector('#phone-agent-more-btn-menu').hidden`, `${tag}: header ... menu opens`, 5000);
                const headerItems = await ev(`[...document.querySelectorAll('#phone-agent-more-btn-menu button[role^="menuitem"]')].filter(b => !b.hidden).map(b => b.textContent.trim())`);
                for (const label of MOVED_ITEMS) {
                    assert.ok(headerItems.includes(label), `${tag}: header ... menu must contain "${label}" (got ${JSON.stringify(headerItems)})`);
                }
                assert.ok(headerItems.includes('Model and thinking'), '390: phone header ... menu keeps Model and thinking');
                await ev(`document.querySelector('#phone-agent-more-btn').click(); true`);
            } else {
                const desk = await ev(`(() => { const h = document.querySelector('#live-session-view .terminal-header'), shown = e => !!e && e.getClientRects().length > 0;
                    return { more: shown(document.getElementById('agent-header-more-btn')), flag: h.hasAttribute('data-agent-more'),
                        labels: [...h.querySelectorAll('button')].filter(shown).map(b => (b.textContent + ' ' + (b.getAttribute('aria-label') || '')).trim()).filter(t => ${JSON.stringify(MOVED_ITEMS)}.some(m => t.includes(m)) || /More agent actions/.test(t)) }; })()`);
                assert.equal(desk.more, false, `${tag}: no header ⋯ (More agent actions) on a computer (task #27823)`);
                assert.equal(desk.flag, false, `${tag}: the header is not marked as having that menu`);
                assert.deepEqual(desk.labels, [], `${tag}: no header button offers the moved send options or More agent actions`);
            }

            console.log(`   ✓ ${tag} px`);
        }
        console.log('PASS composer + menu replaces send options at 1280 and 390');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
