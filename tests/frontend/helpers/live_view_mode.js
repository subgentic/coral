'use strict';

// A CDP expression. Await it before checking the view or selecting another
// agent. Import the dashboard's own module, including its versioned base.
function viewModeJs(mode) {
    return `import((window.__coralStatic || '/static/') + 'live_view_mode.js').then(m => { m.setLiveViewMode(${JSON.stringify(mode)}); return true; })`;
}

module.exports = { viewModeJs };
