// Task #24554: the Inbox folders have one filter control, the Needs you menu, and one page-title style and place. helpers/page_controls.js (page_controls_pages: the other top-level pages; page_controls_team: a team's tabs).
require('./helpers/page_controls').run({ pages: ['inbox-needs', 'inbox-saved', 'inbox-goals', 'inbox-activity', 'inbox-chats', 'inbox-teams'], team: false });
