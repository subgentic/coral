package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/board"
)

func chatLine(role, text string) map[string]any { return map[string]any{"type": role, "content": text} }
func sentBy(text, person string) board.RecordActor {
	return board.RecordActor{Detail: board.InputTextKey(text), Person: person}
}
func personsOf(msgs []map[string]any) []string {
	out := make([]string, len(msgs))
	for i, m := range msgs {
		out[i], _ = m["person"].(string)
	}
	return out
}

// Task #25364: the maker of a chat message is matched by order within its text, and left empty when the counts do not fit.
func TestChatMessagesGetTheirMakerByOrderWithinTheirText(t *testing.T) {
	msgs := []map[string]any{chatLine("user", "go"), chatLine("assistant", "ok"), chatLine("user", "go"), chatLine("user", "other")}
	actors := []board.RecordActor{sentBy("go", "p-ana"), sentBy("go", "p-bo"), sentBy("other", "local")}
	got := matchInputPersons(msgs, actors, true)
	assert.Equal(t, []string{"p-ana", "", "p-bo", "local"}, personsOf(got), "two people said the same words: each takes their own, in order")
	assert.Equal(t, []string{"", "", "", ""}, personsOf(msgs), "the reader's messages are not written to")
}

func TestAWholeTranscriptWithDifferentCountsNamesNoOne(t *testing.T) {
	msgs := []map[string]any{chatLine("user", "go"), chatLine("user", "go"), chatLine("user", "go")}
	got := matchInputPersons(msgs, []board.RecordActor{sentBy("go", "p-ana"), sentBy("go", "p-bo")}, true)
	assert.Equal(t, []string{"", "", ""}, personsOf(got), "one go was typed in the terminal and not recorded: which one is not known")
}

func TestATailTakesTheNewestInputsOfItsText(t *testing.T) {
	msgs := []map[string]any{chatLine("user", "go"), chatLine("user", "go")}
	actors := []board.RecordActor{sentBy("go", "p-ana"), sentBy("go", "p-bo"), sentBy("go", "p-cy")}
	got := matchInputPersons(msgs, actors, false)
	assert.Equal(t, []string{"p-bo", "p-cy"}, personsOf(got))
	tooMany := matchInputPersons([]map[string]any{chatLine("user", "go"), chatLine("user", "go"), chatLine("user", "go")}, actors[:2], false)
	assert.Equal(t, []string{"", "", ""}, personsOf(tooMany), "more messages than inputs recorded: none named")
}

func TestCoralsOwnDeliveriesAndAgentTextGetNoPerson(t *testing.T) {
	notice := chatLine("user", "go")
	notice["coral_notice"] = true
	msgs := []map[string]any{notice, chatLine("assistant", "go"), chatLine("user", "")}
	got := matchInputPersons(msgs, []board.RecordActor{sentBy("go", "p-ana")}, true)
	assert.Equal(t, []string{"", "", ""}, personsOf(got))
}
