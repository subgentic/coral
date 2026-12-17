// The phone's left and right swipe between agents (moved out of mobile.js, task #27340). A swipe that starts on a table or a code block that can still scroll that way scrolls it and
// does not change agent; at its edge, or off it, the swipe changes agent.
import { state } from './state.js';

export function initSwipeNavigation(isMobile) {
    let touchStartX = 0;
    let touchStartY = 0;
    let scrollers = []; // what the finger started on that scrolls sideways, as it was at the start: [element, scrollLeft, farthest scrollLeft]

    document.addEventListener('touchstart', (e) => {
        if (!isMobile()) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        scrollers = [];
        for (let el = e.target instanceof Element ? e.target : null; el && el !== document.body; el = el.parentElement) {
            if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) scrollers.push([el, el.scrollLeft, el.scrollWidth - el.clientWidth]);
        }
    }, { passive: true });

    document.addEventListener('touchend', (e) => {
        if (!isMobile()) return;
        if (document.body.classList.contains('popout-mode')) return;

        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;

        // Only detect horizontal swipes (dx much larger than dy)
        if (Math.abs(dx) < 60 || Math.abs(dy) > Math.abs(dx) * 0.7) return;

        // A swipe that starts on a table or a code block that can still scroll that way scrolls it (task #27340); at its edge, or off it, the swipe changes agent
        if (scrollers.some(([, at, far]) => (dx < 0 ? at < far - 1 : at > 1))) return;

        // Only swipe when viewing a live session and side panel is closed
        const liveView = document.getElementById('live-session-view');
        if (!liveView || liveView.style.display === 'none') return;
        const panel = document.getElementById('agentic-state');
        if (panel && panel.classList.contains('mobile-panel-overlay')) return;

        const sessions = state.liveSessions || [];
        if (sessions.length < 2) return;

        const currentId = state.currentSession?.session_id;
        const currentIdx = sessions.findIndex(s => s.session_id === currentId);
        if (currentIdx < 0) return;

        let nextIdx;
        if (dx > 0) {
            // Swipe right → previous agent
            nextIdx = currentIdx > 0 ? currentIdx - 1 : sessions.length - 1;
        } else {
            // Swipe left → next agent
            nextIdx = currentIdx < sessions.length - 1 ? currentIdx + 1 : 0;
        }

        const next = sessions[nextIdx];
        if (next && window.selectLiveSession) {
            window.selectLiveSession(next.name, next.agent_type, next.session_id, next.server);
        }
    }, { passive: true });
}
