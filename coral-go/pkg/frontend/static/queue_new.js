// The New queue picker (Queues slice 8, task #24849, the spec's mock 5): pick a starting point, give it a name and the few parts it needs, see what it will make, then make it.
// The same templates and the same route as coral-board queues create: GET /api/queues/templates, PUT /api/queues/{name} (?check=1 says what it means and makes nothing).
import { bindNativeDialog } from './modal_chrome.js';
import { requestJson } from './request_json.js';

const GROUPS = [
    ['resources', 'Resources', 'Things only a few can use at once: a computer, a port range, a licence.'],
    ['deploys', 'Deploys', 'Approved changes moving through stages you name, each with a check.'],
    ['spend', 'Spend', 'Budgets for model tokens and paid API calls, and what happens as they fill.'],
];

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const shellWord = s => (/[\s'"$`\\]/.test(s) ? `'${s.replace(/'/g, `'\\''`)}'` : s);

/** The parts step 2 asks for, by template: each is [key, label, kind, read, write, hint]. The rest of the template's document is kept as it is. */
function fieldsOf(t) {
    const doc = t.doc, h = doc.handouts || {};
    const f = [['description', 'Description', 'area', d => d.description || '', (d, v) => { d.description = v; }, 'What it is for and how to use it.']];
    if ((t.needs || []).includes('members')) f.push(['members', 'Computers', 'text', d => (d.members || []).join(', '), (d, v) => { d.members = v.split(',').map(s => s.trim()).filter(Boolean); }, 'The resources it is made of, separated by commas: mac-heavy, mini.']);
    else if (t.type === 'resources') f.push(['slots', 'Slots', 'number', d => d.limits?.slots ?? 1, (d, v) => { d.limits = { ...(d.limits || {}), slots: Number(v) }; }, 'How many may hold it at once.']);
    if (h.port) {
        f.push(['ports', 'Ports', 'text', d => d.handouts.port.range, (d, v) => { d.handouts.port.range = v.trim(); }, 'A range such as 8450-8489, cut into equal parts, one per slot.']);
        f.push(['each', 'Ports per slot', 'number', d => d.handouts.port.each, (d, v) => { d.handouts.port.each = Number(v); }, '']);
    }
    if (h.folder) f.push(['folder', 'Folder', 'text', d => d.handouts.folder.template, (d, v) => { d.handouts.folder.template = v.trim(); }, '{slot} becomes the slot\'s number.']);
    if (t.type === 'deploys') {
        f.push(['repo', 'Repository folder', 'text', d => d.repo || '', (d, v) => { d.repo = v.trim(); }, 'A folder of a repository your agents work in.']);
        f.push(['branch', 'Branch', 'text', d => d.branch || 'main', (d, v) => { d.branch = v.trim(); }, 'Changes land here.']);
    }
    return f;
}

/** Opens the picker. onMade(type, name) is called once the queue exists. */
export async function openNewQueue({ onMade } = {}) {
    document.getElementById('queue-new-dialog')?.close();
    const dialog = el('dialog', 'modal-content dlg-flow queue-new-dialog'); dialog.id = 'queue-new-dialog'; dialog.setAttribute('aria-labelledby', 'queue-new-title');
    const head = el('header'); const h2 = el('h2', null, 'New queue'); h2.id = 'queue-new-title';
    const close = el('button', 'btn btn-quiet btn-small', 'Close'); close.type = 'button'; close.setAttribute('data-dialog-close', '');
    head.append(h2, close);
    const main = el('div', 'queue-new-body'), status = el('p', 'queue-new-status'); status.setAttribute('role', 'status');
    const foot = el('div', 'modal-actions');
    dialog.append(head, main, status, foot);
    document.body.append(dialog); bindNativeDialog(dialog); dialog.showModal();
    main.append(el('p', 'queue-new-loading', 'Reading the templates…'));
    let templates = [];
    try { templates = (await requestJson('GET', '/api/queues/templates')).templates || []; }
    catch (e) { main.replaceChildren(el('p', 'queue-new-error', `The templates could not be read: ${e?.message || 'no answer'}.`)); foot.replaceChildren(button('Close', () => dialog.close())); return; }
    let picked = templates.find(t => t.ready) || null;

    function button(label, fn, primary = false) { const b = el('button', primary ? 'btn btn-primary' : 'btn', label); b.type = 'button'; b.addEventListener('click', fn); return b; }

    function pickStep() {
        status.textContent = '';
        main.replaceChildren(el('p', 'queue-new-lead', 'Pick a starting point. Every part can be changed afterwards, by you or by an agent.'));
        const cards = [], groups = el('div', 'queue-new-groups');
        for (const [type, label, line] of GROUPS) {
            const group = el('section', 'queue-new-group'); const gh = el('h3', null, label); gh.id = `queue-new-${type}`;
            const row = el('div', 'queue-new-cards'); row.setAttribute('role', 'radiogroup'); row.setAttribute('aria-labelledby', gh.id);
            for (const t of templates.filter(x => x.type === type)) {
                const card = el('button', 'queue-new-card'); card.type = 'button'; card.dataset.template = t.id;
                card.setAttribute('role', 'radio'); card.setAttribute('aria-checked', String(picked === t));
                card.append(el('span', 'queue-new-card-title', t.title));
                if (!t.ready) { card.setAttribute('aria-disabled', 'true'); card.title = `Not yet: ${t.later}`; } // drawn as mock 5 draws it, like the others; picking it says it comes later
                card.addEventListener('click', () => { if (!t.ready) { status.textContent = `${t.title}: not yet. ${t.later[0].toUpperCase()}${t.later.slice(1)}.`; return; } picked = t; pickStep(); dialog.querySelector(`[data-template="${t.id}"]`)?.focus(); });
                row.append(card); cards.push(card);
            }
            group.append(gh, el('p', 'queue-new-line', line), row); groups.append(group);
        }
        main.append(groups);
        // one Tab stop for the cards, the arrows move the pick (a radio group)
        // as stripKeys (segmented.js) does, over the ready cards of all three groups (a later Coral's are skipped)
        const ready = cards.filter(x => x.getAttribute('aria-disabled') !== 'true');
        cards.forEach(c => {
            c.tabIndex = c.getAttribute('aria-checked') === 'true' ? 0 : -1;
            c.addEventListener('keydown', e => {
                const i = ready.indexOf(c), to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: ready.length - 1 }[e.key];
                if (to === undefined || i < 0) return;
                e.preventDefault();
                ready[(to + ready.length) % ready.length].click();
            });
        });
        if (picked) {
            const ask = el('div', 'queue-new-ask'); const lead = el('p'); lead.append(el('strong', null, 'Or ask an agent.'), ' An Orchestrator makes the same queue with one command:'); ask.append(lead, el('code', null, `coral-board queues create --template ${picked.id} --name ${shellWord(picked.doc.name)}`));
            main.append(ask);
        }
        const next = button(picked ? `Next: ${picked.title.split(':')[0]}` : 'Next', () => formStep(), true); next.disabled = !picked;
        foot.replaceChildren(button('Cancel', () => dialog.close()), next);
    }

    function formStep() {
        const t = picked, doc = structuredClone(t.doc), fields = fieldsOf(t);
        status.textContent = '';
        main.replaceChildren(el('p', 'queue-new-lead', `${t.title}. ${t.line}`));
        const form = el('form', 'queue-new-form'); form.noValidate = true;
        const name = { input: el('input', 'field') }; name.input.value = doc.name; name.input.required = true;
        const rows = [['name', 'Name', name.input, 'Unique among your queues.']];
        const inputs = [];
        for (const [key, label, kind, read, write, hint] of fields) {
            const input = kind === 'area' ? el('textarea', 'field') : el('input', 'field');
            if (kind === 'number') { input.type = 'number'; input.min = '1'; } else if (kind !== 'area') input.type = 'text';
            if (kind === 'area') input.rows = 2;
            input.value = String(read(doc)); inputs.push([input, write]); rows.push([key, label, input, hint]);
        }
        for (const [key, label, input, hint] of rows) {
            const id = `queue-new-f-${key}`; input.id = id; input.name = key;
            const wrap = el('div', 'form-row'); const lab = el('label', null, label); lab.htmlFor = id; wrap.append(lab, input);
            if (hint) { const p = el('p', 'form-hint', hint); p.id = `${id}-hint`; input.setAttribute('aria-describedby', p.id); wrap.append(p); }
            form.append(wrap);
        }
        const meaning = el('p', 'queue-new-meaning'); meaning.setAttribute('role', 'status'); form.append(meaning);
        main.append(form);
        const build = () => { const d = structuredClone(t.doc); for (const [input, write] of inputs) write(d, input.value); d.name = name.input.value.trim(); return d; };
        let timer = 0, asked = 0;
        const path = d => `/api/queues/${encodeURIComponent(d.name)}`;
        async function check() {
            const d = build(), n = ++asked;
            if (!d.name) { meaning.textContent = 'Give it a name.'; return false; }
            try { const a = await requestJson('PUT', `${path(d)}?check=1`, { queue: d }); if (n === asked) { meaning.textContent = `It makes ${a.meaning}.`; meaning.classList.remove('queue-new-error'); } return true; }
            catch (e) { if (n === asked) { meaning.textContent = e?.message || 'It could not be checked.'; meaning.classList.add('queue-new-error'); } return false; }
        }
        form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(check, 300); });
        const make = button(t.type === 'deploys' ? 'Create queue' : 'Create resource', async () => {
            const d = build(); make.disabled = true; status.textContent = 'Making it…';
            try { await requestJson('PUT', path(d), { queue: d }); status.textContent = ''; dialog.close(); onMade?.(t.type, d.name); }
            catch (e) { status.textContent = `It was not made: ${e?.message || 'no answer'}`; make.disabled = false; }
        }, true);
        form.addEventListener('submit', e => { e.preventDefault(); make.click(); });
        foot.replaceChildren(button('Back', () => pickStep()), make);
        name.input.focus(); name.input.select();
        check();
    }
    pickStep();
    dialog.querySelector('.queue-new-card[aria-checked="true"]')?.focus();
}
