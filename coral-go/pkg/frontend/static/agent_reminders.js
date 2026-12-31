// The Operator's reminders for one agent, on its page (#19350; an agent on no team has them in its Info tab, #19531: no team, so no board and no member name, the request names its session): the ones it has, each with Cancel, and an editor that adds a one-time reminder or a
// repeating one (every day, Monday to Friday, or every few minutes), built on Chief's checks screen: the same cards, schedule words, editor and buttons (#19528, the Operator). It uses the person's /api/reminders routes, which the Hub does not serve:
// then the section is not drawn. A reminder wakes the agent and stays open until it marks it done.
import { serverUrl, splitKey, isCloud } from './server_base.js';
import { markHidden } from './visible_marks.js';
import { el } from './dom_el.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
const { scheduleWords, INTERVALS } = await importOnce('./chief_checks_model.js');
const { cronField, CRON_KIND } = await importOnce('./reminder_cron_field.js'); // Custom (cron), as the team's Remind dialog has it (task #25612)
const { zoneField } = await importOnce('./reminder_zone_field.js'); // Time zone, as the CLI's --tz (task #30182)
await Promise.all([loadStyles('agent_reminders.css'), loadStyles('chief-checks.css')]); // not at start (page_weight)

export const KINDS = [['once', 'Once'], ['every', 'Repeat'], ['daily', 'Daily'], ['weekdays', 'Weekdays'], ['weekly', 'Weekly'], CRON_KIND]; // New agent's Reminders tab (launch_reminders.js) offers the same
export const DAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];

/** A reminder in Chief's words: "Every 15 minutes", "Daily at 09:00 · UTC", "Weekdays at 09:00 · UTC", "Once, 2026-11-18 09:00 · UTC". */
export function whenWords(r) {
    if (r.schedule_kind === 'once') return `Once, ${String(r.at || '').replace('T', ' ')}${r.timezone ? ` · ${r.timezone}` : ''}`;
    return scheduleWords(r);
}

export function reminderText(r) {
    const instruction = r.instruction || r.name || '';
    const named = !!r.name && !instruction.replace(/\s+/g, ' ').trim().startsWith(r.name);
    return { heading: named ? r.name : instruction, body: named ? instruction : '', named };
}

const button = (text, fn, cls = 'btn') => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };

/** Mounts the section on host for the agent (its team key, session id and the name the board knows it by). Resolves when the first read is done. */
export async function mountAgentReminders(host, team, agent, slots = null) { // slots: the Info tab's section head ({count, action, labelledBy}): the count and a small + Add go there, and the module draws no heading of its own (task #23924)
    if (isCloud()) return; // reminders are the person's own, on the computer: the Hub does not serve them (#19630)
    const { server, name: board } = splitKey(team);
    const list = serverUrl('/api/reminders', server);
    const read = async () => {
        const r = await fetch(list).catch(() => null);
        if (!r || !r.ok) return null;
        return ((await r.json()).reminders || []).filter(x => x.target_session === agent.session_id && x.target_board === board);
    };
    let rows = await read();
    if (!rows) return null; // not served here (the Hub), or the read failed: no section
    const who = markHidden(agent.display_name || agent.name || 'This agent', { strict: true });
    const section = el('section', 'agent-rem');
    const title = el('h3', '', 'Reminders'); title.id = `agent-rem-title-${String(agent.session_id).replace(/[^A-Za-z0-9_-]/g, '-')}`;
    section.setAttribute('aria-labelledby', slots ? slots.labelledBy : title.id);
    const say = el('p', 'chief-check-hint agent-rem-say'); say.setAttribute('role', 'status'); say.setAttribute('aria-live', 'polite');
    const tools = el('div', 'chief-check-actions');
    const cards = el('div', 'agent-rem-list');
    const add = slots ? button('+ Add', () => editor(), 'info-act agent-rem-new') : button('New reminder', () => editor(), 'btn btn-primary agent-rem-new');
    if (slots) { slots.action.replaceChildren(add); add.setAttribute('aria-label', 'Add a reminder'); } else tools.append(add);
    function draw() {
        cards.replaceChildren();
        document.dispatchEvent(new CustomEvent('coral:reminders-changed', { detail: { session: agent.session_id, team: team || '', count: rows.filter(r => !r.paused && r.state !== 'off' && !(r.state === 'done' && r.schedule_kind === 'once')).length } }));
        if (slots) slots.count.textContent = String(rows.length);
        if (!rows.length) cards.append(el('p', 'chief-check-hint', slots ? 'None. A reminder sends this agent a message at a time you choose.' : 'No reminders yet. Add one to start.'));
        for (const r of rows) {
            const card = el('section', 'chief-check-card');
            const words = reminderText(r);
            card.append(el('h4', '', words.heading));
            if (words.body) card.append(el('p', 'agent-rem-instruction', words.body));
            const when = el('p', 'chief-check-hint', `${whenWords(r)}${r.paused ? ' · Off' : ''} · ${who}`);
            if (r.schedule_kind === 'cron') when.title = `Cron line: ${r.at}`; // the line behind the words (#21330)
            card.append(when);
            const off = r.paused || r.state === 'off' || (r.state === 'done' && r.schedule_kind === 'once');
            const fired = r.state === 'open' && r.delivery === 'delivered';
            const due = r.state === 'open' && !fired;
            const status = el('p', `${r.delivery === 'failed' && !off ? 'chief-check-error' : 'chief-check-hint'} agent-rem-status`);
            status.append(el('span', `chip agent-rem-chip${!off && (fired || due) ? ' agent-rem-chip-due' : ''}`, off ? 'Off' : fired ? 'Fired' : due ? 'Due' : 'Waiting'));
            const next = Date.parse(r.next_at || '');
            const waiting = Number.isFinite(next) ? `Next: ${new Date(next).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Waiting for its scheduled time.';
            status.append(document.createTextNode(off ? 'This reminder is off.' : fired ? `Waiting for ${who} to mark it done.` : due ? (r.delivery === 'failed' ? 'Delivery failed; waiting to retry.' : 'Waiting to reach the agent.') : waiting));
            card.append(status);
            const acts = el('div', 'chief-check-actions');
            const remove = button('Delete', async () => {
                if (remove.dataset.confirm !== 'yes') { remove.dataset.confirm = 'yes'; remove.textContent = 'Confirm delete'; return; }
                remove.disabled = true;
                const x = await fetch(`${list}/${encodeURIComponent(r.id)}`, { method: 'DELETE' }).catch(() => null);
                if (!x || !x.ok) { remove.disabled = false; say.textContent = 'Could not delete that reminder.'; say.className = 'chief-check-error agent-rem-say'; return; }
                rows = (await read()) || rows; draw(); say.className = 'chief-check-hint agent-rem-say'; say.textContent = 'Reminder deleted.';
            });
            remove.setAttribute('aria-label', `Delete the reminder ${r.name}`);
            acts.append(button('Edit', () => editor(r)), remove); card.append(acts); cards.append(card);
        }
    }
    /** Chief's check editor, for a reminder: the same dialog, fields, unsaved-changes guard and buttons. */
    function editor(current = null) {
        const dialog = el('dialog', 'modal-content dlg-form chief-check-editor');
        dialog.setAttribute('aria-labelledby', 'agent-rem-editor-title');
        const heading = el('h2', '', current ? 'Edit reminder' : 'New reminder'); heading.id = 'agent-rem-editor-title';
        const form = el('form', 'chief-check-form');
        let dirty = false, busy = false;
        const field = (label, input) => { const wrap = el('label', 'chief-check-field', label); wrap.append(input); form.append(wrap); return input; };
        const text = el('textarea'); text.rows = 4; text.maxLength = 1000; text.required = true; field('Instruction', text);
        const kind = el('select'); for (const [v, t] of KINDS) kind.append(Object.assign(el('option', '', t), { value: v })); field('Schedule', kind);
        const every = el('select'); for (const [v, t] of INTERVALS) every.append(Object.assign(el('option', '', t), { value: String(v) })); field('Repeat every', every);
        const day = el('select'); for (const [v, t] of DAYS) day.append(Object.assign(el('option', '', t), { value: v })); field('Day', day);
        const when = el('input'); field('Time', when);
        let save = null, cronOk = true, zoneOk = true; const gate = () => { if (save) save.disabled = !cronOk || !zoneOk; }; const cron = cronField({ onRead: ok => { cronOk = ok; gate(); } }); form.append(cron.box); // a line that will not do keeps Save off
        form.append(el('p', 'chief-check-hint', `The reminder wakes ${who} and stays open until it marks it done.`));
        const zone = zoneField({ value: current?.timezone, onRead: (ok, tz) => { zoneOk = ok || zone.box.hidden; cron.zone(tz); gate(); } }); form.append(zone.box); // a name the browser does not know keeps Save off
        const wake = el('input'); wake.type = 'checkbox'; wake.checked = current ? current.wake_if_asleep !== false : true; field('Wake the agent if asleep', wake);
        const error = el('p', 'chief-check-error'); error.setAttribute('role', 'alert'); error.hidden = true;
        const footer = el('div', 'chief-check-actions');
        const cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button';
        const discard = el('button', 'btn', 'Discard changes'); discard.type = 'button'; discard.hidden = true;
        save = el('button', 'btn btn-primary', 'Save reminder'); save.type = 'submit';
        footer.append(error, cancel, discard, save); form.append(footer); dialog.append(heading, form);
        const sync = () => { const k = kind.value; every.parentElement.hidden = k !== 'every'; day.parentElement.hidden = k !== 'weekly'; when.parentElement.hidden = k === 'every' || k === 'cron'; when.type = k === 'once' ? 'datetime-local' : 'time'; when.parentElement.firstChild.textContent = k === 'once' ? 'Date and time' : 'Time'; when.value = ''; cron.show(k === 'cron'); zone.box.hidden = k === 'every'; zone.read(); };
        kind.addEventListener('change', () => { sync(); if (kind.value === 'cron') cron.input.focus(); }); sync();
        if (current) {
            text.value = current.instruction || current.name || '';
            kind.value = current.schedule_kind === 'interval' ? 'every' : current.schedule_kind; sync();
            every.value = String(current.every_minutes);
            const at = current.at || '';
            if (current.schedule_kind === 'weekly') { day.value = at.split(' ')[0]; when.value = at.split(' ')[1] || ''; }
            else if (current.schedule_kind === 'cron') { cron.input.value = at; cron.read(); }
            else when.value = at;
        }
        const closing = () => {
            if (busy) return;
            if (dirty) { error.hidden = false; error.textContent = 'You have unsaved changes. Keep editing or discard them.'; discard.hidden = false; discard.focus(); }
            else dialog.close();
        };
        cancel.addEventListener('click', closing); discard.addEventListener('click', () => { if (!busy) dialog.close(); });
        dialog.addEventListener('cancel', e => { e.preventDefault(); closing(); });
        dialog.addEventListener('click', e => { if (e.target === dialog) closing(); });
        dialog.addEventListener('close', () => { dialog.remove(); add.focus(); });
        form.addEventListener('input', () => { dirty = true; }); form.addEventListener('change', () => { dirty = true; });
        form.addEventListener('submit', async ev => {
            ev.preventDefault(); if (busy || !form.reportValidity()) return;
            const body = { text: text.value.trim(), ...(current ? {} : board ? { board, to: agent.subscriber_id || agent.name } : { session_id: agent.session_id }), timezone: zone.value(), no_wake: !wake.checked, ...(current && reminderText(current).named ? { name: current.name } : {}) };
            if (!body.text) { error.hidden = false; error.textContent = 'Say what to remind it of.'; return; }
            if (kind.value === 'every') { body.kind = 'every'; body.every_minutes = Number(every.value); if (!current) body.timezone = 'UTC'; }
            else if (kind.value === 'cron') { const line = cron.read(); if (!line) { cron.input.focus(); return; } body.kind = 'cron'; body.at = line; } // the line as the server keeps it, in this computer's zone
            else { if (!when.value) { error.hidden = false; error.textContent = 'Choose when.'; return; } body.kind = kind.value; body.at = (kind.value === 'weekly' ? `${day.value} ` : '') + when.value.slice(0, 16); }
            busy = true; save.disabled = cancel.disabled = discard.disabled = true; error.hidden = true; form.setAttribute('aria-busy', 'true');
            try {
                const r = await fetch(current ? `${list}/${encodeURIComponent(current.id)}` : list, { method: current ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
                if (!r || !r.ok) {
                    const why = r ? (await r.json().catch(() => ({}))).error : '';
                    error.hidden = false; error.textContent = why ? `Could not ${current ? 'save' : 'add'} it: ${why}` : `Could not ${current ? 'save' : 'add'} the reminder. Try again.`;
                    return;
                }
                rows = (await read()) || rows; draw(); say.className = 'chief-check-hint agent-rem-say'; say.textContent = current ? 'Reminder saved.' : 'Reminder added.'; dirty = false; dialog.close();
            } finally { busy = false; save.disabled = cancel.disabled = discard.disabled = false; form.removeAttribute('aria-busy'); if (kind.value === 'cron') cron.read(); }
        });
        document.body.append(dialog); dialog.showModal(); text.focus();
        return dialog;
    }
    draw();
    section.append(...(slots ? [say, cards] : [title, el('p', 'chief-check-hint', `What ${who} is reminded of, and when.`), tools, say, cards]));
    host.append(section);
    return section;
}
