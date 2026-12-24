/* Platform detection — single source of truth for runtime environment.
   Replaces scattered __CORAL_APP__ checks and navigator.userAgent sniffing.

   NOTE: platform.isNative is a UX hint, not a security boundary.
   Auth decisions must use server-side checks (auth.IsLocalhost middleware),
   not client-side platform flags. */

export const platform = {
    isNative:  false,
    get isBrowser() { return !this.isNative; },
    isMacOS:   false,
    isWindows: false,
    isLinux:   false,

    // Webview engine: 'browser' | 'wkwebview' | 'webview2'
    engine: 'browser',

    // Capability flags — what the runtime supports reliably.
    // Modules check capabilities, not platform names. This way a fix for
    // WKWebView automatically applies if WebView2 has the same issue.
    capabilities: {
        resizeObserver:   true,   // false in WKWebView (some versions)
        inputEvents:      true,   // false in WKWebView (use keyup fallback)
        layoutOnDisplay:  true,   // false in WKWebView (needs rAF reflow)
        externalLinks:    true,   // false in all native (intercept -> system browser)
        nativeTitlebar:   false,  // true in all native (drag regions, traffic lights)
    },

    init() {
        this.isNative  = !!window.__CORAL_APP__;
        this.isMacOS   = navigator.platform?.includes('Mac');
        this.isWindows = navigator.platform?.includes('Win');
        this.isLinux   = navigator.platform?.includes('Linux');

        if (this.isNative) {
            this.capabilities.externalLinks  = false;
            this.capabilities.nativeTitlebar = true;

            if (this.isMacOS) {
                this.engine = 'wkwebview';
                this.capabilities.inputEvents    = false;
                this.capabilities.layoutOnDisplay = false;
                this.capabilities.resizeObserver  = false;
            }
            if (this.isWindows) {
                this.engine = 'webview2';
                // WebView2 is Chromium-based, so most things work.
                // Add capability flags here as issues are discovered.
            }
        }
    }
};

/** True when nothing of Coral is on screen. A browser reports it with document.hidden. The desktop app does not trust that
 *  (WKWebView can say hidden for good, #28008): its shell sets window.__coralAppVisible = false while the window is minimised,
 *  closed to the tray or fully covered, and true again when it shows (the coral:app-visibility event, task #28949). Until the
 *  shell says anything the window counts as visible, so a shell without the signal polls as it always did. */
export function pageHidden() {
    if (typeof document === 'undefined') return false;
    if (platform.isNative) return typeof window !== 'undefined' && window.__coralAppVisible === false;
    return !!document.hidden;
}
