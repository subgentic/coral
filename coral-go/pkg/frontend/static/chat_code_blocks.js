// Code controls load with the first code block or table of a chat reply; their behavior is unchanged.
import { copyText, showToast } from './utils.js';
import { isPhoneLayout } from './phone_layout.js';

// Swap a copy button's icon to a check for a moment after copying.
export function flashCopied(btn) {
    const icon = btn.querySelector(".material-icons");
    icon.textContent = "check";
    btn.classList.add("copied");
    clearTimeout(btn._copiedTimer);
    btn._copiedTimer = setTimeout(() => {
        icon.textContent = "content_copy";
        btn.classList.remove("copied");
    }, 1500);
}

// A chat reply's code blocks, or another rendered text's (sel: a Markdown file's, task #26900): each gets one wrapper, so a second pass over a redrawn root adds no second set.
export function addCodeCopyButtons(root, sel = ".message-text pre") {
    keepWholeInCells(root);
    for (const pre of root.querySelectorAll(sel)) {
        if (pre.parentElement.classList.contains("code-block")) continue;
        const wrap = document.createElement("div");
        wrap.className = "code-block";
        pre.replaceWith(wrap);
        wrap.appendChild(pre);
        wrap.insertAdjacentHTML("beforeend", `<span class="code-scroll-hint" hidden>Scrolls sideways</span><button type="button" class="code-wrap-btn" title="Wrap long lines" aria-label="Wrap lines" aria-pressed="false">Wrap</button><button type="button" class="code-copy-btn" title="Copy code" aria-label="Copy code"><span class="material-icons" aria-hidden="true">content_copy</span></button>`);
        wireCodeBlocks();
        requestAnimationFrame(() => syncCodeScroll(wrap)); // the hint is drawn once the block has its width (#10533)
    }
}

// A date in a chat table's cell, header cells too (task #27417), stays on one line, and on a phone a link does too (task #27340): the browser may break them at a '-', '/' or '?', so a narrow column cut "2026-" / "01" and a long link into pieces.
// Its column widens instead and the table scrolls sideways. A desktop's link still wraps, so its table keeps to the chat's width.
function keepWholeInCells(root) {
    const whole = isPhoneLayout() ? /(\d{4}-\d{2}-\d{2}|https?:\/\/\S+)/ : /(\d{4}-\d{2}-\d{2})/;
    for (const cell of root.querySelectorAll('.message-text :is(td, th)')) {
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT), texts = [];
        while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('nobr')) texts.push(walker.currentNode);
        for (const node of texts) {
            const parts = node.data.split(whole);
            if (parts.length < 2) continue;
            node.replaceWith(...parts.map((part, i) => { if (i % 2 === 0) return part; const kept = document.createElement('nobr'); kept.textContent = part; return kept; }));
        }
    }
}

/** A block whose line is cut says so, until its lines are wrapped (#10533, the Desktop tester: a long line scrolled with nothing to say so). */
function syncCodeScroll(block) {
    const pre = block.querySelector("pre"), hint = block.querySelector(".code-scroll-hint");
    if (!pre || !hint) return;
    const inner = pre.querySelector("code") || pre; // the highlighted code element is the one that scrolls
    hint.hidden = block.classList.contains("code-wrapped") || !(Math.max(pre.scrollWidth - pre.clientWidth, inner.scrollWidth - inner.clientWidth) > 1);
}
// The page-wide listeners of code blocks (Wrap lines, the scroll hint's resize, Copy) are registered when the first code block is drawn, not at startup (#11032: nothing on the start screen has one).
let codeListenersOn = false;
function wireCodeBlocks() {
    if (codeListenersOn) return;
    codeListenersOn = true;
    window.addEventListener("resize", () => { for (const b of document.querySelectorAll(".code-block")) syncCodeScroll(b); });
    document.addEventListener("click", (e) => {
        const btn = e.target.closest && e.target.closest(".code-wrap-btn");
        if (!btn) return;
        const block = btn.parentElement, on = block.classList.toggle("code-wrapped");
        btn.setAttribute("aria-pressed", String(on));
        btn.title = on ? "Stop wrapping long lines" : "Wrap long lines";
        syncCodeScroll(block);
    });
    document.addEventListener("click", async (e) => {
        const btn = e.target.closest && e.target.closest(".code-copy-btn");
        if (!btn) return;
        const code = btn.parentElement.querySelector("pre");
        if (!(await copyText(code ? code.textContent.replace(/\n$/, "") : ""))) {
            showToast("Could not copy", true);
            return;
        }
        flashCopied(btn);
    });
}

