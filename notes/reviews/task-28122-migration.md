# Task 28122: desktop Teams gate migration

Original base: release/v2153 at 3675f8c602; rebased onto a60eeccabb (includes the separate #28123 Inbox baseline correction). Branch: frontend-28122.
Implementation head: 06dd91ed04.
Status: validation complete; ready for independent QA Reviewer 2 and UI Accessibility review.

The desktop Agents switch stays removed. Desktop fixtures open real Teams rosters using their fold controls. The phone Agents filter suite now runs at phone widths and uses its own Group and filter sheet.

Behavior coverage retained:
- State classes, accessible names, precedence, context updates, unread state, toasts, focus, kill removal, and phone payload order.
- Compact rows, keyboard selection, menus, context header updates, hierarchy, contrast, selected fill, and phone cards.
- Agent filters, sorting, clearing, folded groups, long names, Hub machine selection, and large text.
- Sleep folds, selected sleeping members, pointer geometry, keyboard focus, touch targets, and phone sheets.
- Hover-card delay and omission of redundant facts; idle request counts; metadata failure preservation and recovery; focus restoration; terminal-gone behavior.

Changed expectations for the current product:
- Teams precede Projects. Needs you rows precede other members, and carry a separate explanation line. Compact row measurements subtract that line, just as they subtract the optional model line; the identity line remains 33px.
- The selected row uses the current 5% primary-text tint with no bar.
- The team header has the current name/count and signal lines rather than the former 33px Agents heading; Projects headers are 44px.
- The phone filter panel is a fixed bottom sheet, rather than the former desktop inline panel.
- Touch desktop-roster coverage begins at 820px, above the phone-layout breakpoint; the phone sheet remains covered at 390px.
- Team idle marks use the approved borderless team treatment; the solo idle ring remains checked.
- Roving Tab stops are scoped to each Teams roster and Projects group, rather than one stop for the former flat desktop list.
- Team page navigation is tested using its named icon and explicitly selecting its Agents tab; the team name opens chat.

Product fixes found by retained guards:
- Tooltip team detection recognizes desktop-team-row, so it omits the Board fact already present in the heading.
- Teams roster touch rows and toolbar controls preserve 44px targets; toolbar and folder glyphs scale with root text.
- Scroll-anchor matching recognizes current desktop team rows. The migrated sleep-position guard passes all three final runs.

No suite or behavior guard has been intentionally removed. The obsolete desktop Agents surface is covered through Teams or the retained phone Agents surface. Final results must enumerate every suite and mode actually executed, including strict and tmux.

Fixture and runner details:
- The focus-survives-refresh null dereference came from the test evaluation calling focus() on the removed board-card-header. The replacement uses the current Teams disclosure and checks its Enter action; no product null-dereference was found there.
- Hover geometry uses six real rendered project/team sessions rather than DOM clones that a subsequent render deletes. Font loading and 300ms of stable label geometry precede the baseline; pointer, focus, selection, and pin-removal comparisons remain exact. Off-screen pointer targets are skipped because a real pointer cannot reach them.
- The Ended-chip hover reservation now outranks the legacy session.css rule, preserving the chip's layout allocation while the actions appear.
- terminal_gone mocks the gone response and is backend-independent. It moves from tmux-only to cross-backend coverage and is added to strict coverage. No timeout, retry count, or geometry tolerance was relaxed.

Validation recorded so far:
- Go: go test ./pkg/frontend -count=1 passed (88.721s), run-20261219T153400Z-466386b793399e09.log.
- Strict: agent_state and terminal_gone each passed 3/3; tmux: terminal_gone passed 3/3; retries 0 and CPU x1. Run-20261219T162531Z-45db3dd8598a0fb7.log.
- Focused final candidate: sidebar_hover_geometry, terminal_gone, sleep_terminal_gone and inbox_cloud_census passed; design_guideline_census passed. Run-20261219T162447Z-5f21a823b2ae2985.log.
- agent_ask_open_page fails at "390: Analytics opens" both on the original release base 3675f8c602 and the candidate. Baseline run-20261219T162404Z-da2275f79294e48d.log also passes design_guideline_census. Orchestrator tracks the Analytics failure separately as #28147; that suite is unchanged here.
- Final normal affected set: 16/16 suites passed every run, 3 runs, four shards, CPU x1, retries 0, 517.5s. Includes all 14 requested suites plus the runner substring matches sleep_terminal_gone and chat_touch_targets. Log: run-20261219T164920Z-d145c2138a27c146.log.
- Broad literal agent/team/census/golden set: 550/552 passed, eight shards, retries 0, 660.5s. Exact list: task-28122-regression-suites.txt. Log: run-20261219T164945Z-a2686ff0f77b68ba.log. Failures: the baseline Analytics failure above, plus a one-off agent_page_idle_requests CPU x1 measurement of 51/min against 50/min (CPU 0.8%; CPU x4 40/min). The latter passed 3/3 in the affected set. Orchestrator at 17:06 instructed submission with the one-off disclosed and the bound unchanged; recurrence in cdp-gate gets separate work. No broad run is represented as green.
- Full npm run test:cloud exited 0. Log: run-20261219T165016Z-0f7657bb22cfa050.log. An earlier invocation from the repository root could not find package.json and ran no checks; the final invocation runs from tests/frontend.
- The broad runner reported team_remove_cleanup adding inbox_goal_closed=true and restored the setting. No tests were run on the Operator computer.

Review focus: migrated fixture coverage and current layout expectations; desktop roster hover/focus stability, 44px coarse-pointer controls, tooltip team context, and sleeping-row scroll anchoring. This report requests implementation review, not release approval. DevOps Release Prep owns the later cdp-gate rerun and release merge.
