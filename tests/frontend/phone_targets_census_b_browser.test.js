// cdp-timeout: 300 (a scene-walking census: the 180 s default killed 1 of 10 runs at CPU x4, task #26247)
// The phone touch-target census, part 2 of 2 (#6130): the Inbox, Docs, analytics, update, settings, launch, create task, chat bubbles and toasts at 390 px with touch. See helpers/phone_census.js for what is checked.
require('./helpers/phone_census')('b', require('./helpers/phone_agents_mode').SOURCE);
