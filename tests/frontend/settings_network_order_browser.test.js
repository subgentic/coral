// Settings > Coral Hub and remote access (#10481 point 4, Beta; #25097 phone walk M7): the pane starts with "Open Coral on your phone" (one sentence, Connect to Coral Hub, a small same-Wi-Fi link),
// Coral Hub's status follows, and Remote access, the setup code, self-hosted Hub keys and Manage other computers are in one closed Advanced fold. Coral Hub has one way in: one "Connect to Coral Hub"
// button, not two with the same name. Connected, the pairing QR is in the phone group. Isolated dev server; the connected state is a stubbed /api/cloud/status.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const fs = require('node:fs'), path = require('node:path');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; const { data } = await Page.captureScreenshot({ format: 'png' }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64')); };
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(async () => { await window.showSettingsModal(); return true; })()`); // opened all the way: its end puts a phone back on the list of sections (settings_dialog.js openSettingsGroup), which a tab picked before it undoes (task #25290: on Linux CI the pane was shown but the list was drawn)
            await waitFor(`!!document.getElementById('settings-tab-network')`, 'the Network tab', 15000);
            await ev(`document.getElementById('settings-tab-network').click(); true`);
            await waitFor(`!!document.getElementById('settings-pane-network') && !document.getElementById('settings-pane-network').hidden`, 'the Network pane', 8000);
            await waitFor(`[...document.querySelectorAll('#settings-pane-network .sv-heading, #settings-pane-network h4, #settings-pane-network h5')].some(e => e.getClientRects().length > 0 && /^Open Coral on your phone$/i.test(e.textContent.trim()))`, 'the pane drawn its groups', 8000) // the pane can be shown a frame before its fields are
                .catch(async e => { // say what the pane shows instead (task #25290: this timed out only on Linux CI)
                    const seen = await ev(`(() => { const p = document.getElementById('settings-pane-network'), t = document.getElementById('net-phone-title'), g = document.getElementById('net-group-phone'); const box = e => e ? { rects: e.getClientRects().length, hidden: e.hidden, display: getComputedStyle(e).display, parent: e.parentElement && (e.parentElement.id || e.parentElement.className) } : null;
                        return { heads: [...p.querySelectorAll('.sv-heading, h4, h5')].map(h => h.textContent.trim() + (h.getClientRects().length ? '' : ' (not drawn)')), title: box(t), group: box(g), rows: document.getElementById('settings-network-rows')?.children.length, text: p.innerText.slice(0, 400), up: (() => { const out = []; for (let a = p; a && a !== document.documentElement; a = a.parentElement) { const cs = getComputedStyle(a), r = a.getBoundingClientRect(); out.push((a.id || a.tagName + '.' + String(a.className).split(' ').join('.')) + ' ' + cs.display + '/' + cs.visibility + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + (a.hidden ? ' hidden' : '') + ' rects=' + a.getClientRects().length); } return out; })(), body: document.body.className, inner: innerWidth }; })()`).catch(x => 'eval failed: ' + x.message);
                    throw new Error(e.message + ' at ' + w + ': ' + JSON.stringify(seen));
                });
            await new Promise(r => setTimeout(r, 1500)); // sleep-ok: the status groups fill from their requests
            await shot(`phone-${w}-not-connected`);
            const pane = await ev(`(() => { const p = document.getElementById('settings-pane-network'); const shown = e => e.getClientRects().length > 0; const heads = [...p.querySelectorAll('h4, h5, .sv-heading, [id^="net-"][id$="-title"], .settings-group-title')].filter(shown).map(e => ({ text: e.textContent.trim(), y: Math.round(e.getBoundingClientRect().top) })).sort((a, b) => a.y - b.y);
                const connect = [...p.querySelectorAll('button')].filter(b => shown(b) && /^Connect to Coral Hub/i.test((b.textContent || b.getAttribute('aria-label') || '').trim())).map(b => b.textContent.trim()); return { heads, connect }; })()`);
            const texts = pane.heads.map(h => h.text);
            const phone = texts.findIndex(t => /^Open Coral on your phone$/i.test(t));
            assert.ok(phone >= 0, 'the pane has a group "Open Coral on your phone": ' + JSON.stringify(texts));
            assert.ok(phone <= 1, 'it is the first group of the pane (after the pane title): ' + JSON.stringify(texts));
            assert.ok(!texts.some(t => /Use from other devices|^Status$/.test(t)), 'no jargon-first group and no empty Status group: ' + JSON.stringify(texts));
            assert.ok(pane.connect.length <= 1, 'Coral Hub has one Connect button, not several: ' + JSON.stringify(pane.connect));
            const group = await ev(`(() => { const g = document.getElementById('net-group-phone'); const shown = e => !!e && e.getClientRects().length > 0; const b = g.querySelector('[data-editions="open"]'), w = g.querySelector('[data-on-click="m-show-mobile-connect-modal"]');
                return { line: document.getElementById('net-phone-line').textContent.trim(), connect: shown(b) ? b.textContent.trim() : '', wifi: shown(w) ? w.textContent.trim() : '' }; })()`);
            assert.match(group.line, /^Use Coral from your phone, anywhere\. Connect this computer to Coral Hub first/, 'one plain sentence says what is needed');
            assert.equal(group.connect, 'Connect to Coral Hub…', 'the phone group offers Connect to Coral Hub');
            assert.equal(group.wifi, 'Use on your phone without Coral Hub', 'a small same-Wi-Fi link');
            const fold = await ev(`(() => { const d = document.getElementById('net-advanced'); const inside = id => !!document.getElementById(id)?.closest('#net-advanced'); return { open: d?.open, summary: d?.querySelector('summary')?.textContent.trim(), remote: inside('settings-remote-access-enabled'), setup: inside('net-group-setup'), keys: inside('net-group-keys'), manage: inside('settings-hub-mode-enabled'), hub: inside('net-group-hub') }; })()`);
            assert.deepEqual(fold, { open: false, summary: 'Advanced', remote: true, setup: true, keys: true, manage: true, hub: false }, 'Remote access, the setup code, self-hosted Hub keys and Manage other computers are under one closed Advanced fold; Coral Hub stays out');
            await ev(`document.getElementById('net-advanced').open = true; true`);
            await waitFor(`!!document.querySelector('#net-group-keys #hub-join-keys')`, 'the self-hosted Hub keys in the fold', 8000);
            await ev(`document.getElementById('net-advanced').scrollIntoView({ block: 'start' }); true`); await shot(`phone-${w}-advanced-open`);
            await ev(`document.getElementById('net-advanced').open = false; document.getElementById('settings-pane-network').scrollIntoView({ block: 'start' }); true`);
            await ev(`document.querySelector('#net-group-phone [data-on-click="m-show-mobile-connect-modal"]').click(); true`);
            await waitFor(`!!document.getElementById('mobile-connect-modal') && getComputedStyle(document.getElementById('mobile-connect-modal')).display !== 'none'`, 'the same-Wi-Fi link opens Use on your phone', 8000);
            await ev(`(() => { const m = document.getElementById('mobile-connect-modal'); m.querySelector('[data-on-click*="close"], .modal-close, .close-btn')?.click(); if (getComputedStyle(m).display !== 'none') m.style.display = 'none'; return true; })()`);
            // connected: the phone line says so, Connect leaves, and the pairing QR is the phone group's own
            await ev(`(async () => { const real = window.fetch; const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
                window.fetch = async (url, opts = {}) => { const u = String(url); if (u.endsWith('/api/cloud/status')) return json({ configured: true, state: 'connected', hub_url: 'https://hub.example', max_mode: 'interact', max_mode_saved: true });
                    if (u.endsWith('/api/cloud/pair-browser') && (!opts.method || opts.method === 'GET')) return json({ active: false, max_mode: 'interact' }); return real(url, opts); };
                const cc = await import((window.__coralStatic || '/static/') + 'cloud_connect.js'); await cc.loadCloudStatus(); return true; })()`);
            await waitFor(`/connected to Coral Hub/.test(document.getElementById('net-phone-line').textContent) && !!document.querySelector('#net-phone-pair .cloud-pair-browser:not([hidden])')`, 'connected: the pairing QR in the phone group', 10000);
            const linked = await ev(`(() => { const g = document.getElementById('net-group-phone'); const b = g.querySelector('[data-editions="open"]'); const s = document.querySelector('#net-phone-pair [data-pair="start"]'); return { connect: b.getClientRects().length > 0, start: s && s.getClientRects().length > 0 ? s.textContent.trim() : '', title: document.querySelector('#net-phone-pair h3')?.getClientRects().length > 0, elsewhere: !!document.querySelector('#settings-cloud .cloud-pair-browser') }; })()`);
            await shot(`phone-${w}-connected`);
            assert.deepEqual(linked, { connect: false, start: 'Show QR code', title: false, elsewhere: false }, 'connected: Show QR code in the phone group, no Connect, no second title, no second pairing box');
        }
        console.log('PASS Coral Hub and remote access: Open Coral on your phone first (Connect, same-Wi-Fi link, pairing QR when connected), Advanced fold closed, one Connect button');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message); process.exit(1); });
