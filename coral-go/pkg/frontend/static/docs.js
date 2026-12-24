/* Documentation: browsable agent_docs viewer */

import { escapeHtml as esc, showView, showToast, escapeAttr, copyText } from './utils.js';
import { registerActions, textOf } from './actions.js';
import { apiFetch } from './api.js';
import { loadHighlight } from './vendor_loader.js';
import { note, currentRoute } from './nav.js';
import { registerGroupSource, groupHeaderHtml, isGroupFolded, unfoldGroup, syncPaneGroupToggle, refreshGroupTable, openFirstGroupTable, setBackLink } from './sidebar_groups.js';
import { onViewShown } from './view_switch.js';
import { isPhoneLayout, PHONE_QUERY } from './phone_layout.js';
import { foldWayBack } from './way_back.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
await Promise.all([loadStyles('docs.css'), loadStyles('theme_pictures.css')]); // the page's rules are not in the start's stylesheet: they arrive before it is drawn or shown (#10706)
import { menuMove } from './menu_keys.js';
import { browserLocal } from './safe_storage.js';
import { storeKey } from './local_store.js';
import { takeDocsAnswer } from './docs_answer.js';

const DT = await importOnce('./data_table.js');
const { renderDocsMarkdown } = await importOnce('./docs_markdown.js'); // the Docs page's renderer is not in the start's bundle (#18435)
const docTableStates = new Map();

/** The line the "Copy docs line for agents" button copies: what a user pastes to an agent so it can read
 *  these docs. The agent prompt says the same (internal/agent DocsPromptLine; a Go test keeps them equal). */
export const DOCS_FOR_AGENTS = "Coral's docs for agents: run `coral-agent docs` to list the topics, `coral-agent docs <topic>` to read one (`coral-agent docs all` prints everything).";

let docsList = [], docsLoaded = false; // docsLoaded: the list was read (an empty one is an answer, not a wait)
const AUDIENCE_KEY = storeKey('docs-audience');
let audience = browserLocal.get(AUDIENCE_KEY) === 'agent' ? 'agent' : 'person';
let explicitAudience = null;
let renderGeneration = 0, searchGeneration = 0;
const audienceFor = name => (explicitAudience || audience) === 'person' && docsList.find(d => d.name === name)?.has_person ? 'person' : 'agent';
let selectedDoc = null;
let wantedAudience = null;
let wantedDoc = null; // a /docs/<name> page opened before the list loaded (#3532)
let docsQuery = '';   // the sidebar search's text, lower case

// ── Groups (#7443, #10093): Getting started, Guides and Developer docs ────────────────
// The list the server sends has no groups; these topics are the ones a new reader starts with, in this order ("How do I...?" first, then Quickstart); every other topic, the API reference included, is for developers.
const GETTING_STARTED_ORDER = ['how-do-i', 'quickstart', 'key-concepts', 'using-the-dashboard', 'skills', 'worked-demos', 'workflow-quickstart', 'troubleshooting', 'coral-guide'];
const GETTING_STARTED = new Set(GETTING_STARTED_ORDER);
// The pages about Coral's own API, files and hooks: a newcomer's search lists the guides first and these after them, under their own name, not hidden (walk 79, #19273).
const DEVELOPER = new Set(['README', 'sessions', 'session-history', 'websockets', 'ui-hooks', 'agent-ui', 'agent-tasks', 'task-workflows', 'merge-queue', 'resource-queue', 'board', 'cross-team', 'hooks', 'team-config', 'auth', 'redaction', 'hub', 'settings-system', 'jobs', 'workflows']);
const DOC_GROUPS = [
    { key: 'getting-started', label: 'Getting started', has: d => GETTING_STARTED.has(d.name), order: d => GETTING_STARTED_ORDER.indexOf(d.name) },
    { key: 'guides', label: 'Guides', has: d => !GETTING_STARTED.has(d.name) && !DEVELOPER.has(d.name) },
    { key: 'api', label: 'Developer docs', has: d => DEVELOPER.has(d.name) },
];
const titleOf = d => d.title || d.name;
// The search reads the topics' text too (#9965: "add a member" found nothing because only titles were searched): each topic's text is read once, on the first search, and kept lower case.
const docText = new Map(), docRaw = new Map(); let docTextLoad = null, docTextReady = false; // docRaw: the text as written, for the snippet under a hit (#10093)
function loadDocText() {
    if (!docTextLoad) {
        const generation = searchGeneration;
        docTextLoad = Promise.all(docsList.filter(d => d.name !== 'coral-guide').map(async d => {
            const c = await fetchDocContent(d.name);
            if (generation === searchGeneration && c?.content) { docRaw.set(d.name, String(c.content)); docText.set(d.name, String(c.content).toLowerCase()); }
        })).then(() => { if (generation === searchGeneration) docTextReady = true; });
    }
    return docTextLoad;
}

function resetSearch() { searchGeneration++; docText.clear(); docRaw.clear(); docLines.clear(); docTextLoad = null; docTextReady = false; }

/** Keep the preferred audience even while an agent-only topic is open. */
function syncAudience(name) {
    const field = document.getElementById('docs-audience');
    if (!field) return;
    field.hidden = !name;
    const available = !!docsList.find(d => d.name === name)?.has_person;
    for (const input of field.querySelectorAll('input')) {
        input.disabled = input.value === 'person' && !available;
        input.checked = input.value === audienceFor(name);
    }
    const note = document.getElementById('docs-audience-note');
    note.hidden = !name || available;
    note.textContent = available ? '' : 'No Person page for this topic. Showing Agent.';
    if (!field.dataset.bound) {
        field.dataset.bound = '1';
        field.addEventListener('change', async event => {
            if (!event.target.matches('input[name="docs-audience"]')) return;
            audience = event.target.value;
            browserLocal.set(AUDIENCE_KEY, audience);
            explicitAudience = null;
            resetSearch();
            const name = selectedDoc;
            if (name) await selectDoc(name);
            if (docsQuery) { await loadDocText(); renderDocNav(); }
        });
    }
}

// The search (#10093, #10484): small words are dropped (how, do, I, to, the, on, my, use ... say nothing about which topic), the words may come in any order, a topic with ANY of the remaining words is a hit, and the
// topics are ranked: "How do I...?" first, then the topics whose TITLE has all the words, then some of them, then the text-only hits by where a word sits (below); within a rank the topic with more of the words comes first.
const SMALL_WORDS = new Set(['a', 'an', 'the', 'on', 'my', 'use', 'to', 'of', 'in', 'for', 'do', 'does', 'i', 'is', 'it', 'and', 'or', 'how', 'can', 'with', 'me', 'we', 'you', 'your', 'this', 'that', 'at', 'by', 'be', 'are', 'what', 'where', 'when', 'which', 'from', 'as', 'if', 'so']);
const queryWords = () => { const all = docsQuery.split(/\s+/).filter(Boolean), kept = all.filter(w => !SMALL_WORDS.has(w)); return kept.length ? kept : all; }; // a search of nothing but small words ("how do i") still searches them
// Where the words sit (#10303, Beta #10259): a topic's lines carry a kind, and a hit is ranked by the best place one of its found words is: the title, then a heading, then a step or a paragraph, and a code line last (a search for "sleep"
// put a /bin/sleep line ahead of the page about putting agents to sleep). A query word the topic does not have is not counted, so it does not push the topic down to code (#10484's any-word match). The snippet shows the best place, not the first.
const docLines = new Map(); // topic name -> its lines with their kind: 2 a heading, 3 a step or paragraph, 4 code (a fenced block or an indented line)
function linesOf(d) {
    if (docLines.has(d.name)) return docLines.get(d.name);
    const out = []; let fence = false;
    for (const text of String(docRaw.get(d.name) || '').split('\n')) {
        if (/^\s*(```|~~~)/.test(text)) { fence = !fence; continue; }
        out.push({ text, low: text.toLowerCase(), noCode: text.toLowerCase().replace(/`[^`]*`/g, ' '), kind: fence || /^( {4}|\t)/.test(text) ? 4 : /^\s{0,3}#{1,6}\s/.test(text) ? 2 : 3 });
    }
    docLines.set(d.name, out);
    return out;
}
/** The best place a word is in a topic's text: { kind, line } (the first line of the best kind), or null. A word only inside an inline code span counts as code. */
function placeOf(d, word) {
    let best = null;
    for (const line of linesOf(d)) {
        if (!line.low.includes(word)) continue;
        const kind = line.kind === 3 && !line.noCode.includes(word) ? 4 : line.kind;
        if (!best || kind < best.kind) { best = { kind, line }; if (kind === 2) break; }
    }
    return best;
}
function hitOf(d) {
    const words = queryWords(); if (!words.length) return { rank: 0, titleAll: true };
    const title = `${titleOf(d)} ${d.name}`.toLowerCase(), body = docText.get(d.name) || '';
    const found = words.filter(w => title.includes(w) || body.includes(w));
    if (!found.length) return null;
    const titleAll = words.every(w => title.includes(w));
    // where the best of the words found sits: 1 the title, 2 a heading, 3 a step or paragraph, 4 code (#10303); a word the topic does not have counts for nothing here and a little against it below
    const place = Math.min(...found.map(w => (title.includes(w) ? 1 : (placeOf(d, w)?.kind ?? 4))));
    const allQ = docsQuery.split(/\s+/).filter(Boolean);
    const kcBoost = d.name === 'key-concepts' && place <= 2 && (/^what\s+(is|are|does)\s/i.test(docsQuery) || (allQ.length >= 2 && linesOf(d).some(l => l.kind === 2 && allQ.every(w => l.low.includes(w)))));
    const base = kcBoost ? -2 : d.name === 'how-do-i' ? -1 : titleAll ? 0 : place;
    return { rank: base + (words.length - found.length) / 100, titleAll };
}
/** The sentence of a topic's text to show for a hit: in the best place a word is (a heading, else a step or paragraph, else code, #10303; the line with more of the words first), the sentence of that line that has the most of the query's words (the first, when two have as many), without the Markdown marks, cut to about 180 characters around the first word found; '' when no word is in the text. */
function hitSentence(name) {
    const words = queryWords(), raw = docRaw.get(name) || '';
    if (!words.length || !raw) return '';
    let line = null, kind = 9, most = 0;
    for (const l of linesOf({ name })) {
        const n = words.filter(w => l.low.includes(w)).length;
        if (!n) continue;
        const k = l.kind === 3 && !words.some(w => l.noCode.includes(w)) ? 4 : l.kind; // a word only inside an inline code span counts as code
        if (k < kind || (k === kind && n > most)) { line = l; kind = k; most = n; }
    }
    if (!line) return '';
    let best = '', bestN = 0;
    for (const part of line.text.split(/(?<=[.!?])\s+/)) {
        const text = part.replace(/^[#>*\-\d.\s]+/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\|/g, ' ').replace(/[`*_]+/g, '').replace(/#\d{3,}/g, '').replace(/\s+/g, ' ').trim(), low = text.toLowerCase();
        const n = words.filter(w => low.includes(w)).length;
        if (n > bestN) { bestN = n; best = text; }
    }
    if (best.length <= 180) return best;
    const at = Math.max(0, Math.min(...words.map(w => best.toLowerCase().indexOf(w)).filter(i => i >= 0)) - 60);
    return `${at > 0 ? '\u2026' : ''}${best.slice(at, at + 180).trim()}\u2026`;
}
/** What matched, for a hit that is in the topic's text and not all in its title: the sentence that has the words. '' for a title hit (its summary shows). */
function snippetOf(d) {
    const hit = hitOf(d);
    return !hit || hit.titleAll ? '' : hitSentence(d.name);
}
const matches = d => hitOf(d) !== null;
const ranked = ds => (docsQuery ? [...ds].sort((a, b) => hitOf(a).rank - hitOf(b).rank) : ds);
const inGroupOrder = (g, ds) => (g.order ? [...ds].sort((a, b) => g.order(a) - g.order(b)) : ds); // a group with an order keeps it (the search puts title hits first within it)
const docGroups = () => DOC_GROUPS.map(g => ({ ...g, docs: ranked(inGroupOrder(g, docsList.filter(matches).filter(g.has))) })).filter(g => g.docs.length);
const groupOfDoc = name => { const d = docsList.find(x => x.name === name); const g = d && DOC_GROUPS.find(x => x.has(d)); return g ? { key: g.key, label: g.label } : null; };

export function filterDocs(value) {
    docsQuery = String(value || '').trim().toLowerCase(); renderDocNav();
    if (docsQuery && !docTextReady) { const q = docsQuery; loadDocText().then(() => { if (docsQuery === q) renderDocNav(); }); } // the topics' text arrives: the list is drawn again with what it matches
}

registerGroupSource('docs', {
    keys: () => docGroups().map(g => g.key),
    defaultFolded: () => docsQuery ? [] : ['api'], // a first-time reader sees Getting started, not 32 API pages under it; a search shows its hits wherever they are (#11401)
    redraw: () => renderDocNav(),
    table: key => {
        const g = docGroups().find(x => x.key === key);
        if (!g) return null;
        if (!docTableStates.has(key)) docTableStates.set(key, DT.tableState());
        return { title: g.label, rows: g.docs, signature: JSON.stringify([docsQuery, g.docs.map(x => x.name)]),
            node: () => DT.dataTable({ rowModes: { kind: 'item', file: 'book', kindLabel: 'Topic' },
                label: `${g.label} topics, ${g.docs.length}`, rows: g.docs,
                rowKey: d => d.name, rowName: titleOf, state: docTableStates.get(key),
                open: d => selectDoc(d.name, { focusHeading: true, requestedAudience: docsQuery ? (explicitAudience || audience) : null }),
                columns: [{ key: 'doc-name', label: 'Topic', primary: true, width: 'grow', line: 1, sort: true, sortValue: titleOf, cell: d => DT.primaryButton(titleOf(d)), subtitle: d => snippetOf(d) || String(d.summary || '').trim() }],
            }).el,
            extra: { action: 'docs-copy-agent-line', label: 'Copy docs line for agents', icon: 'content_copy', title: 'Copies one line you can paste to an agent so it can read these docs' },
        };
    },
    isEmpty: () => false, // the tab opens its first table itself (showDocsTab)
    showList: () => { selectedDoc = null; window.switchNavTab?.('docs'); },
    empty: () => { selectedDoc = null; window.switchNavTab?.('docs'); },
});

// A group's table on screen is the page: no document is open (the sidebar's open row clears).
onViewShown(id => { if (id === 'group-table-view' && document.body.getAttribute('data-nav-tab') === 'docs' && selectedDoc) { selectedDoc = null; renderDocNav(); } });

/** One empty, loading or error line, the same size on every tab (14/400, with an optional hint). */
const emptyHtml = (line, hint = '') => `<div class="empty-state"><p class="empty-state-line">${esc(line)}</p>${hint ? `<p class="empty-state-hint">${esc(hint)}</p>` : ''}</div>`;

// ── Initialization ─────────────────────────────────────────────────────

export async function showDocsTab() {
    showView('docs-view');
    if (!docsList.length) { await loadDocsList(); return; }
    if (!selectedDoc && !isPhoneLayout()) openFirstGroupTable('docs'); // the tab opens on its first group's table; a phone shows the list
    syncPhonePage();
}

/** A phone's way back is on the title's line (#7751, the way every page has it, #7734): the button moves in front of the document's own heading, which is its title, and the pair share a row (way_back.js).
 *  The page redraws the document by replacing everything in it, which takes the button with it: it goes back to the toolbar then (a wide screen's, where css hides it). */
let phoneBack = null, phoneTools = null;
// Keep DOM order and keyboard order together. Moving a focused native radio
// between the toolbar and the phone bar must not drop its keyboard focus.
function moveDocTool(node, parent, before = null) {
    if (node.parentNode === parent && node.nextSibling === before) return;
    const focus = node.contains(document.activeElement) ? document.activeElement : null;
    parent.insertBefore(node, before);
    focus?.focus({ preventScroll: true });
}
function restoreDocTools() {
    if (!phoneTools) return;
    const { field, note, copy, help, toolbar } = phoneTools;
    moveDocTool(field, toolbar);
    moveDocTool(copy, toolbar, field);
    moveDocTool(note, toolbar.parentElement, toolbar.nextSibling);
    moveDocTool(help, toolbar.parentElement, note.nextSibling);
}
function keepPhoneBack(content) {
    if (phoneBack) return;
    phoneBack = document.getElementById('docs-phone-back');
    phoneTools = { field: document.getElementById('docs-audience'), note: document.getElementById('docs-audience-note'), copy: document.getElementById('docs-copy-agent-line'), help: document.querySelector('.docs-toolbar-hint:not(#docs-audience-note)'), toolbar: document.querySelector('#docs-page .docs-toolbar') };
    window.matchMedia(PHONE_QUERY).addEventListener('change', () => {
        restoreDocTools();
        document.getElementById('docs-back')?.after(phoneBack);
        const row = content.querySelector('.phone-title-row');
        if (row) row.replaceWith(...row.childNodes);
        titleRow(content);
        syncPhonePage();
    });
    new MutationObserver(() => { if (phoneBack && !phoneBack.isConnected) document.getElementById('docs-back')?.after(phoneBack); }).observe(content, { childList: true });
}
function titleRow(content) {
    keepPhoneBack(content);
    const title = content.querySelector('h1');
    if (!phoneBack || !isPhoneLayout() || !title || title.parentElement !== content) return;
    title.before(phoneBack); foldWayBack(content, '#docs-phone-back', 'h1');
    const row = title.parentElement;
    moveDocTool(phoneTools.field, row);
    moveDocTool(phoneTools.note, content, row.nextSibling);
    moveDocTool(phoneTools.copy, content.parentElement, content.nextSibling);
    moveDocTool(phoneTools.help, content.parentElement, phoneTools.copy.nextSibling);
}

/** On a phone the list is the page and an open document is the screen after it (data-phone-item, docs.css). */
function syncPhonePage() {
    const view = document.getElementById('docs-view');
    if (!view) return;
    if (isPhoneLayout() && selectedDoc) view.setAttribute('data-phone-item', ''); else view.removeAttribute('data-phone-item');
}

/** Load the list; the document the page names opens, else a desktop opens the first group's table. A failed load shows an error with Retry instead of a blank page (#3152). */
async function loadDocsList() {
    const content = document.getElementById('docs-content');
    if (content) content.innerHTML = emptyHtml('Loading\u2026');
    const ok = await fetchDocsList();
    renderDocNav();
    if (!ok) {
        showDocsError('Could not load the documentation. Check the connection to Coral, then try again.', loadDocsList);
        return;
    }
    if (content) content.replaceChildren();
    // The reader left Docs while the list loaded (back to an agent's chat, on a slower machine): the list is drawn, but no page of Docs takes the screen back from where they went (task #27383).
    if (document.body.dataset.navTab !== 'docs') { wantedDoc = null; return; }
    const wanted = wantedDoc && docsList.find(d => d.name === wantedDoc);
    if (wantedDoc && !wanted) docNotFound();
    wantedDoc = null;
    if (wanted) selectDoc(wanted.name, { noteRoute: false, requestedAudience: wantedAudience });
    else if (!docsList.length) { if (content) content.innerHTML = emptyHtml('No documentation found.'); }
    else if (!isPhoneLayout()) openFirstGroupTable('docs');
    wantedAudience = null;
    syncPhonePage();
}

/** An error in the content pane with a Retry button that calls retry. */
function showDocsError(message, retry) {
    const content = document.getElementById('docs-content');
    if (!content) return;
    const box = document.createElement('div');
    box.className = 'empty-state docs-error';
    box.setAttribute('role', 'alert');
    const p = document.createElement('p');
    p.className = 'empty-state-line';
    p.textContent = message;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small';
    btn.textContent = 'Retry';
    btn.addEventListener('click', () => retry());
    box.append(p, btn);
    content.replaceChildren(box);
}

// ── API ────────────────────────────────────────────────────────────────

/** Fetch the docs list; false when it could not be loaded. */
async function fetchDocsList() {
    try {
        const list = await apiFetch('/api/agent-docs');
        docsList = Array.isArray(list) ? [{ name: 'coral-guide', title: 'Illustrated walkthrough', description: 'The illustrated guide to the Inbox, agents and teams.' }, ...list] : [];
        docsLoaded = Array.isArray(list);
        return Array.isArray(list);
    } catch (e) {
        console.error('Failed to fetch docs list:', e);
        docsList = [];
        return false;
    }
}

async function fetchDocContent(name, mode = audienceFor(name)) {
    try {
        if (name === 'coral-guide') { const r = await fetch('/static/guide/getting-started.md'); return r.ok ? { content: await r.text() } : null; }
        return await apiFetch(`/api/agent-docs/${encodeURIComponent(name)}?audience=${mode}`);
    } catch (e) {
        console.error('Failed to fetch doc:', e);
        return null;
    }
}

// ── Nav rendering ──────────────────────────────────────────────────────

function renderDocNav() {
    const list = document.getElementById('docs-nav-list');
    if (!list) return;

    // The topics are one Tab stop (the open one, or the first shown), and the arrow keys move between them (#6586): 37 stops stood between the top bar and the page's text.
    const groups = docGroups();
    const shown = groups.filter(g => !isGroupFolded('docs', g.key)).flatMap(g => g.docs);
    const stop = shown.some(d => d.name === selectedDoc) ? selectedDoc : (shown[0] || {}).name;
    // Include the subtitle in accessible names when a topic has one (#19395).
    const sameTitle = d => docsList.filter(x => titleOf(x) === titleOf(d)).length > 1;
    const row = d => `<li class="session-list-item${escapeAttr(selectedDoc === d.name ? ' active' : '')}"><button type="button" class="row-btn"${sameTitle(d) ? ` aria-label="${escapeAttr(titleOf(d) + (d.subtitle ? ', ' + d.subtitle : ', ' + d.name))}"` : ''} tabindex="${Number(d.name === stop ? 0 : -1)}"${selectedDoc === d.name ? ' aria-current="true"' : ''} data-on-click="doc-open" data-doc="${escapeAttr(d.name)}" data-on-keydown="doc-open-key"><span class="doc-nav-title">${esc(titleOf(d))}</span>${docsQuery && snippetOf(d) ? `<span class="doc-snippet">${esc(snippetOf(d))}</span>` : ''}</button></li>`; // under a hit that is in the topic's text: what matched (#10093)
    list.innerHTML = groups.map(g => groupHeaderHtml('docs', g.key, g.label, g.docs.length) + (isGroupFolded('docs', g.key) ? '' : g.docs.map(row).join(''))).join('')
        || (docsList.length || docsLoaded ? `<li class="empty-state empty-state-tight">${docsList.length ? (docsQuery && !docTextReady ? 'Searching the topics\u2026' : 'No topic matches. Try other words, or clear the search.') : 'No documentation found.'}</li>` : ''); // a build with none says so in the list too: a phone shows the list, not the content pane (#10266)
    syncPaneGroupToggle('docs');
    if (docsQuery && !selectedDoc && !isPhoneLayout()) {
        if (document.body.getAttribute('data-nav-tab') === 'docs') showView('docs-view'); // a search's results are in the sidebar; the right pane says "Pick a result", not a group table (#17151)
        const pane = document.getElementById('docs-content');
        if (pane) pane.innerHTML = emptyHtml('Pick a result');
    } else {
        refreshGroupTable('docs');
        const pane = document.getElementById('docs-content'); // the page with no topic open says what to do, where it was an empty space under a line about agents (#10736)
        if (pane && !selectedDoc && !pane.firstChild) pane.innerHTML = emptyHtml(docsQuery ? 'Pick a result' : 'Pick a topic');
    }
}

/** Say which topic is showing, politely (the text changes under a reader without a word otherwise, #6586). */
function sayDocs(text) { const s = document.getElementById('docs-status'); if (s && s.textContent !== text) s.textContent = text; }

// ── Content rendering ──────────────────────────────────────────────────

/** A /docs/<name> page for a doc there isn't: say so, and the page is /docs (#3532, design 4.1). */
function docNotFound() {
    showToast('That document was not found', true);
    if (currentRoute()?.view === 'docs') note({ view: 'docs' }, { replace: true });
}

/** Show the doc a /docs[/<name>] page names (the router already wrote the page); /docs alone is the tab's own page. */
export function openDoc(name, requestedAudience = null) {
    if (!docsList.length) { wantedDoc = name; wantedAudience = requestedAudience; return; } // loading (showDocsTab): it opens this one
    const doc = name && docsList.find(d => d.name === name);
    if (name && !doc) docNotFound();
    if (doc) { if (doc.name !== selectedDoc || explicitAudience !== requestedAudience) selectDoc(doc.name, { noteRoute: false, requestedAudience }); return; }
    if (!selectedDoc && !isPhoneLayout()) openFirstGroupTable('docs');
}

export async function selectDoc(name, { noteRoute = true, focusHeading = false, requestedAudience = null } = {}) {
    const changingAudience = name === selectedDoc && !!document.activeElement?.closest?.('#docs-audience');
    const acted = !changingAudience && (focusHeading || isPhoneLayout() || !!document.activeElement?.closest?.('#docs-content')); // a person chose this page from a link, or on a phone from the list that is gone once it opens: they are told where they landed (#7162); a wide screen's sidebar keeps its focus
    const previousAudience = explicitAudience || audience;
    explicitAudience = ['agent', 'person'].includes(requestedAudience) ? requestedAudience : null;
    if (previousAudience !== (explicitAudience || audience)) resetSearch();
    selectedDoc = name;
    const generation = ++renderGeneration;
    const mode = audienceFor(name);
    syncAudience(name);
    const g = groupOfDoc(name); if (g) unfoldGroup('docs', g.key); // a topic of a folded group (an API page from a link or a route) is shown in its group
    const hadFocus = !!document.activeElement?.closest?.('#docs-nav-list'); // the list is drawn again: focus goes back to the topic that was opened
    showView('docs-view'); // a group's table may be on screen: the document is the page now
    renderDocNav();
    if (hadFocus) [...document.querySelectorAll('#docs-nav-list [data-doc]')].find(e => e.dataset.doc === name)?.focus({ preventScroll: true });
    setBackLink('docs-back', 'docs', groupOfDoc(name)); // "← Getting started": the way back to its group's table
    syncPhonePage();
    if (noteRoute && currentRoute()?.view === 'docs') note({ view: 'docs', id: name, ...(explicitAudience ? { audience: explicitAudience } : {}) });

    const content = document.getElementById('docs-content');
    if (!content) return;

    document.getElementById('docs-view').scrollTop = 0;
    restoreDocTools(); // these persistent controls must survive replacing the article
    content.innerHTML = emptyHtml('Loading\u2026');

    const doc = await fetchDocContent(name, mode);
    if (generation !== renderGeneration) return;
    if (!doc || !doc.content) {
        showDocsError('Could not load this document. Check the connection to Coral, then try again.', () => selectDoc(name, { requestedAudience }));
        return;
    }

    // Markdown through the dashboard's shared sanitizer and link policy (#3622 F4): a doc link is a
    // router link, a web link opens a new tab, anything else is text.
    const shown = docsList.find(d => d.name === name);
    sayDocs(`Showing ${shown ? titleOf(shown) : name}, ${mode === 'person' ? 'Person' : 'Agent'}`);
    const html = renderDocsMarkdown(doc.content);
    if (html !== null) {
        content.innerHTML = html;
        for (const link of content.querySelectorAll('a[href^="/docs/"]')) {
            const url = new URL(link.getAttribute('href'), location.origin);
            url.searchParams.set('audience', mode);
            link.setAttribute('href', url.pathname + url.search + url.hash);
        }
        for (const image of content.querySelectorAll('img')) {
            image.loading = 'lazy'; image.decoding = 'async';
            const size = doc.images?.[image.getAttribute('src')?.split('/').at(-1)];
            if (size?.width > 0 && size?.height > 0) { image.width = size.width; image.height = size.height; }
        }
        wrapTables(content);
        focusableCode(content);
        titleRow(content);
        if (mode === 'agent' && name !== 'coral-guide') importOnce('./docs_agent_copy.js').then(m => { if (generation === renderGeneration) m.addDocRobots(content, name); }).catch(() => {}); // the robot beside each heading (#15063)
    } else {
        // Fallback: pre-formatted text
        content.innerHTML = '<pre style="white-space:pre-wrap">' + esc(doc.content) + '</pre>';
    }

    if (docsQuery && !docTextReady) { await loadDocText(); if (generation !== renderGeneration) return; renderDocNav(); }
    const h1 = content.querySelector('h1');
    if (acted && h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); } // the new page's heading takes the focus (the link they pressed is gone with the old page)
    if (docsQuery) openAtHit(content, name); // a search found this topic: the page opens at the sentence it found (#10484)
    else openAtAnswer(content);

    // Highlight code blocks once highlight.js has loaded (they show plain until
    // then, and stay plain if it cannot load).
    const blocks = content.querySelectorAll('pre code');
    if (blocks.length) loadHighlight().then(h => blocks.forEach(b => { if (b.isConnected) h.highlightElement(b); }), () => {});

}

/** A link into Docs that names an answer (Settings' Learn more, #10765): the page opens at that heading, once. */
function openAtAnswer(content) {
    const want = takeDocsAnswer();
    if (!want) return;
    const h = [...content.querySelectorAll('h2, h3')].find(e => e.textContent.trim() === want);
    if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); h.scrollIntoView({ block: 'start' }); sayDocs(`Showing ${want}`); } // the answer's heading takes the focus: the link that was pressed is gone with the page it was on (#10906)
}

const plainWords = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Scroll the page to the sentence the search found and mark it (a block that has it, else the block with the most of the words); nothing when the topic's text does not have it. */
function openAtHit(content, name) {
    const sentence = hitSentence(name).replace(/\u2026/g, ' '), words = queryWords();
    if (!sentence) return;
    const target = plainWords(sentence).slice(0, 60), blocks = [...content.querySelectorAll('p, li, h2, h3, h4, td, th, blockquote')];
    let el = blocks.find(b => plainWords(b.textContent).includes(target));
    if (!el) { let most = 0; for (const b of blocks) { const t = plainWords(b.textContent), n = words.filter(w => t.includes(w)).length; if (n > most) { most = n; el = b; } } }
    if (!el) return;
    el.classList.add('doc-hit');
    el.scrollIntoView({ block: 'center' });
    sayDocs(`Found: ${plainWords(el.textContent).slice(0, 80)}`);
}

/** The Docs page's "Copy docs line for agents" button (its action is registered in app.js: the button is in the page, this file loads with the Docs tab). */
export async function copyDocsLine() {
    if (await copyText(DOCS_FOR_AGENTS)) showToast('Copied');
    else showToast('Could not copy: select the text in the hint and copy it', true);
}

// ── Code blocks that scroll (#7751) ─────────────────────────────────────
/** A code block wider than the page scrolls inside its own box: a keyboard has to reach it to read the rest, so it is a labelled, focusable region while it scrolls (and plain while it does not: no tab stop for a short line). */
let codeWatched = false;
function focusableCode(content) {
    const sync = () => (document.getElementById('docs-content') || content).querySelectorAll('pre').forEach(pre => {
        const scrolls = pre.scrollWidth > pre.clientWidth + 1;
        if (scrolls) { pre.tabIndex = 0; pre.setAttribute('role', 'region'); pre.setAttribute('aria-label', 'Code, scrolls sideways'); }
        else { pre.removeAttribute('tabindex'); pre.removeAttribute('role'); pre.removeAttribute('aria-label'); }
    });
    sync(); requestAnimationFrame(sync);
    if (!codeWatched) { codeWatched = true; window.addEventListener('resize', sync); }
}
// ── Tables on a phone (#7162) ──────────────────────────────────────────

/** Each table sits in a labelled, focusable scroll region (a keyboard reaches what overflows) with a visible line that says it scrolls sideways, drawn only while it does. */
let tablesWatched = false;
const syncTableHint = wrap => { const hint = wrap.previousElementSibling; if (hint) hint.hidden = !(wrap.scrollWidth > wrap.clientWidth + 1); };
function wrapTables(content) {
    // one resize listener for the page, not one for each table of each doc shown: a closed article's tables were held by theirs (task #28955)
    if (!tablesWatched) { tablesWatched = true; window.addEventListener('resize', () => { for (const wrap of document.querySelectorAll('.docs-table-wrap')) syncTableHint(wrap); }); }
    content.querySelectorAll('table').forEach((table, i) => {
        const wrap = document.createElement('div'); wrap.className = 'docs-table-wrap';
        wrap.tabIndex = 0; wrap.setAttribute('role', 'region');
        const first = (table.querySelector('th') || {}).textContent;
        wrap.setAttribute('aria-label', `Table ${i + 1}${first ? `: ${first.trim()}` : ''}, scrolls sideways`);
        const hint = document.createElement('p'); hint.className = 'docs-table-hint'; hint.hidden = true; hint.textContent = 'Scroll sideways to see every column';
        table.replaceWith(wrap); wrap.append(table);
        wrap.before(hint);
        const sync = () => syncTableHint(wrap);
        sync(); requestAnimationFrame(sync);
    });
}

// ── Helpers ────────────────────────────────────────────────────────────

// A doc in the Docs list (#3645).
registerActions({
    'doc-open': el => { const d = textOf(el.dataset.doc, 200); if (d) window.selectDoc(d, { requestedAudience: docsQuery ? (explicitAudience || audience) : null }); },
    'doc-open-key': (el, event) => {
        if (event.target === el && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { // between the topics: the one Tab stop goes with the focus (Enter and Space press the button itself)
            const all = [...document.querySelectorAll('#docs-nav-list [data-doc]')], at = all.indexOf(el);
            const to = menuMove(event.key, all.length, at);
            event.preventDefault();
            all.forEach((e, i) => { e.tabIndex = i === to ? 0 : -1; });
            all[to].focus();
        }
    },
});

/** A phone's way from the open document back to the list of topics. */
export function docsPhoneBack() {
    selectedDoc = null;
    if (currentRoute()?.view === 'docs') note({ view: 'docs' }); /* the list is /docs: the address leaves the topic with the screen */
    syncPhonePage();
    renderDocNav();
    document.querySelector('#docs-nav-list .row-btn')?.focus({ preventScroll: true });
}
