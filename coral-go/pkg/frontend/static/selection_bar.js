// The selection bar a table shows over its rows while some are selected: the count, the actions (confirm, a choice, a reason an action is off, a More menu on a phone), Keep and Clear.
// Moved out of data_table.js unchanged (task #22444), so the Tasks list of the team page, which is rows and not a table, draws the same bar. The table's state `st` holds what the bar needs to survive a redraw
// (selected, rowCache, confirming, choices); `sel` is the table's `selectable` config; clear() empties the selection.
import { importOnce } from './import_once.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };

export function selectionBar({ bar, live, sel, st, clear }) {
    function draw() {
        const n = st.selected.size;
        bar.hidden = n === 0; bar.replaceChildren();
        live.textContent = n ? `${n} selected` : '';
        if (!n) { st.confirming = -1; st.choices = null; return; }
        const icons = !!sel.iconBar && st.confirming < 0; // a phone's bar is one line (#11707): Cancel (X), "N selected", icon buttons, and a More menu for the rest; the confirm step keeps words
        bar.classList.toggle('dt-bar-icons', !!sel.iconBar);
        if (icons) { const x = button('btn btn-quiet btn-icon ic-close dt-bar-cancel', '', () => clear()); x.setAttribute('aria-label', sel.clearLabel || 'Clear'); x.title = sel.clearLabel || 'Clear'; bar.append(x); }
        if (!(sel.iconBar && st.confirming >= 0)) bar.append(el('span', 'dt-bar-count', `${n} selected`));
        const actions = sel.actions || [];
        const chosen = () => [...st.selected].map(k => st.rowCache.get(k)).filter(Boolean);
        const press = (a, i) => async () => {
            if (a.choose) { st.choices = await a.choose.options(); st.confirming = i; draw(); bar.querySelector(a.danger ? '.dt-bar-keep' : '.dt-bar-choice')?.focus(); return; } // an action that needs a value (a person, a priority) asks for it here
            if (a.danger || a.askWhen?.(chosen().length, chosen())) { st.confirming = i; draw(); bar.querySelector('.dt-bar-keep')?.focus(); return; } // askWhen(n, rows): an action that asks only for some selections (Approve of several files), in the same Keep / confirm step, not red
            a.run(chosen(), new Set(st.selected));
        };
        const more = [], whys = []; // whys: why an action is off, in words (the button's title and one line in the bar, #15015)
        actions.forEach((a, i) => {
            if (st.confirming >= 0) return; // while one asks, the others wait
            if (a.hidden?.(chosen())) return; // an action that makes no sense for what is selected is not offered, not shown dimmed (#12401: Changes on a goal)
            if (icons && a.more) { more.push([a, i]); return; }
            const action = icons && a.icon ? button('btn btn-quiet btn-icon dt-bar-action dt-bar-icon', '', press(a, i)) : button(`btn btn-small dt-bar-action${a.danger ? ' dt-danger' : ''}`, a.label, press(a, i));
            if (icons && a.icon) { action.append(a.icon()); action.setAttribute('aria-label', a.label); action.title = a.label; }
            action.disabled = !!a.disabled?.(chosen()); bar.append(action);
            const why = action.disabled ? a.why?.(chosen()) : ''; if (why) { action.title = `${a.label} is off: ${why}`; whys.push(`${a.label} is off: ${why}`); }
        });
        if (whys.length) { const line = el('span', 'dt-bar-count dt-bar-why', whys.join(' ')); line.setAttribute('role', 'status'); bar.append(line); } // the reason is text on the bar too, not only a tip (a touch screen has none)
        if (more.length) { // the rest of the actions behind one three-dot button (menu_button.js: arrow keys, Escape, a tap elsewhere closes)
            const id = `dt-bar-more-${n}`, wrap = el('span', 'dt-bar-more'), toggle = button('btn btn-quiet btn-icon ic-more dt-bar-more-toggle', '', async e => { e.stopPropagation(); const m = await importOnce('./menu_button.js'), live = toggle.isConnected ? toggle : bar.querySelector('.dt-bar-more-toggle'); if (live) m.toggleMenu(live); }); // the module loads on the first tap: a refresh that redrew the bar meanwhile replaced this button, so the menu opens on the one now in the bar (v2.0.24: More did nothing after two swipes)
            toggle.id = id; toggle.setAttribute('aria-haspopup', 'menu'); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', `${id}-menu`); toggle.setAttribute('aria-label', 'More actions'); toggle.title = 'More actions';
            const menu = el('div', 'menu dt-mail-menu'); menu.id = `${id}-menu`; menu.hidden = true; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'More actions');
            for (const [a, i] of more) { const it = button('menu-item', a.label, async e => { e.stopPropagation(); (await importOnce('./menu_button.js')).closeMenus({ restoreFocus: true }); press(a, i)(); }); it.setAttribute('role', 'menuitem'); it.disabled = !!a.disabled?.(chosen()); menu.append(it); }
            wrap.append(toggle, menu); bar.append(wrap);
            importOnce('./menu_button.js').catch(() => {}); // loaded as the bar appears, so the first tap on the three dots never waits on it (a failed load is tried again by the tap)
        }
        if (st.confirming >= 0) {
            const a = actions[st.confirming];
            if (a.choose) {
                const pick = el('select', 'dt-bar-choice'); pick.setAttribute('aria-label', a.choose.label);
                for (const o of st.choices || []) { const op = el('option', null, o.label); op.value = o.value; pick.append(op); }
                const text = a.choose.text ? el('input', 'dt-bar-text') : null;
                if (text) { text.type = 'text'; text.setAttribute('aria-label', a.choose.text.label); text.placeholder = a.choose.text.label; text.maxLength = a.choose.text.maxLength || 300; text.required = true; }
                const apply = button(`btn btn-small dt-bar-apply${a.danger ? ' dt-danger' : ''}`, a.danger ? a.label : 'Apply', () => { if (text && !text.value.trim()) { text.reportValidity(); return; } const v = pick.value; st.confirming = -1; st.choices = null; a.run(chosen(), new Set(st.selected), v, text?.value.trim()); });
                if (text) { apply.disabled = true; text.addEventListener('input', () => { apply.disabled = !text.value.trim(); }); }
                const ask = typeof a.confirm === 'function' ? a.confirm(n, chosen()) : a.confirm || `${a.label}:`;
                const step = el('div', 'dt-bar-step');
                step.append(el('span', 'dt-bar-confirm', ask), pick); if (text) step.append(text);
                step.append(button('btn btn-small dt-bar-keep', 'Keep', () => { st.confirming = -1; st.choices = null; draw(); }), apply);
                bar.append(step);
            } else {
                const ask = el('span', 'dt-bar-confirm', typeof a.confirm === 'function' ? a.confirm(n, chosen()) : (a.confirm || `${a.label}?`)); ask.setAttribute('role', 'alert');
                bar.append(ask, button('btn btn-small dt-bar-keep', 'Keep', () => { st.confirming = -1; draw(); }), button(`btn btn-small${a.danger ? ' dt-danger' : ''}`, a.label, () => { st.confirming = -1; a.run(chosen(), new Set(st.selected)); }));
            }
        }
        if (!sel.iconBar) bar.append(button('btn btn-small dt-bar-clear', sel.clearLabel || 'Clear', () => clear())); // the icon bar has its Cancel first
    }
    return draw;
}
