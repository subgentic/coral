// A table folds when its own box is narrower than its fold width in rem (or, for a 'fit' table, when its columns do not fit the box), and a new root font size (the person's text size setting, 200% text) resizes no table's
// box, so the box's own observer never says so: a table stayed unfolded, its buttons 36 px, until something else resized it (task #25626, the red of text200_wide). One hidden 1rem element is watched for the whole page; when
// it changes size every live table judges its box again. The tables are held weakly: one that left the page is dropped. Lazy: the fold is judged by the box's own observer first, and again from here.
const live = new Set(), syncs = new WeakMap();
let probe = null, watching = null;
const judge = () => { for (const ref of live) { const b = ref.deref(); if (!b) live.delete(ref); else if (b.isConnected) syncs.get(b)(); } };
export function watchTextSize(box, sync) {
    live.add(new WeakRef(box)); syncs.set(box, sync);
    if (typeof ResizeObserver !== 'function' || !document.body) return;
    if (probe && probe.isConnected) return;
    probe?.remove(); watching?.disconnect(); // a probe the page dropped would never report again
    probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:1rem;height:0';
    document.body.append(probe);
    // the tables judge again now and once more a frame later (a text size that lands with other changes to the page settles in the second look), and when a font finishes loading (it changes the table's own width)
    watching = new ResizeObserver(() => { judge(); requestAnimationFrame(judge); });
    watching.observe(probe);
    document.fonts?.addEventListener?.('loadingdone', judge);
}
