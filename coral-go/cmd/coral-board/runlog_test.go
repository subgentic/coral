package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// The tee keeps the run's whole output, standard output and error, while the caller still sees it all (a filter after --run keeps working).
func TestARunLogHoldsTheWholeOutputAndTheCallerStillSeesIt(t *testing.T) {
	dir := t.TempDir()
	realOut, realErr := os.Stdout, os.Stderr
	seenR, seenW, err := os.Pipe()
	require.NoError(t, err)
	os.Stdout, os.Stderr = seenW, seenW
	path, stop := startRunLogIn(dir, "abc123", 1<<20, 20)
	fmt.Println("FAIL: TestSomething")
	fmt.Fprintln(os.Stderr, "stderr line")
	stop()
	os.Stdout, os.Stderr = realOut, realErr
	seenW.Close()
	seen, _ := io.ReadAll(seenR)
	require.NotEmpty(t, path)
	require.Equal(t, dir, filepath.Dir(path))
	require.Contains(t, filepath.Base(path), "abc123")
	got, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Contains(t, string(got), "FAIL: TestSomething")
	require.Contains(t, string(got), "stderr line")
	require.Contains(t, string(seen), "FAIL: TestSomething", "the caller sees the output as before")
	require.Contains(t, string(seen), "stderr line")
	require.Equal(t, realOut, os.Stdout, "stop puts the real output back")
}

// The log is bounded: past the cap its start is cut and the newest output stays.
func TestARunLogNeverGrowsPastItsCapAndKeepsTheEnd(t *testing.T) {
	dir := t.TempDir()
	realOut, realErr := os.Stdout, os.Stderr
	null, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	require.NoError(t, err)
	defer null.Close()
	os.Stdout, os.Stderr = null, null
	const limit = 4096
	path, stop := startRunLogIn(dir, "big", limit, 20)
	for i := 0; i < 2000; i++ {
		fmt.Printf("line %05d\n", i)
	}
	fmt.Println("THE LAST LINE")
	stop()
	os.Stdout, os.Stderr = realOut, realErr
	info, err := os.Stat(path)
	require.NoError(t, err)
	require.LessOrEqual(t, info.Size(), int64(limit))
	got, _ := os.ReadFile(path)
	require.True(t, strings.HasSuffix(string(got), "THE LAST LINE\n"), "the end of the output is kept")
	require.Contains(t, string(got), "the start of this output was cut")
	require.NotContains(t, string(got), "line 00000\n")
}

// Old logs are pruned when a run starts: the newest few stay.
func TestOldRunLogsArePruned(t *testing.T) {
	dir := t.TempDir()
	base := time.Now().Add(-time.Hour)
	for i := 0; i < 8; i++ {
		p := filepath.Join(dir, fmt.Sprintf("run-old-%d.log", i))
		require.NoError(t, os.WriteFile(p, []byte("x"), 0o600))
		require.NoError(t, os.Chtimes(p, base.Add(time.Duration(i)*time.Minute), base.Add(time.Duration(i)*time.Minute)))
	}
	require.NoError(t, os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("x"), 0o600))
	realOut, realErr := os.Stdout, os.Stderr
	_, stop := startRunLogIn(dir, "new", 1<<20, 4)
	stop()
	os.Stdout, os.Stderr = realOut, realErr
	var names []string
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		names = append(names, e.Name())
	}
	require.ElementsMatch(t, []string{"run-old-5.log", "run-old-6.log", "run-old-7.log", "notes.txt", logNameOf(t, dir)}, names, "the newest 3 old logs, the new one and a file that is not a log")
}

func logNameOf(t *testing.T, dir string) string {
	t.Helper()
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), "run-2") {
			return e.Name()
		}
	}
	t.Fatal("no new log")
	return ""
}
