package routes

import (
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/secrets"
)

// Task #29005 (N1): the secret scan of an agent's last message ran on every live list rebuild. It is kept by the raw text and the rules' id.

// resetLastMessageCache empties the cache and counts the scans from here on; the seams are put back after the test.
func resetLastMessageCache(t *testing.T) *atomic.Int32 {
	t.Helper()
	lastMessageCleaned.Lock()
	clear(lastMessageCleaned.m)
	lastMessageCleaned.Unlock()
	scan, rules := lastMessageScan, lastMessageRulesID
	var n atomic.Int32
	lastMessageScan = func(text string) ([]byte, error) { n.Add(1); return scan(text) }
	t.Cleanup(func() {
		lastMessageScan, lastMessageRulesID = scan, rules
		lastMessageCleaned.Lock()
		clear(lastMessageCleaned.m)
		lastMessageCleaned.Unlock()
	})
	return &n
}

// Mutant: no cache (every call scans), or a key without the text.
func TestLastMessageUnchangedRebuildsScanNothing(t *testing.T) {
	scans := resetLastMessageCache(t)
	msgs := []*lastMessageSource{{Role: "assistant", Text: "Done: the tests pass.", At: "t1"}, {Role: "user", Text: "next, please", At: "t2"}}
	for _, m := range msgs {
		require.NotNil(t, lastMessageField(m, false))
	}
	assert.EqualValues(t, 2, scans.Load(), "the first rebuild scans each message once")
	for range 50 { // fifty more rebuilds of the same agents
		for _, m := range msgs {
			require.NotNil(t, lastMessageField(m, false))
		}
	}
	assert.EqualValues(t, 2, scans.Load(), "an unchanged rebuild scans nothing")
	require.NotNil(t, lastMessageField(&lastMessageSource{Role: "assistant", Text: "Done: the tests pass. And more.", At: "t3"}, false))
	assert.EqualValues(t, 3, scans.Load(), "a changed text is scanned")
}

// Mutant: a key without the rules' id.
func TestLastMessageRuleChangeInvalidatesTheCache(t *testing.T) {
	scans := resetLastMessageCache(t)
	m := &lastMessageSource{Role: "assistant", Text: "token is abc", At: "t"}
	lastMessageField(m, false)
	lastMessageField(m, false)
	require.EqualValues(t, 1, scans.Load())
	lastMessageRulesID = func() string { return secrets.RulesVersion + " with a new rule" }
	lastMessageField(m, false)
	assert.EqualValues(t, 2, scans.Load(), "other rules: the old entry is not used")
	lastMessageField(m, false)
	assert.EqualValues(t, 2, scans.Load(), "and the new rules' entry is kept")
	// A rule that now redacts the text gives the new answer at once.
	lastMessageRulesID = func() string { return "stricter" }
	lastMessageScan = func(string) ([]byte, error) { return []byte("[redacted]"), nil }
	assert.Equal(t, "[redacted]", lastMessageField(m, false)["text"])
}

// The row is the same as before the cache: the redaction, the cut at 140 characters, a message that cannot be checked left out.
func TestLastMessageFieldSameAsTheUncachedRead(t *testing.T) {
	resetLastMessageCache(t)
	long := strings.Repeat("é", 300)
	secret := "key ghp_" + strings.Repeat("a1B2c3D4e5", 4) + " end"
	for _, text := range []string{"hello", long, secret, "line\nbreak", "日本語のメッセージ"} {
		m := &lastMessageSource{Role: "assistant", Text: text, At: "t"}
		want, err := secrets.Redactor().Text([]byte(text))
		require.NoError(t, err)
		w := string(want)
		if r := []rune(w); len(r) > lastMessageMaxChars {
			w = string(r[:lastMessageMaxChars])
		}
		for range 2 { // the first read and the cached one
			got := lastMessageField(m, false)
			require.NotNil(t, got)
			assert.Equal(t, map[string]any{"role": "assistant", "text": w, "at": "t"}, got, text)
		}
	}
	assert.Nil(t, lastMessageField(nil, false))
	assert.Nil(t, lastMessageField(&lastMessageSource{Role: "assistant"}, false))
	failed := resetLastMessageCache(t)
	lastMessageScan = func(string) ([]byte, error) { failed.Add(1); return nil, assert.AnError }
	assert.Nil(t, lastMessageField(&lastMessageSource{Role: "assistant", Text: "x", At: "t"}, false))
	assert.Nil(t, lastMessageField(&lastMessageSource{Role: "assistant", Text: "x", At: "t"}, false))
	assert.EqualValues(t, 2, failed.Load(), "a failed check is not kept: it is tried again")
}
