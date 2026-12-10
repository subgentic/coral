// The Markdown file's blocks for the Live editor (artifact_markdown_pm.js) and the Raw text splice. Keep original source bytes; the lexer is used for positions, never serialization.
// Variation selectors are not hidden characters: Mongolian, emoji and CJK glyph selection is legitimate text.
export const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u00ad\u034f\u061c\u115f\u1160\u180e\u3164\ufff9-\ufffb\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u206f\ufeff\u{E0000}-\u{E007F}]/u;
// Keep visible markers on exactly the same code-point policy as refusal/warnings.
const ALL_HIDDEN = new RegExp(HIDDEN.source, 'gu');
export const MAX_BYTES = 2 * 1024 * 1024;
export function normalizeSource(source) {
    let text = ''; const offsets = []; let i = source.charCodeAt(0) === 0xfeff ? 1 : 0;
    while (i < source.length) { offsets.push(i); if (source[i] === '\r') { text += '\n'; i += source[i + 1] === '\n' ? 2 : 1; } else text += source[i++]; }
    offsets.push(source.length); return { text, offsets };
}
// Fences and language metadata remain source-only. Map only an exact body;
// indented or unterminated blocks stay read-only until their bytes can be proven.
function codeExact(token, raw) {
    const open = /^( {0,3})(`{3,}|~{3,})[^\n]*\n/.exec(raw);
    if (!open || open[1]) return false;
    const lines = raw.slice(open[0].length).split('\n');
    let close = lines.length - 1; if (!lines[close]) close--;
    const ending = /^( {0,3})(`+|~+)[ \t]*$/.exec(lines[close] || '');
    if (!ending || ending[2][0] !== open[2][0] || ending[2].length < open[2].length) return false;
    const body = lines.slice(0,close).join('\n');
    return !!body && body === token.text;
}
export function analyze(source, marked) {
    if (new TextEncoder().encode(source).length > MAX_BYTES) throw new Error('Markdown editing is limited to 2 MiB.');
    const { text, offsets } = normalizeSource(source); const blocks = []; let offset = 0;
    const front = /^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/.exec(text);
    const add = (raw, start, type, tokens = null) => {
        const block = { type, raw, start: offsets[start], end: offsets[start + raw.length], reason: '' };
        if (HIDDEN.test(raw)) block.reason = 'Hidden or bidirectional characters';
        else if (type === 'code') { if (!codeExact(tokens, raw)) block.reason = 'Code body does not map exactly'; }
        blocks.push(block);
    };
    if (front) { add(front[0], 0, 'frontmatter'); offset = front[0].length; }
    // marked.defaults carries the page's one tokenizer change (markdown.js, #18435): a single ~ is text, as the rendered block reads it, so the block maps exactly (#18467).
    const lexer = new marked.Lexer({ ...marked.defaults, gfm: true }), tokens = lexer.lex(text.slice(offset)); let cursor = offset;
    for (const token of tokens) {
        if (token.type === 'space') continue;
        // Marked omits reference definitions from its token array. Consume their exact
        // raw ranges before searching: a URL may repeat the next paragraph's words.
        for (;;) {
            const remaining = text.slice(cursor), blank = /^(?:[ \t]*\n)*/.exec(remaining)[0];
            const definition = lexer.tokenizer.def(remaining.slice(blank.length));
            if (!definition) break;
            const raw = blank + definition.raw; add(raw, cursor, 'definition'); cursor += raw.length;
        }
        const at = text.indexOf(token.raw, cursor);
        if (at < 0 || text.slice(cursor, at).trim()) throw new Error('Lexer source positions could not be verified; this document stays read-only.');
        add(token.raw, at, token.type, token); cursor = at + token.raw.length;
    }
    if (cursor < text.length && text.slice(cursor).trim()) add(text.slice(cursor), cursor, 'definition');
    // Definitions only affect rendering context; source is never rebuilt from this context.
    const references = Object.entries(tokens.links || {}).map(([key, link]) => `[${key}]: <${String(link.href).replace(/>/g, '%3E')}>${link.title ? ' '+ JSON.stringify(link.title) : ''}`).join('\n');
    return { source, blocks, references, bom: source.charCodeAt(0) === 0xfeff };
}
/** Visible names for invisible characters; the source itself is never changed. */
export function visibleSpecials(text) {
    return String(text).replace(ALL_HIDDEN, c => `⟦U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟧`);
}

// A textarea normalizes line endings. Splice only its changed logical range back
// into the original bytes, keeping the BOM and all untouched mixed endings.
export function editRaw(source, value) {
    const {text,offsets}=normalizeSource(source), before=Array.from(text), after=Array.from(value.replace(/\r\n?/g,'\n'));let a=0,b=0;
    while(a<before.length&&a<after.length&&before[a]===after[a])a++;
    while(b<before.length-a&&b<after.length-a&&before.at(-1-b)===after.at(-1-b))b++;
    const start=offsets[before.slice(0,a).join('').length],end=offsets[text.length-before.slice(before.length-b).join('').length];
    const inserted=after.slice(a,after.length-b).join('').replace(/\n/g,source.includes('\r\n')?'\r\n':'\n');
    return source.slice(0,start)+inserted+source.slice(end);
}
