package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #28649: agy 1.6.2's multi-select question, from Antigravity Tester's live captures (task #28643, testdata/agy_1_6_2_multi): its footer reads
// "↑/↓ Navigate · space Toggle · enter Submit · esc Skip". Space flips the box under the cursor, Enter submits the question, and there is no Submit row.
// An Enter used as a toggle submitted the question empty and closed it.

func agyMultiFixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("testdata/agy_1_6_2_multi/" + name)
	require.NoError(t, err)
	return string(b)
}

// agyMultiScreen draws the question as agy does, from the captured screen: only the five rows change.
func agyMultiScreen(t *testing.T, checked [4]bool, cursor int) string {
	t.Helper()
	lines := strings.Split(agyMultiFixture(t, "one_none_checked.txt"), "\n")
	labels := []string{"In-process LRU map", "Redis cluster", "CDN edge cache", "SQLite read-through", "Write-in..."}
	for i, l := range labels {
		row := "  "
		if cursor == i+1 {
			row = "> "
		}
		row += string(rune('1'+i)) + ". "
		if i < 4 {
			if checked[i] {
				row += "[x] "
			} else {
				row += "[ ] "
			}
		}
		lines[7+i] = row + l
	}
	return strings.Join(lines, "\n")
}

// The rig draws what agy draws, so the tests below are only as good as it: it must reproduce the captures byte for byte.
func TestTheAgyMultiRigDrawsTheCapturedScreens(t *testing.T) {
	body := func(s string) string { return s[:strings.Index(s, "esc to cancel")] } // all but agy's status bar, which differs between captures (a needs-you count, tabs)
	assert.Equal(t, body(agyMultiFixture(t, "one_none_checked.txt")), body(agyMultiScreen(t, [4]bool{}, 1)))
	assert.Equal(t, body(agyMultiFixture(t, "one_first_checked.txt")), body(agyMultiScreen(t, [4]bool{true}, 1)))
	assert.Equal(t, body(agyMultiFixture(t, "one_cursor3_two_checked.txt")), body(agyMultiScreen(t, [4]bool{true, false, true}, 3)))
}

func TestTheCapturedAgyMultiScreensParseAsABoxQuestionWithNoSubmitRow(t *testing.T) {
	for _, name := range []string{"one_none_checked.txt", "one_first_checked.txt", "one_cursor3_two_checked.txt", "three_q2_checked.txt"} {
		s, ok := parsePromptScreenFor("agy", agyMultiFixture(t, name))
		require.True(t, ok, name)
		assert.True(t, s.Multi, name)
		require.NotNil(t, s.Submit, name+": the card gets a Submit button, though agy 1.6.2 draws no Submit row")
		assert.Equal(t, "Submit", s.Submit.Label)
		assert.True(t, s.Submit.byEnter, name)
		assert.False(t, s.Submit.Focused, name)
		assert.Equal(t, len(s.Options)-1, s.boxes, name+": every row but Write-in is a box")
	}
	s, _ := parsePromptScreenFor("agy", agyMultiFixture(t, "one_cursor3_two_checked.txt"))
	assert.True(t, s.Options[0].Checked)
	assert.False(t, s.Options[1].Checked)
	assert.True(t, s.Options[2].Checked)
	assert.True(t, s.Options[2].Selected)
	assert.Equal(t, "Write-in...", s.Options[4].Label)
}

type agyMultiAgent struct {
	mu      sync.Mutex
	checked [4]bool
	cursor  int
	done    bool
	opened  bool // Enter went to the Write-in row
}

func (a *agyMultiAgent) draw(t *testing.T, term *mockSessionTerminal) {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := "● Received your answer.\n\n> \n"
	if !a.done {
		out = agyMultiScreen(t, a.checked, a.cursor)
	}
	term.mu.Lock()
	term.outputs["multi"] = out
	term.mu.Unlock()
}

func setupAgyMulti(t *testing.T, agentType string, checked [4]bool, cursor int) (func(map[string]any) (int, map[string]any), *mockSessionTerminal, *agyMultiAgent) {
	const sid = "00000000-0000-0000-0000-000000028649"
	server, _, term, ss := setupSessionsTestServer(t)
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: agentType, AgentName: "multi", WorkingDir: "/tmp/test"}))
	term.addSession("multi", "/tmp/test")
	fastPromptChecks(t)
	a := &agyMultiAgent{checked: checked, cursor: cursor}
	a.draw(t, term)
	term.onArrow = func(string) {
		a.mu.Lock()
		switch arrows := term.arrows["multi"]; arrows[len(arrows)-1] {
		case "Down":
			if a.cursor < 5 {
				a.cursor++
			}
		case "Up":
			if a.cursor > 1 {
				a.cursor--
			}
		}
		a.mu.Unlock()
		a.draw(t, term)
	}
	term.onRaw = func(string) { // a digit does nothing; Space flips the box under the cursor
		a.mu.Lock()
		if keys := term.raw["multi"]; keys[len(keys)-1] == "Space" && a.cursor <= 4 {
			a.checked[a.cursor-1] = !a.checked[a.cursor-1]
		}
		a.mu.Unlock()
		a.draw(t, term)
	}
	term.onEnter = func(string) { // Enter on a box submits the question; on Write-in it opens a field
		a.mu.Lock()
		if a.cursor <= 4 {
			a.done = true
		} else {
			a.opened = true
		}
		a.mu.Unlock()
		a.draw(t, term)
	}
	return func(req map[string]any) (int, map[string]any) {
		req["session_id"], req["agent_type"] = sid, agentType
		b, _ := json.Marshal(req)
		resp, err := http.Post(server.URL+"/api/sessions/live/multi/answer-prompt", "application/json", bytes.NewReader(b))
		require.NoError(t, err)
		defer resp.Body.Close()
		var body map[string]any
		json.NewDecoder(resp.Body).Decode(&body)
		return resp.StatusCode, body
	}, term, a
}

// s4a_multi_toggle_opt2: option 2 from the first row is one Down and a Space, and no Enter: an Enter closed the question empty.
func TestAgyMultiSelectToggleIsArrowsAndSpaceNeverEnter(t *testing.T) {
	for _, agentType := range []string{"agy", "antigravity"} {
		t.Run(agentType, func(t *testing.T) {
			answer, term, a := setupAgyMulti(t, agentType, [4]bool{}, 1)
			code, body := answer(map[string]any{"n": 2, "label": "Redis cluster"})
			require.Equal(t, http.StatusOK, code, "%v", body)
			assert.Equal(t, true, body["checked"])
			assert.Equal(t, []string{"Down"}, term.arrows["multi"])
			assert.Equal(t, []string{"Space"}, term.raw["multi"], "Space, not a digit")
			assert.Equal(t, 0, term.enters["multi"], "an Enter would submit the question")
			a.mu.Lock()
			assert.Equal(t, [4]bool{false, true, false, false}, a.checked)
			assert.False(t, a.done, "still open")
			a.mu.Unlock()
			// a ticked box is unticked by the same press
			code, body = answer(map[string]any{"n": 2, "label": "Redis cluster"})
			require.Equal(t, http.StatusOK, code, "%v", body)
			assert.Equal(t, false, body["checked"])
			assert.Equal(t, 0, term.enters["multi"])
		})
	}
}

// s4b_multi_submit_true: there is no Submit row, so {"submit": true} is an Enter on a box row, and the prompt goes.
func TestAgyMultiSelectSubmitIsOneEnterOnABoxRow(t *testing.T) {
	answer, term, a := setupAgyMulti(t, "agy", [4]bool{true, false, true}, 3)
	code, body := answer(map[string]any{"submit": true})
	require.Equal(t, http.StatusOK, code, "%v", body)
	assert.Equal(t, "Submit", body["answered"])
	assert.Empty(t, term.arrows["multi"], "the selection is on a box: it is not moved")
	assert.Equal(t, 1, term.enters["multi"])
	assert.Empty(t, term.raw["multi"])
	assert.True(t, a.done)
}

// An Enter on the Write-in row opens a field of agy's own ("Your answer:"), so a submit from that row first moves the selection up to a box.
func TestAgyMultiSelectSubmitFromTheWriteInRowMovesOffItFirst(t *testing.T) {
	answer, term, a := setupAgyMulti(t, "agy", [4]bool{true, false, true}, 5)
	code, body := answer(map[string]any{"submit": true})
	require.Equal(t, http.StatusOK, code, "%v", body)
	assert.Equal(t, []string{"Up", "Up", "Up", "Up"}, term.arrows["multi"])
	assert.Equal(t, 1, term.enters["multi"])
	a.mu.Lock()
	assert.False(t, a.opened, "no field was opened")
	assert.True(t, a.done)
	a.mu.Unlock()
}

// Submit with the selection that cannot be moved off Write-in sends no Enter.
func TestAgyMultiSelectSubmitSendsNoEnterIfTheSelectionStaysOnWriteIn(t *testing.T) {
	answer, term, a := setupAgyMulti(t, "agy", [4]bool{}, 5)
	term.onArrow = func(string) {}
	code, body := answer(map[string]any{"submit": true})
	assert.Equal(t, http.StatusConflict, code, "%v", body)
	assert.Equal(t, 0, term.enters["multi"])
	assert.False(t, a.opened)
}

// The Write-in row of an agy multi-select question stays refused (no key sent) until its text can be typed from here, on the real screen.
func TestAgyMultiSelectWriteInIsStillRefusedWithNoKey(t *testing.T) {
	answer, term, _ := setupAgyMulti(t, "agy", [4]bool{true, false, true}, 3)
	code, body := answer(map[string]any{"n": 5, "label": "Write-in..."})
	assert.Equal(t, http.StatusConflict, code, "%v", body)
	assert.Equal(t, "write_in_in_terminal", body["code"])
	assert.Empty(t, term.arrows["multi"])
	assert.Empty(t, term.raw["multi"])
	assert.Equal(t, 0, term.enters["multi"])
}

// The card shows a Submit button only where the answer carries a submit: agy's 1.6.2 screen has none, and the dashboard was left with boxes and no way to send them.
func TestAgyMultiSelectAnswerCarriesASubmitForTheCard(t *testing.T) {
	s, ok := parsePromptScreenFor("agy", agyMultiFixture(t, "one_none_checked.txt"))
	require.True(t, ok)
	b, err := json.Marshal(s)
	require.NoError(t, err)
	assert.Contains(t, string(b), `"submit":{"label":"Submit","focused":false}`)
	g, ok := parsePromptScreenFor("gemini", agyMultiFixture(t, "one_none_checked.txt"))
	require.True(t, ok)
	assert.Nil(t, g.Submit, "only the agents that toggle by Space: gemini's own screens are unchanged")
}
