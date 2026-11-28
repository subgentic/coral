# Needs you v19: retired checks of the 16 Inbox/ask suites (task #22234)

The Orchestrator approved this plan (2026-11-28 20:11): Approve, Refuse, earlier versions, Restore and the older-version settle move onto the viewer; only row-only asserts the v19 mock does not draw are dropped. No suite is removed. This map describes retired checks, not passing results.

| Suite: retired check | Replacement proof |
| --- | --- |
| inbox_review_decisions: Deny and Dismiss as words on a file row, "Deny x?" dialog, focus on the next row | Refuse (the viewer's final no) opens "Refuse x?" with the reason box, Cancel sends nothing, Refuse sends a deny with the reason, the row leaves and the scroll place is kept. Dismiss is the selection bar's, with Undo. The hidden-character name is written out on the row and in the dialog title. Focus-on-next-row after a viewer decision is not asserted: the viewer owns the focus. |
| inbox_review_versions: "N earlier versions" link in the row, the version list (v1 to v4, Open, Restore with its confirm, "Sent to <agent>") | Replaced (#22258): the link is in the viewer header (`.artifact-review-earlier`, `artifact_review.js`); the same list checks run from it. The v19 row has no link, and the suite asserts that. |
| inbox_review_versions: Approve on the row | Open the newest version in the viewer and press Approve: one review for the newest, the three earlier versions settled through the tags route, a failing settle is reported and that version stays. |
| inbox_review_from: "from <agent>" and the Team cell on every file row | Rows are named files; the opened item still says "from Lead Developer · team". The row's sender and team return with task #22225 (team and computer on file rows); the sender is not in the v19 mock. |
| inbox_row_selection: cells of a row are not selectable | The ledger opens a file from its name button, so a selection over the rows does not stop the click; a selection inside the list is cleared by a redraw, and a real click opens the file. |
| inbox_group_mode: Group by in the Filters panel with None, Goal, Goal and task; task headings | Needs you shows "Group by: Goal / None" in the toolbar line (desktop). "Goal and task" and task headings are gone (ruling #287703). Default is Goal; the choice is kept; the old keys read as before. The phone draws no Group by menu: goal headings are asserted by default. |
| ask_subject_links: row says "Goal #7 · Task #12" with titles in a tooltip | The goal is its group's heading ("#7 Ship the beta"); the row names the task as a link ("task #12 <title>"). The dialog links are unchanged. |
| inbox_answer_long_labels: table cell and `.dt-box` bounds | The choices are inside the ledger row's body and the row does not scroll sideways. |
| inbox_phone_edge: table row at 12 px, text at 29 px, bottom divider, bordered desktop table | Ledger list card at 12 px (13 with its border), text and icon at 25 px, top divider, desktop list inset from the sidebar and the right edge. Saved is one bordered card inset from both edges. |
| inbox_phone_no_tabs: one-pixel page title under the top-bar name | The top bar names the folder in the ledger's phone title and the page draws no second title. |
| inbox_phone_search_full_width, inbox_rail_search: Needs you search on a phone | v19 gives Needs you on a phone no search; the same checks run on Goals (full width) and Tasks (one box, not the sidebar's). |
| inbox_items, inbox_phone_edge, inbox_phone_keyboard, inbox_phone_search_full_width: Tasks folder | The Tasks tab is out (task #22109); these suites turn it on through `helpers/tasks_tab.js`. inbox_phone_keyboard opens folders from the phone drawer. |
| inbox_panel: Saved rows as table cells | Saved rows are `.sl-row` with the name button `.sl-name`. |
