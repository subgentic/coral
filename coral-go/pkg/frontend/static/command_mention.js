/* /command mention autocomplete for the command input textarea */

import { importOnce } from './import_once.js';
import { state } from './state.js';
import { isDropdownVisible as isFileMentionVisible } from './file_mention.js';
import { createMentionList, findTriggerStart } from './mention_list.js';

// results, selection and the position of the '/' live on the shared list (mention_list.js).
const list = createMentionList({ dropdown: 'command-mention-dropdown', item: 'command-mention-item' }, { onInput: e => onInput(e), onPick: i => selectItem(i) });

export function initCommandMention() {
    const input = document.getElementById("command-input");
    if (!input) return;
    list.mount(input);
}

async function onInput(e) {
    // Skip if file mention dropdown is active (mutual exclusion)
    if (isFileMentionVisible()) return;

    const input = e.target;
    const text = input.value;
    const cursor = input.selectionStart;

    // Find the '/' that starts the current command mention
    const beforeCursor = text.slice(0, cursor);
    const idx = findTriggerStart(beforeCursor, '/');

    if (idx === -1) {
        list.hide();
        return;
    }

    const { fuzzyFilter, highlightParts, reminderCommands } = await importOnce('./command_mention_match.js');
    if (input.value !== text || input.selectionStart !== cursor || isFileMentionVisible()) return;
    list.start = idx;
    const query = beforeCursor.slice(idx + 1); // text after '/'

    const filtered = fuzzyFilter(reminderCommands(state.currentCommands, state.currentSession), query);
    list.results = filtered;

    if (list.results.length === 0) {
        list.hide();
        return;
    }

    list.selected = 0;
    renderDropdown(query, highlightParts);
}

function renderDropdown(query, highlightParts) {
    if (!list.el || list.results.length === 0) {
        list.hide();
        return;
    }

    list.show(list.results.map(cmd => ({
        sep: ' ',
        cells: [
            { cls: 'cmd-name', parts: highlightParts(cmd.command, query) },
            { cls: 'cmd-desc', parts: [cmd.description || ''] },
        ],
    })));
}

function selectItem(index) {
    const input = document.getElementById("command-input");
    if (!input || index < 0 || index >= list.results.length) return;

    const cmd = list.results[index];
    const text = input.value;
    const cursor = input.selectionStart;

    if (cmd.reminders) {
        const start = list.start;
        list.hide();
        importOnce('./command_mention_match.js').then(m => m.openReminderCommand(input, start, cursor));
        return;
    }
    // Replace /query with the full command
    const before = text.slice(0, list.start);
    const after = text.slice(cursor);
    input.value = before + cmd.command + " " + after;

    // Position cursor after the inserted command + space
    const newPos = list.start + cmd.command.length + 1;
    input.selectionStart = input.selectionEnd = newPos;
    input.focus();

    list.hide();
}

