/* The Knowledge tab's one switch row (task #25680): "Distil team knowledge", off by default (task #25602). Turning it on takes a cron line (the reminder editors' field, task #25612, with its plain-words preview and next run);
 * turning it off is one click. Once on, the row says when it runs next and links to the automation that does it. The server's PUT/GET /api/teams/detail/{team}/daily-knowledge are the person's alone, so a Hub
 * view draws no row. Lazy: team_knowledge_page.js imports it. Everything is built with the DOM and textContent. */
import { reasonOf } from './request_json.js';
import { importOnce } from './import_once.js';
import { teamFetch } from './server_base.js';
const { cronField } = await importOnce('./reminder_cron_field.js');
const { atWords, localZone } = await importOnce('./job_words.js');
const { el } = await importOnce('./team_table.js');

const DEFAULT_CRON = '30 3 * * *'; // 03:30 every day, a quiet hour; the person's line replaces it
const path = n => `/api/teams/detail/${encodeURIComponent(n)}/daily-knowledge`;

/** The row for `team`. `say(text)` reports a save or a failure on the tab's status line. Returns the node (it fills in once the switch is read). */
export function dailySwitchRow(team, say = () => {}) {
    const box = el('div', 'kn-daily'); box.hidden = true; // the page shows it when the toolbar's Daily distil button opens it
    let st = null, editing = false; // editing: the cron field is open (turning it on, or changing the time of one that is on); it is its own state, not the switch's
    const sw = el('input'); sw.type = 'checkbox'; sw.id = 'kn-daily-switch'; sw.setAttribute('role', 'switch'); sw.className = 'kn-daily-switch';
    const label = el('label', 'kn-daily-label', 'Distil team knowledge'); label.htmlFor = sw.id;
    const line = el('span', 'kn-daily-line sv-help'); line.id = 'kn-daily-line'; sw.setAttribute('aria-describedby', line.id);
    const head = el('div', 'kn-daily-head'); head.append(sw, label, line);
    const field = cronField({ value: DEFAULT_CRON, onRead: ok => { save.disabled = !ok; } });
    const save = el('button', 'btn btn-small btn-primary kn-daily-save', 'Turn on'); save.type = 'button';
    const link = el('a', 'kn-daily-link', 'Open automation'); link.hidden = true;
    const change = el('button', 'btn btn-small kn-daily-change', 'Change time'); change.type = 'button'; change.hidden = true;
    const edit = el('div', 'kn-daily-edit'); edit.append(field.box, save);
    const foot = el('div', 'kn-daily-foot'); foot.append(change, link);
    box.append(head, edit, foot);

    const draw = () => {
        const on = st?.enabled === true;
        sw.checked = on || editing;
        edit.hidden = !editing;
        if (editing) field.show(true);
        save.textContent = on ? 'Save' : 'Turn on';
        const why = st?.paused_reason || (!on && st?.job_off_reason) || '';
        line.textContent = on ? `On${st.next_run_at ? ` · next ${atWords(st.next_run_at)}` : ''}` : `Off. Nothing is distilled until you turn it on.${why ? ` ${why}` : ''}`;
        change.hidden = !on || editing;
        link.hidden = !st?.job_id; if (st?.job_id) link.href = `/automations/jobs/${encodeURIComponent(st.job_id)}`;
    };
    const put = async body => {
        sw.disabled = save.disabled = true;
        try {
            const r = await teamFetch(team, path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.error?.message || await reasonOf(j, `answer ${r.status}`));
            say(body.enabled ? 'Distilling is on.' : 'Distilling is off.'); editing = false;
        } catch (e) { say(`Could not save: ${e && e.message ? e.message : 'no answer'}`); } // a refused save keeps the field open
        sw.disabled = false; await read();
    };
    const read = async () => {
        try { const r = await teamFetch(team, path); if (r.ok) st = await r.json(); } catch { /* the row keeps what it had */ }
        if (!st) return;
        draw();
    };
    sw.addEventListener('change', () => {
        if (!sw.checked) { if (st?.enabled) return put({ enabled: false }); editing = false; return draw(); }
        editing = true; draw(); field.input.focus();
    });
    change.addEventListener('click', () => { editing = true; if (st?.cron_expr) field.input.value = st.cron_expr; draw(); field.input.focus(); });
    save.addEventListener('click', () => { const cron = field.read(); if (cron) put({ enabled: true, cron_expr: cron, timezone: localZone() }); });
    read();
    return box;
}
