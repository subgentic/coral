// Task #22861 (the Operator, preview5): a Needs you file row showed a lone "·" on a third line. The shared row moves a context line's goal and task numbers up beside the name
// (task #22746); a view that hands those links in its own wrapper (Needs you, Goals: { node }) left the separator between the emptied wrappers behind. A line keeps a separator only between
// two parts it still draws, and a line with nothing left is not drawn. Every context shape a view uses, desktop and phone rows, at 1280 and 390. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const r = await ev(`(async () => {
                const S = window.__coralStatic || '/static/', R = await import(S + 'inbox_row.js'), { numbered } = await import(S + 'goal_task_words.js');
                const link = (kind, id) => { const a = document.createElement('a'); a.href = '#'; return numbered(a, kind, id, kind + ' title'); };
                const strong = t => { const b = document.createElement('strong'); b.textContent = t; return b; };
                const q = document.createElement('span'); q.className = 'nl-file-question'; q.textContent = 'Read the file first';
                const shapes = {
                    file: [{ quote: 'Do you approve the article choice?' }, { node: link('goal', 347) }, { node: link('task', 22861) }], // Needs you's file row: the Operator's shot
                    question: [{ node: strong('Developer') }, { node: link('goal', 347) }, { node: link('task', 22861) }], // a question: the asker stays, alone on its line
                    linked: [{ node: q }, { node: link('task', 22861) }, 'New comments'], // a linked question, a task, a note
                    plain: [{ goal: { id: 347, title: 'g' } }, { task: { id: 22861, title: 't' } }], // a view that hands segments, not nodes
                    refsOnly: [{ node: link('goal', 347) }, { node: link('task', 22861) }],
                };
                const out = {};
                for (const [name, context] of Object.entries(shapes)) for (const phone of [false, true]) {
                    const { row } = R.rowOf({ kind: 'file', key: name, title: name + '.md', context, team: { text: 'coral-go-team' }, time: { at: new Date().toISOString() } }, { phone });
                    const main = row.querySelector('.ir-main');
                    out[name + (phone ? '/phone' : '')] = { refs: row.querySelectorAll('.ir-refs .ir-numbered').length,
                        lines: [...main.children].filter(n => !n.classList.contains('ir-title')).map(n => n.textContent.trim()),
                        empty: [...main.querySelectorAll('[data-ir-own]')].filter(n => !n.textContent.trim() && !n.querySelector('img,svg,input,button,a')).length };
                }
                return out;
            })()`);
            const at = w + ' px ';
            const bad = Object.entries(r).filter(([, v]) => v.lines.some(t => !t.replace(/[\s·]/g, '')) || v.lines.some(t => /^·|·$/.test(t)) || v.empty);
            assert.deepEqual(bad, [], at + 'no line holds only a separator, starts or ends with one, or keeps an emptied wrapper: ' + JSON.stringify(bad));
            for (const k of Object.keys(r)) assert.equal(r[k].refs, k.startsWith('linked') ? 1 : 2, at + k + ': its numbers sit by the name: ' + JSON.stringify(r[k]));
            assert.deepEqual(r.file.lines, ['“Do you approve the article choice?”'], at + 'the file row is its name and its quoted question, no third line: ' + JSON.stringify(r.file));
            assert.deepEqual(r.question.lines, ['Developer'], at + 'the asker stays on its line, without a dot: ' + JSON.stringify(r.question));
            assert.deepEqual(r.linked.lines, ['Read the file first', 'New comments'], at + 'the question line and the note line keep their words: ' + JSON.stringify(r.linked));
            assert.deepEqual(r.refsOnly.lines, [], at + 'a context of only numbers draws no line under the name: ' + JSON.stringify(r.refsOnly));
        }
        console.log('PASS a row whose numbers move by the name keeps no lone separator at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
