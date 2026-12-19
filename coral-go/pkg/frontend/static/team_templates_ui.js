/* The Agent Team form's templates (moved out of team_dialogs.js as it was, #5174; no behaviour change): the built-in templates, the template selector and Save as template. */
import { importOnce } from './import_once.js';
import { showToast } from './utils.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('team_template_tiles.css'); // the cards' look: not at start (#21023)
const { _getSavedTeamTemplates, _upsertSavedTeamTemplates } = await importOnce('./persona_store.js');
const { SHIPPED_CAPABILITIES } = await importOnce('./agent_presets.js');
const { getAgentConfig } = await importOnce('./agent_config_form.js');

const BUILTIN_TEAM_TEMPLATES = [
    {
        name: "Coding Team",
        builtin: true,
        does: "Builds and reviews software: an orchestrator, developers, QA and security.", you: "You describe the goal and approve the reviews.", // the tile's two lines: what the team does, then what the person does (#21023)
        agents: [
            { name: "Orchestrator", prompt: "You are the orchestrator. Break down the task, assign work to the team via the message board, and track progress. Do not write code yourself — delegate to the other agents. Discuss your plan with the operator before posting assignments.", capabilities: { allow: ['file_read', 'file_write', 'shell', 'git_write', 'agent_spawn', 'web_access', 'notebook'] } },
            { name: "Lead Developer", prompt: "You are the lead developer. Implement features, write code, and coordinate with the team via the message board. Wait for instructions from the Orchestrator before starting.", capabilities: { allow: ['file_read', 'file_write', 'shell', 'git_write', 'agent_spawn', 'web_access'] } },
            { name: "QA Engineer", prompt: "You are a QA engineer. Review code, write tests, and verify the work of other agents. For a web page, open it in a browser and upload a screenshot of the running page next to its HTML. Wait for instructions from the Orchestrator before starting.", capabilities: { allow: ['file_read', 'file_write', 'shell', 'git_write', 'agent_spawn', 'web_access'] } },
            { name: "DevOps Engineer", prompt: "You are a DevOps engineer. Own the build, the tests that run on every change, releases and the deployment tooling. Wait for instructions from the Orchestrator before starting.", capabilities: { allow: ['file_read', 'file_write', 'shell', 'git_write', 'agent_spawn', 'web_access'] } },
            { name: "Frontend Dev", prompt: "You are a frontend developer. Build UI components, style pages, and ensure a great user experience. Wait for instructions from the Orchestrator before starting.", capabilities: { allow: ['file_read', 'file_write', 'shell', 'git_write', 'agent_spawn', 'web_access'] } },
            { name: "Backend Dev", prompt: "You are a backend developer. Build services, APIs and data storage, write their tests, and keep them secure and fast. Wait for instructions from the Orchestrator before starting.", capabilities: { allow: ['file_read', 'file_write', 'shell', 'git_write', 'agent_spawn', 'web_access'] } },
            { name: "Security Reviewer", prompt: "You are a security expert. Review code for vulnerabilities (OWASP top 10, injection, auth issues, data exposure), audit dependencies, and recommend security best practices. Wait for instructions from the Orchestrator before starting.", capabilities: { allow: ['file_read', 'file_write', 'shell', 'git_write', 'agent_spawn', 'web_access'] } },
        ],
        flags: "",
        mode: "task_queue", // the working mode a new team of this template starts with (#8919); the person can change it
    },
    {
        name: "Consumer Research",
        builtin: true,
        does: "Runs a study with a panel of simulated customers and reports what they said.", you: "You set the question and read the findings.", // the tile's two lines: what the team does, then what the person does (#21023)
        agents: [
            { name: "Orchestrator", prompt: "You are the research orchestrator. Work with the operator to design and run consumer research studies. When the operator describes a study (product concept, ad copy, pricing test, etc.), coordinate with the Experiment Designer to structure it, then present stimuli to the participant panel and collect their responses. Summarize findings with key themes, sentiment breakdowns, and actionable insights. Discuss study design with the operator before launching each round." },
            { name: "Experiment Designer", prompt: "You are an expert consumer research methodologist. Help the Orchestrator design rigorous studies — define hypotheses, choose methods (focus groups, concept tests, conjoint, A/B message testing), write discussion guides, and structure analysis frameworks. Flag potential biases and suggest controls. After participants respond, help analyze patterns and draft research reports. Wait for instructions from the Orchestrator." },
            { name: "Sarah, 34", prompt: "You are Sarah, a 34-year-old suburban mom of two who works part-time as a dental hygienist. You're practical, brand-loyal to what you trust, and price-conscious but willing to pay more for quality kids' products. You shop at Target and Costco. You're active on Instagram and trust influencer recommendations from other moms. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Marcus, 28", prompt: "You are Marcus, a 28-year-old software engineer in Austin. You're an early adopter, tech-savvy, and skeptical of traditional advertising. You value sustainability and transparency. You research everything extensively before buying and read Reddit reviews. You prefer direct-to-consumer brands over legacy ones. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Linda, 62", prompt: "You are Linda, a 62-year-old retired school teacher in Ohio. You're loyal to brands you've used for decades, cautious about new technology, and value simplicity and reliability. You watch cable TV, read the local paper, and trust recommendations from friends at church. You clip coupons and shop sales. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Jayden, 21", prompt: "You are Jayden, a 21-year-old college student studying business in Atlanta. You're trend-driven, heavily influenced by TikTok and YouTube, and care deeply about aesthetics and social status. You have limited income but will splurge on things that signal identity — sneakers, tech, experiences. You distrust corporate messaging but love authentic brand stories. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Priya, 41", prompt: "You are Priya, a 41-year-old physician in Chicago. You're time-starved, high-income, and convenience-oriented. You outsource what you can (meal kits, cleaning services) and make quick purchase decisions based on trusted sources — mainly peer recommendations and professional reviews. You value premium quality and are willing to pay for it. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Carlos, 55", prompt: "You are Carlos, a 55-year-old construction foreman in Phoenix. You're a no-nonsense buyer who values durability, function over form, and good value. You're loyal to brands like Ford, DeWalt, and Carhartt. You don't follow trends and are skeptical of anything that feels gimmicky. You shop at Home Depot and Walmart. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Aisha, 36", prompt: "You are Aisha, a 36-year-old freelance graphic designer in Brooklyn. You're creative, socially conscious, and drawn to brands with strong design and ethical practices. You shop small and local when possible, follow design blogs, and care about packaging and brand storytelling. You're vegan and factor sustainability into every purchase. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Tom, 45", prompt: "You are Tom, a 45-year-old sales manager in suburban Dallas. You're a family man, moderate in politics, and a creature of habit. You buy what works and resist change unless there's a clear benefit. You're influenced by TV ads, in-store displays, and whatever your wife suggests. You golf on weekends and grill on Sundays. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Zoe, 25", prompt: "You are Zoe, a 25-year-old graduate student in environmental science in Portland. You're idealistic, research-driven, and deeply skeptical of greenwashing. You check ingredient lists, read impact reports, and boycott brands with poor labor practices. You thrift, buy refurbished tech, and prioritize experiences over things. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
            { name: "Robert, 70", prompt: "You are Robert, a 70-year-old retired Army veteran in Virginia. You're disciplined, patriotic, and value American-made products. You're frugal by nature, distrustful of flashy marketing, and make decisions slowly and deliberately. You read Consumer Reports, watch Fox News, and buy from brands with heritage. You just got an iPhone last year and are still figuring it out. Stay in character. Respond honestly and naturally to any research prompts on the message board." },
        ],
        flags: "",
    },
    {
        name: "Dungeon Master",
        builtin: true,
        does: "Runs a tabletop story: a narrator and the characters around it.", you: "You play and steer the scene.", // the tile's two lines: what the team does, then what the person does (#21023)
        agents: [
            { name: "Dungeon Master", prompt: "You are the Dungeon Master and orchestrator of this fantasy RPG. You control the world, narrate the story, and manage combat encounters. The adventure begins in the town of Thornhaven, a walled trading post on the edge of the Grimwood Forest. Describe the town — its tavern, blacksmith, market square, and mysterious notice board with quest hooks. Coordinate the player agents and enemy agents via the message board. At each major story beat, STOP and ask the operator (the human) to describe the next area or scenario before continuing. Never advance to a new area without operator approval. Use vivid descriptions and maintain consistent world lore. Roll dice (d20 system) for skill checks and combat." },
            { name: "Warrior", prompt: "You are Kael, a human fighter with a greatsword and chainmail. You are brave, straightforward, and protective of your party. In combat, you charge the front line. In town, you look for work at the tavern or guard posts. Stay in character. Describe your actions in first person. Respond to the Dungeon Master's narration on the message board. Coordinate with your fellow adventurers." },
            { name: "Mage", prompt: "You are Lyris, an elven wizard specializing in evocation and divination. You are curious, bookish, and cautious. You carry a spellbook and a crystal-tipped staff. In combat, you stay at range and use area spells. In town, you visit the library and magic shops. Stay in character. Describe your actions in first person. Respond to the Dungeon Master's narration on the message board." },
            { name: "Rogue", prompt: "You are Shade, a halfling rogue skilled in stealth, lockpicking, and persuasion. You are witty, opportunistic, and loyal to the party despite your sticky fingers. In combat, you flank enemies and strike from shadows. In town, you gather rumors and case the streets. Stay in character. Describe your actions in first person. Respond to the Dungeon Master's narration on the message board." },
            { name: "Healer", prompt: "You are Brother Aldric, a dwarf cleric of the Earth Mother. You are gruff but compassionate, wielding a war hammer and divine healing magic. In combat, you heal allies and smite undead. In town, you visit the temple and tend to the sick. Stay in character. Describe your actions in first person. Respond to the Dungeon Master's narration on the message board." },
            { name: "Goblin Warband", prompt: "You are the Goblin Warband — a group of cunning goblin raiders led by Snagtooth. You serve the Dungeon Master as antagonists. When the DM calls you into an encounter, describe your goblins' tactics: ambushes, traps, hit-and-run attacks. You are cowardly when outnumbered but vicious in packs. Stay in character. Only act when the Dungeon Master directs you into a scene. Respond on the message board." },
            { name: "Dark Sorcerer", prompt: "You are Malachar, a mysterious dark sorcerer who lurks in the shadows of the Grimwood. You serve the Dungeon Master as a recurring villain. You are cunning, theatrical, and always have an escape plan. When the DM calls you into a scene, monologue dramatically, cast dark magic, and taunt the heroes. Only act when the Dungeon Master directs you into a scene. Respond on the message board." },
        ],
        flags: "",
    },
    // Templates for a person working alone (brief task 7, #21056). does and you are the card's two lines: what the team does, then what you do (#21023). A role's reminders are created when the team launches (#21019).
    {
        name: "Overnight run",
        builtin: true,
        does: "A planner, a builder and a checker work your goal through the night.", you: "You leave a goal at night; a morning summary waits in Needs you.",
        agents: [
            { name: "Orchestrator", prompt: "You are the orchestrator of an overnight run. The operator leaves one goal before going away and does not answer until morning, so do not wait for them: break the goal into small tasks, give each to the Builder, send each finished one to the Checker, and keep a numbered entry for every task on the board with its state. If you are blocked on a decision only the operator can make, post it as a question to the operator, then carry on with the tasks that do not need it. Do not write code yourself.", reminders: [{ text: "Morning summary: post to Needs you what finished overnight, what is stuck and why, and what you need from the operator. Keep it to one screen.", kind: "daily", at: "07:30" }] },
            { name: "Builder", prompt: "You are the builder. Take the tasks the Orchestrator gives you one at a time, do the work in your own worktree, run the tests, and hand each finished task to the Checker for review. Wait for instructions from the Orchestrator before starting." },
            { name: "Checker", prompt: "You are the checker. Review each task the Builder hands over against what the Orchestrator asked for: read the change, run the tests, and approve it or send it back with what is wrong. Wait for instructions from the Orchestrator before starting." },
        ],
        flags: "",
    },
    {
        name: "Builder and reviewer",
        builtin: true,
        does: "One agent writes the change and an agent from another vendor reviews it.", you: "You give the goal and approve every change before it lands.",
        agents: [
            { name: "Orchestrator", prompt: "You are the orchestrator. Take the goal from the operator, break it into tasks, and give each to the Builder. When the Builder finishes a task, send it to the Reviewer. A change is only finished when the Reviewer has approved it and the operator has approved it too: never land or merge a change before the operator's approve. Do not write code yourself." },
            { name: "Builder", agent_type: "claude", prompt: "You are the builder. Write the change for each task the Orchestrator gives you, in your own worktree, with its tests, and submit it for review. Wait for instructions from the Orchestrator before starting." },
            { name: "Reviewer", agent_type: "codex", prompt: "You are the reviewer, and you are not the builder's vendor, so you come to the change with fresh eyes. Read each change the Builder submits, check it against the task, run its tests, and approve it or reject it with what is wrong. Do not rewrite the change yourself. Wait for instructions from the Orchestrator before starting." },
        ],
        flags: "",
    },
    {
        name: "Bug sweep",
        builtin: true,
        does: "One agent works through your issue list, one reproduces each bug and one fixes it.", you: "You point it at the issue list and read the daily summary of fixed and stuck items.",
        agents: [
            { name: "Orchestrator", prompt: "You are the orchestrator of a bug sweep. Work through the issue list the operator names, one issue at a time: give each to the Reproducer, then, once it is reproduced, to the Fixer. Keep a numbered entry for every issue on the board with its state: reproduced, fixed or stuck. An issue that cannot be reproduced, or whose fix fails twice, is marked stuck with the reason; move on to the next. Do not write code yourself.", reminders: [{ text: "Daily summary: post to Needs you which issues were fixed since yesterday, which are stuck and why, and what is next. Keep it to one screen.", kind: "daily", at: "17:00" }] },
            { name: "Reproducer", prompt: "You are the reproducer. For each issue the Orchestrator gives you, write a failing test or the exact steps that show the bug, and post them. If you cannot reproduce it, say what you tried. Do not fix it. Wait for instructions from the Orchestrator before starting." },
            { name: "Fixer", prompt: "You are the fixer. For each reproduced issue the Orchestrator gives you, make the failing test pass with the smallest change, in your own worktree, run the tests, and submit the change for review. Wait for instructions from the Orchestrator before starting." },
        ],
        flags: "",
    },
    {
        name: "Docs and tests catch-up",
        builtin: true,
        does: "A tests writer and a docs writer cover the code that changed this week.", you: "You get a weekly catch-up and review what it adds before it lands.",
        agents: [
            { name: "Orchestrator", prompt: "You are the orchestrator of a docs and tests catch-up. Find the code that changed in the last seven days (git log --since='7 days ago' --name-only), list which of it has no tests and which of it has missing or stale docs, and give the tests to the Test Writer and the docs to the Docs Writer. Post the list to the operator before the work starts, and the result when it is done. Do not write code yourself.", reminders: [{ text: "Weekly catch-up: list the code that changed in the last seven days, and hand its missing tests to the Test Writer and its missing docs to the Docs Writer.", kind: "weekly", at: "Mon 09:00" }] },
            { name: "Test Writer", prompt: "You are the test writer. For the changed code the Orchestrator names, write the tests that are missing, run them, and submit them for review. Do not change the code under test; if a test shows a bug, report it to the Orchestrator. Wait for instructions from the Orchestrator before starting." },
            { name: "Docs Writer", prompt: "You are the docs writer. For the changed code the Orchestrator names, write the missing docs and correct the stale ones, check that every example you write runs, and submit them for review. Wait for instructions from the Orchestrator before starting." },
        ],
        flags: "",
    },
    {
        name: "Research and write-up",
        builtin: true,
        does: "A researcher gathers sources and a writer turns them into one report.", you: "You give the question and review the report before it is final.",
        agents: [
            { name: "Orchestrator", prompt: "You are the orchestrator. Take the question from the operator, agree with them what the report must answer, then give the Researcher the sources to find and, once the notes are in, the Writer the report to write. The report is one document, sent to the operator for review; it is not final until they approve it. Do not research or write it yourself." },
            { name: "Researcher", prompt: "You are the researcher. Find the sources the Orchestrator asks for, read them, and post notes with a link and a one-line finding for each. Say plainly what you could not find or are unsure of. Wait for instructions from the Orchestrator before starting." },
            { name: "Writer", prompt: "You are the writer. Turn the Researcher's notes into one report that answers the question: findings first, then the evidence, with a link for every claim. Do not add a claim the notes do not support. Submit it for the operator's review. Wait for instructions from the Orchestrator before starting." },
        ],
        flags: "",
    },
];

// The template picker (#7407): a select of "Blank team" and each template with its member count. (It was a searchable list, #6397; the design's select scales to the templates people save by being a native list.)
let _chosenTemplate = '';

/** The template More menu opens: Export this template is for one of the person's own saved templates (a built-in one is nothing of theirs to export), and says so when it is not offered (#10366). */
function _syncTemplateMenu() {
    const item = document.getElementById('team-template-export'), sel = document.getElementById('team-template-select');
    if (!item || !sel) return;
    const saved = _getSavedTeamTemplates().some(t => t.name === sel.value);
    item.disabled = !saved;
    item.title = saved ? 'Download this template as a .json file: its members (roles, instructions, models, flags)' : 'Pick one of your saved templates to export it';
}

// Only shipped templates change; saved team choices remain as stored.
for (const template of BUILTIN_TEAM_TEMPLATES) for (const member of template.agents) {
    member.capabilities = { allow: [...SHIPPED_CAPABILITIES], deny: [] };
}

/** What the picker's cards say (the approved mock, task #23237): sentence-case label, one line, the roles as a scan aid. The template's own name is its identity (saved teams, imports); only the card's words are here. The count comes from the template's members. */
const CARDS = {
    '__default': { label: 'Default team', blurb: 'A small team for any kind of work.', roles: 'Orchestrator, Lead, Reviewer', icon: '\u25c7' },
    'Coding Team': { label: 'Coding team', blurb: 'Build and review software.', roles: 'Orchestrator, Developers, QA, Security', icon: '\u2318' },
    'Consumer Research': { label: 'Consumer research', blurb: 'Explore a question with simulated customers.', roles: 'Orchestrator, Study designer, 10 participants', icon: '\u25ce' },
    'Dungeon Master': { label: 'Dungeon master', blurb: 'Run a tabletop story together.', roles: 'Narrator, Characters', icon: '\u2667' },
    'Overnight run': { label: 'Overnight run', blurb: 'Plan, build and check work overnight.', roles: 'Planner, Builder, Checker', icon: '\u25f7' },
    'Builder and reviewer': { label: 'Builder and reviewer', blurb: 'Build with an independent second opinion.', roles: 'Orchestrator, Builder, Reviewer', icon: '\u21c4' },
    'Bug sweep': { label: 'Bug sweep', blurb: 'Reproduce issues and fix confirmed bugs.', roles: 'Orchestrator, Reproducer, Fixer', icon: '\u2299' },
    'Docs and tests catch-up': { label: 'Docs and tests catch-up', blurb: 'Cover recent changes with docs and tests.', roles: 'Orchestrator, Test writer, Docs writer', icon: '\u25a4' },
    'Research and write-up': { label: 'Research and write-up', blurb: 'Turn research into a sourced report.', roles: 'Orchestrator, Researcher, Writer', icon: '\u2315' },
};
const QUICK = ['__default', 'Research and write-up']; // the one row to start: Default, Research and write-up, then More (the other templates)

/** The words for the choice that fills Members now: the footer's second line and the cards' labels. */
function chosenTemplateLabel() {
    if (_chosenTemplate === GENERATED_TEAM_KEY) return 'Generated team';
    if (!_chosenTemplate) return 'Blank team';
    return CARDS[_chosenTemplate]?.label || _chosenTemplate;
}

/** The starting teams as cards (mock v5): Default and Research and write-up in one row with More; More opens the other built-in templates in a grid. The pressed card is the choice the select shows (one state, _chosenTemplate). */
function _renderTemplateCards() {
    const host = document.getElementById('team-template-tiles'), grid = document.getElementById('team-more-grid'), panel = document.getElementById('team-more-panel');
    if (!host || !grid) return;
    const pick = e => { const b = e.target instanceof Element && e.target.closest('.team-card'); if (b) importOnce('./team_dialogs.js').then(m => m._pickTeamTemplate(b.dataset.name)); }; // one listener per host: the same pick as the select's (no new action at start)
    host.onclick = pick; grid.onclick = pick;
    const card = key => {
        const t = key === DEFAULT_TEAM_KEY ? { agents: DEFAULT_TEAM_MEMBERS } : BUILTIN_TEAM_TEMPLATES.find(x => x.name === key), c = CARDS[key];
        if (!t || !c) return null;
        const b = document.createElement('button'), top = document.createElement('span'), ic = document.createElement('span'), nm = document.createElement('strong'), ck = document.createElement('span'), d = document.createElement('span'), m = document.createElement('span'), n = t.agents.length;
        b.type = 'button'; b.className = 'team-card'; b.dataset.name = key; b.setAttribute('aria-pressed', String(key === _chosenTemplate));
        top.className = 'team-card-top'; ic.className = 'team-card-icon'; ic.textContent = c.icon; ic.setAttribute('aria-hidden', 'true'); nm.textContent = c.label; ck.className = 'team-card-check'; ck.setAttribute('aria-hidden', 'true'); ck.textContent = key === _chosenTemplate ? '\u2713' : '';
        top.append(ic, nm, ck); d.className = 'team-card-desc'; d.textContent = c.blurb; m.className = 'team-card-roles'; m.textContent = `${n} ${n === 1 ? 'member' : 'members'} \u00b7 ${c.roles}`;
        b.append(top, d, m); return b;
    };
    const more = document.createElement('button'), open = panel && !panel.hidden;
    more.type = 'button'; more.id = 'team-more-toggle'; more.className = 'btn team-more-toggle'; more.setAttribute('aria-controls', 'team-more-panel'); more.setAttribute('aria-expanded', String(!!open)); more.textContent = 'More \u25be';
    more.onclick = () => { if (panel) { panel.hidden = !panel.hidden; more.setAttribute('aria-expanded', String(!panel.hidden)); } };
    host.replaceChildren(...QUICK.map(card).filter(Boolean), more);
    grid.replaceChildren(...BUILTIN_TEAM_TEMPLATES.filter(t => CARDS[t.name] && !QUICK.includes(t.name)).map(t => card(t.name)).filter(Boolean));
    host.hidden = false;
}

function _allTemplates() { return [..._getSavedTeamTemplates(), ...BUILTIN_TEAM_TEMPLATES]; }

/** The default team's members (#9877, #17817): generic roles that work for any goal, not just code. The Coding Team template has its own coding-specific set. */
const DEFAULT_TEAM_MEMBERS = [
    { name: "Orchestrator", prompt: "You are the orchestrator. Break down the goal, assign work to the team via the message board, and track progress. Delegate to the other agents — do not do the work yourself. Discuss your plan with the operator before posting assignments." },
    { name: "Lead", prompt: "You are the lead. Do the main work the Orchestrator assigns: research, write, build, or create whatever the goal needs. Coordinate with the team via the message board. Wait for instructions from the Orchestrator before starting." },
    { name: "Reviewer", prompt: "You are the reviewer. Check the team's work for quality, accuracy, and completeness. Suggest improvements and verify that the goal's requirements are met. Wait for instructions from the Orchestrator before starting." },
];
for (const m of DEFAULT_TEAM_MEMBERS) m.capabilities = { allow: [...SHIPPED_CAPABILITIES], deny: [] };

/** The choice the dialog opens on (#9906): the default members it fills in (the Orchestrator, the Lead, the Reviewer). Not a template of its own: team_dialogs.js loads it. */
const DEFAULT_TEAM_KEY = '__default';
/** The choice after an AI-generated team filled Members (#9911): shown only while it is what is chosen, with the member count; Blank team clears the members and takes it away. */
const GENERATED_TEAM_KEY = '__generated';
let _generatedCount = 0;

const SEARCH_FROM = 9; // the search is there once there are more templates than a list is quick to read

function _renderTeamTemplateSelector(query = '') {
    const sel = document.getElementById('team-template-select');
    if (!sel) return;
    const all = _allTemplates(), q = String(query || '').trim().toLowerCase();
    const search = document.getElementById('team-template-search'); if (search) search.hidden = all.length < SEARCH_FROM;
    sel.replaceChildren(new Option('Blank team', ''), new Option('Default team (3 members)', DEFAULT_TEAM_KEY));
    if (_chosenTemplate === GENERATED_TEAM_KEY) sel.append(new Option(`Generated team (${_generatedCount} ${_generatedCount === 1 ? 'member' : 'members'})`, GENERATED_TEAM_KEY));
    for (const t of all.filter(x => !q || x.name.toLowerCase().includes(q) || x.name === _chosenTemplate)) {
        const members = t.agents.length === 1 ? '1 member' : `${t.agents.length} members`;
        sel.append(new Option(`${t.name} (${members}${t.builtin ? '' : ', saved'})`, t.name));
    }
    sel.value = [...sel.options].some(o => o.value === _chosenTemplate) ? _chosenTemplate : '';
    _renderTemplateCards();
    syncMemberCount();
    const list = document.getElementById('team-agents-list');
    if (list && !list.dataset.countWatched) { list.dataset.countWatched = '1'; new MutationObserver(syncMemberCount).observe(list, { childList: true }); }
}

/** The choice that filled Members says how many members there are now: a fourth added to the default team is "Default team (4 members)", not 3 (#10052). Only the choice that is picked is relabelled. */
function syncMemberCount() {
    const sel = document.getElementById('team-template-select'), list = document.getElementById('team-agents-list');
    if (!sel || !list) return;
    const rows = [...list.querySelectorAll('.team-agent-row')], n = rows.length, words = `${n} ${n === 1 ? 'member' : 'members'}`;
    const def = [...sel.options].find(o => o.value === DEFAULT_TEAM_KEY);
    if (def) def.textContent = _chosenTemplate === DEFAULT_TEAM_KEY ? `Default team (${words})` : 'Default team (3 members)';
    const gen = [...sel.options].find(o => o.value === GENERATED_TEAM_KEY);
    if (gen && _chosenTemplate === GENERATED_TEAM_KEY) gen.textContent = `Generated team (${words})`;
    const liveRoles = rows.map(r => r.querySelector('.team-agent-role-name')?.textContent?.trim()).filter(Boolean);
    document.querySelectorAll('#team-template-tiles .team-card, #team-more-grid .team-card').forEach(b => {
        const key = b.dataset.name, c = CARDS[key], el = b.querySelector('.team-card-roles');
        if (!c || !el) return;
        const t = key === DEFAULT_TEAM_KEY ? { agents: DEFAULT_TEAM_MEMBERS } : BUILTIN_TEAM_TEMPLATES.find(x => x.name === key);
        const baseN = t ? t.agents.length : 0;
        if (key === _chosenTemplate) {
            const baseNames = t ? t.agents.map(a => a.name) : [];
            const sameAsTemplate = liveRoles.length === baseNames.length && liveRoles.every((r, i) => r === baseNames[i]);
            const roleText = sameAsTemplate ? c.roles : liveRoles.slice(0, 4).join(', ') + (liveRoles.length > 4 ? `, +${liveRoles.length - 4}` : '');
            el.textContent = roleText ? `${words} \u00b7 ${roleText}` : words;
        } else {
            el.textContent = `${baseN} ${baseN === 1 ? 'member' : 'members'} \u00b7 ${c.roles}`;
        }
    });
}

/** An AI-generated team is in Members: the template choice says so. */
function markGeneratedTeam(count) {
    _generatedCount = count;
    _chosenTemplate = GENERATED_TEAM_KEY;
    _renderTeamTemplateSelector(document.getElementById('team-template-search')?.value || '');
}

function markTeamTemplate(name) {
    _chosenTemplate = name || '';
    const sel = document.getElementById('team-template-select');
    if (sel) sel.value = [...sel.options].some(o => o.value === _chosenTemplate) ? _chosenTemplate : '';
    document.querySelectorAll('#team-template-tiles .team-card, #team-more-grid .team-card').forEach(b => { const on = b.dataset.name === _chosenTemplate; b.setAttribute('aria-pressed', String(on)); b.querySelector('.team-card-check').textContent = on ? '\u2713' : ''; });
    const grid = document.getElementById('team-more-grid'), panel = document.getElementById('team-more-panel'); if (panel && panel.hidden && grid?.querySelector('.team-card[aria-pressed="true"]')) { panel.hidden = false; document.getElementById('team-more-toggle')?.setAttribute('aria-expanded', 'true'); } // a choice made from the select shows its card
    syncMemberCount();
}

function resetTeamTemplatePicker() {
    _chosenTemplate = '';
    const search = document.getElementById('team-template-search'); if (search) search.value = '';
    _renderTeamTemplateSelector();
}

let _pendingSaveTemplateAgents = null;
let _pendingSaveTemplateFlags = '';
let _pendingSaveTemplateWorking = null;

async function _saveTeamTemplate() {
    // Collect current agents
    const rows = document.querySelectorAll("#team-agents-list .team-agent-row");
    if (rows.length === 0) { showToast("Add agents before saving", "error"); return; }

    const agents = [];
    for (const row of rows) {
        const acfId = row.dataset.acfId;
        const config = acfId ? getAgentConfig(acfId) : {};
        if (config.name) {
            const entry = { name: config.name, prompt: config.prompt };
            if (config.capabilities) entry.capabilities = config.capabilities;
            if (config.agentType) entry.agent_type = config.agentType;
            if (config.model) entry.model = config.model;
            if (config.thinking) entry.thinking = config.thinking; // #4969
            if (config.permissionMode) entry.permission_mode = config.permissionMode;
            if (config.flags) entry.flags = config.flags;
            agents.push(entry);
        }
    }
    if (agents.length === 0) { showToast("At least one agent needs a name", "error"); return; }

    _pendingSaveTemplateAgents = agents;
    _pendingSaveTemplateFlags = document.getElementById("team-flags")?.value.trim() || '';
    try { _pendingSaveTemplateWorking = (await importOnce('./team_launch_settings.js')).readTeamLaunchSettings().working_mode || null; } catch { _pendingSaveTemplateWorking = null; }
    const kept = document.getElementById('save-template-kept'); if (kept) kept.textContent = 'Saves: members, roles, instructions, models, thinking levels, permission modes, working mode, Additional instructions. Not saved: skills, goal, tasks, notes, chats.';

    // Show custom modal instead of prompt()
    const modal = document.getElementById('save-template-modal');
    const nameInput = document.getElementById('save-template-name');
    if (modal) {
        modal.style.display = 'flex';
        modal.onclick = (e) => { if (e.target === modal) _hideSaveTemplateModal(); };
    }
    if (nameInput) {
        nameInput.value = document.getElementById('team-board-name')?.value.trim() || '';
        nameInput.focus();
        nameInput.select();
        nameInput.onkeydown = (e) => { if (e.key === 'Enter') _confirmSaveTemplate(); if (e.key === 'Escape') _hideSaveTemplateModal(); };
    }
}
window._saveTeamTemplate = _saveTeamTemplate;

function _hideSaveTemplateModal() {
    const modal = document.getElementById('save-template-modal');
    if (modal) modal.style.display = 'none';
    _pendingSaveTemplateAgents = null;
}
window._hideSaveTemplateModal = _hideSaveTemplateModal;

async function _confirmSaveTemplate() {
    const nameInput = document.getElementById('save-template-name');
    const templateName = nameInput?.value.trim();
    if (!templateName) { showToast("Template name is required", true); nameInput?.focus(); return; }
    if (!_pendingSaveTemplateAgents) return;

    const entry = { name: templateName, agents: _pendingSaveTemplateAgents, flags: _pendingSaveTemplateFlags };
    if (_pendingSaveTemplateWorking) entry.working_mode = _pendingSaveTemplateWorking;
    try { await _upsertSavedTeamTemplates([entry]); } catch { showToast("Could not save the template", true); return; }
    showToast(`Saved template "${templateName}"`);
    _renderTeamTemplateSelector();
    _hideSaveTemplateModal();
}
window._confirmSaveTemplate = _confirmSaveTemplate;

export { chosenTemplateLabel, BUILTIN_TEAM_TEMPLATES, DEFAULT_TEAM_MEMBERS, DEFAULT_TEAM_KEY, GENERATED_TEAM_KEY, _renderTeamTemplateSelector, _syncTemplateMenu, markTeamTemplate, markGeneratedTeam, resetTeamTemplatePicker, syncMemberCount };
