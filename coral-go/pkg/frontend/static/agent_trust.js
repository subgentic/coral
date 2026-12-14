/* New agent trust starts checked and follows folder edits. An explicit untick persists,
 * leaving trust to the CLI. Hidden through Coral Hub; loaded only with the dialog. */
import { isHub } from './server_base.js';
import { importOnce } from './import_once.js';

const { usesSuggestion } = await importOnce('./folder_suggestion.js');

const LABEL = 'Trust this folder: its settings and tools can run';

/** Put the tick under the Folder field of New agent (once). */
export function mountAgentTrust() {
    const dir = document.getElementById('launch-dir'), at = dir?.closest('.sv-row');
    if (!dir || !at || document.getElementById('launch-agent-trust-row')) return;
    const row = document.createElement('div'); row.id = 'launch-agent-trust-row'; row.className = 'launch-trust-tick'; row.hidden = true;
    const label = document.createElement('label'), box = document.createElement('input'), help = document.createElement('p');
    box.type = 'checkbox'; box.checked = true; box.className = 'check'; box.id = 'launch-agent-trust'; help.id = 'launch-agent-trust-help'; help.className = 'launch-trust-help';
    label.className = 'launch-trust-label'; label.append(box, document.createTextNode(LABEL));
    row.append(label, help); at.after(row);
    const sync = () => {
        const d = document.getElementById('launch-dir'), f = d?.value.trim() || '';
        box.dataset.trustFor = box.checked ? f : ''; // checked trust follows the folder; an explicit untick stays off
        row.hidden = isHub() || !f || usesSuggestion(d);
        help.textContent = box.checked ? 'On, ' + f + " will be trusted where the CLI already has settings. Agents may still ask; answer together in Needs you. Untick to leave trust to the agent."
            : 'Unticked: Coral leaves trust for ' + (f || 'this folder') + " to the agent's CLI, which may ask when it starts.";
    };
    box.addEventListener('change', () => { box.dataset.trustFor = box.checked ? (document.getElementById('launch-dir')?.value.trim() || '') : ''; sync(); });
    dir.addEventListener('input', sync); dir.addEventListener('change', sync); sync();
}
