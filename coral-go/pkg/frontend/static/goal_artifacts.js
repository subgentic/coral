/* A goal's Artifacts tab: its file list is the team's shared Artifacts table pinned to the goal (team_artifacts_page.js, task #23709); this is the shared review
 * editor in the goal preview pane and the tab's file count.
 * Reads stay source-qualified, owner-protected and paged. Names and task titles
 * are built with textContent. Lazy: the goal view imports this module. */
import { boardFetch, isCloud, pathId, splitKey, LOCAL_SERVER, normServer } from './server_base.js';
import { state } from './state.js';
import { whenText } from './when_text.js';
import { copyText, showToast } from './utils.js';
import { importOnce } from './import_once.js';
const Decisions = await importOnce('./goal_decisions.js');
const { el } = await importOnce('./dom_el.js');
const { itemKey, isUnverified, readableName, sizeText, typeText, createdText, taskText, managedHex, linkOfItem, renderText } = await importOnce('./artifact_item.js');
const { renderArtifact } = await importOnce('./artifact_preview.js');
const { openDetailPane } = await importOnce('./detail_pane.js');

const paneReviews = new WeakMap();
export function disposeGoalArtifactReview(host) { const previous = paneReviews.get(host); paneReviews.delete(host); delete host.dataset.goalArtifactKey; previous?.api?.close(); previous?.api?.destroy(); }

async function read(team, goalId, extra) {
    const resp = await boardFetch(team, `/artifacts?goal=${pathId(goalId)}&${extra}`);
    if (!resp.ok) {
        // Through Coral Hub the list is the owner's alone: the computer answers a View grantee 403 owner_only (as for the team's Artifacts page), which is not a failure to read
        if (resp.status === 403 && await resp.json().then(b => b && (b.code === 'owner_only' || b.error === 'owner_only'), () => false)) throw new Error('owner_only');
        // A View guest of a computer reaches it through Coral Hub, which answers the owner-only list with its own 404 (the bytes of a missing route) and never asks the computer (#11280): through the Hub that is 'not for you' too. A 404 anywhere else is still an error.
        // The computer's own 404 is JSON with code board_not_found (a deleted team): that stays an error an owner should see (Security on #11280); the Hub's is a bare missing route.
        if (resp.status === 404 && isCloud() && await resp.json().then(b => !(b && b.code === 'board_not_found'), () => true)) throw new Error('owner_only');
        throw new Error(`HTTP ${resp.status}`);
    }
    return resp.json();
}

/** The file in the goal screen's own pane: its name, its facts behind Details, the document, Open and Copy link. `host` is the pane element, `onClose` runs when it is closed. */
export function openArtifactInPane(item, { team, host, opener, onClose, backLabel = '', files = {} }) {
    const link = linkOfItem(item, { server: splitKey(team).server, project: team }), name = readableName(item), un = isUnverified(item);
    const actions = []; let rendered = false, previewContext = null;
    disposeGoalArtifactReview(host);
    // A task's own result file has no link of its own (its text is read from the task): on the Hub an address into the team's server cannot be opened by a click or passed on, so Open and Copy link are not offered
    // for it there, and the pane says so (#11190); a file kept under a digest still has the viewer, which saves its bytes through the Hub.
    const noHubLink = isCloud() && !!link && !link.hex;
    if (link && !noHubLink) {
        if (link.preview) actions.push({ label: 'Open', primary: true, run: () => importOnce('./artifact_viewer.js').then(m => (link.hex ? m.openArtifactViewer(link.hex, { server: link.server, board: splitKey(team).name, filename: name, mediaType: item.media_type, ...files }) : window.open(link.url, '_blank', 'noopener,noreferrer'))) });
        else actions.push({ label: 'Open link', primary: true, href: link.url });
        actions.push({ label: 'Copy link', run: () => { copyText(link.hex ? `coral://artifacts/${link.hex}` : new URL(link.url, location.href).href).then(ok => showToast(ok ? 'Link copied' : 'The link could not be copied', !ok)); } });
    }
    host.dataset.goalArtifactKey = itemKey(item);
    for (const row of host.closest('.goal-split')?.querySelectorAll('.goal-artifacts-list .ir-row[data-key]') || []) { if (row.dataset.key === itemKey(item)) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current'); }
    const shown = openDetailPane({
        key: itemKey(item), opener, title: name, host, backLabel, onClose: () => { disposeGoalArtifactReview(host); onClose?.(); }, focusClose: true, resizable: true, // the keyboard starts on the pane's Close, as for a task (#8952)
        sub: [un ? '' : typeText(item), un ? '' : sizeText(item.size), whenText(item.created_at)].filter(Boolean).join(' · '), subTitle: createdText(item),
        facts: [['Task', taskText(item)], ['Producer', item.produced_by], ['Team', team], ['Link', noHubLink ? 'Through Coral Hub this file is read here: it has no link to open or copy.' : ''], ['Status', un ? 'Link not verified: this team has not uploaded this file, so Coral shows no size, type or preview' : '']].filter(([, v]) => v),
        body: link && link.preview ? (h, { signal, isStale }) => { previewContext = { signal, isStale }; return renderArtifact(h, link.hex ? `coral://artifacts/${link.hex}` : item.uri || '', { server: link.server, filename: name, mediaType: item.media_type, contentURL: link.contentURL, board: splitKey(team).name, scripts: true }, { signal, isStale, renderContent: renderText, openEntry: () => {}, setMeta: () => {}, opened: () => {
            if (isStale()) return; rendered = true; delete host.dataset.contentPending; host.dispatchEvent(new Event('av-content'));
            const srv = normServer(link.server);
            if (link.hex && (!isCloud() || (srv !== LOCAL_SERVER && (state.servers || []).some(s => s && s.id === srv)))) importOnce('./inbox_reviews.js').then(m => m.recordOpenedVersion(link.hex, { server: link.server, board: splitKey(team).name })).catch(() => {});
        } }); } : null,
        actions,
    });
    if (shown && link?.hex) {
        host.dataset.contentPending = rendered ? '' : '1'; if (rendered) delete host.dataset.contentPending;
        host.dataset.shownVersion = String(item.version || 1); delete host.dataset.newerVersion;
        const toolbar = el('div', 'goal-review-toolbar'), chips = el('div', 'goal-review-status'), menu = el('div'); menu.hidden = true;
        toolbar.append(chips, menu); const main = host.querySelector('.pane-body'); main.before(toolbar);
        const ordered = files.goalItems || [], index = ordered.findIndex(a => itemKey(a) === itemKey(item));
        const nav = el('nav', 'goal-review-nav'); nav.setAttribute('aria-label', 'Files of this goal');
        for (const [label, offset] of [['← Prev', -1], ['Next →', 1]]) { const b = el('button', 'btn btn-small', label); b.type = 'button'; b.disabled = !ordered[index + offset]; b.addEventListener('click', () => { const next = ordered[index + offset]; if (next) openArtifactInPane(next, { team, host, opener, onClose, backLabel, files: Decisions.decisionFiles(ordered, next, team) }); }); nav.append(b); }
        if (index >= 0) nav.append(el('span', null, `${index + 1} of ${ordered.length}`)); toolbar.prepend(nav);
        const author = el('div', 'goal-review-author'), producer = el('span', 'goal-review-producer'); author.append(producer); if (item.produced_by) importOnce('./agent_link.js').then(m => { if (author.isConnected) producer.append(m.agentLink(item.produced_by, { board: team, session: item.session_id || '' })); });
        if (item.task_id) author.append(el('span', 'chip', `Task #${item.task_id}`)); if (item.review_question) author.append(el('span', null, item.review_question)); toolbar.before(author);
        const nextPending = ordered.slice(index + 1).find(a => Decisions.decisionState(a) === 'review');
        const reviewHandle = {}; paneReviews.set(host, reviewHandle);
        importOnce('./artifact_review.js').then(m => {
            if (paneReviews.get(host) !== reviewHandle || previewContext?.isStale()) return;
            reviewHandle.api = m.attachReview(host, { inline: true, approveLabel: nextPending ? 'Approve & Next' : '',
                slots: { '.artifact-viewer-header': toolbar, '.artifact-viewer-actions': toolbar, '.artifact-viewer-chips': chips, '.artifact-viewer-menu': menu, '.artifact-viewer-main': main, '.artifact-viewer-close': host.querySelector('.detail-close') },
                reload: hex => { const found = ordered.find(a => managedHex(a) === hex); if (found) openArtifactInPane(found, { team, host, opener, onClose, backLabel, files: Decisions.decisionFiles(ordered, found, team) }); else importOnce('./artifact_viewer.js').then(v => v.openArtifactViewer(hex || link.hex, { server: link.server, board: splitKey(team).name, filename: name })); },
                onApproved: () => { if (nextPending && paneReviews.get(host) === reviewHandle) openArtifactInPane(nextPending, { team, host, opener, onClose, backLabel, files: Decisions.decisionFiles(ordered, nextPending, team) }); else if (!nextPending && paneReviews.get(host) === reviewHandle) host.querySelector('.detail-close')?.click(); },
            }); reviewHandle.api.open(link.hex, { server: link.server, board: splitKey(team).name, filename: name });
        }).catch(() => { if (paneReviews.get(host) === reviewHandle) toolbar.append(el('span', null, 'Review controls could not be loaded. Open the file to try again.')); });
    }
    return shown;
}

/** How many files a goal's tasks hold (the Artifacts tab's count before the tab is opened); 0 when the read fails. */
export async function countGoalArtifacts(team, goalId) {
    try { const data = await read(team, goalId, 'versions=newest&limit=1'); return Number.isFinite(Number(data.total)) ? Number(data.total) : (data.artifacts || []).length; } catch { return 0; }
}
