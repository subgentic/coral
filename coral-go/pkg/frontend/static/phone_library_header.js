/* Phone library headers (#26250). Keep the native actions as their owners;
 * phone controls resolve the current action after a poll redraws the list. */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
const [{ moreMenu }, { setCounts }] = await Promise.all([importOnce('./more_menu.js'), importOnce('./filter_menu.js')]);
await loadStyles('phone_library_header.css');
let queued = false, pendingFilterFocus = null;
const makeButton = (label, cls, run) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = cls;
    b.textContent = label; b.addEventListener('click', run); return b;
};
const addPlus = b => { const icon = document.createElement('span'); icon.textContent = '+ '; icon.setAttribute('aria-hidden','true'); b.prepend(icon); };
const hostOf = () => document.body.dataset.navTab === 'skills' ? document.querySelector('#skills-view .skills-page') : document.body.dataset.navTab === 'automations' ? document.querySelector('#group-table-view[data-group^="automations"]') : null;
const rowOf = () => hostOf()?.querySelector('.page-header');
const primaryOf = () => { const p = rowOf()?.querySelector('.team-tb-action'); return p?.matches('button') ? p : p?.querySelector('.btn-primary') || p?.querySelector('button'); };
const menu = (id, items, cls) => moreMenu(id, items, {wrapClass:cls, menuClass:'phone-library-menu', restoreFocus:true});
function sync() {
    const host = hostOf(), row = rowOf(), bar = document.getElementById('top-phone-bar');
    const on = innerWidth < 640 && !!row && !!host?.getClientRects().length;
    let actions = bar?.querySelector('.phone-library-actions');
    if (!on || !bar) {
        document.body.classList.remove('phone-library-active');
        const info = document.querySelector('.ainfo-modal');
        if (info && actions && info._focusOpener === actions.querySelector('#phone-library-more') && row?.querySelector('.ainfo-btn')) info._focusOpener = row.querySelector('.ainfo-btn');
        actions?.remove(); pendingFilterFocus = null; return;
    }
    document.body.classList.add('phone-library-active');
    const tab = document.body.dataset.navTab, key = `${tab}:${host.dataset.group || ''}`;
    if (actions?.dataset.page !== key) {
        actions?.remove(); actions = document.createElement('span'); actions.className = 'phone-library-actions'; actions.dataset.page = key;
        const selector = '.page-header-more-menu .menu-item, .docs-link-btn, .ainfo-btn';
        const items = [...row.querySelectorAll(selector)].map((b, i) => ({label:b.getAttribute('aria-label') || b.textContent || b.title, run:()=>{
            // The document click can close the menu before its async action runs.
            // Record the visible owner before proxying a hidden native action.
            document.getElementById('phone-library-more')?.focus({preventScroll:true});
            rowOf()?.querySelectorAll(selector)[i]?.click();
        }}));
        const filterToggle = row.querySelector('.list-bar-toggle');
        if (filterToggle) items.push({label:'Filters and sort',run:()=>rowOf()?.querySelector('.list-bar-toggle')?.click()});
        for (const b of row.querySelectorAll('.team-tb-action button:not(.btn-primary):not([role=menuitem])')) { if (b !== primaryOf()) items.push({label:b.getAttribute('aria-label') || b.textContent,run:()=>[...rowOf().querySelectorAll('.team-tb-action button')].find(e=>e.getAttribute('data-on-click')===b.getAttribute('data-on-click'))?.click()}); }
        const more = menu('phone-library-more',items,'phone-library-more');
        more.querySelector('button').textContent = '⋯'; more.querySelector('button').setAttribute('aria-label','More actions'); actions.append(more);
        const primary = primaryOf();
        if (primary) {
            const choices = row.querySelectorAll('.team-tb-action [role=menuitem]');
            if (choices.length) {
                const create = menu('phone-library-create',[...choices].map((b,i)=>({label:b.textContent,run:()=>rowOf()?.querySelectorAll('.team-tb-action [role=menuitem]')[i]?.click()})),'phone-library-create');
                create.querySelector('button').classList.add('btn-primary','phone-library-primary'); create.querySelector('button').textContent = 'New'; addPlus(create.querySelector('button')); actions.append(create);
            } else {
                const b = makeButton(tab === 'skills' ? 'Import' : 'New','btn btn-primary phone-library-primary',()=>primaryOf()?.click());
                if (tab === 'automations') addPlus(b);
                b.setAttribute('aria-label',primary.getAttribute('aria-label') || primary.textContent); actions.append(b);
            }
        }
        bar.append(actions);
    }
    // An About dialog opened on desktop can remain open across the breakpoint.
    // Its original icon is now hidden; More is its visible return target.
    const info = document.querySelector('.ainfo-modal');
    if (info?._focusOpener?.getAttribute('aria-label') === 'About Skills') info._focusOpener = actions.querySelector('#phone-library-more');
    let chips = host.querySelector('.phone-library-controls');
    const filterControl = row.querySelector('.team-tb-filter, .skills-show'), sortSelect = host.querySelector('.dt-sortbar-select');
    // A read-only page can own its filter row without native library controls.
    if (!filterControl && !sortSelect) { chips?.remove(); return; }
    if (!chips) { chips = document.createElement('div'); chips.className = 'phone-library-controls'; row.after(chips); }
    const nativeChoices = [...(filterControl?.querySelectorAll('[role=menuitemcheckbox]') || [])];
    const filterShape = JSON.stringify([filterControl?.dataset.value, nativeChoices.map(b => [b.dataset.filter, b.querySelector('.more-item-label')?.textContent || b.textContent, b.getAttribute('aria-checked')])]);
    // Polls and search redraw native controls. Keep an open phone menu when its choices
    // are unchanged; sort disappearing after an empty search must not replace Filter.
    if (chips._filterShape !== filterShape) {
        chips._filterShape = filterShape; chips._counts = null;
        chips.querySelector('.phone-library-filter')?.remove();
        if (filterControl) {
            const choices = nativeChoices.map(b => ({label:b.querySelector('.more-item-label')?.textContent || b.textContent,
                count:b.querySelector('.menu-item-count') ? Number(b.querySelector('.menu-item-count').textContent) : undefined,
                pressed:b.getAttribute('aria-checked') === 'true',run:()=>{const current=rowOf()?.querySelector('.team-tb-filter, .skills-show');pendingFilterFocus={control:current,button:document.getElementById('phone-library-filter')};[...current.querySelectorAll('[role=menuitemcheckbox]')].find(e=>e.dataset.filter===b.dataset.filter)?.click();}}));
            const m = menu('phone-library-filter',choices,'task-more filter-menu phone-library-filter');
            m.dataset.value = filterControl.dataset.value;
            m.querySelectorAll('[role=menuitemcheckbox]').forEach((b,i)=>{b.dataset.filter=nativeChoices[i].dataset.filter;});
            m.querySelector('button').textContent = `${filterControl.querySelector('b')?.textContent || 'All'} ▾`;
            m.querySelector('button').classList.add('filter-menu-btn');
            m.querySelector('button').setAttribute('aria-label',filterControl.querySelector('button').getAttribute('aria-label') || 'Show: All'); chips.prepend(m);
        }
    }
    const counts = Object.fromEntries(nativeChoices.filter(b=>b.querySelector('.menu-item-count')).map(b=>[b.dataset.filter,Number(b.querySelector('.menu-item-count').textContent)]));
    const countShape = JSON.stringify(counts);
    if (chips._counts !== countShape) { chips._counts = countShape; const filter = chips.querySelector('.phone-library-filter'); if (filter) setCounts(filter, counts); }
    if (pendingFilterFocus && pendingFilterFocus.control !== filterControl) {
        const active = document.activeElement;
        if (!active || active === document.body || active === pendingFilterFocus.button) chips.querySelector('#phone-library-filter')?.focus();
        pendingFilterFocus = null;
    }
    const sortShape = JSON.stringify(sortSelect ? [[...sortSelect.options].map(o=>[o.value,o.textContent]),sortSelect.value,host.querySelector('.dt-sortbar-dir')?.textContent] : null);
    if (chips._sortShape !== sortShape) {
        chips._sortShape = sortShape; chips.querySelector('.phone-library-sort')?.remove();
        if (sortSelect) {
            const options = [...sortSelect.options].map(o => ({label:o.textContent,run:()=>{const current=host.querySelector('.dt-sortbar-select');current.value=o.value;current.dispatchEvent(new Event('change',{bubbles:true}));}}));
            const dir = host.querySelector('.dt-sortbar-dir');
            if (dir) for (const direction of ['Ascending','Descending']) options.push({label:direction,run:()=>{host.querySelector('.dt-sortbar-select').dispatchEvent(new Event('change',{bubbles:true}));const next=host.querySelector('.dt-sortbar-dir');if(next && next.textContent!==direction)next.click();}});
            const m = menu('phone-library-sort',options,'phone-library-sort');
            m.querySelector('button').textContent = `Sort: ${sortSelect.selectedOptions[0]?.textContent || 'Name'} ${dir?.textContent === 'Descending' ? '↓' : '↑'} ▾`; chips.append(m);
        }
    }
}
function schedule() { if (!queued) { queued = true; requestAnimationFrame(() => {queued = false; sync();}); } }
new MutationObserver(schedule).observe(document.querySelector('main') || document.body,{childList:true,subtree:true});
new MutationObserver(schedule).observe(document.body,{attributes:true,attributeFilter:['data-nav-tab']});
window.addEventListener('resize',schedule);
schedule();
