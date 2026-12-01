/* What the version views trust of the server's list of versions (task #23438, Security's and QA2's SHOULDs on task #23425): a row is used only when its digest is a 64-digit lowercase hex (the same pattern the viewer uses), and a text is read only up to a limit,
 * whether or not the row said how big it is. Pure: no page state, so a node test can run it. */
export const HEX_RE = /^[a-f0-9]{64}$/;
export const COMPARE_MAX_BYTES = 1048576;

/** The rows whose digest is safe to build a path from, in their order; anything else is skipped. */
export const safeVersionRows = rows => (Array.isArray(rows) ? rows.filter(r => r && typeof r.digest === 'string' && HEX_RE.test(r.digest)) : []);

/** The text of a fetch Response, or null when it is longer than `max` bytes (counted as sent, not as characters). Stops reading at the limit, so a row with no size cannot make the page read a whole large file. */
export async function readTextBounded(response, max = COMPARE_MAX_BYTES) {
    const len = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(len) && len > max) return null;
    if (!response.body?.getReader) { const t = await response.text(); return new TextEncoder().encode(t).byteLength > max ? null : t; }
    const reader = response.body.getReader(), parts = []; let n = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        n += value.byteLength;
        if (n > max) { reader.cancel().catch(() => {}); return null; }
        parts.push(value);
    }
    const all = new Uint8Array(n); let at = 0; for (const p of parts) { all.set(p, at); at += p.byteLength; }
    return new TextDecoder().decode(all);
}
