package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #28638: an answer the agent took was reported "sent, but the prompt is still open" (409 answer_sent_prompt_open), and the card sent the person to the terminal.
// The check for "the menu is still drawn" looked for two of the old option labels anywhere in the capture (80 lines of history and the screen).

// The second question of a two-question dialog: like every AskUserQuestion screen it carries "Type something." and "Chat about this", the two labels the first question had too.
const screenSecondQuestion = `←  ☒ Color  ☐ Size  ✔ Submit  →
Which size do you prefer?
❯ 1. Small
     Fits in a pocket
  2. Large
     Fits on a desk
  3. Type something.
────────────────────────────────────────────────────────────────────
  4. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel
`

// The agent at work after a single question was answered: its own message above named the options, and the answer line repeats the chosen one.
const screenAfterAnswerWithProse = `⏺ I can paint it Red, Green or Blue. Red is the default; Green and Blue need
  a second coat.
  1. Red
  2. Green
  3. Blue

⏺ User answered Claude's questions:
  ⎿  · Which color do you prefer? → Green

✻ Painting… (2s · esc to interrupt)

────────────────────────────────────────────────────────────────────
❯
────────────────────────────────────────────────────────────────────
  ⏵⏵ auto mode on (shift+tab to cycle)
`

func TestMenuStillDrawn_OnlyWhereAMenuIs(t *testing.T) {
	q, ok := parsePromptScreen(screenQuestion)
	require.True(t, ok)
	assert.True(t, menuStillDrawn(screenQuestion, q), "the menu itself")
	assert.False(t, menuStillDrawn(screenAfterAnswerWithProse, q), "the options named in the agent's own message and in the answer line are not the menu")
	assert.False(t, menuStillDrawn("now I know: no, not yet\nyes\n", promptScreen{Options: []promptOption{{N: 1, Label: "Yes"}, {N: 2, Label: "No"}}}), "a short label inside another word is not an option row")
	// A menu a redraw left unparsable (no selection marker) is still that menu (#58)
	unmarked := strings.Replace(screenQuestion, "❯ 1. Red", "  1. Red", 1)
	_, parses := parsePromptScreen(unmarked)
	require.False(t, parses)
	assert.True(t, menuStillDrawn(unmarked, q))
	// Boxed rows of a multi-select question are its labels too
	m, ok := parsePromptScreen(multiScreen([5]bool{false, true, false, false, false}, 1, false, false))
	require.True(t, ok)
	assert.True(t, menuStillDrawn(multiScreen([5]bool{true, true, false, false, false}, 2, false, false), m))
}

func TestAnotherAsk(t *testing.T) {
	q1, ok := parsePromptScreen(screenQuestion)
	require.True(t, ok)
	q2, ok := parsePromptScreen(screenSecondQuestion)
	require.True(t, ok)
	assert.True(t, anotherAsk("claude", q1, q2), "the next question has other options")
	assert.False(t, anotherAsk("claude", q1, q1))
	sameOptions := q1
	sameOptions.Question = "Which color for the back?"
	assert.True(t, anotherAsk("claude", q1, sameOptions), "Claude: another question with the same options is the next question")
	assert.False(t, anotherAsk("codex", q1, sameOptions), "Codex: the same options under a changed header are the same menu (#58, N2)")
}

func TestAnswerPrompt_AnsweredDialogIsNotReportedStillOpen(t *testing.T) {
	server, _, terminal, ss := setupSessionsTestServer(t)
	const sid = "00000000-0000-0000-0000-000000028638"
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: "claude-q", WorkingDir: "/tmp/test"}))
	terminal.addSession("claude-q", "/tmp/test")
	fastPromptChecks(t)
	setScreen := func(s string) {
		terminal.mu.Lock()
		terminal.outputs["claude-q"] = s
		terminal.mu.Unlock()
	}
	answer := func(n int, label string) (int, map[string]any) {
		b, _ := json.Marshal(map[string]any{"n": n, "label": label, "session_id": sid, "agent_type": "claude"})
		resp, err := postAsDashboard(server.URL+"/api/sessions/live/claude-q/answer-prompt", "application/json", bytes.NewReader(b))
		require.NoError(t, err)
		defer resp.Body.Close()
		var body map[string]any
		json.NewDecoder(resp.Body).Decode(&body)
		return resp.StatusCode, body
	}

	t.Run("the next question of the dialog", func(t *testing.T) {
		setScreen(screenQuestion)
		terminal.onRaw = func(string) { setScreen(screenSecondQuestion) }
		code, body := answer(2, "Green")
		assert.Equal(t, http.StatusOK, code, "%v", body)
	})
	t.Run("the agent's own message named the options", func(t *testing.T) {
		setScreen(screenQuestion)
		terminal.onRaw = func(string) { setScreen(screenAfterAnswerWithProse) }
		code, body := answer(2, "Green")
		assert.Equal(t, http.StatusOK, code, "%v", body)
	})
	t.Run("a digit the agent did not take is still reported", func(t *testing.T) {
		setScreen(screenQuestion)
		terminal.onRaw = func(string) {}
		code, body := answer(2, "Green")
		assert.Equal(t, http.StatusConflict, code, "%v", body)
		assert.Equal(t, "answer_sent_prompt_open", body["code"])
	})
}
