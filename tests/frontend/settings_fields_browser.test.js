// The fields of the team's Settings tab (showTeamSettingsPage) and of the agent config form (renderAgentConfigForm), in every layout the dialogs use: each input, select and textarea by
// its name (or id), its type, and a select's option values. An added, removed or renamed field, or a new option (#12038's Hermes in the agent-type select), fails here until FIELDS below
// says so. It replaces settings_html_pin_browser (#8384), which pinned the whole markup string for string and had its golden rewritten in 60 commits (task #27579): a class or a label
// moving is not a field change, so this list only moves when a field does. FIELDS_DUMP=1 prints what the page has, to paste below after reading it.
// The Settings tab is drawn over a real board on the isolated dev server (removed again); the config form is drawn for the layouts the dialogs use.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { osNeutralCli } = require('./helpers/os_neutral_cli');
const { KNOWN_MODELS } = require('./helpers/known_models'); // the built-in model list every time, whatever an earlier suite on this server left (#553)

// what the page has today, by snapshot (written from a FIELDS_DUMP=1 run and read before it was pasted)
const FIELDS = {
    settings_open: [
        "input[?](file)",
        "input[all_clear](checkbox)",
        "input[ask_reminder_after_min](number)",
        "input[ask_reminder_on](checkbox)",
        "input[asks_are_tasks](checkbox)",
        "input[assign_limit](number)",
        "input[auth_request_notify](checkbox)",
        "input[auto_delegate_on](checkbox)",
        "input[auto_recommend_grace_min](number)",
        "input[auto_recommend_on](checkbox)",
        "input[board_label](text)",
        "input[busy_no_task_after_min](number)",
        "input[busy_no_task_on](checkbox)",
        "input[claim_nudge_after_min](number)",
        "input[claim_nudge_nudges](number)",
        "input[claim_nudge_on](checkbox)",
        "input[compact_context_on](checkbox)",
        "input[compact_context_orchestrator](checkbox)",
        "input[compact_context_threshold_k](number)",
        "input[cross_team_artifacts](checkbox)",
        "input[cross_team_messaging](checkbox)",
        "input[default_reviewers](text)",
        "input[dependency_guidance](checkbox)",
        "input[dialog_timeout_after_min](number)",
        "input[dialog_timeout_on](checkbox)",
        "input[goal_requests](checkbox)",
        "input[goal_size_limit](number)",
        "input[goal_size_on](checkbox)",
        "input[goals_need_approval](checkbox)",
        "input[heartbeat_min](number)",
        "input[held_notice_after_min](number)",
        "input[held_notice_on](checkbox)",
        "input[home_folder](text)",
        "input[interval_min](number)",
        "input[landing_branch](text)",
        "input[landing_on](checkbox)",
        "input[landing_wait_min](number)",
        "input[max_open_goals](number)",
        "input[mention_renudge_after_min](number)",
        "input[mention_renudge_on](checkbox)",
        "input[on](checkbox)",
        "input[park_limit](number)",
        "input[post_no_task_on](checkbox)",
        "input[preset_name](text)",
        "input[release_branch](text)",
        "input[release_on](checkbox)",
        "input[release_tag_pattern](text)",
        "input[release_wait_min](number)",
        "input[rem-sw-TEAM](checkbox)",
        "input[require_goal](checkbox)",
        "input[review_required](checkbox)",
        "input[reviewer_pool](text)",
        "input[roles_only](checkbox)",
        "input[rs_files](number)",
        "input[rs_lines](number)",
        "input[rs_on](checkbox)",
        "input[rs_roles](checkbox)",
        "input[rs_skip](text)",
        "input[stale_sweep_hours](number)",
        "input[status_nudge_after_min](number)",
        "input[status_nudge_escalate_after_min](number)",
        "input[status_nudge_on](checkbox)",
        "input[tasks_need_approval](checkbox)",
        "input[tsg-search-input](search)",
        "input[unowned_tasks_on](checkbox)",
        "input[unowned_tasks_wait_min](number)",
        "input[upload_no_task_on](checkbox)",
        "select[compact_context_method]: compact,clear_next,clear_handoff",
        "select[compact_context_trigger]: threshold,task,both",
        "select[goal_done_action]: nothing,close,ask",
        "select[landing_nudge]: ,Boss",
        "select[mode]: none,shared_checkout,worktrees,task_queue,merge_queue",
        "select[planning_approval]: tasks,goals,auto,custom",
        "select[preset]",
        "select[prompt-inspection-role]: orchestrator,worker,task",
        "select[recipient]: ,Boss",
        "select[release_nudge]: ,Boss",
        "select[rs_over]: warn,send_back,split",
        "select[rs_scope]: team,roles",
        "select[settings-select]: workflow,health,messaging,review-size,reminders,prompts",
        "select[unowned_tasks_nudge]: ,Boss",
        "textarea[custom_instructions]",
        "textarea[preset_instructions]",
    ],
    settings_presets_and_prompts: [
        "input[?](file)",
        "input[all_clear](checkbox)",
        "input[ask_reminder_after_min](number)",
        "input[ask_reminder_on](checkbox)",
        "input[asks_are_tasks](checkbox)",
        "input[assign_limit](number)",
        "input[auth_request_notify](checkbox)",
        "input[auto_delegate_on](checkbox)",
        "input[auto_recommend_grace_min](number)",
        "input[auto_recommend_on](checkbox)",
        "input[board_label](text)",
        "input[busy_no_task_after_min](number)",
        "input[busy_no_task_on](checkbox)",
        "input[claim_nudge_after_min](number)",
        "input[claim_nudge_nudges](number)",
        "input[claim_nudge_on](checkbox)",
        "input[compact_context_on](checkbox)",
        "input[compact_context_orchestrator](checkbox)",
        "input[compact_context_threshold_k](number)",
        "input[cross_team_artifacts](checkbox)",
        "input[cross_team_messaging](checkbox)",
        "input[default_reviewers](text)",
        "input[dependency_guidance](checkbox)",
        "input[dialog_timeout_after_min](number)",
        "input[dialog_timeout_on](checkbox)",
        "input[goal_requests](checkbox)",
        "input[goal_size_limit](number)",
        "input[goal_size_on](checkbox)",
        "input[goals_need_approval](checkbox)",
        "input[heartbeat_min](number)",
        "input[held_notice_after_min](number)",
        "input[held_notice_on](checkbox)",
        "input[home_folder](text)",
        "input[interval_min](number)",
        "input[landing_branch](text)",
        "input[landing_on](checkbox)",
        "input[landing_wait_min](number)",
        "input[max_open_goals](number)",
        "input[mention_renudge_after_min](number)",
        "input[mention_renudge_on](checkbox)",
        "input[on](checkbox)",
        "input[park_limit](number)",
        "input[post_no_task_on](checkbox)",
        "input[preset_name](text)",
        "input[release_branch](text)",
        "input[release_on](checkbox)",
        "input[release_tag_pattern](text)",
        "input[release_wait_min](number)",
        "input[rem-sw-TEAM](checkbox)",
        "input[require_goal](checkbox)",
        "input[review_required](checkbox)",
        "input[reviewer_pool](text)",
        "input[roles_only](checkbox)",
        "input[rs_files](number)",
        "input[rs_lines](number)",
        "input[rs_on](checkbox)",
        "input[rs_roles](checkbox)",
        "input[rs_skip](text)",
        "input[stale_sweep_hours](number)",
        "input[status_nudge_after_min](number)",
        "input[status_nudge_escalate_after_min](number)",
        "input[status_nudge_on](checkbox)",
        "input[tasks_need_approval](checkbox)",
        "input[tsg-search-input](search)",
        "input[unowned_tasks_on](checkbox)",
        "input[unowned_tasks_wait_min](number)",
        "input[upload_no_task_on](checkbox)",
        "select[compact_context_method]: compact,clear_next,clear_handoff",
        "select[compact_context_trigger]: threshold,task,both",
        "select[goal_done_action]: nothing,close,ask",
        "select[landing_nudge]: ,Boss",
        "select[mode]: none,shared_checkout,worktrees,task_queue,merge_queue,custom-ID",
        "select[planning_approval]: tasks,goals,auto,custom",
        "select[preset]",
        "select[prompt-inspection-role]: orchestrator,worker,task",
        "select[recipient]: ,Boss",
        "select[release_nudge]: ,Boss",
        "select[rs_over]: warn,send_back,split",
        "select[rs_scope]: team,roles",
        "select[settings-select]: workflow,health,messaging,review-size,reminders,prompts",
        "select[unowned_tasks_nudge]: ,Boss",
        "textarea[custom_instructions]",
        "textarea[preset_instructions]",
    ],
    form_plain: [
        "input[acf-flags](text)",
        "input[acf-model](text)",
        "input[acf-name](text)",
        "input[perms-shell-input](text)",
        "select[acf-agent-type]: claude,codex,agy,pi,opencode,hermes,terminal",
        "select[acf-model-select]",
        "select[acf-permission-mode]: default,plan,acceptEdits,auto,bypassPermissions,dontAsk",
        "select[acf-thinking]: ,low,medium,high,xhigh,max",
        "select[agent-preset-select]",
        "textarea[acf-prompt]",
    ],
    form_bare: [
        "input[acf-flags](text)",
        "input[acf-model](text)",
        "input[perms-shell-input](text)",
        "select[acf-agent-type]: claude,codex,agy,pi,opencode,hermes,terminal",
        "select[acf-model-select]",
        "select[acf-thinking]: ,low,medium,high,xhigh,max",
        "textarea[acf-prompt]",
    ],
    form_valued: [
        "input[acf-flags](text)",
        "input[acf-model](text)",
        "input[acf-name](text)",
        "input[perms-shell-input](text)",
        "select[acf-agent-type]: claude,codex,agy,pi,opencode,hermes,terminal",
        "select[acf-model-select]",
        "select[acf-permission-mode]: default,plan,acceptEdits,auto,bypassPermissions,dontAsk",
        "select[acf-thinking]: ,minimal,low,medium,high,xhigh",
        "select[agent-preset-select]",
        "textarea[acf-prompt]",
    ],
    form_sections: [
        "input[acf-flags](text)",
        "input[acf-model](text)",
        "input[acf-name](text)",
        "input[perms-shell-input](text)",
        "select[acf-N-preset]",
        "select[acf-agent-type.seg-source]: claude,codex,agy,pi,opencode,hermes,terminal",
        "select[acf-model-select]",
        "select[acf-permission-mode.seg-source]: default,plan,acceptEdits,auto,bypassPermissions,dontAsk",
        "select[acf-thinking.seg-source]: ,low,medium,high,xhigh,max",
        "textarea[prompt]",
    ],
    form_wizard: [
        "input[acf-flags](text)",
        "input[acf-model](text)",
        "input[perms-shell-input](text)",
        "select[acf-agent-type]: claude,codex,agy,pi,opencode,hermes,terminal",
        "select[acf-model-select]",
        "select[acf-permission-mode.seg-source]: default,plan,acceptEdits,auto,bypassPermissions,dontAsk",
        "select[acf-thinking.seg-source]: ,low,medium,high,xhigh,max",
        "textarea[prompt]",
    ],
    form_restart: [
        "input[acf-N-pick-radios](radio=agy)",
        "input[acf-N-pick-radios](radio=claude)",
        "input[acf-N-pick-radios](radio=codex)",
        "input[acf-N-pick-radios](radio=hermes)",
        "input[acf-N-pick-radios](radio=opencode)",
        "input[acf-N-pick-radios](radio=pi)",
        "input[acf-flags](text)",
        "input[acf-model](text)",
        "input[perms-shell-input](text)",
        "select[acf-agent-type]: claude,codex,agy,pi,opencode,hermes,terminal",
        "select[acf-model-select]",
        "select[acf-permission-mode.seg-source]: default,plan,acceptEdits,auto,bypassPermissions,dontAsk",
        "select[acf-thinking.seg-source]: ,low,medium,high,xhigh,max",
        "textarea[prompt]",
    ],
    form_member: [
        "input[acf-flags](text)",
        "input[acf-model](text)",
        "input[acf-name](text)",
        "input[perms-shell-input](text)",
        "select[acf-N-preset]",
        "select[acf-agent-type.seg-source]: claude,codex,agy,pi,opencode,hermes,terminal",
        "select[acf-model-select]",
        "select[acf-permission-mode.seg-source]: default,plan,acceptEdits,auto,bypassPermissions,dontAsk",
        "select[acf-thinking.seg-source]: ,low,medium,high,xhigh,max",
        "textarea[prompt]",
    ],
};

// the fields of an element, as sorted lines: tag[name, id or class](type): option values. A form's own counter in an id (acf-6-preset) is dropped. The model and preset lists are data
// (the built-in models, the team's presets), not fields: their options are not listed, the select itself is.
const FIELD_LIST = `(root) => [...root.querySelectorAll('input, select, textarea')].map(f => {
    const key = (f.getAttribute('name') || f.id || [...f.classList].filter(c => !/^(field|field-dense|is-|has-)/.test(c)).join('.') || f.getAttribute('aria-label') || '?').replace(/^acf-\\d+-/, 'acf-N-');
    const type = f.tagName === 'INPUT' ? '(' + (f.getAttribute('type') || 'text') + (f.type === 'radio' ? '=' + f.value : '') + ')' : '';
    const data = /model|preset/i.test(key + ' ' + (f.getAttribute('aria-label') || ''));
    const opts = f.tagName === 'SELECT' && !data ? ': ' + [...f.options].map(o => o.value).join(',') : '';
    return f.tagName.toLowerCase() + '[' + key + ']' + type + opts;
}).sort()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const TEAM = 'fields-team' + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const S = `(window.__coralStatic || '/static/')`;
    const got = {};
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: KNOWN_MODELS });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await osNeutralCli(ev, null); // the golden was written where Hermes is a CLI this computer does not have; a Windows server says it is not offered (#12398)
        const sub = await ev(`fetch('/api/board/${TEAM}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-${TEAM}' }) }).then(r => r.status)`);
        assert.ok(sub < 300);

        console.log('1. The Settings tab, every group');
        await ev(`import(${S} + 'team_settings_page.js').then(m => m.showTeamSettingsPage(${JSON.stringify(TEAM)}, { page: (document.getElementById('pin-host') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'pin-host' }))) })).then(() => true)`);
        await waitFor(`!!document.querySelector('#team-settings-workspace .sv[data-ready]')`, 'the Team settings', 15000);
        // the prompt texts are the agent docs', not this page's markup: their bodies are blanked so the golden does not move with them
        const snap = () => ev(`(${FIELD_LIST})(document.getElementById('team-settings-workspace')).map(l => l.split(${JSON.stringify(TEAM)}).join('TEAM').replace(/custom-[a-z0-9]+/g, 'custom-ID'))`); // a new preset's id is made per run
        got.settings_open = await snap();
        await ev(`document.querySelector('.preset-editor summary').click(); document.querySelector('.preset-new').click(); true`); // the presets editor with a new preset open
        await waitFor(`!!document.querySelector('.preset-editor input[name=preset_name]')`, 'the preset editor', 5000);
        await ev(`document.querySelector('#team-settings-workspace .settings-tab[data-section=prompts]').click(); true`); // the prompts group, once its inspection is in
        await waitFor(`!!document.querySelector('.prompt-inspection-role')`, 'the inspection', 15000);
        got.settings_presets_and_prompts = await snap();
        console.log('   ✓');

        console.log('2. The agent config form, every layout');
        const CASES = {
            plain: {},
            bare: { showPreset: false, showName: false, showAutoPermissions: false },
            valued: { value: { agentType: 'codex', model: 'gpt-x', name: 'Ada <b>', prompt: 'Be <i>brief</i>', flags: '--verbose', thinking: 'high', capabilities: { allow: ['Read', 'Bash'], deny: ['WebFetch'] } } },
            sections: { sections: true },
            wizard: { sections: true, wizard: true },
            restart: { sections: true, restart: true, restartName: 'Agent X', value: { agentType: 'claude' } },
            member: { sections: true, nameLabel: 'Member', value: { autoPermissions: 'plan' } },
        };
        await ev(`import(${S} + 'agent_config_form.js').then(m => { window.__acf = m; return true; })`);
        for (const [name, opts] of Object.entries(CASES)) {
            const id = 'acf-pin-' + name;
            await ev(`(() => { const d = document.createElement('div'); d.id = ${JSON.stringify(id)}; document.body.append(d); window.__acf.renderAgentConfigForm(${JSON.stringify(id)}, ${JSON.stringify(opts)}); return true; })()`);
            await waitFor(`document.getElementById(${JSON.stringify(id)}).dataset.acfModelClassifying !== 'true'`, `the ${name} form's model is classified`, 10000);
            // the launch agent pick's data-probed flag is set when its probe ends, a timing the markup does not depend on, so it is dropped (#9201); the form's model picker settles after its provider's models are read: the markup is taken once two reads 150 ms apart agree; the missing-CLI line and the model note ("the CLI didn't answer in time" once a 30 s listing gives up: a repeat on one server sees it from the sixth run on) are what a CLI says, not the form's markup
            // the form's model picker settles after its provider's models are read: the list is taken once two reads 150 ms apart agree
            got['form_' + name] = await ev(`(async () => { const el = document.getElementById(${JSON.stringify(id)}); let last = ''; for (let i = 0; i < 40; i++) { const now = JSON.stringify((${FIELD_LIST})(el)); if (now === last) return JSON.parse(now); last = now; await new Promise(r => setTimeout(r, 150)); } return JSON.parse(last); })()`); // sleep-ok: in-page settle, bounded
        }
        console.log('   ✓');

        if (process.env.FIELDS_DUMP || !FIELDS) { const out = JSON.stringify(got, null, 1); if (process.env.FIELDS_DUMP && process.env.FIELDS_DUMP !== '1') require('node:fs').writeFileSync(process.env.FIELDS_DUMP, out + '\n'); else console.log(out); if (!FIELDS) throw new Error('FIELDS is not filled in yet'); }
        else {
            assert.deepEqual(Object.keys(got), Object.keys(FIELDS), 'the same snapshots');
            for (const k of Object.keys(FIELDS)) assert.deepEqual(got[k], FIELDS[k], `${k}: a field was added, removed or renamed, or a select's options changed: if on purpose, update FIELDS (FIELDS_DUMP=1 prints them)`);
            console.log('PASS settings fields: ' + Object.keys(FIELDS).length + ' snapshots, ' + Object.values(FIELDS).reduce((n, l) => n + l.length, 0) + ' fields');
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
