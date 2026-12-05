package routes

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/sshprov"
)

// Task #24448: Set up on a Mac that never had Coral made the instance id AFTER the start, and the Mac's start script refuses (exit 9) without one, so it could never start. The id is made first, a refusal of exit 9 has its own sentence, and an
// exit code nobody mapped is named.

func macStartPlan(t *testing.T, pe *provEnv) *provisionPlan {
	t.Helper()
	pe.p.version = "2.1.27"
	_, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@box.example.com"})
	plan := v["plan"].(string)
	pe.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	return pe.p.plan(plan)
}

func sshLog(t *testing.T, pe *provEnv) []string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(pe.dir, "ssh.log"))
	require.NoError(t, err)
	return strings.Split(string(b), "\n")
}

func TestSetUpMakesTheInstanceIdBeforeItStartsCoral(t *testing.T) {
	pe := newProvEnv(t, "known", "Darwin arm64", false)
	pl := macStartPlan(t, pe)
	_, _, _ = pe.p.realStartRemote(context.Background(), pl) // it goes on to read the key, which the fake far side does not make: only the order of the commands matters here
	ensure, start := -1, -1
	for i, l := range sshLog(t, pe) {
		if ensure < 0 && strings.Contains(l, "instance-id") && strings.Contains(l, "urandom") {
			ensure = i
		}
		if start < 0 && strings.Contains(l, "launchctl print") {
			start = i
		}
	}
	require.GreaterOrEqual(t, ensure, 0, "the id was made")
	require.GreaterOrEqual(t, start, 0, "Coral was started")
	assert.Less(t, ensure, start, "the instance id is made before the start command runs: the Mac's start refuses without one")
}

func TestAMacStartThatRefusesForNoInstanceIdSaysSoAndAnUnmappedCodeIsNamed(t *testing.T) {
	for name, c := range map[string]struct{ code, want string }{
		"no instance id": {"9", "has no instance id yet"},
		"unmapped code":  {"11", "exit code 11"},
	} {
		t.Run(name, func(t *testing.T) {
			pe := newProvEnv(t, "known", "Darwin arm64", false)
			real := filepath.Join(pe.dir, "ssh")
			wrap := filepath.Join(pe.dir, "ssh-mac")
			body := "#!/bin/sh\ncase \"$*\" in *'launchctl print'*) exit " + c.code + ";; esac\nexec '" + real + "' \"$@\"\n"
			require.NoError(t, os.WriteFile(wrap, []byte(body), 0o755))
			pe.p.runner.SSH = wrap
			_, _, err := pe.p.realStartRemote(context.Background(), macStartPlan(t, pe))
			var ie *sshprov.ErrInstall
			require.ErrorAs(t, err, &ie)
			assert.Equal(t, "start", ie.Step)
			assert.Contains(t, ie.Msg, c.want)
			assert.NotEqual(t, "Could not start Coral on that computer.", ie.Msg)
		})
	}
}

func TestTheNoInstanceIdSentenceIsAMacRefusalAndNeedsNoSecret(t *testing.T) {
	s := macRefusalSentence(sshprov.ErrNoInstanceID, "run Set up again")
	assert.Equal(t, "Coral on that computer has no instance id yet, so it was not started. Please run Set up again.", s)
}
