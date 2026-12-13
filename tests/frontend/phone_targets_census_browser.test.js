// cdp-timeout: 300 (a scene-walking census: 65 to 115 s alone, past the runner's 120 s on a loaded machine, #9968)
// The phone touch-target census, part 1 of 2 (#6130): the agent screens, side panel, artifacts, history, board, workflows and jobs at 390 px with touch. See helpers/phone_census.js for what is checked.
require('./helpers/phone_census')('a', require('./helpers/phone_agents_mode').SOURCE);
