package agent

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #10046: a turn Coral typed into an agent (the unread-messages nudge, a task notice, the health check, a stop-hook block) is not what a person asked for. The transcript records it as a user
// turn, and a session's first prompt (and the goal made from its requests) took the nudge for the request.
func TestIsCoralDeliveryKnowsWhatCoralTypesIntoAnAgent(t *testing.T) {
	// The cases are one file the dashboard's isCoralNudge is tested against too (tests/frontend/coral_notice_fixture.test.mjs), so the two lists of patterns cannot drift (#10125).
	raw, err := os.ReadFile(filepath.Join("testdata", "coral_deliveries.json"))
	require.NoError(t, err)
	var cases struct {
		Notices    []string `json:"notices"`
		NotNotices []string `json:"not_notices"`
		Mixed      []struct {
			Text  string `json:"text"`
			Typed string `json:"typed"`
		} `json:"mixed"`
	}
	require.NoError(t, json.Unmarshal(raw, &cases))
	require.NotEmpty(t, cases.Notices)
	require.NotEmpty(t, cases.NotNotices)
	for _, text := range cases.Notices {
		assert.True(t, IsCoralDelivery(text), text)
	}
	for _, text := range cases.NotNotices {
		assert.False(t, IsCoralDelivery(text), text)
	}
	require.NotEmpty(t, cases.Mixed)
	for _, c := range cases.Mixed { // a nudge with a person's lines after it (#19534): theirs, and the dashboard reads it the same way
		assert.False(t, IsCoralDelivery(c.Text), c.Text)
		assert.Equal(t, c.Typed, PersonText(c.Text))
	}
}

// #19534: the board nudge and a person's typed lines are one user turn when the agent was busy; the turn is the person's, with the nudge line left off. A lone nudge, and a nudge with nothing after it, are
// still Coral's.
func TestANudgeWithTypedLinesAfterItIsThePersonsTurn(t *testing.T) {
	nudge := "You have unread messages on the message board. Run 'coral-board read' to see them."
	mixed := nudge + "\n1. lets just finish the work in progress there is no rush\n2. close"
	assert.False(t, IsCoralDelivery(mixed))
	n, typed := SplitNudge(mixed)
	assert.Equal(t, nudge, n)
	assert.Equal(t, "1. lets just finish the work in progress there is no rush\n2. close", typed)
	assert.Equal(t, typed, PersonText(mixed))
	assert.Equal(t, typed, PersonText("<pasted_content id=\"1\">"+mixed+"</pasted_content id=\"1\">"))
	text, ok := typedText(mixed)
	assert.True(t, ok)
	assert.Equal(t, typed, text, "the first message a history search lists")

	for _, alone := range []string{nudge, nudge + "\n", "You have 2 unread messages on the message board.", "[Task #7 (high) available] build it\nmore"} {
		assert.True(t, IsCoralDelivery(alone), alone)
		assert.Equal(t, alone, PersonText(alone))
	}
}

// #28728: several one-line notices and then the person's words (the Operator's v2.1.57 report): the notice lines go together, what they typed is theirs. A notice with a body is never taken apart.
func TestSeveralNoticeLinesThenThePersonsWords(t *testing.T) {
	nudge := "You have unread messages on the message board. Run 'coral-board read' to see them."
	done := "[Task #28725 completed by Security Reviewer] Outcome: success. Run 'coral-board task detail 28725' to see the message."
	own := "I just upgraded us to .57, I'm not seeing the subscription usage\nwe should have the mini and frontier back online"
	n, typed := SplitNudge(nudge + "\n" + done + "\n" + nudge + "\n" + own)
	assert.Equal(t, nudge+"\n"+done+"\n"+nudge, n)
	assert.Equal(t, own, typed)
	assert.False(t, IsCoralDelivery(nudge+"\n"+done+"\n"+own))

	for _, whole := range []string{nudge + "\n" + done, nudge + "\n[Task #7 (high) available] build it\nmore", done + "\nStop hook feedback: no"} {
		n, typed := SplitNudge(whole)
		assert.Empty(t, n, whole)
		assert.Empty(t, typed, whole)
		assert.True(t, IsCoralDelivery(whole), whole)
	}
	n, typed = SplitNudge("[Task #1 completed by X] Outcome: success; 2 artifacts. the worker said:\nmore")
	assert.Empty(t, typed, "an old-shape completion notice carries a body and is not taken apart")
	_ = n
}

// Task #28760 (the Operator, v2.1.58): the nudge about a message from another board ends with a sentence of its own (background/notifier.go, #9054). That sentence is Coral's: it stays in the
// Coral reminder, whole, and is never read as the person's words; what a person typed after it, glued on or on its own line, is still theirs.
func TestTheCrossBoardNudgeSentenceStaysInTheReminder(t *testing.T) {
	nudge := "You have unread messages on the message board. Run 'coral-board read' to see them. Message #369886 is from another board; 'coral-board read' shows how to answer it."
	assert.True(t, IsCoralDelivery(nudge))
	n, typed := SplitNudge(nudge)
	assert.Empty(t, n)
	assert.Empty(t, typed, "the sentence is not the person's")
	assert.Equal(t, nudge, PersonText(nudge))
	for _, after := range []string{" ship it", "ship it", "\nship it"} {
		n, typed = SplitNudge(nudge + after)
		assert.Equal(t, nudge, n, "the whole nudge, cross-board sentence included, is the reminder: %q", after)
		assert.Equal(t, "ship it", typed, after)
	}
}
