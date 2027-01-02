/* Collapse the desktop chat composer's Model and Thinking chips into the compact Options button
 * (#options-chip) whenever the chat composer toolbar is too narrow to keep the full chips and
 * action buttons (Stop / + / Send) on one clean row (#30737), and expand back automatically
 * when the pane widens (e.g. closing a split-pane preview). Loaded lazily by model_chip.js. */

const PHONE_MQ = '(max-width: 767px), (pointer: coarse) and (max-height: 500px) and (max-width: 950px)';
const HYSTERESIS_PX = 8;

const _state = new WeakMap();

/** Pure fit decision with hysteresis so border-width jitter never flickers between modes. */
export function needsCompact({ avail, need, compact = false, hysteresis = HYSTERESIS_PX }) {
    if (!(avail > 0) || !(need > 0)) return false;
    return compact ? avail < need + hysteresis : avail < need;
}

function _px(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
}

function _isPhoneLayout() {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE_MQ).matches;
}

/** Signature of chip content and font scaling so cached natural width invalidates when chips change. */
function _chipSig(bar) {
    const wraps = bar.querySelectorAll('.model-chip-wrap:not(.options-chip-wrap)');
    const parts = [];
    for (const w of wraps) {
        if (w.hidden) continue;
        const chip = w.querySelector('.model-chip');
        parts.push(`${w.id}:${chip && chip.classList.contains('chip-keyed') ? '1' : '0'}:${(w.textContent || '').trim()}`);
    }
    const rootFs = typeof document !== 'undefined' && document.documentElement ? getComputedStyle(document.documentElement).fontSize : '';
    return `${rootFs}|${parts.join('|')}`;
}

/** Natural single-row width of all visible full chips inside bar (unwrapped and untruncated). */
function _measureFullChipsWidth(bar) {
    const barCs = getComputedStyle(bar);
    const barGap = _px(barCs.columnGap || barCs.gap);
    let total = 0;
    let count = 0;
    const wraps = bar.querySelectorAll('.model-chip-wrap:not(.options-chip-wrap)');
    for (const w of wraps) {
        if (w.hidden) continue;
        const rect = w.getBoundingClientRect();
        if (!(rect.width > 0)) continue;
        let width = rect.width;
        const text = w.querySelector('.model-chip-text');
        if (text && text.scrollWidth > text.clientWidth) {
            width += text.scrollWidth - text.clientWidth;
        }
        total += width;
        count++;
    }
    if (!count) return 0;
    return Math.ceil(total + barGap * (count - 1));
}

function _syncOptionsMeta(bar, compact) {
    const opt = bar.querySelector('#options-chip');
    if (!opt) return;
    if (!compact) {
        if (opt.title) opt.title = '';
        if (opt.dataset.state) opt.dataset.state = '';
        return;
    }
    const modelChip = bar.querySelector('#model-chip');
    const thinkingWrap = bar.querySelector('#thinking-chip-wrap');
    const thinkingChip = bar.querySelector('#thinking-chip');
    const parts = [];
    if (modelChip) {
        const label = modelChip.getAttribute('aria-label') || (modelChip.textContent || '').trim();
        if (label) parts.push(label);
    }
    if (thinkingWrap && !thinkingWrap.hidden && thinkingChip) {
        const label = thinkingChip.getAttribute('aria-label') || (thinkingChip.textContent || '').trim();
        if (label) parts.push(label);
    }
    const nextTitle = parts.join(' · ');
    if (opt.title !== nextTitle) opt.title = nextTitle;
    const ms = modelChip?.dataset?.state || '';
    const ts = thinkingWrap && !thinkingWrap.hidden ? (thinkingChip?.dataset?.state || '') : '';
    const nextState = ms === 'failed' || ts === 'failed' ? 'failed' : (ms === 'pending' || ts === 'pending' ? 'pending' : '');
    if ((opt.dataset.state || '') !== nextState) opt.dataset.state = nextState;
}

function _apply(bar, st) {
    if (!bar || st.busy) return;
    st.busy = true;
    try {
        const toolbar = bar.closest('.command-pane-toolbar');
        const pane = bar.closest('#command-pane');
        const modes = toolbar?.querySelector('.toolbar-group-modes');
        const wasCompact = bar.classList.contains('composer-compact');

        const ineligible = bar.hidden
            || !toolbar
            || !pane
            || !pane.classList.contains('chat-mode')
            || (modes && modes.offsetWidth > 0)
            || _isPhoneLayout()
            || !(toolbar.clientWidth > 0);

        if (ineligible) {
            if (wasCompact) {
                bar.classList.remove('composer-compact');
                if (typeof st.closeOptions === 'function') st.closeOptions();
            }
            _syncOptionsMeta(bar, false);
            return;
        }

        const sig = _chipSig(bar);
        let chipsW = st.chipsWidth;
        if (!wasCompact) {
            chipsW = _measureFullChipsWidth(bar);
            st.sig = sig;
            st.chipsWidth = chipsW;
        } else if (sig !== st.sig || !(chipsW > 0)) {
            bar.classList.remove('composer-compact');
            chipsW = _measureFullChipsWidth(bar);
            bar.classList.add('composer-compact');
            st.sig = sig;
            st.chipsWidth = chipsW;
        }

        if (!(chipsW > 0)) {
            if (wasCompact) {
                bar.classList.remove('composer-compact');
                if (typeof st.closeOptions === 'function') st.closeOptions();
            }
            _syncOptionsMeta(bar, false);
            return;
        }

        const tbCs = getComputedStyle(toolbar);
        const barCs = getComputedStyle(bar);
        const avail = toolbar.clientWidth - _px(tbCs.paddingLeft) - _px(tbCs.paddingRight);
        const tbGap = _px(tbCs.columnGap || tbCs.gap);
        const barMargins = _px(barCs.marginLeft) + _px(barCs.marginRight);

        let siblingsW = 0;
        let visibleChildren = 0;
        for (const child of toolbar.children) {
            if (child.hidden) continue;
            const cCs = getComputedStyle(child);
            if (cCs.display === 'none') continue;
            visibleChildren++;
            if (child === bar || child.classList.contains('toolbar-spacer')) continue;
            siblingsW += child.getBoundingClientRect().width + _px(cCs.marginLeft) + _px(cCs.marginRight);
        }

        const need = Math.ceil(chipsW + barMargins + siblingsW + tbGap * Math.max(0, visibleChildren - 1));
        const compact = needsCompact({ avail, need, compact: wasCompact });
        if (compact !== wasCompact) {
            bar.classList.toggle('composer-compact', compact);
            if (!compact && typeof st.closeOptions === 'function') st.closeOptions();
        }
        _syncOptionsMeta(bar, compact);
    } finally {
        st.busy = false;
    }
}

function _observeNav(toolbar, st) {
    if (!st.ro || !toolbar) return;
    const nav = toolbar.querySelector('.toolbar-group-nav');
    if (nav === st.navEl) return;
    if (st.navEl) {
        try { st.ro.unobserve(st.navEl); } catch { /* detached */ }
    }
    st.navEl = nav;
    if (nav) st.ro.observe(nav);
}

/** Synchronize compact Options collapse for #model-chip-bar and attach idempotent observers. */
export function syncComposerCompact(bar, closeOptions) {
    if (!bar) return;
    let st = _state.get(bar);
    if (!st) {
        st = { ro: null, mo: null, paneMo: null, navEl: null, sig: '', chipsWidth: 0, busy: false, closeOptions: null };
        _state.set(bar, st);
        const toolbar = bar.closest('.command-pane-toolbar');
        const pane = bar.closest('#command-pane');
        if (toolbar && typeof ResizeObserver === 'function') {
            st.ro = new ResizeObserver(() => _apply(bar, st));
            st.ro.observe(toolbar);
            _observeNav(toolbar, st);
        }
        if (toolbar && typeof MutationObserver === 'function') {
            st.mo = new MutationObserver(() => {
                _observeNav(toolbar, st);
                _apply(bar, st);
            });
            st.mo.observe(toolbar, { childList: true });
        }
        if (pane && typeof MutationObserver === 'function') {
            st.paneMo = new MutationObserver(() => _apply(bar, st));
            st.paneMo.observe(pane, { attributes: true, attributeFilter: ['class', 'data-stopping', 'data-stop-now'] });
        }
    }
    if (typeof closeOptions === 'function') st.closeOptions = closeOptions;
    const toolbar = bar.closest('.command-pane-toolbar');
    if (toolbar) _observeNav(toolbar, st);
    _apply(bar, st);
}
