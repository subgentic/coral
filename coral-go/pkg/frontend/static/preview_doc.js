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

/* A preview where scripts are off never follows a link, and Chrome opens a connection to a link's host when it is pressed (Security, #622 step 3a review 3): so a link that leaves the
 * page keeps its address only as data-coral-href (and a title, when it has none), never as href. A #fragment link stays: the marking script scrolls to it. */
function unlink(root) {
    let n = 0;
    for (const s of root.querySelectorAll('set, animate')) { // an SVG animation can set an href back on a click (Security, #622 step 3b review 3)
        if (/href\s*$/i.test(s.getAttribute('attributeName') || '')) { s.remove(); n++; }
    }
    for (const a of root.querySelectorAll('a, area')) {
        for (const name of ['href', 'xlink:href']) {
            const v = a.getAttribute(name);
            if (v === null || /^\s*#/.test(v)) continue;
            a.removeAttribute(name); n++;
            if (!a.hasAttribute('data-coral-href')) a.setAttribute('data-coral-href', v.slice(0, 2048));
            if (!a.hasAttribute('title') && v.trim()) a.setAttribute('title', v.trim().slice(0, 2048));
        }
    }
    return n;
}

function removeLoaders(root, links) {
    let n = 0;
    for (const el of root.querySelectorAll(LOADS_ALONE)) { el.remove(); n++; }
    if (links) n += unlink(root);
    for (const t of root.querySelectorAll('template')) if (t.content) n += removeLoaders(t.content, links); // an SVG or MathML <template> has no content
    return n;
}

/** The HTML with every element in LOADS_ALONE removed, or null when it does not settle. It is parsed with an inert DOMParser
 * (nothing loads or runs there), cleaned and serialised, again and again until a round removes nothing and the text no longer
 * changes: markup such as <noscript> or <math>/<form> nesting can parse differently once serialised (#622 revision 4). */
export function cleanPreviewHTML(html, { links = true } = {}) {
    const Parser = globalThis.DOMParser;
    if (typeof Parser !== 'function') return null;
    let text = String(html);
    for (let i = 0; i < CLEAN_ROUNDS; i++) {
        const doc = new Parser().parseFromString('<!doctype html>' + text, 'text/html'); // parsed as the frame parses it (no quirks mode)
        const removed = removeLoaders(doc, links); // links: false keeps hrefs (the scripts-on preview, whose own code may use them)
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

/** A link that keeps its address only as data (above) still looks like a link. */
const LINK_STYLE = '<style>a[data-coral-href],area[data-coral-href]{color:LinkText;text-decoration:underline;cursor:default}</style>';

/** The file as a preview shows it: cleaned by cleanPreviewHTML, or its source when it does not settle (the marks host, #622, takes this). `links: false` keeps the file's hrefs: the
 *  scripts-on preview, whose own code may read them (its loaders are removed all the same: "removed in every mode", revision 4 section 4). */
export function cleanedBody(content, { links = true } = {}) {
    let clean = null;
    try { clean = cleanPreviewHTML(content, { links }); } catch { clean = null; }
    return clean === null ? `<pre style="white-space:pre-wrap">${escapeSource(content)}</pre>` : (links ? LINK_STYLE : '') + clean;
}
