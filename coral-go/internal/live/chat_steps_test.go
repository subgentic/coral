package live

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Live from the Hub, slice 1: a chat line has a kind (user, agent or step) beside from, a step is only a line of the closed list, and the 500 cut comes after the scan with a second scan of the cut text.

func TestAChatLineCarriesItsKindBesideFrom(t *testing.T) {
	rows := []ChatRow{
		{From: "person", Text: "typed words", At: time.Unix(1700000000, 0)},
		{From: "agent", Text: "replied words", At: time.Unix(1700000001, 0)},
		{Step: true, From: "agent", Text: "Ran a command", At: time.Unix(1700000002, 0)},
	}
	c := Build(Input{Agents: chatAgents(rows)}, Options{}, hubScan()).Agents[0].Chat
	require.Len(t, c, 3)
	assert.Equal(t, Chat{Kind: "user", From: "person", Text: "typed words", At: 1700000000}, c[0])
	assert.Equal(t, Chat{Kind: "agent", From: "agent", Text: "replied words", At: 1700000001}, c[1])
	assert.Equal(t, Chat{Kind: "step", From: "agent", Text: "Ran a command", At: 1700000002}, c[2])
}

// A step is a constant: a source that put a command, a path or anything else in one gets it left out, whatever the text.
func TestAStepThatIsNotOnTheClosedListIsLeftOut(t *testing.T) {
	rows := []ChatRow{
		{From: "person", Text: "hello"},
		{Step: true, From: "agent", Text: "Ran: rm -rf /tmp/STEPLEAK-1"},
		{Step: true, From: "agent", Text: "Edited /Users/someone/secret.go"},
		{Step: true, From: "agent", Text: "Read files"},
	}
	f := Build(Input{Agents: chatAgents(rows)}, Options{}, hubScan())
	raw, _ := json.Marshal(f)
	assert.NotContains(t, string(raw), "STEPLEAK")
	assert.NotContains(t, string(raw), "secret.go")
	c := f.Agents[0].Chat
	require.Len(t, c, 2)
	assert.Equal(t, "hello", c[0].Text)
	assert.Equal(t, "Read files", c[1].Text)
}

// A step beside a secret is not withheld with it: it is a constant. The neighbours that are words still are.
func TestAStepNextToASecretStaysAndTheWordsAroundItAreWithheld(t *testing.T) {
	rows := []ChatRow{
		{From: "person", Text: "one"},
		{Step: true, From: "agent", Text: "Searched"},
		{From: "agent", Text: "token: ghp_" + strings.Repeat("x9Y8", 9)},
		{From: "agent", Text: "after"},
	}
	f := Build(Input{Agents: chatAgents(rows)}, Options{}, hubScan())
	raw, _ := json.Marshal(f)
	assert.NotContains(t, string(raw), "x9Y8x9Y8")
	assert.NotContains(t, string(raw), "after")
	var steps int
	for _, c := range f.Agents[0].Chat {
		if c.Kind == "step" {
			steps++
		}
	}
	assert.Equal(t, 1, steps)
}

// Pin (Security 7): the scan runs on the whole raw text, not on a pre-cut copy. A secret past the point where the text is cut (2000, then 500) still withholds the message.
func TestASecretPastTheCutStillWithholdsTheWholeMessage(t *testing.T) {
	rows := []ChatRow{{From: "agent", Text: strings.Repeat("a ", 1500) + "token: ghp_" + strings.Repeat("x9Y8", 9)}}
	f := Build(Input{Agents: chatAgents(rows)}, Options{}, hubScan())
	raw, _ := json.Marshal(f)
	assert.NotContains(t, string(raw), "aaaa")
	require.Len(t, f.Agents[0].Chat, 1)
	assert.True(t, f.Agents[0].Chat[0].W, "the whole message is withheld, not shown cut")
}

// Pin (Security 7): the 500 cut is by rune, and the cut text is scanned again: a secret the cut leaves whole in its last characters, or a half token, never goes out.
func TestTheFiveHundredCutIsByRuneAndTheCutTextIsScannedAgain(t *testing.T) {
	multi := strings.Repeat("é", 800)
	c := Build(Input{Agents: chatAgents([]ChatRow{{From: "agent", Text: multi}})}, Options{}, hubScan()).Agents[0].Chat
	require.Len(t, c, 1)
	assert.Len(t, []rune(c[0].Text), 500)
	assert.True(t, strings.HasPrefix(multi, c[0].Text))
	tok := "ghp_" + strings.Repeat("x9Y8", 9)
	text := strings.Repeat("b ", (500-len(tok)/2)/2) + "token: " + tok
	f := Build(Input{Agents: chatAgents([]ChatRow{{From: "agent", Text: text}})}, Options{}, hubScan())
	raw, _ := json.Marshal(f)
	assert.NotContains(t, string(raw), tok[:len(tok)/2], "no half of a token goes out")
}

// Security's SHOULD on slice 1: the five messages around a withheld one are five TEXT rows, so steps between them do not shorten the window.
func TestStepRowsDoNotCountInTheWindowAroundAWithheldMessage(t *testing.T) {
	rows := []ChatRow{{From: "agent", Text: "token: ghp_" + strings.Repeat("x9Y8", 9)}}
	for i := 0; i < 5; i++ {
		rows = append(rows, ChatRow{Step: true, From: "agent", Text: "Searched"})
	}
	for _, w := range []string{"tone", "ttwo", "tthree", "tfour", "tfive", "tsix"} {
		rows = append(rows, ChatRow{From: "agent", Text: w})
	}
	f := Build(Input{Agents: chatAgents(rows)}, Options{}, hubScan())
	raw, _ := json.Marshal(f)
	for _, w := range []string{"tone", "ttwo", "tthree", "tfour", "tfive"} {
		assert.NotContains(t, string(raw), w, "the five text rows after the secret are withheld")
	}
	assert.Contains(t, string(raw), "tsix", "the sixth text row after it is shown")
}
