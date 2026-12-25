package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29335 (Hub #28858): a server collaborator on Analytics, Resources, Queues and Automations, on the real router.

const (
	collabAreasID     = "hub-uid-0123456789abcdef0123456789abcdef"
	collabAreasSecret = "SECRET_CMD_29335"
)

type collabAreasRig struct {
	h                      http.Handler
	r                      *e2eRemote
	owner, collab, grantee map[string]string
	wf                     *store.Workflow
	run                    *store.WorkflowRun
	job                    *store.ScheduledJob
}

func newCollabAreasRig(t *testing.T) *collabAreasRig {
	t.Helper()
	r := newE2ERemote(t, "collab-areas", nil)
	g := &collabAreasRig{h: r.srv.Router(), r: r}
	ctx := t.Context()
	r.srv.cloudHandler.SetLinkedCheck(func() bool { return true })
	cs := store.NewCloudStore(r.db, store.NewRemoteServerStore(r.db, r.cfg.CoralDir()))
	require.NoError(t, cs.Save(ctx, "https://hub.example.invalid", "srv_1", "L", "coralhub_srv_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"))
	pinned, err := cs.PinOwnerUser(ctx, "srv_1", "hub-user-1234abcd")
	require.NoError(t, err)
	require.True(t, pinned)
	require.Equal(t, 200, call(g.h, "PUT", "/api/cloud/max-mode", `{"mode":"launch"}`, map[string]string{"Content-Type": "application/json"}).Code)
	g.owner = map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: "hub-user-1234abcd", "Content-Type": "application/json"}
	g.collab = map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubServerCollabHeader: collabAreasID, tunnel.HubCollabEpochHeader: "3", tunnel.HubUserHeader: "hub-user-5555eeee", "Content-Type": "application/json"}
	g.grantee = map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: "hub-user-9999ffff", "Content-Type": "application/json"}

	ws := store.NewWorkflowStore(r.db)
	// A workflow whose step is a command with a secret in it, and a run that failed with the secret in its error: what the definition and the output of a real workflow can hold (Security's S5).
	g.wf, err = ws.CreateWorkflow(ctx, &store.Workflow{Name: "w29335", Description: "deploy with " + collabAreasSecret, StepsJSON: `[{"name":"deploy","type":"shell","command":"curl -H 'Authorization: ` + collabAreasSecret + `' https://example.invalid"}]`,
		DefaultAgentJSON: "{}", BaseBranch: "main", MaxDurationS: 60, Enabled: 1})
	require.NoError(t, err)
	g.run, err = ws.CreateWorkflowRun(ctx, g.wf.ID, "api", nil)
	require.NoError(t, err)
	msg := "step 1 printed " + collabAreasSecret
	require.NoError(t, ws.SetRunStatus(ctx, g.run.ID, "failed", &msg))
	ss := store.NewScheduleStore(r.db)
	g.job, err = ss.CreateScheduledJob(ctx, &store.ScheduledJob{Name: "j29335", CronExpr: "* * * * *", RepoPath: "/tmp/" + collabAreasSecret, Prompt: "p " + collabAreasSecret, Enabled: 1})
	require.NoError(t, err)
	_, err = ss.CreateScheduledRun(ctx, g.job.ID, "2026-10-26T00:00:00Z", "failed")
	require.NoError(t, err)
	return g
}

// path is a concrete request for a route of the allow list: the seeded workflow, run and job where the route names one, and the query a read needs.
func (g *collabAreasRig) path(rt tunnel.CollabAreaRoute) (path, body string) {
	p := rt.Pattern
	switch {
	case strings.HasPrefix(p, "/api/workflows/runs/{id}"):
		p = strings.Replace(p, "{id}", itoa(g.run.ID), 1)
	case strings.HasPrefix(p, "/api/workflows/{id}"):
		p = strings.Replace(p, "{id}", itoa(g.wf.ID), 1)
	case strings.HasPrefix(p, "/api/workflows/by-name/"):
		p = strings.Replace(p, "{name}", g.wf.Name, 1)
	case strings.HasPrefix(p, "/api/scheduled/jobs/{id}"):
		p = strings.Replace(p, "{id}", itoa(g.job.ID), 1)
	}
	p = strings.NewReplacer("{id}", "1", "{name}", "none").Replace(p)
	switch rt.Pattern {
	case "/api/analytics/efficiency":
		p += "?metric=task_time&group_by=agent&range=7d"
	case "/api/analytics/tasks":
		p += "?range=7d&group_by=agent"
	case "/api/scheduled/validate-cron":
		body = `{"cron_expr":"*/5 * * * *"}`
	}
	return p, body
}

// scrub removes what differs between two reads of the same thing: the time an answer was made, the bounds of a window counted back from that time, and the per-group cost a collaborator is not sent.
func scrub(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for _, k := range []string{"generated_at", "cost_per_task", "cost_usd_per_unit"} {
			delete(x, k)
		}
		for _, k := range []string{"since", "until"} { // a window's bounds are the clock at each request
			if _, clock := x[k].(string); clock {
				delete(x, k)
			}
		}
		for k, e := range x {
			x[k] = scrub(e)
		}
	case []any:
		for i, e := range x {
			x[i] = scrub(e)
		}
	}
	return v
}

// Security's S8: on every read and check of the list a stamped collaborator is sent what the owner is sent through the Hub, field by field (the two per-group cost fields apart), and a grantee is
// refused as before. S5: nothing a workflow or a job says, and nothing a run printed, is in any of it.
func TestACollaboratorReadsEachAreaRouteAsTheOwnerDoesThroughTheHub(t *testing.T) {
	g := newCollabAreasRig(t)
	checked := 0
	for _, rt := range tunnel.CollabAreaRoutes() {
		if rt.Method == "POST" && rt.Pattern != "/api/scheduled/validate-cron" {
			continue // the three workflow actions have their own test
		}
		path, body := g.path(rt)
		key := rt.Method + " " + path
		ow := call(g.h, rt.Method, path, body, g.owner)
		co := call(g.h, rt.Method, path, body, g.collab)
		gr := call(g.h, rt.Method, path, body, g.grantee)
		assert.Equal(t, 403, gr.Code, key+": a grantee is refused as before")
		assert.Contains(t, gr.Body.String(), "owner_only", key)
		assert.NotEqual(t, 403, ow.Code, key+": the owner: "+ow.Body.String())
		assert.Less(t, ow.Code, 500, key+": the owner: "+ow.Body.String())
		assert.Equal(t, ow.Code, co.Code, key+": the collaborator's status is the owner's: "+co.Body.String())
		var a, b any
		require.NoError(t, json.Unmarshal(ow.Body.Bytes(), &a), key+": "+ow.Body.String())
		require.NoError(t, json.Unmarshal(co.Body.Bytes(), &b), key+": "+co.Body.String())
		assert.Equal(t, scrub(a), scrub(b), key+": field by field")
		for who, rec := range map[string]string{"owner": ow.Body.String(), "collaborator": co.Body.String()} {
			assert.NotContains(t, rec, collabAreasSecret, key+": "+who+": no command, prompt, folder or output crosses the Hub")
		}
		checked++
	}
	assert.Equal(t, 30, checked, "every read and check of server_collab_areas/1")

	// The definition and the run were really there to leak: at this computer the same reads carry them.
	local := call(g.h, "GET", "/api/workflows/"+itoa(g.wf.ID), "", nil)
	require.Equal(t, 200, local.Code, local.Body.String())
	assert.Contains(t, local.Body.String(), collabAreasSecret)
	// And a collaborator's workflow read is the list and status cut: these fields and no other.
	var one map[string]any
	require.NoError(t, json.Unmarshal(call(g.h, "GET", "/api/workflows/"+itoa(g.wf.ID), "", g.collab).Body.Bytes(), &one))
	for k := range one {
		assert.Contains(t, []string{"id", "name", "enabled", "step_count", "last_run"}, k, "a workflow through the Hub")
	}
	var run map[string]any
	require.NoError(t, json.Unmarshal(call(g.h, "GET", "/api/workflows/runs/"+itoa(g.run.ID), "", g.collab).Body.Bytes(), &run))
	for k := range run {
		assert.Contains(t, []string{"kind", "id", "job_name", "display_name", "workflow_name", "status", "trigger_type", "scheduled_at", "started_at", "finished_at", "duration_seconds", "error_code", "failed_step"}, k, "a run through the Hub")
	}
}

// What is not in the list stays the owner's: the cost of each task (S2), the Operator's own marks and record (S7).
func TestACollaboratorIsStillRefusedOutsideTheList(t *testing.T) {
	g := newCollabAreasRig(t)
	// The connector stamps no collaborator on these; a request that reached the machine without the stamp is the grantee's, which is what is sent here.
	for _, c := range [][2]string{{"GET", "/api/analytics/task-costs"}, {"GET", "/api/activity"}} {
		assert.False(t, tunnel.CollabStampRoute(c[0], c[1]), c[1])
		rec := call(g.h, c[0], c[1], "", g.grantee)
		assert.Equal(t, 403, rec.Code, c[1])
		assert.Contains(t, rec.Body.String(), "owner_only", c[1])
	}
}

func (g *collabAreasRig) areas(t *testing.T) map[string]bool {
	t.Helper()
	rec := call(g.h, "GET", "/api/cloud/status", "", nil)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	var st struct {
		Areas map[string]bool `json:"collab_areas"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &st))
	return st.Areas
}

// Each area has a switch at this computer: on by default, set only here, and off answers a collaborator 403 collab_area_off with the area's name before the handler runs. The owner is not asked.
func TestAnAreaTurnedOffAtThisComputerRefusesACollaboratorOnly(t *testing.T) {
	g := newCollabAreasRig(t)
	js := map[string]string{"Content-Type": "application/json"}
	assert.Equal(t, map[string]bool{"analytics": true, "resources": true, "queues": true, "automations": true}, g.areas(t), "every area is on until the person here turns one off")

	sample := map[string]string{"analytics": "/api/analytics/inbox-vs-chat", "resources": "/api/resources", "queues": "/api/queues", "automations": "/api/scheduled/jobs"}
	for _, area := range tunnel.CollabAreas() {
		require.Equal(t, 200, call(g.h, "GET", sample[area], "", g.collab).Code, area+": on")
		// Through the Hub nobody sets it, the owner included; neither does the general settings route.
		for who, hdr := range map[string]map[string]string{"the owner": g.owner, "a collaborator": g.collab} {
			rec := call(g.h, "PUT", "/api/cloud/collab-area", `{"area":"`+area+`","allow":false}`, hdr)
			assert.GreaterOrEqual(t, rec.Code, 400, area+": "+who+" through the Hub: "+rec.Body.String())
		}
		assert.Equal(t, 400, call(g.h, "PUT", "/api/settings", `{"hub_collab_area_`+area+`":"false"}`, js).Code, area+": the general settings route refuses the key")
		assert.True(t, g.areas(t)[area], area+": still on")

		rec := call(g.h, "PUT", "/api/cloud/collab-area", `{"area":"`+area+`","allow":false}`, js)
		require.Equal(t, 200, rec.Code, rec.Body.String())
		assert.False(t, g.areas(t)[area], area)
		off := call(g.h, "GET", sample[area], "", g.collab)
		assert.Equal(t, 403, off.Code, area)
		var out map[string]string
		require.NoError(t, json.Unmarshal(off.Body.Bytes(), &out), off.Body.String())
		assert.Equal(t, "collab_area_off", out["code"], area)
		assert.Equal(t, area, out["area"], area)
		assert.Equal(t, 200, call(g.h, "GET", sample[area], "", g.owner).Code, area+": the owner reads as before")
		for _, other := range tunnel.CollabAreas() {
			if other != area {
				assert.Equal(t, 200, call(g.h, "GET", sample[other], "", g.collab).Code, area+" off leaves "+other+" on")
			}
		}
		require.Equal(t, 200, call(g.h, "PUT", "/api/cloud/collab-area", `{"area":"`+area+`","allow":true}`, js).Code)
		assert.Equal(t, 200, call(g.h, "GET", sample[area], "", g.collab).Code, area+": on again")
	}
	assert.Equal(t, 400, call(g.h, "PUT", "/api/cloud/collab-area", `{"area":"teams","allow":false}`, js).Code, "an area that is not one of the four")
	assert.Equal(t, 400, call(g.h, "PUT", "/api/cloud/collab-area", `{"area":"queues"}`, js).Code, "allow is required")
}

func (g *collabAreasRig) activity(t *testing.T) []board.OperatorAction {
	t.Helper()
	rec := call(g.h, "GET", "/api/activity", "", nil)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	var list struct {
		Actions []board.OperatorAction `json:"actions"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &list))
	return list.Actions
}

// A collaborator's start and stop of a workflow are rows of the Operator's Activity under collab:<id>. A grantee starts and stops one as at v2.2.4 and no row names a collaborator for it; with
// Automations off at this computer the collaborator's start and stop are refused and nothing runs (Security's S6: the stamp gives nothing that was not there before).
func TestACollaboratorsWorkflowStartAndStopAreRecordedAsTheirs(t *testing.T) {
	g := newCollabAreasRig(t)
	ctx := t.Context()
	ws := store.NewWorkflowStore(g.r.db)
	empty, err := ws.CreateWorkflow(ctx, &store.Workflow{Name: "empty29335", StepsJSON: `[]`, DefaultAgentJSON: "{}", BaseBranch: "main", MaxDurationS: 60, Enabled: 1})
	require.NoError(t, err)
	pending := func() string {
		run, err := ws.CreateWorkflowRun(ctx, empty.ID, "api", nil)
		require.NoError(t, err)
		return itoa(run.ID)
	}
	collabRows := func() (out []board.OperatorAction) {
		for _, a := range g.activity(t) {
			if a.Action == board.ActCollabAction {
				out = append(out, a)
			}
		}
		return out
	}
	trigger, byName := "/api/workflows/"+itoa(empty.ID)+"/trigger", "/api/workflows/by-name/empty29335/trigger"

	// a grantee, as before: served, and no collaborator row
	require.Equal(t, 200, call(g.h, "POST", trigger, `{}`, g.grantee).Code)
	require.Equal(t, 200, call(g.h, "POST", "/api/workflows/runs/"+pending()+"/kill", `{}`, g.grantee).Code)
	require.Equal(t, 200, call(g.h, "POST", trigger, `{}`, g.owner).Code)
	assert.Empty(t, collabRows(), "a grantee's and the owner's start and stop are not a collaborator's")

	// a collaborator: served, and each is a row under their own id
	rec := call(g.h, "POST", trigger, `{}`, g.collab)
	require.Equal(t, 200, rec.Code, rec.Body.String())
	var started map[string]any
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &started))
	assert.Equal(t, "api", started["trigger_type"], "the run is the same run anyone's start makes")
	require.Equal(t, 200, call(g.h, "POST", byName, `{}`, g.collab).Code)
	killed := pending()
	require.Equal(t, 200, call(g.h, "POST", "/api/workflows/runs/"+killed+"/kill", `{}`, g.collab).Code)
	rows := collabRows()
	kinds := map[string]int{}
	for _, a := range rows {
		assert.Equal(t, "collab:"+collabAreasID, a.Actor, a.ItemKind)
		assert.Equal(t, "hub", a.Source, a.ItemKind)
		assert.Equal(t, itoa(empty.ID), a.ItemID, a.ItemKind)
		kinds[a.ItemKind]++
	}
	assert.Equal(t, map[string]int{"workflow_trigger": 2, "workflow_kill": 1}, kinds)

	// a stop that was refused (the run is over) writes no row
	assert.Equal(t, 409, call(g.h, "POST", "/api/workflows/runs/"+killed+"/kill", `{}`, g.collab).Code)
	assert.Len(t, collabRows(), 3)

	// Automations off at this computer: the collaborator is refused before the handler, nothing starts, and the grantee is as before
	require.Equal(t, 200, call(g.h, "PUT", "/api/cloud/collab-area", `{"area":"automations","allow":false}`, map[string]string{"Content-Type": "application/json"}).Code)
	runsBefore, err := ws.ListRunsForWorkflow(ctx, empty.ID, 200, 0, nil)
	require.NoError(t, err)
	live := pending()
	for _, p := range []string{trigger, byName, "/api/workflows/runs/" + live + "/kill"} {
		off := call(g.h, "POST", p, `{}`, g.collab)
		assert.Equal(t, 403, off.Code, p)
		assert.Contains(t, off.Body.String(), "collab_area_off", p)
	}
	runsAfter, err := ws.ListRunsForWorkflow(ctx, empty.ID, 200, 0, nil)
	require.NoError(t, err)
	assert.Len(t, runsAfter, len(runsBefore)+1, "only the run this test made itself")
	assert.Len(t, collabRows(), 3)
	assert.Equal(t, 200, call(g.h, "POST", "/api/workflows/runs/"+live+"/kill", `{}`, g.grantee).Code, "a grantee is not asked the collaborators' switch")
}
