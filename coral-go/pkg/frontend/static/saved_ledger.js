const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes(['name','status','team','agent','updated','star']);
/* The Saved page on the shared row (goal #347, task #22405; spec v5 section 12, mock v4): one row per saved file or message. The library (inbox_row.js) draws the slots, the hover swap,
 * the phone strip and the names; this file only turns the Inbox's row facts (inbox_sidebar.js savedLedgerRow) into row models. A file is an item with its kind's glyph, a message an item
 * with the chat glyph; L3 is the quote of its words, then the goal; the status is its tag (Saved when it has none); R0 is its star. Remove is the hover action, the rest is the row's menu.
 * Approve and Request changes are not on the row: the verdict is given in the file (the Operator's rule for Needs you). Every string is text: names and words are what an agent wrote. */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('saved_ledger.css'); // the count line and the kind switch
const LB = await importOnce('./list_base.js'); // rows reused by key (task #25755, clean-up slice 6)
const { artifactTypeTone } = await importOnce('./artifact_icon_kind.js');

/** A file's kind (the glyph): a picture, a web page, a table, code, else a document. */
export const fileKind = (media = '', name = '') => /^image\//.test(media) ? 'image' : /html/.test(media) || /\.html?$/i.test(name) ? 'html' : /csv|spreadsheet/.test(media) || /\.(csv|tsv|xlsx?)$/i.test(name) ? 'table'
    : /json|javascript|x-|yaml|xml/.test(media) || /\.(js|ts|go|py|json|ya?ml|sh|css|sql|rs|java|c|h)$/i.test(name) ? 'code' : 'doc';
const TONE = { blue: 'blue', green: 'green', red: 'red', amber: 'amber', purple: 'purple' };
const MARK = { Approved: '✓ Approved', Denied: '× Denied' }; // the mark is part of the words, so a status never rests on its colour (spec section 3)
/** "#12 Launch the store" -> { id: 12, title }: the goal as the Inbox names it. */
const goalSeg = g => { const m = /^#(\d+)\s*(.*)$/.exec(g.text || ''); return m ? { goal: { named: true, id: Number(m[1]), title: m[2], run: g.open } } : { goal: { named: true, id: 0, title: g.text || '', run: g.open } }; }; // named by its title, no #N (task #23888)

/** Words that already wear quotation marks lose them: the row adds its own (no “"Ship it"”). */
const unquote = t => String(t).trim().replace(/^(["“”'‘’])([\s\S]*)(["“”'‘’])$/, (m, a, mid) => mid.trim() || m);
/** One saved row's model. r: inbox_sidebar.js savedLedgerRow's facts. */
export function toRow(r) {
    const said = r.label || r.name;
    return {
        kind: 'item', key: r.key, cls: `list-row sl-row sl-${r.kind}`, data: { key: r.key },
        file: r.kind === 'file' ? fileKind(r.media, r.name) : 'message', kindTone: r.kind === 'file' ? artifactTypeTone({ name: r.name, media_type: r.media }) : undefined,
        title: r.name, name: said, version: r.version ? `version ${r.version}` : '', // name: the controls say the whole name ("Remove: <words> (1 of 2)"), so two that start alike never share one (#6541)
        open: { run: () => r.open(), label: `Open ${said}${r.version ? `, version ${r.version}` : ''}` },
        context: [r.kind !== 'file' && r.text ? { quote: unquote(r.text) } : '', r.goal ? goalSeg(r.goal) : ''],
        team: r.team?.text ? { text: r.team.text, run: r.team.open } : undefined,
        agent: r.agent?.text ? { name: r.agent.text } : undefined,
        status: r.tag ? { text: MARK[r.tag.text] || r.tag.text, tone: TONE[r.tag.tone] || 'neutral' } : { text: 'Saved', tone: 'neutral' },
        time: r.at ? { at: r.at, style: 'ago' } : undefined,
        star: r.star ? { on: !!r.star.on, run: r.star.run } : r.starred ? { on: true, run: () => {} } : undefined,
        actions: r.remove ? [{ label: 'Remove', title: r.remove.title || r.remove.label, run: r.remove.run }] : [],
        more: [...r.more.map(m => ({ label: m.label, title: m.title, danger: m.danger, run: m.run }))],
    };
}

/** Fill host with the rows, in the order given; a redraw keeps the row of each item whose drawn facts did not change (its callbacks the new ones) and swaps in the rest (focus and scroll kept, spec section 4.1). */
export function fillSavedLedger(host, rows, x) {
    let list = host.querySelector(':scope > .saved-ledger');
    if (!list) { list = modeRows.rowList({ tag: 'div', label: `Saved, ${rows.length}`, star: true, cls: 'saved-ledger' }); host.replaceChildren(list); }
    else list.setAttribute('aria-label', `Saved, ${rows.length}`);
    const o = x.phone != null ? { phone: x.phone } : {};
    LB.patchRows(list, rows.map(toRow), { key: m => m.key, sig: m => LB.rowSig(m, o), build: m => modeRows.rowOf(m, o).row, model: m => m });
}
