/* The file preview's Share menu (task #24297, the mock the Operator approved on task #24295): Share via Dropbox…, Open in Finder (Show in Explorer, Open in Files), Copy path,
 * Copy artifact URL (the toolbar's link icon before: Share as artifact, #10269) and, under a line, Download (#17632). Loaded on the first press of Share. The menu is the shared
 * menu button's (menu_button.js): arrows move, Escape, a click elsewhere or a choice closes it, and the focus goes back to Share. The file manager is local only. Remote files can be copied here and shared via this computer’s Dropbox;
 * Coral through the Hub has neither item. Share via Dropbox shows connected or not (the Operator, task #24297): its dialog says
 * how to connect. */
import { reasonOf } from './request_json.js';
import { state } from './state.js';
import { isPhoneLayout } from './phone_layout.js';
import { copyText, showToast } from './utils.js';
import { serverFetch, sessionServer, serverUrl, currentServer, isCloud, isLocalServer } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { agentName, apiQs } from './agent_file_api.js';

// The mock's icons: each is a constant, set as the item's markup with its name as text beside it.
const ICONS = {
    dropbox: '<path fill="currentColor" stroke="none" d="M7 4l5 3.3L7 10.6 2 7.3zm10 0l5 3.3-5 3.3-5-3.3zM2 13.7L7 10.4l5 3.3L7 17zm10 0l5-3.3 5 3.3-5 3.3zM7 18l5-3.3 5 3.3-5 3.3z"/>',
    reveal: '<path d="M3 6.5A1.5 1.5 0 014.5 5H9l2 2.5h8.5A1.5 1.5 0 0121 9v8.5a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z"/>',
    path: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M5 15V6a2 2 0 012-2h8"/>',
    url: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    download: '<path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/>',
};

// The file manager's words on this computer, from the server's "Show in Finder" / "Show in Explorer" / "Show in folder": the mock's Open in Finder, Show in Explorer and Open in Files.
let revealWords = null;
function fileManager() {
    if (isPhoneLayout()) return Promise.resolve('');
    if (!revealWords) {
        revealWords = fetch(serverUrl('/api/system/editors', currentServer()))
            .then(r => (r.ok ? r.json() : {}))
            .then(d => { const w = typeof d.reveal === 'string' ? d.reveal : ''; return /Finder/.test(w) ? 'Open in Finder' : /Explorer/.test(w) ? 'Show in Explorer' : w ? 'Open in Files' : ''; })
            .catch(() => { revealWords = null; return ''; });
    }
    return revealWords;
}

/** The agent's file is on this computer, and this is its own dashboard (not the Hub). */
const here = s => !isCloud() && isLocalServer(sessionServer(s)) && isLocalServer(currentServer());

/** The file's path on its computer: in the folder the preview reads it from (the agent's repository, which the server names), or the agent's folder when it does not say. */
async function fullPath(tab, s) {
    const fp = tab.filepath;
    if (/^([a-zA-Z]:[\\/]|[\\/])/.test(fp)) return fp;
    let root = '';
    try { root = (await (await fetch(serverUrl(`/api/sessions/live/${encodeURIComponent(agentName())}/file-content?${apiQs(fp)}`, currentServer()))).json()).working_directory || ''; } catch { /* the agent's folder below */ }
    const agent = (state.liveSessions || []).find(a => a.name === s.name && sessionServer(a) === sessionServer(s));
    root = root || (agent && agent.working_directory) || s.working_directory || '';
    if (!root) return fp;
    const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
    return root.replace(/[\\/]+$/, '') + sep + (sep === '\\' ? fp.replace(/\//g, '\\') : fp);
}

/** Copy text (task #27554) for a file the preview could not read (too large to preview): its whole text from the download route, which has a cap of its own. A text the tab holds is
 *  copied by the toolbar itself, in the press (Safari keeps the click only until the first wait). */
export async function fileText(tab) {
    const r = await fetch(serverUrl(`/api/sessions/live/${encodeURIComponent(agentName())}/file-content?${apiQs(tab.filepath)}&download=1`, currentServer()));
    if (!r.ok) throw new Error(String(r.status));
    const t = await r.text();
    if (t.slice(0, 8000).includes('\0')) throw new Error('binary');
    return t;
}

async function reveal(filepath, s) {
    try {
        const resp = await serverFetch(sessionServer(s), `/api/sessions/live/${encodeURIComponent(s.name)}/reveal-file`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filepath, session_id: s.session_id || '' }),
        });
        if (!resp.ok) { const err = await resp.json().catch(() => ({})); showToast(await reasonOf(err, 'Could not show the file'), true); }
    } catch { showToast('Could not show the file', true); }
}

const mark = (key, label, detail) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'menu-item' });
    b.setAttribute('role', 'menuitem'); b.dataset.share = key;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(k, v);
    svg.innerHTML = ICONS[key];
    const words = Object.assign(document.createElement('span'), { className: 'menu-item-text', textContent: label });
    if (detail) words.append(Object.assign(document.createElement('span'), { className: 'menu-item-hint', textContent: detail }));
    b.append(svg, words);
    return b;
};
const rule = () => { const line = Object.assign(document.createElement('hr'), { className: 'menu-sep' }); line.setAttribute('role', 'separator'); return line; };

/** Open the shared menu button's menu for `button`, with the items `entries` (an item is [key, label]; null is the line) and `choose(key)` for a choice: the preview's menu and the Files rows' (task #24429) are this one. */
async function showMenu(button, menu, entries, choose) {
    const { toggleMenu, closeMenus } = await importOnce('./menu_button.js');
    menu.replaceChildren(...entries.map(e => (e ? mark(e[0], e[1], e[2]) : rule())));
    menu.onclick = e => {
        const key = e.target.closest('[data-share]')?.dataset.share;
        if (!key) return;
        e.stopPropagation(); closeMenus({ restoreFocus: true });
        choose(key);
    };
    button.setAttribute('data-menu-layer', ''); // drawn in the top layer below Share, like the artifact preview's menu: the pane does not cut it and it does not open over the tabs
    toggleMenu(button);
}

/** The Files rows' Share menu (task #24429, the Operator: Download and the link in the Share icon that opens the list): Share as artifact, Open in Finder (task #26423: Show in Explorer, Open in Files;
 *  only on this computer's own dashboard, for its own agent, and only when the server names a file manager, which it does for a browser on this computer alone), and under a line Download. One
 *  menu for the page, made on the first press. */
export async function toggleRowShareMenu(button, filepath) {
    const { closeMenus } = await importOnce('./menu_button.js');
    if (button.getAttribute('aria-expanded') === 'true') { closeMenus({ restoreFocus: true }); return; }
    let menu = document.getElementById(button.getAttribute('aria-controls'));
    if (!menu) {
        menu = Object.assign(document.createElement('div'), { className: 'menu artifact-share-menu', id: button.getAttribute('aria-controls'), hidden: true });
        menu.setAttribute('role', 'menu');
        document.body.append(menu);
    }
    menu.setAttribute('aria-label', button.getAttribute('aria-label') || 'Share');
    const s = state.currentSession, local = !!s && s.type === 'live' && here(s);
    const [words] = await Promise.all([local ? fileManager() : '', loadStyles('artifact_sharing.css')]);
    if (!button.isConnected) return;
    await showMenu(button, menu, [['url', 'Share as artifact'], ...(words ? [['reveal', words]] : []), null, ['download', 'Download']], async key => {
        if (key === 'url') (await importOnce('./share_file.js')).shareFileAsArtifact(filepath);
        else if (key === 'reveal') reveal(filepath, s);
        else (await importOnce('./file_download.js')).downloadFile(filepath);
    });
}

/** Open or close the menu of the Share button `button` for the preview tab `tab`. */
export async function toggleShareMenu(button, tab) {
    const { closeMenus } = await importOnce('./menu_button.js');
    if (button.getAttribute('aria-expanded') === 'true') { closeMenus({ restoreFocus: true }); return; }
    const s = state.currentSession;
    if (!s || s.type !== 'live') return;
    let menu = document.getElementById(button.getAttribute('aria-controls'));
    if (!menu) { // made on the first press: the start path carries only the button
        menu = Object.assign(document.createElement('div'), { className: 'menu artifact-share-menu', id: button.getAttribute('aria-controls'), hidden: true });
        menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'Share');
        button.after(menu);
    }
    const local = here(s), remote = !isCloud() && !isLocalServer(sessionServer(s));
    const source = (state.servers || []).find(x => String(x.id) === String(sessionServer(s)))?.label || sessionServer(s);
    const [words] = await Promise.all([local ? fileManager() : '', loadStyles('artifact_sharing.css')]);
    if (!button.isConnected) return; // the toolbar was drawn again while the words were asked
    const name = tab.filepath.split('/').pop();
    await showMenu(button, menu, [
        (local || remote) && ['dropbox', 'Share via Dropbox…', remote ? `Uses your Dropbox; ${source} does not need Dropbox` : ''],
        local && words && ['reveal', words],
        ['path', 'Copy path'],
        ['url', 'Copy artifact URL'],
        null,
        ['download', 'Download'],
    ].filter(x => x !== false && x !== '' && x !== undefined), async choice => {
        if (choice === 'dropbox') {
            if (remote) {
                (await importOnce('./dropbox_share.js')).openShareDialog({ filename: name, opener: button, remote: { server: sessionServer(s), label: source, kind: 'file', session: s.name, session_id: s.session_id || '', path: tab.filepath } }).catch(() => showToast('Sharing could not be opened.', true));
                return;
            }
            const uri = await (await importOnce('./share_file.js')).shareFileAsArtifact(tab.filepath, { quiet: true });
            if (uri) (await importOnce('./dropbox_share.js')).openShareDialog({ hex: uri.split('/').pop(), filename: name, opener: button }).catch(() => showToast('Sharing could not be opened.', true));
        } else if (choice === 'reveal') reveal(tab.filepath, s);
        else if (choice === 'path') showToast((await copyText(await fullPath(tab, s))) ? 'Path copied' : 'Could not copy the path', false);
        else if (choice === 'url') (await importOnce('./share_file.js')).shareFileAsArtifact(tab.filepath, { copy: true });
        else if (choice === 'download') (await importOnce('./file_download.js')).downloadFile(tab.filepath);
    });
}
