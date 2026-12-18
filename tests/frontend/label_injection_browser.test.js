// #4853 (Security's sweep of how the dashboard renders labels a client or an agent controls): every string an API stores and
// the dashboard later shows is planted through the real API with markup in it, the pages that show it are opened, and
//  - a hook on every HTML sink (innerHTML, outerHTML, insertAdjacentHTML, createContextualFragment, DOMParser, document.write)
//    records any string that carries the planted markup UNESCAPED (a raw "<i data-pwn=..." tag, or a raw quote before
//    " data-pwn="), with the caller's stack: the sanitizer's own parse (vendor/purify) is not a finding, what it returns is;
//  - the page must hold no element carrying a data-pwn attribute at the end (an injected element: the dashboard's own
//    controls are found by their data-on-* attributes, so an injected one could press a button for the Operator).
// The payload closes the usual surrounding contexts first (textarea, title, style, select, a, button), then plants a tag, a
// double-quote attribute break, a single-quote attribute break and an image. A field the API refuses is a field that never
// shows (listed). A positive control proves the hook sees a raw sink: a string put through innerHTML on purpose is found.
//
// This suite is the planted pass; the tainted pass (phase 2: every shown text field of every API answer and live-feed message tainted)
// is label_injection_tainted_browser. The body they share is helpers/label_injection.js (task #27852: as one suite it ran 178-180 s).
//
// Expects CORAL_TEST_URL + CDP_PORT from the runner. Exit 0 / 1.
// cdp-timeout: 300 (a crawl of 22 pages: about 65 s alone, but 163 to 180 s at the stress mode's CPU x4, task #27852)
'use strict';

require('./helpers/label_injection').run('planted');
