/* The document an untrusted HTML preview is given (srcdoc, in a frame locked by sandbox_frame.js lockFrame): a CSP <meta> first,
 * then the file cleaned of everything that loads with no script (#627). Not on the start path: modules that are (custom_views.js,
 * preview_content.js) load it through importOnce when a preview is drawn. */

const DOC_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

/* What loads or navigates with no script (#626, #627): a CSP does not cover <link rel=preconnect>, prerender, dns-prefetch or
 * prefetch, and meta refresh, a nested frame, an <object> or a <noscript> that parses differently can each open a connection.
 * Security's list (#622 revision 4, section 4). template.content is walked too: a template shadowrootmode or a nested srcdoc
 * would otherwise still connect. */
const LOADS_ALONE = 'link,meta[http-equiv],noscript,iframe,frame,frameset,object,embed';
const CLEAN_ROUNDS = 4;

function removeLoaders(root) {
    let n = 0;
    for (const el of root.querySelectorAll(LOADS_ALONE)) { el.remove(); n++; }
    for (const t of root.querySelectorAll('template')) if (t.content) n += removeLoaders(t.content); // an SVG or MathML <template> has no content
    return n;
}

/** The HTML with every element in LOADS_ALONE removed, or null when it does not settle. It is parsed with an inert DOMParser
 * (nothing loads or runs there), cleaned and serialised, again and again until a round removes nothing and the text no longer
 * changes: markup such as <noscript> or <math>/<form> nesting can parse differently once serialised (#622 revision 4). */
export function cleanPreviewHTML(html) {
    const Parser = globalThis.DOMParser;
    if (typeof Parser !== 'function') return null;
    let text = String(html);
    for (let i = 0; i < CLEAN_ROUNDS; i++) {
        const doc = new Parser().parseFromString('<!doctype html>' + text, 'text/html'); // parsed as the frame parses it (no quirks mode)
        const removed = removeLoaders(doc);
        const out = doc.documentElement.outerHTML;
        if (!removed && out === text) return text;
        text = out;
    }
    return null;
}

const escapeSource = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The srcdoc for artifact HTML: a CSP <meta> first, then the content cleaned by cleanPreviewHTML. Content that does not settle,
 * or that the cleaner cannot read, is shown as its source instead (#627). */
export function sandboxedDoc(content) {
    return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${DOC_CSP}">${cleanedBody(content)}`;
}

/** The file as a preview shows it: cleaned by cleanPreviewHTML, or its source when it does not settle (the marks host, #622, takes this). */
export function cleanedBody(content) {
    let clean = null;
    try { clean = cleanPreviewHTML(content); } catch { clean = null; }
    return clean === null ? `<pre style="white-space:pre-wrap">${escapeSource(content)}</pre>` : clean;
}
