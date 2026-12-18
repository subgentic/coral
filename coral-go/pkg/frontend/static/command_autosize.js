/* The command box grows with what is typed (moved out of live_chat.js, #5065; no behaviour change). */
import { DESKTOP_QUERY } from './phone_layout.js';
import { importOnce } from './import_once.js';
import { fitTerminal } from './xterm_renderer.js';

// On desktop the command box grows with its text, like a chat composer
// (CSS caps it at 40vh). Mobile keeps its own compact input bar.
const desktopComposer = window.matchMedia(DESKTOP_QUERY);

// What the last autosize measured for: the text, the box's width (a ResizeObserver keeps it; 0 while the box is hidden), the window
// height (the 40vh cap) and the mode. Measuring forces layout several times (#3866: 112 ms over five agent switches), so
// when none of these changed since the last run the result cannot have changed either and there is nothing to do.
let _autosizeKey = "";

let _inputWidth = 0;

// A phone's box has a fixed range of heights (mobile.css); at a large text size the placeholder wraps onto more lines than the range holds
// and is cut off. An empty box is made tall enough for its placeholder (up to 40 percent of the window); a box with text keeps the range.
function fitPlaceholder(input) {
    input.style.removeProperty("min-height");
    input.style.removeProperty("max-height");
    input.style.removeProperty("--ph-scale");
    if (input.value || !input.placeholder || input.clientWidth < 40) return;   // not laid out yet: nothing to measure
    const cs = getComputedStyle(input);
    // A word of the placeholder wider than the box broke inside itself ("Messag / e"): the placeholder's size is scaled down, as far as the box needs and no further (never below 55 percent), until its widest word
    // fits; the placeholder wraps only at spaces then, whatever the word, the box or the text size (#6971; the CSS reads --ph-scale on a phone's layout).
    const room = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const ruler = document.createElement("span");
    ruler.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily};letter-spacing:${cs.letterSpacing}`;
    document.body.appendChild(ruler);
    let widest = 0;
    for (const word of input.placeholder.split(/\s+/)) { if (!word) continue; ruler.textContent = word; widest = Math.max(widest, ruler.getBoundingClientRect().width); }
    ruler.remove();
    const scale = widest > room && widest > 0 ? Math.max(0.55, Math.floor((room / widest) * 100) / 100) : 1;
    if (scale < 1) input.style.setProperty("--ph-scale", String(scale));
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const probe = document.createElement("div");
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;overflow-wrap:normal;box-sizing:content-box;width:${room}px;font:${cs.font};line-height:${cs.lineHeight};letter-spacing:${cs.letterSpacing};font-size:calc(${cs.fontSize} * ${scale})`;
    probe.textContent = input.placeholder;
    document.body.appendChild(probe);
    const need = Math.min(probe.getBoundingClientRect().height + pad, window.innerHeight * 0.4);
    probe.remove();
    if (need > input.offsetHeight + 0.5) {
        input.style.setProperty("min-height", `${need}px`, "important");
        input.style.setProperty("max-height", `${need}px`, "important");
    }
}

/** The height the box's text needs (rest: the height it has with no height of its own), read on a hidden copy beside it. Collapsing the box itself to be measured made the chat
 *  taller for the moment, and WebKit (the Mac app), with no scroll anchoring, kept the chat's scroll clamped: every key left the newest lines under a tall box (#25749). */
function textHeight(input, rest) {
    const r = input.cloneNode(); // its id, class and rows: the same rules, so the same padding, border, font and wrapping
    r.style.cssText = `position:absolute;visibility:hidden;width:${input.offsetWidth}px;${rest ? "" : "height:0"}`; // rest: the height its CSS gives it
    r.value = input.value;
    input.after(r);
    const h = rest ? r.offsetHeight : r.scrollHeight + borderY(input);
    r.remove();
    return h;
}

/** The box's top and bottom border, which a border-box height holds and scrollHeight does not. */
const borderY = (input) => { const cs = getComputedStyle(input); return (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0); };

export function autosizeCommandInput() {
    const input = document.getElementById("command-input");
    if (!input) return;
    const key = [input.value, input.placeholder, _inputWidth, window.innerHeight, desktopComposer.matches, getComputedStyle(input).fontSize,
        document.getElementById("command-pane")?.classList.contains("chat-mode")].join("\u0001");
    if (key === _autosizeKey) return;
    _autosizeKey = key;
    const before = input.offsetHeight, chat = document.getElementById("capture-wrapper")?.classList.contains("chat-mode") && document.getElementById("live-history-messages");
    chat && importOnce('./keep_gap.js'); // the chat is pushed up as the box grows, so the text above it stays above it (#15401)
    if (!desktopComposer.matches || !input.offsetParent) {
        // A phone's box is three lines tall and grows with the text to the CSS cap (about five lines), then scrolls (#10281); with no text it keeps its three lines.
        // Both heights are read on the copy, so the box is set once and never drops to its three lines to be measured (#25749).
        const need = input.offsetParent && !desktopComposer.matches ? textHeight(input) : 0;
        input.style.height = need && need > textHeight(input, true) + 0.5 ? `${need}px` : "";
        fitPlaceholder(input);
        return;
    }
    input.style.height = textHeight(input) + "px"; // with the border a border-box height includes: without it the box was 2 px short of its text
    if (input.offsetHeight === before) return;
    if (input.offsetHeight > before) chat?._keepGapNow?.();
    if (!chat) fitTerminal(); // the terminal area changed size; refit xterm to it
}

/** Autosize the command box on typing and on every programmatic value change
 *  (send clears it, session switches restore drafts, macros fill it). */
export function initCommandInputAutosize() {
    const input = document.getElementById("command-input");
    if (!input) return;
    const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    Object.defineProperty(input, "value", {
        configurable: true,
        get() { return desc.get.call(this); },
        set(v) { desc.set.call(this, v); autosizeCommandInput(); },
    });
    input.addEventListener("input", autosizeCommandInput);
    window.addEventListener("resize", autosizeCommandInput);
    if (typeof ResizeObserver === "function") {
        new ResizeObserver(entries => {
            const width = Math.round(entries[entries.length - 1].contentRect.width);
            if (width !== _inputWidth) { _inputWidth = width; autosizeCommandInput(); }
        }).observe(input);
    }
}
