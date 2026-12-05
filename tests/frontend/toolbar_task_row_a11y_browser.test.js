// The accessibility pass on the shared toolbar and the shared task row (task 7772): every pill group is named and each pill says whether it is chosen (aria-pressed), the compact select is named, a pill that
// is chosen is drawn differently from the others in forced colors too (Windows High Contrast drops the fill that marks it), a More menu opens on Enter with the keyboard on its first item, ArrowDown moves,
// Escape closes it and gives the keyboard back to its button, and on a phone a task keeps a 44 px open target in a Normal row named for the task. Real isolated dev server (helpers/team_page.js).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab, scenarios } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const TEAM = `qa-tbr-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev); const Input = client.Input; const S = scenarios();
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const key = async (k, code, vk) => { const text = k === 'Enter' ? '\r' : undefined; await Input.dispatchKeyEvent({ type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, text }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
    const open = async (w, h, mobile) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
        await seed(ev, TEAM); if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
        await openTeam(ev, waitFor, TEAM).catch(() => {});
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await open(1280, 800, false);
        // Task #24554: the pills and the compact select are one State menu: its button says the filter's name and value and opens a menu named the same, each choice a menuitemcheckbox, one checked.
        await S.run('the filter menu is named, each choice says whether it is checked, one is', async () => {
            for (const [tab, name] of [['Goals', 'Show goals that are'], ['Tasks', 'Show tasks that are'], ['Agents', 'Show agents that are']]) {
                await goTab(ev, settle, tab); await settle(500);
                const g = await ev(`(() => { const w = [...document.querySelectorAll('[role=tabpanel]:not([hidden]) .team-tb-filter')].find(x => x.getClientRects().length); if (!w) return null; const b = w.querySelector('.filter-menu-btn'), m = w.querySelector('[role=menu]');
                    return { label: b.getAttribute('aria-label'), popup: b.getAttribute('aria-haspopup'), menu: m && m.getAttribute('aria-label'), checked: [...w.querySelectorAll('[role=menuitemcheckbox]')].map(i => i.getAttribute('aria-checked')) }; })()`);
                assert.ok(g && g.label.startsWith(name + ': ') && g.popup === 'menu' && g.menu === name && g.checked.length >= 3 && g.checked.every(v => v === 'true' || v === 'false') && g.checked.filter(v => v === 'true').length === 1, `${tab}: ` + JSON.stringify(g));
            }
        });
        await S.run('in forced colors the chosen filter choice and the open tab are drawn differently from the others, on Goals, Tasks and Agents', async () => {
            await Emulation.setDeviceMetricsOverride({ width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
            await Emulation.setEmulatedMedia({ features: [{ name: 'forced-colors', value: 'active' }] }); await settle(300);
            for (const tab of ['Goals', 'Tasks', 'Agents']) {
                await goTab(ev, settle, tab); await settle(500);
                // the State menu open (task #24554): the checked choice has a mark the others have not (a tick, a weight or a colour that forced colors keep), not only its aria-checked
                await ev(`(() => { const b = [...document.querySelectorAll('[role=tabpanel]:not([hidden]) .team-tb-filter .filter-menu-btn')].find(x => x.getClientRects().length); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`); await settle(300);
                const p = await ev(`(() => { const items = [...document.querySelectorAll('[role=tabpanel]:not([hidden]) .team-tb-filter [role=menuitemcheckbox]')].filter(b => b.getClientRects().length); const parkAt = [...items].reverse().find(b => b.getAttribute('aria-checked') === 'false'); parkAt?.focus(); /* the keyboard's ring is not the mark: it sits on the first item when the menu opens, whichever is checked; park it on an unchecked one and compare two items without it */ const s = b => { const c = getComputedStyle(b), before = getComputedStyle(b, '::before').content, after = getComputedStyle(b, '::after').content, label = b.querySelector('.more-item-label'), lc = label ? getComputedStyle(label) : c; return [before, after, c.color, lc.fontWeight, c.borderTopColor, c.backgroundColor, b.querySelector('.material-icons, svg') ? 'icon' : '']; };
                    const on = items.find(b => b.getAttribute('aria-checked') === 'true'), off = items.find(b => b.getAttribute('aria-checked') === 'false' && b !== parkAt); return { shown: items.length, on: on && s(on), off: off && s(off) }; })()`);
                await shot(`forced-filter-menu-${tab}`);
                await ev(`(() => { const b = [...document.querySelectorAll('[role=tabpanel]:not([hidden]) .team-tb-filter .filter-menu-btn')].find(x => x.getClientRects().length); if (b.getAttribute('aria-expanded') === 'true') b.click(); return true; })()`); await settle(200);
                assert.ok(p.shown >= 3 && p.on && p.off, `${tab}: the menu opens with its choices: ` + JSON.stringify(p));
                assert.notDeepEqual(p.on, p.off, `${tab}: the checked choice is drawn differently from the others in forced colors: ` + JSON.stringify(p));
                const tabs = await ev(`(() => { const t = [...document.querySelectorAll('.team-tab')].filter(b => b.getClientRects().length); const hl = (() => { const i = document.createElement('i'); i.style.color = 'Highlight'; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c; })(); return { hl, on: t.filter(b => b.getAttribute('aria-selected') === 'true').map(b => getComputedStyle(b).borderBottomColor), off: t.filter(b => b.getAttribute('aria-selected') !== 'true').map(b => getComputedStyle(b).borderBottomColor) }; })()`);
                assert.deepEqual(tabs.on, [tabs.hl], `${tab}: the open tab's underline is Highlight: ` + JSON.stringify(tabs)); assert.ok(tabs.off.every(c => c !== tabs.hl), 'and no other tab: ' + JSON.stringify(tabs));
            }
            // The Tasks table's State is the state's WORD in the state's colour, no pill and no dot (#11189): in forced colors the word is drawn in the system text colour, so it still reads and nothing is left as empty space
            await goTab(ev, settle, 'Tasks'); await settle(500);
            const word = await ev(`(() => { const w = [...document.querySelectorAll('[role=tabpanel]:not([hidden]) .ir-status')].find(e => e.getClientRects().length); const r = w && w.getBoundingClientRect(), cs = w && getComputedStyle(w); return w ? { text: w.textContent.trim(), w: Math.round(r.width), dot: !!w.querySelector('.goal-dot'), color: cs.color } : null; })()`);
            assert.ok(word && word.text && word.w > 0 && !word.dot, 'the Tasks status is a word, drawn, with no dot: ' + JSON.stringify(word));
            // Team Goals uses the shared ledger status chip since #22627, rather than the old status-shape SVG.
            // In forced colors every visible goal status still has its words, drawn in CanvasText; fill alone never carries the state.
            await goTab(ev, settle, 'Goals'); await settle(500);
            const marks = await ev(`(() => { const i = document.createElement('i'); i.style.color = 'CanvasText'; document.body.append(i); const ct = getComputedStyle(i).color; i.remove(); return [...document.querySelectorAll('[role=tabpanel]:not([hidden]) .team-goals-tracker .ir-row[data-ir-kind=goal] > .ir-side > .ir-status > .chip')].filter(s => s.getClientRects().length).map(s => { const r = s.getBoundingClientRect(), cs = getComputedStyle(s); return { text: s.textContent.trim(), color: cs.color, ct, w: r.width, h: r.height, visibility: cs.visibility }; }); })()`);
            assert.ok(marks.length > 0 && marks.every(m => m.text && m.w > 0 && m.h > 0 && m.visibility === 'visible' && m.color === m.ct), 'every goal status has drawn words in the system text colour: ' + JSON.stringify(marks));
            await Emulation.setEmulatedMedia({ features: [] }); await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        });
        await S.run('a More menu opens on Enter (the keyboard on its first item), ArrowDown moves, Escape closes it and returns to the button', async () => {
            await goTab(ev, settle, 'Board'); await settle(600);
            await ev(`[...document.querySelectorAll('[role=tabpanel]:not([hidden]) button')].find(b => /More board actions/.test(b.getAttribute('aria-label') || '')).focus(); true`);
            await key('Enter', 'Enter', 13); await settle(300);
            const open1 = await ev(`(() => { const a = document.activeElement; return { role: a.getAttribute('role'), name: (a.textContent || '').trim(), expanded: [...document.querySelectorAll('button[aria-haspopup=menu]')].find(b => /More board actions/.test(b.getAttribute('aria-label') || '')).getAttribute('aria-expanded') }; })()`);
            assert.deepEqual(open1, { role: 'menuitem', name: 'Expand all', expanded: 'true' }, JSON.stringify(open1));
            await key('ArrowDown', 'ArrowDown', 40); await settle(150); assert.equal(await ev(`document.activeElement.textContent.trim()`), 'Collapse all');
            await key('Escape', 'Escape', 27); await settle(300);
            assert.deepEqual(await ev(`({ name: document.activeElement.getAttribute('aria-label'), open: [...document.querySelectorAll('[role=menu]')].some(e => e.getClientRects().length) })`), { name: 'More board actions', open: false });
        });
        await open(390, 844, true);
        await S.run('390 px: a task in the Tasks tab is a Normal row named for the task', async () => {
            await goTab(ev, settle, 'Tasks'); await settle(800);
            const rows = await ev(`[...document.querySelectorAll('[role=tabpanel]:not([hidden]) .ir-row[data-task-id]')].map(r => { const q = r.getBoundingClientRect(), n = r.querySelector('.ir-mode-title') || r.querySelector('.ir-name'); return { title: n && n.textContent, name: r.getAttribute('aria-label'), h: Math.round(q.height), w: Math.round(q.width) }; })`); // the row is the touch target (a tap on it opens the task) and is the one named stop
            assert.ok(rows.length >= 3, 'the list has rows: ' + JSON.stringify(rows));
            for (const r of rows) assert.ok(r.h >= 72 && r.name && r.title && r.name.includes(r.title.replace(/^#\d+/, '')), JSON.stringify(r));
            await shot('tasks-phone');
        });
    } finally { await Emulation.setEmulatedMedia({ features: [] }).catch(() => {}); await removeBoards(ev, [TEAM]); await client.close(); }
    S.finish();
})().catch(e => { console.error(e); process.exitCode = 1; });
