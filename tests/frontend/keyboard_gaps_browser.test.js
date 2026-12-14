// Three keyboard gaps from the keyboard-only walk (task #26412): Ctrl+` into the terminal view puts the keys in the terminal's input (it was left on the hidden message box, and no key reached the terminal);
// the New team folder field shows itself when the keyboard lands on it (it is clipped away, so focus there had no ring or caret); and in the command list, Enter right after typing runs the filtered match, not the
// row the earlier list had first (the list is redrawn 150 ms after typing). CDP through agent_view_harness.js; the terminal's input is stood in by a textarea named as the real one is, made a moment after the view opens.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const key = (k, code, modifiers = 0) => Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, modifiers }).then(() => Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, modifiers }));
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);

        // 1. Ctrl+` into the terminal view
        await ev(`(() => { for (const id of ['live-view-btn-terminal', 'live-view-btn-chat', 'command-input', 'terminal-container']) document.getElementById(id)?.remove();
            const mk = (tag, id) => document.body.appendChild(Object.assign(document.createElement(tag), { id }));
            const term = mk('button', 'live-view-btn-terminal'), chat = mk('button', 'live-view-btn-chat'), box = mk('textarea', 'command-input'), cont = mk('div', 'terminal-container');
            term.textContent = 'Terminal'; chat.textContent = 'Chat'; chat.className = 'active';
            term.addEventListener('click', () => { term.classList.add('active'); chat.classList.remove('active'); setTimeout(() => { const t = cont.appendChild(document.createElement('textarea')); t.setAttribute('aria-label', 'Terminal: stand-in'); }, 60); });
            chat.addEventListener('click', () => { chat.classList.add('active'); term.classList.remove('active'); });
            box.focus(); return true; })()`);
        await key('`', 'Backquote', 2);
        await waitFor(`document.activeElement && document.activeElement.matches('textarea[aria-label^="Terminal:"]')`, 'the keyboard in the terminal after Ctrl+`', 6000)
            .catch(async () => problems.push('Ctrl+` into the terminal left the focus on ' + await ev(`document.activeElement && (document.activeElement.id || document.activeElement.tagName)`)));
        await ev(`for (const id of ['live-view-btn-terminal', 'live-view-btn-chat', 'command-input', 'terminal-container']) document.getElementById(id)?.remove(); true`);

        // 2. the folder field shows itself under the keyboard
        await ev(`(async () => { await window.showLaunchModal(); window._selectLaunchType('team'); return true; })()`);
        await waitFor(`!!document.getElementById('launch-team-dir') && document.getElementById('launch-team-dir').getClientRects().length > 0`, 'the New team folder field shown', 8000)
            .catch(async () => problems.push('the folder field never showed: ' + await ev(`(() => { const m = document.getElementById('launch-modal'); return m ? getComputedStyle(m).display + ' step=' + (document.getElementById('launch-step-team')?.dataset.stage || '?') + ' team-step-shown=' + !!document.getElementById('launch-step-team')?.getClientRects().length : 'no modal'; })()`)));
        const box = await ev(`(() => { const i = document.getElementById('launch-team-dir'); i.focus(); const r = i.getBoundingClientRect(); return { focused: document.activeElement === i, w: r.width, h: r.height }; })()`);
        if (!box.focused || box.w < 60 || box.h < 20) problems.push('the folder field is focused but clipped away: ' + JSON.stringify(box));
        await key('Escape', 'Escape');
        await waitFor(`(() => { const m = document.getElementById('launch-modal'); return !m || getComputedStyle(m).display === 'none'; })()`, 'the New team dialog closed', 4000);

        // 3. the command list: Enter right after typing runs the filtered match
        await ev(`window.__ran = []; window.showSettingsModal = () => window.__ran.push('settings'); true`);
        const MOD = (await ev(`/Mac/i.test(navigator.platform)`)) ? 4 : 2; // Cmd on a Mac, Ctrl elsewhere
        await key('p', 'KeyP', MOD | 8);
        await waitFor(`!!document.getElementById('jump-modal') && getComputedStyle(document.getElementById('jump-modal')).display !== 'none' && document.activeElement.id === 'jump-input'`, 'the command list', 5000);
        await ev(`(() => { const i = document.getElementById('jump-input'); i.value = 'shortcuts'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
        await waitFor(`getComputedStyle(document.getElementById('jump-modal')).display === 'none'`, 'the list closed by Enter', 4000);
        const ran = await ev(`window.__ran`);
        if (ran.length) problems.push('Enter right after typing ran the earlier first row: ' + ran.join(','));
        await waitFor(`/Keyboard shortcuts/i.test(document.body.innerText)`, 'the filtered match (Keyboard shortcuts) ran', 4000).catch(() => problems.push('Enter right after typing did not run the filtered match'));
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'keyboard gaps:\n  ' + problems.join('\n  '));
    console.log('PASS Ctrl+` focuses the terminal, the folder field shows its focus, Enter in the command list acts on the filtered list');
})().catch(e => { console.error(e); process.exit(1); });
