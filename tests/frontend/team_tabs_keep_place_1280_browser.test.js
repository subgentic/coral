// Team tabs keep the reader's place at 1280 (task #26990): see helpers/team_tabs_keep_place.js.
require('./helpers/team_tabs_keep_place.js')([1280, 800, false]).catch(e => { console.error(e); process.exit(1); });
