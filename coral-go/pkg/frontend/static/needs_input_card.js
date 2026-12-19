import { hasWorkingDisplayHint } from './display_activity_hint.js';
import { standingOptions } from './standing_option.js';
/* Moved out of live_chat.js as it was (#3837): no behaviour change. */
import { deriveSessionState } from './render.js';
import { escapeHtml, escapeAttr, renderMarkdown } from './utils.js';
import { markHidden } from './visible_marks.js';
import { askWords } from './session_state.js';
import { state } from './state.js';
import { claudeSignedIn, askSigninSoon, isLocalClaude, isLocalAgent, setClaudeSignedIn } from './signin_line.js';
import { importOnce, loadedModule } from './import_once.js';
import { PICKER_ACCEPT } from './image_attach.js';
import { registerActions } from './actions.js';

// ── Needs input ──────────────────────────────────────────────────────────
// Claude Code writes a tool call to the transcript only once it completes, so
// an open permission prompt, AskUserQuestion or plan approval never shows in
// the chat on its own. The PreToolUse hook reports the call as it starts
// (it arrives with the chat poll's reply as `pending`); the Notification hook sets waiting_for_input. Together
// they drive a card at the bottom of the chat saying what is being asked.
let cardAttach = null; // card_attach.js once it has loaded (the first card with a text option loads it)
export const pendingToolBySession = new Map(); // session_id -> pending tool or null
// The prompt's options as the terminal shows them right now (numbered, with
// the digit that answers each), read by the server from a pane capture.
export const promptOptionsBySession = new Map(); // session_id -> { question, options: [{ n, label, action }], review }
export const setPrompt = (sid, po) => promptOptionsBySession.set(sid, { title: po.title || "", question: po.question || "", kind: po.kind || "", target: po.target || "", note: po.note || "", options: po.options || [], review: po.review || [], multi: !!po.multi, submit: po.submit || null, only_reject: !!po.only_reject, po }); // the one writer: a top-level only_reject beside the server's whole prompt (po)
export const loginBySession = new Map(); // session_id -> { reason } while the CLI waits for a sign-in, null when it doesn't (#3830)

// Tools whose whole purpose is to wait for the user
const BLOCKING_TOOLS = {
    AskUserQuestion: "question",
    ask_question: "question",
    clarify: "question", // Hermes's question to the person (#12170)
    ExitPlanMode: "plan",
};

// Codex has no Notification hook, so nothing reports its sign-in and update
// menus or its approval prompts. For Codex the screen is read on every poll
// and an open numbered prompt raises the card by itself. Antigravity/Agy and
// Gemini also display interactive numbered prompts directly on screen.
function readsPromptsFromScreen(session) {
    return !!session && (
        session.agent_type === "codex" ||
        session.agent_type === "agy" ||
        session.agent_type === "antigravity" ||
        session.agent_type === "gemini"
    );
}

// The Operator's phone, through the Hub: a QUESTION card stayed under messages the agent posted AFTER it, because the card's own state (the pending tool, the prompt's options, the row's waiting flag) had not been told
// that the question was settled in the terminal. A blocked agent says nothing new, so an assistant message written more than MOVED_ON_MS after the question was raised (the row's waiting_since, or the pending
// blocking tool's start) means it went on. The times are the computer's own (the transcript's, the event log's), so no clock of this page is compared with them.
const MOVED_ON_MS = 3000;
function agentMovedOn(row, pt, screen) {
    // Only an identified stale QUESTION is told it is over this way, and never by agent-written text alone against newer evidence (Security, UI Reviewer): a permission card, a screen prompt that is not a question, and a
    // pending call or prompt that started after the old question all stay actionable.
    const summary = askWords(row && row.waiting_summary);
    const questionTool = !!(pt && BLOCKING_TOOLS[pt.tool_name] === "question");
    const asksQuestion = questionTool || /^(Wants to know:|Has a question for you$)/.test(summary) || !!(screen && screen.kind === "question");
    if (!asksQuestion) return false;
    if (screen && screen.options && screen.options.length) return false; // a prompt is on the terminal screen right now: the agent has not moved on, whatever the row's old summary says
    if (pt && !questionTool) return false; // another tool is the pending one: a newer request than the question, and its card is current
    const lm = row && row.last_message;
    if (!lm || lm.role !== "assistant") return false;
    const said = Date.parse(lm.at || "");
    if (Number.isNaN(said)) return false;
    const raised = [Date.parse(row.waiting_since || ""), questionTool ? Date.parse(pt.at || "") : NaN].filter(n => !Number.isNaN(n));
    return raised.length > 0 && said > Math.max(...raised) + MOVED_ON_MS;
}

const HOLD = './card_hold.js'; // lazy: the card's place in the chat and its answered state (task #27247)
function needsInputInfo(session) {
    const row = (state.liveSessions || []).find(s => s.session_id === session.session_id) || session;
    const key = deriveSessionState(row);
    if (key === "sleeping") return null;
    // Waiting for a sign-in (#3830): the chat reply says so when it has; otherwise the row.
    const login = loginBySession.has(session.session_id) ? loginBySession.get(session.session_id) : (row.needs_login ? { reason: "" } : null);
    if (login) return { kind: "login", reason: login.reason };
    const pt = pendingToolBySession.get(session.session_id) || null;
    const screen = promptOptionsBySession.get(session.session_id) || null;
    if (agentMovedOn(row, pt, screen)) return null; // the agent said something after it asked: the question is over (#14340)
    if (pt && BLOCKING_TOOLS[pt.tool_name]) return { kind: BLOCKING_TOOLS[pt.tool_name], tool: pt, screen, summary: askWords(row && row.waiting_summary) }; // the event's words stay: a question with no options on the screen (Hermes' free-text clarify) is its summary
    if (hasWorkingDisplayHint(row) && !(screen && screen.options.length)) return null;
    if (row.waiting_for_input && row.waiting_kind !== "login") {
        const summary = askWords(row.waiting_summary);
        // The event says it is a question ("Wants to know: ...", or the tool's own name): the card is headed Question, not Permission needed (#10195).
        return { kind: /^(Wants to know:|Has a question for you$)/.test(summary) || (screen && screen.kind === "question") ? "question" : "permission", tool: pt, screen, summary };
    }
    if ((readsPromptsFromScreen(session) || screen?.po?.usage_limit) && screen && screen.options.length) return { kind: pt ? "permission" : "prompt", tool: pt, screen };
    if (key === "check_terminal") {
        // A new Claude agent that has not started: when the server says Claude is not signed in (#5838's check after the first launch), the card says that, not the generic "startup prompt" (#5852).
        // Only for a session on THIS computer: claude_signed_in is this computer's Claude, and an agent on another server (or seen through Coral Hub) must not send the person to the wrong terminal.
        if (session.agent_type === "claude" && isLocalClaude(row)) {
            // The last status answer is the server's own check of Claude (up to five minutes old, and none at all on a fresh install): when it has not said, the CLI's own status command is asked now, as Codex's is (#6070).
            const signedIn = claudeSignedIn();
            if (signedIn === false) return { kind: "startup", signedOut: true, agent: "claude" };
            if (signedIn === undefined) { askSigninSoon(); askClaudeSignin(); } // the server's last answer, and the CLI itself: whichever says first
        }
        // Codex has a status command too (#6048): asked once for a card, and again by Check again; the CLIs that cannot be asked (Antigravity, Pi) keep the generic card.
        if (session.agent_type === "codex" && isLocalAgent(row)) {
            const known = codexSignedIn;
            if (known === false) return { kind: "startup", signedOut: true, agent: "codex" };
            if (known === undefined) askCodexSignin();
        }
        return { kind: "startup" };
    }
    return null;
}

// ── Needs-input card markup ──────────────────────────────────────────────
// The question leads, large; options are compact chips (or small cards when
// they carry descriptions), numbered like the terminal's keys, with the
// terminal's default outlined. A text option becomes an inline field, "Chat
// about this" a quiet link, and the review step a summary with Submit as the
// primary action. Open terminal is a footer link.

const KICKERS = {
    question: "Question",
    plan: "Plan ready for your review",
    permission: "Permission needed",
    startup: "Waiting in the terminal",
    login: "Sign-in needed",
    prompt: "Needs your input",
};

function agentDisplayName(session) {
    const at = (session && session.agent_type) || "claude";
    if (at === "agy" || at === "antigravity" || at === "gemini") return "Antigravity";
    if (at === "codex") return "Codex";
    if (at === "pi") return "Pi";
    return "Claude";
}

// data-label is the on-screen label (what the server checks before
// answering); the button shows the hook's full label when the screen's was
// cut off by wrapping.
function optionButtonHtml(o, desc, fullLabel) {
    return `<button type="button" class="cni-answer${o.selected ? " is-default" : ""}" data-n="${Number(o.n)}" data-label="${escapeHtml(o.label)}" data-action="select">`
        + `<kbd class="cni-key">${o.n}</kbd>`
        + `<span class="cni-answer-text"><span class="cni-answer-label">${escapeHtml(fullLabel || o.label)}</span>`
        + (desc ? `<span class="cni-answer-desc">${escapeHtml(desc)}</span>` : "")
        + `</span></button>`;
}

// A multi-select option (#5232): a box the digit toggles, its mark read from the terminal (never flipped here),
// answering nothing until Submit.
function checkOptionButtonHtml(o, desc, fullLabel) {
    return `<button type="button" class="cni-answer cni-check${o.checked ? " is-checked" : ""}" role="checkbox" aria-checked="${o.checked ? "true" : "false"}" data-n="${Number(o.n)}" data-label="${escapeHtml(o.label)}" data-action="toggle">`
        + `<kbd class="cni-key">${Number(o.n)}</kbd>`
        + `<span class="cni-box" aria-hidden="true">${o.checked ? "\u2714" : ""}</span>`
        + `<span class="cni-answer-text"><span class="cni-answer-label">${escapeHtml(fullLabel || o.label)}</span>`
        + (desc ? `<span class="cni-answer-desc">${escapeHtml(desc)}</span>` : "")
        + `</span></button>`;
}

// The phone's bottom bar (mobile.css, the same query): there the standing permission (the CLI's "Yes, and don't ask again", "allow all ... this session") is not one of the bar's buttons but a quiet 44 px text
// button in the card above it, so a permanent allow costs a deliberate reach (UI/UX's call on #9562, #9583). Same words as the CLI's option; a desktop card is unchanged.
const ULC = './usage_limit_card.js';
const BAR_QUERY = '(max-width: 767px), (pointer: coarse) and (max-height: 500px) and (max-width: 950px)';
const phoneBar = () => typeof matchMedia === 'function' && matchMedia(BAR_QUERY).matches;

function answerControlsHtml(info, descriptions = {}, fullLabels = {}) {
    const opts = (info.screen && info.screen.options) || [];
    if (!opts.length) return { body: "", foot: "" };
    const review = ((info.screen && info.screen.review) || []).length > 0;
    const selects = opts.filter(o => (o.action || "select") === "select");
    const texts = opts.filter(o => o.action === "text");
    const chats = opts.filter(o => o.action === "chat");
    let body = "";
    let foot = "";
    if (review) {
        // Submit answers / Cancel: footer actions, Submit primary
        foot += selects.map((o, i) => `<button type="button" class="cni-answer btn ${i === 0 ? "btn-primary" : ""}" data-n="${Number(o.n)}" data-label="${escapeHtml(o.label)}" data-action="select">${escapeHtml(o.label)}</button>`).join("");
    } else if (selects.length) {
        const withDesc = selects.some(o => descriptions[fullLabels[o.label] || o.label] || descriptions[o.label]);
        const multi = !!(info.screen && info.screen.multi);
        const button = multi ? checkOptionButtonHtml : optionButtonHtml;
        const apart = !multi && !withDesc && info.kind === "permission" && phoneBar() && selects.length > 1 ? standingOptions(selects) : []; // out of the bar, above it: every answer that is not plainly one-time (standing_option.js fails closed)
        if (apart.length) body += `<div class="cni-standing">${apart.map(o => optionButtonHtml(o, "", fullLabels[o.label])).join("")}</div>`;
        body += `<div class="cni-options ${withDesc ? "cni-options-cards" : "cni-options-chips"}${info.kind === "question" && !multi && !withDesc ? " cni-options-stacked" : ""}"${multi ? ` role="group" aria-label="Pick everything that applies"` : ""}>`
            + selects.filter(o => !apart.includes(o)).map(o => button(o, descriptions[fullLabels[o.label] || o.label] || descriptions[o.label], fullLabels[o.label])).join("") + `</div>`;
        const submit = info.screen && info.screen.submit;
        if (multi && submit) foot += `<button type="button" class="cni-answer btn btn-primary cni-submit" data-n="0" data-label="${escapeHtml(submit.label)}" data-action="submit">${escapeHtml(submit.label)}</button>`;
    }
    for (const o of texts) {
        const placeholder = /^type something/i.test(o.label) ? "Or type your own answer…" : `${o.label.replace(/\.$/, "")}…`;
        body += `<form class="cni-text-form" data-n="${Number(o.n)}" data-label="${escapeHtml(o.label)}" data-action="text">`
            + `<div class="cni-attach image-attachments" hidden></div>` // the images pasted or added here (card_attach.js, #11386)
            + `<input type="text" class="field cni-text-input" placeholder="${escapeHtml(placeholder)}" aria-label="${escapeHtml(o.label)}">`
            + `<button type="button" class="btn cni-attach-btn" aria-label="Add image" title="Add an image: it is sent with your answer"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg></button><input type="file" class="cni-attach-input" accept="${escapeAttr(PICKER_ACCEPT)}" multiple hidden tabindex="-1" aria-hidden="true">`
            + `<button type="submit" class="btn">Send</button></form>`;
    }
    for (const o of chats) {
        foot = `<button type="button" class="cni-link cni-answer" data-n="${Number(o.n)}" data-label="${escapeHtml(o.label)}" data-action="chat">${escapeHtml(o.label)} instead</button>` + foot;
    }
    return { body, foot };
}

function reviewHtml(info) {
    const items = (info.screen && info.screen.review) || [];
    if (!items.length) return "";
    return `<dl class="cni-review">` + items.map(it =>
        `<div class="cni-review-row"><dt>${escapeHtml(it.question)}</dt><dd>${escapeHtml(it.answer || "—")}</dd></div>`).join("") + `</dl>`;
}

// A Dismiss is offered for a request of the agent's own kinds (#11352): the same rule as the Inbox row's (dismiss_wait.js, loaded when it is pressed). Through Coral Hub the machine answers anyone but the owner 403.
function canDismissWait(session, kind) {
    return !!(session && session.session_id && (kind === "permission" || kind === "question" || kind === "plan"));
}

// The answers that refuse a request where the parser gave the option no kind: the same words as the server's (rejectLabel in prompt_answer.go); "None" and "Nothing" are not refusals.
const REFUSAL_WORDS = /^(no|reject|deny|denied|decline|disallow|cancel|not now|don['\u2019]?t allow|do not allow)\b/i;

function needsInputHtml(info, session) {
    if (info.sentHtml) return info.sentHtml;
    const inp = (info.tool && info.tool.input) || {};
    // A request the server says can only be rejected here (too long to show whole, or holding characters that hide what it does, #11395) offers Reject alone, whatever the answers list: the person cannot allow what they cannot read.
    // A request the server says can only be rejected here (longer than a card shows, or holding characters that hide what it does) offers the refusing answers alone, for every agent: the pending tool the hook
    // reported (Claude, Pi, opencode: input.only_reject) or the prompt read from the screen (Codex, agy, Gemini: screen.only_reject). The server refuses an Allow for it as well (#11399).
    const refuses = o => o.kind === "reject" || (o.kind !== "allow_once" && o.kind !== "allow_always" && REFUSAL_WORDS.test(String(o.label || ""))); // the server's parsed kind decides; the words only where it has none
    const onlyReject = info.kind === "permission" && (inp.only_reject === true || info.screen?.only_reject === true);
    if (onlyReject && info.screen) info = { ...info, screen: { ...info.screen, options: (info.screen.options || []).filter(refuses) } };
    const onlyRejectNote = String(inp.note || info.screen?.note || info.screen?.po?.hook_note || "");
    const screen = info.screen || {};
    const onScreen = (screen.options || []).length > 0;
    const screenQuestion = onScreen ? (screen.question || "") : "";
    const screenTitle = onScreen ? (screen.title || "") : ""; // the dialog's heading line, when it has one (#306)
    const name = agentDisplayName(session);
    let kicker = KICKERS[info.kind] || "Needs your input";
    let question = "";
    let context = (onlyReject || screen.po?.hook_note) && onlyRejectNote ? `<div class="cni-context-text cni-note" role="note">${escapeHtml(onlyRejectNote)}</div>` : "";
    let descriptions = {};

    let fullLabels = {};
    if (info.kind === "question") {
        const qs = Array.isArray(inp.questions) ? inp.questions : [];
        for (const q of qs) {
            for (const o of Array.isArray(q.options) ? q.options : []) {
                const label = typeof o === "string" ? o : (o && o.label);
                const desc = typeof o === "object" && o ? o.description : "";
                if (label && desc) descriptions[label] = desc;
            }
        }
        // The screen can cut a long question or label short (wrapping); use
        // the hook's full text for whichever one matches what is on screen.
        const norm = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase();
        const onScreenQ = norm(screenQuestion);
        const match = onScreenQ ? qs.find(q => { const h = norm(q.question); return h && (h === onScreenQ || h.endsWith(onScreenQ) || onScreenQ.endsWith(h) || h.includes(onScreenQ)); }) : null;
        question = (match && match.question) || screenQuestion || (qs[0] && qs[0].question) || String(info.summary || "").replace(/^Wants to know:\s*/, "").replace(/^Has a question for you$/, "") || "";
        const hookLabels = (match ? match.options : qs.flatMap(q => q.options || [])) || [];
        for (const o of (screen.options || [])) {
            const full = hookLabels.find(h => {
                const hLabel = typeof h === "string" ? h : (h && h.label);
                const a = norm(hLabel), b = norm(o.label);
                return a && b && a !== b && a.startsWith(b);
            });
            if (full) fullLabels[o.label] = typeof full === "string" ? full : full.label;
        }
        if (!onScreen && qs.length) {
            // No live options (yet): list the questions from the hook
            context = qs.map(q => `<div class="cni-static-q">${escapeHtml(q.question || "")}`
                + (Array.isArray(q.options) && q.options.length ? `<ul>${q.options.map(o => `<li>${escapeHtml(typeof o === "string" ? o : (o && o.label) || "")}</li>`).join("")}</ul>` : "") + `</div>`).slice(1).join("");
        }
    } else if (info.kind === "plan") {
        question = screenQuestion ? "Ready to proceed with this plan?" : `${name} has a plan ready`;
        if (inp.plan) context = `<div class="cni-plan message-text">${renderMarkdown(inp.plan, undefined, 'chat')}</div>`;
    } else if (info.kind === "permission") {
        const tool = info.tool && info.tool.tool_name;
        if (tool) kicker = `Permission needed · ${escapeHtml(tool)}`;
        question = screenQuestion || (tool ? `Allow ${tool}?` : (info.summary || "The agent is waiting for you"));
        const patterns = Array.isArray(inp.patterns) ? inp.patterns.filter(x => typeof x === "string" && x) : [];
        const more = typeof inp.more_patterns === "string" ? inp.more_patterns : ""; // "and 2 more patterns": the count of the ones the server did not list (opencode, #11395)
        const screenTarget = info.screen && typeof info.screen.target === "string" ? info.screen.target : ""; // the lines above the screen's question, where the CLI shows what it asks (Codex, agy, Gemini send no tool input)
        const target = markHidden(inp.command || inp.file_path || inp.path || inp.url || inp.query || inp.pattern || patterns.join("\n") || screenTarget || "", { strict: true });
        if (inp.description && inp.command) context += `<div class="cni-context-text">${escapeHtml(inp.description)}</div>`;
        // The whole request, as text, wrapped, in a box that scrolls (a keyboard can scroll it once it is long enough to): a command cut short or hidden off to the side is one the person cannot judge (#11395).
        if (target) context += `<pre class="cni-target"${target.length > 160 ? ` tabindex="0" role="region" aria-label="The whole request, scrollable"` : ""}><code>${escapeHtml(target)}</code></pre>`;
        if (patterns.length && target !== patterns.join("\n")) context += `<div class="cni-context-text cni-patterns">Covers: ${escapeHtml(patterns.join(", "))}${more ? " " + escapeHtml(more) : ""}</div>`;
        else if (more) context += `<div class="cni-context-text cni-patterns">${escapeHtml(more)}</div>`;
        else if (info.summary && info.summary !== question) context += `<div class="cni-context-text cni-ask">${escapeHtml(info.summary)}</div>`; // what is asked, from the event, as the Inbox row says it (#10141)
    } else if (info.kind === "prompt") {
        question = screenQuestion || "The agent is waiting for you";
    } else {
        if (info.signedOut) {
            kicker = "Sign-in needed";
            question = `${agentDisplayName(session)} is not signed in`;
            context = `<div class="cni-context-text">Open the terminal and finish what it asks, such as choosing a theme and signing in. Then press Check again.</div>`;
        } else {
            question = "The agent may be waiting at a startup prompt";
            context = `<div class="cni-context-text">For example, trusting this folder or signing in. Open the terminal, answer it there, then come back and type your first message.</div>`;
        }
    }

    if (info.kind === "login") return loginCardHtml(info, name, kicker);

    const controls = info.readOnly ? { body: "", foot: "" } : answerControlsHtml(info, descriptions, fullLabels); // where the person may not act (a View machine, a read-only Hub) no answer is drawn: it would only fail
    const ulc = screen.po?.usage_limit && (loadedModule(ULC) || void importOnce(ULC).then(refreshNeedsInputCard, () => {})); // the usage-limit menu's heading and Not now, lazy (task #26131)
    if (ulc) ({ kicker, question, context } = ulc.parts(screen.po.usage_limit, question, escapeHtml, controls, info.readOnly));
    const hint = info.readOnly ? `<span class="cni-hint">${escapeHtml(info.readOnly)}</span>` : !onScreen && info.kind !== "startup" ? `<span class="cni-hint">Answer in the terminal</span>` : "";
    // A dialog with a heading (Codex's "Hooks need review", #306): the heading is the card's heading, its text a line under it,
    // instead of the two run together as one line.
    let questionHtml = question ? `<div class="cni-question">${escapeHtml(question)}</div>` : "";
    if (screenTitle && question.startsWith(screenTitle + " ")) {
        questionHtml = `<h3 class="cni-question">${escapeHtml(screenTitle)}</h3>`
            + `<div class="cni-question-detail">${escapeHtml(question.slice(screenTitle.length).trim())}</div>`;
    }
    return `<div class="cni-head"><span class="cni-dot" aria-hidden="true"></span><span class="cni-kicker">${kicker}</span></div>`
        + questionHtml
        + context
        + reviewHtml(info)
        + controls.body
        + `<div class="cni-foot"><button type="button" class="cni-link" data-on-click="terminal-view-open">Open terminal</button>${hint}${!info.readOnly && canDismissWait(session, info.kind) ? `<button type="button" class="cni-link" data-on-click="dismiss-wait" data-session-id="${escapeAttr(session.session_id)}" title="Clear this if the agent is not waiting. Nothing is sent to the agent.">Dismiss</button>` : ""}<span class="cni-foot-spacer"></span>${info.signedOut ? `<button type="button" class="btn cni-recheck" data-on-click="startup-recheck" data-agent="${escapeAttr(info.agent || "claude")}">Check again</button>` : ""}${controls.foot}</div>`;
}

// The sign-in card (#3830): the login happens in the agent's terminal (a browser link and a code
// to paste back, or /login), so the card's one action opens it. reason is the CLI's own message.
function loginCardHtml(info, name, kicker) {
    const reason = info.reason ? `<div class="cni-context-text cni-login-reason">${escapeHtml(info.reason)}</div>` : "";
    // the CLI refused a message: its session was started on another account (#26440). A rare card: its words are lazy (task #26511), and it draws again once they are in.
    const other = /another Claude/.test(info.reason) && (loadedModule("./other_account_card.js") || void importOnce("./other_account_card.js").then(refreshNeedsInputCard, () => {}));
    return `<div class="cni-head"><span class="cni-dot" aria-hidden="true"></span><span class="cni-kicker">${kicker}</span></div>`
        + `<div class="cni-question">${escapeHtml(name)} ${other ? other.q : "needs you to sign in"}</div>`
        + reason
        + `<div class="cni-context-text">${other ? other.c : "Sign in from the terminal. Nothing runs until you do."}</div>`
        + `<div class="cni-foot"><button type="button" class="btn btn-primary cni-login-open" data-on-click="terminal-view-open">Open terminal</button></div>`;
}

// The prompt cards Coral itself made (#3622 F1). Only a control inside one of these, and outside
// any agent-written part of it (a plan is the agent's Markdown), can answer a prompt: rendered
// content can never answer for the Operator, whatever it looks like.
const ownPromptCards = new WeakSet();

/** The Coral prompt card that owns this answer control, or null when the control isn't Coral's. */
export function ownPromptCard(control) {
    const card = control.closest(".chat-needs-input");
    if (!card || !ownPromptCards.has(card) || card.parentElement?.id !== "live-history-messages") return null;
    if (control.closest(".message-text, .cni-plan")) return null;
    return card;
}

// What the card does that a screen reader should say (a box ticked, an answer sent): one polite live region for the page, made with the first card. The card itself is an alert, read out
// whole when it appears; a box that is ticked changes in place (below) so that it is not read out whole again, and this says the change.
let _live = null, _liveFlip = false;
function promptLive() {
    if (_live && _live.isConnected) return _live;
    _live = document.createElement("div");
    _live.id = "coral-prompt-live"; _live.className = "sr-only";
    _live.setAttribute("role", "status"); _live.setAttribute("aria-live", "polite"); _live.setAttribute("aria-atomic", "true");
    document.body.appendChild(_live);
    return _live;
}
/** Say `message` to a screen reader, once. */
export function announcePrompt(message) {
    _liveFlip = !_liveFlip;
    promptLive().textContent = message + (_liveFlip ? "" : "\u00a0"); // the same words twice are still a change
}

// The waiting pill over the chat says what the card in the chat says, so it is not drawn beside it while the card is on screen; scrolled away from the card (up in a long chat) the pill is the
// cue again (#5895 review). The capture wrapper carries "card-in-view" while at least a tenth of the card is on screen; the stylesheet hides the pill on that class. A card taken out of the page
// is not on screen, so the class goes with it.
let _cardWatch = null; // { el, observer }
function watchCardInView(el) {
    const wrap = document.getElementById("capture-wrapper");
    if (!wrap) return;
    if (_cardWatch && _cardWatch.el === el) return;
    unwatchCardInView();
    if (typeof IntersectionObserver === "undefined") { wrap.classList.add("card-in-view"); _cardWatch = { el, observer: null }; return; } // cannot tell: keep one message, the card
    const observer = new IntersectionObserver(entries => {
        const last = entries[entries.length - 1];
        if (last) wrap.classList.toggle("card-in-view", last.intersectionRatio >= 0.1);
    }, { threshold: [0, 0.1] });
    observer.observe(el);
    _cardWatch = { el, observer };
    keepAnswersOnScreenSoon(); // a new card: its answers come into view (#6727)
}

// The answers of the open card stay on screen when the pane under them shrinks (#6727, the phone chat audit #6712): the on-screen keyboard took more than half of a phone's height and left the card with
// its title showing and Yes and No below the fold. When the card appears, and when the window or the visual viewport is resized while the card is on screen, the chat scrolls so the last answer is at the bottom
// of the pane. A person who has scrolled away from the card (up in a long chat) is not moved: that is the class the card-in-view watch keeps.
let _answersTimer = 0;
function keepAnswersOnScreen() {
    const el = _cardWatch && _cardWatch.el;
    // A delayed card adjustment must respect a reader who moved up meanwhile.
    if (!el || !el.isConnected || !state.autoScroll) return;
    const answers = el.querySelectorAll(".cni-answer");
    const last = answers[answers.length - 1], pane = el.parentElement;
    if (!last || !pane) return;
    const pr = pane.getBoundingClientRect(), lr = last.getBoundingClientRect();
    if (lr.bottom > pr.bottom - 4) pane.scrollTop += lr.bottom - pr.bottom + 8;
}
function keepAnswersOnScreenSoon() { clearTimeout(_answersTimer); _answersTimer = setTimeout(keepAnswersOnScreen, 120); } // timeout-ok: the layout settles after the keyboard or the card appears
const _onViewResize = () => { const w = document.getElementById("capture-wrapper"); if (w && w.classList.contains("card-in-view")) keepAnswersOnScreenSoon(); };
window.addEventListener("resize", _onViewResize);
if (window.visualViewport) window.visualViewport.addEventListener("resize", _onViewResize);
function unwatchCardInView() {
    if (!_cardWatch) return;
    if (_cardWatch.observer) _cardWatch.observer.disconnect();
    _cardWatch = null;
    const wrap = document.getElementById("capture-wrapper");
    if (wrap) wrap.classList.remove("card-in-view");
}

// The card's Check again (#6048): the CLI's own non-interactive status command, asked now (GET /api/system/cli-check?signin=1), not the last background answer (up to five minutes old). Claude's
// answer goes to the sign-in line as well; Codex's is kept here. An answer that does not come (signed_in absent: the CLI cannot be asked, or did not answer) leaves the card as it was and says so.
let codexSignedIn; // true, false, or undefined (not asked, or no answer)
let _codexAskedAt = 0;
let _lastCard = null; // { container, session } of the last sync: the card is drawn again at once after an answer
async function askSignin(type) {
    try {
        const resp = await fetch(`/api/system/cli-check?type=${encodeURIComponent(type)}&signin=1&source=cli_recheck`, { cache: "no-store" });
        if (!resp.ok) return undefined;
        const data = await resp.json();
        return typeof data.signed_in === "boolean" ? data.signed_in : undefined;
    } catch { return undefined; }
}
let _claudeAskedAt = 0;
function askClaudeSignin() {
    const now = Date.now();
    if (now - _claudeAskedAt < 30_000) return;
    _claudeAskedAt = now;
    askSignin("claude").then(v => { if (typeof v === "boolean") setClaudeSignedIn(v); if (_lastCard) syncNeedsInputCard(_lastCard.container, _lastCard.session); });
}
function askCodexSignin() {
    const now = Date.now();
    if (now - _codexAskedAt < 30_000) return;
    _codexAskedAt = now;
    askSignin("codex").then(v => { codexSignedIn = v; if (_lastCard) syncNeedsInputCard(_lastCard.container, _lastCard.session); });
}
registerActions({
    'startup-recheck': async el => {
        const type = el.dataset.agent === "codex" ? "codex" : "claude";
        el.disabled = true; el.textContent = "Checking…";
        const v = await askSignin(type);
        if (type === "claude") setClaudeSignedIn(v); else codexSignedIn = v;
        if (_lastCard) syncNeedsInputCard(_lastCard.container, _lastCard.session);
        const name = type === "codex" ? "Codex" : "Claude";
        announcePrompt(v === true ? `${name} is signed in. Type your first message.` : v === false ? `${name} is still not signed in.` : `Could not tell whether ${name} is signed in.`);
        const again = document.querySelector(".cni-recheck");
        if (again) { again.disabled = false; again.textContent = "Check again"; }
    },
});

export function refreshNeedsInputCard() {
    if (_lastCard) syncNeedsInputCard(_lastCard.container, _lastCard.session);
}

// The keyboard stays on the page when the card changes (#10247): drawn again with new words it is put back on the same answer, and answered (the card goes) it goes to the message box, where the
// person types next; never to the body, where the next Tab starts again from the top of the page. A card that changes while the keyboard is elsewhere does not move it.
function cardFocusKey(card) {
    const a = document.activeElement;
    if (!a || !card.contains(a)) return null;
    const cls = [...a.classList].find(c => c.startsWith("cni-"));
    return cls ? `.${cls}${a.dataset.n ? `[data-n="${CSS.escape(a.dataset.n)}"]` : ""}` : "";
}
// The chat draws its history again and lifts the card out and back, or draws a new card element for the same question (a slow page does it between two of the card's own draws): the keyboard falls to
// the body, and the card drawn next found it nowhere or put it on its first answer. The answer the keyboard was on is kept for a moment, per agent, and a card drawn while the keyboard is on the body puts
// it back there (task #27975: the frontier flake of needs_input_focus, seen on plain main too).
const HELD_MS = 1500;
let _held = null; // { sid, key, at }
function noteHeld(card) {
    const key = cardFocusKey(card);
    if (key !== null) _held = { sid: card._sid, key, at: Date.now() };
    else if (document.activeElement && document.activeElement !== document.body && _held?.sid === card._sid) _held = null; // the keyboard went somewhere on purpose
}
const heldKey = sid => (_held && _held.sid === sid && Date.now() - _held.at < HELD_MS && (!document.activeElement || document.activeElement === document.body) ? _held.key : null);
function focusAfterCard(card, key) {
    const now = document.activeElement;
    if (now && now !== document.body) return; // something took it: leave it
    const again = key && card.isConnected ? card.querySelector(key) : null;
    if (key && !again) return; // the card is drawn without that answer for a moment (a read that came before the screen's answers): the message box is not where the keyboard goes; the next draw puts it back on the answer (heldKey)
    const box = document.getElementById("command-input");
    const to = again || (box && box.getClientRects().length > 0 ? box : null);
    if (to) to.focus();
}

export function syncNeedsInputCard(container, session) {
    _lastCard = { container, session };
    const raw = needsInputInfo(session), info = loadedModule(HOLD)?.read(session.session_id, raw) ?? raw;
    if (info && session.hubReadOnly) info.readOnly = (session.hubReadOnly.chip || "View only"); // part of the card's key: a change of access draws it again
    let el = container.querySelector(":scope > .chat-needs-input");
    if (el) { el._sid = session.session_id; noteHeld(el); }
    if (!info) {
        if (el) { const key = cardFocusKey(el); el.remove(); if (key !== null) focusAfterCard(el, null); }
        if (cardAttach) cardAttach.clearCardImages(session.session_id); // the question is gone: so are the images that were to answer it (none, while the module has not loaded)
        unwatchCardInView();
        return;
    }
    const key = JSON.stringify(info) + (phoneBar() ? '|bar' : '') + (loadedModule(ULC) ? '|u' : '') + (loadedModule("./other_account_card.js") ? '|o' : ''); // the form of the answers follows the window's width; the usage-limit menu's lazy heading and the other-account words (task #26511) draw it again once they are in
    const shape = JSON.stringify(info, (k, v) => (k === "checked" ? undefined : v)); // the card but for its boxes' marks
    promptLive();
    if (!el) {
        el = document.createElement("div");
        el._wantsKeyboard = true; el._sid = session.session_id;
        el.className = "chat-needs-input";
        el.setAttribute("role", "alert");
        ownPromptCards.add(el);
        el.addEventListener("focusin", () => noteHeld(el)); // where the keyboard is on the card, for a card lifted out and back (heldKey)
    }
    if (el.dataset.key !== key && el._shape === shape && info.screen && info.screen.multi) {
        // Only a box's mark changed (a multi-select toggle): change it in place, so the control that has focus keeps it and the alert is not read out again.
        for (const o of info.screen.options || []) {
            const b = el.querySelector(`.cni-check[data-n="${Number(o.n)}"]`);
            if (!b) continue;
            b.classList.toggle("is-checked", !!o.checked);
            b.setAttribute("aria-checked", o.checked ? "true" : "false");
            const box = b.querySelector(".cni-box");
            if (box) box.textContent = o.checked ? "\u2714" : "";
        }
        el.dataset.key = key;
    } else if (el.dataset.key !== key) {
        // Keep an answer being typed if the card re-renders
        const open = Array.from(el.querySelectorAll(".cni-text-form")).find(f => f.querySelector("input.cni-text-input").value || document.activeElement === f.querySelector("input.cni-text-input"));
        const typing = open ? { n: open.dataset.n, value: open.querySelector("input.cni-text-input").value, focused: document.activeElement === open.querySelector("input.cni-text-input") } : null;
        el.dataset.key = key; el._shape = shape;
        const focusKey = cardFocusKey(el) ?? (el.isConnected ? heldKey(session.session_id) : null); // a card element not in the page yet is focused once it is (below)
        el.innerHTML = needsInputHtml(info, session);
        if (focusKey !== null) focusAfterCard(el, focusKey);
        const form = typing && el.querySelector(`.cni-text-form[data-n="${typing.n}"]`);
        if (form) {
            const input = form.querySelector("input.cni-text-input");
            input.value = typing.value;
            if (typing.focused) input.focus();
        }
    }
    if (el.querySelector(".cni-attach,.cni-hint,.cni-note")) { // a card that takes an answer in words has the image strip: its code loads with the first one, not at start (#11403)
        if (cardAttach) cardAttach.drawCardImages(el, session.session_id); // images added to the answer stay when the card is drawn again
        else importOnce('./card_attach.js').then(m => { cardAttach = m; if (el.isConnected) m.drawCardImages(el, session.session_id); }).catch(() => {});
    }
    // Same slot as the Working row: below Sent messages, above Queued ones
    if (loadedModule(HOLD)) loadedModule(HOLD).place(container, el);
    else { container.append(el); importOnce(HOLD); }
    watchCardInView(el);
    if (el._wantsKeyboard ) { const back = heldKey(session.session_id), to = back && el.querySelector(back); if (to) { to.focus({ preventScroll: true }); el._wantsKeyboard = false; } } // a card element drawn new for the same question takes the keyboard back to the answer it was on, not to its first one
    if (el._wantsKeyboard) importOnce('./needs_input_focus.js').then(m => { if (m.takeKeyboard(el)) el._wantsKeyboard = false; }); // until it has had its turn: a card lifted out for a moment while the chat draws, or drawn before its answers, asks again at its next draw (#18822)
}

// The numbers a question's answers are labelled with pick them (1 Red, 2 Blue), from the keyboard in the card (#10410).
document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !/^[1-9]$/.test(e.key)) return;
    const a = document.activeElement;
    if (!a || !(a instanceof Element) || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable) return;
    const card = a.closest(".chat-needs-input");
    if (!card || !ownPromptCards.has(card)) return;
    const b = card.querySelector(`.cni-answer[data-n="${e.key}"]:not(:disabled)`);
    if (b) { e.preventDefault(); b.click(); }
});

// A change of what the person may do on this computer (the Hub says so) draws the card again: answers come or go.
document.addEventListener('coral:hub-access-changed', () => refreshNeedsInputCard());
