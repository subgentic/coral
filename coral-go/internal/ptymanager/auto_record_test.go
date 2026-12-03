package ptymanager

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/tmux"
)

// autoTerm is a terminal whose notices are held (why) until its foreground program is recorded.
type autoTerm struct {
	why, whyNot string
	cand        AgentCandidate
	recorded    []AgentCandidate
}

func (a *autoTerm) AgentNoticeTarget(context.Context, string, string, string) (bool, bool, string, bool) {
	if len(a.recorded) > 0 {
		return true, false, "", true
	}
	return false, false, a.why, true
}

func (a *autoTerm) AgentCandidate(context.Context, string, string, string, string) (AgentCandidate, string, error) {
	return a.cand, a.whyNot, nil
}

func (a *autoTerm) RecordAgent(_ context.Context, _, _, _ string, want AgentCandidate) (AgentCandidate, error) {
	a.recorded = append(a.recorded, want)
	return want, nil
}

// claudeInstall is a native Claude install: claude/versions/<v> and a launcher link to the newest.
func claudeInstall(t *testing.T) (cli, old, new string) {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)
	versions := filepath.Join(root, "claude", "versions")
	require.NoError(t, os.MkdirAll(versions, 0o755))
	old, new = filepath.Join(versions, "2.1.9"), filepath.Join(versions, "2.1.10")
	for _, f := range []string{old, new} {
		require.NoError(t, os.WriteFile(f, []byte("binary"), 0o755))
	}
	cli = filepath.Join(root, "claude-launcher")
	if err := os.Symlink(new, cli); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	return cli, old, new
}

// Task #23887: an agent CLI that restarted or updated is recorded by itself and gets the notice; anything else in its terminal is not, and gets nothing.
func TestAutoRecordTakesOnlyTheSameAgentCLI(t *testing.T) {
	cli, old, newer := claudeInstall(t)
	other := filepath.Join(filepath.Dir(cli), "vim")
	require.NoError(t, os.WriteFile(other, []byte("editor"), 0o755))
	autoRecordStable.Store(0)
	t.Cleanup(func() { autoRecordStable.Store(int64(600e6)); SetAutoRecorder(nil) })
	prog := func(image string, args ...string) AgentCandidate {
		return AgentCandidate{PID: 41, Start: "s", Program: filepath.Base(image), Image: image, Args: append([]string{"claude"}, args...)}
	}
	nested := prog(newer, "--resume", "x")
	nested.Under = "bash"
	unread := prog(newer)
	unread.Args = nil
	for i, c := range []struct {
		what   string
		term   *autoTerm
		record bool
	}{
		{"the CLI started again", &autoTerm{why: tmux.ReasonGone, cand: prog(newer, "--resume", "x")}, true},
		{"a process of the version before the update", &autoTerm{why: tmux.ReasonNotRecorded, cand: prog(old, "--session-id", "x")}, true},
		{"a plain shell: nothing in the foreground", &autoTerm{why: tmux.ReasonGone, whyNot: "nothing is in the foreground of the terminal"}, false},
		{"an editor", &autoTerm{why: tmux.ReasonGone, cand: prog(other, "notes.txt")}, false},
		{"the CLI under a shell started in the terminal", &autoTerm{why: tmux.ReasonGone, cand: nested}, false},
		{"claude update", &autoTerm{why: tmux.ReasonGone, cand: prog(newer, "update")}, false},
		{"claude -p", &autoTerm{why: tmux.ReasonGone, cand: prog(newer, "-p", "hi")}, false},
		{"arguments that cannot be read", &autoTerm{why: tmux.ReasonGone, cand: unread}, false},
		{"the recorded agent alive behind another program", &autoTerm{why: tmux.ReasonForeground, cand: prog(newer, "--resume", "x")}, false},
	} {
		sid := "6a1b2c3d-4e5f-4061-8a7b-9c0d1e2f3b0" + string(rune('0'+i))
		name := naming.SessionName("claude", sid)
		var logged []AutoRecord
		SetAutoRecorder(&AutoRecorder{Terminal: c.term, CLI: func(context.Context, string) string { return cli }, Recorded: func(_ context.Context, r AutoRecord) { logged = append(logged, r) }})
		blocked, _ := NoticeBlocked(context.Background(), c.term, name, "claude", sid, "board message")
		assert.Equal(t, !c.record, blocked, c.what)
		_, skipped := SkippedOf(name)
		assert.Equal(t, !c.record, skipped, c.what)
		if c.record {
			require.Len(t, c.term.recorded, 1, c.what)
			require.Len(t, logged, 1, c.what)
			assert.Equal(t, name, logged[0].Name, c.what)
		} else {
			assert.Empty(t, c.term.recorded, c.what)
			assert.Empty(t, logged, c.what)
		}
		clearSkipped(name)
	}
}
