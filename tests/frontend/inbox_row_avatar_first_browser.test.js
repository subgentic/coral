// Task #22866 (the Operator on the task #22678 before/after: "maybe put the agent icon first so it doesn't float"): on a phone the row's meta line starts with the agent's avatar, then the
// status chip, at the left edge the title starts at. Before, the strip put the chip first: a task or file row read "Queued (C)", and a focused question row hid its chip (the hover rule
// keeps its room) so the avatar floated alone, indented by an invisible chip. The shapes of every view's rows (Needs you, Waiting on an agent, Goals, Saved, Activity) through the shared
// rowOf, at rest and focused, at 390 (the strip) and 1280 (the columns: the avatar's column is before the status's). A goal head keeps mock v4's order (state pill first, the avatar by the team: the Orchestrator's ruling). CORAL_SCREENSHOT_DIR saves a shot of each width. CDP via agent_view_harness.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const shots = process.env.CORAL_SCREENSHOT_DIR;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(async () => {
                const R = await import((window.__coralStatic || '/static/') + 'inbox_row.js'), at = new Date(Date.now() - 3600e3).toISOString(), run = () => {};
                const models = [
                    { kind: 'task', key: 'task', id: 4180, title: 'Launch task 0', status: { text: 'Queued', tone: 'neutral' }, agent: { name: 'Content Writer' }, time: { at }, actions: [{ label: 'Open task', run }] }, // Goals, Waiting on an agent
                    { kind: 'question', key: 'question', depth: 1, title: 'Approve the launch date?', context: [{ agent: { name: 'Content Writer' } }], status: { text: 'Waiting', tone: 'neutral' }, agent: { name: 'Content Writer' }, time: { at }, open: { run }, actions: [{ label: 'Answer', run }, { label: 'Dismiss', run }] }, // the Operator's shot
                    { kind: 'question', key: 'unread', depth: 1, title: 'Use the short launch title?', unread: true, agent: { name: 'Content Writer' }, time: { at }, open: { run }, actions: [{ label: 'Answer', run }] }, // Needs you: New
                    { kind: 'item', key: 'file', depth: 1, file: 'doc', title: '02-blog-announcement.md', version: 'version 2', context: [{ quote: 'Ready to publish the v3.0 launch post?' }], status: { text: 'To review', tone: 'blue' }, agent: { name: 'Content Writer' }, time: { at }, open: { run }, actions: [{ label: 'Open', run }] },
                    { kind: 'item', key: 'saved', file: 'doc', title: 'Cold start numbers', star: { on: true }, agent: { name: 'Frontend Dev' }, team: { text: 'coral-go-team' }, time: { at }, open: { run }, actions: [{ label: 'Open', run }] }, // Saved
                    { kind: 'goal', key: 'goal', id: 347, title: 'Launch v3.0', status: { text: 'Active', tone: 'blue' }, team: { text: 'harbor-web' }, agent: { name: 'Orchestrator' }, time: { at } }, // a goal head: mock v4's [Active] team (O) time, kept (the Orchestrator on task #22866)
                    { kind: 'item', key: 'activity', file: 'doc', title: 'release-notes.md', status: { text: 'Saved a new version of', tone: 'neutral' }, agent: { name: 'UI/UX' }, team: { text: 'coral-go-team' }, time: { at }, open: { run } }, // Activity
                ];
                const box = document.createElement('div'); box.id = 'avatar-first-box'; box.style.cssText = 'position:fixed;inset:0;z-index:99999;overflow:auto;padding:16px;background:var(--bg-primary)';
                const list = R.rowList({ label: 'Rows', star: true }); for (const m of models) list.append(R.rowOf(m).row);
                box.append(list); document.body.append(box); return true;
            })()`);
            await ev(framesJs(3));
            const measure = key => ev(`(() => { const row = document.querySelector('#avatar-first-box .ir-row[data-row-key="${key}"]'), box = e => e.getBoundingClientRect();
                const shown = e => { const s = getComputedStyle(e); return e.getClientRects().length && s.display !== 'none' && s.visibility !== 'hidden' && box(e).width > 0; };
                const dot = row.querySelector('.ir-side > .ir-agent .ir-agent-dot'), name = row.querySelector('.ir-title .ir-name'), chips = [...row.querySelectorAll('.ir-side > .ir-status > .chip')];
                const strip = [...row.querySelectorAll('.ir-side > *')].filter(e => shown(e) && !e.matches('.ir-actions, .ir-fold')).flatMap(e => e.matches('.ir-agent') ? [dot] : [e]);
                const d = box(dot), first = Math.min(...strip.map(e => Math.round(box(e).left)));
                return { dot: Math.round(d.left), dotRight: Math.round(d.right), dotTop: Math.round(d.top), name: Math.round(box(name).left), first, chips: chips.map(c => ({ left: Math.round(box(c).left), top: Math.round(box(c).top), shown: !!shown(c) })), focused: row.matches(':focus-within') }; })()`);
            const at = `${w}: `;
            for (const key of ['task', 'question', 'unread', 'file', 'saved', 'activity']) for (const focus of [false, true]) {
                if (focus) await ev(`document.querySelector('#avatar-first-box .ir-row[data-row-key="${key}"]').focus(); true`); else await ev(`document.activeElement?.blur?.(); true`);
                await ev(framesJs(2));
                const r = await measure(key), tag = `${at}${key}${focus ? ' (focused)' : ''}: `;
                if (focus) assert.ok(r.focused, tag + 'the row has the focus');
                if (mobile) {
                    assert.equal(r.first, r.dot, tag + `the meta line starts with the avatar, nothing before it: ${JSON.stringify(r)}`);
                    assert.ok(Math.abs(r.dot - r.name) <= 2, tag + `the avatar sits at the title's left edge, not floating in: ${JSON.stringify(r)}`);
                    for (const c of r.chips.filter(c => Math.abs(c.top - r.dotTop) < 12)) assert.ok(c.left > r.dotRight, tag + `the chip comes after the avatar: ${JSON.stringify(r)}`);
                } else for (const c of r.chips.filter(c => c.shown)) assert.ok(c.left > r.dotRight, tag + `the avatar's column is before the status's: ${JSON.stringify(r)}`);
            }
            await ev(`document.activeElement?.blur?.(); true`); await ev(framesJs(2));
            const g = await measure('goal');
            if (mobile) { assert.ok(g.chips.length && g.chips[0].left === g.first && g.dot > g.chips[0].left, `${at}a goal head keeps mock v4's order, the state pill first and the avatar by the team: ${JSON.stringify(g)}`); }
            if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/avatar-first-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        }
        console.log('PASS the meta line starts with the avatar, then the chip, on every row shape at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
