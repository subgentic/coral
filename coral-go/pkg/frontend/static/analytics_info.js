/* The Analytics page's info icons and their one modal (task #24410, the Operator's approved mock of task #24403): every explanation, help line and caption the page used to print is a small (i)
 * button after the title it explains, and the button opens ONE shared modal with that text. Text that is data (a count, a date, a comparison) stays on the page; text that says what a number means is
 * here, in one list keyed by the title it explains. The modal is a page dialog (modal_chrome.js registerDialog): role="dialog", aria-modal, named by its heading, focus moves in and stays in it,
 * Escape, the X or Close shut it and focus goes back to the icon. On a phone it comes up from the bottom (info_modal.css, which this module loads; task #24527 moved it out of cost_dashboard.css so Skills and Queue use it too). Lazy: the Analytics modules load it.
 * Everything is built with the DOM and textContent. */
import { el } from './dom_el.js';
import { registerDialog } from './modal_chrome.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('info_modal.css'); // the icon and the modal's rules, wherever they are used (task #24527)

const SVG = 'http://www.w3.org/2000/svg';
const T = (term, text) => ({ term, text }); // a term of a short list in the modal

/** What each title means: a list of paragraphs (strings) and terms (T). Keyed by the title the icon sits beside; `infoButton(title, key)` names another key when two places say the same. */
export const INFO = {
    // Overview
    'Overview': ['Every figure is for the time range chosen above. Spend counts the agents Coral has run; a chat you ran outside Coral is not included.'],
    'Burn rate': ['Spend per hour over this range: the total cost divided by the hours in the range.'],
    'New input tokens': ['Input the model read fresh. Tokens read back from the cache are counted under Cache read, not here.'],
    'Cache read': ['Input read back from the provider’s cache, billed at a lower rate. It is not part of New input tokens.'],
    'Cache write': ['Tokens saved to the provider’s cache for later turns.'],
    'Spend over time': ['The running total of spend across this range.'],
    'Limit waits': ['When an agent hits its vendor limit it waits, then resumes at the reset time or earlier. Counted per agent and day.', '“Early” means Coral or you resumed the agent before the reset time the vendor gave.'],
    'External API calls': ['How often agents called a service outside this computer: GitHub, a Git remote, a package registry, a website, an SSH host or an MCP server. Counted from the transcripts Coral already reads; nothing is sent anywhere and no command, address or argument is kept.',
        'These are calls, not requests: one command can make many requests. A build or test that fetches files inside its own process is not seen, and a command Coral does not recognise is not counted, so the figures are a floor.'],
    'Waste': ['Input an agent paid for again without learning anything new. Counted per agent from the transcripts Coral already reads.',
        T('Re-read', 'Share of input tokens that were the earlier conversation read again.'),
        T('Cache expiry', 'The agent sat idle past the cache time, so the next turn paid full price.'),
        T('Idle compaction', 'The conversation was summarised while the agent was idle.'),
        'A figure the agent’s vendor does not report is “Not reported”, never a zero.'],
    'By computer': ['Each computer’s own spend for the range above, read from it. A computer that does not answer shows its last figures and when it was last seen.'],
    // The tabs' titles: what the page counts
    'Usage': ['Spend counts the agents Coral has run. Every figure is for the period chosen above; a change compares it with the same length of time just before.'],
    'Operator interaction': ['How often the Operator steps in: board posts, asks, typed messages, answers to prompts, approvals, wakes, restarts and stops. Counts only, never text. It is one team\u2019s: with All teams chosen it shows one team and says which.'],
    'Inbox vs chat': ['The share of what you do in the Inbox rather than in an agent\u2019s chat or terminal, and whether it is rising. It is counted from the Activity record, which begins on the day the first action is recorded.'],
    'Resource queue': ['How much the queue that shares the computers between agents is used, and whether heavy runs stopped overlapping. It is this computer\u2019s queue, for every team.'],
    'Team communication': ['Who @mentions whom, messages a day and asks, for one team. Counts only, never text.'],
    'Tasks': ['Tasks completed in the period on this computer\u2019s boards, by agent, team, agent type or model.'],
    'Tool and API calls': ['Coral\u2019s own routes and the tools agents called in this period: how many, how many failed, and how long they took.'],
    // Usage
    'Spend': ['The cost of every turn in this range.'],
    'Tokens': ['Input plus output. Cache reads are shown beside, not in this figure.'],
    'Cache reads': ['Input read back from the provider’s cache. It is not in the Tokens figure.'],
    'Requests': ['Model calls: each turn an agent sent to its model.'],
    'Cost per request': ['Spend divided by requests.'],
    'Busiest day': ['The day with the most, by the chart’s measure (Cost, Tokens or Requests).'],
    'Usage over time': ['The chart’s measure a day (a week past 92 days), stacked by the grouping chosen above. Pick a bar, or use Previous day and Next day, to see that day ranked on the right.'],
    'Usage by goal': ['Usage is matched to recorded task work windows; the latest claim wins overlaps. Older hourly rollups are assigned by their recorded hour. Unmatched usage stays Not on a task.'],
    // Operator interaction
    'Operator board posts': ['Posts on the board signed as the Operator.'],
    'Typed to agents': ['Messages typed in an agent’s chat or terminal. A burst of typing counts once.'],
    'Posts per task done': ['Operator board posts divided by the tasks done in the period.'],
    'Asks to the Operator': ['Questions agents put in the Operator’s Needs you.'],
    'Median wait for an answer': ['From the ask to the first reply, for the answered asks.'],
    'Slowest wait': ['The longest wait among the answered asks.'],
    'Touches (all kinds)': ['Every time the Operator stepped in: board posts, typed messages, answers to prompts, approvals, wakes, restarts and stops.'],
    'Operator touches over time': ['Each day’s touches, stacked by kind.'],
    'Autonomy': ['Tasks done per touch, over 7 days. More is more autonomy.', 'The trend needs at least 8 days with a task done in them.'],
    'Who needs the Operator': ['Asks and @mentions of the Operator, by agent.'],
    'Wait for the Operator': ['Asks only: how many were asked and answered, and how long the answers took.'],
    // Inbox vs chat
    'Inbox share': ['Each day’s share of your actions that were in the Inbox: higher is better.', 'An answer to a question, plan or permission that has no side yet (the page did not say where) is left out of the share, and so is what the Inbox cannot do.'],
    'Inbox share, last 7 days': ['The share of your actions that were in the Inbox in the last 7 days of the period.'],
    'Inbox share, at the start': ['The share of your actions that were in the Inbox in the first 7 days of the period.'],
    'Actions in the Inbox': ['What you did in the Inbox: answers, approvals, sends for review.'],
    'Actions in a chat or terminal': ['What you did in an agent’s chat or terminal. A burst of typing counts once.'],
    'Actions per day': ['Each day’s actions, in the Inbox and in a chat or terminal.'],
    'By kind of action': ['What you did, and where.'],
    'By team': ['Where the Inbox is used, team by team.'],
    'This computer and your phone': ['Inbox actions, where the page said which device it was on.'],
    // Resource queue
    'Before and after the queue': ['Before the queue the numbers are read from the team’s own HEAVY RUN START and END posts and from posts asking for a slot, so they are estimates. Since the queue the wait is the queue’s own record.'],
    'Spread across computers': ['The last 4 hours: each computer’s slots held now and its runs.'],
    'Heavy runs overlapping': ['Minutes a day with two or more heavy runs on one computer: lower is better.'],
    'Slot-request posts': ['Posts a day asking for a slot: the posts the queue is meant to make unnecessary.'],
    'Claims per day': ['Slots granted a day, by resource.'],
    'Claims by hour of the day': ['Slots granted in each hour (UTC), summed over the period, by resource.'],
    'Use of each resource': [T('Busy', 'The share of the time a slot was held.'), T('Median wait', 'The middle wait for a slot.'), T('Slowest 1 in 10', 'The wait that 1 claim in 10 took longer than.'), T('At once', 'The share of claims that got a slot at once.')],
    'Holds by agent': ['Who held a computer, and for how long.'],
    'Holds by command': ['The hook’s matched pattern, never the command itself.'],
    // Team communication
    'Messages by agents': ['Board messages agents wrote. Automated notices are counted apart.'],
    'Per task done': ['Messages by agents divided by the tasks done in the period.'],
    'With other teams': ['Messages sent to and received from other teams.'],
    'Tasks handed to another agent': ['Tasks an agent created for someone else.'],
    'Median reply to an ask': ['From an ask to its first reply, for the answered asks.'],
    'Busiest pair': ['The two agents who @mentioned each other most.'],
    'Who talks to whom': ['An @mention is a message to that agent. Rows send, columns receive.'],
    'Messages over time': ['Each day’s messages: by agents, with other teams, and automated notices.'],
    'Across teams': ['Messages and goal requests between teams: rows ask and columns are asked.'],
    'Sent and received by agent': ['Received counts @mentions.'],
    'Messages per agent and task': ['Messages sent and received while the agent was on the task.'],
    // Tokens per commit
    'Tokens per commit': ['Tokens are input plus output. Cache writes and cache reads are shown beside, never hidden in the total. A commit counts once when it reaches main; its author is the agent, and one that matches no agent is Unattributed. A commit is credited to the author name its committer typed, so these are counts, not proof of who did the work. In a repository shared by several teams, Unattributed can include other teams\u2019 commits. Review and orchestration tokens belong to the team, not to one commit. An agent with no token record is Not measured, not zero.'],
    'Tokens per commit, each day': ['The dashed line is the usual figure, from the 7 days before. The last bar is amber when it is 30% above. A day with no commit has no bar.', 'Hourly is for the last 24 hours. Tool calls show once they are measured.'],
    'Who spends': [T('Tokens', 'The text an agent reads and writes; usage is counted in tokens.'), T('Share', 'This agent\u2019s part of all the tokens in the range.'), T('Commits', 'Commits that reached main in the range; a commit counts once, for the agent that wrote it.'), T('Cache reads', 'Tokens served from the provider\u2019s prompt cache. They cost far less than fresh ones.'), T('Tool calls', 'Times an agent used a tool: a command, a file edit, a search.')],
    // Task time
    'Task time': ['Time is counted from the moment a task is claimed to the moment it is done, for the tasks that were done in the window. Wait is from the task being made to its being claimed. Review time is from the task being assigned for review to its approval, since the time it was submitted is not stored. A task is counted as sent back when its review sent it back to its author twice or more. Usual is the 7 days before the window. A figure no task could answer is not shown, never zero.'],
    'Median time': ['The middle time from claimed to done.'],
    'Wait to be claimed': ['The middle time from a task being made to its being claimed.'],
    'In review': ['The middle time in review, from assignment to approval.'],
    'Tasks done': ['The dashed line is the usual number a day, from the 7 days before. A day with no task done has no bar. Hourly is for the last 24 hours.'],
    'Task time by agent': [T('Tasks done', 'Tasks the agent completed in the range.'), T('Median time', 'Half of the tasks took less than this, half took longer.'), T('Sent back', 'Tasks a reviewer returned for changes.')],
    // Tasks
    'Tasks completed': ['Completed counts every task finished on a board in the period, failed ones too.'],
    'Failed': ['Tasks completed with the outcome failed.'],
    'By agent': ['Median time runs from claim to done, review not counted.'],
    // an agent's Charts page
    'Agent cost by interval': ['Click a bar, or choose it in the select, to see that interval\'s biggest turns below.'],
    'Agent tool calls': ['The calls that failed are drawn on top, in the error colour.'],
    'Agent cache hit': ['The share of the input read from the cache; a drop is a cold start or an edited prompt.'],
};

/** A page's own explanation behind its title's icon (task #24527: the Skills page's intro), kept with the page that says it. */
export function addInfo(key, parts) { INFO[key] = parts; }

let seq = 0;
/** The info icon: a 16 px "i" in a circle after a title, a real button named "About <title>" that opens the modal (24 px target, 44 px on a phone). `key` picks the text when it is not the title's own. */
export function infoButton(title, key = title) {
    const b = el('button', 'btn btn-icon btn-xs btn-quiet ainfo-btn'); b.type = 'button'; // the family's 24 px quiet icon button (44 px of touch on a phone, cost_dashboard.css)
    b.setAttribute('aria-label', `About ${title}`); b.setAttribute('aria-haspopup', 'dialog');
    b.dataset.info = key; b.id = 'ainfo-' + (++seq);
    const s = document.createElementNS(SVG, 'svg'); s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('width', '16'); s.setAttribute('height', '16'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    const c = document.createElementNS(SVG, 'circle'); c.setAttribute('cx', '8'); c.setAttribute('cy', '8'); c.setAttribute('r', '6.6'); c.setAttribute('fill', 'none'); c.setAttribute('stroke', 'currentColor'); c.setAttribute('stroke-width', '1.4');
    const dot = document.createElementNS(SVG, 'circle'); dot.setAttribute('cx', '8'); dot.setAttribute('cy', '5'); dot.setAttribute('r', '0.95'); dot.setAttribute('fill', 'currentColor');
    const bar = document.createElementNS(SVG, 'rect'); bar.setAttribute('x', '7.25'); bar.setAttribute('y', '6.9'); bar.setAttribute('width', '1.5'); bar.setAttribute('height', '4.6'); bar.setAttribute('rx', '0.6'); bar.setAttribute('fill', 'currentColor');
    s.append(c, dot, bar); b.append(s);
    b.addEventListener('click', () => openInfo(title, key));
    return b;
}

/** A title with its icon: `<h3>Title (i)</h3>` for a card, or any tag. */
export function titled(tag, cls, title, key = title) {
    const h = el(tag, cls); h.append(el('span', null, title)); // the words in their own span: the (i) beside them is centred on their first line (phone_targets census)
    if (key && INFO[key]) h.append(infoButton(title, key)); // a title with no explanation (key null) has no icon
    return h;
}

/** Opens the one modal on `key`'s text, headed by `title`. */
const EXTRA = {}; // a sentence the server sends with its numbers (Inbox vs chat's record note), shown after the fixed text
/** The server's own sentence for a title's explanation (empty clears it): it goes behind the icon, not on the page (task #24410, the mock's section 4). */
export function extraInfo(key, text) { if (text) EXTRA[key] = text; else delete EXTRA[key]; }

export function openInfo(title, key = title) {
    const body = [...(INFO[key] || []), ...(EXTRA[key] ? [EXTRA[key]] : [])];
    document.querySelector('.ainfo-modal')?.remove(); // one at a time
    const modal = el('div', 'modal ainfo-modal'); modal.style.display = 'flex'; // display-ok: a .modal is shown as a flex box, as every dialog of modal_chrome.js is
    const card = el('div', 'modal-content dlg-confirm ainfo');
    const head = el('div', 'ainfo-head'), h = el('h3', null, title);
    const x = el('button', 'ainfo-x'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.textContent = '×';
    head.append(h, x);
    const text = el('div', 'ainfo-body');
    let dl = null;
    for (const part of body) {
        if (typeof part === 'string') { dl = null; text.append(el('p', null, part)); continue; }
        if (!dl) { dl = el('dl'); text.append(dl); }
        dl.append(el('dt', null, part.term), el('dd', null, part.text));
    }
    const foot = el('div', 'ainfo-foot'), ok = el('button', 'btn btn-primary', 'Close'); ok.type = 'button';
    foot.append(ok); card.append(head, text, foot); modal.append(card);
    document.body.append(modal);
    const close = registerDialog(modal);
    x.addEventListener('click', close); ok.addEventListener('click', close);
    return modal;
}
