import { importOnce } from './import_once.js';
import { isCloud } from './server_base.js';
import { state } from './state.js';
import { browserLocal } from './safe_storage.js';
const { TERMINAL_BACKEND_IDS, backendHint } = await importOnce('./terminal_backend.js');
const { drawPicker: drawTextSizePicker } = await importOnce('./text_size_picker.js', 'the text size control'); // drawn with the rows (task #26252); a lazy module is loaded through importOnce (import_hygiene)
export { TERMINAL_BACKEND_IDS, backendHint };
/* The main Settings' rows as fields (#7744, #7838): each group of the Settings dialog is a list of fields drawn by settings_view (the same rows as the team Settings), into the pane's own host. The ids are the contract
 * the dialog (settings_dialog.js) and the suites read and fill by, so each field keeps its id; the dialog's own load and Apply read the controls by id as before (the view has no load and no bar here). A group moves here
 * when its rows do: General first. */

const THEME_OPTIONS = [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }];
const AGENT_TYPE_OPTIONS = [{ value: 'claude', label: 'Claude' }, { value: 'agy', label: 'Antigravity (agy)' }, { value: 'codex', label: 'Codex' }, { value: 'pi', label: 'Pi' }, { value: 'opencode', label: 'OpenCode' }];

const GENERAL_FIELDS = [
    { key: 'theme', type: 'select', id: 'settings-theme', labelId: 'settings-theme-label', label: 'Theme', options: THEME_OPTIONS,
        action: { label: 'Customize theme', icon: 'palette', small: true, className: 'settings-theme-btn', setup: el => el.setAttribute('data-on-click', 'm-hide-settings-modal-then-show-theme-configurator') } },
    { key: 'text_size', type: 'custom', label: 'Text size', wide: true, render: slot => { drawTextSizePicker(slot); const load = () => importOnce('./text_size.js', 'the text size control').catch(() => {}); if (typeof IntersectionObserver !== 'function') { load(); return; } const io = new IntersectionObserver(seen => { if (seen.some(e => e.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: '200px' }); io.observe(slot); } }, // this browser's own: applied at once, nothing of it is saved on the server (#23921). The picker is drawn with the rows, so its late arrival no longer moves the rows under it (task #26252). The module that redraws an open terminal at a new size, text_size.js, is still fetched only when the field is near the view (task #24043)
    { key: 'row_size', type: 'custom', label: 'Row size', help: 'How every list draws its rows, on this computer. A phone always uses Normal.', render: slot => importOnce('./row_size.js', 'the row size control').then(m => m.drawPicker(slot)).catch(() => {}) },
    { key: 'default_agent_type', type: 'select', id: 'settings-agent-type', labelId: 'settings-agent-type-label', label: 'Default agent type', options: AGENT_TYPE_OPTIONS },
    { key: 'group_by_team', type: 'toggle', id: 'settings-group-by-team', label: 'Group agents by team', help: 'Teammates sit together under their team name.', setup: el => el.setAttribute('data-on-change', 'm-toggle-group-by-team') },
    { key: 'show_scrollbars', type: 'toggle', id: 'settings-show-scrollbars', label: 'Show scrollbars', help: 'Terminal and chat views.', default: true },
    { key: 'check_updates', type: 'toggle', id: 'settings-check-updates', label: 'Tell me when a new version is out', help: { text: '', more: 'A notice in this browser. Downloading and installing are under Updates.' } },
];

/** The alert kinds wait for Desktop alerts to be on (the dialog redraws its rows on every change, so the rule lives in the field, not only in the fill). */
const alertsOff = () => { const e = document.getElementById('settings-desktop-notify'); return !e || !e.checked; };

/** Through a Hub (#21268): where phone pushes are switched on. The switches below are this tab's own alerts and send no push; the Hub's own page (same origin, a plain link, no route of Coral's) holds the push switch. */
const HUB_PUSH_FIELD = { key: 'hub_push', type: 'notice', render: slot => { const t = document.createElement('span'), p = document.createElement('p'), a = document.createElement('a');
    t.className = 'sv-label'; t.textContent = 'Phone notifications'; p.className = 'sv-help'; a.className = 'sv-learn'; a.id = 'settings-hub-push'; a.href = '/account#push-panel'; a.textContent = 'Turn on in your Hub account'; p.append(a); slot.append(t, p); } };

const NOTIFICATIONS_FIELDS = [
    { key: 'notify_needs_input', type: 'toggle', id: 'settings-notify-needs-input', label: 'Show notifications in Coral', help: 'A message in Coral when an agent needs input.' },
    { key: 'desktop_notify', type: 'toggle', id: 'settings-desktop-notify', label: 'Desktop alerts',
        help: { text: 'An alert on this computer while this tab is in the background.', more: 'This browser only. Shows the agent and computer names (your OS may keep them in its notification history), never agent output. May duplicate a local alert.' } },
    // Why the switch above did not turn on (#10068): a browser that blocks alerts, or a permission box that was dismissed. Filled by settings_fill.js.
    { key: 'desktop_notify_blocked', type: 'notice', render: slot => { const p = document.createElement('p'); p.id = 'settings-desktop-blocked'; p.className = 'sv-help'; p.setAttribute('role', 'status'); p.hidden = true; slot.append(p);
        const t = document.createElement('button'); t.type = 'button'; t.id = 'settings-desktop-test'; t.className = 'btn btn-small'; t.textContent = 'Send a test alert'; t.hidden = true; slot.append(t); } }, // shown while the switch is on (walk 53, #17169)
    // This browser's own choices about those alerts (not saved on the server); they apply while Desktop alerts is on.
    { key: 'alert_needs_input', type: 'toggle', id: 'settings-alert-needs-input', label: 'Alert when an agent needs input', help: 'While this tab is open, with Desktop alerts on.', disabledWhen: () => alertsOff() },
    { key: 'alert_reply', type: 'toggle', id: 'settings-alert-reply', label: 'Alert when an agent finishes a reply', help: 'While this tab is open, with Desktop alerts on.', disabledWhen: () => alertsOff() },
    { key: 'alert_sound', type: 'toggle', id: 'settings-alert-sound', label: 'Play a sound with alerts', help: "Your computer's own alert sound.", disabledWhen: () => alertsOff() },
];

// Settings > Inbox (#12144): what reaches Needs you. Questions and decisions have no switch: they always reach you. Filled and read by settings_inbox.js.
const INBOX_FIELDS = [
    { key: 'inbox_always', type: 'notice', render: slot => { const p = document.createElement('p'); p.id = 'settings-inbox-always'; p.className = 'sv-help'; p.textContent = 'Questions and decisions always reach you: an agent waiting on a question, a permission or a plan, a goal or task proposal, a goal that looks done.'; slot.append(p); } },
    { key: 'inbox_kind_file', type: 'toggle', id: 'settings-inbox-file', label: 'Files for review', help: 'A file an agent wants you to read, approve or send back. Off: these files stay out of Needs you (find them in Files); turn it on again here.', default: true },
    { key: 'inbox_kind_done', type: 'toggle', id: 'settings-inbox-done', label: 'Finished requests', help: 'A note that a request of yours is finished, with what changed. Off: no note arrives; turn it on again here.', default: true },
    { key: 'inbox_kind_release', type: 'toggle', id: 'settings-inbox-release', label: 'Release summaries', help: 'One page per release: what is new and the known issues. Off: no summary arrives; turn it on again here.', default: true },
    { key: 'inbox_kind_decided', type: 'toggle', id: 'settings-inbox-decided', label: 'Decisions made for you', help: 'What the Orchestrator decided on your behalf, once a day. Off: no daily list; turn it on again here.', default: true },
    { key: 'inbox_kind_digest', type: 'toggle', id: 'settings-inbox-digest', label: 'Daily digest', help: 'What landed, is blocked and waits for you. Off: no daily page; turn it on again here.', default: true },
    { key: 'inbox_away', type: 'toggle', id: 'settings-inbox-away', label: 'While you were away', help: 'Finished work and idle agents.', default: true },
    { key: 'inbox_goal_closed', type: 'toggle', id: 'settings-inbox-goal-closed', label: 'Goals an agent closed', help: 'With Reopen. Off: no row.', default: false },
    { key: 'inbox_teams_title', type: 'heading', id: 'settings-inbox-teams-title', label: 'Included teams' },
    { key: 'inbox_teams', type: 'notice', render: slot => { const p = document.createElement('p'); p.className = 'sv-help'; p.textContent = 'The switches above apply to the teams ticked here; a team you untick has its optional kinds muted.'; const host = document.createElement('div'); host.id = 'settings-inbox-teams'; host.className = 'settings-inbox-teams'; slot.append(p, host); } },
    { key: 'inbox_digest_time', type: 'text', id: 'settings-inbox-digest-time', label: 'Time of the daily items', help: 'When the digest is made and the day\'s decisions are asked for, in 24-hour time.', default: '09:00', attrs: { inputmode: 'numeric', maxlength: '5', placeholder: '09:00', pattern: '([01][0-9]|2[0-3]):[0-5][0-9]', 'aria-label': 'Time of the daily items, HH:MM' } },
    { key: 'inbox_muted', type: 'notice', render: slot => { const p = document.createElement('p'); p.id = 'settings-inbox-muted'; p.className = 'sv-help'; p.setAttribute('role', 'status'); p.hidden = true; slot.append(p); } },
];

const FILES_FIELDS = [
    { key: 'artifact_preview_max_mb', type: 'select', id: 'settings-artifact-preview-max-mb', label: 'Largest artifact to preview', help: 'Larger files stay available to download. Reopen a preview after changing this limit.', default: '16', options: [2, 16, 32, 64].map(mb => ({ value: String(mb), label: `${mb} MB` })) },
    { key: 'file_search_mode', type: 'select', id: 'settings-file-search-mode', label: 'File search mode', help: 'How @ mentions and the file browser find files', options: [{ value: 'directory', label: 'Browse folders' }, { value: 'fuzzy', label: 'Match any part of a name' }] },
    { key: 'file_search_limit', type: 'select', id: 'settings-file-search-limit', label: 'File search limit', help: 'Max number of files returned in search results', default: '500',
        options: [{ value: '50', label: '50' }, { value: '100', label: '100' }, { value: '200', label: '200' }, { value: '500', label: '500' }, { value: '1000', label: '1,000' }] },
    { key: 'git_diff_mode', type: 'select', id: 'settings-git-diff-mode', label: 'Git diff mode', help: 'What to compare changed files against',
        options: [{ value: 'uncommitted', label: 'Since my last commit' }, { value: 'last_commit', label: 'In my last commit' }, { value: 'branch_point', label: 'Since I branched' }, { value: 'previous_commit', label: 'Last commit + uncommitted' }, { value: 'main_head', label: 'Compared with the main branch' }] },
    { key: 'git_poll_interval', type: 'select', id: 'settings-git-poll-interval', label: 'Git scan interval', help: { text: '', more: 'How often Coral rescans git for changed files. Scanning a large repository is slow \u2014 stretch this out, or turn it off and use the refresh button.' },
        options: [{ value: '30', label: 'Every 30 seconds' }, { value: '60', label: 'Every minute' }, { value: '120', label: 'Every 2 minutes' }, { value: '300', label: 'Every 5 minutes' }, { value: '600', label: 'Every 10 minutes' }, { value: '1800', label: 'Every 30 minutes' }, { value: '0', label: 'Off \u2014 refresh manually' }] },
];

// A live part of a group (filled by its own module, shown or hidden by it): moved from where the template holds it into its place among the rows.
const live = id => ({ key: `live_${id}`, type: 'notice', render: slot => { const el = document.getElementById(id); if (el) slot.append(el); } });
const px = n => ({ value: String(n), label: `${n}px` });
// The terminal backend and waking the agents (#3634, #3636): rows of this pane that terminal_backend.js fills and shows once it has read the status (never through Coral Hub).
// Settings > Terminal backend: tmux keeps agents running across Coral restarts but any agent can reach other agents' terminals through its socket; pty isolates agents, which end when Coral restarts.
const OS_NOTE = {
    mac: "macOS: with pty, other programs normally cannot reach Coral's terminals; with tmux they can, through the socket. Neither backend separates Coral from programs running with your full user rights; for that, run agents under a separate account.",
    linux: "Linux: with pty, a program running as you can still reach Coral's terminals through /proc today, so pty protects agents from tmux-style access, not from every program running as you.",
};
const osNote = () => (`${navigator.userAgentData?.platform || navigator.platform || ''}`.toLowerCase().includes('linux') ? OS_NOTE.linux : OS_NOTE.mac);
const TERMINAL_BACKEND_FIELDS = [
    { key: 'terminal-backend', type: 'select', id: 'tb-choice', labelId: 'tb-choice-label', label: 'Terminal backend',
        helpTextClass: 'tb-hint', helpOf: backendHint, help: { text: "Agents keep running when you quit Coral, and can reach each other's terminals.", about: 'the terminal backends', more: [
            "tmux: Agents keep running when Coral restarts, upgrades or crashes, and Coral picks them up again afterwards. Coral keeps its terminals in a tmux server whose socket sits in your Coral data folder. Any agent, and any other program running as you, can find that socket and read or type into other agents' terminals. Choose this if you restart or upgrade Coral often.",
            'pty: Coral holds each terminal itself, so there is no shared socket for an agent to use against another agent. The price: agents end whenever Coral restarts, upgrades or crashes (Coral puts them to sleep first when it stops cleanly, and marks them asleep at the next start after a crash). When Coral starts again it wakes them one at a time (not if Coral has restarted several times in a row; up to the number set below; more after you confirm; you can turn this off), and they resume their conversation, but a tool that was running is not continued.',
            osNote()].join('\n\n') },
        options: [{ value: 'tmux', label: 'Keep agents running when Coral restarts (tmux)' }, { value: 'pty', label: 'Put agents to sleep when Coral restarts (pty, default)' }] },
    { key: 'tb_fixed', type: 'custom', id: 'tb-fixed', label: 'Terminal backend', render: slot => slot.append("Agents run in Coral's terminals (pty), the only backend here. They stop when Coral quits and wake next time."),
        help: { text: '', more: 'This Coral runs agents in its own terminals (pty), the only backend here (no tmux on this system). Agents end when Coral restarts or upgrades; when it starts again Coral wakes them (up to the number set below; more after you confirm; you can turn this off), and they resume their conversation.' } },
    { key: 'tb_now', type: 'custom', id: 'tb-now', label: 'Running now', render: () => {} },
    { key: 'tb_pending', type: 'notice', render: slot => { const p = document.createElement('p'); p.id = 'tb-pending'; p.className = 'sv-help'; p.setAttribute('role', 'status'); slot.append(p); } }, // always in the page, only its text changes: a status that appears with its words is often not read
    { key: 'auto_wake_after_restart', type: 'toggle', id: 'tb-autowake-on', label: 'Wake agents after a restart',
        help: { text: 'Resumes what was running when Coral stopped.', more: 'Coral wakes them one at a time when it starts, and they resume their conversation with the permissions they ran with, including an agent that bypassed permissions. More than the number below: Coral asks first. Agents you put to sleep stay asleep.' } },
    { key: 'auto_wake_cap', type: 'number', id: 'tb-autowake-cap', label: 'Wake up to', unit: 'agents without asking', min: 1, max: 50, step: 1, default: 8, attrs: { inputmode: 'numeric' } },
];
const TERMINAL_FIELDS = [
    { key: 'terminal_display_title', type: 'heading', id: 'settings-terminal-display-title', label: 'Display' },
    { key: 'terminal_font_size', type: 'select', id: 'settings-terminal-font-size', labelId: 'settings-terminal-font-size-label', label: 'Terminal font size', default: '13', options: [10, 11, 12, 13, 14, 16, 18].map(px) },
    { key: 'terminal_scrollback', type: 'select', id: 'settings-terminal-scrollback', labelId: 'settings-terminal-scrollback-label', label: 'Terminal scrollback', default: '20000',
        options: [{ value: '1000', label: '1,000 lines' }, { value: '5000', label: '5,000 lines' }, { value: '10000', label: '10,000 lines' }, { value: '20000', label: '20,000 lines' }, { value: '50000', label: '50,000 lines' }, { value: '100000', label: 'Unlimited (100k)' }] },
    { key: 'fit_pane_width', type: 'toggle', id: 'settings-fit-pane-width', label: 'Fit pane width', help: { text: '', more: 'With the tmux backend, the terminal takes the size of this browser window.' } },
    { key: 'terminal_backend_title', type: 'heading', id: 'settings-terminal-backend-title', label: 'Backend' },
    ...TERMINAL_BACKEND_FIELDS,
    live('settings-tools-folder-dl'), live('settings-engine-more'),
];

const PERMISSION_OPTIONS = [{ value: '', label: 'Not set (Auto)' }, { value: 'default', label: 'Default' }, { value: 'plan', label: 'Plan' }, { value: 'acceptEdits', label: 'Accept edits' }, { value: 'auto', label: 'Auto' }, { value: 'bypassPermissions', label: 'Bypass permissions (turns off safety checks)' }, { value: 'dontAsk', label: "Don't ask" }];
const THINKING_OPTIONS = [{ value: '', label: "Each agent's own default" }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'xhigh', label: 'Extra high' }, { value: 'max', label: 'Max' }];
// The levels Coral passes to each CLI (agentmodels/thinking.go, #4969): a type with none (Gemini, terminal) has no row. Pinned to the Go table by settings_orchestrator_defaults.test.mjs.
const THINKING_LEVELS = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'], agy: ['low', 'medium', 'high', 'xhigh', 'max'], pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] };
const LEVEL_WORD = { minimal: 'Minimal', off: 'Off', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const thinkingOptions = (type, empty) => [{ value: '', label: empty }, ...THINKING_LEVELS[type].map(v => ({ value: v, label: LEVEL_WORD[v] }))];
// Workers' thinking for the types that take levels (Claude's row is the first one, kept as it was), and the Orchestrator's model and thinking for each (#13899): empty means the same as the workers.
const workersThinking = (type, label) => ({ key: `default_thinking_${type}`, type: 'select', id: `settings-default-thinking-${type}`, label: `${label} default thinking`, options: thinkingOptions(type, "Each agent's own default"), attrs: { 'aria-label': `${label} default thinking` } });
const orchestratorModel = (type, label) => ({ key: `default_orchestrator_model_${type}`, type: 'text', id: `settings-orchestrator-model-${type}`, label: `${label} Orchestrator model`, placeholder: 'Same as workers',
    attrs: { autocomplete: 'off', 'aria-label': `${label} Orchestrator model` }, setup: el => el.classList.add('settings-mono-input') });
const orchestratorThinking = (type, label) => ({ key: `default_orchestrator_thinking_${type}`, type: 'select', id: `settings-orchestrator-thinking-${type}`, label: `${label} Orchestrator thinking`, options: thinkingOptions(type, 'Same as workers'), attrs: { 'aria-label': `${label} Orchestrator thinking` } });
// One default-model row: the text box with the model list of its provider (filled by the dialog's model fetch into the datalist).
const modelRow = (provider, label) => ({ key: `default_model_${provider}`, type: 'text', id: `settings-default-model-${provider}`, label, placeholder: 'Leave blank for none',
    attrs: { list: `settings-models-${provider}`, autocomplete: 'off', 'aria-label': `${label} default model` }, setup: el => { el.classList.add('settings-mono-input'); const dl = document.createElement('datalist'); dl.id = `settings-models-${provider}`; el.after(dl); } });
const helpLine = (text, more) => ({ text, more }); // a visible one-line description, with the longer note behind the (i) (#10074)
const moreOnly = (text, more) => ({ text: '', more: more ? `${text} ${more}` : text }); // the line is one click away, not on the screen: the Agents pane stays under its word budget (#10074 had put one under every row)

// One CLI path row: the path (mono, spell check off) with the verify result cli_dialogs.js writes under it.
const CLI_NAMES = { agy: ' (Antigravity)', pi: ' (the Pi coding agent)' }; // what the program is where the command's name does not say (#10481, Beta); the field asks for its full path (#10735)
// Concrete examples use the install folders also searched by windowsCommonDirs.
const WINDOWS_CLI_PATHS = {
    claude: 'C:\\Users\\you\\.local\\bin\\claude.exe',
    codex: 'C:\\Users\\you\\AppData\\Roaming\\npm\\codex.cmd',
    agy: 'C:\\Users\\you\\AppData\\Local\\agy\\bin\\agy.exe',
    gemini: 'C:\\Users\\you\\AppData\\Local\\agy\\bin\\agy.exe',
    pi: 'C:\\Users\\you\\AppData\\Roaming\\npm\\pi.cmd',
};
const cliPath = (type, label) => ({ key: `cli_path_${type}`, type: 'path', id: `settings-cli-path-${type}`, label: `${label} CLI path`, placeholder: `Full path, e.g. ${/^win/i.test(navigator.userAgentData?.platform || navigator.platform) ? (WINDOWS_CLI_PATHS[type] || `C:\\Users\\you\\.local\\bin\\${type}.exe`) : `/usr/local/bin/${type}`}${CLI_NAMES[type] || ''}`, live: [`cli-result-${type}`], setup: el => el.classList.add('settings-mono-input') });

const claudeThinking = { key: 'default_thinking_claude', type: 'select', id: 'settings-default-thinking-claude', label: 'Default thinking', options: THINKING_OPTIONS, attrs: { 'aria-label': 'Claude default thinking' },
    help: moreOnly('How hard Claude thinks before it answers, when a launch does not say.', 'How much Claude thinks before it answers, for agents launched with no choice of their own. A model that does not take a level uses the nearest one it does.') };

// Settings > Providers (ST4): one card per provider, the rows that used to be spread over Defaults. A provider that is not installed folds to one line, "Set up Codex" (settings_providers.js, which draws it after the check of that CLI answers); every row keeps its id.
const CODEX_TRUST_HOOKS = { key: 'codex_trust_hooks', type: 'toggle', id: 'settings-codex-trust-hooks', label: "Skip Codex's review of Coral's hooks", help: helpLine('Turns off a safety check: Codex will not ask you to review Coral\'s hooks.', "Codex asks you to review new hooks before it runs them, because a trusted hook runs outside its sandbox. When this is on, Coral trusts its own hooks, and only those exact commands, for each Codex agent it launches, so the agent starts without that question; your own hooks and a repository's still ask. Plugin hooks follow the trusted-publishers list below. Off, Codex asks about Coral's hooks. Applies to Codex agents launched after the change, and can only be changed on this computer.") };
const PROVIDER_CARDS = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['pi', 'Pi'], ['opencode', 'OpenCode']];
const providerCard = (type, name) => [
    { key: `provider_${type}`, type: 'heading', card: true, provider: type, id: `settings-provider-${type}`, label: name },
    ...(type === 'opencode' ? [] : [
        { ...modelRow(type, name), label: 'Default model', help: moreOnly(type === 'claude' ? 'Pick one, or type any model id.' : 'Pick one, or type any model id; leave it blank for the CLI\'s own.') },
        type === 'claude' ? { ...claudeThinking, label: 'Default thinking' } : { ...workersThinking(type, name), label: 'Default thinking', options: thinkingOptions(type, 'Default (recommended)') },
    ]),
    { key: `provider_advanced_${type}`, type: 'heading', fold: true, id: `settings-provider-advanced-${type}`, label: type === 'opencode' ? 'Advanced' : type === 'codex' ? 'Advanced (5)' : 'Advanced (3)' },
    ...(type === 'opencode' ? [] : [
        { ...orchestratorModel(type, name), label: 'Orchestrator model' },
        { ...orchestratorThinking(type, name), label: 'Orchestrator thinking' },
    ]),
    { ...cliPath(type, name), label: 'CLI path', attrs: { 'aria-label': `${name} CLI path` } },
    ...(type === 'codex' ? [CODEX_TRUST_HOOKS] : []),
];
const PROVIDERS_FIELDS = [
    { key: 'default_models_notice', type: 'notice', render: slot => { slot.innerHTML = '<span id="settings-default-models-notice" class="settings-hint" role="status"></span>'; } },
    ...PROVIDER_CARDS.flatMap(([type, name]) => providerCard(type, name)),
    { key: 'providers_no_default', type: 'notice', render: slot => { const n = document.createElement('span'); n.id = 'settings-providers-no-default'; n.className = 'sv-help'; n.textContent = 'OpenCode and Hermes use their own model configuration. If OpenCode is missing, use Set up OpenCode or Install OpenCode on its Providers card first. Then choose its model in New agent or add a custom model below.'; slot.append(n); } }, // New agent offers six providers; a default model is kept for four (#16599, walk 25 D10)
    { key: 'providers_tools', type: 'heading', id: 'settings-providers-tools', label: 'Custom models' },
    { key: 'custom_models', type: 'custom', id: 'settings-custom-models', wide: true, label: 'Custom models', help: moreOnly('Model ids are passed to the CLI as they are written here.', "They appear in every model picker, including the one that switches a running agent's model."), // the list and its form: custom_models.js draws them and shows the row once the server has the route
        render: slot => slot.classList.add('settings-custom-models') },
    live('verify-all-btn'),
];

const AGENTS_FIELDS = host => [
    { key: 'custom_modes', type: 'custom', id: 'settings-custom-modes', wide: true, label: 'Custom permission modes', help: moreOnly('A mode is the flags the CLI is started with, one per line.', 'Custom modes appear after the built-in ones wherever a permission mode is chosen. Coral only accepts the permission flags of each CLI, and checks them again at every launch.'), // the list and its form: custom_modes.js draws them and shows the row once the server has the route (#15950)
        render: slot => slot.classList.add('settings-custom-models') },
    { key: 'agents_defaults', type: 'heading', id: 'settings-agents-defaults', label: 'Defaults' }, // the section's own name again: a phone does not draw it (settings_view.css, task #26252)
    { key: 'permission_mode', type: 'select', id: 'settings-permission-mode', wide: true, labelId: 'settings-permission-mode-label', label: 'Default permission mode', options: PERMISSION_OPTIONS,
        help: { text: 'Everything; safety checks on Claude only.', about: 'Default permission mode', docs: { topic: 'how-do-i', answer: 'What the permission modes allow' } }, helpTextClass: 'perm-mode-desc',
        setup: el => { el.setAttribute('data-on-change', 'm-perm-mode-describe'); const warn = document.createElement('span'); warn.className = 'perm-mode-warn sv-help'; warn.hidden = true; warn.textContent = 'Agents cannot start workers in this mode.'; el.closest('.sv-row').querySelector('.sv-text').append(warn); } }, // the line under the select is the chosen mode's meaning, said once; the three modes side by side are the row's More (#10266, after #10000)
    { key: 'working_dir', type: 'text', id: 'settings-working-dir', label: 'Default working directory', help: moreOnly('New agents start here.'), placeholder: host.dataset.coralRoot || '', attrs: { 'data-coral-root': host.dataset.coralRoot || '' } },
    { key: 'agents_behaviour', type: 'heading', id: 'settings-agents-behaviour', label: 'Behaviour' },
    { key: 'auto_resume', type: 'toggle', id: 'settings-auto-resume', label: 'Resume after API errors', help: moreOnly('Resumes agents automatically.', "When an agent's CLI stops on a rate limit, an overload or another API error, Coral wakes it again after about 2, then 5, then 15 minutes, and stops trying after the third. Waking the agent yourself starts the count again.") },
    { key: 'auto_resume_at_limit_reset', type: 'toggle', id: 'settings-auto-resume-limit', label: 'Resume at limit reset', help: moreOnly('Off by default. Agents a usage limit stopped carry on when it lifts; exited agents stay asleep.') },
    { key: 'auto_sleep', type: 'toggle', id: 'settings-auto-sleep', label: 'Auto-sleep' }, // no help line: the Agents tab is at its word budget; what it does is in the release notes and the line Coral posts the first time it sleeps one (#12111)
    { key: 'auto_sleep_idle_minutes', type: 'number', id: 'settings-auto-sleep-minutes', label: 'After', unit: 'min', min: 15, max: 1440, step: 5, default: 60, attrs: { inputmode: 'numeric', 'aria-label': 'Minutes idle before an agent is put to sleep' } },
    { key: 'auto_goals', type: 'toggle', id: 'settings-auto-goals', label: "Name each agent's goal", help: helpLine('Off by default. Uses your Claude.', "Coral asks Claude Code's smallest model (Haiku) for a short goal line for each agent, from your requests only: once when the agent first answers, then for a new request at most every 30 minutes. Each one is a short call made with your Claude Code account (about 1,300 input tokens). Coral makes none until you turn this on; while off, the goal shows your first prompt.") },
    { key: 'agent_low_priority', type: 'toggle', id: 'settings-agent-low-priority', label: 'Run agents at lower priority', help: moreOnly('Keeps Coral responsive.', 'Agents and everything they start (builds, test runs) run below Coral itself (nice +10 on Mac and Linux, below normal on Windows), so the dashboard, Coral Hub and your own apps stay quick while agents use every CPU. It changes scheduling only, never what an agent may do. Applies to agents started after the change.') },
    { key: 'agents_team', type: 'heading', id: 'settings-agents-team', label: 'Team and board' },
    { key: 'board_auto_attach', type: 'toggle', id: 'settings-board-auto-attach', label: 'Attach files linked in posts', help: moreOnly('Saves an image or Markdown file an agent links in a post, so the team can open it.', "When on, an agent's own board post that links a local image (png, jpg, gif, webp) or Markdown file changed in the last day has it stored as an artifact, so the team and Coral Hub can open it. When off, links stay as written and agents upload with coral-agent artifact upload.") },
    { key: 'nudge_claude_artifacts', type: 'toggle', id: 'settings-nudge-claude-artifacts', label: 'Coral artifact reminders', help: moreOnly('Asks an agent to publish to Coral when it publishes to claude.ai.', 'When an agent publishes to claude.ai, Coral types one note into its terminal asking for a Coral artifact instead (coral-agent artifact upload) and a link to it. Once per artifact; Coral never uploads or posts for the agent. When off, nothing is typed.') },
    { key: 'board_health_monitor', type: 'toggle', id: 'settings-board-health-monitor', label: 'Team health checks', help: 'Applies to every team; each team still turns its own check on in Team settings. Takes effect after Coral restarts.' }, // the operator's own sentence, kept on the screen (#8497)
    { key: 'agents_experimental', type: 'heading', id: 'settings-agents-experimental', label: 'Experimental' },
    { key: 'gdoc_share', type: 'toggle', id: 'settings-gdoc-share', label: 'Google sharing (experimental)', help: moreOnly('Off until you turn it on: share a Markdown file to a Google Doc. Mac only.') },
    { key: 'launch_in_worktree', type: 'toggle', id: 'settings-launch-in-worktree', label: 'Enable launch into git worktree (experimental)', help: moreOnly('Experimental, and off until you turn it on: a team can then be launched into its own git worktree.') },
    { key: 'agents_tools', type: 'heading', id: 'settings-agents-tools', label: 'Tools' },
    live('settings-prompts-live'),
];

export const CLEANUP_FIELDS = [
    { key: 'artifact_store_max', type: 'number', id: 'settings-artifact-store-max', label: 'Artifact store limit', unit: 'GiB', min: 0, step: 1, compact: true, live: ['settings-artifact-store-size', { id: 'settings-storage-breakdown', wide: true }],
        help: { text: 'The most space stored artifacts may take.', more: "Above it, agents' new uploads are refused until you delete some (Team Artifacts > Delete). 0 means no limit. Saved task and session diffs aren't counted." } },
    { key: 'received_max', type: 'number', id: 'settings-received-max', label: 'Received files limit', unit: 'GiB', min: 0, step: 1, compact: true, live: ['settings-received-size', 'settings-received-unlisted'],
        help: { text: 'The most space received files may take.', more: "Files sent to this computer by other teams and Corals. Above it, new received files are refused; nothing is deleted, and your agents' own uploads are not affected. The default is 2; 0 means no limit." } },
    { key: 'free_space', type: 'heading', label: 'Free space' },
    { key: 'prune_days', type: 'number', id: 'settings-prune-days', label: 'Older than', unit: 'days', min: 1, max: 3650, step: 1, default: 14, compact: true,
        help: { text: '', more: 'Prune deletes saved diffs of finished tasks and stopped sessions, and artifacts nothing links, older than the days you choose. Shrink rewrites saved diffs of finished tasks without secrets, dot-files, binaries and big files (the code changes stay). Kept artifacts and anything still linked are never touched. Each shows what it would do first.' } },
    { key: 'prune_kind', type: 'select', id: 'settings-prune-kind', label: 'What to prune', default: 'diffs', options: [{ value: 'diffs', label: 'Saved diffs' }, { value: 'objects', label: 'Unlinked artifacts' }, { value: 'all', label: 'Both' }] },
    live('settings-storage-actions'),
    { key: 'retention_enabled', type: 'toggle', id: 'settings-retention-enabled', label: 'Prune every hour', live: ['settings-retention-status', 'settings-retention-review'],
        help: { text: '', more: 'Does the same as Prune by itself, once an hour. After you turn it on, nothing is removed until you review what it would do, or 24 hours later; each run frees at most 2 GiB.' } },
    { key: 'terminal_logs', type: 'heading', id: 'settings-terminal-logs-title', label: 'Terminal logs', help: { text: 'Kept after an agent is stopped.', more: "Each agent's terminal output stays in the logs folder of Coral's data folder. Deleting removes the logs of agents that have ended; the log of a live, sleeping or archived agent is never touched." } },
    live('settings-terminal-logs-status'),
    live('settings-terminal-logs-delete'),
    { key: 'examples', type: 'heading', id: 'settings-examples-title', label: 'Examples', help: { text: 'The example job and workflow Coral added to Automations.', more: 'They are there to show what Automations does. Removing them deletes only those; your own jobs and workflows stay.' } },
    live('settings-examples-status'),
    live('settings-examples-remove'),
    { key: 'message_search', type: 'heading', id: 'settings-message-search-title', label: 'Board message search', help: { text: 'An index that makes a search of board messages faster.', more: 'On by default. It takes disk, about 0.6 times the text of the messages, and is built in the background after Coral starts: a search reads every message until it is ready. To turn it off, start Coral with CORAL_BOARD_SEARCH_INDEX=off; the index is then dropped.' } },
    live('settings-message-search-status'),
    { key: 'worktrees', type: 'heading', id: 'wt-title', label: 'Kept worktrees', help: { text: 'Kept because they still hold your work.', more: 'Git worktrees Coral made for teams and jobs and kept when they stopped. Remove one when you no longer need it: Coral never forces a removal, so unsaved changes or unmerged commits keep it.' } },
    { key: 'worktrees_list', type: 'notice', render: slot => { slot.id = 'settings-worktrees-row'; const el = document.getElementById('settings-worktrees-live'); if (el) slot.append(el); } },
    { key: 'local_backup', type: 'heading', id: 'settings-local-backup-title', label: 'Local backup' },
    live('settings-local-backup'),
    { key: 'dropbox_backup', type: 'notice', render: slot => { slot.id = 'settings-dropbox-row'; const el = document.getElementById('settings-dropbox'); if (el) slot.append(el); } },
    { key: 'google_signin', type: 'notice', render: slot => { slot.id = 'settings-google-row'; const el = document.getElementById('settings-google'); if (el) slot.append(el); } },
];

// The API key's line (#8460): the key (masked, read only; security_settings.js and settings_machine.js fill it) with Show, Copy and the Mobile QR beside it (under it where the panel is narrow). Drawn here, with the component's own line class.
const apiKeyLine = slot => {
    const mk = (tag, cls, attrs = {}, text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text) e.textContent = text; return e; };
    const line = mk('div', 'sv-ctl-line', { id: 'settings-api-key-live' });
    const input = mk('input', 'field field-dense sv-input settings-mono-input', { type: 'password', id: 'settings-api-key', readonly: '', autocomplete: 'off', placeholder: 'Loading...', 'aria-label': 'Coral API key' });
    const show = mk('button', 'btn btn-small settings-copy-btn', { type: 'button', id: 'settings-api-key-show', 'aria-pressed': 'false' }, 'Show'); show.hidden = true;
    const copy = mk('button', 'btn btn-small settings-copy-btn', { type: 'button', id: 'settings-api-key-copy' }, 'Copy'); copy.disabled = true;
    const signin = mk('button', 'btn btn-small', { type: 'button', id: 'settings-api-key-signin' }, 'Sign in'); signin.hidden = true;
    signin.addEventListener('click', () => { location.assign('/auth?return_to=' + encodeURIComponent(location.pathname)); });
    const qr = mk('button', 'btn btn-small', { type: 'button', title: 'Show QR code for mobile connection' });
    qr.setAttribute('data-on-click', 'm-show-mobile-connect-modal');
    const icon = mk('span', 'material-icons sv-ctl-icon', { 'aria-hidden': 'true' }, 'qr_code_2'); qr.append(icon, ' Mobile QR');
    line.append(input, show, copy, signin, qr); slot.append(line);
};

// The agents' CLI accounts, one row (#10526 Claude, #11293 Pi, #11320, #16714 Sign in buttons): who the agents sign in as is each CLI's own login, so Check asks the CLIs
// (GET /api/system/cli-check?type=<cli>&signin=1) and each line says signed in, not signed in, or that it could not tell. A line per provider, one Check for all. Where the CLI
// has a supported local login (Claude: claude auth login), a Sign in button starts it on this computer (POST /api/system/cli-signin?type=<cli>); through the Hub (isCloud) the
// button is not shown and the text says to sign in on the computer. Pi's login is interactive (start pi and run /login), so it gets the instruction text, not a button.
const ACCOUNTS = [{ cli: 'claude', name: 'Claude', canSignIn: true }, { cli: 'pi', name: 'Pi', canSignIn: false, notSignedIn: 'start pi and run /login' }, { cli: 'opencode', name: 'OpenCode', canSignIn: true }];
const accountsLines = slot => {
    const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    const cloud = isCloud();
    const KEPT = 'coral-accounts-last-check'; // the last answer of Check, shown when Settings opens again (#17345, walk 65 F7): a line with no status read as unchecked
    const kept = () => { try { return JSON.parse(browserLocal.get(KEPT) || '{}') || {}; } catch { return {}; } };
    const remember = (cli, signedIn, provider) => browserLocal.set(KEPT, JSON.stringify({ ...kept(), [cli]: { signedIn, provider, at: Date.now() } }));
    const paint = (a, signedIn, provider, at) => {
        const to = provider ? ` to ${provider}` : '', when = at ? `, last checked ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
        if (signedIn === true) { a.status.textContent = `Signed in${to}${when}`; a.signIn.hidden = true; }
        else if (signedIn === false) { a.status.textContent = (cloud ? `Not signed in${to} (sign in on the computer that runs Coral)` : a.canSignIn ? `Not signed in${to}` : `Not signed in${to}: ${a.notSignedIn}`) + when; a.signIn.hidden = cloud || !a.canSignIn; }
        else { a.status.textContent = `Could not tell if ${a.name} is signed in`; }
    };
    const lines = ACCOUNTS.map(a => {
        const line = mk('div', 'sv-ctl-line account-line'), status = mk('span', 'settings-hint');
        status.id = `settings-${a.cli}-account-status`; status.setAttribute('role', 'status');
        const signIn = mk('button', 'btn btn-small'); signIn.type = 'button'; signIn.textContent = 'Sign in';
        signIn.setAttribute('aria-label', `Sign in to ${a.name}`); signIn.hidden = true;
        signIn.addEventListener('click', async () => {
            signIn.disabled = true; status.textContent = 'Starting sign-in...';
            try {
                const r = await fetch(`/api/system/cli-signin?type=${a.cli}`, { method: 'POST', cache: 'no-store' });
                const j = r.ok ? await r.json() : {};
                status.textContent = j.started ? (j.session_name ? 'Sign-in started: complete it in the terminal, then Check' : 'Sign-in started: complete it in the browser that opened, then Check') : j.message || 'Could not start sign-in';
                if (j.started && j.session_name) { window.hideSettingsModal(true); (await importOnce('./sessions.js')).selectLiveSession(j.session_name, 'terminal', j.session_id).catch(() => {}); }
            } catch { status.textContent = 'Could not start sign-in'; }
            signIn.disabled = false;
        });
        line.append(mk('span', 'account-name', a.name), status, signIn); slot.append(line);
        return { ...a, status, signIn };
    });
    const last = kept(); for (const a of lines) { const k = last[a.cli]; if (k && typeof k.signedIn === 'boolean') paint(a, k.signedIn, k.provider || '', k.at || 0); }
    const row = mk('div', 'sv-ctl-line'), check = mk('button', 'btn btn-small', 'Check');
    check.type = 'button'; check.id = 'settings-accounts-check'; check.setAttribute('aria-label', 'Check provider sign-in');
    let busy = false;
    check.addEventListener('click', async () => {
        if (busy) return;
        busy = true; check.setAttribute('aria-disabled', 'true');
        await Promise.all(lines.map(async a => {
            a.status.textContent = 'Checking...';
            let signedIn, provider = '';
            try { const r = await fetch(`/api/system/cli-check?type=${a.cli}&signin=1&source=settings_check`, { cache: 'no-store' }); if (r.ok) { const d = await r.json(); signedIn = d.signed_in; provider = typeof d.provider === 'string' ? d.provider : ''; } } catch { /* said as could not tell */ }
            paint(a, signedIn, provider, 0);
            if (typeof signedIn === 'boolean') remember(a.cli, signedIn, provider);
        }));
        busy = false; check.removeAttribute('aria-disabled');
    });
    row.append(check); slot.append(row);
};

export const SECURITY_FIELDS = [
    { key: 'security_access_title', type: 'heading', id: 'settings-security-access-title', label: 'Access' },
    { key: 'api_key', type: 'custom', id: 'settings-api-key-group', label: 'Coral API key', render: slot => apiKeyLine(slot) },
    { key: 'accounts', type: 'custom', id: 'settings-accounts', label: 'Accounts', help: moreOnly("Agents sign in through each CLI's own login, not a key stored in Coral. Sign in starts the login on this computer (Claude opens a browser); Check asks the CLIs now. Pi signs in per provider and says which one."), render: slot => accountsLines(slot) },
    live('settings-security'),
    { key: 'security_data_title', type: 'heading', id: 'settings-security-data-title', label: 'Data and privacy' },
    { key: 'database_encryption', type: 'select', id: 'settings-database-encryption', labelId: 'settings-database-encryption-label', label: 'Database encryption', live: ['settings-database-encryption-status'], visibleWhen: () => { const e = document.getElementById('settings-database-encryption'); return !e || e.dataset.unsupported !== '1'; }, disabledWhen: () => { const e = document.getElementById('settings-database-encryption'); return !!e && e.dataset.locked === '1'; },
        help: { text: 'Applies after restart.', more: 'Official release builds store plain SQLite databases and hide this row; SQLCipher database encryption is an opt-in source-build option (-tags sqlcipher,fts5). Coral never stores a database password in browser storage, URLs, logs, or ordinary settings.' },
        options: [{ value: 'disabled', label: 'Off (plaintext database)' }, { value: 'key_file', label: 'Local key file (~/.coral/.db_key)' }, { value: 'password', label: 'Password at startup' }] },
    { key: 'telemetry_enabled', type: 'toggle', id: 'settings-telemetry-enabled', label: 'Usage analytics', help: { text: 'Anonymous product events only, no prompts.', more: 'No prompts, transcripts or secrets are sent.' } }, // the promise stays in the line ("no prompts"); the full exclusion is behind Learn more, so the pane stays under its word budget (#10698, #10705)
    { key: 'install_id', type: 'custom', id: 'settings-install-id-group', label: 'Install ID', live: ['settings-telemetry-install-hint', 'settings-telemetry-install-status'], render: slot => { const el = document.getElementById('settings-telemetry-install-box'); if (el) slot.append(el); } },
    { key: 'debug_input_log', type: 'toggle', id: 'settings-debug-input-log', label: 'Record what Coral types (debug)', disabledWhen: () => { const e = document.getElementById('settings-debug-input-log'); return !!e && e.dataset.locked === '1'; }, live: ['settings-debug-input-log-status', { id: 'settings-debug-input-log-delete', describes: false }], help: { text: '', more: 'Saves everything Coral sends to agent terminals, including anything typed or pasted, such as passwords. For troubleshooting only: turn it off afterwards. Applies immediately.' } },
];

export const NETWORK_FIELDS = [
    // the first group (#25097, from #10481): one plain way to use Coral from a phone; Coral Hub's status follows; the expert parts (Remote access and TLS, the setup code, self-hosted Hub keys, Manage other computers) are in one closed Advanced fold at the end
    { key: 'net_phone_title', type: 'heading', id: 'net-phone-title', label: 'Open Coral on your phone' }, live('net-group-phone'),
    // the groups of this pane (#8491): a title drawn by settings_view (the sections are labelled by it) and the group's body, a part of the page its own module fills and shows or hides (the row and its title leave with it, settings_view.css)
    { key: 'net_hub_title', type: 'heading', id: 'net-hub-title', label: 'Coral Hub' }, live('net-group-hub'), live('about-section'),
    { key: 'net_advanced', id: 'net-advanced', type: 'heading', label: 'Advanced', fold: true },
    { key: 'remote_access', type: 'toggle', id: 'settings-remote-access-enabled', labelId: 'net-access-title', label: 'Remote access', live: ['settings-remote-access-status', 'net-remote-note'],
        help: { text: 'Remote control of agents and files; unencrypted unless TLS is on.', more: 'They can also change settings. TLS is on when Coral was started with --tls-cert and --tls-key, or when you reach it through Coral Hub. A device needs your password or API key.' } },
    live('net-group-setup'), live('net-group-keys'),
    { key: 'hub_mode', type: 'toggle', id: 'settings-hub-mode-enabled', labelId: 'settings-hub-mode-label', label: 'Manage other computers', live: ['settings-hub-mode-status', 'settings-hub-mode-restart'],
        help: { text: 'Adds Computers; anyone signed in controls every added computer.', more: "It uses this Coral's own address, port and sign-in: the API key from other computers, and Remote access above for who can reach it. Nothing new listens. Turning it off keeps the computers you added." } },
];

const HELP_LINES = {
    check_updates: 'Shows a notice in this browser.',
    git_poll_interval: 'How often Coral checks Git for changed files.',
    fit_pane_width: 'Sizes the tmux terminal to this browser window.',
    tb_fixed: 'Agents run in terminals held by this Coral.',
    custom_models: 'Model ids are passed to the CLI as written.',
    working_dir: 'New agents start here.',
    default_thinking_claude: 'How much Claude thinks before it answers.',
    board_auto_attach: 'Stores recent local images and Markdown documents so teammates can open them.',
    nudge_claude_artifacts: 'Reminds agents to publish shared files to Coral.',
    launch_in_worktree: 'Isolated checkout per team. Experimental; off by default.',
    prune_days: 'Removes old saved diffs and unlinked artifacts after a preview.',
    retention_enabled: 'Deletes old saved diffs and unlinked artifacts automatically after a preview.',
    accounts: 'CLI sign-in.',
    debug_input_log: 'Records everything Coral types, including secrets. For troubleshooting only.',
};

// One definition per setting; layout chooses its home without copying a control.
const TEAM_KEYS = new Set(['agents_team', 'board_auto_attach', 'nudge_claude_artifacts', 'board_health_monitor']);
const ADVANCED_KEYS = new Set(['agents_experimental', 'launch_in_worktree', 'gdoc_share', 'agents_tools', 'live_settings-prompts-live']);
const pick = (fields, keys) => fields.filter(f => keys.has(f.key));
const advanced = id => ({ key: id, id, type: 'heading', label: 'Advanced', fold: true });

/** Draws the groups that are fields into the Settings modal's panes (once, when the modal is built). mount is mountSettingsView. */
export function drawSettingsGroups(modal, mount) {
    const agentHost = modal.querySelector('#settings-agents-rows');
    const agents = AGENTS_FIELDS(agentHost);
    const general = GENERAL_FIELDS.filter(f => !['default_agent_type', 'check_updates'].includes(f.key));
    const display = TERMINAL_FIELDS.filter(f => ['terminal_display_title', 'terminal_font_size', 'terminal_scrollback', 'fit_pane_width'].includes(f.key));
    const defaultType = GENERAL_FIELDS.find(f => f.key === 'default_agent_type');
    const checkUpdates = GENERAL_FIELDS.find(f => f.key === 'check_updates');
    const defaultFields = agents.filter(f => !TEAM_KEYS.has(f.key) && !ADVANCED_KEYS.has(f.key));
    const agentAdvanced = agents.filter(f => ADVANCED_KEYS.has(f.key) && f.type !== 'heading');
    for (const [hostId, fields] of [['settings-general-rows', [...general, ...display, live('settings-engine-more')]],
        ['settings-updates-rows', [checkUpdates]], ['settings-team-rows', pick(agents, TEAM_KEYS)], ['settings-notifications-rows', state.hub ? [HUB_PUSH_FIELD, ...NOTIFICATIONS_FIELDS] : NOTIFICATIONS_FIELDS], ['settings-inbox-rows', INBOX_FIELDS], ['settings-files-rows', FILES_FIELDS], ['settings-agents-rows', [defaultType, ...defaultFields, advanced('settings-defaults-advanced'), ...agentAdvanced, ...TERMINAL_BACKEND_FIELDS, live('settings-tools-folder-dl')]], ['settings-providers-rows', PROVIDERS_FIELDS], ['settings-cleanup-rows', CLEANUP_FIELDS], ['settings-security-rows', SECURITY_FIELDS], ['settings-network-rows', NETWORK_FIELDS]]) {
        const host = modal.querySelector(`#${hostId}`);
        if (host && !host.firstChild) mount(host, { mode: 'settings', saveBar: false, fields: (typeof fields === 'function' ? fields(host) : fields).map(field => {
            if (!field.help?.more) return field;
            return { ...field, help: { ...field.help, text: field.help.text || HELP_LINES[field.key], more: undefined, docs: { topic: 'settings-system', answer: field.label } } };
        }) });
        for (const id of hostId === 'settings-agents-rows' ? [...TERMINAL_BACKEND_IDS, 'settings-custom-modes'] : hostId === 'settings-providers-rows' ? ['settings-custom-models'] : []) host.querySelector(`#${id}`)?.closest('.sv-row')?.setAttribute('hidden', ''); // until the module that fills them has read its status
    }
}
