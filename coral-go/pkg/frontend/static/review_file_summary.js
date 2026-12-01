// Complete review filenames on one line; the count and remaining-file total never shrink.
import { el } from './dom_el.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('review_file_summary.css');
class ReviewFileSummary extends HTMLElement {
    connectedCallback() {
        this.fit = () => {
            if (!this.clientWidth) return;
            const names = [...this.querySelectorAll('.review-file-name')], more = this.querySelector('.review-file-more');
            for (const name of names) name.hidden = false;
            more.hidden = true;
            let shown = names.length;
            while (shown && this.scrollWidth > this.clientWidth + 1) {
                names[--shown].hidden = true;
                more.textContent = `+${names.length - shown} more`; more.hidden = false;
            }
        };
        this.observer = new ResizeObserver(this.fit); this.observer.observe(this);
        document.fonts.ready.then(() => { if (this.isConnected) this.fit(); });
    }
    disconnectedCallback() { this.observer?.disconnect(); }
}
if (!customElements.get('coral-review-file-summary')) customElements.define('coral-review-file-summary', ReviewFileSummary);
export function reviewFileSummary(names) {
    const root = el('coral-review-file-summary', 'review-file-summary');
    const label = `${names.length} to review: ${names.join(', ')}`;
    root.title = label; root.setAttribute('aria-label', label);
    root.append(el('span', 'review-file-count', `${names.length} to review:`));
    const files = el('span', 'review-file-names');
    names.forEach((name, i) => files.append(el('span', 'review-file-name', `${i ? ', ' : ''}${name}`)));
    const more = el('span', 'review-file-more'); more.hidden = true;
    root.append(' ', files, ' ', more); return root;
}
