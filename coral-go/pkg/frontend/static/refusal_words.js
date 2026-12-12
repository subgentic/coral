/* The words for a refused or failed request, loaded only once one failed (task #26010). A server may answer with a code ("operator_only") where a sentence is wanted; a code is never shown as it is:
 * a sentence the server wrote is shown as it came (it says more than the code's words, task #26042); a code alone (or as the message, or an "HTTP nnn" message) gets the plain sentence
 * this file knows for it, and any other code the general words. */

const WORDS = {
    operator_only: 'This hub is not approved on that computer yet, so it cannot do this. In Settings > Computers, open it and press Approve through this hub.',
    owner_only: 'Only the account that computer is linked to can do this.',
    hub_owner_stamp_refused: "This hub's approval on that computer is out of date. In Settings > Computers, open it and set up Approve through this hub again.",
};

/** A code the server uses in place of a sentence: lowercase words joined by underscores, no spaces ("operator_only"). A sentence, or a lone word, is not one. */
export const isCode = t => typeof t === 'string' && /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(t);

/** Words that are not a sentence for a person: a code, or a bare "HTTP 403" kind of status. */
const raw = t => isCode(t) || /^HTTP \d{3}\b/i.test(t.trim());

/** The sentence to show for a failed answer's body: the server's own sentence (message, then error), else the plain words of a code this file knows (code, error or message), else the general words (fallback, or "Not done (HTTP n)."). */
export function plainReason(data, status, fallback) {
    const d = data && typeof data === 'object' ? data : {};
    const said = ['message', 'error'].map(k => typeof d[k] === 'string' ? d[k].trim() : '');
    const sentence = said.find(t => t && !raw(t));
    if (sentence) { const c = [...sentence]; return c.length > 300 ? `${c.slice(0, 299).join('').trimEnd()}\u2026` : sentence; } // a remote Coral's or the Hub's sentence, at most 300 characters (task #26065)
    const known = [d.code, ...said].find(c => typeof c === 'string' && WORDS[c]);
    return known ? WORDS[known] : fallback || `Not done (HTTP ${status}).`;
}

/** The Error to throw for a failed Response: its body read (none is fine), the plain words as the message, the code the server gave on .code. */
export async function refusedError(resp, fallback) {
    const data = await resp.json().catch(() => null);
    return Object.assign(new Error(plainReason(data, resp.status, fallback)), { code: data?.code || data?.error });
}
