package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Panes of Antigravity CLI 1.6.2 (tmux capture-pane -p -S -80, 120 columns), taken by Antigravity Tester just before and just after each answer (task #28643, archive coral://artifacts/4892ba0d...). They are
// as captured but for the account's address in the start banner, replaced by person@example.com.
func agy162(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", "agy_1_6_2", name))
	require.NoError(t, err)
	return string(b)
}

// agy took the answer both times and Coral said 409 answer_sent_prompt_open: the labels were in the person's own request above the dialog (s1), and the next question of three shares "Write-in..." (s5).
func TestConfirm_Agy162AnsweredQuestionIsGone(t *testing.T) {
	before, ok := parseAgentScreen("agy", agy162(t, "s1_single_basic_before.txt"))
	require.True(t, ok)
	assert.Equal(t, []string{"(Recommended) Alpha Blue", "Beta Green", "Gamma Red", "Write-in..."}, labels(before.Options))
	assert.Equal(t, "text", before.Options[3].Action, "Write-in takes typed text")
	assert.True(t, menuStillDrawn(agy162(t, "s1_single_basic_before.txt"), before))
	after := agy162(t, "s1_single_basic_after.txt")
	_, open := parseAgentScreen("agy", after)
	assert.False(t, open)
	assert.False(t, menuStillDrawn(after, before), "the answered question is gone although its labels are in the request above")

	q1, ok := parseAgentScreen("agy", agy162(t, "s5_multiq_q1_before.txt"))
	require.True(t, ok)
	assert.Equal(t, []string{"Go", "Rust", "TypeScript", "Write-in..."}, labels(q1.Options))
	q2, ok := parseAgentScreen("agy", agy162(t, "s5_multiq_q1_after.txt"))
	require.True(t, ok)
	assert.True(t, anotherAsk("agy", q1, q2), "question 2 of 3 is another ask")
}

// The field Write-in opens, and the screens around it.
func TestWriteInFieldOpen_Agy162(t *testing.T) {
	assert.False(t, writeInFieldOpen(agy162(t, "s3_writein_single_before.txt")))
	assert.True(t, writeInFieldOpen(agy162(t, "s3_writein_single_after.txt")))
	assert.False(t, writeInFieldOpen(agy162(t, "s3_writein_cleared_raw.txt")))
	assert.False(t, writeInFieldOpen("Your answer: was 42\n"+strings.Repeat("a line of the agent's reply\n", 8)), "the words in a reply further up are not the field")
}

// Write-in from the card: the arrows move to its row, Enter opens "Your answer:", and only then is the text typed. On main the row was a plain option: Enter opened the field, no text was typed, and the
// answer came back 409 with the field left open in the terminal (Antigravity Tester's s3_writein_single).
func TestAnswerPrompt_Agy162WriteInTypesIntoItsField(t *testing.T) {
	const sid, name = "00000000-0000-0000-0000-000000028638", "agy-writein"
	server, _, term, ss := setupSessionsTestServer(t)
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "agy", AgentName: name, WorkingDir: "/tmp/test"}))
	term.addSession(name, "/tmp/test")
	fastPromptChecks(t)
	set := func(s string) {
		term.mu.Lock()
		term.outputs[name] = s
		term.mu.Unlock()
	}
	open := agy162(t, "s3_writein_single_before.txt")
	onFour := strings.Replace(strings.Replace(open, "> 1. US East (Virginia)", "  1. US East (Virginia)", 1), "  4. Write-in...", "> 4. Write-in...", 1)
	require.NotEqual(t, open, onFour)
	set(open)
	fieldOpen := false
	term.onArrow = func(string) {
		term.mu.Lock()
		defer term.mu.Unlock()
		if len(term.arrows[name]) == 3 {
			term.outputs[name] = onFour
		}
	}
	term.onEnter = func(string) {
		term.mu.Lock()
		term.outputs[name] = agy162(t, "s3_writein_single_after.txt")
		fieldOpen = true
		term.mu.Unlock()
	}
	term.onCapture = func(string) { // agy takes the typed answer: the dialog goes
		term.mu.Lock()
		defer term.mu.Unlock()
		if fieldOpen && len(term.sent[name]) > 0 {
			term.outputs[name] = agy162(t, "s3_writein_cleared_raw.txt")
		}
	}
	const typed = `2 regions: "ca-west-1" & sa-east-1`
	post := func(text string) (int, map[string]any) {
		b, _ := json.Marshal(map[string]any{"n": 4, "label": "Write-in...", "text": text, "session_id": sid, "agent_type": "agy"})
		resp, err := postAsDashboard(server.URL+"/api/sessions/live/"+name+"/answer-prompt", "application/json", bytes.NewReader(b))
		require.NoError(t, err)
		defer resp.Body.Close()
		var body map[string]any
		json.NewDecoder(resp.Body).Decode(&body)
		return resp.StatusCode, body
	}
	code, body := post("")
	assert.Equal(t, http.StatusBadRequest, code, "Write-in needs its text: %v", body)
	assert.Empty(t, term.arrows[name], "nothing is sent without it")

	code, body = post(typed)
	assert.Equal(t, http.StatusOK, code, "%v", body)
	term.mu.Lock()
	defer term.mu.Unlock()
	assert.Equal(t, []string{"Down", "Down", "Down"}, term.arrows[name])
	assert.Equal(t, 1, term.enters[name], "one Enter, on the Write-in row")
	assert.Equal(t, []string{typed}, term.sent[name], "the text is typed once the field is open")
	assert.Empty(t, term.raw[name], "no digit: agy ignores it")
}
