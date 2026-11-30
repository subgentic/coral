package board

import (
	"strings"
	"testing"
)

func TestWalk34SHOULDs(t *testing.T) {
	t.Run("quick-reply padding on touch", func(t *testing.T) {
		// Since task #22445 (mock v4) a closed Board row is the shared table row: board_table.css hides
		// every child but its title line and select box, so the Reply button (a child of the row) is not
		// drawn over the row's tags and time, and no touch padding is needed. If that rule goes, the
		// Reply button covers text again and a touch padding rule must come back.
		table := frontendSource(t, "css/board_table.css")
		if !strings.Contains(table, ".mb-table .mb-message:not(.mb-open) > :not(.mb-row-toggle):not(.mb-message-header) { display: none; }") {
			t.Fatal("a closed Board row must hide all its children but the title line and select box (board_table.css), or the Reply button covers the row's tags and time on touch")
		}
	})

	t.Run("item 4 chip wording", func(t *testing.T) {
		src := frontendSource(t, "team_page.js")
		if !strings.Contains(src, "No agent has sent a first message yet") {
			t.Fatal("the status chip must use the full wording when no agent has responded")
		}
	})

	t.Run("pw-strength-idle hidden via JS attribute", func(t *testing.T) {
		css := frontendSource(t, "css/components.css")
		if strings.Contains(css, ".pw-strength-idle") {
			t.Fatal(".pw-strength-idle must not be in the start CSS (hiding is via the hidden attribute in password_ui.js)")
		}
		js := frontendSource(t, "password_ui.js")
		if !strings.Contains(js, "root.hidden") {
			t.Fatal("password_ui.js must set root.hidden to hide the idle strength meter")
		}
	})
}
