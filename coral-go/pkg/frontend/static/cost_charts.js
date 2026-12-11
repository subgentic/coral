import { escapeAttr } from './utils.js';
import { emptyState } from './dom_write.js';
import { formatCost } from './format.js';

// The page supplies current range text and total; chart state stays with its renderer.
export function createCostCharts({ series, _noData, costTotal }) {
// ── Cumulative Spend Chart ───────────────────────────────────

let _spendBuckets = [], _spendDrawnW = 0, _spendWatch = null, _spendEach = false; // _spendEach: the card shows each interval's spend, not the running total (task #24410)

/** The chart is drawn at the card's inside width, and again when that changes (the window, the sidebar): an svg drawn at a width measured once sat centred in a wider card, with an empty band beside it (#7712). */
function _watchSpendChart(container) {
    if (_spendWatch || typeof ResizeObserver !== 'function') return;
    _spendWatch = new ResizeObserver(() => { if (_spendBuckets.length >= 2 && _spendInnerWidth(container) !== _spendDrawnW) _renderSpendChart(_spendBuckets); });
    _spendWatch.observe(container);
}
function _spendInnerWidth(container) {
    const cs = getComputedStyle(container);
    return Math.max(0, Math.round(container.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0))); // 0 while the view is hidden (the padding alone is not a width)
}

function _renderSpendChart(buckets) {
    const container = document.getElementById('cost-spend-chart');
    if (!container) return;
    _spendBuckets = buckets;
    _watchSpendChart(container);

    if (buckets.length >= 2 && !buckets.some(b => (b.cumulative_cost || 0) > 0)) { emptyState(container, _noData('Nothing was spent in this range, so there is no line to draw.'), 'empty-state'); return; } // intervals but no spend: a flat line on an empty frame read as a broken chart (walk 51, #17152)
    if (buckets.length < 2) {
        const spent = costTotal() > 0 || (buckets[0]?.cumulative_cost || 0) > 0; // money was spent: it is all in one interval, so there is no line to draw, which is not "not enough data" (#10740)
        emptyState(container, spent ? 'All the spend so far is in one interval, so there is no line to draw yet. The total above is complete.' : _noData('Not enough data yet.'), 'empty-state'); // says what makes it appear (Beta Tester, #9955)
        return;
    }

    _spendDrawnW = _spendInnerWidth(container);
    const W = _spendDrawnW || 600; // hidden: a fallback, drawn again when the card has a width
    const H = 220;
    const PAD = { top: 12, right: 12, bottom: 28, left: 48 };
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;

    const n = buckets.length;
    const hourly = n > 1 && Date.parse(buckets[1].bucket) - Date.parse(buckets[0].bucket) <= 3600000, each = _spendEach; // the card's switch (task #24410): Running total, or what each hour (day) cost
    const val = b => (each ? Number(b.cost_usd) || 0 : b.cumulative_cost || 0);
    const ax = series.moneyAxis(v => formatCost(v, { zeroAsTwo: true }), Math.max(...buckets.map(val)) || 1, 4), maxCost = ax.max; // round steps, short labels ($36, $1.2K): a label never outgrows the margin
    const slot = document.getElementById('cost-spend-show');
    if (slot) slot.replaceChildren(series.showSwitch('Spend over time shows', [['cum', 'Running total'], ['int', hourly ? 'Each hour' : 'Each day']], each ? 'int' : 'cum', k => { _spendEach = k === 'int'; _renderSpendChart(_spendBuckets); }));

    // Build polyline for the running total, or each interval's spend
    const points = buckets.map((b, i) => {
        const x = PAD.left + (i / (n - 1)) * plotW;
        const y = PAD.top + plotH - (val(b) / maxCost) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    // Area fill
    const areaPoints = [
        `${PAD.left.toFixed(1)},${(PAD.top + plotH).toFixed(1)}`,
        ...points,
        `${(PAD.left + plotW).toFixed(1)},${(PAD.top + plotH).toFixed(1)}`
    ];

    // Y-axis labels: five lines, as Cost by team beside it has (task #24410)
    const levels = ax.vals.map((v, g) => ({ v, t: ax.labels[g], y: PAD.top + plotH - (plotH * g) / 4 }));

    // X-axis labels (first, middle, last): a multi-day chart must distinguish dates, not repeat the same time.
    const span = Date.parse(buckets[n - 1].bucket) - Date.parse(buckets[0].bucket), multiDay = span > 86400000;
    const daily = buckets.every(b => /T00:00:00(\.0+)?Z$/.test(String(b.bucket))); // day buckets are UTC days: their date is the UTC one (#9511); hourly buckets are instants, dated in the browser's zone
    const formatBucketLabel = (b) => {
        try {
            const d = new Date(b);
            if (!multiDay && !daily && span >= 82800000) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); // a whole day: the same clock time at both ends needs its date (walk 80 #18)
            return multiDay ? d.toLocaleDateString(undefined, daily ? { month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric' })
                : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        } catch { return ''; }
    };

    // The chart's text alternative: what it shows and where it ends (the tables below carry the detail) (#6432).
    const chartLabel = each ? `Spend ${hourly ? 'each hour' : 'each day'}: at most ${formatCost(Math.max(...buckets.map(val)), { zeroAsTwo: true })} in one of ${n} intervals` : `Cumulative spend: ${formatCost(buckets[buckets.length - 1].cumulative_cost || 0, { zeroAsTwo: true })} over ${n} intervals`;
    const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="spend-chart-svg" role="img" aria-label="${escapeAttr(chartLabel)}">
        <!-- Grid lines -->
        ${levels.map(l => `<line class="cost-chart-grid" x1="${PAD.left}" y1="${l.y.toFixed(1)}" x2="${PAD.left + plotW}" y2="${l.y.toFixed(1)}" />`).join('')}
        <!-- Area + Line -->
        <polygon class="spend-area" points="${areaPoints.join(' ')}" />
        <polyline class="spend-line" points="${points.join(' ')}" />
        <!-- Dot on last point -->
        <circle class="spend-dot" cx="${points[points.length - 1].split(',')[0]}" cy="${points[points.length - 1].split(',')[1]}" r="3" />
        <!-- Y labels -->
        ${levels.map(l => `<text class="spend-label" x="${PAD.left - 8}" y="${(l.y + 4).toFixed(1)}" text-anchor="end">${l.v ? escapeAttr(l.t) : '$0'}</text>`).join('')}
        <!-- X labels -->
        <text class="spend-label" x="${PAD.left}" y="${H - 4}" text-anchor="start">${formatBucketLabel(buckets[0].bucket)}</text>
        <text class="spend-label" x="${PAD.left + plotW / 2}" y="${H - 4}" text-anchor="middle">${formatBucketLabel(buckets[Math.floor(n / 2)].bucket)}</text>
        <text class="spend-label" x="${PAD.left + plotW}" y="${H - 4}" text-anchor="end">${formatBucketLabel(buckets[n - 1].bucket)}</text>
    </svg>`;

    container.innerHTML = svg;
}

// ── Sparklines in Summary Cards ──────────────────────────────

function _renderMiniSparkline(containerId, values, color) {
    const container = document.getElementById(containerId);
    if (!container || values.length < 2) {
        if (container) container.innerHTML = '';
        return;
    }

    const W = 96, H = 26;
    const max = Math.max(...values) || 1;
    const n = values.length;

    const points = values.map((v, i) => {
        const x = (i / (n - 1)) * W;
        const y = H - (v / max) * (H - 2) - 1;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    container.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
        <polyline fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" points="${points.join(' ')}" />
    </svg>`;
}

function _cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function _renderSparklines(buckets) {
    if (buckets.length < 2) return;
    // Total cost's line alone (task #24410, the approved mock): the other tiles are a label, a figure and its change; one colour (--viz-1), a tile line is one metric alone (#15841)
    _renderMiniSparkline('cost-spark-cost', buckets.map(b => b.cumulative_cost), _cssVar('--viz-1'));
}

// ── Burn Rate ────────────────────────────────────────────────

function _renderBurnRate(buckets, periodHours) {
    const el = document.getElementById('cost-burn-rate');
    if (!el || buckets.length === 0) return;
    const totalCost = buckets[buckets.length - 1].cumulative_cost || 0;
    if (totalCost === 0 || periodHours === 0) {
        el.textContent = '$0.00/hr';
        return;
    }
    const firstTime = new Date(buckets[0].bucket).getTime();
    const lastTime = new Date(buckets[buckets.length - 1].bucket).getTime();
    const rawHours = (lastTime - firstTime) / 3600000;
    if (rawHours < 1) { // retain main's short-data-span rule (walk 80 #17)
        el.textContent = formatCost(totalCost, { zeroAsTwo: true }) + ' so far';
        el.title = 'Less than an hour of data in this range, so there is no hourly rate yet';
        return;
    }
    const hours = Math.max(periodHours, 1); // the hours of the range chosen: five minutes of work in a day is a small rate, not the cost of the day read as one hour (#19191: $1.13/hr on a 24 h range)
    el.title = `${formatCost(totalCost, { zeroAsTwo: true })} over the ${hours === 1 ? 'hour' : `${hours} hours`} of this range`;
    el.textContent = totalCost === 0 ? '$0.00/hr' : formatCost(totalCost / hours, { zeroAsTwo: true }) + '/hr';
}

return { _renderSpendChart, _renderSparklines, _renderBurnRate };
}
