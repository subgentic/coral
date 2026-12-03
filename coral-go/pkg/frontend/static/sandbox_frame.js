/* The iframe an untrusted HTML artifact is shown in. Everything the artifact contains is inert: no scripts, no
 * same-origin access, no forms, popups, downloads or top-level navigation (an empty `sandbox`), plus a content
 * security policy for the embedded document (`csp` attribute where supported, and a <meta> in the document itself: preview_doc.js
 * builds that document). */

import { importOnce } from './import_once.js';

 const FRAME_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"; // #3593: data: fonts too

/** Make `frame` a sandbox with no capabilities. */
export function lockFrame(frame) {
    frame.setAttribute('sandbox', '');
    frame.setAttribute('csp', FRAME_CSP);
    frame.referrerPolicy = 'no-referrer';
    return frame;
}

/** Give a locked frame an untrusted HTML file as its document: a CSP <meta> and the file cleaned of everything that loads with no
 * script (preview_doc.js, loaded on first use so the cleaner is not on the start path: #627). A failed load leaves the frame empty. */
export function fillFrame(frame, html) {
    importOnce('./preview_doc.js').then(m => { frame.srcdoc = m.sandboxedDoc(html); }, () => {});
    return frame;
}
