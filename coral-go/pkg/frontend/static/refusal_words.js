/* The words for a refused or failed request, loaded only once one failed (task #26010). A server may answer with a code ("operator_only") where a sentence is wanted; a code is never shown as it is:
 * a code this file knows gets its plain sentence, any other code gets the general words, and a sentence the server wrote is shown as it came. */

const WORDS = {
    operator_only: 'This hub is not approved on that computer yet, so it cannot do this. In Settings > Computers, open it and press Approve through this hub.',
    owner_only: 'Only the account that computer is linked to can do this.',
    hub_owner_stamp_refused: "This hub's approval on that computer is out of date. In Settings > Computers, open it and set up Approve through this hub again.",
};

/** A code the server uses in place of a sentence: lowercase words joined by underscores, no spaces ("operator_only"). A sentence, or a lone word, is not one. */
export const isCode = t => typeof t === 'string' && /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(t);

/** The sentence to show for a failed answer's body: the plain words of a code this file knows, else the server's own sentence (message, then error), else the general words (fallback, or "Not done (HTTP n)."). */
export function plainReason(data, status, fallback) {
    const d = data && typeof data === 'object' ? data : {};
    const code = typeof d.code === 'string' ? d.code : '', error = typeof d.error === 'string' ? d.error : '', message = typeof d.message === 'string' ? d.message : '';
    if (WORDS[code]) return WORDS[code];
    if (WORDS[error]) return WORDS[error];
    if (message && !isCode(message)) return message;
    if (error && !isCode(error)) return error;
    return fallback || `Not done (HTTP ${status}).`;
}

/** The Error to throw for a failed Response: its body read (none is fine), the plain words as the message, the code the server gave on .code. */
export async function refusedError(resp, fallback) {
    const data = await resp.json().catch(() => null);
    return Object.assign(new Error(plainReason(data, resp.status, fallback)), { code: data?.code || data?.error });
}
