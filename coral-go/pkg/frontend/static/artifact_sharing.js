// #23712: sharing has one home on every file viewer, beside its name.
import { state } from './state.js';
import { importOnce } from './import_once.js';
import { isCloud, serverUrl, isLocalServer } from './server_base.js';
import { showToast } from './notifications.js';
import { loadStyles } from './lazy_styles.js';
import { escapeAttr, copyText } from './utils.js';

/** Dropbox's web view of the Apps folder: the link the hub gives when it does not know the name of Coral's folder in it (routes.dropboxAppsURL, task #26567). */
const DROPBOX_APPS = 'https://www.dropbox.com/home/Apps';

export function artifactSharing(d, { preview = false, footer = false } = {}) {
    loadStyles('artifact_sharing.css');
    const prefix = footer ? 'artifact-detail' : preview ? 'preview-artifact' : 'artifact-viewer';
    const wrap = document.createElement('span');
    wrap.className = `artifact-share-wrap ${prefix}-sharewrap`; wrap.hidden = true;
    wrap.innerHTML = `<button type="button" class="btn btn-icon artifact-share-button ${escapeAttr(prefix)}-share" aria-label="Share" title="Share" aria-haspopup="menu" aria-controls="${escapeAttr(prefix)}-share-menu" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-4 4 4-4 4 4M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8"/></svg></button><div class="menu artifact-share-menu" id="${escapeAttr(prefix)}-share-menu" role="menu" aria-label="Share" hidden><button type="button" class="menu-item ${escapeAttr(prefix)}-dropbox-share" data-share="dropbox" role="menuitem" hidden>Share via Dropbox…</button><button type="button" class="menu-item ${escapeAttr(prefix)}-gdoc-share" data-share="google" role="menuitem" hidden>Share to Google Docs…</button><button type="button" class="menu-item ${escapeAttr(prefix)}-reveal" data-share="finder" role="menuitem" hidden>Open in Finder</button><button type="button" class="menu-item ${escapeAttr(prefix)}-dropbox-open" data-share="dropbox-open" role="menuitem" hidden>Open in Dropbox</button></div>`;
    if (footer) d.append(wrap);
    else if (preview) d.querySelector('.inline-preview-actions').prepend(wrap);
    else d.querySelector('.artifact-viewer-morewrap').before(wrap);
    const button = wrap.querySelector('.artifact-share-button'), menu = wrap.querySelector('.menu');
    // Keep the original anchor, including its Cloud download handler and manifest target.
    const download = preview && d.querySelector('.inline-preview-actions [data-artifact-download]');
    if (download) {
        download.className = 'menu-item';
        download.setAttribute('role', 'menuitem');
        download.dataset.share = 'download';
        menu.append(download);
    }
    if (preview || footer) button.setAttribute('data-menu-layer', '');
    if (footer) {
        menu.classList.add('artifact-detail-share-menu');
        menu.insertAdjacentHTML('beforeend', '<button type="button" class="menu-item" data-share="copy" role="menuitem">Copy link</button><hr class="menu-sep" role="separator"><button type="button" class="menu-item" data-share="download" role="menuitem">Download</button>');
    }
    const dropbox = wrap.querySelector('[data-share="dropbox"]'), finder = wrap.querySelector('[data-share="finder"]'), google = wrap.querySelector('[data-share="google"]'), inDropbox = wrap.querySelector('[data-share="dropbox-open"]');
    if (footer) dropbox.textContent = 'Share to Dropbox…';
    let generation = 0, current = null;
    button.addEventListener('click', async e => { e.stopPropagation(); (await importOnce('./menu_button.js')).toggleMenu(button); });
    menu.addEventListener('click', async () => { (await importOnce('./menu_button.js')).closeMenus({ restoreFocus: footer }); });
    if (footer) {
        menu.querySelector('[data-share=copy]').addEventListener('click', async () => { const file = current; if (file) { const ok = await copyText(file.hex ? `coral://artifacts/${file.hex}` : new URL(file.url, location.href).href); showToast(ok ? 'Link copied' : 'The link could not be copied', !ok); } });
        menu.querySelector('[data-share=download]').addEventListener('click', async () => { const file = current; if (!file) return; try { const m = await importOnce('./artifact_download.js'); await m.downloadArtifact(file.url, m.sanitizeDownloadName(file.filename || 'artifact')); } catch (e) { showToast(e.message || 'The artifact could not be downloaded', true); } });
    }
    const shareOpener = () => !preview && !footer && (!button.getBoundingClientRect().width || getComputedStyle(button).visibility === 'hidden') ? d.querySelector('.artifact-viewer-more') || button : button;
    dropbox.addEventListener('click', () => { const file = current; if (file) importOnce('./dropbox_share.js').then(m => m.openShareDialog({ ...file, opener: shareOpener() })).catch(() => showToast('Sharing could not be opened.', true)); });
    google.addEventListener('click', () => { const file = current; if (file) importOnce('./gdoc_share.js').then(m => m.openGdocDialog({ ...file, opener: shareOpener() })).catch(() => showToast('Sharing could not be opened.', true)); });
    // Task #26567: when the hub could not learn the name Dropbox gave Coral's folder, the link is the Apps folder, and the item says which folder to open.
    const inDropboxLabel = apps => { const t = document.createElement('span'); t.className = 'menu-item-text'; t.textContent = 'Open in Dropbox'; if (apps) { const h = document.createElement('span'); h.className = 'menu-item-hint'; h.textContent = 'Open the Coral folder inside Apps'; t.append(h); } inDropbox.replaceChildren(t); };
    inDropbox.addEventListener('click', () => { const u = inDropbox.dataset.url; if (u) window.open(u, '_blank', 'noopener'); }); // task #26181: the synced copy in the Operator's own Dropbox (not a share)
    finder.addEventListener('click', async () => {
        const file = current; if (!file || finder.disabled) return;
        finder.disabled = true;
        try { const r = await fetch(serverUrl(`/api/artifacts/${file.hex}/reveal`, 'local'), { method: 'POST' }); if (!r.ok) throw Error(); showToast('Shown in Finder.'); }
        catch { showToast('The file could not be shown in Finder.', true); }
        finally { finder.disabled = false; }
    });
    const reset = () => { generation++; current = null; wrap.hidden = true; for (const el of [dropbox, finder, google, inDropbox]) el.hidden = true; delete inDropbox.dataset.url; inDropboxLabel(false); };
    return {
        reset,
        async open(hex, opts) {
            reset(); const gen = generation;
            if (footer || download) { current = { ...opts, hex }; wrap.hidden = false; }
            if (!hex || isCloud()) return;
            if (!isLocalServer(opts.server || 'local')) {
                const label = (state.servers || []).find(s => String(s.id) === String(opts.server))?.label || opts.server;
                current = { ...opts, hex, remote: { server: opts.server, label, kind: 'artifact', digest: hex } };
                const words = document.createElement('span'); words.className = 'menu-item-text'; words.textContent = 'Share via Dropbox…';
                const detail = document.createElement('span'); detail.className = 'menu-item-hint'; detail.textContent = `Uses your Dropbox; ${label} does not need Dropbox`;
                words.append(detail); dropbox.replaceChildren(words); dropbox.hidden = false; wrap.hidden = false;
                return;
            }
            dropbox.textContent = footer ? 'Share to Dropbox…' : 'Share via Dropbox…';
            const valid = () => gen === generation && wrap.isConnected;
            const draw = () => { if (valid()) wrap.hidden = !footer && !download && [dropbox, finder, google, inDropbox].every(el => el.hidden); };
            try {
                const r = await fetch(serverUrl(`/api/artifacts/${hex}/reveal`, 'local'), { cache: 'no-store' });
                const capability = r.ok ? await r.json() : null;
                if (!valid() || !capability?.local_operator) return;
                current = { ...opts, hex, filename: opts.filename || '' };
                finder.hidden = !capability.finder;
                if (footer) dropbox.hidden = false; // Like the file preview: the existing dialog offers Connect Dropbox when needed.
                draw();
                const offers = footer ? [] : [importOnce('./dropbox_connected.js').then(m => m.dropboxConnected()).then(on => { if (valid()) { dropbox.hidden = !on; draw(); } }).catch(() => {})];
                if (/^text\/markdown/.test(String(opts.mediaType || '')) || /\.md$/i.test(String(opts.filename || ''))) offers.push(importOnce('./gdoc_share.js').then(m => m.gdocOffered()).then(on => { if (valid()) { google.hidden = !on; draw(); } }).catch(() => {}));
                offers.push(fetch(serverUrl(`/api/dropbox/artifact/${hex}`, 'local'), { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(st => { const u = String(st?.dropbox_url || ''); if (valid() && u.startsWith('https://www.dropbox.com/')) { inDropbox.dataset.url = u; inDropboxLabel(u === DROPBOX_APPS); inDropbox.hidden = false; draw(); } }).catch(() => {})); // task #26181: Open in Dropbox, only for a file the backup holds
                await Promise.all(offers);
            } catch { /* refusal or offline: no action is offered */ }
        }
    };
}

/** The artifact detail footer reuses the viewer's Share menu; Open remains the primary action. */
export function artifactFooterShare(opts) {
    const host = document.createElement('span');
    const sharing = artifactSharing(host, { footer: true });
    sharing.open(opts.hex, opts);
    return host;
}
