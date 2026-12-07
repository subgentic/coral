/* The Docs button (task #24946, the Operator: "just make it say docs and put these link outs on most pages in automations and queues since they are more complicated"). One helper, so every view that has it
 * draws the same markup and names the same action: `docsButton('playbooks')` is a button that says Docs, is named "Docs: Playbooks" and opens that page in the in-app Docs. It sits at the right of a view's
 * header, beside More (Automations: page_header.js's `docs` option; Queues: the title row). Which topic a view opens is the view's own call, listed where it is drawn (automations.js FOLDER_DOCS, queue_tab.js). */
import { go } from './nav.js';
import { registerActions } from './actions.js';

/** A topic's name as a reader says it, for the button's accessible name: "Docs: Playbooks". */
export const DOCS_PAGE_NAMES = {
    playbooks: 'Playbooks',
    'scheduled-jobs': 'Scheduled jobs',
    workflows: 'Workflows',
    'resource-queue': 'Resource queue',
    'merges-view': 'Merges',
};
const nameOf = id => DOCS_PAGE_NAMES[id] || (id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, ' '));

/** The Docs button for the page `id` (an agent_docs name without .md). */
export function docsButton(id) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-icon docs-link-btn';
    const i = document.createElement('span'); i.className = 'material-icons'; i.setAttribute('aria-hidden', 'true'); i.textContent = 'menu_book'; // the Docs tab's own icon (nav_tabs.js); the Operator: "make it a docs icon"
    b.append(i);
    b.setAttribute('data-on-click', 'docs-link-open'); // the action's name spelled out where the markup is made (action_census)
    b.setAttribute('data-docs-topic', id);
    b.setAttribute('aria-label', `Docs: ${nameOf(id)}`);
    b.title = `Read about ${nameOf(id).toLowerCase()} in the Docs`;
    return b;
}

registerActions({ 'docs-link-open': el => { const id = el.dataset.docsTopic; if (id) go({ view: 'docs', id }); } });
