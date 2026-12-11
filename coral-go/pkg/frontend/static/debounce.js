/* One debounce for the dashboard (task #25773; replaces the hand-written clearTimeout/setTimeout pairs that waited for a pause).
   debounce(fn, ms) returns a function that runs fn(...the last call's arguments) ms after the last call; .cancel() drops a pending run. */
export function debounce(fn, ms) {
    let t = 0;
    const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = 0; fn(...a); }, ms); };
    d.cancel = () => { clearTimeout(t); t = 0; };
    return d;
}
