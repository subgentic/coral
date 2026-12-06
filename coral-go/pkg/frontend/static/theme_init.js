/* Apply the saved theme before first paint (classic script, runs in <head>). Only dark, light and system are themes here: anything else (a name a hub stored, an old value) is not one, and a page with no saved choice
   starts dark (#23847; it followed the system's light or dark before, #15234), on this computer and on the Cloud Hub, its sign-in and connect pages included (#6087: a phone through the hub has no saved choice, and must never be left with no theme tokens). */
(function () {
    var mode = document.documentElement.hasAttribute('data-hub-page') ? 'cloud' : 'local'; // the hub's own pages (sign-in, connect a machine) say so on <html>: they follow the system too (#6094); this computer's own pages (the dashboard, its sign-in and password pages) do not
    try { var boot = document.getElementById('coral-boot'); if (boot) mode = JSON.parse(boot.textContent).mode || 'local'; } catch (_) {}
    var t = null;
    try { t = localStorage.getItem('coral-theme'); } catch (_) {}
    if (t !== 'dark' && t !== 'light' && t !== 'system') t = 'dark'; // no saved choice starts dark (#23847); a saved System still follows the system
    if (t === 'system') t = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    // The browser's own bar follows the page's light or dark (#10095): the colour is the theme's page colour, set again whenever the theme changes.
    function barColour() { return document.documentElement.getAttribute('data-theme') === 'light' ? '#f4f5f7' : '#0a0e14'; }
    // This script runs before the page's own theme-color meta is parsed, so the right one goes in first (the browser reads the first): a light theme's first paint does not flash the dark bar.
    var first = document.createElement('meta');
    first.setAttribute('name', 'theme-color'); first.setAttribute('content', barColour());
    if (document.head) document.head.insertBefore(first, document.head.firstChild);
    function paintBar() {
        var m = document.querySelector('meta[name="theme-color"]'); // the first one: the one above
        if (m) m.setAttribute('content', barColour());
    }
    // The launch notice's row (#14835): it is read after first paint, and arriving moved the page by its height. A browser that last saw it unseen kept a hint (a convenience only: the server's 409 gate is the authority), and its room is reserved
    // here, before first paint, until the notice fills it (launch_disclosure.js releases it). The hint is for this kind of screen (phone or not: a phone's window is not its final width while the head is read, so its screen counts too), whose notice is that tall; the hub's pages and a pop-out never get the notice.
    try {
        var hint = /^([pd])\|(\d{1,3})$/.exec(localStorage.getItem('coral-launch-notice') || ''), phoneScreen = window.innerWidth <= 600 || screen.width <= 600, room_px = '', unseen = false;
        try { unseen = JSON.parse(document.getElementById('coral-boot').textContent).launch_unseen === true; } catch (_) {}
        // The server says launch_unseen only when the notice will draw (#22033: unseen, the default is Auto, and a local agent exists), so a row is reserved only for a notice that comes, and is never given back for 'no agent'.
        // The hint is the height this browser last saw (for this kind of screen); with none, a typical height (#14935, 53 px on a phone, one line since the headline became 'Auto mode' (#17696); the notice's real height is kept as the hint once it is shown).
        if (unseen) room_px = hint && (hint[1] === 'p') === phoneScreen ? hint[2] : '53';
        if (room_px && mode !== 'cloud' && location.pathname.indexOf('/agent/') !== 0 && document.head) {
            var room = document.createElement('style'); room.id = 'launch-notice-room';
            // The notice sits just above the layout (after the sign-in banner, hidden until shown); on a phone's Inbox (#16460) it is in the pane under its heading, and so is the room
            var pane = phoneScreen && /^\/inbox(\/|$)/.test(location.pathname);
            room.textContent = 'html[data-launch-notice]' + (pane ? ' #group-table-view' : '') + ':not(:has(#launch-disclosure-banner)) ' + (pane ? '>.inbox-folder-toolbar{margin-bottom:' : '.layout{margin-top:') + room_px + 'px}';
            document.head.appendChild(room); document.documentElement.setAttribute('data-launch-notice', '1');
        }
    } catch (_) {}
    document.addEventListener('DOMContentLoaded', paintBar);
    new MutationObserver(paintBar).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
})();
/* The static prefix this page loaded from (/static/ or a versioned /static/b/<build>/).
   Scripts and tools that import app modules from outside the module graph (tests,
   devtools) import from here, so they share the page's module instances. */
try { window.__coralStatic = new URL('./', document.currentScript.src).pathname; } catch (_) { window.__coralStatic = '/static/'; }
/* Text size (Settings > Appearance, #23921): applied here, before first paint, as the theme is. It is this browser's (or this app's) own choice. In a browser it is a percentage of the root font size, so it multiplies the
   size the person's browser or phone already uses (100% is that size). In the Mac and Windows apps the window gives a native zoom (_coralAppZoom, cmd/coral-app), so text and layout grow together. text_size.js draws the controls. */
(function () {
    var STEPS = [90, 100, 115, 130, 150, 175], KEY = 'coral-text-size', root = document.documentElement, sheet = null, base = '';
    try { base = new URL('./', document.currentScript.src).href; } catch (_) {}
    function saved() { var v = 0; try { v = Number(localStorage.getItem(KEY)); } catch (_) {} return STEPS.indexOf(v) >= 0 ? v : 100; }
    var size = saved();
    function zooms() { return typeof window._coralAppZoom === 'function'; }
    function apply(changed) {
        var plain = size === 100;
        if (zooms()) { // a window opens at 100%: nothing is asked of it until there is a size to show
            if (changed || !plain) window._coralAppZoom(size / 100);
            if (plain) { root.removeAttribute('data-app-zoom'); root.style.removeProperty('--app-zoom'); } else { root.setAttribute('data-app-zoom', size); root.style.setProperty('--app-zoom', String(size / 100)); }
        } else {
            root.style.fontSize = plain ? '' : size + '%';
            if (plain) root.removeAttribute('data-text-size'); else root.setAttribute('data-text-size', size);
        }
        window.__coralScale = zooms() ? 1 : size / 100; // the number the dock and the terminal multiply by
        if (!plain && !sheet && base && document.head) { sheet = document.createElement('link'); sheet.rel = 'stylesheet'; sheet.href = base + 'css/text_size.css'; document.head.appendChild(sheet); } // its rules are not in the start's stylesheet
        if (changed) window.dispatchEvent(new CustomEvent('coral:text-size', { detail: { size: size } }));
    }
    function set(next) {
        if (STEPS.indexOf(next) < 0 || next === size) return;
        size = next;
        try { if (next === 100) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(next)); } catch (_) {} // a browser that keeps nothing: the size holds until the page goes
        apply(true);
    }
    function preview(by) { return typeof window.__coralPreviewZoom === 'function' && window.__coralPreviewZoom(by); } // an open HTML preview takes the app menu's zoom (artifact_zoom.js, task #24686)
    function step(by) { if (!preview(by)) set(STEPS[Math.max(0, Math.min(STEPS.length - 1, STEPS.indexOf(size) + by))]); }
    // scale: how many times larger the page's text is than its layout's pixels expect (1 under a native zoom, which shrinks those pixels itself)
    window.__coralTextSize = { steps: STEPS, get: function () { return size; }, set: set, step: step, reset: function () { if (!preview(0)) set(100); }, scale: function () { return zooms() ? 1 : size / 100; } };
    apply(false);
    // text_size.js (the sign-in notice's one line; the Settings picker imports it itself) is loaded at the first touch or key, as a module of the page (the same file importOnce serves).
    var loaded = false;
    function load() { if (loaded || !base || !document.head) return; loaded = true; var m = document.createElement('script'); m.type = 'module'; m.src = base + 'text_size.js'; document.head.appendChild(m); }
    if (size !== 100) { if (window.requestIdleCallback) window.requestIdleCallback(load, { timeout: 1500 }); else setTimeout(load, 1500); } // a larger or smaller text has controls to place (the sign-in notice's one line opens on a tap)
    window.addEventListener('pointerdown', load, { once: true }); window.addEventListener('keydown', load, { once: true });
    window.addEventListener('sto' + 'rage', function (e) { if (e.key === KEY && saved() !== size) { size = saved(); apply(true); } }); // another window of this browser
    // The Mac app has no browser around it (and a View menu with the same keys), so Cmd with + - 0 is Coral's there; in a browser, and in an app with no zoom of its own to call (the Windows window zooms itself), those keys stay the window's.
    if (window.__CORAL_APP__) window.addEventListener('keydown', function (e) {
        if (!zooms()) return;
        var mac = /Mac/.test(navigator.platform || '');
        if (!(mac ? e.metaKey : e.ctrlKey) || (mac ? e.ctrlKey : e.metaKey) || e.altKey) return;
        var k = e.key, by = k === '+' || k === '=' ? 1 : k === '-' || k === '_' ? -1 : 0;
        if (!by && k !== '0') return;
        e.preventDefault(); e.stopPropagation();
        if (by) step(by); else set(100);
    }, true);
})();
/* Row size (#24206): device-local and ready before the first list paints. */
(function () {
    var value = 'normal';
    try { if (localStorage.getItem('coral-row-size') === 'compact') value = 'compact'; } catch (_) {}
    document.documentElement.setAttribute('data-row-size', value);
})();
