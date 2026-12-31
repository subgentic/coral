/* A reminder editor's Custom (cron) line (task #25612), the field the team's Remind dialog has (#21330, team_remind_dialog.js): one line of five fields in this computer's time zone, read back in words
 * with the next time it fires; a line the server would refuse is said in one line under it. Used by the agent's New reminder (agent_reminders.js) and New agent's Reminders tab (launch_reminders.js).
 * Its few rules are in the lazy sheet remind_cron.css, not the start CSS. */
import { el } from './dom_el.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('remind_cron.css');
const { checkCron, nextRun } = await importOnce('./reminder_cron.js'); // the server's rules (store.CronLine has the last word)
const { cronWords, atWords, localZone } = await importOnce('./job_words.js');
const { zoneWords } = await importOnce('./reminder_zone_field.js');

export const CRON_KIND = ['cron', 'Custom (cron)'];
let seq = 0;

/** The field. Returns { box, input, read(), show(on), zone(tz) (the hint names the zone the line is read in) }: read() says the line in words or why it will not do and returns the checked line ('' when there is none);
 *  onRead(ok) is told after each read whether the line will do (the editor turns its Save on or off). */
export function cronField({ value = '', onRead = () => {} } = {}) {
    const id = `rem-cron-${++seq}`;
    const box = el('div', 'remind-cron'); box.hidden = true;
    const label = el('label', 'chief-check-field', 'Cron line');
    const input = el('input', 'remind-cron-input'); input.id = id; input.type = 'text'; input.placeholder = '0 9 * * 1-5'; input.autocomplete = 'off'; input.spellcheck = false; input.maxLength = 100; input.value = value;
    input.setAttribute('aria-describedby', `${id}-words ${id}-error`);
    label.append(input);
    const words = el('div', 'reminder-hint remind-cron-words'); words.id = `${id}-words`; words.setAttribute('role', 'status');
    const error = el('div', 'field-error remind-cron-error'); error.id = `${id}-error`; error.hidden = true;
    const hint = el('div', 'reminder-hint'); let tzNow = ''; const zoneSays = tz => { tzNow = tz || ''; hint.textContent = `Minute hour day month weekday, in ${zoneWords(tz)}. At most every 5 minutes.`; }; zoneSays();
    box.append(label, hint, words, error);
    const read = () => {
        const text = input.value.trim(), c = text ? checkCron(text) : { ok: false, error: '' };
        words.textContent = ''; error.hidden = true; input.removeAttribute('aria-invalid');
        if (c.ok) { const next = !tzNow || tzNow === localZone() ? nextRun(c.line) : null; /* the next run is worked out in this computer's zone only: another zone's is the row's Next (task #30182) */ words.textContent = `${cronWords(c.line)}${next ? ` · next ${atWords(next.toISOString())}` : ''}`; }
        else if (text) { error.textContent = c.error; error.hidden = false; input.setAttribute('aria-invalid', 'true'); }
        onRead(c.ok);
        return c.ok ? c.line : '';
    };
    input.addEventListener('input', read);
    return { box, input, read, zone(tz) { zoneSays(tz); if (!box.hidden) read(); }, show(on) { box.hidden = !on; if (on) read(); else onRead(true); } };
}
