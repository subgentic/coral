package resources

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/proctree"
)

// Task #29235 (design-14170, option b): a hold is a lease on the process tree its claim started, not on the shell that ran the claim. A job that outlives its shell (nohup, a `&` whose shell returned) is
// handed to the system's first process: it is no longer below the shell, and before this the slot went back while the job still ran.

// A shell that leads its own process group (what an agent's tool call runs in): the job stays in that group after the shell has ended.
func TestAJobThatOutlivesItsShellKeepsTheSlotThroughTheShellsProcessGroup(t *testing.T) {
	g := newHookRig(t)
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 500, PPID: agentPID, PGID: 500, Command: "sh -c claim; nohup job &"},
		proctree.Proc{PID: 501, PPID: 500, PGID: 500, Command: "coral-board resource claim mac-heavy"})
	g.bgClaim("s-a", "Agent A", "call-1", 500)
	// the claim returned, the shell started the job and ended at once: no look ever saw the job below the shell
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 502, PPID: 1, PGID: 500, Command: "go test ./...", CPU: 80})
	g.h.After("s-a", "call-1")
	assert.Equal(t, []string{"Agent A"}, g.holders(), "the call ended and the shell is gone, but what the claim started still runs")
	for i := 0; i < 3; i++ {
		g.add(20 * time.Minute) // past the 30 minute lease: the running job renews it
	}
	assert.Equal(t, []string{"Agent A"}, g.holders())
	g.dropProc(502)
	g.h.Sweep()
	assert.Empty(t, g.holders(), "the last process of the claim is gone: the slot is back at the next look")
}

// What an orphaned job starts is the claim's as well: a runner that forks its workers after its shell ended.
func TestTheChildrenOfAnOrphanedJobCountToo(t *testing.T) {
	g := newHookRig(t)
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 500, PPID: agentPID, PGID: 500, Command: "sh -c claim; setsid runner &"},
		proctree.Proc{PID: 501, PPID: 500, PGID: 500, Command: "coral-board resource claim mac-heavy"})
	g.bgClaim("s-a", "Agent A", "call-1", 500)
	g.dropProc(501)
	g.addProc(proctree.Proc{PID: 502, PPID: 500, PGID: 502, Command: "runner"}) // its own group: only its place below the shell says whose it is
	g.h.Sweep()                                                                 // seen once below the shell
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 502, PPID: 1, PGID: 502, Command: "runner"},
		proctree.Proc{PID: 503, PPID: 502, PGID: 502, Command: "worker", CPU: 90})
	g.h.After("s-a", "call-1")
	assert.Equal(t, []string{"Agent A"}, g.holders(), "the runner was seen below the shell: it and its worker are the claim's")
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 503, PPID: 1, PGID: 502, Command: "worker", CPU: 90}) // the runner ended; its worker goes on, now below the first process
	g.h.Sweep()
	assert.Equal(t, []string{"Agent A"}, g.holders(), "the worker was seen as the claim's: it still is")
	g.dropProc(503)
	g.h.Sweep()
	assert.Empty(t, g.holders())
}

// A shell that leads no group (it shares the agent's): nothing is taken from the group, so another call's work cannot keep the slot; a job that was seen below the shell is still followed.
func TestAShellThatLeadsNoGroupTakesNothingFromTheGroup(t *testing.T) {
	g := newHookRig(t)
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 500, PPID: agentPID, PGID: agentPID, Command: "sh -c claim"},
		proctree.Proc{PID: 501, PPID: 500, PGID: agentPID, Command: "coral-board resource claim mac-heavy"})
	g.bgClaim("s-a", "Agent A", "call-1", 500)
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 600, PPID: agentPID, PGID: agentPID, Command: "sh -c other"},
		proctree.Proc{PID: 601, PPID: 600, PGID: agentPID, Command: "go test ./other", CPU: 90}) // another tool call of the same agent, in the same group
	g.h.After("s-a", "call-1")
	assert.Empty(t, g.holders(), "the claim's shell is gone and started nothing: another call's work is not its work")
}

// A number that the system gave to another program is not the job that was seen.
func TestAReusedProcessNumberIsNotTheClaimsJob(t *testing.T) {
	g := newHookRig(t)
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 500, PPID: agentPID, PGID: agentPID, Command: "sh -c claim; job &"},
		proctree.Proc{PID: 501, PPID: 500, PGID: agentPID, Command: "coral-board resource claim mac-heavy"})
	g.bgClaim("s-a", "Agent A", "call-1", 500)
	g.dropProc(501)
	g.addProc(proctree.Proc{PID: 502, PPID: 500, PGID: agentPID, Command: "go test ./..."})
	g.h.Sweep()
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 502, PPID: 1, PGID: 502, Command: "somebody else's daemon", CPU: 90})
	g.h.After("s-a", "call-1")
	assert.Empty(t, g.holders(), "the same number, another program")
}

// The agent's session ending still frees everything, whatever runs.
func TestASessionThatEndedFreesTheSlotEvenWhileAnOrphanedJobRuns(t *testing.T) {
	g := newHookRig(t)
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "claude"},
		proctree.Proc{PID: 500, PPID: agentPID, PGID: 500, Command: "sh"})
	g.bgClaim("s-a", "Agent A", "call-1", 500)
	g.setProcs(proctree.Proc{PID: 502, PPID: 1, PGID: 500, Command: "go test ./...", CPU: 80})
	g.h.After("s-a", "call-1")
	require.Equal(t, []string{"Agent A"}, g.holders())
	g.h.SessionEnded("s-a")
	assert.Empty(t, g.holders())
}

// A hold with no known tool call is judged by the same tree: an orphaned job that works is not "idle".
func TestAnOrphanedWorkingJobIsNotIdle(t *testing.T) {
	g := newHookRig(t)
	var told []string
	g.h.o.Notify = func(agent, text string) { told = append(told, text) }
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "codex"},
		proctree.Proc{PID: 500, PPID: agentPID, PGID: 500, Command: "bash -c claim; nohup job &"})
	_, err := g.m.Claim(context.Background(), "mac-heavy", "Agent A", "bg")
	require.NoError(t, err)
	g.h.BindHand("s-a", "Agent A", "mac-heavy", nil, 500, agentPID)
	g.setProcs(proctree.Proc{PID: agentPID, PPID: 1, PGID: agentPID, Command: "codex"},
		proctree.Proc{PID: 502, PPID: 1, PGID: 500, Command: "go test ./...", CPU: 80})
	for i := 0; i < 4; i++ {
		g.add(5 * time.Minute)
	}
	assert.Equal(t, []string{"Agent A"}, g.holders(), "past the 3 minute idle grace: the job works")
	assert.Empty(t, told)
	g.dropProc(502)
	g.add(15 * time.Second)
	g.add(3*time.Minute + time.Second)
	assert.Empty(t, g.holders(), "nothing of the claim is left: taken back after the grace, as any idle hold")
}

func TestParseGroupsReadsTheGroupColumn(t *testing.T) {
	ps := proctree.ParseGroups("  500   100   500   0.0 sh -c claim; job &\n  502     1   500  81,5 go test ./... -run 7 500\nnot a row\n")
	require.Len(t, ps, 2)
	assert.Equal(t, proctree.Proc{PID: 500, PPID: 100, PGID: 500, Command: "sh -c claim; job &"}, ps[0])
	assert.Equal(t, proctree.Proc{PID: 502, PPID: 1, PGID: 500, CPU: 81.5, Command: "go test ./... -run 7 500"}, ps[1])
}
