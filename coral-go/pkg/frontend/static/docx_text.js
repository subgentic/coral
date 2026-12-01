/* The words of a Word document above its file card (task #23285). The preview never draws a .docx's bytes (task #23280); for a stored one on this computer it asks the server for
 * the paragraphs of word/document.xml (GET /api/artifacts/<digest>/docx-text, the owner's only) and shows them as plain text, each one a <p> set by textContent: no markup, no link,
 * no picture. The card stays below with the Download link. A file the server has no text for (an old .doc, a damaged or oversized file, another computer, the Hub) keeps the card alone. */
import { loadStyles } from './lazy_styles.js';
import { serverUrl, isCloud } from './server_base.js';

export const DOCX_NOTE = 'Only the text is shown here. Download the file to see its layout, pictures and tables.';
export const DOCX_MORE = 'The document goes on: download it to read the rest.';

export async function showDocxText(body, { hex, server, isStale, signal }) {
    if (isCloud()) return false; // the Hub never forwards docx-text: through a Hub the card shows alone, with no request
    if (!/^[a-f0-9]{64}$/.test(hex || '')) return false;
    let data;
    try {
        const [resp] = await Promise.all([fetch(serverUrl(`/api/artifacts/${hex}/docx-text`, server), { signal, cache: 'no-store' }), loadStyles('docx_text.css')]);
        if (!resp.ok || !/^application\/json\b/.test(resp.headers.get('Content-Type') || '')) return false;
        data = await resp.json();
    } catch { return false; }
    const card = body.querySelector('.inline-preview-artifact-fallback');
    const paragraphs = Array.isArray(data?.paragraphs) ? data.paragraphs.filter(p => typeof p === 'string') : [];
    if (isStale() || !card || !paragraphs.some(p => p.trim())) return false;
    const doc = document.createElement('article');
    doc.className = 'docx-text';
    doc.setAttribute('aria-label', 'Text of the document');
    for (const text of paragraphs) { const p = document.createElement('p'); p.textContent = text; doc.append(p); }
    if (data.truncated === true) { const more = document.createElement('p'); more.className = 'docx-text-more'; more.textContent = DOCX_MORE; doc.append(more); }
    const note = card.querySelector('p');
    if (note) note.textContent = DOCX_NOTE;
    body.insertBefore(doc, card);
    return true;
}
