package routes

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// hold puts n plans in the hub's list as other computers' actions in that phase (a white-box shortcut: the walker's lockout had upgrade(done), setup(done),
// setup(failed) and stop(done)). It returns their ids, oldest first.
func (pe *provEnv) hold(t *testing.T, n int, phase string) []string {
	t.Helper()
	pe.p.mu.Lock()
	defer pe.p.mu.Unlock()
	var ids []string
	for i := 0; i < n; i++ {
		p := &provisionPlan{ID: newPlanID(), ServerID: fmt.Sprintf("ssh-other-%s-%d", phase, i), Label: fmt.Sprintf("Other %d", i), Mode: "daemon", Kind: kindUpgrade, phase: phase,
			created: time.Now().Add(time.Duration(i-n) * time.Second)}
		pe.p.plans[p.ID] = p
		ids = append(ids, p.ID)
		t.Cleanup(func() { // nothing runs them: they end with the test, so its wait for runs to end (quiesce) does not wait for them
			p.mu.Lock()
			p.phase = phaseDone
			p.mu.Unlock()
		})
	}
	return ids
}

// Task #26574 (walk MUST 2: "Four actions in 15 minutes lock every computer: 'finish or cancel a setup in progress first'", with upgrade(done), setup(done),
// setup(failed) and stop(done) in the list): a plan that is done, failed or only waiting for its person never counts toward the limit, so a new set up and an
// action on a registered computer both start. Mutant: the limit counts every plan kept.
func TestFinishedPlansNeverLockANewSetup(t *testing.T) {
	for _, phase := range []string{phaseDone, phaseFailed, phasePlanned, phaseKeys, phaseConnected} {
		t.Run(phase, func(t *testing.T) {
			me := newManageEnv(t)
			me.hold(t, provisionMaxActing+2, phase)
			code, v := me.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@new-box.example.com"})
			require.Equal(t, http.StatusCreated, code, "%v", v)
			code, v = me.plan(t, "start", nil)
			require.Equal(t, http.StatusCreated, code, "%v", v)
			_, v = me.do("POST", "/api/servers/provision/"+v["plan"].(string)+"/connect", nil)
			assert.Equal(t, phaseConnected, v["phase"], "a connect is not refused either: %v", v)
		})
	}
}

// Task #26574: four actions acting at once (connecting, trusting a key or running) are the limit. The answer names each, so the page can offer Watch and Cancel
// for it, and Cancel on one lets the next through. Mutants: no limit; the answer does not name them; a cancelled plan still counts.
func TestActingPlansHitTheLimitAndTheAnswerNamesThem(t *testing.T) {
	me := newManageEnv(t)
	ids := me.hold(t, provisionMaxActing-2, phaseRunning)
	ids = append(ids, me.hold(t, 1, phaseConnecting)...)
	ids = append(ids, me.hold(t, 1, phaseTrusting)...)
	me.hold(t, 3, phaseDone) // never named
	for _, req := range []map[string]any{{"target": "user@new-box.example.com"}, {"server_id": "ssh-box", "action": "upgrade"}, {"server_id": "ssh-box", "action": "start"}} {
		code, v := me.do("POST", "/api/servers/provision/plan", req)
		require.Equal(t, http.StatusTooManyRequests, code, "%v: %v", req, v)
		assert.Equal(t, "setup_in_progress", v["code"])
		assert.Equal(t, "Coral is already doing 4 things on other computers. Watch or cancel one, or wait for one to finish.", v["error"])
		named, _ := v["plans"].([]any)
		require.Len(t, named, provisionMaxActing, "%v", v)
		var got []string
		for i, n := range named {
			row := n.(map[string]any)
			got = append(got, row["plan"].(string))
			assert.Equal(t, "upgrade", row["kind"])
			assert.NotEmpty(t, row["label"])
			assert.NotEmpty(t, row["server_id"])
			_, err := time.Parse(time.RFC3339, row["started"].(string))
			assert.NoError(t, err)
			if i > 0 {
				assert.LessOrEqual(t, named[i-1].(map[string]any)["started"], row["started"], "oldest first")
			}
		}
		assert.ElementsMatch(t, ids, got)
	}
	code, _ := me.do("DELETE", "/api/servers/provision/"+ids[0], nil)
	require.Equal(t, http.StatusOK, code)
	code, v := me.plan(t, "upgrade", nil)
	require.Equal(t, http.StatusCreated, code, "a cancelled action frees its place: %v", v)
}

// Task #26574: plans made while there was room do not all act at once later: the limit is checked again when a plan starts to connect or run. Stop and Remove
// are never refused by it (task #26559: they are always the way out). Mutants: only the plan is checked; Stop is refused.
func TestTheLimitHoldsWhenAPlanStartsToActAndStopAlwaysGetsThrough(t *testing.T) {
	me := newManageEnv(t)
	code, v := me.plan(t, "start", nil)
	require.Equal(t, http.StatusCreated, code, "%v", v)
	waiting := v["plan"].(string)
	me.hold(t, provisionMaxActing, phaseRunning)
	code, v = me.do("POST", "/api/servers/provision/"+waiting+"/connect", nil)
	require.Equal(t, http.StatusTooManyRequests, code, "%v", v)
	assert.Equal(t, "setup_in_progress", v["code"])
	assert.Len(t, v["plans"], provisionMaxActing)
	_, v = me.do("GET", "/api/servers/provision/"+waiting, nil)
	assert.Equal(t, phasePlanned, v["phase"], "refused before it moved: it can connect once there is room")

	for _, action := range []string{"stop", "remove"} {
		code, v = me.plan(t, action, nil)
		assert.Equal(t, http.StatusCreated, code, "%s: %v", action, v)
	}
}

// Task #26574: the plans kept are bounded without ever refusing a person for them: past provisionMaxPlans, the oldest that is not acting is dropped (a done or
// failed one first), and an acting one is never dropped. Mutants: no bound; an acting plan dropped; the newest dropped.
func TestKeptPlansAreBoundedByDroppingTheOldestIdleOne(t *testing.T) {
	pe := newProvEnv(t, "known", "Linux x86_64", true)
	acting := pe.hold(t, 2, phaseRunning)
	waiting := pe.hold(t, 2, phasePlanned)
	done := pe.hold(t, provisionMaxPlans-4, phaseDone)
	code, v := pe.do("POST", "/api/servers/provision/plan", map[string]any{"target": "user@new-box.example.com"})
	require.Equal(t, http.StatusCreated, code, "%v", v)
	pe.p.mu.Lock()
	n := len(pe.p.plans)
	_, firstDone := pe.p.plans[done[0]]
	_, secondDone := pe.p.plans[done[1]]
	_, a0 := pe.p.plans[acting[0]]
	_, a1 := pe.p.plans[acting[1]]
	_, w0 := pe.p.plans[waiting[0]]
	pe.p.mu.Unlock()
	assert.Equal(t, provisionMaxPlans, n)
	assert.False(t, firstDone, "the oldest finished plan made room")
	assert.True(t, secondDone)
	assert.True(t, a0 && a1, "an acting plan is never dropped")
	assert.True(t, w0, "a finished plan goes before one a person may still be looking at")
}
