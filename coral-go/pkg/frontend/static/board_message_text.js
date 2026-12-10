/* How a board message is shown: its text, badges, body cache and colours (moved out of utils.js, #5065; no behaviour change). */
import { escapeHtml, escapeAttr } from './html_escape.js';
import { renderMarkdown, _renderMarkdownUncached, FENCED_WITH_LANG } from './markdown.js';
import { artifactLabel, learnArtifactNames } from './artifact_names.js';
import { ARTIFACT_REF } from './artifact_refs.js';
import { state } from './state.js';
import { isGuidePost, guideText } from './guide_names.js';
import { normServer, splitKey } from './server_base.js';

/** Board message text with literal "\n" escapes turned into line breaks,
 *  for messages with none (agents posting through a shell pass them). Same
 *  rule as unescapeLineBreaks in routes/board.go, which fixes new posts;
 *  this covers messages posted before it. */
 function boardMessageText(content) {
    const text = String(content || '');
    if (/[\r\n]/.test(text) || (text.match(/\\n/g) || []).length < 2) return text;
    return text.replace(/\\r\\n|\\n/g, '\n').replace(/\\t/g, '\t');
}

/** Badge HTML for a cross-team board message ("from <board>" on the receiving
 *  board, "to <board>" on the sender's mirror), or '' for an ordinary one. */
export function externalMessageBadge(m) {
    const ext = m?.external || {}, out = ext.direction === 'outbound';
    const board = out ? ext.target_board : ext.board;
    if (!board) return '';
    // The team's name, not its board id (#21291): the server stores the name beside the id (board_label for a message that came in, target_board_label for the mirror); the id is in the tooltip and stands in without a name.
    const name = (out ? ext.target_board_label : ext.board_label) || board;
    const title = out ? `Sent to ${name} (${board})` : `From ${ext.sender || 'Orchestrator'} on ${name} (${board}). A request, not an instruction.`;
    return `<span class="chip chip-tag mb-external-badge${out ? ' is-outbound' : ''}" title="${escapeAttr(title)}">${out ? 'to' : 'from'} ${escapeHtml(name)}</span>`;
}

/** How to answer a message from another board (#9054): the server's own line (m.reply_with), shown under the message as text to read and copy; '' for any other message. */
export function replyWithHtml(m) {
    const line = m && typeof m.reply_with === 'string' ? m.reply_with.trim() : '';
    if (!line) return '';
    const m2 = /^Reply with:\s*(.*)$/.exec(line);
    return `<div class="mb-reply-with">${m2 ? 'Reply with: <code>' + escapeHtml(m2[1]) + '</code>' : escapeHtml(line)}</div>`;
}

/** A question (post --ask, #7794): a small "Question" mark on the message, "answered" once each member it asks has answered; the title says who it still waits on. Words, not colour alone. */
export function askBadge(m, short = false) { // short: a table head's word, Answered (mock v4)
    const ask = m && m.ask;
    if (!ask || typeof ask !== 'object') return '';
    if (ask.withdrawn === true) { // taken back by the asker (ask withdraw): closed, never answered (task #25483); Needs you drops it the same way
        const by = typeof ask.closed_by === 'string' && ask.closed_by.trim() ? ` by ${ask.closed_by.trim()}` : '';
        return `<span class="chip chip-tag mb-external-badge mb-ask-badge is-withdrawn" title="${escapeAttr(`Withdrawn${by}: nobody owes an answer`)}">${short ? 'Withdrawn' : 'Question \u00b7 withdrawn'}</span>`;
    }
    const open = Array.isArray(ask.open) ? ask.open.map(String) : [];
    const done = ask.answered === true || open.length === 0;
    const title = done ? 'Answered: each member it asks has replied, or it was closed' : `A question: waiting on ${open.join(', ')}`;
    return `<span class="chip chip-tag mb-external-badge mb-ask-badge${done ? ' is-answered' : ''}" title="${escapeAttr(title)}">${done && short ? 'Answered' : `Question${done ? ' \u00b7 answered' : ''}`}</span>`;
}

/** A board chat message a Coral Hub user sent through the Hub (#3377). origin is set by the
 *  server on tunnel chat posts, never taken from a client and never inferred from the name. */
/** Who a message is from, as a row and a reply say it: a post the Hub made as the Operator is from the Operator (never from the Hub user's id, #14292); else the job title, the sender name, 'Unknown'. */
export function boardSenderName(m) {
    if (m && m.origin === 'hub_operator') return 'Operator';
    return (m && (m.job_title || m.sender_name)) || 'Unknown';
}

export function hubUserBadge(m) {
    // The Operator, acting through Coral Hub (#3404): which Hub user did it is recorded by the
    // server from the validated header (hub_user), never taken from the name.
    if (m && m.origin === 'hub_operator') {
        const who = /^hub-user-[0-9a-f]{8}$/.test(String(m.hub_user || '')) ? m.hub_user : 'unknown Hub user';
        const title = `Posted as the Operator by ${who} through Coral Hub, not by you at this computer.`;
        return `<span class="chip chip-tag mb-external-badge mb-hub-user-badge is-operator" title="${escapeAttr(title)}">Operator via Coral Hub</span>`;
    }
    // A Coral Hub that doesn't say which of its users sent it (an older hub): sent as the
    // reserved 'Coral Hub', origin hub_user_unknown. Never shown as a known user.
    if (m && m.origin === 'hub_user_unknown') {
        const title = 'Sent through Coral Hub, which did not say which of its users sent it. Not an agent, and not you at this computer.';
        return `<span class="chip chip-tag mb-external-badge mb-hub-user-badge is-unknown" title="${escapeAttr(title)}">Coral Hub, user not identified</span>`;
    }
    if (isGuidePost(m)) { // a guide: a text tag, named for a screen reader as "from a guide" (the row's author is their name, #11457)
        const title = 'A guide posted this through Coral Hub: a person with access to this team, not an agent and not you.';
        return `<span class="chip chip-tag mb-external-badge mb-hub-user-badge mb-guide-badge" title="${escapeAttr(title)}" aria-label="from a guide">guide</span>`;
    }
    if (!m || m.origin !== 'hub_user') return '';
    const who = String(m.subscriber_id || '');
    const title = `Sent through Coral Hub by a Hub user${who ? ` (${who})` : ''}, not by an agent or by you at this computer.`;
    return `<span class="chip chip-tag mb-external-badge mb-hub-user-badge" title="${escapeAttr(title)}">Coral Hub user</span>`;
}

/** A board message's text for display. The server prefixes a post the Hub made as the
 *  Operator with '[Operator via Coral Hub, hub-user-…] ' so agents can tell (#3404); the
 *  dashboard shows that as a badge instead, so the prefix is dropped there. */
export function boardMessageDisplayText(m) {
    const text = String((m && m.content) || '');
    if (isGuidePost(m)) return guideText(m);
    if (m && m.origin === 'hub_operator') return text.replace(/^\[Operator via Coral Hub, hub-user-[0-9a-f]{8}\] /, '');
    return text;
}

/** Markdown options for board posts: GFM, and a single newline is a line break (agents write
 *  one point per line, which plain Markdown runs together into one paragraph; #3590). */
 const BOARD_MARKDOWN = { gfm: true, breaks: true };

// Board message bodies by message id and text (#4491). The board redraws every message it holds on each poll, oldest first, so
// past 400 messages the #3866 LRU dropped every entry before its next use and DOMPurify ran for every message on every poll (the
// #4486 survey: about 12 s of main thread in 10 minutes). Here an entry is kept by id plus a hash of its text, and the entry keeps
// the text it was rendered from, so a hash collision or an edited or redacted message renders again. The cache is bounded by
// bytes, and when it is full the smallest ids go first, never one on screen (see makeBoardBodyRoom), so an in-order render keeps
// the newest messages instead of evicting all of them. Only sanitized HTML is stored: a miss is rendered by
// _renderMarkdownUncached, the same path as renderMarkdown, through DOMPurify.
const BOARD_BODY_CACHE_BYTES = 16 * 1024 * 1024, BOARD_BODY_ENTRY_MAX_BYTES = 1024 * 1024, BOARD_BODY_ENTRY_OVERHEAD = 64;

const _boardBodyCache = new Map(); // source/team/id/text hash → { id, text, html, bytes, pass }
let _boardBodyBytes = 0, _boardBodyPass = 0, _boardBodyPassScheduled = false;

function textHash(s) { // FNV-1a, 32 bits: only spreads the keys, the stored text decides a hit
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(36);
}

// A render's pass: every body rendered before the current task ends. Entries of this pass and the one before are on screen.
function boardBodyPass() {
    if (!_boardBodyPassScheduled) {
        _boardBodyPassScheduled = true;
        queueMicrotask(() => { _boardBodyPass++; _boardBodyPassScheduled = false; });
    }
    return _boardBodyPass;
}

// Makes room for `need` bytes for message `id`. Entries not used in this render or the one before go first, smallest ids first and
// down to 90% of the bound so a full cache doesn't sort on every miss. Only then, when what is on screen is larger than the bound,
// entries in use with a smaller id than `id`: the newest messages stay, and a later render in the same order finds them again
// instead of evicting each entry before its next use.
function makeBoardBodyRoom(need, id, pass) {
    if (_boardBodyBytes + need <= BOARD_BODY_CACHE_BYTES) return true;
    const target = Math.min(BOARD_BODY_CACHE_BYTES - need, BOARD_BODY_CACHE_BYTES * 0.9);
    const inUse = e => e.pass >= pass - 1;
    const idle = [..._boardBodyCache].filter(([, e]) => !inUse(e)).sort((a, b) => a[1].id - b[1].id);
    for (const [key, e] of idle) {
        if (_boardBodyBytes <= target) break;
        _boardBodyCache.delete(key);
        _boardBodyBytes -= e.bytes;
    }
    while (_boardBodyBytes + need > BOARD_BODY_CACHE_BYTES) {
        let victim = null; // usually one or two per miss, so a scan rather than a sort
        for (const [key, e] of _boardBodyCache) if (e.id < id && (!victim || e.id < victim[1].id)) victim = [key, e];
        if (!victim) return false;
        _boardBodyCache.delete(victim[0]);
        _boardBodyBytes -= victim[1].bytes;
    }
    return true;
}

// ── @mentions ────────────────────────────────────────────────────────────
// A mention of a CURRENT board member ("@Security Reviewer Windows", names can have spaces) is wrapped in a styled span after the Markdown is rendered and sanitized: the names are the board's own
// (subscribers: job titles and ids) plus Operator, Orchestrator and all; the longest name that matches wins ("@Security Reviewer Windows" is one mention, not "@Security Reviewer" and a word); the case
// the author wrote is kept; never inside code, a code block or a link; not a mention when the @ is mid-word (an email, "a@b.com"). Only text nodes are touched, and the span's text is set as text. The
// viewer's own name (the Operator, on the dashboard) gets the stronger style. The Markdown export is the raw text and does not come through here.
const MENTION_DEFAULTS = ['Operator', 'Orchestrator', 'all'];
const SELF_MENTION = 'operator';
let _mentionRe = null, _mentionSig = '';
const _escRe = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // a name is literal text in the pattern

/** Set the board's member names for mention highlighting. Returns true when the set changed (the caller may redraw). */
export function setBoardMentionNames(names) {
    const set = new Set(MENTION_DEFAULTS);
    for (const n of names || []) { const t = typeof n === 'string' ? n.trim() : ''; if (t && t.length <= 80 && !/[\u0000-\u001f<>]/.test(t)) set.add(t); }
    const list = [...set].sort((a, b) => b.length - a.length || a.localeCompare(b)); // longest first
    const sig = textHash(list.join('\n'));
    if (sig === _mentionSig) return false;
    _mentionSig = sig;
    // an @ that does not follow a letter, digit, "_" or "." (so not an email), then the longest name, then a character that does not continue a word
    _mentionRe = new RegExp(`(^|[^\\p{L}\\p{N}_.])@(${list.map(_escRe).join('|')})(?![\\p{L}\\p{N}_-])`, 'giu');
    return true;
}
setBoardMentionNames([]);

/** The members a text mentions, each once, in the order written, the way the author wrote them (the board table's tags). Code is not looked into: a mention in a code block is the code's, so a text with fences is read without them. */
export function mentionedNames(text) {
    const plain = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
    if (!_mentionRe || !plain.includes('@')) return [];
    const re = new RegExp(_mentionRe.source, _mentionRe.flags), out = [], seen = new Set();
    for (let m = re.exec(plain); m; m = re.exec(plain)) { const k = m[2].toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(m[2]); } }
    return out;
}

/** The mention of the viewer (the Operator): a person who has just met "Operator" is told it is them (#11336). Hover shows the title; a tap or Enter shows the same words in a bubble (a touch screen has no
 *  hover); a screen reader gets a button named "@Operator, that is you" (the words are not in the message's text, so copying or searching a message is unchanged). */
const SELF_TIP = 'That is you';
function markSelfMention(span) {
    span.title = SELF_TIP;
    span.tabIndex = 0;
    span.setAttribute('role', 'button');
    span.setAttribute('aria-expanded', 'false');
    span.setAttribute('aria-label', `${span.textContent}, ${SELF_TIP.toLowerCase()}`);
}
const setSelfTip = (span, open) => { span.toggleAttribute('data-tip-open', open); span.setAttribute('aria-expanded', String(open)); };
const closeSelfTips = except => { for (const s of document.querySelectorAll('.mb-mention-self[data-tip-open]')) if (s !== except) setSelfTip(s, false); };
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') { // (the pure parts of this module are also read where there is no page, or a stand-in for one)
    document.addEventListener('click', e => {
        const self = e.target instanceof Element ? e.target.closest('.mb-mention-self') : null;
        closeSelfTips(self);
        if (self) setSelfTip(self, !self.hasAttribute('data-tip-open'));
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') closeSelfTips(null);
        else if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.matches('.mb-mention-self')) { e.preventDefault(); const was = e.target.hasAttribute('data-tip-open'); closeSelfTips(e.target); setSelfTip(e.target, !was); }
    });
}

/** Wrap the member mentions in the text nodes under `root` (a fragment or an element) in place; true when anything changed. Skips code, pre, links and what is already a mention. */
function wrapMentionsIn(root) {
    if (!_mentionRe) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.nodeValue.includes('@')) continue;
        const up = n.parentElement;
        if (up && up.closest('code, pre, a, kbd, samp, script, style, .mb-mention')) continue;
        nodes.push(n);
    }
    let changed = false;
    for (const n of nodes) {
        const text = n.nodeValue;
        _mentionRe.lastIndex = 0;
        const frag = document.createDocumentFragment();
        let at = 0, m;
        while ((m = _mentionRe.exec(text))) {
            const start = m.index + m[1].length; // the @
            if (start > at) frag.append(text.slice(at, start));
            const span = document.createElement('span');
            span.className = 'mb-mention' + (m[2].toLowerCase() === SELF_MENTION ? ' mb-mention-self' : '');
            span.textContent = '@' + m[2];
            if (m[2].toLowerCase() === SELF_MENTION) markSelfMention(span);
            frag.append(span);
            at = start + 1 + m[2].length;
            changed = true;
        }
        if (at === 0) continue;
        if (at < text.length) frag.append(text.slice(at));
        n.replaceWith(frag);
    }
    return changed;
}

/** The sanitized HTML with member mentions wrapped in <span class="mb-mention"> (and mb-mention-self for the viewer's own name). */
export function highlightMentionsHtml(html) {
    if (!_mentionRe || typeof document === 'undefined' || !html || !html.includes('@')) return html;
    const t = document.createElement('template');
    t.innerHTML = html;
    return wrapMentionsIn(t.content) ? t.innerHTML : html;
}

/** The mentions in the message bodies already on screen, wrapped IN PLACE: no message is redrawn, so a jump's outline, a focus and a selection stay (the members arrive after the first draw). */
export function highlightMentionsIn(container) {
    if (!container || typeof document === 'undefined') return;
    for (const body of container.querySelectorAll('.mb-message-body')) if (body.textContent.includes('@')) wrapMentionsIn(body);
}

// ── bare artifact references ─────────────────────────────────────────────
// An exact coral://artifacts/<64 hex> in a post's text (not in a link, code or a code block) is a link to that artifact, as a named Markdown link is: the board's own artifact pass
// (resolveBoardArtifacts) points it at the board's server and opens the viewer on a plain click. The shown label is "artifact" and the first 8 characters (the Inbox's label); the full id is in the
// accessible name (which starts with the visible words) and the tooltip. The href is only ever the exact shape, built here from validated hex.
// the rule is artifact_refs.js's, shared by every surface that shows team-written text (#11416): coral://artifacts/ and exactly 64 lowercase hex digits

/** The sanitized HTML with each bare coral://artifacts/<64 hex> made a link. */
export function linkArtifactRefsHtml(html, server = state.currentBoardServer, board = '') {
    if (typeof document === 'undefined' || !html || !html.includes('coral://artifacts/')) return html;
    const t = document.createElement('template');
    t.innerHTML = html;
    const walker = document.createTreeWalker(t.content, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.nodeValue.includes('coral://artifacts/')) continue;
        const up = n.parentElement;
        if (up && up.closest('code, pre, a, kbd, samp, script, style')) continue;
        nodes.push(n);
    }
    let changed = false;
    const seen = new Set();
    for (const n of nodes) {
        const text = n.nodeValue;
        ARTIFACT_REF.lastIndex = 0;
        const frag = document.createDocumentFragment();
        let at = 0, m;
        while ((m = ARTIFACT_REF.exec(text))) {
            const start = m.index + m[1].length;
            if (start > at) frag.append(text.slice(at, start));
            const hex = m[2].toLowerCase();
            const a = document.createElement('a');
            a.setAttribute('href', `coral://artifacts/${hex}`);
            a.setAttribute('rel', 'noopener noreferrer');
            a.className = 'mb-artifact-ref';
            a.dataset.artifact = hex;
            a.dataset.server = normServer(server);
            if (board) a.dataset.board = board;
            // The name it was stored under once known (#297), else "artifact 81b837f8"; as text only. No aria-label: the visible name is
            // what a screen reader reads (not 64 characters one by one); the full reference is the tooltip.
            a.textContent = artifactLabel(hex);
            a.title = `coral://artifacts/${hex}`;
            seen.add(hex);
            frag.append(a);
            at = start + 'coral://artifacts/'.length + 64;
            changed = true;
        }
        if (at === 0) continue;
        if (at < text.length) frag.append(text.slice(at));
        n.replaceWith(frag);
    }
    if (seen.size) learnArtifactNames(seen, server); // the links on the page are relabelled as each name arrives
    return changed ? t.innerHTML : html;
}

/** A board message's body as sanitized HTML (board link policy). */
export function renderBoardMessageBody(m, team = '') {
    team = typeof team === 'string' ? team : ''; // Array.forEach also supplies its numeric index to legacy one-argument callers
    const server = team ? splitKey(team).server : state.currentBoardServer;
    const text = boardMessageText(boardMessageDisplayText(m));
    const id = Number(m && m.id);
    if (!text || !Number.isFinite(id) || typeof marked === 'undefined' || typeof DOMPurify === 'undefined'
        || (typeof hljs === 'undefined' && FENCED_WITH_LANG.test(text))) {
        return highlightMentionsHtml(linkArtifactRefsHtml(renderMarkdown(text, BOARD_MARKDOWN, 'board'), server, team));
    }
    const pass = boardBodyPass();
    const key = JSON.stringify([normServer(server), team, id, textHash(text), _mentionSig]); // cached routing metadata belongs to this team, even when another board has identical message IDs and text
    const hit = _boardBodyCache.get(key);
    if (hit && hit.text === text) { hit.pass = pass; return hit.html; }
    const html = highlightMentionsHtml(linkArtifactRefsHtml(_renderMarkdownUncached(text, BOARD_MARKDOWN, 'board'), server, team));
    if (hit) { _boardBodyCache.delete(key); _boardBodyBytes -= hit.bytes; }
    const bytes = 2 * (key.length + text.length + html.length) + BOARD_BODY_ENTRY_OVERHEAD; // UTF-16
    if (bytes <= BOARD_BODY_ENTRY_MAX_BYTES && makeBoardBodyRoom(bytes, id, pass)) {
        _boardBodyCache.set(key, { id, text, html, bytes, pass });
        _boardBodyBytes += bytes;
    }
    return html;
}

export function _boardBodyCacheStatsForTests() {
    return { entries: _boardBodyCache.size, bytes: _boardBodyBytes, maxBytes: BOARD_BODY_CACHE_BYTES, ids: [..._boardBodyCache.values()].map(e => e.id) };
}

export function labelCodeBlocks(root) {
    for (const code of root.querySelectorAll('pre > code[class*="language-"]')) {
        const lang = /language-([\w+#.-]+)/.exec(code.className);
        if (lang) code.parentElement.dataset.lang = lang[1];
    }
}
