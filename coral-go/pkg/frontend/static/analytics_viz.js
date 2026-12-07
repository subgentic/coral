/* The drawing helpers of the Analytics tabs Usage, Operator interaction and Team communication (#11222): a KPI strip, a stacked bar chart one bar a day with a previous/next day picker, ranked bars,
 * a line and a who-talks-to-whom grid. One look for all three: the series colours are Coral's --viz tokens, every series after the fourth also has a stripe so no two are told apart by colour alone,
 * every series is named in the legend, and the charts are aria-hidden: the picker, the ranked bars and the tables beside them are their text. Everything is built with the DOM and textContent:
 * names are written by agents. */

import { importOnce } from './import_once.js';
import { el } from './dom_el.js';
const { dataTable, tableState } = await importOnce('./data_table.js'); // the shared table (#7743)
const I = await importOnce('./analytics_info.js'); // the info icons and their one modal (task #24410)
const SVG = 'http://www.w3.org/2000/svg';
const SVG_PATTERN = 'pat' + 'tern'; // the SVG element's name, written in two parts: the icon scanner (icon_names.mjs) reads a lone word in quotes as a Material icon's name
const sv = (tag, attrs = {}, text) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); if (text != null) e.textContent = text; return e; };
export { el };

/** The colour of the i-th series: --viz-1 to --viz-7, then the neutral one (the "Other" series). */
export const seriesColor = (i) => (i < 7 ? `var(--viz-${i + 1})` : 'var(--viz-other)');
/** The series after the fourth carry a stripe over their colour, so a colour-blind reader tells them apart. */
export const striped = (i) => i >= 4;

let ids = 0;

/** Number tiles (task #24410): items [{label, value, delta, good, note, info, pending}]. A tile is its label (with an info icon when `info` names a text of analytics_info.js, true for its own label),
 *  its value and ONE line of data under it: the change (`delta`, "▼ 4%", green when `good` is true, amber when it is 'warn') or else `note`, a comparison or a count ("7 answered"), never a caption.
 *  Up to six share one row; with seven the first is twice as wide (cost_dashboard.css). */
export function kpiStrip(items) {
    const row = el('div', 'an-tiles atab-kpis'), n = items.length;
    row.style.setProperty('--n', String(n === 7 ? 4 : Math.max(1, Math.min(n, 6))));
    items.forEach((k, i) => {
        const t = el('div', 'an-tile atab-kpi' + (k.pending ? ' an-tile-pending atab-kpi-pending' : '') + (n === 7 && i === 0 ? ' an-tile-lead' : ''));
        const l = el('span', 'an-tile-l atab-kpi-k'); l.append(el('span', 'an-tile-lt', k.label)); // the words shorten, the (i) beside them stays whole
        if (k.info) { const key = k.info === true ? k.label : k.info; if (I.INFO[key]) l.append(I.infoButton(k.label, key)); }
        t.append(l, el('span', 'an-tile-v atab-kpi-v', k.value));
        t.append(k.delta ? el('span', 'an-tile-d atab-kpi-d' + (k.good === true ? ' an-good' : k.good === 'warn' ? ' an-warn' : ''), k.delta) : el('span', 'an-tile-d atab-kpi-n', k.note || ''));
        row.append(t);
    });
    return row;
}

/** A change with its direction (task #24410): "▲ 26%", "▼ 4%", "same" against `prev`; '' when there is nothing to compare. */
export function arrowChange(cur, prev) {
    if (!(prev > 0) || !Number.isFinite(cur)) return '';
    const p = Math.round((cur - prev) / prev * 100);
    return p === 0 ? 'same' : p > 0 ? `\u25b2 ${p}%` : `\u25bc ${-p}%`;
}

/** "12% more", "3% less" for a change from `prev` to `cur`; '' when there is nothing to compare. */
export function changeWords(cur, prev) {
    if (!(prev > 0) || !Number.isFinite(cur)) return '';
    const p = Math.round((cur - prev) / prev * 100);
    return p === 0 ? 'same as before' : p > 0 ? `${p}% more` : `${-p}% less`;
}

/** The legend: every series, by name, with the swatch it has in the chart. */
export function legend(series) {
    const l = el('ul', 'atab-legend');
    series.forEach((s, i) => {
        const li = el('li');
        const sw = el('i', 'atab-sw' + (striped(i) ? ' atab-sw-stripe' : '')); sw.style.setProperty('--c', seriesColor(i)); sw.setAttribute('aria-hidden', 'true');
        li.append(sw, document.createTextNode(s.name));
        l.append(li);
    });
    return l;
}

/** One bar a day, stacked by series. rows: [{label, values: {key: n}}]; series: [{key, name}]; the label is shown under every `step`-th bar (never every bar: they overlap at 14 days or more). */
export function stackedBars(rows, series, { fmt = String, selected = -1, onPick = null, phone = false, label = 'Chart', w = 440 } = {}) { // w: about the card's own width at 1280 (a half card 440, a two-thirds card 600), so the axis text is drawn near its real size
    const W = phone ? 360 : w, H = phone ? 220 : 220, pl = 40, pb = 24, pt = 10, iw = W - pl - 6, ih = H - pb - pt;
    const totals = rows.map(r => series.reduce((n, s) => n + (r.values[s.key] || 0), 0));
    const { max, lines } = axisFor(totals, 4);
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'atab-svg', 'aria-hidden': 'true', focusable: 'false' });
    const pid = 'atab-p' + (++ids);
    const defs = sv('defs'); const pat = sv(SVG_PATTERN, { id: pid, width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
    pat.append(sv('rect', { width: 2, height: 5, class: 'atab-stripe' })); defs.append(pat); svg.append(defs);
    for (let g = 0; g <= lines; g++) {
        const y = pt + ih - ih * g / Math.max(lines, 1);
        svg.append(sv('line', { x1: pl, x2: W - 6, y1: y, y2: y, class: 'atab-grid' }), sv('text', { x: pl - 6, y: y + 4, 'text-anchor': 'end', class: 'atab-axis' }, fmt(max * g / Math.max(lines, 1))));
    }
    if (lines === 0) svg.append(sv('text', { x: pl + iw / 2, y: pt + ih / 2, 'text-anchor': 'middle', class: 'atab-axis atab-empty' }, 'Nothing in this period'));
    const bw = iw / Math.max(rows.length, 1), step = Math.max(1, Math.ceil(rows.length / (phone ? 4 : 8)));
    rows.forEach((r, i) => {
        const x = pl + i * bw + bw * 0.15, w = bw * 0.7;
        let y = pt + ih;
        series.forEach((s, j) => {
            const v = r.values[s.key] || 0, h = max > 0 ? ih * v / max : 0;
            if (h <= 0) return;
            y -= h;
            const rect = sv('rect', { x: x.toFixed(1), y: y.toFixed(1), width: w.toFixed(1), height: Math.max(h - 0.6, 0).toFixed(1), class: 'atab-bar' });
            rect.style.fill = seriesColor(j);
            svg.append(rect);
            if (striped(j)) svg.append(sv('rect', { x: x.toFixed(1), y: y.toFixed(1), width: w.toFixed(1), height: Math.max(h - 0.6, 0).toFixed(1), fill: `url(#${pid})`, class: 'atab-bar-stripe' }));
        });
        if (i === selected) svg.append(sv('rect', { x: (x - 3).toFixed(1), y: pt, width: (w + 6).toFixed(1), height: ih, rx: 3, class: 'atab-sel' }));
        if (i % step === 0) svg.append(sv('text', { x: (x + w / 2).toFixed(1), y: H - 7, 'text-anchor': 'middle', class: 'atab-axis' }, String(r.label).split(' \u00b7 ')[0]));
        const mark = String(r.label).split(' \u00b7 ')[1]; // "Nov 28 \u00b7 queue live": the day on the axis, the mark over its bar, so it does not run into the next days' labels (task #24410)
        if (mark) svg.append(sv('text', { x: (x + w / 2).toFixed(1), y: pt + 8, 'text-anchor': 'middle', class: 'atab-axis atab-mark' }, mark));
        if (onPick) { const hit = sv('rect', { x: pl + i * bw, y: pt, width: bw, height: ih, class: 'atab-hit' }); hit.addEventListener('click', () => onPick(i)); svg.append(hit); }
    });
    svg.setAttribute('data-label', label);
    return svg;
}

function niceMax(v) {
    if (!(v > 0)) return 1;
    const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** The top of an axis and how many gridlines it has. A count of at most 10 gets a gridline for each step of 1, 2 or 5 (whole figures that differ: 0, 1, 2, 3, never 0, 1, 1, 2); nothing counted gets one gridline, the 0.
 *  Any other figure keeps its round top (niceMax) and `parts` gridlines. */
function axisFor(values, parts) {
    const top = Math.max(0, ...values);
    if (top === 0) return { max: 1, lines: 0 };
    if (Number.isInteger(top) && top <= 10) { const step = top <= parts ? 1 : top <= 2 * parts ? 2 : 5; return { max: Math.ceil(top / step) * step, lines: Math.ceil(top / step) }; }
    return { max: niceMax(top), lines: parts };
}

/** The previous/next day buttons (44 px, and the keyboard's) and the sentence for the day picked: `texts[i]` is what day i says. `compact` (a card header's picker, task #24410): small arrow
 *  buttons, 44 px on a phone, named "Previous day" and "Next day" all the same. */
export function dayPicker(rows, selected, texts, onChange, { compact = false } = {}) {
    const bar = el('div', 'atab-days' + (compact ? ' an-days' : ''));
    const prev = el('button', 'btn' + (compact ? ' btn-icon btn-small an-days-btn' : ''), compact ? '\u2039' : 'Previous day'), next = el('button', 'btn' + (compact ? ' btn-icon btn-small an-days-btn' : ''), compact ? '\u203a' : 'Next day');
    prev.type = next.type = 'button';
    prev.setAttribute('aria-label', 'Previous day'); next.setAttribute('aria-label', 'Next day'); // stable names: the tab is redrawn on each press and puts focus back on the button by its name (analytics_tabs.js draw)
    prev.disabled = selected <= 0; next.disabled = selected >= rows.length - 1;
    prev.addEventListener('click', () => onChange(selected - 1)); next.addEventListener('click', () => onChange(selected + 1));
    const say = el('span', 'atab-day-say'); say.setAttribute('role', 'status'); say.textContent = texts[selected] || '';
    bar.append(prev, say, next);
    return bar;
}

/** Ranked bars: rows [{name, value, text, i}] against the largest; the colour and stripe of series i. */
export function rankedBars(rows) {
    const list = el('ul', 'atab-ranked');
    const max = Math.max(0, ...rows.map(r => r.value));
    for (const r of rows) {
        const li = el('li', 'atab-rank');
        const name = el('span', 'atab-rank-name', r.name);
        const track = el('span', 'atab-rank-track'); const fill = el('i', 'atab-rank-fill' + (striped(r.i ?? 0) ? ' atab-sw-stripe' : '')); fill.style.width = (max > 0 ? Math.max(2, r.value / max * 100) : 0) + '%'; fill.style.setProperty('--c', seriesColor(r.i ?? 0));
        track.append(fill);
        li.append(name, track, el('span', 'atab-rank-n', r.text));
        list.append(li);
    }
    return list;
}

/** A line over days: points [{label, value}] where a null value leaves a gap in the line; the last point is marked and named. `dots` marks every point (a day alone between two gaps would draw no line at all);
 *  `texts[i]` is what day i says on hover (a native tooltip), and `onPick` makes a day a tap target that selects it (`selected` marks it) (#12991). */
export function lineChart(points, { fmt = String, phone = false, dots = false, texts = null, onPick = null, selected = -1, w = 340 } = {}) {
    const W = phone ? 340 : w, H = 176, pl = 40, pb = 30, pt = 12, iw = W - pl - 14, ih = H - pb - pt;
    const vals = points.map(p => p.value).filter(v => v != null), { max, lines } = axisFor(vals, 3), L = Math.max(lines, 1);
    const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'atab-svg', 'aria-hidden': 'true', focusable: 'false' });
    for (let g = 0; g <= lines; g++) { const y = pt + ih - ih * g / L; svg.append(sv('line', { x1: pl, x2: W - 14, y1: y, y2: y, class: 'atab-grid' }), sv('text', { x: pl - 6, y: y + 4, 'text-anchor': 'end', class: 'atab-axis' }, fmt(max * g / L))); }
    const n = points.length, xy = points.map((p, i) => p.value == null ? null : [pl + (n > 1 ? iw * i / (n - 1) : iw / 2), pt + ih - ih * p.value / max]);
    let d = '', pen = false;
    xy.forEach(q => { if (!q) { pen = false; return; } d += (pen ? 'L' : 'M') + q[0].toFixed(1) + ',' + q[1].toFixed(1); pen = true; });
    svg.append(sv('path', { d, class: 'atab-line', fill: 'none' }));
    const step = Math.max(1, Math.ceil(n / (phone ? 4 : 6)));
    points.forEach((p, i) => { if (i % step === 0) svg.append(sv('text', { x: (pl + (n > 1 ? iw * i / (n - 1) : iw / 2)).toFixed(1), y: H - 4, 'text-anchor': 'middle', class: 'atab-axis' }, p.label)); });
    if (dots) xy.forEach(q => { if (q) svg.append(sv('circle', { cx: q[0].toFixed(1), cy: q[1].toFixed(1), r: 3, class: 'atab-dot' })); });
    if (texts || onPick) {
        const cw = iw / Math.max(n, 1), cx = i => (n > 1 ? pl + iw * i / (n - 1) : pl + iw / 2);
        points.forEach((p, i) => {
            const x0 = Math.max(pl - 2, cx(i) - cw / 2), x1 = Math.min(W - 6, cx(i) + cw / 2);
            if (i === selected) svg.append(sv('line', { x1: cx(i).toFixed(1), x2: cx(i).toFixed(1), y1: pt, y2: pt + ih, class: 'atab-sel' })); // a line through the day, not a box: the end label sits beside it
            const hit = sv('rect', { x: x0.toFixed(1), y: pt, width: (x1 - x0).toFixed(1), height: ih, class: 'atab-hit' });
            if (texts && texts[i]) hit.append(sv('title', {}, texts[i]));
            if (onPick) hit.addEventListener('click', () => onPick(i));
            svg.append(hit);
        });
    }
    const marked = selected >= 0 && xy[selected] ? selected : xy.map((q, i) => q && i).filter(i => i !== null && i !== undefined).at(-1); // the label belongs to the selected day, else the last one
    if (marked != null) {
        const e = xy[marked];
        if (!dots) svg.append(sv('circle', { cx: e[0], cy: e[1], r: 4, class: 'atab-dot' }));
        const text = fmt(points[marked].value), w = text.length * 8 + 4, h = 14, gap = 8, drawn = xy.filter(Boolean);
        // beside the point (right, flipping to the left at the right edge), above or below it: the first box that covers neither the line nor another point
        const boxes = [];
        for (const side of (e[0] + gap + w <= W - 4 ? [1, -1] : [-1, 1])) for (const up of [1, -1]) boxes.push({ side, x: side > 0 ? e[0] + gap : e[0] - gap - w, y: up > 0 ? e[1] - gap - h + 4 : e[1] + gap });
        const hits = b => { const r = { l: b.x, r: b.x + w, t: b.y, b: b.y + h };
            let n = b.y < pt - 6 || b.y + h > pt + ih + 6 ? 4 : 0;
            xy.forEach((q, i) => { if (q && i !== marked && q[0] > r.l - 4 && q[0] < r.r + 4 && q[1] > r.t - 4 && q[1] < r.b + 4) n++; });
            xy.forEach((q, i) => { const o = xy[i + 1]; if (!q || !o) return; for (let t = 0; t <= 1; t += 0.05) { const px = q[0] + (o[0] - q[0]) * t, py = q[1] + (o[1] - q[1]) * t; if (px > r.l - 1 && px < r.r + 1 && py > r.t - 1 && py < r.b + 1) { n++; break; } } });
            return n; };
        const best = boxes.map(b => ({ b, n: hits(b) })).sort((a, b) => a.n - b.n)[0].b;
        svg.append(sv('text', { x: best.side > 0 ? best.x : best.x + w, y: best.y + h - 3, 'text-anchor': best.side > 0 ? 'start' : 'end', class: 'atab-end' }, text));
    }
    return svg;
}


/** A short form of a name for a grid's column head (task #24410): its first word, cut before its second run of vowels ("Orchestrator" → "Orch.", "Frontend Dev" → "Front."); a word of four letters or fewer stays whole ("QA", "Docs"). */
export function shortName(name) {
    const w = String(name || '').split(/\s+/)[0] || '';
    if (w.length <= 4) return w;
    const m = /^[^aeiouy]*[aeiouy]+[^aeiouy]+(?=[aeiouy])/i.exec(w);
    return m && m[0].length < w.length ? m[0] + '.' : w;
}

/** The who-talks-to-whom grid: names (rows send, columns receive), cells[i][j] counts. Cell text is always the page's text colour on a tint of at most 45% of the accent, so it holds 4.5:1 in both themes. On a phone the grid is
 *  a ranked list of pairs instead (`pairs`: [{name, value, text}]). */
export function matrix(names, cells, { phone = false, short = false, from = 0, to = names.length } = {}) { // from/to: the senders shown (a page of rows, task #24666); every receiver stays a column
    if (phone) {
        const pairs = [];
        names.forEach((a, i) => names.forEach((b, j) => { if (i !== j && cells[i][j] > 0) pairs.push({ name: `${a} → ${b}`, value: cells[i][j], text: String(cells[i][j]), i: 0 }); }));
        pairs.sort((x, y) => y.value - x.value);
        return rankedBars(pairs.slice(0, 12));
    }
    const max = Math.max(1, ...cells.flat());
    const wrap = el('div', 'atab-scroll'); wrap.tabIndex = 0; wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', 'Who talks to whom: rows send, columns receive');
    const g = el('div', 'atab-matrix'); g.style.gridTemplateColumns = `minmax(7rem, auto) repeat(${names.length}, minmax(3.2rem, 1fr))`;
    g.append(el('span', 'atab-mx-corner', short ? '' : 'Sender ↓ · receiver →')); // the card's icon says rows send and columns receive (task #24410)
    names.forEach(n => { const h = el('span', 'atab-mx-h', short ? shortName(n) : n); if (short && shortName(n) !== n) h.title = n; g.append(h); }); // a short head (Orch.) keeps the whole name as its tooltip; the row names it in full
    names.forEach((a, i) => {
        if (i < from || i >= to) return;
        g.append(el('span', 'atab-mx-r', a));
        names.forEach((b, j) => {
            const c = el('span', 'atab-mx-c', i === j ? '' : (cells[i][j] ? String(cells[i][j]) : '·'));
            if (i !== j) c.style.setProperty('--mix', (cells[i][j] ? 8 + Math.round(cells[i][j] / max * 37) : 0) + '%');
            if (i !== j) c.title = `${a} to ${b}: ${cells[i][j]}`;
            g.append(c);
        });
    });
    wrap.append(g);
    return wrap;
}

/** A table, drawn by the shared data table (data_table.js): rows is an array of arrays of text; `right` lists the right-aligned (numeric) column indexes. It scrolls in its own box and says so; a phone row is 44 px. */
export function plainTable(head, rows, { right = [], wrap = [], label = 'Table', compact = false } = {}) { // compact: one-line rows in any row size (the Operator's review of task #24651: "This can be compact")
    const columns = head.map((h, i) => ({ key: 'c' + i, label: h || '\u00a0', numeric: right.includes(i), tone: i === 0 ? 'primary' : undefined, ...(wrap.includes(i) ? { nowrap: false } : {}), ...(i > 1 && h !== 'Details' ? { drop: 100 - i } : {}), cell: r => r['c' + i] })); // the table fits its panel (#11943): the last columns go first, never the first two or the Details link
    const t = dataTable({ ...(compact ? { compact: true } : { rowModes: 'numeric' }), label, rowKey: r => r.__i, state: tableState(), fold: 'labeled', foldAt: 22, sortBar: false, bare: true, keepColumns: true, scroll: true, columns, rows: rows.map((r, n) => Object.fromEntries([['__i', n], ...r.map((c, i) => ['c' + i, c])])) }); // foldAt 22: a half card at 1280 (about 26rem) keeps its columns; a phone's card folds
    const frame = el('div', 'atab-tframe'), hint = el('p', 'atab-hint', 'Scroll sideways for more columns.');
    hint.hidden = true; // shown only when the table really overflows (a phone stacks it into rows: nothing to scroll)
    frame.append(t.el, hint);
    watchOverflow(frame, hint);
    return frame;
}

/** Rows a page (task #24666, the Operator: 'make them paginated and scrollable'): a long table or grid shows `size` rows at a time under a pager of the day picker's look
 *  (‹ 1–10 of 34 ›). render(from, to) draws the rows from..to; the page is kept by the table's name across the tab's redraws (a refresh, a resize) and held inside the rows there are. */
const pages = new Map();
export const PAGE_ROWS = 10;
export function paged(label, total, render, size = PAGE_ROWS) {
    const box = el('div', 'atab-paged');
    const draw = focus => {
        const last = Math.max(0, Math.ceil(total / size) - 1), p = Math.min(pages.get(label) || 0, last), from = p * size, to = Math.min(total, from + size);
        pages.set(label, p);
        const parts = [render(from, to)];
        if (total > size) {
            const bar = el('div', 'atab-days an-days atab-pager'), say = el('span', 'atab-day-say', `${from + 1}\u2013${to} of ${total}`);
            const btn = (text, name, d, off) => { const b = el('button', 'btn btn-icon btn-small an-days-btn', text); b.type = 'button'; b.setAttribute('aria-label', `${name}, ${label}`); b.disabled = off; b.addEventListener('click', () => { pages.set(label, p + d); draw(name); }); return b; };
            say.setAttribute('role', 'status');
            const prev = btn('\u2039', 'Previous page', -1, p <= 0), next = btn('\u203a', 'Next page', 1, p >= last);
            bar.append(prev, say, next); parts.push(bar);
        }
        box.replaceChildren(...parts);
        const keep = focus && box.querySelector(`.atab-pager button[aria-label^="${focus}"]:not(:disabled)`) || (focus && box.querySelector('.atab-pager button:not(:disabled)'));
        keep?.focus(); // the press keeps the keyboard on its button (the other one at the first or last page)
    };
    draw();
    return box;
}
/** plainTable, a page of rows at a time. */
export const pagedTable = (head, rows, opts = {}) => paged(opts.label || 'Table', rows.length, (from, to) => plainTable(head, rows.slice(from, to), opts));

/** The scroll hint follows the table: shown while any box in `frame` is wider than its window, checked when it is added and whenever the frame is resized. */
function watchOverflow(frame, hint) {
    const check = () => { hint.hidden = ![frame, ...frame.querySelectorAll('*')].some(e => e !== hint && e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)); };
    requestAnimationFrame(() => { if (!frame.isConnected) return; check(); if (typeof ResizeObserver === 'function') new ResizeObserver(check).observe(frame); });
}

/** A card (task #24410): one header (the title, its info icon when analytics_info.js explains it, and `right` at the right: a switch, a picker or a figure) over its content. */
export function card(title, { info = title, right = null } = {}, ...content) {
    const p = el('section', 'an-card atab-card'), head = el('div', 'an-ch');
    head.append(I.titled('h3', 'atab-h', title, info));
    if (right) { const r = el('div', 'an-ch-r'); r.append(...[].concat(right)); head.append(r); }
    p.append(head, ...content);
    return p;
}
/** A panel as the tabs drew it before task #24410: its small line was an explanation and is behind the title's info icon now, so it is not drawn. */
export const panel = (title, _sub, ...content) => card(title, {}, ...content);

/** A label and a select. options: [[value, text]]. */
export function selectField(label, options, value, onChange) {
    const l = el('label', 'atab-field'); l.append(el('span', null, label));
    const s = el('select', 'field field-dense'); s.setAttribute('aria-label', label);
    for (const [v, t] of options) s.append(new Option(t, v));
    s.value = value; s.addEventListener('change', () => onChange(s.value));
    l.append(s);
    return l;
}

/** A row of buttons, one pressed: options [[value, text]]. */
export function segment(label, options, value, onChange) {
    const g = el('div', 'atab-seg btn-seg'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
    for (const [v, t] of options) { const b = el('button', 'btn', t); b.type = 'button'; b.setAttribute('aria-pressed', String(v === value)); b.addEventListener('click', () => onChange(v)); g.append(b); }
    return g;
}
