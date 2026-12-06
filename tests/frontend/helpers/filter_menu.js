'use strict';
// The one filter control of the list pages (task #24554): an outline "Name: value" button that opens a menu of the choices, each a menuitemcheckbox with its data-filter key and its count.
// It took the place of the pill strips (.team-tb-pills .goals-chip, .gc-states, .group-chip) and of the native selects (.team-tb-select, .tasks-sort-select, the Skills Show select).
// scope: a CSS selector the menu is inside ('' = the first one on the page that is shown). In page JS, so a suite can use them inside its own ev(...) strings too.
const FM = scope => `[...document.querySelectorAll(${JSON.stringify((scope ? scope + ' ' : '') + '.filter-menu')})].find(w => w.getClientRects().length) || document.querySelector(${JSON.stringify((scope ? scope + ' ' : '') + '.filter-menu')})`;
// { value, label, choices: [{ key, label, count, on }] } of the menu, or null when there is none.
const filterStateJs = (scope = '') => `(() => { const w = ${FM(scope)}; if (!w) return null; const b = w.querySelector('.filter-menu-btn');
    return { value: w.dataset.value, label: b.getAttribute('aria-label'), text: b.textContent.replace('expand_more', '').trim(), shown: w.getClientRects().length > 0,
        choices: [...w.querySelectorAll('[role=menuitemcheckbox]')].map(i => ({ key: i.dataset.filter, label: i.querySelector('.more-item-label')?.textContent ?? i.textContent, count: i.querySelector('.menu-item-count') ? Number(i.querySelector('.menu-item-count').textContent) : null, on: i.getAttribute('aria-checked') === 'true' })) }; })()`;
// Pick a choice by key (or by its label when no key matches), as a person does: open the menu, then click the item. Returns false when the menu or the choice is missing.
const pickFilterJs = (key, scope = '') => `(async () => { const w = ${FM(scope)}; if (!w) return false; const b = w.querySelector('.filter-menu-btn');
    if (b.getAttribute('aria-expanded') !== 'true') b.click();
    for (let i = 0; i < 40 && w.querySelector('[role=menu]').hidden; i++) await new Promise(r => setTimeout(r, 25));
    const items = [...w.querySelectorAll('[role=menuitemcheckbox]')], k = ${JSON.stringify(String(key))};
    const it = items.find(i => i.dataset.filter === k) || items.find(i => (i.querySelector('.more-item-label')?.textContent ?? i.textContent).trim() === k); if (!it) return false; it.click(); return true; })()`;
async function pickFilter(ev, key, scope = '') { const ok = await ev(pickFilterJs(key, scope)); if (!ok) throw Error(`no filter choice ${key} in ${scope || 'the page'}`); return ok; }
const filterState = (ev, scope = '') => ev(filterStateJs(scope));
module.exports = { filterStateJs, pickFilterJs, pickFilter, filterState };
