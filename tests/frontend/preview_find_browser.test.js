// In-page find (Cmd/Ctrl+F) for markdown previews in Artifact Viewer and Preview Pane (#26878):
// - Opens above the preview body in normal flow (one row at 390, never hides the first line).
// - Highlights matches with CSS Custom Highlight API, supports Enter/Shift+Enter, Cmd/Ctrl+G/Shift+G,
//   count ("n of m" / "No results"), and Esc (closes only the find bar, not the viewer).
// - Does not clash with browser Cmd/Ctrl+F outside a markdown preview; prevents WebView2/browser
//   default Ctrl+F on Windows when a preview is open.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const H_MD = 'a'.repeat(64);
const MD_BODY = [
    '# Release Needle Notes',
    '',
    'First line mentions a needle right at the top of the document.',
    '',
    ...Array.from({ length: 18 }, (_, i) => `Filler paragraph ${i + 1} with ordinary prose to ensure scrolling works cleanly across viewports.`),
    '',
    'Middle section has a **need**le split across inline formatting.',
    '',
    '### Third Section',
    '',
    'Inside the third section there is a fourth needle further down the page.',
    '',
    ...Array.from({ length: 12 }, (_, i) => `Lower paragraph ${i + 1} with additional content so the last match requires scrolling.`),
    '',
    'Final paragraph closes with the fifth needle at the bottom.',
].join('\n');

const STUB_SCRIPT = `(() => {
    const H = ${JSON.stringify(H_MD)};
    const BODY = ${JSON.stringify(MD_BODY)};
    const orig = window.fetch.bind(window);
    window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/artifacts/' + H)) {
            return new Response(BODY, { status: 200, headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'inline; filename="release-notes.md"' } });
        }
        if (url.includes('/api/artifacts/' + H + '/versions') || url.includes('/versions?')) {
            return new Response(JSON.stringify({ versions: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/comments') || url.includes('/readers') || url.includes('/shares')) {
            return new Response(JSON.stringify({ comments: [], readers: [], shares: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
    };
    true;
})()`;

async function dispatchFind(ev, { key = 'f', shift = false, forceWin = false } = {}) {
    return ev(`(() => {
        const mac = ${forceWin ? 'false' : '/mac/i.test(navigator.platform || "")'};
        const e = new KeyboardEvent('keydown', {
            key: ${JSON.stringify(key)},
            code: 'Key' + ${JSON.stringify(key.toUpperCase())},
            metaKey: mac,
            ctrlKey: !mac,
            shiftKey: ${Boolean(shift)},
            bubbles: true,
            cancelable: true,
        });
        const target = document.activeElement || document.body;
        target.dispatchEvent(e);
        return { prevented: e.defaultPrevented };
    })()`);
}

async function checkBarGeometry(ev, containerSel, firstSel, width) {
    const g = await ev(`(() => {
        const host = document.querySelector(${JSON.stringify(containerSel)});
        const bar = host && host.querySelector('.preview-find-bar:not([hidden])');
        const first = host && host.querySelector(${JSON.stringify(firstSel)});
        if (!bar || !first) return { missing: true, hasBar: !!bar, hasFirst: !!first };
        const br = bar.getBoundingClientRect();
        const fr = first.getBoundingClientRect();
        const controls = [...bar.querySelectorAll('input, button:not([hidden]), .preview-find-count')]
            .filter(el => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
            });
        const rects = controls.map(el => {
            const r = el.getBoundingClientRect();
            return { tag: el.tagName, cls: el.className, l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) };
        });
        const inp = rects.find(x => x.tag === 'INPUT');
        const btns = rects.filter(x => x.tag === 'BUTTON');
        const iconCount = bar.querySelectorAll('button .material-icons[aria-hidden="true"]').length;
        const minTop = Math.min(...rects.map(x => x.t));
        const maxBot = Math.max(...rects.map(x => x.b));
        const btnMidY = btns.map(x => (x.t + x.b) / 2);
        const btnGaps = btns.length >= 3 ? [btns[1].l - btns[0].r, btns[2].l - btns[1].r] : [];
        const lastBtn = btns[btns.length - 1];
        return {
            bar: { l: Math.round(br.left), t: Math.round(br.top), r: Math.round(br.right), b: Math.round(br.bottom), w: Math.round(br.width), h: Math.round(br.height) },
            overflowX: bar.scrollWidth > bar.clientWidth + 1,
            firstTop: Math.round(fr.top),
            firstHiddenByBar: fr.top < br.bottom - 1,
            oneRow: (maxBot - minTop) <= 52 && rects.every(x => x.t < maxBot && x.b > minTop),
            minBtnW: Math.min(...btns.map(x => x.w)),
            minBtnH: Math.min(...btns.map(x => x.h)),
            iconCount,
            btnAlignSpread: Math.max(...btnMidY) - Math.min(...btnMidY),
            btnGaps,
            rightGap: lastBtn ? Math.round(br.right - lastBtn.r) : 999,
            leftGap: inp ? Math.round(inp.l - br.left) : 0,
            rects,
        };
    })()`);
    assert.ok(!g.missing, `${width}px ${containerSel}: find bar and first heading must exist: ${JSON.stringify(g)}`);
    assert.equal(g.overflowX, false, `${width}px ${containerSel}: find bar must not overflow horizontally: ${JSON.stringify(g)}`);
    assert.equal(g.oneRow, true, `${width}px ${containerSel}: find bar must fit on one row: ${JSON.stringify(g)}`);
    assert.equal(g.firstHiddenByBar, false, `${width}px ${containerSel}: find bar must not hide first line: ${JSON.stringify(g)}`);
    assert.equal(g.iconCount, 3, `${width}px ${containerSel}: all 3 buttons should use aria-hidden Material Icons: ${JSON.stringify(g)}`);
    assert.ok(g.btnAlignSpread <= 2, `${width}px ${containerSel}: icon buttons must share vertical center: ${JSON.stringify(g)}`);
    assert.ok(g.btnGaps.length === 2 && Math.abs(g.btnGaps[0] - g.btnGaps[1]) <= 2 && g.btnGaps[0] >= 0 && g.btnGaps[0] <= 4,
        `${width}px ${containerSel}: icon buttons must have tight even spacing: ${JSON.stringify(g)}`);
    assert.ok(g.rightGap <= 24, `${width}px ${containerSel}: find controls must align to right edge: ${JSON.stringify(g)}`);
    if (g.bar.w >= 600) {
        assert.ok(g.leftGap > g.bar.w * 0.35, `${width}px ${containerSel}: wide bar controls must be right-justified (leftGap=${g.leftGap}, barW=${g.bar.w})`);
    }
    if (width <= 767) {
        assert.ok(g.minBtnW >= 44 && g.minBtnH >= 44, `${width}px ${containerSel}: phone find buttons must be >=44px: ${JSON.stringify(g)}`);
    }
    return g;
}

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await ev(`localStorage.clear(); sessionStorage.clear(); true`);
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await ev(STUB_SCRIPT);

            // 1. Plain browser outside any markdown preview or chat: Cmd/Ctrl+F must NOT be intercepted.
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`/\\/inbox/.test(location.pathname)`, `${w}: on Inbox`, 8000);
            const outside = await dispatchFind(ev);
            assert.equal(outside.prevented, false, `${w}: plain browser Cmd/Ctrl+F outside preview must not call preventDefault`);
            const strayBar = await ev(`!!document.querySelector('.preview-find-bar:not([hidden]), .chat-find-bar:not([hidden])')`);
            assert.equal(strayBar, false, `${w}: no find bar should open outside preview/chat`);

            // 2. Artifact Viewer markdown preview
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer(${JSON.stringify(H_MD)}, { filename: 'release-notes.md', board: 'team-a' })).then(() => true)`);
            await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]):not(.av-opening) .preview-pane-markdown h1')`, `${w}: artifact viewer markdown opens`, 8000);

            // A review can sit above hundreds of Inbox rows. Until Find is invoked,
            // its Find controls should not participate in the page's layout (#27095).
            const findSheets = () => ev(`[...document.querySelectorAll('link[rel="stylesheet"][href*="preview_find.css"]')].filter(link => !link.disabled).length`);
            assert.equal(await findSheets(), 0, 'opening a document does not load Find styles');

            // Hold the stylesheet off the network until the first keystrokes arrive.
            await ev(`(() => {
                const append = document.head.appendChild;
                document.head.appendChild = function(node) {
                    if (!node.href?.includes('preview_find.css')) return append.call(this, node);
                    window.releaseFindCSS = () => { delete this.appendChild; append.call(this, node); };
                    return node;
                };
                return true;
            })()`);
            const openRes = await dispatchFind(ev);
            await client.Input.insertText({ text: 'fast' });
            const typed = await ev(`document.activeElement?.value || ''`);
            await ev(`window.releaseFindCSS(); true`);
            await waitFor(`!!document.querySelector('link[href*="preview_find.css"]')?.sheet`, 'Find styled');
            await ev(`(() => { const input = document.querySelector('.preview-find-input'); input.value = ''; input.dispatchEvent(new Event('input')); return true; })()`);
            assert.equal(openRes.prevented, true, `${w}: Cmd/Ctrl+F inside markdown preview must call preventDefault`);
            await waitFor(`!!document.querySelector('#artifact-viewer .preview-find-bar:not([hidden]) .preview-find-input')`, `${w}: preview find bar opens`, 4000);

            assert.equal(await findSheets(), 1, 'the first Find loads its styles');

            // #27237: installing global highlight rules at Ctrl+F restyles every node of a large report.
            // Guard the cause instead of placing a machine-dependent wall clock limit on this test.
            assert.equal(await ev(`[...document.querySelector('link[href*="preview_find.css"]').sheet.cssRules].some(r => r.cssText.includes('::highlight('))`),
                false, 'opening Find should not add highlight selectors to the document');

            // Geometry: one row, above preview, does not hide first line (and 44px touch targets at 390)
            await checkBarGeometry(ev, '#artifact-viewer', '.artifact-viewer-body .preview-pane-markdown h1', w);

            // Live region stays rendered while empty (#26935) so the first announcement is not dropped,
            // without introducing an extra flex gap between the input and action buttons.
            const emptyLive = await ev(`(() => {
                const bar = document.querySelector('#artifact-viewer .preview-find-bar:not([hidden])');
                const cnt = bar?.querySelector('.preview-find-count');
                const inp = bar?.querySelector('.preview-find-input');
                const acts = bar?.querySelector('.preview-find-actions');
                if (!cnt || !inp || !acts) return { missing: true };
                const cs = getComputedStyle(cnt);
                const cr = cnt.getBoundingClientRect();
                const ir = inp.getBoundingClientRect();
                const ar = acts.getBoundingClientRect();
                return {
                    ariaLive: cnt.getAttribute('aria-live'),
                    text: cnt.textContent,
                    display: cs.display,
                    visibility: cs.visibility,
                    width: Math.round(cr.width),
                    inputToActionsGap: Math.round(ar.left - ir.right),
                };
            })()`);
            assert.equal(emptyLive.ariaLive, 'polite', `${w}: count must keep aria-live=polite while empty`);
            assert.equal(emptyLive.text, '', `${w}: count starts empty before typing`);
            assert.notEqual(emptyLive.display, 'none', `${w}: empty count live region must stay rendered (not display:none)`);
            assert.notEqual(emptyLive.visibility, 'hidden', `${w}: empty count live region must not be visibility:hidden`);
            assert.ok(emptyLive.width <= 1, `${w}: empty count must not consume horizontal space: ${JSON.stringify(emptyLive)}`);
            assert.ok(emptyLive.inputToActionsGap >= 6 && emptyLive.inputToActionsGap <= 10, `${w}: empty count must not create a double flex gap: ${JSON.stringify(emptyLive)}`);

            // Focus is on the find input
            const focused = await ev(`document.activeElement?.classList?.contains('preview-find-input')`);
            assert.equal(focused, true, `${w}: find input must be focused on open`);

            // Type "needle" -> 5 matches (heading "Needle" + first line + bold split + details + bottom)
            await ev(`(() => {
                const inp = document.querySelector('#artifact-viewer .preview-find-input');
                inp.value = 'needle';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
            })()`);
            await waitFor(`document.querySelector('#artifact-viewer .preview-find-count')?.textContent === '1 of 5'`, `${w}: count shows 1 of 5`, 4000);

            const hlCount = await ev(`({ all: CSS.highlights.get('chat-find')?.size || 0, cur: CSS.highlights.get('chat-find-current')?.size || 0 })`);
            assert.deepEqual(hlCount, { all: 5, cur: 1 }, `${w}: CSS Custom Highlights should mark all 5 and 1 current`);

            // Enter -> 2 of 5, Enter -> 3 of 5, Enter -> 4 of 5 (reveals <details>), Shift+Enter -> 3 of 5
            const sendInputKey = (key, shift = false) => ev(`(() => {
                const inp = document.querySelector('#artifact-viewer .preview-find-input');
                inp.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, shiftKey: ${Boolean(shift)}, bubbles: true, cancelable: true }));
                return document.querySelector('#artifact-viewer .preview-find-count')?.textContent || '';
            })()`);
            assert.equal(await sendInputKey('Enter', false), '2 of 5', `${w}: Enter advances to 2 of 5`);
            assert.equal(await sendInputKey('Enter', false), '3 of 5', `${w}: Enter advances to 3 of 5 (cross-inline bold match)`);
            assert.equal(await sendInputKey('Enter', false), '4 of 5', `${w}: Enter advances to 4 of 5`);
            assert.equal(await sendInputKey('Enter', false), '5 of 5', `${w}: Enter advances to 5 of 5 at bottom`);
            const scrolled = await ev(`document.querySelector('#artifact-viewer .artifact-viewer-body').scrollTop > 0`);
            assert.equal(scrolled, true, `${w}: stepping to bottom match scrolls preview body down`);
            assert.equal(await sendInputKey('Enter', false), '1 of 5', `${w}: Enter wraps from 5 of 5 back to 1 of 5`);
            assert.equal(await sendInputKey('Enter', true), '5 of 5', `${w}: Shift+Enter wraps from 1 of 5 to 5 of 5`);
            assert.equal(await sendInputKey('Enter', true), '4 of 5', `${w}: Shift+Enter steps back to 4 of 5`);
            assert.equal(await sendInputKey('Enter', true), '3 of 5', `${w}: Shift+Enter steps back to 3 of 5`);

            // Cmd/Ctrl+G and Cmd/Ctrl+Shift+G
            const gNext = await dispatchFind(ev, { key: 'g', shift: false });
            assert.equal(gNext.prevented, true, `${w}: Cmd/Ctrl+G calls preventDefault`);
            assert.equal(await ev(`document.querySelector('#artifact-viewer .preview-find-count')?.textContent`), '4 of 5', `${w}: Cmd/Ctrl+G steps forward`);
            const gPrev = await dispatchFind(ev, { key: 'g', shift: true });
            assert.equal(gPrev.prevented, true, `${w}: Cmd/Ctrl+Shift+G calls preventDefault`);
            assert.equal(await ev(`document.querySelector('#artifact-viewer .preview-find-count')?.textContent`), '3 of 5', `${w}: Cmd/Ctrl+Shift+G steps backward`);

            // Native Mac menu hook window.__coralFind
            await ev(`window.__coralFind.step(1); true`);
            assert.equal(await ev(`document.querySelector('#artifact-viewer .preview-find-count')?.textContent`), '4 of 5', `${w}: __coralFind.step(1) advances`);
            await ev(`window.__coralFind.step(-1); true`);
            assert.equal(await ev(`document.querySelector('#artifact-viewer .preview-find-count')?.textContent`), '3 of 5', `${w}: __coralFind.step(-1) steps back`);

            // No results state
            await ev(`(() => {
                const inp = document.querySelector('#artifact-viewer .preview-find-input');
                inp.value = 'xyznomatch123';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
            })()`);
            await waitFor(`document.querySelector('#artifact-viewer .preview-find-count')?.textContent === 'No results'`, `${w}: shows No results`, 4000);
            assert.equal(await ev(`document.querySelector('#artifact-viewer .preview-find-bar').classList.contains('no-results')`), true, `${w}: bar has no-results class`);

            // First Esc closes ONLY the find bar, leaving the artifact viewer open
            await sendInputKey('Escape', false);
            await waitFor(`!document.querySelector('#artifact-viewer .preview-find-bar:not([hidden])')`, `${w}: first Esc closes find bar`, 4000);
            assert.equal(await ev(`!document.getElementById('artifact-viewer').hidden`), true, `${w}: artifact viewer stays open after first Esc`);
            assert.equal(await ev(`CSS.highlights.has('chat-find') || CSS.highlights.has('chat-find-current')`), false, `${w}: highlights cleared on close`);
            assert.deepEqual({ typed, sheets: await findSheets() }, { typed: 'fast', sheets: 0 }, 'slow Find keeps early typing and disables its stylesheet on close');

            // Native menu hook window.__coralFind.open() re-opens it
            assert.ok(await ev(`(() => {
                const link = document.querySelector('link[href*="preview_find.css"]');
                if (!link?.disabled) return false;
                window.__coralFind.open();
                return !link.disabled && link.isConnected && getComputedStyle(document.querySelector('.preview-find-bar')).display === 'flex';
            })()`), 'the same sheet styles Find immediately on reopen');
            await waitFor(`!!document.querySelector('#artifact-viewer .preview-find-bar:not([hidden])')`, `${w}: __coralFind.open() opens find bar`, 4000);

            // Esc while focus is on the viewer body (outside the input) also closes ONLY the find bar first
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-body').click(); document.getElementById('artifact-viewer').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
            await waitFor(`!document.querySelector('#artifact-viewer .preview-find-bar:not([hidden])')`, `${w}: Esc on viewer closes find bar first`, 4000);
            assert.equal(await ev(`!document.getElementById('artifact-viewer').hidden`), true, `${w}: viewer stays open after Esc on viewer`);

            // Second Esc closes the artifact viewer
            await ev(`document.getElementById('artifact-viewer').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`);
            await waitFor(`document.getElementById('artifact-viewer').hidden`, `${w}: second Esc closes viewer`, 4000);

            // 3. Preview Pane markdown (#preview-pane) via real openArtifactTab on an active agent view with __CORAL_APP__ = true
            await ev(`window.switchNavTab('live'); true`);
            await ev(`window.__m.add('awake', 'SearchExample', 3, { sleeping: false }); true`);
            await select('awake');
            await waitFor(`!!document.querySelector('#live-history-messages')`, `${w}: agent view active`, 6000);
            await ev(`(async () => {
                window.__CORAL_APP__ = true;
                const { openArtifactTab } = await import(${S} + 'preview_pane.js');
                openArtifactTab('coral://artifacts/' + ${JSON.stringify(H_MD)}, { filename: 'release-notes.md', board: 'team-a', phoneFull: ${mobile} });
                return true;
            })()`);
            await waitFor(`(() => { const el = document.querySelector('#preview-pane .preview-pane-markdown h1'); return !!el && el.getBoundingClientRect().height > 0; })()`, `${w}: preview pane markdown visible`, 8000);

            const paneOpen = await dispatchFind(ev);
            assert.equal(paneOpen.prevented, true, `${w}: Cmd/Ctrl+F opens preview pane find in native app`);
            await waitFor(`!!document.querySelector('#preview-pane .preview-find-bar:not([hidden]) .preview-find-input')`, `${w}: preview pane find bar visible`, 4000);
            await checkBarGeometry(ev, '#preview-pane', '#preview-body .preview-pane-markdown h1', w);

            await ev(`(() => {
                const inp = document.querySelector('#preview-pane .preview-find-input');
                inp.value = 'needle';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
            })()`);
            await waitFor(`document.querySelector('#preview-pane .preview-find-count')?.textContent === '1 of 5'`, `${w}: preview pane shows 1 of 5`, 4000);
            await ev(`(() => {
                const inp = document.querySelector('#preview-pane .preview-find-input');
                inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                return true;
            })()`);
            assert.equal(await ev(`document.querySelector('#preview-pane .preview-find-count')?.textContent`), '2 of 5', `${w}: Enter advances preview pane find to 2 of 5`);
            await ev(`(() => {
                const inp = document.querySelector('#preview-pane .preview-find-input');
                inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                return true;
            })()`);
            await waitFor(`!document.querySelector('#preview-pane .preview-find-bar:not([hidden])')`, `${w}: Esc closes preview pane find`, 4000);
            await dispatchFind(ev);
            await waitFor(`document.querySelector('#preview-pane .preview-find-bar:not([hidden])') && CSS.highlights.has('chat-find')`, 'side pane Find reopened with matches');
            // Both searches can be open in adjacent panes. Closing one must preserve the other's marks.
            if (!mobile) {
                await ev(`(() => {
                    window.toggleChatFind();
                    const input = document.querySelector('.chat-find-input');
                    input.value = 'SearchExample';
                    input.dispatchEvent(new Event('input'));
                    return true;
                })()`);
                await waitFor(`CSS.highlights.get('chat-find-current')?.size === 2`, 'chat and preview each mark their active match', 5000);
            }
            await ev(`import(${S} + 'preview_pane.js').then(m => { m.closeAllTabs(); return true; })`);
            if (!mobile) {
                assert.equal(await ev(`[...CSS.highlights.get('chat-find-current')].map(r => r.toString()).join('')`), 'SearchExample', 'chat keeps its current match');
                await ev(`window.closeChatFind(); true`);
            }
            assert.deepEqual(await ev(`({
                open: !!document.querySelector('#preview-pane .preview-find-bar:not([hidden])'),
                matches: CSS.highlights.has('chat-find') || CSS.highlights.has('chat-find-current'),
                active: [...document.querySelectorAll('link[href*="preview_find.css"]')].some(link => !link.disabled && link.rel === 'stylesheet')
            })`), { open:false, matches:false, active:false }, `${w}: closing the side pane closes Find`);
        }

        // 4. Windows WebView2 simulation: Win32 UA + Ctrl+F synchronously sets defaultPrevented = true so WebView2's own Ctrl+F does not open
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Emulation.setUserAgentOverride({
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0',
            platform: 'Win32',
        });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);
        await ev(STUB_SCRIPT);
        await ev(`window.__CORAL_APP__ = true; import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer(${JSON.stringify(H_MD)}, { filename: 'release-notes.md', board: 'team-a' })).then(() => true)`);
        await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]):not(.av-opening) .preview-pane-markdown h1')`, 'win32: artifact viewer opens', 8000);
        const winRes = await dispatchFind(ev, { key: 'f', forceWin: true });
        assert.equal(winRes.prevented, true, 'win32: Ctrl+F in native app markdown preview must synchronously call preventDefault (blocks WebView2 default Ctrl+F)');
        await waitFor(`!!document.querySelector('#artifact-viewer .preview-find-bar:not([hidden])')`, 'win32: find bar opens on Ctrl+F', 4000);
    } finally {
        await client.close();
    }
    console.log('preview_find_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
