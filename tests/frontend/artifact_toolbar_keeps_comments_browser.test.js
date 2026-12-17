// The artifact preview's toolbar keeps its Comments toggle (and tag editor) when it is drawn again (#10145; a regression of #9941: the kind of the artifact becoming known redrew the toolbar and dropped what _render had appended after
// the first draw, so a phone could not open the comments sheet). Opened from a live agent's page the way the chat opens one, 390 and 1280 px; the artifact and its comments are the stub of the comments suites.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { STUB, HEX } = require('./helpers/comments_scale');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    const results = [];
    const name = 'release-notes-and-rollout-checklist-for-the-product-team.md';
    const content = '# Release notes\n\nThe build is green. Run the checks before publishing.\n\n```sh\nmake check\n```\n';
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[390, 844, true], ...[900, 1024, 1100, 1200, 1279, 1280].map(width => [width, 900, false])]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`localStorage.setItem('coral-preview-pane-dock', 'column'); localStorage.setItem('coral-preview-pane-height', '500'); localStorage.removeItem('coral-artifact-comments-open-review'); localStorage.removeItem('coral-artifact-comments-open'); true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveListLoaded', 'settings');
            await ev(`window.__m.add('tb-agent', 'T', 3, { sleeping: false }); window.selectLiveSession('tb-agent', 'claude', 'tb-agent-id', 'local'); true`); await sleep(800); // sleep-ok: the selection settles
            await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(m => { m.state.selectedTeam = 'tb-team'; return true; })`);
            await ev(STUB({ filename: name, content, mediaType: 'text/markdown', comments: [{ id: 1, parent_id: null, anchor: { whole: true }, body: 'Please check.', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: '2026-10-22T00:00:00Z' }] }));
            await waitFor('window.__rendered().length > 0', 'agent chat', 10000);
            await ev(`(() => {
                const real = window.fetch, name = '${name}', id = '${HEX}';
                window.fetch = (input, opts) => {
                    const u = new URL(input?.url || input, location.href);
                    if (u.pathname.endsWith('/' + id + '/tags')) return Promise.resolve(Response.json({ tags: ['for review', 'read'] }));
                    if (u.pathname === '/api/team-artifacts') return Promise.resolve(Response.json(window.__reviewFixturePage(u, location.href, { 'tb-team': [
                        { id, name, available: true, tags: ['for review'], produced_by: 'Writer', media_type: 'text/markdown' }
                    ] })));
                    if (u.pathname === '/api/artifacts/' + id) return Promise.resolve(new Response(${JSON.stringify(content)}, { headers: { 'Content-Type': 'text/markdown', 'Content-Disposition': 'inline; filename="' + name + '"' } }));
                    if (u.pathname === '/api/artifacts/' + id + '/reveal') return Promise.resolve(Response.json({ local_operator: false }));
                    return real(input, opts);
                };
                return true;
            })()`);
            await ev(`window.openFilePreview('coral://artifacts/${HEX}'); true`); // the entry point a person's click reaches
            await waitFor(`/Release notes/.test((document.getElementById('preview-body') || {}).textContent || '')`, 'the artifact drawn', 10000);
            await sleep(600); // sleep-ok: the kind becomes known after the file is read; the toolbar is drawn again then
            if (w === 1280 && process.env.CORAL_SCREENSHOT_DIR) require('node:fs').writeFileSync(process.env.CORAL_SCREENSHOT_DIR + '/preview229.png', Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            if (!mobile) {
                const widths = await ev(`[document.getElementById('live-history-messages').clientWidth, document.getElementById('preview-pane').clientWidth]`);
                check(tag + ' agent messages remain visible alongside preview', await ev('window.__view().chatUncovered && window.__rendered().length > 0') && widths.every(n => n > 0), widths);
                if (process.env.CORAL_SCREENSHOT_DIR) require('node:fs').appendFileSync(process.env.CORAL_SCREENSHOT_DIR + '/widths', tag + ' chat,preview ' + widths + '\n');
                if (w !== 1280) continue;
            }
            const bar = await ev(`(() => {
                const b = document.querySelector('#preview-toolbar'), t = b.querySelector('.ac-toggle');
                const dl = b.querySelector('[data-artifact-download]'), tab = document.querySelector('.preview-tab.active .preview-tab-name');
                const path = b.querySelector('.preview-toolbar-path'), icon = getComputedStyle(t, '::before');
                const code = document.querySelector('#preview-body .code-copy-btn');
                const block = code?.closest('.code-block').getBoundingClientRect(), button = code?.getBoundingClientRect();
                return { name: tab.textContent, title: tab.title, clipped: tab.scrollWidth > tab.clientWidth && getComputedStyle(tab).textOverflow === 'ellipsis',
                    path: path.textContent, pathTitle: path.title, toggle: t.getBoundingClientRect().height > 0 && b.querySelectorAll('.ac-toggle').length === 1,
                    review: document.getElementById('preview-pane').hasAttribute('data-document-review'),
                    label: t.getAttribute('aria-label'), closed: t.getAttribute('aria-expanded') === 'false' && document.querySelector('#preview-main .ac-panel').inert,
                    icon: icon.maskImage !== 'none' && parseFloat(icon.width) > 0 && parseFloat(icon.height) > 0,
                    menu: !!dl?.closest('[role=menu]') && dl.dataset.artifactName === '${name}' && b.querySelector('.preview-artifact-share')?.getBoundingClientRect().width > 0,
                    copy: code?.tabIndex === 0 && button.width > 0 && button.top >= block.top && button.bottom <= block.bottom && getComputedStyle(code).opacity === '1' };
            })()`);
            check(`${tag}: the tab and toolbar show the stored name with tooltips`, bar.name === name && bar.title === name && bar.clipped && bar.path === name && bar.pathTitle === name, JSON.stringify(bar));
            check(`${tag}: the Share menu owns Download even without local sharing`, bar.menu);
            check(`${tag}: review comments start closed behind one named message icon`, bar.review && bar.closed && bar.toggle && bar.icon && /Show comments.*1/.test(bar.label));
            check(`${tag}: code Copy is visible and focusable`, bar.copy);
            if (bar.copy) {
                await ev(`Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.__copied = text; } } });
                    document.querySelector('#preview-body .code-copy-btn').focus(); true`);
                await client.Input.dispatchKeyEvent({ type: 'keyDown', text: '\r', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                check(tag + ' keyboard Copy writes only the code', await ev("window.__copied === 'make check'"), await ev("JSON.stringify([window.__copied,document.activeElement.className])"));
            }
            const esc = async () => {
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
            };
            if (bar.closed) {
                await ev(`document.querySelector('#preview-toolbar .ac-toggle').click(); true`);
                await waitFor(`document.querySelector('#preview-toolbar .ac-toggle').getAttribute('aria-expanded') === 'true'`, 'the comments open', 6000);
                check(`${tag}: and it opens the comments`, await ev(`/Please check/.test(document.querySelector('#preview-main .ac-panel').textContent)`));
            }
            await ev(`document.querySelector('#preview-toolbar .ac-toggle').focus(); true`);
            await esc();
            const kept = () => ev(`!!document.querySelector('#preview-pane .preview-tab.active')?.getClientRects().length &&
                document.querySelector('#preview-toolbar .ac-toggle')?.getAttribute('aria-expanded') === 'false' &&
                (!${mobile} || document.getElementById('preview-pane').classList.contains('preview-phone-full'))`);
            check(tag + ' Escape closes only comments and restores focus', await kept() && await ev(`document.activeElement === document.querySelector('#preview-toolbar .ac-toggle')`));
            await esc();
            check(tag + ' Escape keeps the artifact tab open', await kept());
        }
    } finally { await client.close(); }
    if (results.some(x => !x)) { console.error(`${results.filter(x => !x).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} toolbar checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
