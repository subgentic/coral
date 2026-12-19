// Task #28178 (the Operator: "in the info, have these open the same way we open memory files, as md previews"): the Info tab's Prompt is one row like a memory file's, its first line of words,
// and a click (or Enter) opens the whole prompt in the preview pane through the memory files' own path (memory_tab.js), drawn as Markdown with the strict renderer, read-only. The tab
// shows no Markdown source (no "##", no front-matter lines). Closing the preview returns focus to the row. At 1440 and at 390 px (the sheet), in both themes; nothing runs sideways.
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const PV = "document.getElementById('preview-body')";
const PROMPT = 'You are the orchestrator. Coordinate the team.\n\n---\n\n## Your Institutional Knowledge\n\nUse **this** to keep <b>continuity</b>.\n\n---\ntype: Agent Knowledge\ntitle: Orchestrator\n---\n\n# Orchestrator\n\nThe Orchestrator never writes code.';

(async () => {
    const { client, Emulation, Page, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; // CORAL_SCREENSHOT_DIR keeps the shots for the review
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => {
            const st = window.__coralStatic || '/static/';
            window.__tab_ = await import(st + 'info_tab.js');
            const answer = { agent_name: 'Orch', agent_type: 'claude', tmux_command: 'tmux attach -t o', prompt: ${JSON.stringify(PROMPT)} };
            const mem = { files: [{ id: 'a'.repeat(32), file: 'CLAUDE.md', kind: 'instructions', level: 'project' }] };
            const prev = window.fetch, reply = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200 }));
            window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/sessions\\/live\\/[^/]+\\/info\\?/.test(url)) return reply(answer);
                if (/\\/mcp-servers\\?/.test(url)) return reply({ supported: true, servers: [] });
                if (/\\/loaded-skills\\?/.test(url)) return reply({ skills: [] });
                if (/\\/memory\\/[0-9a-f]{32}\\?/.test(url)) return reply({ text: '# Memo' });
                if (/\\/memory\\?/.test(url)) return reply(mem);
                return prev(u, o); };
            return true; })()`);
        await ev(`window.__m.add('orch-bot', 'Orch', 3, { sleeping: false }); true`);
        await waitFor(`!!window.selectLiveSession`, "the page's live view");
        await ev(`window.selectLiveSession('orch-bot', 'claude', 'sid-1', 'local'); true`);

        console.log('promptExcerpt: the first line of words, without Markdown marks or a leading front-matter block');
        assert.equal(await ev(`window.__tab_.promptExcerpt('---\\ntype: x\\n---\\n\\n## Hello there\\nmore')`), 'Hello there');
        assert.equal(await ev(`window.__tab_.promptExcerpt('\\n\\n> Quote first')`), 'Quote first');
        assert.equal(await ev(`window.__tab_.promptExcerpt('---\\n\\n')`), 'Prompt');

        for (const [width, phone] of [[1440, false], [390, true]]) {
            for (const theme of ['light', 'dark']) {
                const tag = `${width} px, ${theme}`;
                if (phone) await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 2, mobile: true });
                else await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: false });
                await ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); window.toggleAgenticPanel(true); window.switchAgenticTab('info', 'top'); true`);
                await waitFor(`document.getElementById('agentic-panel-info').getBoundingClientRect().width > 0`, `${tag}: the Info panel`, 8000);
                await ev(`window.__tab_.showInfoTab().then(() => true)`);
                await waitFor(`document.getElementById('info-prompt-block').hidden === false && document.querySelectorAll('#info-memory button').length === 1`, `${tag}: the prompt and the file`);

                const row = await ev(`(() => { const b = document.getElementById('info-prompt'), r = b.getBoundingClientRect(), box = document.getElementById('agentic-panel-info').getBoundingClientRect();
                    return { tag: b.tagName, text: b.textContent, meta: document.getElementById('info-prompt-meta')?.textContent, pressed: b.getAttribute('aria-pressed'), h: Math.round(r.height), inBox: r.left >= box.left - 1 && r.right <= box.right + 1,
                        source: /##|type: Agent|\\*\\*this\\*\\*/.test(document.getElementById('info-sec-instr-body').textContent), wide: document.documentElement.scrollWidth > innerWidth + 1, sub: document.getElementById('info-instr-sub').textContent }; })()`);
                assert.deepEqual({ tag: row.tag, text: row.text, meta: row.meta, pressed: row.pressed }, { tag: 'BUTTON', text: 'You are the orchestrator. Coordinate the team.', meta: '16 lines', pressed: 'false' }, `${tag}: the prompt is one row that opens, like a file: ${JSON.stringify(row)}`);
                assert.equal(row.source, false, `${tag}: the tab shows no Markdown source`);
                assert.equal(row.sub, '1 prompt · 1 file', `${tag}: the heading still counts the prompt`);
                assert.ok(row.inBox && !row.wide, `${tag}: inside the panel, no sideways scroll: ${JSON.stringify(row)}`);
                if (phone) assert.ok(row.h >= 32, `${tag}: a 32 px target, as a file's: ${row.h}`);

                if (phone) { // from the keyboard, as a file opens
                    await ev(`document.getElementById('info-prompt').focus(); true`);
                    await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
                    await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
                } else await ev(`document.getElementById('info-prompt').click(); true`);
                await waitFor(`!!${PV}?.querySelector('.preview-pane-markdown h2')`, `${tag}: the prompt, drawn as Markdown, in the preview`);
                const pv = await ev(`(() => { const b = ${PV}, md = b.querySelector('.preview-pane-markdown'), bar = document.getElementById('preview-toolbar'), r = b.getBoundingClientRect();
                    return { h1: md.querySelector('h1')?.textContent, h2: md.querySelector('h2')?.textContent, strong: md.querySelector('strong')?.textContent, rawB: !!md.querySelector('b'), hashes: md.textContent.includes('## '),
                        bar: bar.textContent.trim(), editable: !!b.querySelector('input, textarea, [contenteditable], .cm-editor') || !!bar.querySelector('button'), pressed: document.getElementById('info-prompt').getAttribute('aria-pressed'),
                        inView: r.width > 0 && r.left >= -1 && r.right <= innerWidth + 1, wide: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                assert.deepEqual({ h1: pv.h1, h2: pv.h2, strong: pv.strong, rawB: pv.rawB, hashes: pv.hashes }, { h1: 'Orchestrator', h2: 'Your Institutional Knowledge', strong: 'this', rawB: false, hashes: false }, `${tag}: Markdown, by the strict renderer: ${JSON.stringify(pv)}`);
                assert.equal(pv.bar, 'Prompt: Orch', `${tag}: the preview names it`);
                assert.equal(pv.editable, false, `${tag}: read-only`);
                assert.equal(pv.pressed, 'true', `${tag}: the row is marked while its preview is open`);
                await shot(`prompt-preview-${width}-${theme}`);
                assert.ok(pv.inView && !pv.wide, `${tag}: the preview is on screen, nothing sideways: ${JSON.stringify(pv)}`);

                if (phone) await ev(`document.getElementById('preview-full-back').click(); true`); // the phone's full-screen preview: Back returns to the Info sheet
                else await ev(`document.querySelector('#preview-tabs .preview-tab-close').click(); true`); // the tab's own Close, as a person closes it
                await waitFor(`document.activeElement === document.getElementById('info-prompt') && document.getElementById('info-prompt').getAttribute('aria-pressed') === 'false'`, `${tag}: closing returns focus to the prompt row, unmarked`);
            }
        }
        await ev(`document.documentElement.removeAttribute('data-theme'); true`);
        await Emulation.clearDeviceMetricsOverride();
        console.log('PASS info prompt preview');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
