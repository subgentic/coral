/* A Markdown image that names a Coral artifact and could not be shown (task #26397, section 2 of the artifacts-in-Markdown design).
 * Loaded on the first image error. A missing artifact, a private one this reader may not read and a refused read all answer 404 and
 * look the same: the alt text in the muted style and "Image not available", still a link that opens the artifact. An artifact that
 * IS readable but is not a picture (a PDF, audio, text) becomes a card with its name. Nothing is read or published because of the
 * reference: the only request is the same read the picture made, with the viewer's own session (a /meta read on the same address). */
import { cleanArtifactName } from './artifact_names.js';
import { importOnce } from './import_once.js';
import { serverFetch, normServer } from './server_base.js';
import { loadStyles } from './lazy_styles.js';

const HEX = /^[a-f0-9]{64}$/;
const OWN_SRC = /^(?:\/api\/remote\/([^/?#]+))?\/api\/artifacts\/([a-f0-9]{64})(?:\?|$)/; // the address the sanitizer hook gives an artifact picture: this computer's, or another computer's through its proxy

function linkTo(img, hex) {
    const a = document.createElement('a');
    a.href = img.src ? img.src.replace(/\?.*$/, '') : `/api/artifacts/${hex}`; // the same address the picture used (this computer, or another one through the Hub)
    a.target = '_blank'; a.rel = 'noopener noreferrer'; a.dataset.artifact = hex;
    return a;
}

function placeholder(img, hex) {
    const a = linkTo(img, hex), alt = (img.getAttribute('alt') || '').trim();
    a.className = 'artifact-image-missing';
    if (alt) { const t = document.createElement('span'); t.className = 'artifact-image-alt'; t.textContent = alt; a.append(t, ' '); }
    const q = document.createElement('span'); q.className = 'artifact-image-note'; q.textContent = 'Image not available';
    a.append(q);
    return a;
}

function card(img, hex, meta, kindWord) {
    const a = linkTo(img, hex), name = cleanArtifactName(meta.name) || `artifact ${hex.slice(0, 8)}`, kind = kindWord(String(meta.media_type || ''), meta.name || '') || 'File';
    a.className = 'artifact-card-ref';
    const n = document.createElement('span'); n.className = 'artifact-card-name'; n.textContent = name;
    const k = document.createElement('span'); k.className = 'artifact-card-kind'; k.textContent = kind;
    a.append(n, ' ', k);
    return a;
}

/** The picture `img` (data-artifact = its hex) failed to load: show the placeholder, or a card when the artifact is readable and not an image. */
export async function fallback(img) {
    const hex = img.dataset.artifact || '';
    if (!HEX.test(hex) || !img.isConnected || img.dataset.fallback) return;
    const src = img.getAttribute('src') || '', own = OWN_SRC.exec(src);
    if (src !== 'data:,' && (!own || own[2] !== hex)) return; // an author's own data-artifact on a picture that is not a Coral artifact reference: not ours, left as it is (Security, #26420)
    img.dataset.fallback = '1'; loadStyles('artifact_image_fallback.css');
    if (img.src === 'data:,') { // past the 24th picture of a document: a link that opens the artifact, no request
        const l = linkTo({ src: '' }, hex); l.className = 'artifact-card-ref'; l.textContent = img.getAttribute('alt') || `artifact ${hex.slice(0, 8)}`;
        img.replaceWith(l); return;
    }
    let node = placeholder(img, hex);
    img.replaceWith(node); // at once: the broken-picture icon never shows
    try {
        const r = await serverFetch(own ? normServer(decodeURIComponent(own[1] || '')) : 'local', `/api/artifacts/${hex}/meta`, { credentials: 'same-origin' }); // through the proxy of the computer the artifact is on, with its credentials
        const meta = r.status === 200 ? await r.json() : null;
        if (meta && !/^image\//.test(String(meta.media_type || '')) && node.isConnected) node.replaceWith(card(img, hex, meta, (await importOnce('./artifact_kinds.js')).kindWord));
    } catch { /* the placeholder stays */ }
}
