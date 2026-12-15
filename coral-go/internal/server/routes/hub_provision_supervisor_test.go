package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	terms "github.com/subgentic/coral/pkg/license"
)

// Task #26611: after a good Start, setup or upgrade, the hub reads what keeps Coral up on that computer (sshprov.Runner.Supervisor, a fixed command) and keeps it on the server's row, for one line on its
// page. A read that says nothing, or a kind sshprov does not know, warns and keeps what was stored; it never fails the action it follows.

func storedSupervisor(t *testing.T, pe *provEnv, id string) string {
	t.Helper()
	rs, err := pe.e.h.store.Get(context.Background(), id)
	require.NoError(t, err)
	return rs.Supervisor
}

func TestStartCoralRecordsHowCoralRestartsThereWithTheRealRead(t *testing.T) {
	me := newManageEnv(t)
	me.stoppedUntilStarted()
	require.Equal(t, "", storedSupervisor(t, me.provEnv, "ssh-box"), "a row from before has no value")
	done := me.runStart(t)
	assert.Equal(t, "ok", stepStates(done)["verify"], "%v", done)
	// the fake far computer has no systemctl, so the start falls back to nohup and records it in <install>/supervisor; the hub reads that file back
	assert.Equal(t, sshprov.SupervisorNohup, storedSupervisor(t, me.provEnv, "ssh-box"))
}

func TestManageUpgradeRecordsHowCoralRestartsThere(t *testing.T) {
	me := newManageEnv(t)
	want := config.ReportedVersion()
	me.p.readSupervisor = func(context.Context, sshprov.Target) string { return sshprov.SupervisorSystemd }
	me.p.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		me.mu.Lock()
		defer me.mu.Unlock()
		if me.sawStart() {
			return RemoteHealth{Status: store.RemoteStatusOnline, Version: want}
		}
		return RemoteHealth{Status: store.RemoteStatusOnline, Version: "0.0.0-a"}
	}
	_, v := me.plan(t, "upgrade", nil)
	plan := v["plan"].(string)
	_, st := me.do("POST", "/api/servers/provision/"+plan+"/connect", nil)
	require.Equal(t, "connected", st["phase"])
	code, _ := me.do("POST", "/api/servers/provision/"+plan+"/run", map[string]any{"accept_terms": true, "terms_sha256": terms.EULADigest()})
	require.Equal(t, 202, code)
	me.waitPhase(t, plan, "done")
	assert.Equal(t, sshprov.SupervisorSystemd, storedSupervisor(t, me.provEnv, "ssh-box"))
}

func TestSetUpRecordsHowCoralRestartsThere(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	pe.p.readSupervisor = func(context.Context, sshprov.Target) string { return sshprov.SupervisorSystemd }
	runToEnd(t, pe, "done")
	assert.Equal(t, sshprov.SupervisorSystemd, storedSupervisor(t, pe, "ssh-box-example-com"))
}

func TestAFailedOrUnknownSupervisorReadNeverFailsTheStartAndKeepsWhatWasStored(t *testing.T) {
	for _, read := range []string{"", "evil; rm -rf /", "upstart"} {
		t.Run(read, func(t *testing.T) {
			me := newManageEnv(t)
			me.stoppedUntilStarted()
			require.NoError(t, me.e.h.store.SetSupervisor(context.Background(), "ssh-box", sshprov.SupervisorSystemd))
			me.p.readSupervisor = func(context.Context, sshprov.Target) string { return read }
			done := me.runStart(t)
			st := stepStates(done)
			assert.Equal(t, "ok", st["start"], "%v", done)
			assert.Equal(t, "ok", st["verify"], "%v", done)
			assert.Equal(t, "done", done["phase"])
			assert.Equal(t, sshprov.SupervisorSystemd, storedSupervisor(t, me.provEnv, "ssh-box"), "a read that says nothing known keeps the stored kind")
		})
	}
}

func TestAStartThatFailsRecordsNoSupervisor(t *testing.T) {
	me := newManageEnv(t)
	me.stoppedUntilStarted()
	reads := 0
	me.p.readSupervisor = func(context.Context, sshprov.Target) string { reads++; return sshprov.SupervisorSystemd }
	me.p.checkHealth = func(context.Context, *store.RemoteServer, string) RemoteHealth {
		return RemoteHealth{Status: store.RemoteStatusUnreachable}
	}
	_, v := me.plan(t, "start", nil)
	plan := v["plan"].(string)
	me.connectAndRun(t, plan, map[string]any{}, 202)
	me.waitPhase(t, plan, "failed")
	assert.Equal(t, 0, reads, "nothing is read when Coral did not answer")
	assert.Equal(t, "", storedSupervisor(t, me.provEnv, "ssh-box"))
}
