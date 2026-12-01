// #23502: shared filter chips and reminder names write out hidden characters, without changing filter identity.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev);
        const result = await ev(`(async () => {
            const root = window.__coralStatic || '/static/';
            const { buildListBar } = await import(root + 'list_bar.js');
            const { adopt } = await import(root + 'team_toolbar.js');
            const NF = await import(root + 'needs_filters.js');
            const { mountAgentReminders } = await import(root + 'agent_reminders.js');
            const raw = 'De\\u202Ev\\u200B', marked = 'De<U+202E>v<U+200B>';
            const host = document.createElement('section'); document.body.append(host);
            let changed;
            const bar = buildListBar({idp:'hidden-test', noun:'agent', fields:[], model:NF}, f => {changed=f;});
            host.append(bar.node);
            bar.set({...NF.EMPTY,agent:raw,team:raw,goal:raw,q:raw});
            const chips = [...bar.node.querySelectorAll('.list-bar-chip-text')].map(e => [e.textContent,e.parentElement.getAttribute('aria-label')]);
            bar.node.querySelector('.list-bar-chip').click();
            const removed = changed?.q === '' && changed?.agent === raw;
            const row = document.createElement('div'); row.innerHTML='<div class="list-bar-search-row"></div>'; host.append(row);
            adopt(row.firstChild,{chips:[{label:'Agent: '+raw,aria:'Remove '+raw,onRemove(){}}]});
            const sibling=row.querySelector('.team-tb-chip');
            const previous=window.fetch;
            window.fetch=()=>Promise.resolve(new Response(JSON.stringify({reminders:[{id:1,name:'Reminder',target_session:'hidden-sid',target_board:'',schedule_kind:'once',state:'open',delivery:'delivered'}]})));
            const reminders=[];
            try { for (const agent of [{display_name:raw,name:'fallback'},{name:raw}]) {
                const pane=document.createElement('div');host.append(pane);
                await mountAgentReminders(pane,'',{...agent,session_id:'hidden-sid'});
                reminders.push(pane.textContent);
            } } finally {window.fetch=previous;}
            return {chips,removed,sibling:[sibling.textContent,sibling.getAttribute('aria-label'),sibling.title],reminders,marked};
        })()`);
        for (const [text, aria] of result.chips) {
            assert.ok(text.includes(result.marked), `chip exposes hidden characters: ${JSON.stringify(text)}`);
            assert.ok(aria.includes(result.marked), `accessible chip name exposes hidden characters: ${JSON.stringify(aria)}`);
        }
        assert.equal(result.chips.length,4);
        assert.equal(result.removed,true,'removal preserves raw filter identity');
        for (const text of result.sibling) assert.ok(text.includes(result.marked), 'sibling chip label, aria and title are marked');
        for (const text of result.reminders) assert.ok(text.includes(`Waiting for ${result.marked} to mark it done.`),'display name and fallback name are marked in reminder status');
        console.log('PASS shared chips and reminder names expose bidi and zero-width characters');
    } finally {await client.close();}
})().catch(e=>{console.error(e);process.exit(1);});
