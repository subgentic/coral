# Task 28122: desktop Teams gate migration

Base: release/v2153 at 3675f8c602. Branch: frontend-28122.
Status: fix-up validation; final three-pass validation and review are pending.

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
- Team page navigation is tested using its named icon and explicitly selecting its Agents tab; the team name opens chat.

Product fixes found by retained guards:
- Tooltip team detection recognizes desktop-team-row, so it omits the Board fact already present in the heading.
- Teams roster touch rows and toolbar controls preserve 44px targets; toolbar and folder glyphs scale with root text.
- Scroll-anchor matching recognizes current desktop team rows. Its remaining stability failure is still under investigation.

No suite or behavior guard has been intentionally removed. The obsolete desktop Agents surface is covered through Teams or the retained phone Agents surface. Final results must enumerate every suite and mode actually executed, including strict and tmux.
