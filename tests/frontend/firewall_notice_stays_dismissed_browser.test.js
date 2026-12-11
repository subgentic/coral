// Task #25803 (Windows walk #24731): the Windows Firewall warning came back on every page after it was dismissed, and it sat over the Settings
// dialog's CLI path field. Held at 1280 and 390: dismissed, the same warning does not show again after a reload (a changed one does), and while a
// dialog is open no field, select or button in it is under a warning. The server sends the warning on Windows only, so the page's own function is
// called with the text, as startup_status.js calls it on each load. Drives Chrome over CDP against the isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const FIREWALL = 'Windows Firewall lets other computers reach Coral on every port, more than it needs. Coral never makes firewall rules: Windows made these when someone clicked Allow on its prompt. To limit each rule to Private networks, open PowerShell as an administrator and run:\n- coral (C:\\Coral\\coral.exe) on the Public profile, for every port:\nSet-NetFirewallRule -Name \'TCP Query User{26C1}C:\\Coral\\coral.exe\' -Profile Private\nOr, to remove the rule instead:\nRemove-NetFirewallRule -Name \'TCP Query User{26C1}C:\\Coral\\coral.exe\'';
const CHANGED = FIREWALL.replace(/26C1/g, '7A11');
const show = text => `(async () => { const m = await import((window.__coralStatic || '/static/') + 'update_check.js'); m.showFirewallWarning(${JSON.stringify(text)}); return !!document.getElementById('firewall-warning-toast'); })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const load = async () => {
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await waitFor(`!!document.getElementById('agent-search-input')`, 'the page', 15000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h] of [[1280, 800], [390, 844]]) {
            console.log(`${w} px`);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: false });
            await load();
            await ev(`localStorage.removeItem('coral-firewall-dismissed'); true`);
            assert.equal(await ev(show(FIREWALL)), true, 'a new warning shows');

            // A dialog is in front: none of its controls is under a warning.
            await ev(`(async () => { await window.showSettingsModal('providers'); return true; })()`);
            await waitFor(`!!document.querySelector('#settings-modal input[name="cli_path_claude"]')`, 'Settings > Providers', 10000);
            await ev(`document.querySelector('#settings-modal input[name="cli_path_claude"]').scrollIntoView({ block: 'end' }); true`);
            const covered = await ev(`(() => { const warn = [...document.querySelectorAll('#warning-toasts > *')].map(t => t.getBoundingClientRect()).filter(r => r.width && r.height);
                const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
                return [...document.querySelectorAll('#settings-modal :is(input, select, textarea, button)')].filter(c => c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden')
                    .filter(c => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && warn.some(x => hit(x, r)); }).map(c => c.name || c.id || c.textContent.trim().slice(0, 30)); })()`);
            assert.deepEqual(covered, [], 'no control of the open dialog is under a warning');
            await ev(`window.hideSettingsModal(); true`);
            await waitFor(`!!document.querySelector('#firewall-warning-toast') && document.querySelector('#firewall-warning-toast').getClientRects().length > 0`, 'the warning back once the dialog closes', 5000);

            // Dismissed, it stays away on the next load while the server says the same; a changed warning shows.
            await ev(`document.querySelector('#firewall-warning-toast .update-toast-close').click(); true`);
            await load();
            assert.equal(await ev(show(FIREWALL)), false, 'the same warning, dismissed, does not come back after a reload');
            assert.equal(await ev(show(CHANGED)), true, 'a different warning (the rules changed) shows');
            console.log('   ✓');
        }
    } finally {
        await ev(`localStorage.removeItem('coral-firewall-dismissed'); true`).catch(() => {}); // the next suite in this browser starts with no dismissal
        await Emulation.clearDeviceMetricsOverride().catch(() => {}); await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
