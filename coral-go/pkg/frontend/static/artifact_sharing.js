// #23712: sharing has one home on every file viewer, beside its name.
import { importOnce } from './import_once.js';
import { isCloud, serverUrl } from './server_base.js';
import { showToast } from './notifications.js';
import { loadStyles } from './lazy_styles.js';
import { escapeAttr } from './utils.js';

export function artifactSharing(d, { preview = false } = {}) {
    loadStyles('artifact_sharing.css');
    const prefix = preview ? 'preview-artifact' : 'artifact-viewer';
    const wrap = document.createElement('span');
    wrap.className = preview ? 'artifact-share-wrap preview-artifact-sharewrap' : 'artifact-share-wrap artifact-viewer-sharewrap'; wrap.hidden = true;
    wrap.innerHTML = `<button type="button" class="btn btn-icon artifact-share-button ${escapeAttr(prefix)}-share" aria-label="Share" title="Share" aria-haspopup="menu" aria-controls="${escapeAttr(prefix)}-share-menu" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-4 4 4-4 4 4M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8"/></svg></button><div class="menu artifact-share-menu" id="${escapeAttr(prefix)}-share-menu" role="menu" aria-label="Share" hidden><button type="button" class="menu-item ${escapeAttr(prefix)}-dropbox-share" data-share="dropbox" role="menuitem" hidden>Share via Dropbox…</button><button type="button" class="menu-item ${escapeAttr(prefix)}-gdoc-share" data-share="google" role="menuitem" hidden>Share to Google Docs…</button><button type="button" class="menu-item ${escapeAttr(prefix)}-reveal" data-share="finder" role="menuitem" hidden>Open in Finder</button></div>`;
    if (preview) d.querySelector('.inline-preview-actions').prepend(wrap);
    else d.querySelector('.artifact-viewer-morewrap').before(wrap);
    const button = wrap.querySelector('.artifact-share-button'), menu = wrap.querySelector('.menu');
    if (preview) button.setAttribute('data-menu-layer', '');
    const dropbox = wrap.querySelector('[data-share="dropbox"]'), finder = wrap.querySelector('[data-share="finder"]'), google = wrap.querySelector('[data-share="google"]');
    let generation = 0, current = null;
    button.addEventListener('click', async e => { e.stopPropagation(); (await importOnce('./menu_button.js')).toggleMenu(button); });
    menu.addEventListener('click', async () => { (await importOnce('./menu_button.js')).closeMenus(); });
    dropbox.addEventListener('click', () => { const file = current; if (file) importOnce('./dropbox_share.js').then(m => m.openShareDialog({ ...file, opener: button })).catch(() => showToast('Sharing could not be opened.', true)); });
    google.addEventListener('click', () => { const file = current; if (file) importOnce('./gdoc_share.js').then(m => m.openGdocDialog({ ...file, opener: button })).catch(() => showToast('Sharing could not be opened.', true)); });
    finder.addEventListener('click', async () => {
        const file = current; if (!file || finder.disabled) return;
        finder.disabled = true;
        try { const r = await fetch(serverUrl(`/api/artifacts/${file.hex}/reveal`, 'local'), { method: 'POST' }); if (!r.ok) throw Error(); showToast('Shown in Finder.'); }
        catch { showToast('The file could not be shown in Finder.', true); }
        finally { finder.disabled = false; }
    });
    const reset = () => { generation++; current = null; wrap.hidden = true; for (const el of [dropbox, finder, google]) el.hidden = true; };
    return {
        reset,
        async open(hex, opts) {
            reset(); const gen = generation;
            if (opts.server !== 'local' || isCloud()) return;
            const valid = () => gen === generation && wrap.isConnected;
            const draw = () => { if (valid()) wrap.hidden = [dropbox, finder, google].every(el => el.hidden); };
            try {
                const r = await fetch(serverUrl(`/api/artifacts/${hex}/reveal`, 'local'), { cache: 'no-store' });
                const capability = r.ok ? await r.json() : null;
                if (!valid() || !capability?.local_operator) return;
                current = { hex, filename: opts.filename || '' };
                finder.hidden = !capability.finder; draw();
                const offers = [importOnce('./dropbox_connected.js').then(m => m.dropboxConnected()).then(on => { if (valid()) { dropbox.hidden = !on; draw(); } }).catch(() => {})];
                if (/^text\/markdown/.test(String(opts.mediaType || '')) || /\.md$/i.test(String(opts.filename || ''))) offers.push(importOnce('./gdoc_share.js').then(m => m.gdocOffered()).then(on => { if (valid()) { google.hidden = !on; draw(); } }).catch(() => {}));
                await Promise.all(offers);
            } catch { /* refusal or offline: no action is offered */ }
        }
    };
}
