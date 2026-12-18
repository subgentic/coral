# Needs you v19: regression check replacements (#22094)

The Orchestrator's 2026-11-28 08:52 ruling makes v19 authoritative and permits retiring old inline file-row placement checks. No suite is removed. Each named suite still runs against the real Inbox. This map describes retired checks, not passing test results; see the run logs for verdicts.

| Retired check | Replacement proof |
| --- | --- |
| inbox_one: first group must be a table | Named Needs you ledger and one row per pending request in inbox_one. |
| inbox_one: Item/CLI/Folder/Team/Goal/Waiting/Actions column headings | Ledger row identity, team, timestamp and action ownership in inbox_one; goal link in flat grouping. CLI/folder columns are absent from v19. |
| inbox_one: old title/count row and exact old font scale | Phone title/Select header in inbox_one and needs_ledger; current typography scale in inbox_one. |
| inbox_needs_toolbar: kind pills and phone native select | All/Unread/Questions quick views plus separate real Kind menu; Permission/Needs input filtering retained in the same suite. |
| inbox_needs_toolbar: visible Sort field in Waiting on you | Ledger's pinned-prompt/newest-group order in needs_ledger; facet filtering, persistence and clear-all retained in the toolbar suite. |
| inbox_needs_v3: two-row phone toolbar | One phone title/count/Select row, count-triggered tools, named robot/44px targets and unclipped quick views in the same suite. |
| inbox_needs_rows_v3: identical page x for all rows across groups | Separate icon/title/check and timestamp per grouped row in the same suite; nested group indentation is intentional. |
| inbox_needs_rows_v3: permission Dismiss and no kebab | Permission Dismiss absence plus phone More ownership in needs_ledger; permission allow/deny remain owned by inbox_answer. |
| inbox_needs_rows_v3: amber old-age triangle | Explicit source timestamp and muted, short elapsed time in the same suite. v19 omits the triangle. |
| inbox_needs_rows_v4: grey one-line Goal/Task chips | Goal identity in its group and an actual task link in row metadata, containment, choice collapse and task navigation in the same suite. |
| inbox_needs_rows_v4: two-line question clipping | Full question body availability in needs_ask_expand and needs_ask_preview. |
| needs_agent_actions: Item/Actions columns, missing-details subtitle | Explicit permission status, readable separated body, terminal action and asynchronous answers before/after fields in the same suite. |
| needs_agent_actions: permission Dismiss fallback | Explicitly removed by v19; permission owner choices and terminal remain, with absence checked in needs_ledger. |
| needs_agent_ask_expand: mixed table headers/four-line preview | One asker, metadata above full numbered question, fifth step available and no overflow; all retry/empty/caching/source/keyboard/focus/turnover assertions retained. |
| needs_ask_expand: board-question preview and Show all/less | Complete separate question bodies, numbered lines, no repeated address/cut marker, readable measure/no overlap and real Enter/Space group folding with focus retained. Agent asynchronous expansion is retained separately. |
| needs_ask_subjects_inline: 20px chips and Question-word placement | Real task links beneath the question and parent goal identity/Open goal action, aligned and contained, in the same suite. |
| needs_computer_chip: phone chip/desktop column | Source-qualified metadata for both mixed kinds and same-named agents, with containment at 1280/390/320, in the same suite. |
| needs_computer_chip_long: ellipsis and chip title | Complete wrapped computer name and asker text kept inside the row, separate from time, at 320/390 and 100/200%, now in needs_pill_chip_long (the duplicate suite was removed, task #27570). |
| needs_card_rows: inline Approve always shown | One named file opener at rest; decisions reached in the viewer in needs_actions_b. |
| needs_card_rows: action footer/right-edge geometry | File hover has no geometry/action movement; long answer controls wrap and remain contained at 100/200%, in the same suite. |
| needs_actions_b: inline Approve/Request changes positions | File opener reaches the actual viewer Approve/Request changes, with enabled state and phone targets, in the same suite. |
| needs_actions_b: inline More menu with note/Deny/copy | Viewer More retains Approve with a note, Refuse and Copy version ID, checked in the same suite. |
| needs_actions_b: old Deny fill colour | Old row control no longer exists; Refuse is the current viewer action. Its appearance remains owned by artifact review CSS, not the ledger. |
| needs_actions_b: single-row Dismiss menu and named toast | Select one file → Dismiss writes one ignore decision and offers Undo, in the same suite; stale-read Undo covered in needs_bulk_dismiss_undo. |
| needs_actions_b: Save for later on row | No Save path appears in v19's desktop, phone, Select or menu states, or the current viewer. Reported to Orchestrator in board286326 for an Operator follow-up; no new control added. |
| inbox_goal_groups: main-list star button target/overlap | File opener accessibility/44px and grouped geometry in needs_ledger/inbox_phone_cards; Star is exercised in the unchanged agent tab and existing Artifacts owner. |
| inbox_goal_groups: pinned section and goal-less inline pin metadata | Source-qualified goal/Direct groups, all 13 producer documents retained, and full goal identities in the same suite. v19 has no pinned section. |
| inbox_goal_groups: main-list star must not open viewer | Current file opens viewer; retained Star owner writes on Waiting on an agent and Artifacts, independent of file opening. |
| inbox_goal_groups: pinned file ARIA/first-line timing at 200% | File opener identity/version and source-specific New state in the same suite; small-screen identity/containment in inbox_phone_cards and needs_computer_chip_long. |
| inbox_goal_groups: source-qualified main-list star write | Same m2 PUT route checked through existing Artifacts star at 1280; agent-tab Star remains tested. |
| inbox_phone_cards: chat bubble paint/radius/tint/12px inter-card gap | Grouped ledger file/icon/word containment at six viewport/theme/text combinations, including 200%, in the same suite. |
| inbox_phone_cards: Goal/Task/Closes goal pills and old version-line layout | Parent goal number/title plus real file name/version; complete review question retained in viewer Details. v19 omits those pills. |
| inbox_phone_cards: old footer button geometry | Named 44px file opener and separate glyph; one tap still reaches viewer and unread attention drops while both files remain. |
| inbox_phone_cards: Group by checkbox inside Filters | Reachable 44px shared Group by button inside count-triggered tools in the same suite. |
| inbox_phone_cards: long press on Goal chip | Header Select → file checkbox → one selected → Clear, in the same suite; v19 explicitly uses Select and has no file goal chip. |

Selectors alone changed in count, paging, filter-empty, live-announcement, alerts, bulk Undo, bulk partial-selection and welcome Dismiss/Undo/Restore suites; their existing behavior assertions remain. No waiver of the combined 68-suite run, census/golden, current static checks or reviewer verdict is implied.

- `needs_full_width`: Orchestrator ruling 2026-11-28 09:05: approved v19 supersedes #18358; assert the 880px cap at all three desktop widths.


FD6's `needs_e*` onward per-check migration map (28 suites):
coral://artifacts/7e68dddc38d2ee45b2d1e8185f98174c99a7dc348797d934bf0174a7613437de.
Its open questions were ruled on by the Orchestrator at 09:05 on 2026-11-28:

| Prior check / concern | Current behavior proof |
| --- | --- |
| Late-source append order | Approved newest-first order; `needs_order_stable` retains held-pointer stability. |
| Search results inside folded groups | Search forces matching groups open; fold preferences remain for clearing search. |
| Completed-goal notice title | Its actual goal title replaces the generic goal number. Grouping can wait. |
| Decided-file Got it placement | Decided files have Dismiss on hover/phone menu and bulk Dismiss; existing ignore owner retained. |
| Phone selection by body tap | Check-only selection is approved; body still opens the item. |
| Team-page bulk approval confirms | Restored to `needs_phone_rows`: unopened two-file confirmation, Keep writes nothing, confirm sends one request per file. |
| Phone file height | Compact avatar/New metadata grid; designer checks latest screenshots at resubmission. |


Additional v3 manifest migrations:

| Suite | Preserved proof / retired placement |
| --- | --- |
| needs_toast_over_rows | Live waiting updates do not duplicate a visible Needs row with a toast; another page still announces it. Selectors only. |
| needs_row_stale_no_tab_switch / needs_row_stale_two_waiting | Completed wait leaves promptly under a resting pointer; other waiting row remains. Selectors only. Both are now variants of needs_row_stale_two_waiting (task #27570). |
| needs_row_opens_chat | One click opens correct chat without changing saved Terminal view; agent markup remains literal in row, card and toast. Selectors only. |
| needs_welcome_title | All five welcome titles remain above descriptions and inside their rows. Old table cell placement removed. |
| needs_row_title_whole | Agent identity and question both retain their full widths; identity is now the metadata line. |
| needs_you_waiting_for_open | First-paint snapshots retain no misleading empty Waiting-for column. Ledger has no such column. |
| needs_save_later | Orchestrator09:32: owned and migrated on #22132, layered on this head; released together. Not a #22094 pass claim. |
| needs_star_room / needs_star_slot | Orchestrator09:32: Star geometry moves to Saved (#22108), since v19 has no main-list Star. Existing behavior must remain covered there. needs_star_room was removed as a duplicate (task #27570); needs_star_slot runs its dark 1280/390 cases. |


**Operator amendment via Orchestrator09:33 (supersedes09:32 above):** Save for later is now part of #22094; FD6's #22132 code and layout fixes are integrated. `needs_save_later` remains FD6's migration on this combined head. `needs_star_room` and `needs_star_slot` now keep their text-range overlap/containment checks against the desktop Save hover icon and phone More target. Main-list Star placement is retired; Save behavior is proved by both Save suites. The new `needs_save_later_icon` is an extra gate suite beyond QA's133.

| needs_select_phone / needs_select_dismiss | Header Select replaces table toggle; per-row 44px checks, shift-range selection, bulk Dismiss/Undo, Clear and Escape preserved. |
| needs_sticky_actions | Ledger summary replaces toolbar-mounted bar; visible top-of-workspace and no observer accumulation assertions preserved. |
| needs_skills / needs_skill_approve | Skill title/version, publisher sanitization, Review navigation and no-scripts-only confirm retained on ledger rows; folded groups opened for inspection. |
| needs_retained_wait | Phone ledger selector replaces mailed table class; retained explanation/count/no-repeat-dismiss/source routing unchanged. |
| inbox_review_team_column: sortable Team column and its order (#14142) | The v19 ledger has no columns or sort; the suite still proves each review row, local and remote, names its team (and the Laptop computer) on the row, at 1280 and 390 with no horizontal overflow. |
| inbox_welcome_counts: All N and per-kind pill counts, 'Getting started \u00b7 N' heading (#20067) | Folder, badge and drawer counts (5, then 6 with two waiting, then 4) and the '5/4 other items' group head in the same suite. |
| hub_read_tags: bulk Mark unread through the `.dt-bar` More menu | The ledger bulk bar offers Mark as read (still bulk here, both files tagged read through the Hub's read-only tags route); Mark unread is each row's own button, pressed on both files in the same suite, which then expects both tags gone. |
| inbox_sent_back: a file waiting on the Operator keeps a For review kind label and a default (non-primary) Approve button on its row (#17450) | v19 file rows carry no row Approve and no kind label; the suite still proves the quiet row has no chip, never a blue Approve, and the sent-back row's chip, agent line and asked-for line on the other tab. |
| inbox_trust_group: the trust card's primary button is 44px tall at every width | The ledger's desktop control height is 30px by design (needs_ledger.css `--needs-control-height`); the suite keeps 44px at 390 and still checks the card's folder, agent count and lasting-grant text. |
| inbox_no_team: Approve and Changes buttons on the Needs you row | v19 file rows open the viewer and carry no row decisions; the same suite opens the no-team file and requires the viewer's Approve, Request changes and comment controls. |
| `inbox_answer` phone: choices start at the footer left (<= 28 px) and the row is the screen width minus 56 | the ledger row aligns its choices under the title (<= 56 px) and they fill the action line (row at least the screen width minus 140); the `inbox_answer` assert keeps the room rule |

Remaining twenty-suite migration (test-only `c739366101`, integrated as `946af109b2`):
coral://artifacts/9ed62eb29a59816f72fc822b17137d4a16a8f7abd4f904ba1e001ec7cd52311b.
Its table lists every retired placement and retained behavior. The Orchestrator's
10:07 ruling keeps permission/trust Dismiss and retained-wait Remove in hover
controls and the phone menu; those actions are restored, not retired. The designer's
10:07 ruling keeps file icons and side metadata aligned to the title's top line;
`needs_row_top` and `needs_rows_compact` retain their top-alignment checks. Real
44px touch hit areas and robot/filter alignment remain product requirements.


Reviewer follow-ups (#22280), recording the test-only migrations in #22245 and #22240:

| Retired check | Replacement proof / scope |
| --- | --- |
| inbox_focus: old focused-card accents and coloured file tiles | v19 has no equivalent card accents/tiles. Title-over-metadata contrast remains checked at 1280/390 in both themes (#22240). |
| inbox_question_row: runtime left of choices, choices and More on one footer line | v19 metadata sits above the choices. The same suite keeps whole question once, named choices, Dismiss/More ownership, command and answer non-overlap, clipping-dependent Yes and unconditional No. |
| inbox_subject_links: Goal/Task chips on every row and old inline goal chip keyboard target | Goal is the group heading with Open goal (phone More); task remains the metadata link. The suite keeps real in-Inbox navigation, keyboard, focus after redraw, no answer/read writes and phone target checks. Focus/target product faults were retained, then fixed by #22262. |
| inbox_footer_v4: one shared left/right footer and phone mail renderer | The same suite checks every row kind, enabled owner choices below its text and contained in its row, both widths/themes; file decisions live in the viewer. Agent-only phone choices retain 44px, containment, no nested button and no sideways overflow checks. |
| inbox_footer_v4: four-line ellipsis, Show all/less placement | v19 exposes the full numbered question, including its last line. Full text replaces a preview expansion control. |
| inbox_footer_v4: Copy for an agent plain header action, zero-count kind pills, Request changes native tooltip and neutral Closes goal chip styling | Those old header/row controls and chip are absent from v19. Current permission, question and goal owner labels and row containment remain covered; this migration makes no equivalent cosmetic claim. |
| hub_inbox_search_hidden, inbox_away, inbox_team_label_link, inbox_search_leaves, inbox_review_approve_once, inbox_ignored_real, inbox_comment_row: old table/row opener selectors | Ledger rows/file names replace table cells. Search exclusion, redraw stability, team links, exact-once review, real ignored state, and comment/quote behavior stay asserted. Missing comment/quote product behavior was retained and fixed by #22262. |
| inbox_states_design: row earlier-versions link and anchored non-modal popover, three entries, Compare/Latest placement and Escape dismissal (#22275) | The ledger displays the visible current `version 3` beside the file name. Earlier-version access moves to the file viewer, covered by inbox_review_versions; popover anchoring and its old row placement are retired without an equivalent geometry claim. |
| ui_words: phone sidebar status line (#22275) | Sidebar v2 has no phone status line. The status mark's title and agent row's accessible name retain sentence-case state wording in ui_words. |
