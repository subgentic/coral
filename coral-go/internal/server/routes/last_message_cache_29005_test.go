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

// newCountingCleaner is a cleaner of this test's own that counts its scans (task #29271: the seams are its fields, not package variables).
func newCountingCleaner() (*lastMessageCleaner, *atomic.Int32) {
	c := newLastMessageCleaner()
	var n atomic.Int32
	scan := c.scan
	c.scan = func(text string) ([]byte, error) { n.Add(1); return scan(text) }
	return c, &n
}

// Mutant: no cache (every call scans), or a key without the text.
func TestLastMessageUnchangedRebuildsScanNothing(t *testing.T) {
	c, scans := newCountingCleaner()
	msgs := []*lastMessageSource{{Role: "assistant", Text: "Done: the tests pass.", At: "t1"}, {Role: "user", Text: "next, please", At: "t2"}}
	for _, m := range msgs {
		require.NotNil(t, c.field(m))
	}
	assert.EqualValues(t, 2, scans.Load(), "the first rebuild scans each message once")
	for range 50 { // fifty more rebuilds of the same agents
		for _, m := range msgs {
			require.NotNil(t, c.field(m))
		}
	}
	assert.EqualValues(t, 2, scans.Load(), "an unchanged rebuild scans nothing")
	require.NotNil(t, c.field(&lastMessageSource{Role: "assistant", Text: "Done: the tests pass. And more.", At: "t3"}))
	assert.EqualValues(t, 3, scans.Load(), "a changed text is scanned")
}

// Mutant: a key without the rules' id.
func TestLastMessageRuleChangeInvalidatesTheCache(t *testing.T) {
	c, scans := newCountingCleaner()
	m := &lastMessageSource{Role: "assistant", Text: "token is abc", At: "t"}
	c.field(m)
	c.field(m)
	require.EqualValues(t, 1, scans.Load())
	c.rulesID = func() string { return secrets.RulesVersion + " with a new rule" }
	c.field(m)
	assert.EqualValues(t, 2, scans.Load(), "other rules: the old entry is not used")
	c.field(m)
	assert.EqualValues(t, 2, scans.Load(), "and the new rules' entry is kept")
	// A rule that now redacts the text gives the new answer at once.
	c.rulesID = func() string { return "stricter" }
	c.scan = func(string) ([]byte, error) { return []byte("[redacted]"), nil }
	assert.Equal(t, "[redacted]", c.field(m)["text"])
}

// The row is the same as before the cache: the redaction, the cut at 140 characters, a message that cannot be checked left out.
func TestLastMessageFieldSameAsTheUncachedRead(t *testing.T) {
	c, _ := newCountingCleaner()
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
			got := c.field(m)
			require.NotNil(t, got)
			assert.Equal(t, map[string]any{"role": "assistant", "text": w, "at": "t"}, got, text)
		}
	}
	assert.Nil(t, c.field(nil))
	assert.Nil(t, c.field(&lastMessageSource{Role: "assistant"}))
	c, failed := newCountingCleaner()
	c.scan = func(string) ([]byte, error) { failed.Add(1); return nil, assert.AnError }
	assert.Nil(t, c.field(&lastMessageSource{Role: "assistant", Text: "x", At: "t"}))
	assert.Nil(t, c.field(&lastMessageSource{Role: "assistant", Text: "x", At: "t"}))
	assert.EqualValues(t, 2, failed.Load(), "a failed check is not kept: it is tried again")
}
