import { importOnce } from './import_once.js';
/** Request a same-origin JSON route and return its answer, or throw. The error is the server's own reason ({"error": "..."}) or "HTTP <status>", with .status and .data
 *  on it, so a caller that treats one status specially (a 409) reads e.status. A body, when there is one, is sent as JSON; an empty answer is {}. Unlike sendJson it throws
 *  for a refusal, and unlike apiFetch it names the status the way the settings dialogs always did. */
export async function requestJson(method, url, body) {
    return (await importOnce('./json_requests.js')).requestJson(method, url, body);
}
/** The words to show a person for a refused answer's body (task #28946): the server's sentence, plain words for a code ("operator_only" is never shown), else `fallback`. */
export async function reasonOf(data, fallback) {
    const words = await importOnce('./refusal_words.js').catch(() => null); // offline, the words file may not load: the caller's sentence still shows
    return words ? words.plainReason(data, 0, fallback) : fallback;
}

// A settings save that Coral Hub answers 502 (task #29487, Hub #380067). Coral may have saved it while the Hub could not show the reply safely, so a 502 is neither "saved" nor "refused": the page reads
// the saved settings again (a GET, never the PUT: a repeated PUT could write twice) and reports what it finds. A read that also fails leaves the person's edits where they are, with a line saying the
// save could not be confirmed.

/**
 * Settles the answer to a settings PUT.
 *   response  the PUT's answer
 *   readAgain () => Promise<Response|null>: the GET of the same settings (this never sends the PUT again)
 *   matches   (saved JSON) => boolean: whether the saved settings hold what was submitted
 * Resolves { state, saved }: 'ok' (a 2xx), 'refused' (any other status than 502: the caller words it as before), 'confirmed' (502, and the saved settings hold what was submitted; saved is what was read),
 * 'different' (502, and they hold other values: the save did not apply) or 'unconfirmed' (502, and the read failed).
 */
export async function settlePut(response, readAgain, matches) {
    if (response.ok) return { state: 'ok', saved: null };
    if (response.status !== 502) return { state: 'refused', saved: null };
    let again = null;
    try { again = await readAgain(); } catch { again = null; }
    if (!again || !again.ok) return { state: 'unconfirmed', saved: null };
    const saved = await again.json().catch(() => null);
    if (saved === null || typeof saved !== 'object') return { state: 'unconfirmed', saved: null };
    return { state: matches(saved) ? 'confirmed' : 'different', saved };
}

/** The line for a save that could not be confirmed: what was being saved, and that the edits are kept. */
export const unconfirmedSave = what => `Could not confirm that ${what} saved: Coral Hub could not show the reply. Your changes are still here; check the setting, then save again if it did not take.`;

/** The line for a save the read-back shows did not apply. */
export const unappliedSave = what => `${what[0].toUpperCase()}${what.slice(1)} did not save: the saved settings still hold other values. Your changes are still here.`;
