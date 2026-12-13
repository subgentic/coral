// Task #24527 (the Operator 12-05: "put this text behind an info icon"): a top-level page's intro paragraphs are not printed under its header. They sit behind an (i) after the page's title, the
// Analytics page's own icon and its one modal (analytics_info.js, task #24410): a button named "About <title>", the text unchanged in the modal, Escape closes it and focus goes back to the visible More button after the resize.
// Skills, Automations, Queue, Docs and Agents are each opened at 1280 and 390, light and dark; Queue's Spread view (its caption under the title) with a stand-in spread report. Isolated runner server, no agent launched.
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');
const SKILLS_TEXT = ['Skills are reusable instructions that help an agent do a particular job, such as reviewing code or writing release notes. A skill an agent publishes waits here until you approve it; one you import is approved at once.',
    'Ask an agent to write a skill for a task you repeat, or download one from a source you trust. Import its .zip or SKILL.md file here, read it, then choose Use in a team.'];
const PAGES = [['skills', 'Skills'], ['automations', 'Automations'], ['queue', 'Queues'], ['docs', 'Docs'], ['agents', 'Agents']];
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const failures = [], check = (ok, label, data) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${data ? ' ' + JSON.stringify(data) : ''}`); if (!ok) failures.push(label); };
    const shot = async name => { if (!process.env.CORAL_SCREENSHOT_DIR) return; fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // The page's own header, and the paragraphs printed just under it (above its list): what the page says before its content.
    const look = () => ev(`(() => { const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        const head = [...document.querySelectorAll('.page-header')].find(shown); if (!head) return { head: null };
        const hb = head.getBoundingClientRect(), view = head.parentElement;
        const intro = [...view.querySelectorAll('p')].filter(p => shown(p) && !p.closest('.sr-only,table,li,dialog,.modal,.dt-row,.page-header,[role=alert],.chat-bubble') && p.getBoundingClientRect().top >= hb.bottom - 2 && p.getBoundingClientRect().top < hb.bottom + 200 && p.textContent.trim().length > 30).map(p => ({ cls: p.className, text: p.textContent.trim().slice(0, 160) }));
        const seen = b => { const r = b.getBoundingClientRect(); return r.width >= 16 && r.height >= 16 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.ainfo-btn') === b; }; // on screen and on top, not clipped to a screen reader's 1 px
        const info = [...head.querySelectorAll('.ainfo-btn')].filter(seen).map(b => b.getAttribute('aria-label'));
        return { head: head.querySelector('h1,h2')?.textContent.trim() || head.textContent.trim().slice(0, 60), intro, info, moreAbout: !!document.getElementById('phone-library-more')?.getClientRects().length && [...document.querySelectorAll('#phone-library-more-menu button')].some(b=>b.textContent==='About Skills') }; })()`);
    try {
        await Page.enable(); await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
        for (const [width, height] of [[1280, 800], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            for (const [tab, name] of PAGES) {
                await ev(`document.querySelectorAll('dialog[open]').forEach(d => d.close()); window.switchNavTab(${JSON.stringify(tab)}); true`);
                await waitFor(`[...document.querySelectorAll('.page-header')].some(h => h.getClientRects().length)`, `${name}: its header`, 15000).catch(() => {});
                await ev(framesJs(6));
                const m = await look(), tag = `${name} ${width}`;
                console.log(`[INFO] ${tag} ${JSON.stringify(m)}`);
                if (m.head) check(m.intro.length === 0, `${tag}: no intro paragraph under the header`, m);
                if (tab === 'skills') check(width < 640 ? m.moreAbout : m.info.includes('About Skills'), `${tag}: About Skills is in More on a phone and beside the title on desktop`, m);
                for (const theme of ['light', 'dark']) { await require('./helpers/theme').swapTheme(ev, theme); await shot(`page-intro-${tab}-${width}-${theme}`); }
            }
        }
        // The Skills text, unchanged, behind the icon: one modal, Escape closes it, focus goes back.
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await ev(`window.switchNavTab('skills'); true`); await ev(framesJs(4));
        await ev(`(() => { const b = document.querySelector('#skills-view .page-header .ainfo-btn'); if (b) { b.focus(); b.click(); } return true; })()`); await ev(framesJs(4)); // the dialog takes focus a frame after it opens
        const opened = await ev(`(() => { const m = document.querySelector('.ainfo-modal'); return m && { role: m.querySelector('[role=dialog]')?.getAttribute('role') || m.getAttribute('role'), title: m.querySelector('h3')?.textContent, body: [...m.querySelectorAll('.ainfo-body p')].map(p => p.textContent), inside: m.contains(document.activeElement) }; })()`);
        check(!!opened && opened.title === 'Skills' && JSON.stringify(opened.body) === JSON.stringify(SKILLS_TEXT), 'the modal holds the Skills text, unchanged', opened);
        check(!!opened && opened.role === 'dialog' && opened.inside, 'it is a dialog and focus is in it', opened);
        for (const theme of ['light', 'dark']) { await require('./helpers/theme').swapTheme(ev, theme); await shot(`page-intro-skills-info-1280-${theme}`); }
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await ev(framesJs(4));
        for (const theme of ['light', 'dark']) { await require('./helpers/theme').swapTheme(ev, theme); await shot(`page-intro-skills-info-390-${theme}`); }
        await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await ev(framesJs(3));
        const after = await ev(`({ open: !!document.querySelector('.ainfo-modal'), focus: document.activeElement?.getAttribute('aria-label') || '' })`);
        check(!after.open && after.focus === 'More actions', 'Escape closes it and focus goes back to the visible More button after the resize', after);
        // Queues, Spread across computers (a tab of a resource's view since task #24835: the old address opens the first pool's): its caption is behind the (i) on its title, with the words Analytics has for the same panel.
        const SPREAD = { boxes: [{ box: 'epoch-go', slots: 2, held: 1, runs: 14, test_runs: 12, by_kind: { 'go test': 9 } }], boxes_used: 1, long_waits: [], fallbacks: [], setup_faults: 0, accepted_boxes: false, accepted_waits: true, accepted_falls: true, dropped: 0 };
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { const real = window.fetch.bind(window); const answers = { '/api/resource-spread': ${JSON.stringify(JSON.stringify(SPREAD))}, '/api/resources': ${JSON.stringify(JSON.stringify({ resources: [{ name: 'heavy', slots: 2, members: ['epoch-go'], holders: [], queue: [] }] }))} }; window.fetch = (u, o) => { const p = new URL(String(u && u.url || u), location.origin).pathname; return answers[p] && (!o || !o.method || o.method === 'GET') ? Promise.resolve(new Response(answers[p], { status: 200, headers: { 'Content-Type': 'application/json' } })) : real(u, o); }; })();` });
        for (const [width, height] of [[1280, 800], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/queue?view=spread' }); await Page.loadEventFired(); await coralReady(ev);
            await waitFor(`!!document.querySelector('#queue-tab-body .queue-spread')`, 'the Spread view with its report', 15000).catch(() => {});
            await ev(framesJs(4));
            const q = await ev(`(() => { const shown = e => !!e && e.getClientRects().length > 0, h = document.querySelector('#queue-tab-body .queue-spread-title');
                return { title: h?.textContent.trim(), info: [...(h?.querySelectorAll('.ainfo-btn') || [])].filter(shown).map(b => b.getAttribute('aria-label')), caption: [...document.querySelectorAll('#queue-tab-body p')].filter(shown).map(p => p.textContent).filter(t => /The last 4 hours/.test(t)), named: document.querySelector('.queue-spread')?.getAttribute('aria-labelledby') && document.getElementById(document.querySelector('.queue-spread').getAttribute('aria-labelledby'))?.textContent }; })()`);
            check(q.title === 'Spread across computers' && q.caption.length === 0 && q.info.includes('About Spread across computers') && q.named === 'Spread across computers', `Queue Spread ${width}: the caption is behind the (i) on its title, and the section is still named by the title`, q);
            for (const theme of ['light', 'dark']) { await require('./helpers/theme').swapTheme(ev, theme); await shot(`page-intro-queue-spread-${width}-${theme}`); }
        }
        const qm = await ev(`(() => { document.querySelector('#queue-tab-body .queue-spread-title .ainfo-btn')?.click(); const m = document.querySelector('.ainfo-modal'); return m && { title: m.querySelector('h3')?.textContent, body: [...m.querySelectorAll('.ainfo-body p')].map(p => p.textContent) }; })()`);
        check(!!qm && qm.title === 'Spread across computers' && JSON.stringify(qm.body) === JSON.stringify(['The last 4 hours: each computer\u2019s slots held now and its runs.']), 'Queue Spread: the modal holds the caption, unchanged', qm);
        await shot('page-intro-queue-spread-info-390-dark');
    } finally {
        await require('./helpers/theme').swapTheme(ev, 'dark').catch(() => {});
        await client.close();
    }
    if (failures.length) throw Error(failures.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
