// The Cloud Hub's own pages (sign-in, connect a machine) load theme_init.js and say so with data-hub-page on <html> (#6094): with no saved choice they follow the system theme, like the dashboard through the hub does; a saved
// dark, light or system choice is still honoured. This computer's own pages (the dashboard, whose boot flag says "local", and its sign-in and create-a-password pages, which have neither) follow the system too (#15234: a phone set to light opened dark). theme_init.js is run as the
// page does, in a document with or without #coral-boot and data-hub-page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

// The hub's two pages carry the mark; the real pages are the ones that matter.
for (const page of ['signin', 'enroll']) assert.match(fs.readFileSync(path.join(__dirname, `../../coral-go/pkg/frontend/templates/cloud/${page}.html`), 'utf8'), /<html[^>]* data-hub-page[ >]/, `cloud/${page}.html says it is a hub page`);

(async () => {
    const { client, Page, Emulation, ev } = await connect();
    try {
        await Page.enable();
        const run = async ({ system, boot, saved, hub }) => {
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: system }] });
            await Page.navigate({ url: BASE + '/static/theme_init.js' }); await Page.loadEventFired();
            return ev(`(async () => {
                const src = await (await fetch('/static/theme_init.js')).text();
                document.documentElement.removeAttribute('data-theme');
                document.querySelectorAll('#coral-boot').forEach(e => e.remove()); document.documentElement.removeAttribute('data-hub-page'); ${hub ? "document.documentElement.setAttribute('data-hub-page', '');" : ''}
                try { localStorage.removeItem('coral-theme'); ${saved ? `localStorage.setItem('coral-theme', ${JSON.stringify(saved)});` : ''} } catch (e) {}
                ${boot ? `const b = document.createElement('script'); b.type = 'application/json'; b.id = 'coral-boot'; b.textContent = ${JSON.stringify(boot)}; document.head.append(b);` : ''}
                new Function(src)();
                const t = document.documentElement.getAttribute('data-theme');
                try { localStorage.removeItem('coral-theme'); } catch (e) {}
                return t;
            })()`);
        };
        for (const system of ['light', 'dark']) {
            assert.equal(await run({ system, hub: true }), 'dark', `a hub page with nothing saved is dark (${system} system, #23847)`);
            assert.equal(await run({ system, hub: true, saved: 'dark' }), 'dark', 'a saved dark is kept');
            assert.equal(await run({ system, hub: true, saved: 'light' }), 'light', 'a saved light is kept');
            assert.equal(await run({ system, hub: true, saved: 'system' }), system, 'a saved system follows the system');
            assert.equal(await run({ system, hub: true, saved: 'GhostV3' }), 'dark', 'a saved value that is not a theme is not one');
            assert.equal(await run({ system }), 'dark', 'this computer\'s own sign-in and password pages (no boot flag, not a hub page) are dark with nothing saved (#23847)');
            assert.equal(await run({ system, boot: '{"mode":"local"}' }), 'dark', 'the dashboard on this computer is dark with nothing saved (#23847)');
            assert.equal(await run({ system, boot: '{"mode":"local"}', saved: 'dark' }), 'dark', 'a dark chosen on this computer is kept');
            assert.equal(await run({ system, boot: '{"mode":"cloud"}' }), 'dark', 'the dashboard through the hub is dark with nothing saved (#23847)');
        }
        console.log('PASS the hub pages are dark when nothing is saved; a saved system follows the system');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
