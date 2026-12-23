// The lazy modules of the bundled family make no stub requests (#8670, plan (c) of #8663). A tab's first visit used to cost its module and one stub for each
// startup module that module imports (Workflows 21 requests, Analytics 12: 36 over the seven main tabs); now a lazy module is built against the bundle's instance
// and a tab family is ONE file: Workflows is workflows.js (with its editor, run page and Build with agent), Analytics is cost_dashboard.js (with its views, charts,
// agent page and the two team views). One instance of each module stays: a member asked for by importOnce or by URL, before or after its group, is the group's.
// Drives the real dashboard over CDP against an isolated dev server; run_cdp_suites.mjs finds it by name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { servingNames } = require('./helpers/bundle_files');

const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, ev, sleep, PRELOAD } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await require('./helpers/wait').bind(ev).coralReady('startup', 'settings');
        await sleep(2500); // sleep-ok: the startup's own tasks run after the list renders; there is no event for "all started"
        const prefix = await ev('window.__coralStatic');
        assert.match(prefix, /^\/static\/bb\//, 'the page is bundled: ' + prefix);
        const seen = new Set(await ev(`performance.getEntriesByType('resource').map(e => new URL(e.name).pathname)`));
        const fetched = async () => {
            const all = await ev(`performance.getEntriesByType('resource').map(e => new URL(e.name).pathname)`);
            const fresh = all.filter(p => !seen.has(p) && p.startsWith(prefix) && p.endsWith('.js')).map(p => p.slice(prefix.length)).filter(m => m !== 'connection_bar.js'); // the page fetches the connection bar's module itself, eight seconds after its first feed, so a stopped server cannot leave it unsaid (#10536): not a tab's request
            all.forEach(p => seen.add(p));
            return fresh.sort();
        };
        const isStub = async m => {
            const text = await ev(`fetch(${JSON.stringify(prefix + m)}).then(r => r.text())`);
            return /^export \{[^}]*\} from '\.\.?\/[\w./-]+\.js';\s*$/.test(text) || text.trim() === 'export {};';
        };
        // Most lazy modules are served in a merged file (task #27434): `want` names modules, and the requests are their files.
        const serving = await servingNames();
        const visit = async (tab, want, ms = 3500) => {
            await ev(`window.switchNavTab(${JSON.stringify(tab)}); true`);
            await sleep(ms); // sleep-ok: the tab's lazy modules load after the click; the requests are what is counted
            const had = new Set(seen);
            const got = await fetched();
            const files = [...new Set(want.map(serving))].filter(f => got.includes(f) || !had.has(prefix + f)).sort(); // a merged file an earlier screen fetched is no request now
            assert.deepEqual(got, files, `${tab}: the first visit fetched ${got.join(', ')}`);
            for (const m of got) assert.equal(await isStub(m), false, `${m} is a stub of a startup module: its first visit cost a stub request`);
            console.log(`   ✓ ${tab}: ${got.length} file(s), ${got.join(', ')}`);
        };

        console.log('1. A first visit is one file for a tab family, and no stub');
        await visit('automations', ['agent_copy_button.js', 'agent_doc_map.js', 'agent_marks.js', 'automation_asks.js', 'automation_playbooks.js', 'automations.js', 'docs_link.js', 'filter_menu.js', 'fold_all_button.js', 'inbox_fold_all.js', 'inbox_toolbar.js', 'keep_place.js', 'menu_above_bar.js', 'menu_button.js', 'page_header.js', 'sidebar_folder_rail.js', 'status_mark.js', 'team_picker.js', 'team_toolbar.js', 'view_list.js']); // the team picker on its Team select (#26578, a764ad418a) and keep_place.js for its group tables (#26696, fe5ad98643): both lazy, loaded by the tab, not at start// automation_playbooks.js is the local library after Asks (#26302), loaded only with Automations; docs_link.js is the shared Docs button approved in #24946 (53dbb4161d); it is a real lazy dependency, not a Settings fetch. fold_all_button.js and inbox_fold_all.js are the Inbox toolbar's Collapse all (task #24045); menu_above_bar.js is the toolbar's menus (the Queue folder, with automations_queue.js, agent_link.js and goal_task_words.js, is gone: the queue is its own tab, task #24210); sidebar_folder_rail.js is the collapsed rail's icons that Automations, Skills and Analytics all draw (#15820): shared by three tabs, so like info_toggle.js it stays a file of its own and the first of them to be visited loads it; status_mark.js is the one status mark Jobs' Last run draws (#15813); page_header.js is the shared page header Jobs is on (#15814), with more_menu.js and menu_button.js for its More menu; agent_copy_button.js and agent_doc_map.js are the robot 'Copy for an agent' button at the toolbar's end (#15063); agent_marks.js (650 bytes, #12169's H and O letters) is read by view_list.js, segmented.js and launch_agent_pick.js through importOnce, so like info_toggle.js it stays a file of its own
        // data_table_text_size.js is shared by too few modules to be merged (#27434): a file of its own, asked for with the tab's entry, not after it
        await visit('tokens', ['analytics_cost_tasks.js', 'analytics_limit_waits.js', 'analytics_waste.js', 'cost_dashboard.js', 'data_table_text_size.js', 'quota_card.js']); // the Compact/Normal rows (data_table_modes.js, inbox_row.js and its imports, more_menu.js among them) come in at start, so the first list table is laid out once (task #24716) (data_table_modes.js, the row system of the Inbox: inbox_row.js and its four parts, tasks #24237 #24396 #24443): shared with the Inbox and the team pages, so they stay files of their own; analytics_info.js and analytics_viz.js (task #24410) are the group's (like the Inbox's toolbar for Automations)
        await visit('docs', ['docs.js', 'docs_markdown.js']);

        console.log('2. One instance: importOnce and the URL of a group member are the group\'s');
        const same = await ev(`(async () => { const base = window.__coralStatic; const { importOnce } = await import(base + 'import_once.js');
            const [ed, edUrl] = [await importOnce('./workflow_editor.js'), await import(base + 'workflow_editor.js')];
            const [av, avUrl] = [await importOnce('./analytics_views.js'), await import(base + 'analytics_views.js')];
            const wf = await importOnce('./workflows.js');
            return { editor: ed.saveWorkflow === edUrl.saveWorkflow && typeof ed.saveWorkflow === 'function', views: av.showViews === avUrl.showViews && typeof av.showViews === 'function', main: typeof wf.selectWorkflow === 'function' }; })()`);
        assert.deepEqual(same, { editor: true, views: true, main: true }, JSON.stringify(same));
        console.log('   ✓ the same functions by importOnce and by URL');

        console.log('3. A member asked for first (by URL) is still the one instance the group registers');
        const l = Page.loadEventFired(); await Page.navigate({ url: BASE }); await l;
        await require('./helpers/wait').bind(ev).coralReady('startup', 'settings');
        const first = await ev(`(async () => { const base = window.__coralStatic; const { importOnce } = await import(base + 'import_once.js');
            const byUrl = await import(base + 'workflow_editor.js'); const byOnce = await importOnce('./workflow_editor.js'); const main = await importOnce('./workflows.js');
            return { stubFirst: byUrl.saveWorkflow === byOnce.saveWorkflow, mainLoaded: typeof main.selectWorkflow === 'function' }; })()`);
        assert.deepEqual(first, { stubFirst: true, mainLoaded: true }, JSON.stringify(first));
        console.log('   ✓ one instance whichever is asked for first');
        console.log('\nPASS the lazy modules make no stub requests and keep one instance');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
