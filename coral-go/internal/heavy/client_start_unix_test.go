//go:build !windows

package heavy

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #23727: two runs sent to epoch printed nothing past staging for ten minutes and held both of its slots; nothing noticed. A run that makes no progress before its command starts is now stopped.

// hungTransport is ssh that connected and then nothing: what the far end does with the stream is far(in, errw); it ends only when the run's context does (killing ssh).
func hungTransport(far func(in io.Reader, errw io.Writer)) Transport {
	return func(ctx context.Context) (Conn, error) {
		inR, inW := io.Pipe()
		outR, outW := io.Pipe()
		errR, errW := io.Pipe()
		go func() {
			if far != nil {
				far(inR, errW)
			}
		}()
		done := make(chan struct{})
		go func() {
			<-ctx.Done()
			inR.CloseWithError(errors.New("ssh killed"))
			outW.Close()
			errW.Close()
			close(done)
		}()
		return Conn{Stdin: inW, Stdout: outR, Stderr: errR, Wait: func() error { <-done; return errors.New("signal: killed") }}, nil
	}
}

// syncBuffer is a bytes.Buffer the run's goroutines may write while the test reads it.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}
func (s *syncBuffer) String() string { s.mu.Lock(); defer s.mu.Unlock(); return s.b.String() }

func runWatched(t *testing.T, tr Transport, command string, within time.Duration) (int, string, string, []string) {
	t.Helper()
	dir := gitRepo(t)
	put(t, dir, "big.bin", strings.Repeat("x", 4<<20)) // more than any pipe holds: a far end that stops reading stops the send
	var out, errw syncBuffer
	var mu sync.Mutex
	var stages []string
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	code, err := Run(ctx, RunOptions{Worktree: dir, Command: command, Agent: "Frontend Dev", MaxSeconds: 60, Limits: ClientLimits{Files: 100, Bytes: 16 << 20}, Out: &out, Err: &errw, Transport: tr,
		StartWithin: within, OnStage: func(s string) { mu.Lock(); stages = append(stages, s); mu.Unlock() }})
	require.NoError(t, err)
	require.NoError(t, ctx.Err(), "the run ended by itself, not by the test's limit")
	mu.Lock()
	defer mu.Unlock()
	return code, out.String(), errw.String(), append([]string(nil), stages...)
}

func TestARunThatConnectsAndTakesNothingIsStoppedAsNeverStarted(t *testing.T) {
	start := time.Now()
	code, _, errw, stages := runWatched(t, hungTransport(nil), "echo never", 300*time.Millisecond)
	assert.Equal(t, ExitStalled, code)
	assert.Contains(t, errw, "never started on the other machine")
	assert.Contains(t, errw, "while connecting: nothing was taken", "says which step hung")
	assert.Less(t, time.Since(start), 10*time.Second, "stopped after the quiet spell, not at the lease's end")
	assert.Equal(t, []string{StageSending}, stages)
}

func TestARunWhoseFilesStopMovingIsStoppedAndSaysHowFarTheyGot(t *testing.T) {
	far := func(in io.Reader, errw io.Writer) {
		if _, err := ReadHeader(in); err != nil {
			return
		}
		_, _ = io.WriteString(errw, Trailer+MarkAccepted+"\n")
		_, _ = io.CopyN(io.Discard, in, 64<<10) // a little of the archive, then it stops reading (a stalled unpack)
	}
	code, _, errw, _ := runWatched(t, hungTransport(far), "echo never", 300*time.Millisecond)
	assert.Equal(t, ExitStalled, code)
	assert.Contains(t, errw, "read the run but stopped taking the files after", errw)
}

func TestARunWhoseFilesAreSentButWhoseCommandNeverStartsIsStopped(t *testing.T) {
	far := func(in io.Reader, errw io.Writer) {
		if _, err := ReadHeader(in); err != nil {
			return
		}
		_, _ = io.WriteString(errw, Trailer+MarkAccepted+"\n")
		_, _ = io.Copy(io.Discard, in) // takes every file, never starts the command
	}
	code, _, errw, stages := runWatched(t, hungTransport(far), "echo never", 300*time.Millisecond)
	assert.Equal(t, ExitStalled, code)
	assert.Contains(t, errw, "after the files were sent", errw)
	assert.Equal(t, []string{StageSending, StageStarting}, stages)
}

// A command that runs quietly for longer than the watch is not a stall: the wrapper said it started.
func TestAQuietCommandThatStartedIsNotStopped(t *testing.T) {
	code, out, errw, stages := runWatched(t, inProcessTransport(cfgForClient(t)), "sleep 1; echo done-quietly", 200*time.Millisecond)
	assert.Equal(t, 0, code, errw)
	assert.Contains(t, out, "done-quietly")
	assert.NotContains(t, errw, "never started")
	assert.NotContains(t, errw, Trailer, "the marks are not shown to the person")
	assert.Equal(t, []string{StageSending, StageStarting, StageRunning}, stages)
}

// An older wrapper says nothing until its last line: once its files are sent, a quiet command is never taken for a stall.
func TestAQuietCommandOnAnOlderWrapperWithoutMarksIsNotStopped(t *testing.T) {
	cfg := cfgForClient(t)
	old := func(ctx context.Context) (Conn, error) {
		inR, inW := io.Pipe()
		outR, outW := io.Pipe()
		errR, errW := io.Pipe()
		done := make(chan struct{})
		mid, midW := io.Pipe()
		go func() { // the wrapper's stderr without the marks this change added
			sc := bufio.NewScanner(mid)
			for sc.Scan() {
				if l := sc.Text(); l != Trailer+MarkAccepted && l != Trailer+MarkStarted {
					_, _ = io.WriteString(errW, l+"\n")
				}
			}
			errW.Close()
			close(done)
		}()
		go func() { Serve(ctx, inR, outW, midW, cfg); outW.Close(); midW.Close() }()
		return Conn{Stdin: inW, Stdout: outR, Stderr: errR, Wait: func() error { <-done; return nil }}, nil
	}
	code, out, errw, _ := runWatched(t, old, "sleep 1; echo old-wrapper-done", 200*time.Millisecond)
	assert.Equal(t, 0, code, errw)
	assert.Contains(t, out, "old-wrapper-done")
	assert.NotContains(t, errw, "never started")
}

// The marks are not the last line: a command's own exit still comes back, and an older client, which passes them over, still reads the exit.
func TestTheMarksAreNotTheTrailer(t *testing.T) {
	var got []string
	var w bytes.Buffer
	tr := &TrailerReader{W: &w, OnMark: func(m string) { got = append(got, m) }}
	_, _ = io.WriteString(tr, Trailer+MarkAccepted+"\n"+Trailer+MarkStarted+"\nhello\n"+Trailer+"exit 3\n")
	tr.Flush()
	assert.Equal(t, "exit 3", tr.Trailer())
	assert.Equal(t, "hello\n", w.String())
	assert.Equal(t, []string{MarkAccepted, MarkStarted}, got)
	oldClient := &TrailerReader{W: io.Discard}
	_, _ = io.WriteString(oldClient, Trailer+MarkAccepted+"\n"+Trailer+MarkStarted+"\n"+Trailer+"exit 0\n")
	assert.Equal(t, "exit 0", oldClient.Trailer())
}

// The watch is off when StartWithin is 0: the old behaviour for heavy run and any caller that does not ask.
func TestNoWatchWithoutStartWithin(t *testing.T) {
	w := newStartWatch(0, nil, 10)
	w.now = func() time.Time { return time.Now().Add(time.Hour) }
	assert.Equal(t, "", w.check(w.now()))
}
