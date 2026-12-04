/* The Inbox tab where a hub serves the dashboard (moved out of inbox_tab.js, task #24151: off the start path; no behaviour change): the hub's /inbox page in a frame, made the first time the tab is shown, and kept after. */
import { markReady } from './ready.js';

const INBOX_URL = '/inbox';

export function showInboxFrame(view) {
    if (document.getElementById('inbox-frame')) return;
    // Made here, not in the page: a page that never shows the tab (a hub visit that stays on Agents) carries no empty frame.
    const frame = document.createElement('iframe');
    frame.id = 'inbox-frame';
    frame.className = 'inbox-frame';
    frame.dataset.coralHook = 'inbox-frame';
    frame.setAttribute('aria-label', 'Inbox'); // a title would be a tooltip over the content
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('allow', ''); // no camera, microphone, geolocation or other powerful features
    frame.addEventListener('load', () => markReady('hubFrameLoaded'), { once: true }); // window.__coralReady (#12124)
    frame.setAttribute('src', INBOX_URL);
    view.append(frame);
}
