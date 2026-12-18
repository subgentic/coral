// JSON previews keep source lexemes (including large numbers and escaped strings).
// Copy/download and comment source stay raw; only the drawn whitespace changes.
import { loadHighlight } from './vendor_loader.js';
import { loadStyles } from './lazy_styles.js';

const previews = new WeakMap();
const MAX_BYTES = 1024 * 1024;

export function formatPreviewJSON(raw) {
    if (raw.length > MAX_BYTES || new TextEncoder().encode(raw).length > MAX_BYTES) return null;
    try { JSON.parse(raw); } catch { return null; }
    const tokens = [];
    for (const token of raw.matchAll(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:]/g)) {
        tokens.push(token);
        if (tokens.length > 50000) return null;
    }
    const offsets = new Uint32Array(raw.length), pieces = [];
    let depth = 0, length = 0, end = 0;
    const add = text => { pieces.push(text); length += text.length; };
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i][0], at = tokens[i].index, previous = tokens[i - 1]?.[0];
        if (token === '}' || token === ']') {
            depth--;
            if (previous !== '{' && previous !== '[') add('\n' + '  '.repeat(depth));
        }
        for (let j = end; j < at; j++) offsets[j] = length;
        for (let j = 0; j < token.length; j++) offsets[at + j] = length + j;
        end = at + token.length;
        add(token);
        if (token === '{' || token === '[') {
            if (++depth > 128) return null;
            const next = tokens[i + 1]?.[0];
            if (next !== '}' && next !== ']') add('\n' + '  '.repeat(depth));
        } else if (token === ',') add('\n' + '  '.repeat(depth));
        else if (token === ':') add(' ');
        if (length > 2 * MAX_BYTES) return null;
    }
    return { text: pieces.join(''), raw, offsets };
}

// Returns false without changing the host for invalid or oversized JSON.
export function renderJSONPreview(host, raw) {
    const formatted = formatPreviewJSON(raw);
    if (!formatted) return false;
    loadStyles('artifact_viewer_header.css');
    const pre = document.createElement('pre'), code = document.createElement('code');
    pre.className = 'preview-pane-code artifact-viewer-text json-preview';
    code.className = 'language-json'; code.textContent = formatted.text;
    pre.append(code); host.replaceChildren(pre); previews.set(code, formatted);
    loadHighlight().then(h => { if (code.isConnected) h.highlightElement(code); }, () => {});
    return true;
}

// Old comments can quote minified JSON; map their raw characters into the new DOM.
export function originalJSONPreview(host) {
    const code = host.querySelector('.json-preview > code');
    const data = code && previews.get(code);
    return data ? { ...data, code } : null;
}
