// A closed Share via Dropbox dialog leaves nothing on the page (#24005, the Operator: "the user can't clear the sharing screen without refreshing the UI").
// .modal-content's display: flex beat the browser's dialog:not([open]) rule, so close() took the dialog out of the top layer but its card stayed drawn
// over the page (under the review dialog's layer, so it showed once that was closed too), and its × did nothing more: the dialog was already closed.
// Every state of the dialog, closed with a real press of ×, Cancel or Done, or a real Escape: reading, the form with its ticks, the key/token box, a request
// running, the link made (and the system share sheet left open), an error, not connected, a chat's preview, and over the review dialog. Stubs only, no Dropbox.
const { connect } = require('./agent_view_harness');
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');
const { PROVIDERS_STUB } = require('./helpers/share_providers_stub');
const BASE = require('./test_base').BASE;
const S = `(window.__coralStatic || '/static/')`;
const LINK = 'https://www.dropbox.com/scl/fi/abc/design-24005.md?rlkey=k&dl=0';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const press = async sel => { // a real press at the control's centre
        const r = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
        if (!r) return false;
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
        return true;
    };
    const escape = async () => { const o = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }; await client.Input.dispatchKeyEvent({ type: 'keyDown', ...o }); await client.Input.dispatchKeyEvent({ type: 'keyUp', ...o }); };
    const footer = text => `(() => { const b = [...document.querySelectorAll('#dropbox-share-dialog .modal-footer button')].find(b => b.textContent === ${JSON.stringify(text)}); document.querySelectorAll('[data-probe]').forEach(e => e.removeAttribute('data-probe')); if (b) b.dataset.probe = '1'; return !!b; })()`;
    const close = async way => {
        if (way === 'x') return press('#dropbox-share-dialog .modal-close');
        if (way === 'Escape') { await escape(); return true; }
        return await ev(footer(way)) && press('[data-probe]');
    };
    // gone: not open, no box, and the page answers a press where its card was
    const gone = () => ev(`(() => { const d = document.getElementById('dropbox-share-dialog'); if (!d) return { ok: true }; const cs = getComputedStyle(d); const at = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        const o = { open: d.open, rects: d.getClientRects().length, display: cs.display, covers: !!at && d.contains(at) }; o.ok = !o.open && !o.rects && o.display === 'none' && !o.covers; return o; })()`);
    const settle = async at => {
        let g = null;
        try { await waitFor(`(() => { const d = document.getElementById('dropbox-share-dialog'); return !d || (!d.open && !d.getClientRects().length); })()`, 'gone', 2500); } catch { /* reported below */ }
        g = await gone();
        check(g.ok, `${at}: nothing of the dialog is left on the page: ${JSON.stringify(g)}`);
    };
    const STATES = `window.__dbx = { info: 'ok', post: 'ok' }; (() => { const inner = window.fetch; const json = (o, s) => Promise.resolve(new Response(JSON.stringify(o), { status: s || 200, headers: { 'Content-Type': 'application/json' } }));
        const hang = () => new Promise(r => { window.__dbxRelease = () => r(new Response(JSON.stringify({ id: 9, name: 'design-24005.md', audience: 'public', link: '${LINK}' }), { status: 200, headers: { 'Content-Type': 'application/json' } })); });
        window.fetch = (u, o) => { const p = new URL(String(u), location.origin).pathname, m = (o && o.method) || 'GET', w = window.__dbx;
            if (p === '/api/dropbox/status') return json({ connected: true, state: 'connected' });
            if (p.startsWith('/api/dropbox/share-contacts')) return json({ emails: [] });
            if (p.startsWith('/api/dropbox/share-chat/') && p.endsWith('/preview')) return json({ connected: true, included: 2, left_out: 0, text: '# chat', hash: 'h', name: 'chat.md', size: 10 });
            if (p === '/api/dropbox/share/${H3}' && m === 'GET') {
                if (w.info === 'hang') return hang();
                if (w.info === 'nc') return json({ connected: false });
                return json({ connected: true, name: 'design-24005.md', size: 14336, version: 3, can_expire: true, team: '', secret: w.info === 'secret', shares: [] });
            }
            if (p === '/api/dropbox/share/${H3}' && m === 'POST') {
                if (w.post === 'hang') return hang();
                if (w.post === 'err') return json({ error: 'Dropbox is not answering.' }, 502);
                return json({ id: 5, name: 'design-24005.md', folder: '/Shared from Coral/team-a', audience: 'public', link: '${LINK}', expires_at: '2026-12-09T10:00:00Z', version: 3 });
            }
            return inner(u, o); };
        navigator.share = () => new Promise(() => {}); // the system sheet left open: its promise never settles
        return true; })()`;
    const openFile = async (info, post) => { await ev(`window.__dbx = { info: '${info}', post: '${post}' }; import(${S} + 'dropbox_share.js').then(m => { m.openShareDialog({ hex: '${H3}', filename: 'design-24005.md', opener: document.body }); }); true`); await waitFor(`!!document.querySelector('#dropbox-share-dialog[open]')`, 'the dialog', 8000); };
    const formReady = () => waitFor(`!!document.querySelector('#dropbox-share-dialog[open] .dropbox-share-choices')`, 'the form', 8000);
    const pickPublic = () => ev(`document.querySelector('#dropbox-share-dialog input[value="public"]').click(); document.getElementById('dropbox-share-link-ok').click(); (document.getElementById('dropbox-share-secret-ok') && !document.getElementById('dropbox-share-secret-ok').closest('[hidden]')) && document.getElementById('dropbox-share-secret-ok').click(); true`);
    const sharePress = () => ev(`[...document.querySelectorAll('#dropbox-share-dialog .modal-footer button')].pop().click(); true`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) {
            const tag = `${w} px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await ev(PROVIDERS_STUB);
            await ev(STUB); await ev(STATES);
            const cases = [
                ['reading', 'x', async () => openFile('hang', 'ok')],
                ['reading', 'Cancel', async () => openFile('hang', 'ok')],
                ['reading', 'Escape', async () => openFile('hang', 'ok')],
                ['the form, ticks on', 'Cancel', async () => { await openFile('ok', 'ok'); await formReady(); await pickPublic(); }],
                ['the form', 'Escape', async () => { await openFile('ok', 'ok'); await formReady(); }],
                ['the key/token box', 'x', async () => { await openFile('secret', 'ok'); await formReady(); await pickPublic(); }],
                ['a request running', 'x', async () => { await openFile('ok', 'hang'); await formReady(); await pickPublic(); await sharePress(); await waitFor(`document.getElementById('dropbox-share-dialog').dataset.busy === '1'`, 'busy', 4000); }],
                ['a request running', 'Escape', async () => { await openFile('ok', 'hang'); await formReady(); await pickPublic(); await sharePress(); await waitFor(`document.getElementById('dropbox-share-dialog').dataset.busy === '1'`, 'busy', 4000); }],
                ['the link made', 'Done', async () => { await openFile('ok', 'ok'); await formReady(); await pickPublic(); await sharePress(); await waitFor(`!!document.querySelector('#dropbox-share-dialog .dropbox-share-link')`, 'the link', 6000); }],
                ['the link made, the share sheet open', 'x', async () => { await openFile('ok', 'ok'); await formReady(); await pickPublic(); await sharePress(); await waitFor(`!!document.querySelector('#dropbox-share-dialog .dropbox-share-link')`, 'the link', 6000); await ev(footer('Share…')); await press('[data-probe]'); }],
                ['the link made', 'Escape', async () => { await openFile('ok', 'ok'); await formReady(); await pickPublic(); await sharePress(); await waitFor(`!!document.querySelector('#dropbox-share-dialog .dropbox-share-link')`, 'the link', 6000); }],
                ['an error', 'Cancel', async () => { await openFile('ok', 'err'); await formReady(); await pickPublic(); await sharePress(); await waitFor(`!document.querySelector('#dropbox-share-dialog .dropbox-share-say').hidden`, 'the error', 6000); }],
                ['not connected', 'Cancel', async () => openFile('nc', 'ok')],
                ['a chat preview', 'x', async () => { await ev(`import(${S} + 'dropbox_share.js').then(m => m.openChatShareDialog({ project: 'team-a', ids: [1, 2], opener: document.body })); true`); await formReady(); }],
            ];
            for (const [state, way, open] of cases) {
                const at = `${tag}, ${state}, ${way}`;
                await open();
                if (way !== 'Escape') check(await close(way), `${at}: the ${way} control is there`); else await close(way);
                await settle(at);
                await ev(`window.__dbxRelease && window.__dbxRelease(); window.__dbxRelease = null; true`); // a running request finishes in the background
                await new Promise(r => setTimeout(r, 50)); // sleep-ok: let a released answer land
                const g = await gone();
                check(g.ok, `${at}: still gone after its request finished: ${JSON.stringify(g)}`);
            }
            // over the review dialog: closed there, then the review dialog closed too, nothing is left (the Operator's walk)
            for (const way of ['x', 'Escape']) {
                const at = `${tag}, over the review dialog, ${way}`;
                // the open is awaited, and the viewer was closed by its own close (below), so the Share via Dropbox item waited for is this open's: closed by hiding the viewer, the last
                // open's item stayed shown, the wait passed on it, and the open that ran next cleared the file it shares, so the press opened nothing ('timed out waiting for the form', task #25077)
                await ev(`window.__dbx = { info: 'ok', post: 'ok' }; (async () => { const v = await import(${S} + 'artifact_viewer.js'); v.openArtifactViewer('${H3}', { filename: 'design-24005.md', server: 'local', sourceNamed: true }); return true; })()`);
                // and the viewer is on screen, as the person sees it before using its Share menu: still opening (av-opening keeps it visibility: hidden until its document is drawn), under load
                // the Dropbox dialog was opened and closed by script before the viewer showed, and its own close was not there to press yet
                await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-dropbox-share') && !document.querySelector('#artifact-viewer .artifact-viewer-dropbox-share').hidden && getComputedStyle(document.getElementById('artifact-viewer')).visibility === 'visible'`, 'the review dialog on screen with its Share via Dropbox item', 8000);
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-share').click(); document.querySelector('#artifact-viewer .artifact-viewer-dropbox-share').click(); true`);
                await formReady();
                await close(way);
                check(await press('#artifact-viewer .artifact-viewer-close'), `${at}: the review dialog's close is there`); // a real press, as the Operator closes it
                try { await waitFor(`document.getElementById('artifact-viewer').hidden`, 'the review dialog closed', 2500); } catch { check(false, `${at}: the review dialog closed`); }
                await settle(at);
            }
        }
        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error('share dialog left on the page:\n' + found.join('\n')); }
        console.log('PASS share dialog: every state closes with x, Cancel, Done or Escape and leaves nothing on the page, also over the review dialog');
    } finally { await client.close(); }
})().catch(e => { console.error(e.stack || e.message); process.exit(1); });
