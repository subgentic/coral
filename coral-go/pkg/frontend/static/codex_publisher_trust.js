import { reasonOf } from './request_json.js';
import { showToast } from './utils.js';
import { loadStyles } from './lazy_styles.js';

await loadStyles('codex_publishers.css');

const node = (tag, text, cls = '') => { const e = document.createElement(tag); e.textContent = text; e.className = cls; return e; };
const endpoint = '/api/system/codex-trust-hooks';

async function changePublisher(id, trust) {
    const r = await fetch(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publisher: id, trust_publisher: trust }) });
    const data = await r.json();
    if (!r.ok) throw new Error(await reasonOf(data, 'Could not save trusted publishers'));
    return data;
}

function publisherRow(p, card, saved) {
    const row = node('div', '', 'codex-publisher');
    row.append(node('strong', p.name), node('p', `Source: ${p.id}`, 'sv-help'));
    row.append(node('p', `Trust applies to hooks in any repository from ${p.id}.`, 'sv-help'));
    if (p.sources?.length) row.append(node('p', p.sources.join(' · '), 'sv-help'));
    if (card && p.trusted) {
        row.append(node('p', 'Trusted for future launches, wakes and restarts. Answer the current review to continue.', 'cni-context-text'));
        return row;
    }
    const button = node('button', p.trusted ? `Remove trust for ${p.name}` : `Always trust hooks from ${p.name}`, 'btn');
    button.type = 'button'; button.dataset.publisher = p.id;
    button.addEventListener('click', async () => {
        button.disabled = true;
        const panel = row.closest('.codex-publishers');
        try {
            const status = await changePublisher(p.id, !p.trusted);
            if (card) {
                button.replaceWith(node('p', 'Saved for future launches, wakes and restarts. Answer the current review to continue.', 'cni-context-text'));
            } else {
                saved(status);
                [...panel.querySelectorAll('button')].find(b => b.dataset.publisher === p.id)?.focus();
            }
        } catch (e) { button.disabled = false; showToast(e.message, true); }
    });
    row.append(button);
    return row;
}

// Called by the existing lazy card helper. A grant saves only that source;
// it never presses Codex's Trust all or answers the current prompt.
export function drawPublisherTrust(card, prompt) {
    const offers = (prompt?.hook_publishers || []).filter(p => p.sources?.length);
    const sig = JSON.stringify(offers);
    if (card._publisherSig === sig && (!offers.length || card.querySelector('.codex-publishers'))) return;
    card._publisherSig = sig;
    card.querySelector('.codex-publishers')?.remove();
    if (!offers.length) return;
    const host = node('section', '', 'codex-publishers');
    host.setAttribute('aria-label', 'Trust plugin publishers');
    host.append(node('p', 'Always trusting a publisher lets its current and future plugin hooks run outside the sandbox. Other publishers still ask.', 'cni-context-text'));
    offers.forEach(p => host.append(publisherRow(p, true)));
    card.querySelector('.cni-foot')?.before(host);
}

export function renderPublisherSettings(host, status) {
    host.replaceChildren(node('h4', 'Trusted plugin publishers', 'sv-heading'), node('p', 'Only publishers you add are trusted. Their plugin updates may run hooks outside the sandbox. Publisher identity comes from its GitHub source.', 'sv-help'));
    const list = Array.isArray(status.publishers) ? status.publishers : [];
    if (!list.some(p => p.trusted)) host.append(node('p', 'No publishers trusted.', 'sv-help'));
    for (const p of list) host.append(publisherRow(p, false, next => renderPublisherSettings(host, next)));
    if (!list.length) host.append(node('p', 'Install a plugin from a GitHub marketplace to add its publisher. Other sources keep their normal hook review.', 'sv-help'));
}
