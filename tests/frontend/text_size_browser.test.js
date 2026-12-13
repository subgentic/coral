// #23921 (goal #360): the text size. Chosen in Settings > Appearance, it scales the page's text, is kept over a reload, and at the largest size (175%) the Inbox, a chat, a review document,
// the Goals list and Settings read cleanly at 1280 and 390: no sideways scroll, no control off the edge, no words printed over other words, no title cut while its row has room for a second line. In the apps
// (_coralAppZoom) the window zooms instead, and Cmd/Ctrl + - 0 are Coral's. Real server, a mock agent for the chat, a stand-in agent for the file and the question.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { launchStandIn } = require('./helpers/stand_in_agent');
const { SCAN } = require('./helpers/phone_scan');
if (process.platform === 'win32') { console.log('text_size_browser: SKIPPED (POSIX CLI wrapper)'); process.exit(0); }

// Words printed over other words: the boxes of two runs of text, neither inside the other, that cross by more than a few pixels, both of them on top where they cross.
const OVER = root => `(() => { const root = document.querySelector(${JSON.stringify(root)}); if (!root) return ['missing ${root}'];
    const runs = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) { const e = n.parentElement; if (!n.textContent.trim() || !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || e.closest('.xterm, option, [aria-hidden="true"], .sr-only, .visually-hidden')) continue;
        const r = document.createRange(); r.selectNodeContents(n);
        for (let b of r.getClientRects()) { let l = b.left, t = b.top, rr = b.right, bb = b.bottom;
            for (let p = e; p; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') { const c = p.getBoundingClientRect(); l = Math.max(l, c.left); t = Math.max(t, c.top); rr = Math.min(rr, c.right); bb = Math.min(bb, c.bottom); } }
            if (rr - l > 2 && bb - t > 2 && l < innerWidth && t < innerHeight && rr > 0 && bb > 0) runs.push({ e, l, t, r: rr, b: bb, s: n.textContent.trim().slice(0, 24) }); } }
    const onTop = (x, y, e) => { const h = document.elementFromPoint(x, y); return !!h && (e === h || e.contains(h) || h.contains(e)); };
    const bad = [];
    for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) { const a = runs[i], c = runs[j]; if (a.e === c.e || a.e.contains(c.e) || c.e.contains(a.e)) continue;
        const layer = e => e.closest('[role="dialog"], dialog, .modal, #settings-modal, .artifact-viewer, .phone-nav, .top-bar'); if (layer(a.e) !== layer(c.e)) continue; /* a page behind a dialog, or scrolling under the fixed bars, is not one text over another */
        const l = Math.max(a.l, c.l), r = Math.min(a.r, c.r), t = Math.max(a.t, c.t), b = Math.min(a.b, c.b); if (r - l < 4 || b - t < 5) continue;
        const x = (l + r) / 2, y = (t + b) / 2; if (onTop(x, y, a.e) || onTop(x, y, c.e)) bad.push(JSON.stringify(a.s) + ' over ' + JSON.stringify(c.s)); }
    return bad.slice(0, 8); })()`;

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation, Input } = client;
    await Promise.all([Page.enable(), Runtime.enable()]);
    const ev = async expression => { const r = await Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    const { waitFor, coralReady, settle } = require('./helpers/wait').bind(ev);
    const { framesJs } = require('./helpers/wait');
    const shot = require('./helpers/scene_shots')(Page, 'text-size');
    const httpApi = async (method, p, body, headers = {}) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => null) }; };
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json().catch(()=>null)}))`);
    const problems = [];
    let original, agent, standIn, dir = '', fileHex = '', kindHex = '';
    const board = 'text-size-' + Date.now();
    const screen = async (width, height, mobile) => { await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile }); };
    const go = async p => { await Page.navigate({ url: BASE + p }); await Page.loadEventFired(); await coralReady(); };
    const imp = (file, then) => ev(`import((window.__coralStatic||'/static/')+'${file}').then(m=>{${then}; return true})`);
    const rootPx = () => ev(`parseFloat(getComputedStyle(document.documentElement).fontSize)`);
    const key = async (k, extra = {}) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, ...extra }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, ...extra }); };
    try {
        await screen(1280, 860, false);
        await go('/');
        await ev(`localStorage.removeItem('coral-text-size'); true`); await go('/');
        const got = (await api('GET', '/api/settings')).data; original = got.settings || got;
        const base = await rootPx();

        // The setting: Settings > Appearance, six steps and a line to read.
        await ev(`window.showSettingsModal('general'); true`);
        await waitFor(`document.getElementById('settings-modal')?.style.display === 'flex'`, 'Settings is shown'); // the steps are drawn with the rows, before the dialog shows: a hidden dialog takes no focus (task #26252)
        await waitFor(`document.querySelectorAll('#settings-modal .text-size-btn').length === 6`, 'the six steps are in Appearance');
        assert.deepEqual(await ev(`[...document.querySelectorAll('#settings-modal .text-size-btn')].map(b=>b.textContent)`), ['90%', '100%', '115%', '130%', '150%', '175%']);
        assert.match(await ev(`document.querySelector('#settings-modal .text-size-preview').textContent`), /^Preview\./);
        const preview = await ev(`parseFloat(getComputedStyle(document.querySelector('#settings-modal .text-size-preview')).fontSize)`);
        await ev(`document.querySelector('#settings-modal .text-size-btn[data-value="130"]').click(); true`);
        await waitFor(`document.documentElement.getAttribute('data-text-size') === '130'`, '130 is applied');
        assert.ok(Math.abs(await rootPx() - base * 1.3) < 0.1, 'the root text is 1.3 times the browser default');
        assert.ok(Math.abs(await ev(`parseFloat(getComputedStyle(document.querySelector('#settings-modal .text-size-preview')).fontSize)`) - preview * 1.3) < 0.2, 'the preview grows with it');
        // the arrows move the choice, as in a radio group
        await ev(`document.querySelector('#settings-modal .text-size-btn[data-value="130"]').focus(); true`);
        await key('ArrowRight', { windowsVirtualKeyCode: 39 });
        await waitFor(`document.activeElement?.dataset.value === '150' && document.activeElement.getAttribute('aria-checked') === 'true'`, 'ArrowRight chooses the next step');
        await ev(`document.querySelector('#settings-modal .text-size-btn[data-value="175"]').click(); true`);
        await go('/');
        assert.equal(await ev(`document.documentElement.style.fontSize`), '175%', 'the size is there after a reload');
        assert.ok(Math.abs(await rootPx() - base * 1.75) < 0.1);
        assert.equal(await ev(`window.__coralTextSize.scale()`), 1.75);
        assert.equal(await ev(`import((window.__coralStatic||'/static/')+'terminal_font.js').then(m=>m.terminalFontFor('13'))`), 23, "the terminal's text follows");
        // In a browser Ctrl/Cmd + - stay the browser's: the page does not take them.
        assert.equal(await ev(`(()=>{const e=new KeyboardEvent('keydown',{key:'-',ctrlKey:true,metaKey:false,bubbles:true,cancelable:true});document.body.dispatchEvent(e);return e.defaultPrevented||window.__coralTextSize.get()!==175})()`), false);

        // The menu has no Text size row (task #24170, the Operator: it is in Settings): the gear menu keeps Appearance, Keyboard shortcuts and Settings.
        await ev(`document.querySelector('[aria-controls="top-bar-settings-menu"]').click(); true`);
        await waitFor(`!!document.querySelector('#top-bar-settings-menu [data-on-click="m-appearance"]')`, 'the gear menu is open');
        assert.equal(await ev(`document.querySelectorAll('#top-bar-settings-menu .text-size-step, #top-bar-settings-menu .nav-text-size, #top-bar-text-size').length`), 0, 'the gear menu has no Text size row');
        await ev(`window.__coralTextSize.set(130); true`); await shot('1280-menu'); await ev(`window.__coralTextSize.set(175); true`);
        await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
        // The phone's account drawer has none either (a touch first, as a finger would: the module that once put the row in is loaded then).
        await screen(390, 844, true); await go('/');
        await ev(`window.__coralTextSize.set(130); window.dispatchEvent(new Event('pointerdown')); document.querySelector('[data-account]').click(); true`);
        await waitFor(`!!document.querySelector('#nav-more-menu [data-on-click="m-appearance"]') && !document.getElementById('nav-more-menu').hidden`, 'the phone drawer is open');
        await settle(900); //
        assert.equal(await ev(`document.querySelectorAll('#nav-more-menu .text-size-step, #nav-more-menu .nav-text-size').length`), 0, 'the phone drawer has no Text size row');
        await shot('390-menu');
        await ev(`window.__coralTextSize.set(175); true`);
        await screen(1280, 860, false);

        // Seed: a chat with the mock agent, a file for review and a question from a stand-in, a goal with a long title.
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coral-text-size-')));
        const cli = path.join(dir, 'claude');
        fs.writeFileSync(cli, `#!/bin/sh\nMOCK_AGENT_READY=1 exec '${String(original.cli_path_claude).replace(/'/g, "'\\''")}' "$@"\n`, { mode: 0o755 });
        assert.equal((await api('PUT', '/api/settings', { cli_path_claude: cli })).status, 200);
        const launched = await api('POST', '/api/sessions/launch', { working_dir: dir, agent_type: 'claude', display_name: 'Documentation Writer', board_name: board });
        assert.ok(launched.status < 300, JSON.stringify(launched));
        await waitFor(`(window._coralGetLiveSessions?.()||[]).some(s=>s.working_directory===${JSON.stringify(dir)}&&!s.waiting_for_input)`, 'the agent is up', { timeout: 40000 });
        agent = await ev(`window._coralGetLiveSessions().find(s=>s.working_directory===${JSON.stringify(dir)})`);
        await api('POST', `/api/sessions/live/${encodeURIComponent(agent.session_name || agent.name)}/send`, { command: 'Please write the getting started guide for new users and tell me when the draft is ready to read.', agent_type: 'claude', session_id: agent.session_id });
        await api('PUT', '/api/settings', { cli_path_claude: original.cli_path_claude });
        standIn = await launchStandIn(httpApi, { displayName: 'Onboarding Researcher' });
        assert.ok(standIn.token, standIn.diag);
        const text = '# Getting started with Coral\n\nThis guide takes a new user from an empty computer to a first finished request. Each step says what to press and what to expect.\n\n## Install\n\nDownload the app and open it.\n';
        const up = await httpApi('POST', `/api/agent/artifacts?session_id=${standIn.sid}&tag=for+review&question=Is+this+guide+ready+to+publish%3F`, text, { 'X-Coral-Session-Token': standIn.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'onboarding-getting-started-guide-draft.md', 'X-Artifact-Media-Type': 'text/markdown' });
        assert.equal(up.status, 201, JSON.stringify(up));
        fileHex = require('node:crypto').createHash('sha256').update(text).digest('hex'); // the file is deleted at the end: a file left for review fills the next suites' Needs you on a shared server (task #24376: needs_tablet waited for 'You’re all caught up' behind it)
        // A long file kind is part of this suite's input, not a leftover from another suite (#24788).
        const kindText = 'Word document kind fixture'; // list-only metadata fixture; never opened as a document
        const kindUp = await httpApi('POST', `/api/agent/artifacts?session_id=${standIn.sid}`, kindText, { 'X-Coral-Session-Token': standIn.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'text-size-kind.docx', 'X-Artifact-Media-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
        assert.equal(kindUp.status, 201, JSON.stringify(kindUp));
        kindHex = require('node:crypto').createHash('sha256').update(kindText).digest('hex');
        const goal = await api('POST', `/api/board/${board}/goals`, { subscriber_id: 'Operator', title: 'New users finish a first request from the getting started guide without help', outcome: 'A guide', done_when: 'Three new users finish' });
        assert.equal(goal.status, 201, JSON.stringify(goal));
        await api('PATCH', `/api/board/${board}/goals/${goal.data.id}`, { subscriber_id: 'Operator', state: 'active' });

        const scenes = [
            { name: 'needs', root: 'body', open: async () => { await go('/'); await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`); await imp('inbox_tab.js', "m.selectInboxTab('needs')"); await waitFor(`document.querySelector('#group-table-view')?.textContent.includes('onboarding-getting-started')`, 'the file waits in Needs you', 6000); } },
            { name: 'review', root: 'body', open: async () => { await ev(`(()=>{const e=[...document.querySelectorAll('#group-table-view a, #group-table-view button')].find(e=>e.textContent.includes('onboarding-getting-started'));e.click();return true})()`); await waitFor(`document.body.textContent.includes('Download the app and open it')`, 'the document is open', 6000); } },
            { name: 'goals', root: 'body', open: async () => { await go('/'); await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`); await imp('inbox_tab.js', "m.selectInboxTab('goals')"); await waitFor(`document.querySelector('#group-table-view')?.textContent.includes('New users finish a first request')`, 'the goal is listed', 6000); } },
            { name: 'chat', root: 'body', open: async () => { await go('/'); await ev(`window.selectLiveSession(${JSON.stringify(agent.name)}, 'claude', ${JSON.stringify(agent.session_id)}).then(()=>true)`); await waitFor(`!!document.querySelector('#live-session-view') && document.body.textContent.includes('getting started guide for new users')`, 'the chat is open', 6000); } },
            { name: 'agents', root: 'body', open: async () => { await go('/'); } },
            { name: 'files', root: 'body', open: async () => { await go('/'); await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`); await imp('inbox_tab.js', "m.selectInboxTab('artifacts')"); await waitFor(`!!document.querySelector('#group-table-view .team-tb-filter')`, 'the Files filter is drawn', 6000); await waitFor(`document.querySelector('.ia-table')?.textContent.includes('text-size-kind.docx')`, 'the long-kind file is listed', 6000); /* the chips are the outline State menu (task #24554) */ } },
            { name: 'settings', root: '#settings-modal', open: async () => { await go('/'); await ev(`window.showSettingsModal('general'); true`); await waitFor(`document.querySelectorAll('#settings-modal .text-size-btn').length === 6`, 'Settings is open'); } },
        ];
        const sizes = process.env.TEXT_SIZE_SHOTS ? [100, 130, 175] : [130, 175];
        for (const [width, height, mobile] of [[1280, 860, false], [390, 844, true], [1920, 1000, false]]) { // 1920: the Files chips fold into the folder's select below about 46rem of room, which at 175% is more than 1280 has (task #23980)
            await screen(width, height, mobile);
            for (const size of sizes) {
                await ev(`localStorage.setItem('coral-text-size', '${size}'); true`);
                for (const s of scenes) {
                    if (width === 1920 && s.name !== 'files') continue;
                    const at = `${width} ${size}% ${s.name}`;
                    try {
                        await s.open();
                        // text_size.css is a lazy sheet theme_init.js adds at idle (or the first touch): a slow page (a sharded run, a throttled CPU) has not drawn the screen with it yet, so the scan would read the 100% layout (task #24020)
                        if (size !== 100) { await waitFor(`!!(document.querySelector('link[href*="css/text_size.css"]') || {}).sheet`, 'the text size sheet is loaded', 8000); }
                        await settle(900);
                        await shot(`${width}-${size}-${s.name}`);
                        // task #23980: the Files tab's All / For review control grows with the text (one outline menu button since task #24554; its words never overflow it). Chips (it was a 32 px row at every size) or, where they do not fit, the select that stands for them: whichever is on show is as tall as 32px scaled by the text size and as its tallest chip (the row folds away when there is no room for it)
                        if (s.name === 'files') {
                            const c = await ev(`(() => { const h = e => Math.round(e.getBoundingClientRect().height); const t = document.querySelector('#group-table-view'); const b = t.querySelector('.team-tb-filter > .filter-menu-btn'); return b && b.checkVisibility() ? { kind: 'menu button', row: h(b), tallest: Math.round(b.scrollHeight) } : null; })()`);
                            if (width === 1920 && size === 175 && !c) problems.push(`${at}: the Files filter is not on show in a wide window`);
                            if (c && (c.row < Math.floor(32 * size / 100) - 1 || c.row < c.tallest)) problems.push(`${at}: the Files ${c.kind} are ${c.row}px (chips ${c.tallest}px): a 32px row at 100% grows with the text`);
                        }
                        if (size !== 175) continue;
                        await ev(`window.__scanRoot = ${JSON.stringify(s.root === 'body' ? '' : s.root)}; true`);
                        const r = await ev(SCAN);
                        if (r.docOver > 0) problems.push(`${at}: the page scrolls sideways ${r.docOver}px`);
                        if (r.nWide) problems.push(`${at}: wider than the screen ${r.wide.slice(0, 4).join('; ')}`);
                        const clipped = (r.clipped || []).filter(c => !c.includes('artifact-viewer-title-name')); /* the document's name is one line that opens in full on a tap (its own design) */
                        if (clipped.length) problems.push(`${at}: cut ${clipped.slice(0, 4).join('; ')}`);
                        const over = await ev(OVER(s.root));
                        if (over.length) problems.push(`${at}: words over words ${over.slice(0, 4).join('; ')}`);
                        // T2: a title or a name wraps instead of ending in an ellipsis (the review document's own name is the one exception, it opens in full on a tap)
                        const CUT = `[...document.querySelectorAll('*')].filter(e=>e.checkVisibility()&&e.getBoundingClientRect().width>2&&e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).textOverflow==='ellipsis'&&!e.closest('.artifact-viewer-title,.artifact-viewer-header,.chip,.local-auth-banner-text,.terminal-header[data-phone-mode] .terminal-session-label')).map(e=>e.tagName.toLowerCase()+'.'+String(e.className).trim().split(/\\s+/).slice(0,2).join('.')+' "'+e.textContent.trim().slice(0,40)+'"')`;
                        let cut = await ev(CUT); // a screen still being drawn (the agent list on a slow page) is read again before a name counts as cut: one that stays cut still fails (task #24020)
                        for (let k = 0; k < 8 && cut.length; k++) { await settle(400); cut = await ev(CUT); }
                        if (cut.length) problems.push(`${at}: a name or title cut to one line ${cut.slice(0, 4).join('; ')}`);
                        // T2 (round 2): a list's titles are two lines at most: the file name in Needs you, the goal's title in Goals
                        const tall = await ev(`[...document.querySelectorAll('.ir-title > .ir-name, .gl-goal-name')].filter(e=>e.checkVisibility()&&e.getBoundingClientRect().width>2).map(e=>[Math.round((e.getBoundingClientRect().height-parseFloat(getComputedStyle(e).paddingTop)-parseFloat(getComputedStyle(e).paddingBottom))/parseFloat(getComputedStyle(e).lineHeight)*10)/10,e.className,e.textContent.trim().slice(0,30)]).filter(x=>x[0]>2.2)`);
                        if (tall.length) problems.push(`${at}: a title is more than two lines ${JSON.stringify(tall.slice(0, 3))}`);
                        // round 4: the painted box ends at its second line, so no third line's ink shows in a padding under it
                        const leak = await ev(`[...document.querySelectorAll('.ir-title > .ir-name, .gl-goal-name')].filter(e=>e.checkVisibility()&&e.getBoundingClientRect().width>2).map(e=>{const c=getComputedStyle(e),lh=parseFloat(c.lineHeight);return [Math.round((e.getBoundingClientRect().height-2*lh)*10)/10,e.className]}).filter(x=>x[0]>1.5)`);
                        if (leak.length) problems.push(`${at}: a title's box is taller than its two lines, so a third line shows ${JSON.stringify(leak.slice(0, 3))}`);
                        // task #24002: the Goals table's column headings keep their room (no heading's text runs past its cell), and the phone's title is one word on one line
                        if (s.name === 'goals') {
                            const g = await ev(`(() => { const h = [...document.querySelectorAll('.ir-mode-head > .ir-hcell')].filter(e => e.checkVisibility()).filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()); const t = document.querySelector('.phone-bar-title-text'); const lh = t && t.checkVisibility() ? parseFloat(getComputedStyle(t).lineHeight) : 0; return { compact: document.documentElement.dataset.rowSize==='compact', cut: h, title: lh ? Math.round(t.getBoundingClientRect().height / lh * 10) / 10 : 0, heads: document.querySelectorAll('.ir-mode-head > .ir-hcell').length }; })()`);
                            if (g.cut.length) problems.push(`${at}: the Goals headings run past their columns ${JSON.stringify(g.cut)}`);
                            if (width === 1280 && g.compact && !g.heads) problems.push(`${at}: the Goals headings are not on show`);
                            if (g.title > 1.2) problems.push(`${at}: the phone title is ${g.title} lines`);
                        }
                        // task #24007: where the Goals table scrolls sideways, its right edge fades while more columns follow, and is clear at the end
                        if (s.name === 'goals' && width === 1280 && await ev(`document.documentElement.dataset.rowSize==='compact'`)) {
                            const f = await ev(`(async () => { const t = document.querySelector('.goal-decision-tracker'); if (!t) return null; const out = { scrolls: t.scrollWidth > t.clientWidth + 1 }; const frames = () => ${framesJs(3)}; const fade = () => parseFloat(getComputedStyle(t).getPropertyValue('--ts-fade')) || 0; t.scrollLeft = 0; await frames(); out.start = Math.round(fade()); t.scrollLeft = t.scrollWidth; await frames(); out.end = Math.round(fade()); t.scrollLeft = 0; return out; })()`);
                            if (!f || !f.scrolls) problems.push(`${at}: the Goals table does not scroll sideways at 175% (${JSON.stringify(f)}); the cue is not needed or the table is gone`);
                            else if (!(f.start > 20 && f.end === 0)) problems.push(`${at}: the Goals table has no cue that more columns follow: fade ${f.start}px at the start, ${f.end}px at the end`);
                        }
                        // T3: the compact controls grew with the text (32 px at 100% is 56 at 175%)
                        const SMALL = { needs: '#inbox-needs-search, #needs-group-by, #needs-show-tasks, #inbox-needs-toggle, #inbox-kind', goals: '.goals-new, #inbox-goals-view', chat: '#command-pane .btn-send' }[s.name];
                        if (SMALL && width === 1280) {
                            const low = await ev(`[...document.querySelectorAll(${JSON.stringify(SMALL)})].filter(e=>e.checkVisibility()).map(e=>[Math.round(e.getBoundingClientRect().height),e.id||e.className]).filter(x=>x[0]<50)`);
                            if (low.length) problems.push(`${at}: controls still compact ${JSON.stringify(low)}`);
                        }
                        // T1: on a phone the notices are one line and the agent's header is one row, so the conversation starts high
                        if (s.name === 'chat' && width === 390) {
                            const top = await ev(`(() => { const h = e => e && e.checkVisibility() ? Math.round(e.getBoundingClientRect().height) : 0; const q = x => document.querySelector(x); return { sign: h(q('#local-auth-banner')), launch: h(q('#launch-disclosure-banner')), start: Math.round(q('#live-history-messages').getBoundingClientRect().top), words: [...document.querySelectorAll('.terminal-header [data-word]')].filter(e => e.checkVisibility()).length }; })()`);
                            if (top.sign > 100 || top.launch > 100) problems.push(`${at}: a notice is more than one line (${JSON.stringify(top)})`);
                            if (top.start > 0.4 * height) problems.push(`${at}: the conversation starts at ${top.start}px of ${height} (${JSON.stringify(top)})`);
                            if (top.words !== 1) problems.push(`${at}: the header's actions are not folded under its more button (${top.words} on show)`);
                            await require('./helpers/agent_phone_menu')(ev, waitFor).open(); await settle(400);
                            const opened = await ev(`[...document.querySelectorAll('#phone-agent-more-btn-menu button')].filter(e => e.checkVisibility()).length`);
                            if (opened < 3) problems.push(`${at}: the more button opens ${opened} actions`);
                            await ev(`document.getElementById('phone-agent-more-btn').click(); true`);
                        }
                    } catch (e) { problems.push(`${at}: ${e.message.slice(0, 300)}`); }
                }
            }
        }

        // The apps: the window zooms (no larger root text), Cmd/Ctrl + - 0 step and reset, and the size is asked for again at the next start.
        await screen(1280, 860, false);
        await ev(`localStorage.setItem('coral-text-size', '150'); true`);
        const app = await Page.addScriptToEvaluateOnNewDocument({ source: `window.__CORAL_APP__ = true; window.__zooms = []; window._coralAppZoom = z => { window.__zooms.push(z); };` });
        try {
            await go('/');
            assert.deepEqual(await ev(`[window.__zooms, document.documentElement.style.fontSize, window.__coralTextSize.scale(), document.documentElement.getAttribute('data-app-zoom')]`), [[1.5], '', 1, '150'], 'an app start asks the window for the saved zoom and leaves the text alone');
            const press = k => ev(`(()=>{const mac=/Mac/.test(navigator.platform);const e=new KeyboardEvent('keydown',{key:'${k}',metaKey:mac,ctrlKey:!mac,bubbles:true,cancelable:true});document.body.dispatchEvent(e);return [e.defaultPrevented,window.__coralTextSize.get(),window.__zooms.at(-1)]})()`);
            assert.deepEqual(await press('='), [true, 175, 1.75]);
            assert.deepEqual(await press('-'), [true, 150, 1.5]);
            assert.deepEqual(await press('0'), [true, 100, 1]);
            assert.equal(await ev(`localStorage.getItem('coral-text-size')`), null);
            await go('/');
            assert.deepEqual(await ev(`window.__zooms`), [], 'at 100% the window is left alone');
        } finally { await Page.removeScriptToEvaluateOnNewDocument(app); }

        assert.strictEqual(problems.length, 0, 'the largest text reads cleanly:\n' + problems.join('\n'));
        console.log('PASS the text size is chosen, kept, and the five screens read cleanly at 175% at 1280 and 390');
    } finally {
        await ev(`localStorage.removeItem('coral-text-size'); true`).catch(() => {});
        if (agent) await api('POST', `/api/sessions/live/${encodeURIComponent(agent.session_name || agent.name)}/kill`, { session_id: agent.session_id, agent_type: 'claude' }).catch(() => {});
        if (standIn) await standIn.stop().catch(() => {});
        if (kindHex) await api('DELETE', `/api/artifacts/${kindHex}`).catch(() => {});
        if (fileHex) await api('DELETE', `/api/artifacts/${fileHex}`).catch(() => {});
        if (original) await api('PUT', '/api/settings', { cli_path_claude: original.cli_path_claude }).catch(() => {});
        await require('./helpers/board_cleanup').removeBoards(ev, [board]).catch(() => {});
        await client.close(); if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
