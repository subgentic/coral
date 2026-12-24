// Task #28904: browser proof at 1280px and 390px for:
// 1. AGY mid-turn assistant prose and markdown summaries emitted with non-question tool_uses stay visible outside .work-group in chronological order.
// 2. agy 1.6.3 tool cards (read_file, edit_file, write_file) render proper icons and diff/write previews alongside legacy tools.
// 3. Hub byline label (.via) has a visible gap from .message-time ('Sim Hub' does not touch '18:25') at both 1280px and 390px.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');

const AGY_FIXTURE = [
    { type: 'user', content: 'Inspect sample.txt and update notes.md.' },
    { type: 'assistant', text: 'Checking sample.txt first to inspect the lines.', tool_uses: [{ name: 'read_file', tool_use_id: 's1', input_summary: '/repo/sample.txt' }] },
    { type: 'tool_result', tool_use_id: 's1', tool_name: 'read_file', content: '1: hello\n2: world' },
    { type: 'assistant', text: 'Now updating notes.md with the line count.', tool_uses: [{ name: 'edit_file', tool_use_id: 's2', input_summary: '/repo/notes.md', old_string: 'initial value', new_string: '4 lines verified' }] },
    { type: 'tool_result', tool_use_id: 's2', tool_name: 'edit_file', content: 'Updated /repo/notes.md' },
    { type: 'assistant', text: '## Tool Run Summary\n\n- Inspected `sample.txt`\n- Updated `notes.md`', tool_uses: [{ name: 'write_file', tool_use_id: 's3', input_summary: '/repo/out.txt', write_content: 'hello coral\nagy beta check\n' }] },
    { type: 'tool_result', tool_use_id: 's3', tool_name: 'write_file', content: 'Wrote /repo/out.txt' },
    { type: 'assistant', text: '', tool_uses: [{ name: 'run_command', tool_use_id: 's4', command: 'echo ok', input_summary: 'echo ok', description: 'Verify output' }] },
    { type: 'tool_result', tool_use_id: 's4', tool_name: 'run_command', content: 'ok' },
    { type: 'assistant', text: 'All tasks complete.' },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev);

        // Part 1 & 2: AGY mid-turn prose and agy 1.6.3 tool cards
        await ev(`import((window.__coralStatic || '/static/') + 'live_chat.js').then(m => {
            const box = document.createElement('div');
            box.id = 'agy-28904-box';
            box.className = 'chat-messages chat-prose';
            box.style.cssText = 'position:fixed;left:0;top:0;width:860px;height:860px;overflow:auto;background:var(--bg-primary);z-index:99998;padding:12px';
            document.body.appendChild(box);
            m.renderTranscript(${JSON.stringify(AGY_FIXTURE)}, box, 'agy');
            return true;
        })`);

        const agyTop = await ev(`(() => {
            const box = document.getElementById('agy-28904-box');
            const vis = el => el.checkVisibility({ checkVisibilityCSS: true });
            return [...box.children].map(el => el.classList.contains('work-group')
                ? { kind: 'group', open: el.open, count: el.querySelector('.work-group-count').textContent, bubbles: el.querySelectorAll(':scope > .work-group-body > .chat-bubble').length }
                : { kind: el.classList.contains('human') ? 'user' : 'reply', final: el.classList.contains('turn-final'), visible: vis(el), opacity: getComputedStyle(el).opacity, text: (el.querySelector('.message-text') || el).innerText.trim() });
        })()`);

        assert.deepEqual(agyTop.map(x => x.kind), ['user', 'reply', 'group', 'reply', 'group', 'reply', 'group', 'reply'], 'AGY mid-turn prose and markdown summary stay top-level around collapsed tool groups: ' + JSON.stringify(agyTop));
        const replies = agyTop.filter(x => x.kind === 'reply');
        assert.ok(replies.every(r => r.visible && r.final && r.opacity === '1'), 'every AGY prose bubble is visible at full opacity while groups stay collapsed: ' + JSON.stringify(replies));
        assert.ok(replies[0].text.includes('Checking sample.txt first'), 'first mid-turn update visible');
        assert.ok(replies[1].text.includes('Now updating notes.md'), 'second mid-turn update visible');
        assert.ok(replies[2].text.includes('Tool Run Summary'), 'markdown summary alongside write_file stays visible outside .work-group');
        assert.ok(replies[3].text.includes('All tasks complete.'), 'final reply visible');

        const groups = agyTop.filter(x => x.kind === 'group');
        assert.ok(groups.every(g => !g.open && g.bubbles === 0), 'work groups stay collapsed and hold zero assistant bubbles: ' + JSON.stringify(groups));
        assert.deepEqual(groups.map(g => g.count), ['1 step', '1 step', '2 steps'], 'tool-only follow-up joins preceding work-group');

        // Expand groups and verify agy 1.6.3 tool cards: icons, names, labels, diff and write preview
        const cards = await ev(`(() => {
            const box = document.getElementById('agy-28904-box');
            box.querySelectorAll('.work-group').forEach(g => { g.open = true; });
            return [...box.querySelectorAll('.tool-call')].map(d => ({
                id: d.dataset.toolUseId,
                icon: d.querySelector('.tool-call-icon')?.textContent || '',
                name: d.querySelector('.tool-call-name')?.textContent || '',
                raw: d.querySelector('.tool-call-name')?.getAttribute('title') || '',
                label: d.querySelector('.tool-call-label')?.textContent || '',
                dels: d.querySelectorAll('.diff-line.diff-del').length,
                adds: d.querySelectorAll('.diff-line.diff-add').length,
                writePreview: d.querySelector('.tool-result-content')?.textContent || '',
            }));
        })()`);
        const byId = id => cards.find(c => c.id === id);
        assert.equal(byId('s1').name, 'Read', 'read_file displays as Read: ' + JSON.stringify(byId('s1')));
        assert.equal(byId('s1').icon, '\u{1F4C4}', 'read_file uses Read icon');
        assert.equal(byId('s1').label, '/repo/sample.txt');
        assert.equal(byId('s2').name, 'Edit', 'edit_file displays as Edit: ' + JSON.stringify(byId('s2')));
        assert.equal(byId('s2').icon, '\u{270F}\uFE0F', 'edit_file uses Edit icon');
        assert.ok(byId('s2').dels === 1 && byId('s2').adds === 1, 'edit_file renders diff preview: ' + JSON.stringify(byId('s2')));
        assert.equal(byId('s3').name, 'Write', 'write_file displays as Write: ' + JSON.stringify(byId('s3')));
        assert.equal(byId('s3').icon, '\u{1F4DD}', 'write_file uses Write icon');
        assert.ok(byId('s3').writePreview.includes('hello coral'), 'write_file renders write preview: ' + JSON.stringify(byId('s3')));
        await ev(`document.getElementById('agy-28904-box')?.remove(); true`);

        // Part 3: Hub byline label (.via) spacing from timestamp (.message-time) at 1280px and 390px
        const sid = 'byline-28904-sess';
        await ev(`(async () => {
            const root = window.__coralStatic || '/static/';
            const realFetch = window.fetch.bind(window);
            window.__bylineOrigFetch = realFetch;
            window.fetch = (input, init) => {
                const u = new URL(typeof input === 'string' ? input : input.url, location.href);
                const json = body => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (u.pathname === '/api/people') {
                    return json({
                        me: 'local',
                        people: [
                            { key: 'local', name: 'Owner', from: 'this computer', kind: 'local', n: 1 },
                            { key: 'lnk-sim:hub-u1', name: 'Hub User A', from: 'Sim Hub', kind: 'self-hosted', n: 1 },
                            { key: 'lnk-iso:hub-u2', name: 'Hub User A', from: 'Isolated Hub', kind: 'self-hosted', n: 1 },
                        ],
                    });
                }
                if (u.pathname === '/api/record-actors' && u.searchParams.get('ref') === '${sid}') {
                    return json({ people: ['local', 'lnk-sim:hub-u1', 'lnk-iso:hub-u2'] });
                }
                return realFetch(input, init);
            };
            const { state } = await import(root + 'state.js');
            window.__bylineOldSession = state.currentSession;
            state.currentSession = { session_id: '${sid}', server: 'local' };
            await (await import(root + 'people.js')).loadPeople(true, 'local');
            const { renderTranscript } = await import(root + 'chat_messages.js');
            const box = document.createElement('div');
            box.id = 'byline-28904-box';
            box.className = 'chat-messages chat-prose';
            box.style.cssText = 'position:fixed;inset:0;overflow:auto;background:var(--bg-primary);z-index:99999;padding:12px;box-sizing:border-box';
            document.body.appendChild(box);
            const now = new Date();
            now.setHours(18, 25, 0, 0);
            const ts = now.toISOString();
            renderTranscript([
                { type: 'user', content: 'Hi.', timestamp: ts, person: 'lnk-sim:hub-u1' },
                { type: 'user', content: 'Check.', timestamp: ts, person: 'lnk-iso:hub-u2' },
                { type: 'user', content: 'Owner follow-up on the north page.', timestamp: ts, person: 'local' },
            ], box, 'agy');
            return true;
        })()`);

        await waitFor(`document.querySelectorAll('#byline-28904-box .chat-person-label .by').length === 3`, 'all three human bubbles painted with person bylines', 8000);

        for (const [width, height, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await ev(framesJs(2));
            const rows = await ev(`(() => {
                const box = document.getElementById('byline-28904-box');
                return [...box.querySelectorAll('.chat-person-label')].filter(l => l.querySelector('.via')).map(label => {
                    const by = label.querySelector('.by');
                    const via = label.querySelector('.via');
                    const time = label.querySelector('.message-time');
                    const br = by.getBoundingClientRect(), vr = via.getBoundingClientRect(), tr = time.getBoundingClientRect();
                    return {
                        text: label.textContent,
                        byGap: Math.round((tr.left - br.right) * 10) / 10,
                        viaGap: Math.round((tr.left - vr.right) * 10) / 10,
                        overflow: box.scrollWidth - box.clientWidth,
                        timeText: time.textContent,
                        viaText: via.textContent,
                    };
                });
            })()`);
            assert.equal(rows.length, 2, `${width}px: both Hub bylines present: ` + JSON.stringify(rows));
            for (const m of rows) {
                assert.ok(m.viaText === 'Sim Hub' || m.viaText === 'Isolated Hub', `${width}px: via label present: ` + JSON.stringify(m));
                assert.ok(m.byGap >= 6 && m.viaGap >= 6, `${width}px: Hub label must have >= 6px visual gap from timestamp (not touching): ` + JSON.stringify(m));
                assert.ok(m.text.includes(`${m.viaText} ${m.timeText}`), `${width}px: textContent separates Hub label from timestamp: ` + JSON.stringify(m));
                assert.ok(m.overflow <= 1, `${width}px: no horizontal overflow: ` + JSON.stringify(m));
                console.log(`   ✓ ${width}px Hub byline (${m.viaText}) gap=${m.viaGap}px (text=${JSON.stringify(m.text)})`);
            }
        }

        console.log('   ✓ AGY mid-turn prose and markdown summaries stay outside .work-group');
        console.log('   ✓ agy 1.6.3 read_file/edit_file/write_file cards render icons and previews');
        console.log('\nPASS agy_chat_prose_and_byline_browser');
    } finally {
        await ev(`(async () => { if (window.__bylineOrigFetch) { window.fetch = window.__bylineOrigFetch; delete window.__bylineOrigFetch; } if ('__bylineOldSession' in window) { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); state.currentSession = window.__bylineOldSession; delete window.__bylineOldSession; } document.getElementById('byline-28904-box')?.remove(); document.getElementById('agy-28904-box')?.remove(); return true; })()`).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
