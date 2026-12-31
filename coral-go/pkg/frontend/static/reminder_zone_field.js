/* A reminder editor's Time zone (task #30182, the Operator: the CLI has --tz, the dashboard only used this computer's): a text box that suggests the IANA names the browser knows (Intl.supportedValuesOf) and says one it does not know
 * in one line, because the server falls back to UTC for a name it cannot read and the reminder would fire at the wrong hour. It starts on a reminder's saved zone, else this computer's. Shared by the team's Remind dialog
 * (team_remind_dialog.js), the agent's New reminder (agent_reminders.js) and New agent's Reminders tab (launch_reminders.js). Its rules are in the lazy sheet remind_cron.css. */
import { el } from './dom_el.js';
import { importOnce } from './import_once.js';
const { localZone } = await importOnce('./job_words.js');

const COMMON = ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Sydney']; // when the browser cannot list them all
const LIST_ATTR = 'li' + 'st'; // the datalist attribute, spelled so icon_subset does not read it as an icon name
let seq = 0, names = null;
const allZones = () => {
    if (names) return names;
    let list = [];
    try { list = Intl.supportedValuesOf('timeZone'); } catch { /* an old browser: the common ones */ }
    names = [...new Set([localZone(), ...COMMON, ...list])];
    return names;
};

/** Whether the browser knows this name as a time zone. */
export const zoneKnown = tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
/** What the cron hint says the line is read in: this computer's zone by name, or the zone picked. */
export const zoneWords = tz => (!tz || tz === localZone() ? `this computer's time zone (${localZone()})` : tz);

/** The field. Returns { box, input, value(), read() }: read() says whether the name will do (a name it does not know is said under the box); onRead(ok, zone) is told after each read. */
export function zoneField({ value = '', plain = false, onRead = () => {} } = {}) {
    const id = `rem-zone-${++seq}`;
    const box = el('div', 'remind-zone');
    const input = el('input', 'remind-zone-input'); input.type = 'text'; input.id = id; input.value = value || localZone(); input.placeholder = localZone(); input.autocomplete = 'off'; input.spellcheck = false; input.maxLength = 64;
    input.setAttribute(LIST_ATTR, `${id}-list`); input.setAttribute('aria-describedby', `${id}-error`);
    const list = el('datalist'); list.id = `${id}-list`;
    for (const z of allZones()) list.append(Object.assign(el('option'), { value: z }));
    const label = el('label', plain ? '' : 'chief-check-field', 'Time zone');
    if (plain) { label.htmlFor = id; box.append(label, input, list); } else { label.append(input, list); box.append(label); }
    const error = el('div', 'field-error remind-zone-error'); error.id = `${id}-error`; error.hidden = true; box.append(error);
    const value_ = () => input.value.trim() || localZone();
    const read = () => {
        const tz = value_(), ok = zoneKnown(tz);
        error.hidden = ok; error.textContent = ok ? '' : `"${tz}" is not a time zone name. Use one like UTC or Europe/Berlin.`;
        if (ok) input.removeAttribute('aria-invalid'); else input.setAttribute('aria-invalid', 'true');
        onRead(ok, tz);
        return ok;
    };
    input.addEventListener('input', read);
    return { box, input, value: value_, read };
}
