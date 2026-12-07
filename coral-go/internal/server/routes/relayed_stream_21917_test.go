package routes

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/httputil"
)

// Task #21917: the spool of a signed upload over 1 MiB, Security's conditions (private folder, swept at start, every exit cleans up, a full disk refuses, a stalled sender frees its slot, a slot at once or never).

func spoolHash(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

func withSpoolDir(t *testing.T) string {
	t.Helper()
	data := t.TempDir()
	SetRelayedSpoolDir(data)
	t.Cleanup(func() { relayedSpoolDir = "" })
	return filepath.Join(data, streamDirName)
}

func spoolReq(body string, declared int64) (*httptest.ResponseRecorder, *http.Request) {
	r := httptest.NewRequest("POST", "/api/upload", strings.NewReader(body))
	r.ContentLength = declared
	return httptest.NewRecorder(), r
}

func TestTheSpoolHoldsTheHashedBytesAndLeavesNothingBehind(t *testing.T) {
	dir := withSpoolDir(t)
	body := strings.Repeat("abcdefgh", 1<<18) // 2 MiB
	w, r := spoolReq(body, int64(len(body)))
	sp, err := spoolBody(w, r, int64(len(body)), spoolHash([]byte(body)))
	require.NoError(t, err)
	got, err := io.ReadAll(sp)
	require.NoError(t, err)
	assert.Equal(t, body, string(got), "the handler reads the bytes that were hashed")
	require.NoError(t, sp.Close())
	es, _ := os.ReadDir(dir)
	assert.Empty(t, es, "no file is left")
}

func TestTheSpoolRefusesAHashLengthOrShortfallThatDiffersAndKeepsNothing(t *testing.T) {
	dir := withSpoolDir(t)
	body := strings.Repeat("abcdefgh", 1<<18)
	for name, c := range map[string]struct {
		sent     string
		declared int64
		signed   string
	}{
		"flipped": {body[:len(body)-1] + "X", int64(len(body)), spoolHash([]byte(body))},
		"short":   {body[:len(body)-1], int64(len(body)), spoolHash([]byte(body))},
		"long":    {body + "X", int64(len(body)), spoolHash([]byte(body))},
	} {
		w, r := spoolReq(c.sent, c.declared)
		_, err := spoolBody(w, r, c.declared, c.signed)
		assert.ErrorIs(t, err, devicekey.ErrBodyHash, name)
	}
	es, _ := os.ReadDir(dir)
	assert.Empty(t, es, "every refusal removed its file")
}

func TestAFullDiskOrNoSpoolFolderRefusesAndKeepsNothing(t *testing.T) {
	relayedSpoolDir = ""
	w, r := spoolReq("x", 1)
	_, err := spoolBody(w, r, 1, spoolHash([]byte("x")))
	assert.ErrorIs(t, err, errSpoolWrite, "no folder")
	relayedSpoolDir = filepath.Join(t.TempDir(), "gone") // a folder that cannot be written to
	t.Cleanup(func() { relayedSpoolDir = "" })
	w, r = spoolReq("x", 1)
	_, err = spoolBody(w, r, 1, spoolHash([]byte("x")))
	assert.ErrorIs(t, err, errSpoolWrite)
}

func TestTheSpoolFolderIsPrivateAndSweptWhenSet(t *testing.T) {
	data := t.TempDir()
	d := filepath.Join(data, streamDirName)
	require.NoError(t, os.MkdirAll(d, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(d, "spool-old.tmp"), []byte("left by a crash"), 0o600))
	require.NoError(t, os.WriteFile(filepath.Join(d, "other.txt"), []byte("not ours"), 0o600))
	SetRelayedSpoolDir(data)
	t.Cleanup(func() { relayedSpoolDir = "" })
	_, err := os.Stat(filepath.Join(d, "spool-old.tmp"))
	assert.True(t, os.IsNotExist(err), "a stale spool is removed")
	_, err = os.Stat(filepath.Join(d, "other.txt"))
	assert.NoError(t, err, "only spool files are touched")
	st, err := os.Stat(d)
	require.NoError(t, err)
	if runtime.GOOS != "windows" { // Windows reports 0777 for every folder: it has no owner-only mode to check, the data folder under the user's profile is private by its access list (#18070, task #24972)
		assert.Equal(t, os.FileMode(0o700), st.Mode().Perm())
	}
}

func TestASlotIsGivenAtOnceOrRefusedAtOnce(t *testing.T) {
	s := &spoolSlots{link: map[string]int{}}
	r1, ok := s.acquire("a")
	require.True(t, ok)
	r2, ok := s.acquire("a")
	require.True(t, ok)
	_, ok = s.acquire("a")
	assert.False(t, ok, "the third on one link is refused at once")
	r3, ok := s.acquire("b")
	require.True(t, ok)
	r4, ok := s.acquire("b")
	require.True(t, ok)
	_, ok = s.acquire("c")
	assert.False(t, ok, "the fifth on the computer is refused at once")
	r1()
	r1() // a second release does nothing
	_, ok = s.acquire("c")
	assert.True(t, ok, "a freed slot is taken")
	for _, f := range []func(){r2, r3, r4} {
		f()
	}
}

// The busy answer limits one upload: it is marked, so the dashboard does not take it for an overloaded computer (#23915).
func TestTheBusyRefusalOfASpoolIsMarkedAsAnActionLimit(t *testing.T) {
	w := httptest.NewRecorder()
	refuseSpoolBusy(w)
	assert.Equal(t, http.StatusTooManyRequests, w.Code)
	assert.Equal(t, "action", w.Header().Get(httputil.ActionLimitHeader))
	assert.Equal(t, "5", w.Header().Get("Retry-After"))
	assert.JSONEq(t, `{"error":"busy"}`, w.Body.String())
}

// A sender that stops sending frees its slot after the idle limit, however long the total allows.
func TestAStalledSenderIsCutAtTheIdleLimit(t *testing.T) {
	withSpoolDir(t)
	oldIdle := streamIdle
	streamIdle = 300 * time.Millisecond
	t.Cleanup(func() { streamIdle = oldIdle })
	done := make(chan error, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, err := spoolBody(w, r, r.ContentLength, spoolHash([]byte("whole")))
		done <- err
	}))
	defer srv.Close()
	pr, pw := io.Pipe()
	req, _ := http.NewRequest("POST", srv.URL, pr)
	req.ContentLength = 1 << 20
	go func() { _, _ = http.DefaultClient.Do(req) }()
	_, _ = pw.Write([]byte("part")) // then nothing
	select {
	case err := <-done:
		assert.ErrorIs(t, err, devicekey.ErrBodyHash)
	case <-time.After(5 * time.Second):
		t.Fatal("the stalled sender held the spool past the idle limit")
	}
	pw.Close()
}

// The length the sender declared is the length that must arrive, even when the bytes that did arrive hash to the signed value (Security's condition 4): short and long are both body_hash.
func TestTheSpoolRefusesAnyLengthThatIsNotTheDeclaredOneEvenWithTheSignedHash(t *testing.T) {
	withSpoolDir(t)
	body := strings.Repeat("abcdefgh", 1<<10)
	w, r := spoolReq(body, int64(len(body)))
	_, err := spoolBody(w, r, int64(len(body))-1, spoolHash([]byte(body))) // declared one shorter than what comes
	assert.ErrorIs(t, err, devicekey.ErrBodyHash, "long")
	w, r = spoolReq(body, int64(len(body)))
	_, err = spoolBody(w, r, int64(len(body))+1, spoolHash([]byte(body))) // declared one longer than what comes
	assert.ErrorIs(t, err, devicekey.ErrBodyHash, "short")
}
