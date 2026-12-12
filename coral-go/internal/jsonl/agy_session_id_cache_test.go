package jsonl

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"

	"github.com/stretchr/testify/require"
)

// agyFileCoralSessionID opened the file, scanned 25 lines and decoded each into a map on every pass (task #26152: 10% of the live profile's allocations). The answer is kept
// by path, size and mtime: an unchanged file is not read again, and a changed one is.
func TestAgyFileCoralSessionIDIsCachedUntilTheFileChanges(t *testing.T) {
	agyIDCache.reset()
	p := filepath.Join(t.TempDir(), "transcript.jsonl")
	row := func(id string) string {
		return fmt.Sprintf(`{"type":"user","content":"Coral session metadata:\n%s %s\n"}`+"\n", at.CoralSessionMarkerPrefix, id)
	}
	id1 := "11111111-1111-4111-8111-111111111111"
	id2 := "22222222-2222-4222-8222-222222222222"
	require.NoError(t, os.WriteFile(p, []byte(row(id1)), 0o600))
	before := agyIDReads.Load()
	require.Equal(t, id1, agyFileCoralSessionID(p))
	require.Equal(t, id1, agyFileCoralSessionID(p))
	require.Equal(t, id1, agyFileCoralSessionID(p))
	require.Equal(t, before+1, agyIDReads.Load(), "the file was read once for three calls")

	require.NoError(t, os.WriteFile(p, []byte(row(id2)), 0o600))
	require.NoError(t, os.Chtimes(p, time.Now(), time.Now().Add(time.Minute)))
	require.Equal(t, id2, agyFileCoralSessionID(p), "a changed file is read again")
	require.Equal(t, before+2, agyIDReads.Load())

	none := filepath.Join(t.TempDir(), "transcript.jsonl")
	require.NoError(t, os.WriteFile(none, []byte(`{"type":"user","content":"hello"}`+"\n"), 0o600))
	require.Equal(t, "", agyFileCoralSessionID(none))
	n := agyIDReads.Load()
	require.Equal(t, "", agyFileCoralSessionID(none))
	require.Equal(t, n, agyIDReads.Load(), "a file with no marker is not read again either")
}

func BenchmarkAgyFileCoralSessionID(b *testing.B) {
	agyIDCache.reset()
	p := filepath.Join(b.TempDir(), "transcript.jsonl")
	var s string
	for i := 0; i < 24; i++ {
		s += fmt.Sprintf(`{"type":"step","n":%d,"content":"%s"}`+"\n", i, string(make([]byte, 0)))
	}
	s += fmt.Sprintf(`{"type":"user","content":"x %s 11111111-1111-4111-8111-111111111111"}`+"\n", at.CoralSessionMarkerPrefix)
	require.NoError(b, os.WriteFile(p, []byte(s), 0o600))
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		agyFileCoralSessionID(p)
	}
}
