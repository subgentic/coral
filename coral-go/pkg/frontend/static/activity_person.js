// Activity display only. Keys group rows in memory and must never become labels.
import { markHidden } from './visible_marks.js';

const kinds = new Map([['owner','Owner'], ['collaborator','Collaborator'], ['you','You'],
    ['local','Local'], ['self-hosted','Self-hosted'], ['coral-hub','Coral Hub']]);
const sources = new Map([['local','This computer'], ['hub','Coral Hub'], ['coral-hub','Coral Hub']]);
const word = (map, key) => typeof key === 'string' ? map.get(key.toLowerCase()) : '';
const visible = s => markHidden(s, { strict: true });

export function activityPerson(row, known, inline) {
    const clean = value => {
        if (typeof value !== 'string' || /@|[a-f0-9]{32,}/i.test(value)) return '';
        const text = value.trim();
        if ([row.person, row.actor, row.asked_person].some(key => key && text.includes(key))) return '';
        return visible(text);
    };
    // Directory stamps and email fallbacks are not display names. inlinePerson has
    // already validated its display name separately from the peer's identity.
    const display = p => p && !p.anon && !p.unverified && clean(p.name);
    const name = display(known) || (inline && !inline.anon && clean(inline.name)) || '';
    const kind = known?.kind || inline?.kind || row.person_kind;
    const from = clean(known?.from) || (inline && clean(row.person_from));
    const origin = from || word(sources, row.source) || word(sources, kind) || '';
    const role = known?.you ? 'You' : word(kinds, kind);
    const numbered = known?.numbered && /^Operator [0-9]+$/.test(known.name) && known.name;
    return { name, anon: !name, from, origin, role, label: name || numbered || 'Operator' };
}

export function provenance(person, row) {
    const { label, anon, role } = person;
    const origin = person.from || word(sources, row.source) || person.origin;
    const hint = row.hint === 'phone' ? 'Phone (reported)' : '';
    const surface = row.surface === 'chat' ? 'Chat' : row.surface === 'inbox' ? 'Inbox' : '';
    return visible([label, anon && 'Unnamed operator', origin, role !== origin && role, hint, surface].filter(Boolean).join(' · '));
}

export function describeOperator(node, person, row) {
    node.classList.add('activity-operator');
    node.title = provenance(person, row);
    node.tabIndex = 0;
    node.setAttribute('aria-description', node.title);
}
