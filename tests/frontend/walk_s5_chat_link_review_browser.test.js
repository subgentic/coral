// Task #26953 S5: opening a for-review file from a chat coral:// link shows Approve and Request changes
// in the preview pane at both 1280 and 390, while a non-review file hides the review strip.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, nextFrame } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

const H_REVIEW = 'b'.repeat(64);
const H_PLAIN = 'c'.repeat(64);

const STUB = `(() => {
    const H_REV = ${JSON.stringify(H_REVIEW)};
    const H_PLN = ${JSON.stringify(H_PLAIN)};
    window.__reviewDecisions = [];
    let approved = false;
    const orig = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const method = (init && init.method) || (typeof input !== 'string' && input && input.method) || 'GET';
        if (url.includes('/api/board/tide-desk/artifacts/' + H_REV + '/review') && method === 'POST') {
            const body = JSON.parse(init.body || '{}');
            window.__reviewDecisions.push(body);
            if (body.decision === 'approve') approved = true;
            return new Response(JSON.stringify({ ok: true, delivered: true, to: 'Orchestrator', review: { decision: body.decision, at: new Date().toISOString() } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/team-artifacts')) {
            const u = new URL(url, location.origin);
            const digest = (u.searchParams.get('digest') || '').toLowerCase();
            const all = [
                { id: H_REV, digest: 'sha256:' + H_REV, uri: 'coral://artifacts/' + H_REV, board_id: 'tide-desk', available: true, name: 'tide-desk-plan.md', media_type: 'text/markdown', produced_by: 'Orchestrator', tags: approved ? ['approved'] : ['for review'], version: 1, review: approved ? { decision: 'approve', at: new Date().toISOString() } : undefined },
                { id: H_PLN, digest: 'sha256:' + H_PLN, uri: 'coral://artifacts/' + H_PLN, board_id: 'tide-desk', available: true, name: 'notes.md', media_type: 'text/markdown', produced_by: 'Orchestrator', tags: [], version: 1 },
            ];
            const artifacts = digest ? all.filter(a => a.id === digest) : all;
            return new Response(JSON.stringify({ artifacts, total: artifacts.length, has_more: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/artifacts/' + H_REV + '/versions') || url.includes('/api/artifacts/' + H_PLN + '/versions')) {
            return new Response(JSON.stringify({ versions: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/artifacts/' + H_REV + '/comments') || url.includes('/api/artifacts/' + H_PLN + '/comments')) {
            return new Response(JSON.stringify({ comments: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/artifacts/' + H_REV + '/review-drafts') || url.includes('/api/artifacts/' + H_PLN + '/review-drafts')) {
            return new Response(JSON.stringify({ drafts_supported: true, can_send: true, count: 0, revision: 0, drafts: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/artifacts/' + H_REV)) {
            return new Response('# Tide Desk Plan\\n\\nReady for Operator approval.', { status: 200, headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'inline; filename="tide-desk-plan.md"' } });
        }
        if (url.includes('/api/artifacts/' + H_PLN)) {
            return new Response('# Plain Notes\\n\\nNot for review.', { status: 200, headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'inline; filename="notes.md"' } });
        }
        if (url.includes('/shares') || url.includes('/readers')) {
            return new Response(JSON.stringify({ shares: [], readers: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return orig(input, init);
    };
    true;
})()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        for (const [width, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(STUB);

            await ev(`(() => {
                window.__m.agents = {};
                const a = window.__m.add('td-orch', 'T', 0, { sleeping: false, board_project: 'tide-desk', board_is_orchestrator: true, display_name: 'Orchestrator' });
                a.msgs = [{ type: 'assistant', text: '[Plan for review](coral://artifacts/${H_REVIEW}) and [Plain notes](coral://artifacts/${H_PLAIN})' }];
                T.state.liveSessions = Object.values(window.__m.agents).map(x => ({ ...window.__m.entry(x) }));
                T.render.renderLiveSessions(T.state.liveSessions);
                return true;
            })()`);
            await select('td-orch');
            await ev(`(async () => { T.liveChat.showChatView(); await T.liveChat.refreshLiveHistory(); return true; })()`);
            await waitFor(`document.querySelectorAll('#live-history-messages a.chat-file-ref').length === 2`, `${width}: chat links rendered`, 8000);

            // Open the for-review artifact from the chat link
            await ev(`document.querySelectorAll('#live-history-messages a.chat-file-ref')[0].click(); true`);
            await waitFor(`!!document.querySelector('.chat-file-menu [data-action="preview"]')`, `${width}: file menu opens`, 5000);
            await ev(`document.querySelector('.chat-file-menu [data-action="preview"]').click(); true`);
            await waitFor(`document.querySelector('#preview-body')?.textContent.includes('Tide Desk Plan')`, `${width}: preview renders review doc`, 10000);

            // Approve and Request changes must appear inside #preview-pane
            await waitFor(`(() => {
                const a = document.querySelector('#preview-pane .artifact-review-approve:not([hidden])');
                const c = document.querySelector('#preview-pane .artifact-review-changes:not([hidden])');
                return !!(a && c && a.getClientRects().length && c.getClientRects().length);
            })()`, `${width}: Approve and Request changes visible in preview pane`, 8000);

            // Task #26965: review strip has a named group role for assistive technology
            const stripA11y = await ev(`(() => {
                const s = document.querySelector('#preview-pane .preview-review-strip');
                return s ? { role: s.getAttribute('role'), label: s.getAttribute('aria-label') } : null;
            })()`);
            assert.deepEqual(stripA11y, { role: 'group', label: 'Review decision' }, `${width}: review strip must expose role=group and aria-label="Review decision"`);

            if (mobile) {
                const sizes = await ev(`(() => {
                    const a = document.querySelector('#preview-pane .artifact-review-approve').getBoundingClientRect();
                    const c = document.querySelector('#preview-pane .artifact-review-changes').getBoundingClientRect();
                    return { aH: Math.round(a.height), cH: Math.round(c.height), overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
                })()`);
                assert.ok(sizes.aH >= 44 && sizes.cH >= 44, `390: review buttons must be >=44px tall: ${JSON.stringify(sizes)}`);
                assert.equal(sizes.overflow, false, `390: preview review bar must not overflow: ${JSON.stringify(sizes)}`);
            }

            // Clicking Approve submits the decision and updates the strip
            await ev(`document.querySelector('#preview-pane .artifact-review-approve').click(); true`);
            await waitFor(`window.__reviewDecisions.some(d => d.decision === 'approve')`, `${width}: approve POST fired`, 6000);
            await waitFor(`(document.querySelector('#preview-pane .artifact-review-state')?.textContent || '').includes('Approved')`, `${width}: status updates to Approved`, 6000);

            // Closing and opening a plain (non-review) file must hide the review strip
            await ev(`document.querySelector('#preview-pane .preview-tab.active .preview-tab-close')?.click(); true`);
            await waitFor(`!document.getElementById('preview-pane').getClientRects().length`, `${width}: review preview closes`, 5000);
            if (mobile) await ev(`window.toggleAgenticPanel(false); true`);
            await nextFrame(ev);

            await ev(`document.querySelectorAll('#live-history-messages a.chat-file-ref')[1].click(); true`);
            await waitFor(`!!document.querySelector('.chat-file-menu [data-action="preview"]')`, `${width}: plain file menu opens`, 5000);
            await ev(`document.querySelector('.chat-file-menu [data-action="preview"]').click(); true`);
            await waitFor(`document.querySelector('#preview-body')?.textContent.includes('Plain Notes')`, `${width}: plain preview renders`, 10000);
            await nextFrame(ev);
            const plainStripShown = await ev(`(() => {
                const s = document.querySelector('#preview-pane .preview-review-strip');
                return !!(s && !s.hidden && s.getClientRects().length);
            })()`);
            assert.equal(plainStripShown, false, `${width}: non-review artifact must not show review strip`);
        }

        console.log('PASS S5 chat-link preview shows Approve and Request changes at 1280 and 390');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
