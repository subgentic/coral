package jsonl

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Forty sessions and seven consumers, reusing the reader as the server does.
// The pre-change baseline used seven independent readers. Each file includes
// multi-MB history; appended tool-result lines carry ordinary metadata.
func BenchmarkClaudeTeamAppend(b *testing.B) {
	const sessions, consumers = 40, 7
	line := []byte(`{"type":"user","version":"2.1.300","permissionMode":"default","timestamp":"2026-12-12T00:00:00Z","message":{"content":[{"type":"tool_result","content":"` + strings.Repeat("x", 32<<10) + `"}]}}` + "\n")
	seed := []byte(`{"type":"assistant","version":"2.1.300","message":{"model":"claude-test"},"timestamp":"2026-12-12T00:00:00Z"}` + "\n" + `{"type":"system","subtype":"turn_duration","timestamp":"2026-12-12T00:00:00Z"}` + "\n")
	readers := make([]*SessionReader, consumers)
	for i := range readers {
		readers[i] = NewSessionReader(readers[0])
	}
	files := make([]*os.File, sessions)
	dir := b.TempDir()
	for i := range files {
		path := filepath.Join(dir, fmt.Sprintf("%d.jsonl", i))
		f, err := os.Create(path)
		if err != nil {
			b.Fatal(err)
		}
		files[i] = f
		b.Cleanup(func() { f.Close() })
		for j := 0; j < 64; j++ {
			if _, err := f.Write(line); err != nil {
				b.Fatal(err)
			}
		}
		if _, err := f.Write(seed); err != nil {
			b.Fatal(err)
		}
		for _, r := range readers {
			r.getOrCreateSessionCache(fmt.Sprint(i)).path = path
			r.ReadClaudeTurnEvent(fmt.Sprint(i), "")
		}
	}
	b.SetBytes(int64(sessions * len(line)))
	b.ReportAllocs()
	b.ResetTimer()
	for n := 0; n < b.N; n++ {
		for i, f := range files {
			if _, err := f.Write(line); err != nil {
				b.Fatal(err)
			}
			for _, r := range readers {
				r.ReadClaudeAPIError(fmt.Sprint(i), "")
				r.ReadClaudePermissionMode(fmt.Sprint(i), "")
				r.ReadClaudeVersion(fmt.Sprint(i), "")
				r.ReadClaudeTurnEvent(fmt.Sprint(i), "")
			}
		}
	}
}
