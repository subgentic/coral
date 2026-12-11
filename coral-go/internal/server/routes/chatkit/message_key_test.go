package chatkit

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
)

// The key is keyed (Security's #4510 finding): through Coral Hub at View a reply's text is redacted but its key is not, and a plain hash let a viewer test a guess for
// the redacted value offline. With a per-install secret that check needs the secret.
func TestMessageKeyIsKeyedByAPerInstallSecret(t *testing.T) {
	msg := map[string]any{"type": "user", "timestamp": "2026-10-17T08:00:00Z", "content": "my db password is hunter2"}
	guess := map[string]any{"type": "user", "timestamp": "2026-10-17T08:00:00Z", "content": "my db password is hunter2"}
	wrong := map[string]any{"type": "user", "timestamp": "2026-10-17T08:00:00Z", "content": "my db password is hunter3"}
	dirA, dirB := t.TempDir(), t.TempDir()
	cfgA, cfgB := &config.Config{}, &config.Config{}
	cfgA.UseCoralDir(dirA)
	cfgB.UseCoralDir(dirB)
	a, b := MessageKeySecretFor(cfgA), MessageKeySecretFor(cfgB)
	assert.NotEqual(t, a, b, "each installation has its own secret")
	assert.Len(t, a, 32)
	assert.NotEqual(t, plainKey(msg), MessageKey(a, msg), "the key is not the plain hash of the text: knowing the text and time is not enough to compute it")
	assert.NotEqual(t, MessageKey(a, msg), MessageKey(b, msg), "another installation's key for the same message differs")
	assert.Equal(t, MessageKey(a, msg), MessageKey(a, guess), "the same text gives the same key under one secret")
	assert.NotEqual(t, MessageKey(a, msg), MessageKey(a, wrong))
	// find_key answers only for a key the caller got from a reply: a plain hash of a candidate finds nothing.
	list := []map[string]any{msg}
	assert.Equal(t, 0, FindKey(a, list, MessageKey(a, msg)))
	assert.Equal(t, -1, FindKey(a, list, plainKey(guess)), "a guess's plain hash is not a key")

	// Kept: the same secret again from the file (a restart, a handler made again), mode 0600, 32 bytes of hex.
	keySecretMu.Lock()
	delete(keySecrets, dirA)
	keySecretMu.Unlock()
	assert.Equal(t, a, MessageKeySecretFor(cfgA), "read back from the data directory")
	assert.Equal(t, MessageKey(a, msg), MessageKey(MessageKeySecretFor(cfgA), msg), "same key after a restart")
	st, err := os.Stat(filepath.Join(dirA, messageKeySecretFile))
	require.NoError(t, err)
	if runtime.GOOS != "windows" {
		assert.Equal(t, os.FileMode(0o600), st.Mode().Perm())
	}
	raw, _ := os.ReadFile(filepath.Join(dirA, messageKeySecretFile))
	assert.Equal(t, hex.EncodeToString(a), strings.TrimSpace(string(raw)))

	// An unreadable secret file is not used: the process gets one of its own and the file is left as it was (no key is made from a bad file).
	dirC := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dirC, messageKeySecretFile), []byte("not hex"), 0o600))
	cfgC := &config.Config{}
	cfgC.UseCoralDir(dirC)
	c := MessageKeySecretFor(cfgC)
	assert.Len(t, c, 32)
	assert.NotEqual(t, a, c)
	raw, _ = os.ReadFile(filepath.Join(dirC, messageKeySecretFile))
	assert.Equal(t, "not hex", string(raw), "the bad file is not overwritten")
}

// plainKey is what the key used to be (a plain SHA-256 of the same fields): anyone who knows a message's text and time could compute it.
func plainKey(m map[string]any) string {
	h := sha256.New()
	str := func(v any) string { s, _ := v.(string); return s }
	for _, k := range []string{"type", "timestamp", "content", "text", "tool_use_id", "tool_name"} {
		h.Write([]byte(k))
		h.Write([]byte{0})
		h.Write([]byte(str(m[k])))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))[:20]
}
