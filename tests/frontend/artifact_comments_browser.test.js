const { draftReviewStub } = require('./helpers/draft_review_stub');
// Comments in the artifact viewer (#5182, phase 1), against a stubbed comments API that answers the way the server's one policy does (the routes are #5176's; the real server is run with them
// in the stack's own suites). Desktop and a 390 px phone: the panel lists threads with their quote, author, time, lines and state; the highlights are drawn for quotes that are found and an
// orphaned one says "text changed"; a selection shows a Comment button, the composer shows the quote and posts it with its context; reply, edit your own, resolve and reopen, delete your own (after a
// confirmation), nobody sees Delete on a comment of someone else; Open | Resolved | All; clicking a highlight or a card makes the other current; a read-only viewer (a Coral Hub view tier) gets the reason and
// no controls; a locked artifact is read only with a banner and the owner's Unlock; comments show as text, never markup; with no comments routes the viewer is as it was. The phone has a "Comments (N)"
// button and a bottom sheet with 44 px actions, nothing scrolls sideways. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { setTheme, installAudit, auditRegion } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const { coralReady, waitStable } = require('./helpers/wait');
const HEX = 'd'.repeat(64);
const MD = ['# Migration plan', '', '## Steps', '', '1. Add the new columns behind a flag and backfill in batches of 500 rows.', '2. Switch reads to the new columns.', '', '## Risks', '', 'The backfill takes a write lock on large databases, so it must run off-peak.', '', 'Add a flag. Then wait. Add a flag again at the end.'].join('\n');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const STUB = `(() => {
        const real = window.fetch; window.__calls = []; window.__cs = [
            { id: 1, parent_id: null, anchor: { quote: 'backfill in batches of 500 rows.', prefix: 'columns behind a flag and', suffix: '2. Switch', start_line: 5, end_line: 5 }, body: 'Batches of 500 is too small. Try 5,000.', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: new Date(Date.now() - 120000).toISOString() },
            { id: 2, parent_id: 1, anchor: null, body: 'Agreed. Last run took 9 s per 5,000.', author: { kind: 'hub', issuer: 'coral-hub', subject: 'hub-user-3f2a' }, created_at: new Date(Date.now() - 60000).toISOString() },
            { id: 3, parent_id: null, anchor: { quote: 'takes a write lock on large databases', prefix: 'The backfill', suffix: ', so it must run' }, body: 'Define off-peak: 02:00 to 05:00 UTC?', author: { kind: 'hub', issuer: 'coral-hub', subject: 'hub-user-3f2a' }, created_at: new Date(Date.now() - 3600000).toISOString() },
            { id: 4, parent_id: null, anchor: { quote: 'Run the backfill nightly until it is done.' }, body: 'This step was reworded.', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: new Date(Date.now() - 259200000).toISOString() },
            { id: 5, parent_id: null, anchor: { quote: 'Switch reads to the new columns.' }, body: 'Fine.', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: new Date(Date.now() - 86400000).toISOString(), resolved_at: new Date().toISOString(), resolved_by: { issuer: 'local', subject: 'Operator' } },
        ]; window.__next = 6; window.__role = 'owner'; window.__locked = false; window.__missing = false;
        const json = (o, status) => Promise.resolve(new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o) => {
            const url = String(u), method = (o && o.method) || 'GET';
            if (url.includes('/api/artifacts/${HEX}/comments')) {
                window.__calls.push({ method, url, body: o && o.body ? JSON.parse(o.body) : null });
                if (window.__missing) return json({ error: 'not found' }, 404);
                if (window.__refused) return json({ code: 'owner_only', error: 'This Hub is not approved to read comments on this computer.' }, 403);
                const me = window.__role, mine = c => (me === 'owner' && c.author.kind === 'owner'), sub = url.split('/comments')[1].split('?')[0];
                const can = c => ({ reply: me === 'owner' && !window.__locked && c.parent_id == null, edit: mine(c) && !window.__locked, delete: mine(c), resolve: me === 'owner' && !window.__locked && c.parent_id == null });
                if (method === 'GET') return json({ comments: window.__cs.filter(c => !c.deleted_at || window.__cs.some(r => r.parent_id === c.id && !r.deleted_at)).map(c => ({ ...c, deleted: !!c.deleted_at, body: c.deleted_at ? '' : c.body, mine: mine(c), can: can(c) })), locked: window.__locked, you: { kind: me === 'owner' ? 'owner' : 'hub', name: me === 'owner' ? 'Operator' : 'hub-user-3f2a', can_comment: me === 'owner' && !window.__locked, reason: me === 'owner' ? '' : 'Your Coral Hub access is view only.', can_lock: me === 'owner' }, limits: { body: 8192, quote: 2048, comments: 500 } });
                if (me !== 'owner' && sub !== '') return json({ error: 'Your Coral Hub access is view only.' }, 403);
                if (method === 'POST' && sub === '') { const b = JSON.parse(o.body); const c = { id: window.__next++, parent_id: b.parent_id == null ? null : b.parent_id, anchor: b.anchor, body: b.body, author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: new Date().toISOString() }; window.__cs.push(c); return json({ ...c, can: can(c) }, 201); }
                const m = /^\\/(\\d+)(\\/(resolve|reopen))?$/.exec(sub); const c = m && window.__cs.find(x => x.id === Number(m[1]));
                if (m && c) {
                    if (method === 'PATCH') { c.body = JSON.parse(o.body).body; c.edited_at = new Date().toISOString(); return json({ ...c, can: can(c) }); }
                    if (method === 'DELETE') { if (!mine(c)) return json({ error: 'Only the author can delete a comment.' }, 403); c.deleted_at = new Date().toISOString(); return json({ ok: true }); }
                    if (m[3] === 'resolve') { c.resolved_at = new Date().toISOString(); return json({ ...c, can: can(c) }); }
                    if (m[3] === 'reopen') { delete c.resolved_at; return json({ ...c, can: can(c) }); }
                }
                if (sub === '/lock') { window.__locked = method === 'PUT'; return json({ ok: true }); }
                return json({ error: 'nope' }, 404);
            }
            if (url.includes('/api/artifacts/${HEX}')) return Promise.resolve(new Response(${JSON.stringify(MD)}, { status: 200, headers: { 'Content-Type': 'text/markdown' } }));
            return real(u, o);
        };
        return true; })()`;
    // a box's place once it has stayed the same for 150 ms (a sheet that slides in): waits for the movement to end instead of sleeping a fixed time. waitStable is bounded by time (5 s), so a page that runs no frames cannot hang it
    const settled = sel => waitStable(ev, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return ''; const r = e.getBoundingClientRect(); return [r.top, r.bottom, r.left, r.right].map(Math.round).join(); })()`, `${sel} to stop moving`, 150);
    const rect = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; })()`);
    const open = async (extra, opts = {}) => {
        await ev(STUB); await ev(draftReviewStub(HEX));
        if (extra) await ev(extra);
        await ev(`(async () => { const v = await import(${S} + 'artifact_viewer.js'); v.openArtifactViewer(${JSON.stringify(HEX)}, ${JSON.stringify({filename:'plan.md',...opts})}); return true; })()`);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown')`, 'the document', 8000);
    };
    const load = async (w, h, mobile, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
        await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev);
        await ev(`import(${S} + 'safe_storage.js').then(({browserLocal}) => { browserLocal.remove('coral-artifact-comments-open'); browserLocal.remove('coral-artifact-comments:text/markdown'); return true; })`); // each theme/layout starts with no remembered Comments choice
        await installAudit(ev); await setTheme(ev, theme);
    };
    const select = (text) => ev(`(() => { const body = document.querySelector('#artifact-viewer .artifact-viewer-body'); const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const i = n.nodeValue.indexOf(${JSON.stringify(text)}); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + ${JSON.stringify(text)}.length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; } } return false; })()`);
    const click = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
    const cards = () => ev(`[...document.querySelectorAll('.ac-card')].map(c => ({ id: c.dataset.id, text: c.textContent, quote: c.querySelector('.ac-quote').textContent, active: c.classList.contains('ac-active'), acts: [...c.querySelectorAll('.ac-act, .ac-replybox')].map(b => /^(Edit|Delete) comment by /.test(b.getAttribute('aria-label') || '') ? b.getAttribute('aria-label').split(' comment by ')[0] : b.textContent) }))`);
    // an action of a thread's first entry (Resolve is in its header, Edit and Delete under its text)
    const topAct = (id, label) => `[...document.querySelectorAll('.ac-card[data-id="${id}"] > .ac-entry:first-of-type .ac-act')].find(b => (/^(Edit|Delete) comment by /.test(b.getAttribute('aria-label') || '') ? b.getAttribute('aria-label').split(' comment by ')[0] : b.textContent) === ${JSON.stringify(label)})`;
    const lastCall = () => ev(`window.__calls[window.__calls.length - 1]`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        for (const theme of ['dark', 'light']) {
            await load(1280, 800, false, theme);
            // #13113: a saved per-type choice wins; #12225's closed default is
            // the first-visit case, checked separately below without a choice.
            await ev(`import(${S} + 'safe_storage.js').then(({browserLocal}) => { browserLocal.set('coral-artifact-comments:text/markdown', 'open'); return true; })`);
            await open();
            await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'remembered-open threads', 5000);
            check(`desktop, ${theme}: a remembered per-type open choice opens Comments on entry`, await ev(`document.querySelector('.ac-toggle').getAttribute('aria-expanded') === 'true' && document.querySelector('.ac-panel').getClientRects().length > 0`));
            await click('.artifact-viewer-close');
            await waitFor(`document.getElementById('artifact-viewer').hidden`, 'remembered-open viewer closes', 3000);
            await ev(`import(${S} + 'safe_storage.js').then(({browserLocal}) => { browserLocal.remove('coral-artifact-comments:text/markdown'); return true; })`);
            await open();
            await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'the threads', 5000);
            const at = `desktop, ${theme}`;
            // Without a remembered choice, three open threads start collapsed; resolved threads and replies do not count. The header toggle opens and closes the side column.
            const shut = await ev(`(() => { const t = document.querySelector('.ac-toggle'), p = document.querySelector('.ac-panel'), v = document.getElementById('artifact-viewer'); return { toggle: t && !t.hidden && t.getClientRects().length > 0, text: t && t.textContent, name: t && t.getAttribute('aria-label'), expanded: t && t.getAttribute('aria-expanded'), panelShown: p.getClientRects().length > 0, wide: v.classList.contains('ac-on'), width: Math.round(v.querySelector('.artifact-viewer-content').getBoundingClientRect().width) }; })()`);
            check(`${at}: the button names the panel it opens (aria-controls)`, await ev(`(() => { const t = document.querySelector('.ac-toggle'), id = t.getAttribute('aria-controls'); return !!id && document.getElementById(id) === document.querySelector('.ac-panel'); })()`));
            check(`${at}: first visit with no saved choice: closed by default with 3 open threads (#12225): a "Comments (3)" button (aria-expanded false), no panel, the dialog already has the width it has with the column (it does not widen under the pointer, #15119)`, shut.toggle && shut.text === 'Comments (3)' && shut.name === 'Comments (3)' && shut.expanded === 'false' && !shut.panelShown && shut.wide, JSON.stringify(shut));
            await click('.ac-toggle'); await waitFor(`document.querySelector('.ac-panel').getClientRects().length > 0`, 'the panel opening first', 3000); // the rest of the scene starts from the panel open
            await click('.ac-toggle');
            await shot(`comments-desktop-closed-${theme}`);
            await click('.ac-toggle');
            await waitFor(`document.querySelector('.ac-panel').getClientRects().length > 0`, 'the panel opening', 3000);
            await shot(`comments-desktop-open-${theme}`);
            check(`${at}: the button opens it (aria-expanded true, the count stays), the viewer widens for the column`, (await ev(`(() => { const t = document.querySelector('.ac-toggle'); return t.getAttribute('aria-expanded') === 'true' && t.textContent === 'Comments (3)' && document.getElementById('artifact-viewer').classList.contains('ac-on'); })()`)));
            // Remembered per viewer: the person closes the viewer and opens it again, the panel is as it was left; closed again, it stays closed.
            await ev(`document.getElementById('artifact-viewer').querySelector('.artifact-viewer-close, [data-action="close"], .modal-close, button[aria-label^="Close"]')?.click(); true`);
            await waitFor(`document.getElementById('artifact-viewer').hidden`, 'the viewer closing', 3000);
            await open();
            await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'the threads again', 5000);
            check(`${at}: reopened, the panel is open as the person left it (remembered)`, await ev(`document.querySelector('.ac-panel').getClientRects().length > 0 && document.querySelector('.ac-toggle').getAttribute('aria-expanded') === 'true'`));
            await click('.ac-toggle');
            check(`${at}: closed with the button, the panel goes and the width stays`, await ev(`document.querySelector('.ac-panel').getClientRects().length === 0 && document.getElementById('artifact-viewer').classList.contains('ac-on') && document.querySelector('.ac-toggle').getAttribute('aria-expanded') === 'false'`));
            // a selection offers Comment, and using it opens the panel at the new comment
            await select('Run the backfill'.slice(0, 6) === 'Run th' ? 'backfill' : 'backfill');
            await waitFor(`!document.querySelector('.ac-selbtn').hidden`, 'the Comment button by a selection', 3000);
            await click('.ac-selbtn');
            await waitFor(`document.querySelector('.ac-panel').getClientRects().length > 0 && !!document.querySelector('.ac-composer')`, 'the panel opened to the new comment', 3000);
            check(`${at}: select-to-comment opens the panel with the composer`, await ev(`document.querySelector('.ac-toggle').getAttribute('aria-expanded') === 'true'`));
            await click('.ac-cancel');
            await click('.ac-toggle');
            // a click on a highlighted passage opens the panel at that thread
            await ev(`(() => { const body = document.querySelector('#artifact-viewer .artifact-viewer-body'); const r = [...CSS.highlights.get('ac-comment')][0]; const b = r.getBoundingClientRect(); window.__hx = [Math.round(b.left + 4), Math.round(b.top + b.height / 2)]; return true; })()`);
            const hx = await ev('window.__hx');
            await ev(`document.elementFromPoint(${hx[0]}, ${hx[1]}).dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${hx[0]}, clientY: ${hx[1]} })); true`);
            await waitFor(`document.querySelector('.ac-panel').getClientRects().length > 0`, 'the panel opening at a highlight', 3000);
            check(`${at}: a click on a commented passage opens the panel at its thread`, await ev(`!!document.querySelector('.ac-card.ac-active') && document.querySelector('.ac-toggle').getAttribute('aria-expanded') === 'true'`));
            const panel = await rect('.ac-panel');
            check(`${at}: the panel sits at the right of the document (${panel.w} px wide)`, panel && panel.w >= 300 && panel.r <= 1280);
            let cs = await cards();
            check(`${at}: Open lists the 3 open threads (the resolved one waits) with the count, quote, author and the reply under its thread`, cs.length === 3 && cs.map(c => c.id).join() === '1,3,4' && /Operator/.test(cs[0].text) && /Agreed\./.test(cs[0].text) && /hub-user-3f2a/.test(cs[0].text) && /Coral Hub/.test(cs[1].text) && /line 5/.test(cs[0].text), JSON.stringify(cs.map(c => c.id)));
            check(`${at}: a quote that is not in the text any more says "text changed" and keeps its words`, /text changed/.test(cs[2].text) && /Run the backfill nightly/.test(cs[2].quote));
            const hl = await ev(`(() => { const h = CSS.highlights.get('ac-comment'); return h ? h.size : 0; })()`);
            check(`${at}: the quotes that are found are highlighted in the document (${hl})`, hl === 2);
            check(`${at}: the actions are the viewer's: your own thread has Resolve, Edit, Delete and the reply box; the Coral Hub one has Resolve and the reply box only`, ['Resolve', 'Edit', 'Delete', 'Reply…'].every(a => cs[0].acts.includes(a)) && cs[1].acts.join() === 'Resolve,Reply…', JSON.stringify(cs.map(c => c.acts)));
            check(`${at}: no Delete on someone else's comment (the reply of hub-user-3f2a, the card of hub-user-3f2a)`, !cs[1].acts.includes('Delete') && !(await ev(`!!document.querySelector('.ac-reply .ac-act[class*=x]')`)) && !/Delete/.test(await ev(`document.querySelector('.ac-reply').textContent`)));
            // current: card -> highlight, highlight -> card
            await click('.ac-card[data-id="3"]');
            check(`${at}: a card made current marks its highlight (ac-active) and itself`, (await cards()).find(c => c.id === '3').active && (await ev(`!!CSS.highlights.get('ac-active')`)));
            // filter
            check(`${at}: the resolved thread is behind a "Show resolved (1)" toggle, pressed = false`, (await ev(`(() => { const b = document.querySelector('.ac-showresolved'); return b && b.textContent + '|' + b.getAttribute('aria-pressed'); })()`)) === 'Show resolved (1)|false');
            await click('.ac-showresolved'); cs = await cards();
            check(`${at}: Show resolved adds the resolved thread (its state and Reopen), after the open ones`, cs.length === 4 && cs[3].id === '5' && /resolved/.test(cs[3].text) && cs[3].acts.includes('Reopen') && (await ev(`document.querySelector('.ac-showresolved').textContent`)) === 'Hide resolved', JSON.stringify(cs.map(c => c.id)));
            await shot(`comments-desktop-resolved-${theme}`);
            await click('.ac-showresolved'); check(`${at}: and Hide resolved puts it away again`, (await cards()).length === 3);

            await shot(`comments-desktop-${theme}`);
            // the card, as Docs and Paper draw it
            const look = await ev(`(() => { const c = document.querySelector('.ac-card[data-id="1"]'); const es = [...c.querySelectorAll(':scope > .ac-entry')]; const top = es[0];
                return { entries: es.length, avatars: es.map(e => (e.querySelector('.ac-avatar') || {}).textContent), avatarHidden: es.every(e => e.querySelector('.ac-avatar').getAttribute('aria-hidden') === 'true'),
                    metaOrder: [...top.querySelectorAll('.ac-meta > span')].slice(0, 4).map(x => x.className.replace('ac-', '')).join(), time: top.querySelector('.ac-time').textContent, line: top.matches('.ac-entry:has(+ .ac-entry)') && getComputedStyle(top, '::after').width,
                    resolveIn: !!top.querySelector('.ac-headrow > .ac-resolve'), replyLast: c.lastElementChild.classList.contains('ac-replybox'), group: c.getAttribute('role'), label: c.getAttribute('aria-label'),
                    quoteFirst: c.firstElementChild.classList.contains('ac-quote') }; })()`);
            check(`${at}: a thread is one card: the quote, an entry per comment with an initials avatar, the name, a dot and the time in words, Resolve at the top right, the reply box last; the card is a labelled group`,
                look.entries === 2 && look.avatars.join() === 'O,HU' && look.avatarHidden && /^author,kind,dot,time$/.test(look.metaOrder) && /minutes? ago$/.test(look.time) && look.resolveIn && look.replyLast && look.quoteFirst && look.group === 'group' && /Comment by Operator/.test(look.label), JSON.stringify(look));
            check(`${at}: a thin line joins the avatars down a thread (2 px, on every entry but the last)`, look.line === '2px', JSON.stringify(look.line));
            // the card and its highlight light each other while the pointer is on either
            // the event and what it did are read in ONE evaluation: a redraw of the panel from a request still in flight (it makes the cards again, without the class) cannot fall between them
            check(`${at}: the pointer on a card lights it and its text (ac-hover)`, await ev(`(() => { const c = document.querySelector('.ac-card[data-id="1"]'); c.dispatchEvent(new PointerEvent('pointerenter')); return c.classList.contains('ac-hover') && !!CSS.highlights.get('ac-hover'); })()`));
            check(`${at}: and leaving puts both out`, await ev(`(() => { document.querySelector('.ac-card[data-id="1"]').dispatchEvent(new PointerEvent('pointerleave')); return !document.querySelector('.ac-card.ac-hover') && !CSS.highlights.get('ac-hover'); })()`));
            // Edit and Delete show on hover, on a current card and on focus (they are real buttons: the keyboard reaches them and focus shows them)
            await ev(`(() => { const a = document.querySelector('.ac-card[data-id="4"]'); a.classList.remove('ac-active'); return true; })()`);
            const vis = await ev(`(() => { const a = document.querySelector('.ac-card[data-id="4"] .ac-actions'); return getComputedStyle(a).opacity; })()`);
            check(`${at}: Edit and Delete of a card that is not current, hovered or focused are out of sight (opacity ${vis}) but in the page`, vis === '0' && (await ev(`!!document.querySelector('.ac-card[data-id="4"] .ac-actions .ac-act')`)));
            const gap0 = await ev(`document.querySelector('.ac-card[data-id="4"] .ac-actions').getBoundingClientRect().height`);
            check(`${at}: and at rest they keep their room under the comment, so nothing moves when the pointer arrives (${gap0} px, #15030)`, gap0 > 0);
            await ev(`document.querySelector('.ac-card[data-id="4"] .ac-actions .ac-act').focus(); true`);
            check(`${at}: and focus on one shows them`, (await ev(`getComputedStyle(document.querySelector('.ac-card[data-id="4"] .ac-actions')).opacity`)) === '1' && (await ev(`document.querySelector('.ac-card[data-id="4"] .ac-actions').getBoundingClientRect().height`)) >= 20);
            // a selection -> Comment button -> composer -> post
            check(`${at}: the text is selected`, await select('write lock on large databases'));
            await waitFor(`!document.querySelector('.ac-selbtn').hidden`, 'the Comment button', 3000);
            await click('.ac-selbtn');
            await waitFor(`!!document.querySelector('.ac-composer .ac-input')`, 'the composer', 3000);
            check(`${at}: the composer shows the quote it will be made on`, /write lock on large databases/.test(await ev(`document.querySelector('.ac-composer .ac-quote').textContent`)));
            // #15128: a file waiting for review: the box says where Approve is (a typed reply is delivered, it never approves); a file that is not, says nothing
            check(`${at}: no Approve hint on a file that is not waiting for review`, !(await ev(`!!document.querySelector('.ac-composer .ac-hint:not([hidden])')`)));
            for (const waiting of [true, false]) {
                await click('.ac-composer .ac-cancel');
                await ev(`document.getElementById('artifact-viewer').dataset.reviewPending = ${waiting ? "'1'" : "''"}; true`);
                check(`${at}: the text is selected again (${waiting ? 'waiting' : 'not waiting'})`, await select('write lock on large databases'));
                await waitFor(`!document.querySelector('.ac-selbtn').hidden`, 'the Comment button', 3000);
                await click('.ac-selbtn');
                await waitFor(`!!document.querySelector('.ac-composer .ac-input')`, 'the composer', 3000);
                const hint = await ev(`(document.querySelector('.ac-composer .ac-hint:not([hidden])') || {}).textContent || ''`);
                check(`${at}: ${waiting ? 'a file waiting for review says only what is always true: writing here does not approve it' : 'after Approve there is no hint'}`, hint === '' && !!(await ev(`document.querySelector('.ac-draft-save-hint')`)), hint);
                const described = await ev(`(() => { const t = document.querySelector('.ac-composer .ac-input'), h = document.querySelector('.ac-composer .ac-hint'); return { by: t.getAttribute('aria-describedby'), id: h && h.id }; })()`);
                check(`${at}: the box is described by the hint only while it shows (${waiting ? 'waiting' : 'not waiting'})`, !/ac-hint-/.test(described.by || ''), // the send hint (Ctrl+Enter) always describes the box too (#15231)
                        JSON.stringify(described));
            }
            await ev(`(() => { const t = document.querySelector('.ac-composer .ac-input'); t.value = 'Is the lock per table or per database?'; t.dispatchEvent(new Event('input')); document.querySelector('.ac-composer').requestSubmit(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.ac-draft-card')].some(c => /per table or per database/.test(c.textContent))`, 'the new card', 5000);
            let call = await ev(`window.__draftWrites.filter(c => c.method === 'POST')[0]`);
            check(`${at}: draft save does not publish a comment`, await ev(`!window.__calls.some(c => c.method === 'POST')`));
            await ev(`fetch('/api/artifacts/${HEX}/comments', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(window.__draftWrites[0].body)}).then(r=>r.json())`);
            check(`${at}: the post carries the body and the anchor with its context`, call.body.body === 'Is the lock per table or per database?' && call.body.anchor.quote === 'write lock on large databases' && /backfill takes a/.test(call.body.anchor.prefix) && /, so it must run/.test(call.body.anchor.suffix), JSON.stringify(call.body.anchor));
            // reply
            await click('.ac-card[data-id="1"] .ac-replybox');
            await shot(`comments-desktop-reply-${theme}`);
            await ev(`(() => { const t = document.querySelector('.ac-composer .ac-input'); t.value = 'Thanks'; t.dispatchEvent(new Event('input')); document.querySelector('.ac-composer').requestSubmit(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.ac-draft-card')].some(c => /Thanks/.test(c.textContent))`, 'the reply', 5000);
            const rc = (await ev(`window.__draftWrites.filter(c => c.method === 'POST').pop()`)).body;
            check(`${at}: a reply is posted with its thread's id and no anchor of its own`, rc.parent_id === 1 && !('anchor' in rc), JSON.stringify(rc));
            // edit own
            await ev(`${topAct(1, 'Edit')}.click(); true`);
            await ev(`(() => { const t = document.querySelector('.ac-composer .ac-input'); t.value = 'Batches of 500 is far too small.'; t.dispatchEvent(new Event('input')); document.querySelector('.ac-composer').requestSubmit(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.ac-card')].some(c => /far too small/.test(c.textContent) && /edited/.test(c.textContent))`, 'the edit', 5000);
            // resolve / reopen
            await ev(`${topAct(3, 'Resolve')}.click(); true`);
            await waitFor(`!document.querySelector('.ac-card[data-id="3"]')`, 'the thread leaving the open ones', 5000);
            await click('.ac-showresolved');
            await ev(`${topAct(3, 'Reopen')}.click(); true`);
            await waitFor(`!document.querySelector('.ac-card[data-id="3"].ac-resolved')`, 'the thread reopened', 5000);
            await click('.ac-showresolved');
            check(`${at}: Resolve puts a thread behind Show resolved and Reopen brings it back`, !!(await ev(`!!document.querySelector('.ac-card[data-id="3"]')`)));
            // delete own, after the confirmation
            await ev(`${topAct(6, 'Delete')}.click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, 'the confirmation', 3000);
            check(`${at}: Delete asks first`, !(await ev(`window.__calls.some(c => c.method === 'DELETE')`)));
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            await waitFor(`!document.querySelector('.ac-card[data-id="6"]')`, 'the deleted card gone', 5000);
            check(`${at}: the delete went to the server for that comment`, /\/6$/.test((await ev(`window.__calls.filter(c => c.method === 'DELETE').pop()`)).url));
            // a thread with replies that is deleted stays as a tombstone, its replies kept
            await ev(`${topAct(1, 'Delete')}.click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, 'the confirmation', 3000);
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            await waitFor(`/Comment deleted/.test((document.querySelector('.ac-card[data-id="1"]') || {}).textContent || '')`, 'the tombstone', 5000);
            const tomb = await ev(`(() => { const c = document.querySelector('.ac-card[data-id="1"]'); return { replies: c.querySelectorAll('.ac-reply').length, acts: [...c.querySelectorAll(':scope > .ac-entry:first-of-type .ac-act, :scope > .ac-replybox')].length }; })()`);
            check(`${at}: a deleted thread that has replies reads "Comment deleted", keeps its replies and offers no actions`, tomb.replies >= 1 && tomb.acts === 0, JSON.stringify(tomb));
            const au = await auditRegion(ev, ['.ac-panel']);
            check(`${at}: the panel reads at 4.5:1`, au.fails.length === 0, JSON.stringify(au.fails.slice(0, 2)));
        }

        // the team the viewer is opened from goes with the requests; with no team context, none
        await load(1280, 800, false, 'dark');
        await open();
        await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'cards', 5000);
        check('opened with no team context the requests carry no board', !(await ev(`window.__calls.some(c => /board=/.test(c.url) || (c.body && c.body.board))`)));
        await load(1280, 800, false, 'dark');
        await ev(`import(${S} + 'state.js').then(m => { m.state.servers=[{id:'box',label:'Box'}];m.state.selectedTeam = '@box/team-x'; return true; })`);
        await open('', {server:'box',board:'team-x'});
        await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'cards', 5000);
        check('whole-document draft composer is visible', await ev(`!!document.querySelector('.ac-composer .ac-draft-save-hint')`));
        await ev(`(() => { const t = document.querySelector('.ac-composer .ac-input'); t.value = 'On the team'; t.dispatchEvent(new Event('input')); document.querySelector('.ac-composer').requestSubmit(); return true; })()`);
        await waitFor(`window.__draftWrites.some(c => c.method === 'POST')`, 'the private draft', 5000);
        check('opened from a team the list and the post carry its bare board name', (await ev(`window.__calls[0].url`)).includes('board=team-x') && (await ev(`window.__draftWrites.find(c => c.method === 'POST').body.board`)) === 'team-x');

        // text, never markup
        await load(1280, 800, false, 'dark');
        await open(`window.__cs.push({ id: 90, parent_id: null, anchor: { whole: true }, body: '<img src=x onerror="window.__pwn=1"> & <b>bold</b>', author: { kind: 'owner', issuer: 'local', subject: '<i>me</i>' }, created_at: new Date().toISOString() }); true`);
        await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'cards', 5000);
        const xss = await ev(`(() => { const c = document.querySelector('.ac-card[data-id="90"]'); return { imgs: c.querySelectorAll('img, b, i').length, pwn: !!window.__pwn, text: c.querySelector('.ac-body').textContent, whole: c.querySelector('.ac-quote').textContent }; })()`);
        check('a comment body and author name are text: no element made, nothing run', xss.imgs === 0 && !xss.pwn && /<img src=x/.test(xss.text) && xss.whole === 'The whole document', JSON.stringify(xss));

        // read-only (a Coral Hub view tier) and locked
        await load(1280, 800, false, 'light');
        await open(`window.__role = 'hubview'; true`);
        await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'cards', 5000);
        const ro = await ev(`({ reason: (document.querySelector('.ac-readonly') || {}).textContent, composer: !!document.querySelector('.ac-composer'), acts: document.querySelectorAll('.ac-act').length, whole: !!document.querySelector('.ac-composer .ac-draft-save-hint'), lock: !!document.querySelector('.ac-lock') })`);
        await select('write lock on large databases'); await new Promise(r => setTimeout(r, 400)); // sleep-ok: the selection button waits a beat after the selection changes
        check('a read-only viewer gets the reason, no action buttons, no composer, no whole-document button, no lock', /view only/.test(ro.reason) && !ro.composer && ro.acts === 0 && !ro.whole && !ro.lock, JSON.stringify(ro));
        check('and a selection shows no Comment button', await ev(`document.querySelector('.ac-selbtn').hidden`));
        // #13979: a long file name is cut with an ellipsis; a name that is cut is a button (Tab, Enter, Space, a tap, a click) that shows it whole; a name that fits has no extra Tab stop; the dialog is still named by the whole text
        const LONG = 'release-notes-for-the-quarterly-security-review-of-the-hub-2026-q4-final-v2.md';
        const nameInfo = () => ev(`(() => { const h = document.querySelector('#artifact-viewer .artifact-viewer-title'), n = h.querySelector('.artifact-viewer-title-name'), r = h.getBoundingClientRect(); return { heading: h.tagName, title: h.title, role: n.getAttribute('role'), tab: n.tabIndex, expanded: n.getAttribute('aria-expanded'), open: h.classList.contains('is-open'), h: Math.round(r.height), right: Math.round(r.right), vw: innerWidth, sideways: document.documentElement.scrollWidth > innerWidth + 1, label: n.getAttribute('aria-label'), dialogName: document.getElementById('artifact-viewer').getAttribute('aria-labelledby') === 'artifact-viewer-title' && h.textContent.startsWith(${JSON.stringify(LONG)}) }; })()`);
        const key = async (k, code, vk) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
        for (const [w, h, mobile, tag, rootPx] of [[390, 800, true, 'phone 390', 16], [390, 800, true, 'phone 390 at 200% text (root font size 32px)', 32], [1280, 800, false, 'desktop 1280 at 200% text (root font size 32px)', 32]]) {
            await load(w, h, mobile, 'light');
            await open(`true`, { filename: LONG });
            await ev(`document.documentElement.style.fontSize = '${rootPx}px'; new Promise(r => setTimeout(r, 300))`); // sleep-ok: the viewer settles its layout
            check(`${tag}: the root font size really is ${rootPx}px`, await ev(`getComputedStyle(document.documentElement).fontSize`) === `${rootPx}px`);
            await ev(`window.dispatchEvent(new Event('resize')); true`);
            let n = await nameInfo();
            await shot(`long-name-closed-${w}-${rootPx}`);
            check(`${tag}: a cut name is a heading holding a focusable button, collapsed, with the whole name as its tooltip and as the dialog's name`, n.heading === 'H2' && n.role === 'button' && n.tab === 0 && n.expanded === 'false' && !n.open && n.title === LONG && n.dialogName, JSON.stringify(n));
            const h0 = n.h;
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-title-name').focus(); true`);
            await key('Enter', 'Enter', 13);
            n = await nameInfo();
            check(`${tag}: Enter opens the whole name (aria-expanded true, taller, nothing sideways)`, n.open && n.expanded === 'true' && n.h > h0 && !n.sideways && n.right <= n.vw, JSON.stringify(n));
            if (w <= 390) { // #13989: the opened name uses the header's whole width (not a narrow column beside Details) and Close is still on screen and free
                const wide = await ev(`(() => { const hd = document.querySelector('#artifact-viewer .artifact-viewer-header').getBoundingClientRect(), t = document.querySelector('#artifact-viewer .artifact-viewer-title').getBoundingClientRect(), group = document.querySelector('#artifact-viewer .artifact-viewer-titlewrap').getBoundingClientRect(), c = document.querySelector('#artifact-viewer .artifact-viewer-close').getBoundingClientRect(), lh = parseFloat(getComputedStyle(document.querySelector('#artifact-viewer .artifact-viewer-title')).lineHeight) || parseFloat(getComputedStyle(document.querySelector('#artifact-viewer .artifact-viewer-title')).fontSize) * 1.3; return { header: Math.round(hd.width), title: Math.round(t.width), group: Math.round(group.width), lines: Math.round(t.height / lh), close: [Math.round(c.left), Math.round(c.top), Math.round(c.right), Math.round(c.bottom)], vh: innerHeight, vw: innerWidth }; })()`);
                check(`${tag}: the opened filename group uses at least 85% of the header, its text at least 75%, and Close is on screen`, wide.group >= wide.header * 0.85 && wide.title >= wide.header * 0.75 && wide.close[0] >= 0 && wide.close[2] <= wide.vw && wide.close[3] <= wide.vh, JSON.stringify(wide));
                await shot(`long-name-wide-${w}-${rootPx}`);
            }
            await shot(`long-name-open-${w}-${rootPx}`);
            await key(' ', 'Space', 32);
            n = await nameInfo();
            check(`${tag}: Space closes it again`, !n.open && n.expanded === 'false' && n.h === h0, JSON.stringify(n));
            const box = await ev(`(() => { const r = document.querySelector('#artifact-viewer .artifact-viewer-title-name').getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; })()`);
            if (mobile) { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] }); await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
            else { await Input.dispatchMouseEvent({ type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 }); }
            n = await nameInfo();
            check(`${tag}: a ${mobile ? 'tap' : 'click'} opens it`, n.open && n.expanded === 'true', JSON.stringify(n));
        }
        await load(1280, 800, false, 'light');
        await open(`true`, { filename: 'plan.md' });
        check('a name that fits is not a button and takes no Tab stop', await ev(`(() => { const n = document.querySelector('#artifact-viewer .artifact-viewer-title-name'); return !n.getAttribute('role') && n.tabIndex === -1; })()`));
        // #13979: a toast (Approve's "Approved. Planner was told.") must not sit over the viewer's Close
        await load(1280, 800, false, 'light');
        await open(`true`);
        await ev(`(async () => { const n = await import(${S} + 'notifications.js'); n.showToast('Approved. Planner was told.'); return true; })()`);
        await waitFor(`!!document.querySelector('#toast-host > .toast')`, 'the toast', 4000);
        await new Promise(r => setTimeout(r, 500)); // sleep-ok: the toast slides in over 0.3 s
        const over = await ev(`(() => { const t = document.querySelector('#toast-host > .toast').getBoundingClientRect(), c = document.querySelector('#artifact-viewer .artifact-viewer-close').getBoundingClientRect(); return { toast: [t.left, t.top, t.right, t.bottom].map(Math.round), close: [c.left, c.top, c.right, c.bottom].map(Math.round), overlap: !(t.right <= c.left || t.left >= c.right || t.bottom <= c.top || t.top >= c.bottom) }; })()`);
        await shot('toast-vs-close');
        check('the toast does not cover the viewer\'s Close', over.overlap === false, JSON.stringify(over));
        // #13979: a viewer who cannot write, with nothing to read yet, gets one message (the reason), not the reason AND "Select some text to add one"
        await load(1280, 800, false, 'light');
        await open(`window.__role = 'hubview'; window.__cs = []; true`);
        await waitFor(`!!document.querySelector('.ac-readonly')`, 'the read-only reason', 5000);
        const emptyRo = await ev(`({ reason: document.querySelector('.ac-readonly').textContent, panel: document.querySelector('.ac-readonly').parentElement.textContent })`);
        await shot('comments-readonly-empty');
        check('a read-only viewer with no comments is told once, and never to select text', /view only|computer itself/.test(emptyRo.reason) && !/Select some text to add one/.test(emptyRo.panel) && /No open comments\./.test(emptyRo.panel), JSON.stringify(emptyRo));
        await load(1280, 800, false, 'dark');
        await open(`window.__locked = true; true`);
        await waitFor(`document.querySelectorAll('.ac-card').length >= 3`, 'cards', 5000);
        if (!(await ev(`document.querySelector('.ac-panel').getClientRects().length > 0`))) { await click('.ac-toggle'); await waitFor(`document.querySelector('.ac-panel').getClientRects().length > 0`, 'the locked scene: the panel open, so the lock has a box to measure', 3000); }
        const lk = await ev(`({ note: (document.querySelector('.ac-locked') || {}).textContent, acts: document.querySelectorAll('.ac-act').length, unlock: (document.querySelector('.ac-lock') || {}).getAttribute('aria-label'), pressed: (document.querySelector('.ac-lock') || {}).getAttribute('aria-pressed'), glyph: (document.querySelector('.ac-lock .material-icons') || {}).textContent, inHead: !!document.querySelector('.ac-head > .ac-lock'), box: (() => { const r = (document.querySelector('.ac-lock') || { getBoundingClientRect: () => ({ width: 0, height: 0 }) }).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })(), wide: !!document.querySelector('.ac-panel > .ac-lock') })`);
        check('locked: a banner, no actions but the owner\'s own Delete, and the owner can Unlock', /locked/.test(lk.note) && lk.acts === 2 && lk.unlock === 'Unlock comments', JSON.stringify(lk));
        check('locked: the lock is one small icon button in the heading row, a closed lock, pressed, 24 px or more, and not a full-width button (#13578)', lk.inHead && !lk.wide && lk.glyph === 'lock' && lk.pressed === 'true' && lk.box[0] >= 24 && lk.box[0] <= 48 && lk.box[1] >= 24, JSON.stringify(lk));
        check('locked: the note says what Lock does and that it can be undone (#11837)', /nobody can add comments to this file\. You can unlock it any time/.test(lk.note || ''), lk.note);
        check('and the Unlock button says the same as its tooltip', /nobody can add comments/.test(await ev(`document.querySelector('.ac-lock').title`)));
        await ev(`document.querySelector('.ac-lock').focus(); true`); // a script's click does not move focus: the keyboard user's focus starts on the lock
        await click('.ac-lock'); await waitFor(`!document.querySelector('.ac-locked')`, 'unlocked', 4000);
        const ul = await ev(`(() => { const b = document.querySelector('.ac-lock'); return { label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), glyph: b.querySelector('.material-icons').textContent, title: b.title, note: !!document.querySelector('.ac-lock-note'), text: b.textContent.replace(b.querySelector('.material-icons').textContent, '').trim(), focused: document.activeElement === b }; })()`);
        check('unlocked: the same icon is an open lock, not pressed, named Lock comments, with the explanation as its tip and no note box (#13578)', ul.label === 'Lock comments' && ul.pressed === 'false' && ul.glyph === 'lock_open' && /Locking stops anyone adding comments to this file\. You can unlock it any time/.test(ul.title) && !ul.note && ul.text === '', JSON.stringify(ul));
        check('and focus stays on the lock after it flips', ul.focused, JSON.stringify(ul));
        check('Unlock sends DELETE .../lock and the panel is writable again', /\/lock$/.test((await ev(`window.__calls.filter(c => c.method === 'DELETE').pop()`)).url) && !!(await ev(`!!document.querySelector('.ac-composer .ac-draft-save-hint')`)));

        for (const width of [1280, 390]) {
            await load(width, 800, false, 'dark');
            await open(`window.__refused = true; true`);
            await waitFor(`!!document.querySelector('.ac-readonly')`, 'the server refusal remains visible', 5000);
            await ev(`(() => { const t=document.querySelector('.ac-toggle'); if (t?.getAttribute('aria-expanded')==='false') t.click(); })()`);
            check(`${width}: a refused Hub sees why, in the server's own sentence (task #26042), never the code, and cannot write`, await ev(`(() => { const p=document.querySelector('.ac-panel'); return !p.hidden && p.textContent.includes('This Hub is not approved to read comments on this computer.') && !p.textContent.includes('owner_only') && !p.querySelector('textarea,.ac-whole'); })()`));
        }

        // no comments routes: the viewer is as it was
        await load(1280, 800, false, 'dark');
        await open(`window.__missing = true; true`);
        await new Promise(r => setTimeout(r, 500)); // sleep-ok: the comments request fails and the panel stays out; there is no event for "nothing happened"
        const gone = await ev(`({ hidden: document.querySelector('.ac-panel').hidden, doc: !!document.querySelector('#artifact-viewer .artifact-viewer-markdown'), wide: document.querySelector('#artifact-viewer').classList.contains('ac-on') })`);
        check('with no comments routes the panel stays out and the document is shown', gone.hidden && gone.doc && !gone.wide, JSON.stringify(gone));

        // Closed with no comments at all: the document keeps the whole width; the button still says Comments and opens the panel (its Lock and "Comment on the whole document" are inside it).
        await load(1280, 800, false, 'dark');
        await open(`window.__cs.length = 0; true`);
        await waitFor(`!!document.querySelector('.ac-toggle') && !document.querySelector('.ac-toggle').hidden`, 'the Comments button with no comments', 5000);
        const zero = await ev(`(() => { const t = document.querySelector('.ac-toggle'), p = document.querySelector('.ac-panel'), v = document.getElementById('artifact-viewer'); return { text: t.textContent, expanded: t.getAttribute('aria-expanded'), panelShown: p.getClientRects().length > 0, wide: v.classList.contains('ac-on'), body: Math.round(v.querySelector('.artifact-viewer-body').getBoundingClientRect().width), content: Math.round(v.querySelector('.artifact-viewer-content').getBoundingClientRect().width) }; })()`);
        check('no comments: closed, "Comments", the document has the whole width', zero.text === 'Comments' && zero.expanded === 'false' && !zero.panelShown && !zero.wide && zero.body >= zero.content - 4, JSON.stringify(zero));
        await click('.ac-toggle');
        await waitFor(`document.querySelector('.ac-panel').getClientRects().length > 0`, 'the panel opening with no comments', 3000);
        check('no comments: opened by the button, "Comment on the whole document" is in the panel', await ev(`!!document.querySelector('.ac-panel .ac-draft-save-hint')`));

        // the phone
        for (const theme of ['dark', 'light']) {
            await load(390, 844, true, theme);
            await open();
            await waitFor(`!document.querySelector('.ac-toggle').hidden`, 'the Comments button', 5000);
            const at = `390 px, ${theme}`;
            const tg = await rect('.ac-toggle');
            check(`${at}: a "Comments (3)" button of 44 px is in the header`, tg && tg.h >= 44 && /Comments \(3\)/.test(await ev(`document.querySelector('.ac-toggle').textContent`)), JSON.stringify(tg));
            // Phones start on the document, even with open comments.
            await shot(`comments-390-closed-${theme}`);
            const p0 = await rect('.ac-panel');
            check(`${at}: the sheet starts shut, below the screen (top ${p0.t} >= 844)`, p0.t >= 844);
            await ev(`document.querySelector('.ac-toggle').click(); true`);
            await settled('.ac-panel'); // the sheet slides in: measured once it has stopped moving, not after a guess at how long that takes
            await shot(`comments-390-open-${theme}`);
            const p1 = await rect('.ac-panel');
            check(`${at}: the sheet opens inside the screen (${p1.t}..${p1.b} of 844), its content scrolls, nothing sideways`, p1.b <= 844 + 1 && p1.t > 100 && (await ev(`document.documentElement.scrollWidth - document.documentElement.clientWidth`)) === 0, JSON.stringify(p1));
            const foot = await rect('.artifact-viewer-foot'); // the decision bar is absent when there is no review; Close now lives in the header (#24132)
            const boundary = foot && foot.h > 0 ? foot.t : (await rect('#artifact-viewer')).b;
            check(`${at}: the open sheet stays above a visible footer, or inside the viewer when it is hidden`, p1.b <= boundary + 1, JSON.stringify({ p1, foot, boundary }));
            const tiny = await ev(`[...document.querySelectorAll('.ac-panel button')].filter(b => b.getClientRects().length).map(b => { const r = b.getBoundingClientRect(); return [b.textContent, Math.round(r.height)]; }).filter(x => x[1] < 44)`);
            check(`${at}: every button in the sheet is 44 px tall`, tiny.length === 0, JSON.stringify(tiny));
            await ev(`document.querySelector('.ac-sheet-close').click(); true`);
            await select('write lock on large databases');
            await waitFor(`!document.querySelector('.ac-selbtn').hidden`, 'the Comment button by the selection', 3000);
            await click('.ac-selbtn');
            await waitFor(`!!document.querySelector('.ac-composer .ac-input')`, 'the composer', 3000);
            await settled('.ac-composer'); // the sheet slides in with it
            const cmp = await rect('.ac-composer');
            check(`${at}: Comment on a selection opens the sheet on the composer (inside the screen: ${cmp.t}..${cmp.b})`, cmp.b <= 845 && cmp.t >= 0);
            await shot(`comments-phone-${theme}`);
            const au = await auditRegion(ev, ['.ac-panel']);
            check(`${at}: the sheet reads at 4.5:1`, au.fails.length === 0, JSON.stringify(au.fails.slice(0, 2)));
            await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
            await waitFor(`!!document.querySelector('.ac-composer:not([data-idle-whole])') === false || document.getElementById('artifact-viewer').hidden`, 'Escape closing the composer or the viewer', 3000);
        }
    } catch (e) {
        console.error(e && e.stack || e);
        results.push(false);
    } finally { try { await client.close(); } catch (_) {} }
    const failed = results.filter(r => !r).length;
    console.log(failed ? `${failed} FAILED` : `PASS artifact comments: ${results.length} checks`);
    process.exitCode = failed ? 1 : 0;
})();
