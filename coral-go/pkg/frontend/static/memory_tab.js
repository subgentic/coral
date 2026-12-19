/* An agent's instruction or memory file in Coral's preview pane, read-only (task #23911): the Info tab's link hands `load` (the agent's own list gave it the file's id; the page names no path) and this draws the text,
 * as Markdown for a .md file (agent-written, so the strict renderer), else as plain text. */
import { renderMarkdownStrict, highlightCodeIn, keepFragmentsInside } from './utils.js';
import { escapeHtml } from './utils.js';
import { importOnce } from './import_once.js';

export const memoryMount = (label, load, markdown = /\.md$/i.test(label.split(':')[0])) => async (body, tab, { current }) => {
    document.getElementById('preview-toolbar').innerHTML = `<span class="preview-toolbar-path" title="${escapeHtml(label)}">${escapeHtml(label)}</span>`;
    const wait = document.createElement('div'); wait.className = 'preview-pane-loading'; wait.textContent = 'Loading…'; body.replaceChildren(wait);
    const { text, ok } = await load().catch(() => ({ text: 'This file could not be read.', ok: false }));
    if (!current()) return;
    if (ok && markdown) { body.innerHTML = `<div class="prose preview-pane-markdown">${renderMarkdownStrict(text)}</div>`; highlightCodeIn(body); keepFragmentsInside(body); }
    else { const pre = document.createElement('pre'); pre.className = 'preview-pane-code'; pre.textContent = text; body.replaceChildren(pre); }
};

/** Marks the clicked file's button (aria-pressed) and opens its tab; closing the tab clears the marks and returns focus to the button. `markdown` says how to draw it when the label names no .md file (the agent's prompt, task #28178). */
export async function openMemoryFile(label, load, buttons, button, markdown) {
    const mark = on => { for (const o of buttons) o.setAttribute('aria-pressed', String(on && o === button)); };
    mark(true);
    (await importOnce('./preview_pane.js')).openMountedTab(label, memoryMount(label, load, ...(markdown === undefined ? [] : [markdown])), () => { mark(false); button.focus({ preventScroll: true }); });
}
