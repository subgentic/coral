/* Proposal 8: detail pages own Back and their footer; global navigation returns
 * when the visible goal/task page goes away, including a resize to desktop. */
import { loadStyles } from './lazy_styles.js';
await loadStyles('phone_detail_chrome.css');
let queued = false;
function sync() {
    queued = false;
    const detail = innerWidth < 640 && [...document.querySelectorAll('.goal-main #goals-detail-title, .goal-review-desk-title #goals-detail-title, .team-task-page')].some(e => e.getClientRects().length);
    for (const item of document.querySelectorAll('.goal-phone-action')) { const hidden = innerWidth >= 640; if (item.hidden !== hidden) item.hidden = hidden; }
    for (const item of document.querySelectorAll('.goal-detail-head .goal-head-actions > .goals-close, .goal-detail-head .goal-head-actions > .goals-reopen, .goal-detail-head .goal-head-actions > .goals-start')) { const hidden = innerWidth < 640; if (item.hidden !== hidden) item.hidden = hidden; }
    for (const button of document.querySelectorAll('.task-jump-btn')) { const text = innerWidth < 640 ? button._phoneJumpLabel : 'Jump to agent'; if (text && button.textContent !== text) button.textContent = text; }
    document.body.classList.toggle('phone-detail-active', detail);
}
function schedule() { if (!queued) { queued = true; requestAnimationFrame(sync); } }
new MutationObserver(schedule).observe(document.body, {childList:true,subtree:true,attributes:true,attributeFilter:['hidden','style']});
window.addEventListener('resize', schedule);
schedule();
