//go:build !windows

package heavy

import (
	"bytes"
	"context"
	"errors"
	"io"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// wordsTransport is a box that only says what it is told on stderr, then ends.
func wordsTransport(stderr string) Transport {
	return func(ctx context.Context) (Conn, error) {
		outR, outW := io.Pipe()
		errR, errW := io.Pipe()
		go func() {
			_, _ = errW.Write([]byte(stderr))
			outW.Close()
			errW.Close()
		}()
		return Conn{Stdin: nopWriteCloser{io.Discard}, Stdout: outR, Stderr: errR, Wait: func() error { return nil }}, nil
	}
}

// Task #24198: a run says whether its command started, and a box fault only before that (Security's MUST 8).
func TestARunSeparatesABoxFaultFromTheCommandsOwnFailure(t *testing.T) {
	dir := gitRepo(t)
	put(t, dir, "a.txt", "x\n")
	run := func(tr Transport, command string) (int, Outcome, string) {
		var out, errw bytes.Buffer
		var o Outcome
		code, _ := Run(context.Background(), RunOptions{Worktree: dir, Command: command, Agent: "x", MaxSeconds: 30, Limits: ClientLimits{Files: 100, Bytes: 1 << 20}, Out: &out, Err: &errw, Transport: tr, Outcome: &o})
		return code, o, errw.String()
	}

	code, o, _ := run(inProcessTransport(cfgForClient(t)), "exit 3")
	assert.Equal(t, 3, code)
	assert.True(t, o.Started)
	assert.Empty(t, o.SetupFault, "a command that failed is the command's failure, never the box's")

	code, o, errs := run(wordsTransport(Trailer+MarkAccepted+"\nCORAL-SETUP-FAILED: the run folder: no space left\n"+Trailer+"setup-failed: the run folder: no space left\n"), "true")
	assert.Equal(t, ExitSetupFailed, code)
	assert.Equal(t, "the run folder: no space left", o.SetupFault)
	assert.Contains(t, errs, "CORAL-SETUP-FAILED: the run folder: no space left", "the person sees the marked line")
	assert.NotContains(t, errs, Trailer)

	code, o, _ = run(wordsTransport(Trailer+MarkAccepted+"\n"), "true")
	assert.Equal(t, ExitConnection, code)
	assert.NotEmpty(t, o.SetupFault, "the wrapper accepted and the connection ended before it said started: the box's")

	code, o, _ = run(wordsTransport(Trailer+MarkAccepted+"\n"+Trailer+MarkStarted+"\n"), "true")
	assert.Equal(t, ExitConnection, code)
	assert.True(t, o.Started)
	assert.Empty(t, o.SetupFault, "once the command started a lost connection is never taken for the box's fault: it is not run again")

	_, o, _ = run(func(context.Context) (Conn, error) { return Conn{}, errors.New("ssh missing") }, "true")
	assert.Contains(t, o.SetupFault, "connection could not be started")

	assert.Equal(t, "a b", oneLine("a\nb"), "one plain line")
	require.Less(t, len(oneLine(string(make([]byte, 500)))), 201)
}
