import { el as node } from './dom_el.js';
import { markHidden } from './visible_marks.js';
const { readGlossary, writeGlossary, glossaryWritable, glossaryAllowed, glossaryContext } = await importOnce('./glossary_data.js');
const { meaningsOn, setMeanings } = await importOnce('./glossary.js');
import { loadStyles } from './lazy_styles.js';
import { onAccountForgotten } from './local_store.js';
import { isPhoneLayout } from './phone_layout.js';
import { importOnce } from './import_once.js';
const el = (tag, cls, text) => node(tag, cls, text == null ? undefined : markHidden(String(text), { strict: true }));
let context = null, selected = null, search = '', wordFilter = 'all', pane = null, sequence = 0;
const button = (label, run, cls = 'btn') => { const b = el('button', cls, label); b.type = 'button'; b.onclick = run; return b; };
export async function openGlossary(ctx = null, id = null, term = '') {
    const seq = ++sequence;
    await loadStyles('glossary.css'); if (seq !== sequence) return; pane = document.getElementById('settings-glossary'); if (!pane) return;
    pane.dataset.loading = 'true';
    if (ctx) context = ctx;
    pane.replaceChildren(el('p', '', 'Loading glossary…'));
    try {
        const { fetchProjects } = await importOnce('./board_fetch.js'), projects = await fetchProjects();
        if (seq !== sequence) return;
        const choices = projects.map(p => ({ ...glossaryContext(p.project), label: p.project })).filter(p => glossaryAllowed(p.server));
        if (!context || !choices.some(p => p.name === context.board && p.server === context.server)) { const p = choices[0]; context = p ? { board: p.name, server: p.server } : null; }
        if (!context) { pane.replaceChildren(el('p', 'empty-state-line', 'No team glossary is available.')); return; }
        selected = id;
        const words = await readGlossary(context.server, context.board, true);
        if (seq !== sequence) return;
        render(words, choices); pane.dataset.loading = 'false';
        if (term || id != null) editWord(words.find(w => w.id === id) || null, term);
    } catch (err) { if (seq !== sequence) return; pane.dataset.loading = 'false'; pane.replaceChildren(el('p', 'glossary-error', err.message), button('Try again', () => openGlossary(context))); }
}
function render(words, choices) {
    pane.replaceChildren(); const top = el('div', 'glossary-tools'), find = el('input', 'glossary-search'); find.type = 'search'; find.placeholder = 'Search words and meanings'; find.setAttribute('aria-label', find.placeholder); find.value = search;
    const teams = el('select', ''); teams.setAttribute('aria-label', 'Team');
    choices.forEach(p => { const o = el('option', '', p.label); o.value = JSON.stringify([p.server, p.name]); o.selected = context.board === p.name && context.server === p.server; teams.append(o); });
    importOnce('./team_picker.js').then(m => m.enhanceTeamSelect(teams), () => {}); // the one team picker (task #26578)
    teams.onchange = () => { const [server, board] = JSON.parse(teams.value); openGlossary({ server, board }); };
    const add = button('Add a word', () => editWord(null), 'btn btn-primary'); add.disabled = !glossaryWritable(context.server);
    top.append(find, add); pane.append(top, el('p', 'glossary-intro', 'Words with a special meaning here. Where one is used in a post, a task, a goal or Needs you, it shows its meaning when you point at it. Agents read and add words with a command.'));
    if (!glossaryWritable(context.server)) pane.append(el('p', '', 'Read only here. Add, edit or remove words on this team’s computer.'));
    const toggle = el('label', 'glossary-toggle'), box = el('input', 'switch'); box.type = 'checkbox'; /* a switch, as every Settings on/off (task #27620) */ box.checked = meaningsOn(); box.onchange = () => setMeanings(box.checked); toggle.append(box, ' Show meanings in text'); pane.append(toggle);
    const options = el('details', 'glossary-options'); options.open = !isPhoneLayout(); const summary = el('summary', '', 'Options'); const optionBody = el('div', 'glossary-option-body'); optionBody.append(el('label', '', 'Team'), teams, toggle); options.append(summary, optionBody); pane.append(options);
    const tabs = el('div', 'glossary-filters'), list = el('div', 'glossary-list');
    const draws = () => {
        tabs.replaceChildren(); for (const [key, label, subset] of [['all','All',words],['team','This team’s',words.filter(w=>w.scope==='team')],['builtin','Built into Coral',words.filter(w=>w.scope!=='team')],['new','New',words.filter(w=>w.new)]]) { const b = button(`${label} ${subset.length}`, () => { wordFilter = key; draws(); }); b.setAttribute('aria-pressed', String(wordFilter === key)); tabs.append(b); }
        list.replaceChildren(); const matching = words.filter(w => (wordFilter === 'all' || (wordFilter === 'new' ? w.new : w.scope === wordFilter)) && `${w.term} ${w.meaning} ${(w.aliases || []).join(' ')}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
        if (!matching.length) list.append(el('p', '', words.length ? 'No words match your search.' : 'No words yet. Add a word to explain it to the team.'));
        for (const w of matching) {
            const row = el('article', 'glossary-entry'); row.dataset.wordId = String(w.id); const line = el('div', 'glossary-wordline'); const title = button(w.term, () => editWord(w), 'btn btn-quiet glossary-term');
            if (selected === w.id) row.setAttribute('data-selected', 'true'); line.append(title); if (w.new) line.append(el('span', 'chip glossary-new', 'New'));
            if (w.aliases?.length) line.append(el('p', 'glossary-aliases', `also: ${w.aliases.join(', ')}`)); row.append(line); row.append(el('p', 'glossary-definition', w.meaning));
            const meta = el('div', 'glossary-entry-meta'); meta.append(el('span', 'glossary-kind', w.scope === 'team' ? 'This team’s word' : 'Built into Coral'), el('span', 'glossary-team', w.project || 'Coral'), el('span', 'glossary-author', w.added_by || '—')); row.append(meta, el('time', 'glossary-date', String(w.created_at || '').slice(0,10) || 'Cannot be changed')); if (w.scope === 'team' && glossaryWritable(context.server)) { const actions = el('div', 'glossary-entry-actions'); for (const [icon,label] of [['edit','Edit'],['delete','Remove']]) { const b = button('', () => label === 'Remove' ? removeWord(w) : editWord(w), 'btn btn-icon'); b.setAttribute('aria-label', `${label} word: ${markHidden(w.term,{strict:true})}`); b.title = `${label} word`; const i = el('span','material-icons',icon); i.setAttribute('aria-hidden','true'); b.append(i); actions.append(b); } row.append(actions); } list.append(row);
        }
    };
    find.oninput = () => { search = find.value; draws(); }; pane.append(tabs); const headings = el('div', 'glossary-listhead'); for (const label of ['Word and meaning','Kind','Team','Added by','When','']) headings.append(el('span','',label)); pane.append(headings, list); draws();
}
async function editWord(word, term = '') {
    const readonly = word && word.scope !== 'team' || !glossaryWritable(context.server), dialog = el('dialog', 'glossary-editor');
    const heading = el('h2', '', word ? readonly ? 'Word meaning' : 'Edit a word' : 'Add a word'); heading.id = 'glossary-edit-title'; dialog.setAttribute('aria-labelledby', heading.id); dialog.append(heading);
    const host = el('div', ''), error = el('p', 'glossary-error'); error.setAttribute('role', 'status'); dialog.append(host, error);
    const { mountSettingsView } = await importOnce('./settings_view.js');
    const value = word || { term, meaning: '', note: '', example: '', aliases: [], match_case: false };
    const displayed = Object.fromEntries(Object.entries(value).map(([k,v]) => [k, typeof v === 'string' ? markHidden(v,{strict:true}) : v]));
    const close = () => { dialog.close(); dialog.remove(); const back = word && pane?.querySelector(`[data-word-id="${CSS.escape(String(word.id))}"] button`); (back || pane?.querySelector('button'))?.focus(); };
    mountSettingsView(host, { mode: 'form', readOnly: readonly, fields: [
        { key:'term',label:'Word',type:'text',required:true,validate:v=>String(v).length>40?'Use at most 40 characters.':'' },
        { key:'meaning',label:'Meaning, in one line',type:'text',required:true,validate:v=>String(v).length>140?'Use at most 140 characters.':'' },
        { key:'aliases',label:'Other forms of the word',type:'text',hint:'Separate with commas. Coral matches only the forms written here.' },
        { key:'note',label:'Longer note (optional)',type:'textarea',validate:v=>String(v).length>400?'Use at most 400 characters.':'' },
        { key:'example',label:'Example (optional)',type:'text' }, { key:'match_case',label:'Match capital letters exactly (for words like MUST)',type:'toggle' }
    ], load:async()=>({...displayed, aliases:(value.aliases||[]).map(v=>markHidden(v,{strict:true})).join(', ')}), form:{ submit:'Save',cancel:'Cancel',onCancel:close,onSubmit:async v=>{
        if (readonly) return; try { await writeGlossary(context.server, context.board, word?'PUT':'POST', word?`/${word.id}`:'', {...v, aliases:String(v.aliases||'').split(',').map(s=>s.trim()).filter(Boolean)}); close(); await openGlossary(context); } catch(err) { error.textContent=markHidden(err.message,{strict:true}); }
    }} });
    if (readonly) { for (const b of host.querySelectorAll('button')) { if (b.textContent === 'Save') b.hidden = true; if (b.textContent === 'Cancel') b.textContent = 'Close'; } }
    if (word && !readonly) dialog.append(button('Remove word', async () => {
        close(); await removeWord(word, () => editWord(word));
    },'btn btn-danger'));
    dialog.addEventListener('close',()=>dialog.remove(),{once:true}); document.body.append(dialog); dialog.showModal();
    if (word?.new && glossaryWritable(context.server)) writeGlossary(context.server,context.board,'POST',`/${word.id}/seen`).then(()=>openGlossary(context)).catch(()=>{});
}

async function removeWord(word, onCancel = () => {}) {
    const ctx = { ...context };
    const { showConfirmModal } = await importOnce('./confirm_dialog.js');
    showConfirmModal(`Remove “${markHidden(word.term,{strict:true})}”?`, 'It will no longer show its meaning. Posts and tasks do not change. You can add it again later.', async () => {
        try { await writeGlossary(ctx.server,ctx.board,'DELETE',`/${word.id}`); await openGlossary(ctx); }
        catch(err) { await openGlossary(ctx); pane.append(el('p','glossary-error',err.message)); }
    }, onCancel, { label:'Remove',danger:true });
}

onAccountForgotten(() => { sequence++; context = null; selected = null; search = ''; wordFilter = 'all'; pane?.replaceChildren(); for (const d of document.querySelectorAll('.glossary-editor')) { d.close(); d.remove(); } });
