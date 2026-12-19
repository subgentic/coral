/* The Model picker of the launch dialog and the restart form (#4066): a list of the models the agent type offers, "Default" first and
 * "Other…" last (which shows the free-text box). The list comes from GET /api/agents/models?type=… for the form's server; the last
 * answer is cached per server and type so the picker shows at once, then updates. With no list the plain text box stays. The text box
 * (.acf-model) remains the form's value: the picker writes it and reads it, so everything that reads the form is unchanged. */
import { serverFetch } from './server_base.js';
import { showToast, escapeAttr, escapeHtml } from './utils.js';
import { readModelsCache, writeModelsCache, clearModelsCache, modelName } from './model_labels.js';
import { familyOf, addCustomModel, addModelForm, probeCanAdd, peekCanAdd } from './custom_model_add.js';
import { importOnce } from './import_once.js';
const { _acfServer } = await importOnce('./launch_models.js');

const OTHER = '__other';
const ADD = '__add';
const POLL_MS = 3000;
const POLL_MAX = 5;

const models_has = (container, v) => (container._modelList || []).some(m => m.value === v.trim());   // a value the list already names

function parts(container) {
    return {
        input: container.querySelector('.acf-model'),
        wrap: container.querySelector('.acf-model-picker'),
        select: container.querySelector('.acf-model-select'),
        id: container.querySelector('.acf-model-id'),
        refresh: container.querySelector('.acf-model-refresh'),
        note: container.querySelector('.acf-model-note'),
        add: container.querySelector('.acf-model-add'),
        source: container.querySelector('.acf-model-source'),
        effort: container.querySelector('.acf-model-effort'),
    };
}

/** The markup of the picker (inside the Model label); hidden until a list is known. */
export function modelPickerHtml() {
    return `<span class="acf-model-picker" hidden>`
        + `<span class="acf-model-row"><select class="acf-model-select" aria-label="Model"></select>`
        + `<button type="button" class="acf-model-refresh" aria-label="Refresh the model list" title="Refresh the model list"><span class="material-icons" aria-hidden="true">refresh</span></button></span>`
        + `<span class="acf-model-id"></span><span class="acf-model-note" role="status"></span><span class="acf-model-note acf-model-source"></span><span class="acf-model-note acf-model-effort"></span><span class="acf-model-add" hidden></span></span>`;
}

// Where a list came from, in words (#12053): the server says it as `source`: "builtin" is Coral's own short list (the CLI could not list its models), "bundled" a list shipped with the CLI, "account" the CLI's account list.
const CLI_NAME = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', antigravity: 'Antigravity', gemini: 'Antigravity', pi: 'Pi', opencode: 'OpenCode', hermes: 'Hermes' };
export function sourceWords(agentType, source) {
    const cli = CLI_NAME[agentType] || agentType;
    if (source === 'builtin') return `Coral's own list: ${cli} did not list its models (is it installed, and signed in?).`;
    if (source === 'bundled') return `The list that comes with ${cli}.`;
    if (source === 'account') return `The models your ${cli} account offers.`;
    return source ? `From ${cli} on this computer.` : '';
}

// A model whose name carries an effort ("Claude Sonnet 5.5 (Low)", agy's own list) is one model with a level: the variants of one model are listed together under its name, the level beside it (#12053). The level is
// also the Thinking row below the list; the note says which one the launch uses (the model's id is what is launched, nothing here changes it).
const EFFORT_NAME = /\s*\((low|medium|high|xhigh|max)\)\s*$/i;
const effortOf = m => { const hit = EFFORT_NAME.exec(m.display_name || ''); return hit ? hit[1] : ''; };
const baseOf = m => (m.display_name || '').replace(EFFORT_NAME, '');
const levelWord = l => (l.toLowerCase() === 'xhigh' ? 'XHigh' : l[0].toUpperCase() + l.slice(1).toLowerCase());
// The server marks each provider's lowest-cost model (task #27969, agentmodels.MarkLowestCost): a new user running a small job can tell which one is cheapest. The hint is words, never a price.
const lowestCostWords = m => (m && m.lowest_cost === true ? ' · lowest cost' : '');
const variantHtml = m => `<option value="${escapeAttr(m.value)}">${escapeHtml(baseOf(m) + ' · ' + levelWord(effortOf(m)) + lowestCostWords(m))}</option>`;
function effortGroups(models) {
    const by = new Map();
    for (const m of models) if (!m.group && m.custom !== true && effortOf(m)) by.set(baseOf(m), [...(by.get(baseOf(m)) || []), m]);
    const grouped = new Set([...by].filter(([, v]) => v.length > 1).flatMap(([, v]) => v.map(m => m.value)));
    if (!grouped.size) return null;
    const done = new Set(); let out = '';
    for (const m of models) {
        if (!grouped.has(m.value)) { out += optionHtml(m); continue; }
        const base = baseOf(m); if (done.has(base)) continue; done.add(base);
        out += `<optgroup label="${escapeAttr(base)}">${by.get(base).map(variantHtml).join('')}</optgroup>`;
    }
    return out;
}

const optionHtml = m => `<option value="${escapeAttr(m.value)}">${escapeHtml((m.display_name || m.value) + (m.custom === true ? ' (custom)' : '') + lowestCostWords(m))}</option>`;

/** The newest of each family first, older versions under "Older models" (#17196 item 2, walk 51: Sonnet 5.5 / Sonnet 5, Opus 5.5 / Opus 5 / 4.8 with no hint which to take). The CLI's own list is kept whole; Coral only orders it,
 * and labels nothing "current". A model whose name has no family and version stays where it was. */
const FAMILY_VERSION = /\b(opus|sonnet|haiku)\s+(\d+(?:\.\d+)?)/i;
export function splitOlder(models) {
    const top = new Map(), at = m => { const hit = FAMILY_VERSION.exec(m.display_name || ''); return hit ? { fam: hit[1].toLowerCase(), v: parseFloat(hit[2]) } : null; };
    for (const m of models) { const x = at(m); if (x && !(top.get(x.fam) >= x.v)) top.set(x.fam, x.v); }
    const older = models.filter(m => { const x = at(m); return x && x.v < top.get(x.fam); });
    return older.length ? { newest: models.filter(m => !older.includes(m)), older } : { newest: models, older: [] };
}
const flatOptions = models => effortGroups(models) ?? models.map(optionHtml).join('');

/** The model options: a list whose models name a provider (Pi's) is one group of choices per provider, the ones the CLI is signed in to first (the server's `groups` order); any other list is flat (#11338). */
function modelOptions(models, groups) {
    if (!models.some(m => m.group)) { const { newest, older } = splitOlder(models); return flatOptions(newest) + (older.length ? `<optgroup label="Older models">${older.map(optionHtml).join('')}</optgroup>` : ''); }
    const order = (Array.isArray(groups) ? groups : []).map(g => g && g.name).filter(Boolean);
    for (const m of models) if (m.group && !order.includes(m.group)) order.push(m.group);
    const signed = new Set((Array.isArray(groups) ? groups : []).filter(g => g && g.signed_in).map(g => g.name));
    const mine = models.filter(m => !m.group && m.custom === true), loose = models.filter(m => !m.group && m.custom !== true).map(optionHtml).join('');
    const own = mine.length ? `<optgroup label="Added by you">${mine.map(optionHtml).join('')}</optgroup>` : ''; // the models the person added (#11727): their own group at the top, not inside a provider's
    return own + order.map(name => `<optgroup label="${escapeAttr(name + (signed.has(name) ? ' · signed in' : ''))}">${models.filter(m => m.group === name).map(optionHtml).join('')}</optgroup>`).join('') + loose;
}

/** The server's bare reason ("the CLI didn't answer in time") in words, with what to do next (#11401): the list shown is the last one Coral had. */
function failedListNote(reason) {
    return `Couldn't load the model list (${String(reason).trim().replace(/[.\s]+$/, '')}). Press refresh beside the field to try again, or choose Other… and type a model name.`;
}

function fill(container, agentType, data) {
    const { input, wrap, select, id, note, source } = parts(container);
    container._thinkingLevels = data && Array.isArray(data.thinking) ? data.thinking : [];   // the levels the server passes this type's CLI (#4969)
    syncThinking(container);
    if (!input || !wrap || !select) return;
    const listed = (data && Array.isArray(data.models) ? data.models : []).filter(m => m && typeof m.value === 'string' && m.value);
    const named = listed.find(m => m.value === 'default' && m.display_name); // the CLI lists its own default ('Default (recommended)'): that is the one Default entry, not a second beside it (#15079); read before the filter below drops it from the list (the two merged changes #15143 and #15079 had the filter first, so the name was never found)
    const models = listed.filter(m => !/^default( \(recommended\))?$/i.test(m.display_name || m.value)); // the list's own "Default (recommended)" is the first option already: not a second one (#15143)
    container._modelList = models;
    if (!models.length) { wrap.hidden = true; input.hidden = false; return; }   // no list: the text box, as before
    container._defaultNamed = !!named;
    // The CLI's description of its default names a model, but a launch with Default passes none and the CLI then runs whatever its default is there (it ran Sonnet where the list said Opus, task #26020): the entry does not claim one.
    select.innerHTML = `<option value="">${named ? escapeHtml(named.display_name) : 'Default'}</option>`
        + modelOptions(named ? models.filter(m => m !== named) : models, data && data.groups)
        + `<option value="${escapeAttr(OTHER)}">Other…</option>`
        + (familyOf(agentType) && peekCanAdd(_acfServer(container)) !== false ? `<option value="${escapeAttr(ADD)}">Add a model…</option>` : '');
    wrap.hidden = false;
    if (source) source.textContent = sourceWords(agentType, data && data.source);
    if (data && typeof data.default_model === 'string' && data.default_model && input.value.trim() === '' && !container._defaultModelUsed) { // Pi's own default provider is not signed in and another is: the form starts on a model that works (#11338)
        container._defaultModelUsed = true;
        container._defaultModelApplied = { type: agentType, value: data.default_model }; // what the list put in the box and for which CLI: an empty account default that arrives later must not take it away (agent_config_form.js)
        input.value = data.default_model;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (note) note.textContent = data && data.error ? failedListNote(data.error) : (data && data.refreshing && container._refreshAsked ? 'Updating the list…' : ''); // a status of a list the person asked to refresh, not of the one that loaded as the form opened (#7912)
    syncModelPicker(container);
    if (id) id.hidden = false;
}

/** Make the picker show what the text box holds (call after the box's value was set from code: `fromCode` forgets an earlier "Other…" choice). */
export function syncModelPicker(container, fromCode = true) {
    const { input, wrap, select, id } = parts(container);
    if (!input || !wrap || !select || wrap.hidden) return;
    if (fromCode) container._otherChosen = false;
    const v = input.value.trim();
    const models = container._modelList || [];
    const listed = (v === '' && !container._otherChosen) || models.some(m => m.value === v);
    // A model that is set (the one the agent runs) and that the list does not name shows as itself, in an option of its own
    // after the list, not under "Other…" (#5044: with the CLI silent the list is the built-in one and the running model is
    // rarely in it). "Other…" is the user's own choice, and what it holds stays free text.
    select.querySelectorAll('option[data-unlisted]').forEach(o => o.remove());
    const unlisted = !listed && v !== '' && !container._otherChosen;
    if (unlisted) {
        const opt = document.createElement('option');
        opt.value = v; opt.textContent = modelName('claude', v) || v; opt.title = v; opt.dataset.unlisted = '1'; // the name the rest of the app uses ("Sonnet 5.5"), the id on hover (walk 13 M7)
        select.insertBefore(opt, select.querySelector(`option[value="${OTHER}"]`));
    }
    const known = listed || unlisted;
    select.value = known ? (v === 'default' && container._defaultNamed ? '' : v) : OTHER;
    container._lastSel = select.value;   // what the list showed before "Add a model…" was chosen, to go back to
    input.hidden = known;
    if (id) {
        const hit = models.find(m => m.value === v);
        id.textContent = hit ? [hit.value, hit.description].filter(Boolean).join(' · ') : '';
    }
    const { effort } = parts(container);
    if (effort) { const hit = models.find(m => m.value === v), lvl = hit ? effortOf(hit) : ''; effort.textContent = lvl ? `${levelWord(lvl)} effort is part of this model's name. The Thinking setting below is the same setting: leave it on Default, or it is passed as well.` : ''; }
    syncThinking(container);   // the model decides which levels it takes
}

async function fetchList(container, agentType, { refresh = false } = {}) {
    const server = _acfServer(container);
    const url = `/api/agents/models${refresh ? '/refresh' : ''}?type=${encodeURIComponent(agentType)}`;
    const resp = await serverFetch(server, url, refresh ? { method: 'POST' } : undefined);
    if (refresh && resp.status === 429) { showToast('The list was just refreshed. Try again in 30 seconds.', true); return null; }
    if (refresh && (resp.status === 401 || resp.status === 403)) { showToast('Only the operator can refresh the model list.', true); return null; }
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    if (!data || !Array.isArray(data.models)) return null;
    return { server, data };
}

function applyAnswer(container, agentType, got) {
    if (!got || !container.isConnected) return false;
    if ((container.querySelector('.acf-agent-type')?.value || 'claude') !== agentType) return false;   // the type changed meanwhile
    if (got.data.models.length) writeModelsCache(got.server, agentType, got.data);
    fill(container, agentType, got.data);
    return !!got.data.refreshing;
}

/** A provider's list as the member form ends up with it (task #26036: New team's Run settings offered Codex only "Default model" while member Edit listed nine): the server's answer, asked again while it
 *  says it is refreshing (its first answer is then a short builtin list), cached as the form caches it. Null when the server gives none. */
export async function modelListFor(server, agentType) {
    let data = null;
    for (let i = 0; i <= POLL_MAX; i++) {
        try { const r = await serverFetch(server, `/api/agents/models?type=${encodeURIComponent(agentType)}`); data = r.ok ? await r.json().catch(() => null) : null; } catch { data = null; }
        if (!data || !Array.isArray(data.models)) return readModelsCache(server, agentType) || null;
        if (data.models.length) writeModelsCache(server, agentType, data);
        if (!data.refreshing) break;
        await new Promise(r => setTimeout(r, POLL_MS));
    }
    return data;
}

/** Load the list for the form's current agent type: the cached one at once, then the server's, polling while it says it is refreshing. */
export async function loadModelPicker(container, agentType, { keepCurrent = false } = {}) {
    const { wrap, input, select } = parts(container);
    if (!container || !wrap || !select) return;
    const token = container._modelToken = (container._modelToken || 0) + 1;
    container._defaultModelUsed = false; // once for each load of the list (the dialog is opened again, the type changes), not once for the page
    if (container._addType !== agentType) closeAdd(container, false); // a reload of the SAME provider's list (a late CLI check, the dialog drawing again) leaves an open add form and the keyboard in it: only another provider's list closes it (#11763)
    if (agentType === 'terminal') { wrap.hidden = true; container._thinkingLevels = []; syncThinking(container); return; }
    if ((container.querySelector('.acf-agent-type')?.value || 'claude') !== agentType) return; // a load asked for a CLI the form is no longer on draws nothing (a refresh that outlived a switch of type)
    const cached = readModelsCache(_acfServer(container), agentType);
    // A CLI recheck refreshes an already displayed list. Its cache omits errors: keep the current
    // list and status until the fresh reply, rather than erasing a failure note (#20578).
    if (!keepCurrent) {
        if (cached) fill(container, agentType, cached); else { wrap.hidden = true; if (input) input.hidden = false; }
    }
    const server = _acfServer(container); // #5996: a hub grantee cannot add models
    if (familyOf(agentType)) probeCanAdd(server, () => { if (container._modelToken === token && container.isConnected) select.querySelector(`option[value="${ADD}"]`)?.remove(); });
    for (let i = 0; i <= POLL_MAX; i++) {
        let refreshing = false;
        try { refreshing = applyAnswer(container, agentType, await fetchList(container, agentType)); } catch { /* keep what is shown */ }
        if (!refreshing || container._modelToken !== token || !container.isConnected) return;
        await new Promise(r => setTimeout(r, POLL_MS));
        if (container._modelToken !== token || !container.isConnected) return;
    }
}

/** "Add a model…": the small form under the list (shared with the model chip's menu, custom_model_add.js). A new model goes in the operator's custom models and is chosen for this form. */
/** The person chose a model from the list (or added one) while the form's default model was still on its way: that default must not replace it (agent_config_form.js compares this with the fetch it started). It is NOT the
 *  field's dirty flag: a later provider switch still resets a listed model to the new provider's default, as before (a typed custom id is what dirty keeps, #11404). */
function markChosen(container) {
    container.dataset.acfChosenFetch = container.dataset.acfFetchSeq || '';
    container.dataset.acfModelDirty = 'true'; // and the box is theirs from now on: a later sync of the form (a re-check of the CLI, a second default fetch with a newer sequence number) put a picked model back to Default, so Edit member could not be set to Haiku (#16648). A provider switch still keeps it per provider (keepModelPerProvider, #11786)
}

function openAdd(container) {
    const { select, add } = parts(container);
    if (!add) return;
    select.value = container._lastSel || '';   // the list keeps showing what it showed: the form is the next step, not a model
    if (add._form) { add._form.focus(); return; }
    const agentType = container.querySelector('.acf-agent-type')?.value || 'claude';
    const f = addModelForm({
        prefix: `acf-model-add-${Math.random().toString(36).slice(2, 8)}`,
        cancel: () => { closeAdd(container, true); },
        submit: async (id, name) => {
            const res = await addCustomModel({ server: _acfServer(container), agentType, id, name, known: (container._modelList || []).map(m => m.value) });
            if (!res.ok) return res.error;
            clearModelsCache();
            closeAdd(container, false);   // the model is in: the form is done, and the reload below shows it
            await loadModelPicker(container, agentType);   // the catalog has it now
            const { input: box, select: sel } = parts(container);
            box.value = id.trim(); container._otherChosen = false;
            box.dispatchEvent(new Event('input', { bubbles: true })); markChosen(container);   // a model the person added is theirs (the input event above is untrusted)
            syncModelPicker(container, false);
            showToast(`Model added: ${name.trim() || id.trim()}`);
            sel.focus();
            return '';
        },
    });
    add._form = f; container._addType = agentType; add.replaceChildren(f.form); add.hidden = false; f.focus();
}

function closeAdd(container, focusSelect) {
    const { select, add } = parts(container);
    if (!add || !add._form) return;
    add._form = null; container._addType = ''; add.replaceChildren(); add.hidden = true;
    if (focusSelect && select) select.focus();
}

// A later check that finds the CLI (Check again, or after Set path and Save: cli-checked, #10161) draws the Model line again from a fresh list, but only where the line says the CLI was not found: the list on screen was asked for
// while it was not found and still said so (#10323). One listener for every picker, holding each by a weak reference (a long session does not collect one per New agent dialog opened). An event with no type names no CLI and is
// ignored. A picker whose line says nothing is left alone, so what a person has typed in the add-a-model field, a half-made choice and the focus are not thrown away by a check that finds nothing to change.
const pickers = new Set(); pickers.listening = false;
function onChecked(e) {
    if (!e.detail || e.detail.found !== true || !e.detail.type) return;
    for (const ref of [...pickers]) {
        const container = ref.deref();
        if (!container || !container.isConnected) { pickers.delete(ref); continue; }
        const type = container.querySelector('.acf-agent-type')?.value || 'claude';
        const note = container.querySelector('.acf-model-note');
        if (e.detail.type === type && note && note.textContent.trim()) loadModelPicker(container, type, { keepCurrent: true });
    }
}

/** Wire the picker's events once per form. */
export function wireModelPicker(container) {
    const { input, select, refresh } = parts(container);
    if (!select || select.dataset.wired) return;
    select.dataset.wired = '1';
    pickers.add(new WeakRef(container)); if (!pickers.listening) { pickers.listening = true; document.addEventListener('cli-checked', onChecked); }
    select.addEventListener('change', () => {
        if (select.value === ADD) { openAdd(container); return; }
        container._otherChosen = select.value === OTHER;   // an empty box under Other… stays Other…, not Default
        if (select.value === OTHER) { if (models_has(container, input.value)) input.value = ''; input.hidden = false; input.focus(); }
        else { input.value = select.value; input.hidden = true; }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        markChosen(container);   // the form's own "the person chose a model" bookkeeping: the event above is the picker's own, not a keystroke (untrusted), so the form's listener ignores it: without this a default arriving late replaced the choice (#11404)
        syncModelPicker(container, false);
    });
    refresh.addEventListener('click', async () => {
        const agentType = container.querySelector('.acf-agent-type')?.value || 'claude';
        refresh.disabled = true; refresh.setAttribute('aria-busy', 'true');
        container._refreshAsked = true; // "Updating the list…" is said while the refresh the person pressed runs
        try {
            const got = await fetchList(container, agentType, { refresh: true });
            if (got) {
                applyAnswer(container, agentType, got);
                if (got.data.refreshing && (container.querySelector('.acf-agent-type')?.value || 'claude') === agentType) await loadModelPicker(container, agentType); // not for a CLI the form has left (#14872: its cached list was drawn into the other's form and the note went)
            }
        } catch { showToast('Could not reach Coral to refresh the list.', true); }
        container._refreshAsked = false;
        const asked = container.querySelector('.acf-model-note'); if (asked && asked.textContent === 'Updating the list…') asked.textContent = '';
        refresh.disabled = false; refresh.removeAttribute('aria-busy');
    });
}

// ── Thinking level (#4969) ───────────────────────────────────────────────
// A Thinking select beside the Model: the levels the server passes this agent type's CLI (the models reply's `thinking`), narrowed to
// the chosen model's own `efforts` when the catalog lists them (the CLI clamps a level its model does not take, so the form only
// offers levels it accepts). Hidden when the type takes none. The form's value is `thinkingValue`: undefined until the user chooses or
// the form is given a level, so a restart that was not asked to change it leaves the agent's level alone.
const LEVEL_NAMES = { off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };

/** The markup of the Thinking select (after the Model label's row). */
const THINKING_TIP = 'How hard the agent thinks before it answers. More is slower and uses more tokens; Default lets the CLI choose.'; // one line (#10074)
export function thinkingPickerHtml() {
    // A div, not a label: New Agent draws the levels as a segmented control beside the select (segmented.js), buttons that a label would swallow (#7391).
    return `<div class="acf-thinking-wrap" hidden><span class="acf-thinking-label" id="acf-thinking-label" title="${escapeAttr(THINKING_TIP)}">Thinking <span class="launch-optional">optional</span></span>`
        + `<select class="acf-thinking" aria-label="Thinking level" title="${escapeAttr(THINKING_TIP)}"></select>`
        + `<span class="acf-thinking-note" role="status"></span><span class="acf-thinking-ran" role="status"></span></div>`;
}

function thinkingParts(container) {
    return { wrap: container.querySelector('.acf-thinking-wrap'), select: container.querySelector('.acf-thinking'), note: container.querySelector('.acf-thinking-note'), ran: container.querySelector('.acf-thinking-ran') };
}

/** What the agent last ran at when that is not the level the form holds (a restart keeps the stored one): "The agent last ran at Max (changed inside the CLI)." */
function ranNote(r) {
    if (!r || !r.actual || r.actual === (r.stored || '')) return '';
    return `The agent last ran at ${LEVEL_NAMES[r.actual] || r.actual}${r.stored ? ' (changed inside the CLI)' : ', its default'}.`;
}

/** Tell the form what the agent's transcript shows it running at, beside the level it was given (setThinking): the two can differ after a change made inside the CLI. */
export function setThinkingActual(container, stored, actual) {
    container._thinkingRan = actual ? { stored: stored || '', actual: String(actual) } : null;
    syncThinking(container);
}

/** Show the levels this type and model take; keep the choice when it is still offered, else fall back to Default and say so. */
function syncThinking(container) {
    const { wrap, select, note, ran } = thinkingParts(container);
    if (!wrap || !select) return;
    if (ran) ran.textContent = ranNote(container._thinkingRan);
    const agentType = container.querySelector('.acf-agent-type')?.value || 'claude';
    const typeLevels = agentType === 'terminal' ? [] : (container._thinkingLevels || []);
    const model = (container.querySelector('.acf-model')?.value || '').trim();
    const hit = (container._modelList || []).find(m => m.value === model);
    // a custom model (#5480) lists exactly the levels its owner ticked: none ticked means no level choice (a built-in model with no list takes every level the type has)
    const efforts = hit && hit.custom === true ? (Array.isArray(hit.efforts) ? hit.efforts : []) : (hit && Array.isArray(hit.efforts) && hit.efforts.length ? hit.efforts : null);
    const allowed = efforts ? typeLevels.filter(l => efforts.includes(l)) : typeLevels;
    if (!allowed.length) { wrap.hidden = true; if (note) note.textContent = ''; container.dispatchEvent(new Event('acf-synced', { bubbles: true })); return; } // (a summary of the form follows it showing or hiding)
    const wanted = container._thinkingWanted !== undefined ? container._thinkingWanted : select.value;
    select.innerHTML = `<option value="">Default</option>` + allowed.map(l => `<option value="${escapeAttr(l)}">${escapeHtml(LEVEL_NAMES[l] || l)}</option>`).join('');
    const keep = wanted === '' || allowed.includes(wanted);
    select.value = keep ? wanted : '';
    if (note) note.textContent = keep ? '' : `${LEVEL_NAMES[wanted] || wanted} is not offered for ${model || 'this model'}: back to Default.`;
    wrap.hidden = false;
    container.dispatchEvent(new Event('acf-synced', { bubbles: true }));
}

/** The form's thinking level: undefined when it was not chosen or given and so should not be sent, else "" (Default) or a level. */
export function thinkingValue(container) {
    const { wrap, select } = thinkingParts(container);
    if (!wrap || !select || wrap.hidden || container.dataset.acfThinkingSet !== 'true') return undefined;
    return select.value;
}

/** Give the form a level (from a saved config or the running agent); undefined or null forgets the choice. */
export function setThinking(container, level) {
    const { select } = thinkingParts(container);
    if (!select) return;
    if (level === undefined || level === null) { container._thinkingWanted = undefined; delete container.dataset.acfThinkingSet; select.value = ''; syncThinking(container); return; }
    container._thinkingWanted = String(level);
    container.dataset.acfThinkingSet = 'true';
    syncThinking(container);
}

/** Wire the select once per form: a user's choice is remembered and counts as set. */
export function wireThinking(container) {
    const { select } = thinkingParts(container);
    if (!select || select.dataset.wired) return;
    select.dataset.wired = '1';
    select.addEventListener('change', () => {
        container._thinkingWanted = select.value;
        container.dataset.acfThinkingSet = 'true';
        syncThinking(container);
    });
}
