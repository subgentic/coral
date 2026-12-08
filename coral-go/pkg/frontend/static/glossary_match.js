/* Render-only matching. No inferred forms: aliases are explicit, longest first. */
const wordChar = c => !!c && /[\p{L}\p{N}_-]/u.test(c);
const protectedToken = /`[^`]*`|https?:\/\/\S+|coral:\/\/\S+|@[^\s]+|(?:\.?\.?\/|[A-Za-z]:\\)[^\s]+|\b[^\s]*[\/\\][^\s]*|\b[\w-]+\.[\w.-]+\b|\b[\w]+(?:-[\w]+)*-\d[\w-]*\b|\b[a-f\d]{7,64}\b|\btasks?\s*#\d+\b/gi;
export function glossaryMatches(text, words, seen = new Set(), extraBlocked = []) {
    const blocked = [...extraBlocked, ...[...text.matchAll(protectedToken)].map(m => [m.index, m.index + m[0].length])];
    let forms = words.flatMap(word => [word.term, ...(word.aliases || [])].filter(Boolean).map(form => ({ word, form })));
    forms.sort((a, b) => b.form.length - a.form.length || Number(b.word.scope === 'team') - Number(a.word.scope === 'team'));
    const claimed = new Set(); forms = forms.filter(x => { const k = x.form.toLocaleLowerCase(); if (claimed.has(k)) return false; claimed.add(k); return true; });
    const matches = [];
    for (let i = 0; i < text.length;) {
        const found = forms.find(({ word, form }) => !seen.has(String(word.id)) && !wordChar(text[i - 1]) && !wordChar(text[i + form.length]) && !blocked.some(([a, b]) => i < b && i + form.length > a) && (word.match_case ? text.slice(i, i + form.length) === form : text.slice(i, i + form.length).toLocaleLowerCase() === form.toLocaleLowerCase()));
        if (!found) { i++; continue; }
        matches.push({ start: i, end: i + found.form.length, word: found.word }); seen.add(String(found.word.id)); i += found.form.length;
    }
    return matches;
}
