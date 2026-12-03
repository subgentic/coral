/* Custom Views — user-generated sidebar tabs rendered in sandboxed iframes */

import { state } from './state.js';
import { escapeHtml, escapeAttr } from './utils.js';
import { registerActions, idOf, tokenOf } from './actions.js';
import { isCloud, serverFetch, contextServer } from './server_base.js';
import { lockFrame, fillFrame } from './sandbox_frame.js';
import { lockViewFrame, viewDocument, attachViewBridge, API_VIEW_SEES } from './view_sandbox.js';
import { loadCodeMirror } from './vendor_loader.js';
import { ensureBuilt } from './lazy_dom.js';

let _viewsServer = null;
let _loadGeneration = 0;
let _editorServer = null;
let _views = [];       // cached views from API
let _cmEditor = null;  // CodeMirror editor for the view code

/** Load saved views from the API and render tabs. */
export async function loadCustomViews() {
    const server = contextServer(), generation = ++_loadGeneration;
    if (_viewsServer !== server) {
        _viewsServer = server; _views = [];
        for (const stop of _detach.values()) stop();
        _detach.clear(); _approved.clear(); _renderViewTabs();
    }
    if (isCloud() && server === 'local') return;
    try {
        const resp = await serverFetch(server, '/api/views');
        // A refusal is not an empty list: the views shown stay until a load succeeds.
        if (!resp.ok) throw new Error(`views: HTTP ${resp.status}`);
        const data = await resp.json();
        if (generation !== _loadGeneration || server !== contextServer()) return;
        _views = Array.isArray(data) ? data : [];
    } catch (e) {
        console.warn('[coral] custom views could not be loaded', e);
    }
    if (generation === _loadGeneration && server === contextServer()) _renderViewTabs();
}

/** Render tab buttons for each saved view. */
function _renderViewTabs() {
    const container = document.getElementById('custom-view-tabs');
    if (!container) return;

    container.innerHTML = _views.map(v =>
        `<button class="tab agentic-tab" data-on-click="custom-view-tab" data-view-id="${escapeAttr(v.id)}"
                 id="agentic-tab-custom-view-${Number(v.id)}" title="${escapeHtml(v.name)}" aria-label="${escapeHtml(v.name)}"
                 data-on-contextmenu="custom-view-menu">
            <span class="material-icons" aria-hidden="true">dashboard</span>
        </button>`
    ).join('');

    // Render panels
    const panelContainer = document.getElementById('custom-view-panels');
    if (!panelContainer) return;

    panelContainer.innerHTML = _views.map(v =>
        `<div id="agentic-panel-custom-view-${Number(v.id)}" class="agentic-panel custom-view-panel"></div>`
    ).join('');
}

const _approved = new Set();   // ids of API-created views the user chose to run in this page
const _detach = new Map();     // view id -> function that removes its message bridge

/** Create the iframe for a custom view when its tab is activated. */
export async function activateCustomView(viewId) {
    if (_viewsServer !== contextServer()) await loadCustomViews();
    const panel = document.getElementById(`agentic-panel-custom-view-${viewId}`);
    if (!panel) return;

    // Only create iframe if not already present
    if (panel.querySelector('iframe') || panel.querySelector('.custom-view-gate')) return;

    const view = _views.find(v => v.id === viewId);
    if (!view) return;

    // A view written by a caller that was not this dashboard (an agent, a script) does not run until the user says so.
    if (!isCloud() && view.created_via === 'api' && !_approved.has(viewId)) {
        _renderGate(panel, view);
        return;
    }
    _mountViewFrame(panel, view);
}

function _renderGate(panel, view) {
    const gate = document.createElement('div');
    gate.className = 'custom-view-gate';
    const title = document.createElement('strong');
    title.textContent = view.name || 'Custom view';
    const note = document.createElement('p');
    note.textContent = 'This view was created by an automated caller (an agent or a script), not in this dashboard. If you run it, it will be able to read ' + API_VIEW_SEES + ', and nothing else: it cannot change anything or read terminal output, files or notes. Its script can still send what it reads out of this computer. Review its source before you run it.'; // #627: no page policy stops WebRTC (#626)
    const src = document.createElement('pre');
    src.className = 'custom-view-gate-source';
    src.textContent = String(view.html || '').slice(0, 4000) + (String(view.html || '').length > 4000 ? '\n…' : '');
    const run = document.createElement('button');
    run.type = 'button'; run.className = 'btn btn-small btn-primary'; run.textContent = 'Run this view';
    run.addEventListener('click', () => { _approved.add(view.id); gate.remove(); _mountViewFrame(panel, view); });
    gate.append(title, note, src, run);
    panel.innerHTML = '';
    panel.appendChild(gate);
}

function _mountViewFrame(panel, view) {
    const server = _viewsServer;
    const iframe = document.createElement('iframe');
    iframe.className = 'custom-view-iframe';
    if (isCloud()) {
        // A saved view is text an account stored on the hub: it is only ever shown inert (empty sandbox, no scripts, no
        // same-origin access, CSP), never run on the hub's origin and never given the page's context.
        lockFrame(iframe);
        fillFrame(iframe, view.html);
    } else {
        // Scripts only, an opaque origin and no network: the view reads Coral through the allowlisted bridge
        // (view_sandbox.js), never as the dashboard. It runs in a child frame of a trusted host frame whose CSP refuses any
        // navigation of the view (nothing else can stop a document sending data out by navigating itself).
        lockViewFrame(iframe);
        _detach.get(view.id)?.();
        const stop = () => {
            _detach.get(view.id)?.(); _detach.delete(view.id);
            iframe.remove();
            _renderNotice(panel, view, 'This view tried to navigate away from Coral and was stopped.');
        };
        _detach.set(view.id, attachViewBridge(iframe, { fetchFn: (url, options) => serverFetch(server, url, options), doc: viewDocument(view.html, _viewContext()), tier: view.created_via === 'api' ? 'api' : 'ui', onNavigated: stop }));
        let loads = 0;
        iframe.addEventListener('load', () => { if (++loads > 1) stop(); }); // the host itself must load exactly once
    }
    panel.innerHTML = '';
    panel.appendChild(iframe);
}

function _renderNotice(panel, view, text) {
    const box = document.createElement('div');
    box.className = 'custom-view-gate';
    const title = document.createElement('strong');
    title.textContent = view.name || 'Custom view';
    const p = document.createElement('p');
    p.textContent = text;
    box.append(title, p);
    panel.replaceChildren(box);
}

function _viewContext() {
    return {
        agentName: state.currentSession ? state.currentSession.name : null,
        sessionId: state.currentSession ? state.currentSession.session_id : null,
        agentType: state.currentSession ? state.currentSession.agent_type : null,
    };
}

/* ── Modal: Create / Edit View ────────────────────────────── */

function _showEditViewModal(viewId) {
    if (isCloud()) return; // views cannot run scripts on the hub, so there is no editor there (saved views are shown read-only)
    const view = _views.find(v => v.id === viewId);
    if (!view) return;
    _editorServer = _viewsServer;
    const modal = ensureBuilt('custom-view-modal'); // built on first open (#4500)
    document.getElementById('custom-view-modal-title').textContent = 'Edit View: ' + view.name;
    document.getElementById('custom-view-edit-id').value = viewId;
    document.getElementById('custom-view-name').value = view.name;
    modal.style.display = 'flex';
    _initViewEditor(view.html);
};

window._hideViewModal = function() {
    const modal = document.getElementById('custom-view-modal');
    if (modal) modal.style.display = 'none';
    if (_cmEditor) { _cmEditor.destroy(); _cmEditor = null; }
};

let _editorGen = 0;

async function _initViewEditor(content) {
    const container = document.getElementById('custom-view-editor');
    if (!container) return;
    container.innerHTML = '';

    if (_cmEditor) { _cmEditor.destroy(); _cmEditor = null; }

    // CodeMirror loads on first use (#3083). A newer open (another view) wins.
    const gen = ++_editorGen;
    const cm = await loadCodeMirror().catch(e => { console.error('[coral]', e); return null; });
    if (gen !== _editorGen) return;
    if (cm) {
        _cmEditor = new cm.EditorView({
            state: cm.EditorState.create({
                doc: content,
                extensions: [
                    cm.basicSetup,
                    cm.oneDark,
                    cm.html(),
                    cm.EditorView.lineWrapping,
                    cm.EditorView.theme({ '&': { height: '350px' }, '.cm-scroller': { overflow: 'auto' } }),
                ],
            }),
            parent: container,
        });
    } else {
        // Fallback textarea
        container.innerHTML = `<textarea class="inline-preview-fallback-editor inline-preview-fallback-editor-tall">${escapeHtml(content)}</textarea>`;
    }
}

function _getEditorContent() {
    if (_cmEditor) return _cmEditor.state.doc.toString();
    const ta = document.querySelector('#custom-view-editor textarea');
    return ta ? ta.value : '';
}

window._saveView = async function() {
    const name = document.getElementById('custom-view-name').value.trim();
    const html = _getEditorContent();
    const editId = document.getElementById('custom-view-edit-id').value;

    if (!name) { window.showAlertModal?.('View Name Required', 'Enter a name before saving this custom view.'); return; }

    try {
        const url = editId ? `/api/views/${editId}` : '/api/views';
        const method = editId ? 'PUT' : 'POST';
        const resp = await serverFetch(_editorServer || contextServer(), url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, html }),
        });
        const data = await resp.json();
        if (data.error) { window.showAlertModal?.('Unable to Save View', data.error); return; }

        window._hideViewModal();
        await loadCustomViews();
    } catch (e) {
        window.showAlertModal?.('Unable to Save View', `Failed to save view: ${e.message}`);
    }
};

/* ── Context Menu ─────────────────────────────────────────── */

function _showViewContextMenu(event, viewId) {
    // Remove existing menu
    document.querySelectorAll('.view-context-menu').forEach(el => el.remove());

    const menu = document.createElement('div');
    menu.className = 'menu view-context-menu';
    menu.style.left = event.clientX + 'px';
    menu.style.top = event.clientY + 'px';
    menu.innerHTML = `
        ${isCloud() ? '' : `<button class="menu-item" role="menuitem" data-on-click="custom-view-edit" data-view-id="${Number(viewId)}">Edit</button>`}
        <button class="menu-item menu-item-danger" role="menuitem" data-on-click="custom-view-delete" data-view-id="${Number(viewId)}">Delete</button>
    `;
    document.body.appendChild(menu);

    // Close on click outside
    setTimeout(() => {
        document.addEventListener('click', function handler() {
            menu.remove();
            document.removeEventListener('click', handler);
        }, { once: true });
    }, 0);
};

async function _deleteView(viewId) {
    const server = _viewsServer;
    window.showConfirmModal?.('Delete custom view', 'Delete this custom view?', async () => {
        try {
            await serverFetch(server, `/api/views/${viewId}`, { method: 'DELETE' });
            await loadCustomViews();
        } catch (e) {
            window.showAlertModal?.('Unable to Delete View', `Failed to delete view: ${e.message}`);
        }
    }, undefined, { label: 'Delete view', danger: true });
};

// A custom view's tab, its context menu and the menu's Edit / Delete (#3645). The view id is checked;
// Edit and Delete close the menu (their button's parent), as before.
registerActions({
    'custom-view-tab': el => { const id = tokenOf(el.dataset.viewId); if (id) window.switchAgenticTab('custom-view-' + id, 'top'); },
    'custom-view-menu': (el, event) => { event.preventDefault(); const id = idOf(el.dataset.viewId); if (id) _showViewContextMenu(event, id); },
    'custom-view-edit': el => { const id = idOf(el.dataset.viewId); if (id) _showEditViewModal(id); el.parentElement?.remove(); },
    'custom-view-delete': el => { const id = idOf(el.dataset.viewId); if (id) _deleteView(id); el.parentElement?.remove(); },
});
