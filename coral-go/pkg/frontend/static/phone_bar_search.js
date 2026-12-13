/* The phone's mirrored search row, loaded only on a phone (#15859).
 * Input and Enter still go to the view's original search handler. */
import { isPhoneBar } from './phone_layout.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
const SEARCH_OF = { 'hub-inbox': 'inbox-search', history: 'history-search', automations: 'automations-search', tokens: 'analytics-search', docs: 'docs-search', skills: 'skills-search', queue: 'queue-search' };
/** The open Inbox page's own search box (Needs you, Tasks, Goals, Saved, Chats, Files: the page's toolbar draws it in #group-table-view): on a phone the pill is that field and the box is not drawn (#13591). */
const pageSearch = () => { const v = document.getElementById('group-table-view'); if (!v || !/^hub-inbox/.test(v.dataset.group || '') || v.style.display === 'none' || !v.getClientRects().length) return null; const q = [...v.querySelectorAll('.list-bar-search')].find(e => e.closest('.list-bar-search-wrap')); return q || null; };
const searchTarget = () => { const arg = document.querySelector('.top-nav-tab.active')?.dataset.arg || ''; if (arg === 'hub-inbox') { const q = pageSearch(); if (q) return q; } const id = SEARCH_OF[arg], e = id ? document.getElementById(id) : null; return e && !e.closest('[hidden]') ? e : null; }; // a search box the view hides (the page has its own) is not one the bar mirrors (#11859)
/** An Inbox view's count ("6 actions", "4 saved"; Needs you's bar says its own): on a phone the mock draws it as a pill right after the header's title, not in the toolbar (task #22711; every view, task #22925; not Teams, whose head has its own count, task #22530). The folder head keeps the words; this reads them. */
const countWords = () => { const v = document.getElementById('group-table-view'); if (!v || !isPhoneBar() || !v.getClientRects().length || !/^hub-inbox:(?!needs|chats-group$)/.test(v.dataset.group || '')) return ''; return (v.querySelector('.inbox-folder-head .session-group-count')?.textContent || '').trim(); };
function paintCountPill(bar) {
    const title = bar.querySelector(':scope > .phone-bar-title'), words = countWords();
    let pill = title?.querySelector(':scope > .phone-count-pill');
    if (!title || !words) { pill?.remove(); return; }
    if (!pill) { loadStyles('phone_count_pill.css'); pill = document.createElement('span'); pill.className = 'chip chip-count phone-count-pill'; title.append(pill); }
    if (pill.textContent !== words) pill.textContent = words;
}
/** An Inbox page (Needs you, Activity, Saved, Goals, Artifacts, Tasks, Chats) has no search row under its title (mock v4): a magnifier beside the profile icon opens the field in the title's place, and
 * Escape or leaving it closes it (its words stay, so the list stays filtered). The Teams list keeps its own Search button (teams_list.js). Task #22717. */
const folds = () => { const tab = document.querySelector('.top-nav-tab.active')?.dataset.arg; return innerWidth < 640 && ['automations', 'skills'].includes(tab) || tab === 'hub-inbox' && !document.querySelector('#group-table-view .tl-find'); };
function openFind(bar, on, refocus) {
    const find = bar.querySelector(':scope > .phone-bar-find'), input = bar.querySelector(':scope > .phone-bar-search');
    bar.toggleAttribute('data-search-open', on); find?.setAttribute('aria-expanded', String(on));
    if (on) input?.focus(); else if (refocus) find?.focus();
}
export function paintPhoneSearch(words) {
    if (['automations', 'skills'].includes(document.body.dataset.navTab)) importOnce('./phone_library_header.js').catch(e => console.warn('[coral] library header could not load', e));
    for (const bar of document.querySelectorAll('.phone-bar')) {
        if (bar.closest('#mobile-agent-list')) continue;
        paintCountPill(bar);
        const target = searchTarget();
        let input = bar.querySelector(':scope > .phone-bar-search');
        for (const w of document.querySelectorAll('.list-bar-search-wrap.phone-searched')) if (!target || target.closest('.list-bar-search-wrap') !== w) w.classList.remove('phone-searched'); // the page box the pill stands in for is not drawn
        if (target?.classList.contains('list-bar-search') && isPhoneBar()) target.closest('.list-bar-search-wrap').classList.add('phone-searched');
        if (!target) { input?.remove(); bar.querySelector(':scope > .phone-bar-find')?.remove(); bar.removeAttribute('data-find'); bar.removeAttribute('data-search-open'); continue; }
        if (!input) {
            input = document.createElement('input'); input.type = 'search'; input.className = 'field phone-bar-search'; input.autocomplete = 'off'; input.enterKeyHint = 'search';
            input.addEventListener('input', () => { const to = searchTarget(); if (to && to.value !== input.value) { to.value = input.value; to.dispatchEvent(new Event('input', { bubbles: true })); } });
            input.addEventListener('keydown', e => { if (e.key !== 'Enter') return; const to = searchTarget(); if (!to || !to.classList.contains('list-bar-search')) return; e.preventDefault(); to.value = input.value; to.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: e.repeat, bubbles: true, cancelable: true })); }); // a page whose search is a request to another computer sends it on Enter (the Hub's commitOnEnter)
            input.addEventListener('keydown', e => { if (e.key === 'Escape' && bar.hasAttribute('data-search-open')) { e.preventDefault(); e.stopPropagation(); openFind(bar, false, true); } });
            input.addEventListener('blur', () => { if (bar.hasAttribute('data-search-open')) openFind(bar, false); });
            input.addEventListener('input', () => bar.querySelector(':scope > .phone-bar-find')?.toggleAttribute('data-searching', !!input.value));
            bar.append(input);
        }
        let find = bar.querySelector(':scope > .phone-bar-find');
        if (folds() && !find) {
            find = document.createElement('button'); find.type = 'button'; find.className = 'btn btn-quiet btn-icon phone-bar-find'; find.innerHTML = '<span class="material-icons" aria-hidden="true">search</span>'; find.setAttribute('aria-expanded', 'false');
            find.addEventListener('mousedown', e => e.preventDefault()); // the field keeps the focus, so a second tap closes it instead of the blur closing it and the tap opening it again
            find.addEventListener('click', () => openFind(bar, !bar.hasAttribute('data-search-open'), true));
            bar.insertBefore(find, bar.querySelector(':scope > .phone-account-btn'));
        } else if (!folds() && find) { find.remove(); find = null; bar.removeAttribute('data-search-open'); }
        bar.toggleAttribute('data-find', !!find);
        const own = target.classList.contains('list-bar-search') ? (target.getAttribute('aria-label') || '').trim() : ''; // the page's own words: "Search needs you", "Search tasks"
        const label = own || `Search ${words}`; // what the field says; its name adds where it is, so it never shares one with the sidebar's own search (two controls, one name: the census, QA #11476)
        if (input.placeholder !== label) { input.placeholder = label; input.setAttribute('aria-label', `${label} from the top bar`); }
        if (find && find.getAttribute('aria-label') !== label) { find.setAttribute('aria-label', label); find.title = label; }
        if (input._for !== target.id) { const previous = input._for; input._for = target.id; input.value = target.value; if (document.activeElement !== input || [SEARCH_OF.automations, SEARCH_OF.skills].includes(previous) || [SEARCH_OF.automations, SEARCH_OF.skills].includes(target.id)) openFind(bar, false); } // another view's search: its own words, even while the field has the focus
        else if (document.activeElement !== input && input.value !== target.value) input.value = target.value; // the view's own search words, kept when the tab is left and come back to
        find?.toggleAttribute('data-searching', !!input.value); // a search is on while the field is shut: the magnifier says so
    }
}
