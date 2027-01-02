// #30737: Unit tests for desktop narrow composer Options collapse (composer_compact.js).
import assert from 'node:assert/strict';
import { installDom } from './helpers/jsdom_env.mjs';

const dom = installDom();
const { window } = dom;
const { document } = window;

const pane = document.getElementById('command-pane');
const toolbar = document.getElementById('command-toolbar');
const bar = document.getElementById('model-chip-bar');
const opt = document.getElementById('options-chip');
const modelWrap = document.getElementById('model-chip-wrap');
const modelChip = document.getElementById('model-chip');
const modelText = document.getElementById('model-chip-text');
const thinkingWrap = document.getElementById('thinking-chip-wrap');
const thinkingChip = document.getElementById('thinking-chip');
const thinkingText = document.getElementById('thinking-chip-text');

pane.classList.add('chat-mode');
bar.hidden = false;
thinkingWrap.hidden = false;
modelText.textContent = 'Antigravity · Gemini Neon (Medium)';
modelChip.setAttribute('aria-label', 'Model: Antigravity · Gemini Neon (Medium)');
thinkingText.textContent = 'Default';
thinkingChip.classList.add('chip-keyed');
thinkingChip.setAttribute('aria-label', 'Thinking: Default');

const modes = document.createElement('div');
modes.className = 'toolbar-group toolbar-group-modes';
modes.style.display = 'none';
toolbar.prepend(modes);
const spacer = document.createElement('div');
spacer.className = 'toolbar-spacer';
const nav = document.createElement('div');
nav.className = 'toolbar-group toolbar-group-nav';
toolbar.append(spacer, nav);

globalThis.getComputedStyle = el => {
    if (el === toolbar) return { paddingLeft: '12px', paddingRight: '12px', columnGap: '8px', gap: '8px', display: 'flex' };
    if (el === bar) return { columnGap: '6px', gap: '6px', marginLeft: '6px', marginRight: '0px', display: 'flex' };
    if (el === modes) return { display: modes.style.display || 'none', marginLeft: '0px', marginRight: '0px' };
    return { display: 'flex', marginLeft: '0px', marginRight: '0px', fontSize: '14px' };
};

let phoneMatches = false;
window.matchMedia = () => ({ matches: phoneMatches });

const roInstances = [];
globalThis.ResizeObserver = window.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.targets = new Set(); roInstances.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
    fire() { this.cb(); }
};
globalThis.MutationObserver = window.MutationObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() {}
    disconnect() {}
};

const { needsCompact, syncComposerCompact } = await import('../../coral-go/pkg/frontend/static/composer_compact.js');

// 1. Pure needsCompact decision with hysteresis
assert.equal(needsCompact({ avail: 500, need: 500, compact: false }), false, 'exact fit stays expanded');
assert.equal(needsCompact({ avail: 499, need: 500, compact: false }), true, '1px short collapses');
assert.equal(needsCompact({ avail: 505, need: 500, compact: true }), true, 'within 8px hysteresis stays compact');
assert.equal(needsCompact({ avail: 508, need: 500, compact: true }), false, 'at +8px hysteresis expands back');
assert.equal(needsCompact({ avail: 0, need: 500, compact: true }), false, 'zero width never forces compact');

// Layout geometry stubs
let toolbarW = 700;
let modelW = 260;
let modelOverflow = 0;
let thinkingW = 130;
let navW = 140;

Object.defineProperty(toolbar, 'clientWidth', { get: () => toolbarW, configurable: true });
modelWrap.getBoundingClientRect = () => ({ width: bar.classList.contains('composer-compact') ? 0 : modelW });
Object.defineProperty(modelText, 'clientWidth', { get: () => 200, configurable: true });
Object.defineProperty(modelText, 'scrollWidth', { get: () => 200 + modelOverflow, configurable: true });
thinkingWrap.getBoundingClientRect = () => ({ width: bar.classList.contains('composer-compact') || thinkingWrap.hidden ? 0 : thinkingW });
nav.getBoundingClientRect = () => ({ width: navW });

let closedCount = 0;
const closeOptions = () => { closedCount++; };

// 2. Wide toolbar fits: stays expanded, creates single ResizeObserver
syncComposerCompact(bar, closeOptions);
assert.equal(bar.classList.contains('composer-compact'), false, 'wide desktop keeps full chips');
assert.equal(roInstances.length, 1, 'attaches one ResizeObserver');
assert.equal(opt.title, '', 'Options title cleared when expanded');

// 3. Narrow split-pane toolbar: collapses to .composer-compact & populates hover title + state
toolbarW = 480; // avail = 456, need = (260 + 130 + 6) + 6 + 140 + 16 = 558
modelChip.dataset.state = 'pending';
roInstances[0].fire();
assert.equal(bar.classList.contains('composer-compact'), true, 'narrow desktop pane collapses chips to Options');
assert.equal(opt.title, 'Model: Antigravity · Gemini Neon (Medium) · Thinking: Default', 'Options chip exposes full summary on hover');
assert.equal(opt.dataset.state, 'pending', 'Options chip mirrors pending state');

// 4. Widening past need + hysteresis expands back and closes any open Options menu
toolbarW = 600; // avail = 576 >= 558 + 8
roInstances[0].fire();
assert.equal(bar.classList.contains('composer-compact'), false, 'widening past need + hysteresis expands back');
assert.equal(closedCount, 1, 'expanding back invokes closeOptions callback');
assert.equal(opt.dataset.state, '', 'Options chip clears mirrored state on expand');

// 5. Truncated chip text still counts its full untruncated width (scrollWidth > clientWidth)
toolbarW = 590; // avail = 566, need without overflow = 558 (fits), with 40px truncation = 598 (does not fit)
modelOverflow = 40;
syncComposerCompact(bar, closeOptions);
assert.equal(bar.classList.contains('composer-compact'), true, 'ellipsis-truncated chip triggers compact collapse');
modelOverflow = 0;

// 6. Switching to a shorter model while compact re-measures and expands back automatically
modelText.textContent = 'Sonnet';
modelChip.setAttribute('aria-label', 'Model: Sonnet');
modelW = 90;
toolbarW = 450; // avail = 426, new need = (90 + 130 + 6) + 6 + 140 + 16 = 388 -> 426 >= 396
syncComposerCompact(bar, closeOptions);
assert.equal(bar.classList.contains('composer-compact'), false, 'shorter model name re-measures and expands back');
assert.equal(closedCount, 2, 'closeOptions called on content-driven expand-back');

// 7. Phone media query skips desktop .composer-compact so phone CSS stays untouched
modelW = 260;
toolbarW = 420;
modelText.textContent = 'Antigravity · Gemini Neon (Medium)';
modelChip.setAttribute('aria-label', 'Model: Antigravity · Gemini Neon (Medium)');
syncComposerCompact(bar, closeOptions);
assert.equal(bar.classList.contains('composer-compact'), true, 'collapsed before switching to phone media query');
phoneMatches = true;
roInstances[0].fire();
assert.equal(bar.classList.contains('composer-compact'), false, 'phone layout clears desktop .composer-compact class');
phoneMatches = false;

// 8. Terminal mode (without .chat-mode) never sets .composer-compact
pane.classList.remove('chat-mode');
syncComposerCompact(bar, closeOptions);
assert.equal(bar.classList.contains('composer-compact'), false, 'terminal mode does not collapse');
assert.equal(roInstances.length, 1, 'repeated syncComposerCompact stays idempotent (still 1 ResizeObserver)');

console.log('PASS composer_compact.test.mjs');
