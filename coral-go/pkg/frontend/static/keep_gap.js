import { isPhoneLayout } from './phone_layout.js';

/* On phones, a reader scrolled back keeps the same text at the same screen position as the draft grows; bottom-pinned output still follows. On desktop, a box that grows under its messages pushes them up (#15401): when the box gets taller by some pixels the messages scroll by as many, so the text just above the box stays just above it (the box does not cover it), and when it gets shorter they scroll back. Pinned at the bottom stays pinned. Only a change of the box's own height moves the view (not a button or a note appearing, not the box being shown or hidden). It works from the last scroll position seen, not the current one: when the box gets shorter the browser has already pulled a bottom-pinned position back, and counting from that would take the change off twice. */
export function keepGap(scroller, box) {
    if (!scroller || !box || scroller._keepGap || typeof ResizeObserver !== 'function') return;
    let h = scroller.clientHeight, w = scroller.clientWidth, hb = box.offsetHeight, top = scroller.scrollTop, pinned = scroller.scrollHeight - top - h < 2;
    // kept in the pane's last handled height: a scroll that comes after the pane changed height but before the observer below runs (under load: the browser's pull-back, or Send going to the bottom)
    // keeps its position; counted raw, the change was taken off twice and a sent message ended 80 px short of the bottom, read as a scroll up, unpinned (task #26067)
    scroller.addEventListener('scroll', () => {
        if (scroller.clientWidth !== w) return; // reflowed to a new width (a phone turned): the observer below takes the new place as it is
        if (isPhoneLayout()) {
            const bottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
            if (scroller.clientHeight === h || bottom) { top = scroller.scrollTop + (bottom ? scroller.clientHeight - h : 0); pinned = bottom; }
        } else {
            // An expanding pane can clamp a reader back to its new maximum before
            // ResizeObserver runs. Keep the old gap. A jump from above moves forward.
            if (!pinned && scroller.clientHeight > h && scroller.scrollTop <= top &&
                scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2) return;
            if (scroller.clientHeight === h) pinned = scroller.scrollHeight - scroller.scrollTop - h < 2;
            top = scroller.scrollTop + scroller.clientHeight - h;
        }
    }, { passive: true });
    // A jump made in code (Send goes to the latest post, #27242) is taken as the reader's place now: its scroll event can come after the box changed height and, not at the bottom, be ignored, so the old place came back.
    scroller._keepGapJumped = () => { h = scroller.clientHeight; hb = box.offsetHeight; top = scroller.scrollTop; pinned = scroller.scrollHeight - top - h < 2; };
    const apply = () => {
        const n = scroller.clientHeight, nb = box.offsetHeight, nw = scroller.clientWidth;
        // a new width reflows every message and the box: the place kept at the old width means nothing now, and the chat's pin keeps the reader's place across it (task #27252)
        if (nw !== w) { if (nw) { w = nw; h = n; hb = nb; top = scroller.scrollTop; pinned = scroller.scrollHeight - top - n < 2; } return; }
        if (nb && hb && nb !== hb && n !== h) {
            // Send may have pinned the pane before this pending resize is delivered (#27230).
            const phone = isPhoneLayout(), atBottom = scroller.scrollHeight - scroller.scrollTop - n < 2;
            // A shorter draft can enlarge the pane past the reader's old bottom gap,
            // clamping scrollTop to the end before this callback. That is not a new pin.
            scroller.scrollTop = atBottom && (nb > hb || pinned) ? scroller.scrollHeight : phone && !pinned ? top : top + h - n;
        } // the box changed (not shown or hidden) and the messages got shorter or taller with it
        else top = scroller.scrollTop; // not moved: where it is now, in the new height
        h = n; hb = nb;
        if (isPhoneLayout()) top = scroller.scrollTop;
    };
    scroller._keepGapNow = apply; // the box calls it in the same task it sets its new height, so the chat moves in that frame, not the next (#27805)
    scroller._keepGap = new ResizeObserver(apply);
    scroller._keepGap.observe(scroller); scroller._keepGap.observe(box);
}
keepGap(document.getElementById('live-history-messages'), document.getElementById('command-input')); // the agent chat: loaded the first time its box changes size in chat mode (command_autosize.js)
