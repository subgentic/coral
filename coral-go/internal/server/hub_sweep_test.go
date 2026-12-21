package server

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// QA's sweep (#3559 review), kept as the route-level guard a fixed field list needs: every View
// GET in the route census, through the tunnel with the real stamp, at view mode, with the
// parameters its query allow-list permits. No answer, whatever its status (an error that quotes
// a path included, Security's review), may carry the home directory as given or resolved. A new
// path field fails here even if hubPathFields doesn't list it.
func TestHubSweepNoHomeInAnyViewRoute(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("needs git")
	}
	r := newE2ERemote(t, "hub-sweep", nil)
	setHome(t, r.dir)
	gitIn := func(args ...string) {
		cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.test"}, args...)...)
		cmd.Dir = r.work
		out, err := cmd.CombinedOutput()
		require.NoError(t, err, string(out))
	}
	gitIn("init", "-q")
	require.NoError(t, os.WriteFile(filepath.Join(r.work, "README.md"), []byte("hi\n"), 0o600))
	gitIn("add", "README.md")
	gitIn("commit", "-qm", "init")
	require.NoError(t, os.WriteFile(filepath.Join(r.work, "README.md"), []byte("hi\nchanged\n"), 0o600))
	sid := r.launchDirectTerminal(t, r.work)
	name := r.sessionNameFor(sid)
	h := r.srv.Router()
	js := map[string]string{"Content-Type": "application/json"}
	// The terminal's own screen shows its working folder, as PowerShell's prompt always does
	// ("PS C:\Users\...\work\proj>"): typed here on every platform, so the sweep meets it on
	// Unix too and not only when the Windows prompt happens to be drawn in time.
	require.Equal(t, 200, call(h, "POST", "/api/sessions/live/"+name+"/send", `{"command":"pwd","agent_type":"terminal","session_id":"`+sid+`"}`, js).Code)
	require.Eventually(t, func() bool {
		rec := call(h, "GET", "/api/sessions/live/"+name+"/capture?agent_type=terminal&session_id="+sid, "", nil)
		return strings.Contains(rec.Body.String(), "proj")
	}, 15*time.Second, 100*time.Millisecond, "pwd shown on the terminal")
	// A board with a message and a task, so the board and task routes answer too.
	// Dev is the launched terminal, so a board peek at Dev has a terminal to read.
	require.Equal(t, 200, call(h, "POST", "/api/board/team/subscribe", `{"subscriber_id":"Dev","job_title":"Dev","session_name":"`+name+`"}`, js).Code)
	require.Equal(t, 200, call(h, "POST", "/api/board/team/messages", `{"subscriber_id":"Dev","content":"working on it"}`, js).Code)
	rec := call(h, "POST", "/api/board/team/tasks", `{"subscriber_id":"Operator","created_by":"Operator","title":"a task","assigned_to":"Dev"}`, js)
	require.Equal(t, 201, rec.Code, rec.Body.String())
	var task struct {
		ID      int64  `json:"id"`
		BoardID string `json:"board_id"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &task))
	require.NotEmpty(t, task.BoardID, "the task answer names its board: its diff is kept under it")
	// #3561 (d): one of everything a View route reads, so all of them answer (each created on
	// this computer, the cheapest way: a local call, a store row, or the file Coral would write).
	ctx := context.Background()
	rec = call(h, "PUT", "/api/agent/ui/1?session_id="+sid, `{"title":"p","html":"<p>x</p>"}`, js)
	require.Equal(t, 200, rec.Code, "agent UI panel: %s", rec.Body.String())
	rec = call(h, "POST", "/api/agent/artifacts?session_id="+sid, "an artifact", map[string]string{"X-Artifact-Name": "a.txt"})
	require.Equal(t, 201, rec.Code, "artifact: %s", rec.Body.String())
	var art struct {
		Digest string `json:"digest"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &art))
	artifactHex := strings.TrimPrefix(art.Digest, "sha256:")
	rec = call(h, "POST", "/api/board/team/tasks/"+strconv.FormatInt(task.ID, 10)+"/complete",
		`{"subscriber_id":"Operator","artifacts":[{"name":"notes.txt","content":"done"}]}`, js)
	require.Equal(t, 200, rec.Code, "task result: %s", rec.Body.String())
	rec = call(h, "POST", "/api/board/team/goals", `{"title":"a goal","subscriber_id":"Operator"}`, js)
	require.Equal(t, 201, rec.Code, "goal: %s", rec.Body.String())
	var goal struct {
		ID int64 `json:"id"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &goal))
	diff := []byte("diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n hi\n+changed\n")
	for _, p := range []string{
		filepath.Join(r.dir, "artifacts", "tasks", routes.TaskBoardKey(task.BoardID), strconv.FormatInt(task.ID, 10), "changes.diff"),
		filepath.Join(r.dir, "artifacts", "sessions", sid, "changes.diff"),
	} {
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o700))
		require.NoError(t, os.WriteFile(p, diff, 0o600))
	}
	transcript := filepath.Join(r.dir, ".claude", "projects", "x", sid+".jsonl")
	require.NoError(t, os.MkdirAll(filepath.Dir(transcript), 0o700))
	require.NoError(t, os.WriteFile(transcript, []byte(`{"type":"user","message":{"role":"user","content":"hi"},"timestamp":"2026-10-15T00:00:00.000Z"}`+"\n"), 0o600))
	require.NoError(t, store.NewSubagentStore(r.db).UpsertSubagent(ctx, &store.Subagent{SessionID: sid, SubagentID: "x"}))
	require.NoError(t, store.NewSessionStore(r.db).UpdateSessionPID(ctx, sid, 1))
	teamConfig, _ := json.Marshal(map[string]any{"working_dir": r.work, "agents": []map[string]any{{"name": "Dev", "working_dir": r.work}}})
	_, err := store.NewTeamStore(r.db).CreateTeam(ctx, &store.Team{Name: name, WorkingDir: r.work, ConfigJSON: string(teamConfig)})
	require.NoError(t, err)
	require.Equal(t, 200, call(h, "PUT", "/api/themes/"+name, `{"description":"d","base":"dark","variables":{}}`, js).Code, "theme")
	require.Equal(t, 201, call(h, "POST", "/api/views", `{"name":"v","html":"<p>x</p>"}`, js).Code, "view")
	// A step whose command names a folder under home (QA's #3561 case): through the hub it reads
	// "cd ~/work/proj && make test".
	steps, _ := json.Marshal([]map[string]any{{"name": "s", "type": "shell", "command": "cd " + r.work + " && make test", "args": []string{"--dir", r.work}}})
	wf, err := store.NewWorkflowStore(r.db).CreateWorkflow(ctx, &store.Workflow{Name: name, StepsJSON: string(steps)})
	require.NoError(t, err)
	_, err = store.NewScheduleStore(r.db).CreateScheduledJob(ctx, &store.ScheduledJob{Name: "nightly", CronExpr: "0 3 * * *",
		Timezone: "UTC", AgentType: "claude", RepoPath: r.work, Prompt: "run the checks", JobType: "workflow", WorkflowID: &wf.ID, Enabled: 1})
	require.NoError(t, err)
	_, err = store.NewWorkflowStore(r.db).CreateWorkflowRun(ctx, wf.ID, "manual", nil)
	require.NoError(t, err)

	// A workflow, its step commands and its runs are not for a view-only viewer (the operator, 2026-10-23): every workflow read needs Interact, so at View the hub gets the refusal and
	// nothing of the workflow, its command or the home folder it names (it was a View route, with the home shown as "~", until then).
	for _, p := range []string{"/api/workflows", "/api/workflows/by-name/" + name, "/api/workflows/" + strconv.FormatInt(wf.ID, 10), "/api/workflows/" + strconv.FormatInt(wf.ID, 10) + "/runs", "/api/workflows/runs/recent", "/api/workflows/runs/1"} {
		wfHub := call(h, "GET", p, "", map[string]string{tunnel.ViaHeader: cloud.ViaSecret()})
		require.Equal(t, 403, wfHub.Code, "%s: %s", p, wfHub.Body.String())
		require.Contains(t, wfHub.Body.String(), "not available through the Coral Hub in this access mode", p)
		require.NotContains(t, wfHub.Body.String(), "make test", p)
	}

	// #3561 (e): a missing task's (or board's) cost is a 404, not a 500.
	require.Equal(t, 404, call(h, "GET", "/api/board/team/tasks/999999/cost", "", nil).Code)
	require.Equal(t, 404, call(h, "GET", "/api/board/b-nosuchboard00/tasks/1/cost", "", nil).Code)
	require.Equal(t, 200, call(h, "PUT", "/api/cloud/max-mode", `{"mode":"view"}`, js).Code)
	hub := map[string]string{tunnel.ViaHeader: cloud.ViaSecret()}
	// Artifacts and pasted images are the owner's alone through the hub (#5575): the routes that serve them are swept as the owner (the stamped marker and the enrolled label), and a
	// plain hub caller is checked to be refused on each of them, not to leak.
	const sweepOwner = "hub-user-1234abcd"
	routes.SetHubOwnerLabel(func(context.Context) (string, error) { return sweepOwner, nil })
	t.Cleanup(func() { routes.SetHubOwnerLabel(nil) })
	owner := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: sweepOwner}
	ownerOnly := map[string]bool{"/api/artifacts/{id}/review-drafts": true, "/api/review-drafts/counts": true, "/api/artifacts/{id}/trust-preview": true, "/api/thread": true, "/api/threads": true, "/api/launch-disclosure": true, "/api/artifacts": true, "/api/artifacts/resolve": true, "/api/artifacts/{id}": true, "/api/artifacts/{id}/meta": true, "/api/artifacts/{id}/thumbnail": true, "/api/artifacts/{id}/comments": true, "/api/artifacts/{id}/readers": true,
		"/api/board/{project}/artifacts": true, "/api/board/{project}/cross-team/settings": true, "/api/session-artifacts": true, "/api/team-artifacts": true, "/api/board/{project}/tasks/{taskID}/artifact-content": true,
		"/api/saved": true, "/api/saved/{id}/message": true, // saved for later is the owner's alone since #5753
		"/api/artifacts/{id}/versions": true, "/api/artifacts/series/{series_id}": true, "/api/artifacts/series/{series_id}/versions": true, // the owner's version list and series reads (#11354)
		"/api/board/{project}/glossary": true, "/api/board/{project}/glossary/{id}": true, // a team's words are the owner's alone through the hub (#24907)
		"/api/board/{project}/proposals": true, "/api/proposals": true, // what agents asked to add is the owner's alone through the hub (#11389)
		"/api/operator-asks": true, // the questions agents asked the Operator are the owner's alone (#11417)
		"/api/away":          true, // the away counts are the owner's alone (#19628)
		"/api/needs-you":     true, // what is waiting for the Operator is the owner's alone (#11596)
		"/api/activity":      true, // the record of what the Operator did in Needs you, read only, the owner's alone (#12070)
		"/api/chief":         true, // which agent the Operator recorded as Chief is the owner's alone through the hub (#11470)
		"/api/board/{project}/orchestrator-grant": true, "/api/board/{project}/lifecycle-log": true, "/api/board/{project}/guide-roster": true, "/api/artifacts/{id}/private": true, // the grant to a board's orchestrator and its log are the owner's alone (#11432)
		"/api/board/{project}/artifacts/{digest}/edit": true, "/api/board/{project}/artifacts/{digest}/edit/send": true, // what the Markdown editor may do with a file is the owner's alone (#13757)
		"/api/custom-modes": true, "/api/custom-models": true, // the custom models are the owner's alone through the hub (#5996)
		"/api/skills/search":  true,                                                                                                                                                   // the skills menu is the owner's alone through the hub (#19430)
		"/api/scheduled/jobs": true, "/api/scheduled/jobs/{jobID}": true, "/api/scheduled/jobs/{jobID}/runs": true, "/api/scheduled/runs/recent": true, "/api/automations/runs": true, // the automations reads are the owner's alone, with a field list (#19570)
		"/api/workflows": true, "/api/workflows/runs/recent": true, "/api/workflows/by-name/{name}": true, "/api/workflows/{workflowID}": true, "/api/workflows/{workflowID}/runs": true, "/api/workflows/runs/{runID}": true,
		"/api/board/{project}/tasks/{taskID}/changes.diff": true, "/api/sessions/live/{name}/attachment/{ref}": true, // a task's diff and a chat's pasted image are the owner's alone through the hub (#19629)
		"/api/skills": true, "/api/skills/{id}": true, // the Skills page's two reads are the owner's alone through the hub (#19627)
		// Hub parity batch A (#20257): the class A reads are the owner's alone through the hub.
		"/api/board-seats/foreign": true, "/api/board/{project}/goal-requests": true, "/api/board/{project}/groups": true, "/api/board/{project}/groups/{groupID}/members": true, "/api/board/{project}/messages/check": true, "/api/board/{project}/peek": true, "/api/board/{project}/queue": true, "/api/board/{project}/reminder": true, "/api/board/{project}/waits": true, "/api/board/{project}/waits/poll": true, "/api/resources/{name}": true, "/api/search-access/log": true, "/api/sessions/live/{name}/waiting": true, "/api/sessions/live/{sessionID}/agent-candidate": true, "/api/sessions/resolve": true, "/api/tasks/runs": true, "/api/tasks/runs/{runID}": true, "/api/teams/detail/{name}/uncommitted": true, "/api/waiting-on-agent": true,
		"/api/queues":           true,                                                                                                                                                       // summary counts only; the sweep must prove non-owner refusal before the owner read (#24877)
		"/api/queues/templates": true, "/api/queues/{name}": true, "/api/spend-queues": true, "/api/spend-queues/{name}": true, "/api/merges/queues": true, "/api/merges/queues/{id}": true, // the queue detail reads are the owner's alone through the hub (task #25576)
		"/api/resource-spread": true, "/api/merges": true, // the spread panel and the Merges view are the owner's alone through the hub (task #26297)
		"/api/live/settings":           true, // the Live switches are the owner's alone through the hub (#28289)
		"/api/live/links/{id}/preview": true, // a Hub-started link's preview: the owner's alone, and only with "Allow Live from the Hub" on (#28291)
		"/api/live/links/stop-targets": true, // which one-agent Live links a phone can Stop: the owner's alone, four fields each (#25896)
		"/api/resources":               true} // the resource queue's list is the owner's alone through the hub, notes redacted (#16140)

	golden, err := os.ReadFile("testdata/cloud_routes.golden")
	require.NoError(t, err)
	homes := homeForms(r.dir) // as given, resolved, and JSON-escaped (#3914)
	repl := strings.NewReplacer("{name}", name, "{sessionID}", sid, "{project}", "team", "{boardName}", "team",
		"{taskID}", strconv.FormatInt(task.ID, 10), "{goalID}", strconv.FormatInt(goal.ID, 10), "{runID}", "1", "{jobID}", "1", "{workflowID}", "1", "{groupID}", "g", "{id}", "1",
		"{digest}", artifactHex, "{category}", "x", "{agentName}", "x", "{subagentID}", "x", "{folderName}", "x", "{name}", name)
	var leaks, tried []string
	answered := 0
	for _, line := range strings.Split(string(golden), "\n") {
		f := strings.Fields(line)
		if len(f) != 3 || f[0] != "GET" || f[2] != "view" || strings.HasPrefix(f[1], "/ws/") {
			continue
		}
		path := repl.Replace(f[1])
		if f[1] == "/api/board/{project}/guide-asks" { // a guide's own read (#11457): for the owner and for anyone else it is not found, so it is not a route that answers 200 here
			require.Equal(t, 404, call(h, "GET", path, "", owner).Code, "the owner is not a guide")
			continue
		}
		if f[1] == "/api/artifacts/{id}" {
			path = "/api/artifacts/" + artifactHex
		}
		if f[1] == "/api/skills/{id}" { // a skill id is 32 lowercase hex digits (#19627); the rig has none, so the owner's answer is the route's own 404 (the plain hub caller was refused above)
			path = "/api/skills/" + strings.Repeat("c", 32)
		}
		if f[1] == "/api/artifacts/resolve" { // which artifact a shortened link means (#9841): it needs a link to answer 200 (none matches in the rig)
			path = "/api/artifacts/resolve?link=" + artifactHex[:8]
		}
		if f[1] == "/api/artifacts/{id}/private" { // the manager's private mark on that artifact (#11457)
			path = "/api/artifacts/" + artifactHex + "/private"
		}
		if f[1] == "/api/artifacts/{id}/thumbnail" { // use a real digest before the owner gate; the rig stores text, so its derivative is unavailable
			path = "/api/artifacts/" + artifactHex + "/thumbnail"
		}
		if f[1] == "/api/artifacts/{id}/meta" { // the facts of that artifact (#5465)
			path = "/api/artifacts/" + artifactHex + "/meta"
		}
		if f[1] == "/api/artifacts/{id}/readers" { // who can read that artifact (#5577)
			path = "/api/artifacts/" + artifactHex + "/readers"
		}
		if f[1] == "/api/artifacts/{id}/trust-preview" { // the owner's trust record of that artifact (#14730)
			path = "/api/artifacts/" + artifactHex + "/trust-preview"
		}
		if f[1] == "/api/artifacts/{id}/versions" { // the version list of that artifact (#11354)
			path = "/api/artifacts/" + artifactHex + "/versions"
		}
		if f[1] == "/api/artifacts/{id}/review-drafts" { // a reviewer's drafts of that artifact (#21189)
			path = "/api/artifacts/" + artifactHex + "/review-drafts"
		}
		if f[1] == "/api/artifacts/{id}/comments" { // the comments of that artifact (#5176)
			path = "/api/artifacts/" + artifactHex + "/comments"
		}
		if f[1] == "/api/sessions/live/{name}/attachment/{ref}" { // a chat's pasted image (#19629): a reference is 32 hex characters
			path = "/api/sessions/live/" + name + "/attachment/" + strings.Repeat("ab", 16)
		}
		q := hubSweepQuery(f[1], sid)
		rec := call(h, "GET", path+q, "", hub)
		if f[1] == "/api/goal-links" { // the Hub's service-only read (#7364): refused without the service stamp (an owner and a viewer included), and answered with it for one request id
			require.Equal(t, 403, rec.Code, "%s through the hub without the service stamp: %s", f[1], rec.Body.String())
			require.Contains(t, rec.Body.String(), "service_only", f[1])
			require.Equal(t, 403, call(h, "GET", path+"?request_id=x", "", owner).Code, "the owner is not the service")
			rec = call(h, "GET", path+"?request_id=sweep", "", map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubServiceHeader: "1", tunnel.HubAskBoardHeader: "team"})
		}
		if ownerOnly[f[1]] {
			plain := rec
			require.Equal(t, 403, plain.Code, "%s through the hub without the owner marker: %s", f[1], plain.Body.String())
			require.Contains(t, plain.Body.String(), "owner_only", f[1])
			rec = call(h, "GET", path+q, "", owner)
		}
		tried = append(tried, f[1]+" "+strconv.Itoa(rec.Code))
		if rec.Code != 200 && os.Getenv("SWEEP_DEBUG") == "1" {
			t.Logf("NON200 %s%s -> %d %.160s", path, q, rec.Code, rec.Body.String())
		}
		// The template routes fetch only names GitHub's listings hold (#3619, Security's SHOULD on
		// H2): the placeholder "x" isn't one, so its answer is a 404 template_not_found, which is
		// the route answering.
		// /api/sessions/resolve names a session only by its live process (#3864); the rig's
		// session has none, so its answer is a 404 "no matching session" (the reply has no path).
		resolveAnswered := f[1] == "/api/sessions/resolve" && rec.Code == 404 && strings.Contains(rec.Body.String(), "no matching session")
		// GET /api/system/update is on in every build (#13258); the rig has no updater program beside it to ask, so its answer is the route's own fixed 500 "update status is unavailable" (no path, no updater text): the route answering.
		updateOff := f[1] == "/api/system/update" && (rec.Code == 404 || (rec.Code == 500 && strings.Contains(rec.Body.String(), "update status is unavailable")))
		// GET /api/saved/{id}/message names a bookmark; the rig has none, so the owner's answer is the route's 404 "no such saved message" (#5753).
		savedAbsent := f[1] == "/api/saved/{id}/message" && rec.Code == 404 && strings.Contains(rec.Body.String(), "no such saved message")
		// The owner's version list and series reads (#11354) name an artifact in a series; the rig's is in none, so the owner's answer is the route's own 404 (the plain hub caller was refused above).
		versionsAbsent := ownerOnly[f[1]] && (strings.HasSuffix(f[1], "/versions") || strings.HasPrefix(f[1], "/api/artifacts/series/")) && (rec.Code == 404 || rec.Code == 400)
		// The editor's capability read (#13757) names a file of the board; the rig's artifact is on no team, so the owner's answer is the route's own 404 (the plain hub caller was refused above).
		editAbsent := ownerOnly[f[1]] && (strings.HasSuffix(f[1], "/edit") || strings.HasSuffix(f[1], "/edit/send")) && (rec.Code == 404 || rec.Code == 409) // 409 not_an_edit: the rig's artifact is no saved edit
		// The chat's pasted image (#19629) names an image in the session's transcript; the rig's has none, so the owner's answer is the route's own 404 "no such attachment" (the plain hub caller was refused above).
		attachmentAbsent := f[1] == "/api/sessions/live/{name}/attachment/{ref}" && rec.Code == 404 && strings.Contains(rec.Body.String(), "no such attachment")
		skillAbsent := f[1] == "/api/skills/{id}" && rec.Code == 404 && strings.Contains(rec.Body.String(), "no such skill")
		thumbnailAbsent := f[1] == "/api/artifacts/{id}/thumbnail" && rec.Code == 404 && strings.Contains(rec.Body.String(), "thumbnail unavailable")
		// The thread reads (#14440) need a team and a goal or task of it: the rig sends neither, so the owner's answer is the route's own 400 or 404 (the plain hub caller was refused above).
		threadAbsent := (f[1] == "/api/thread" || f[1] == "/api/threads") && (rec.Code == 400 || rec.Code == 404)
		// Hub parity batch A (#20257): a resource and a task run are named by the rig with placeholders that match none, so the owner's answer is the route's own 404 (the plain hub caller was refused above).
		batchAAbsent := (f[1] == "/api/resources/{name}" && rec.Code == 404 && strings.Contains(rec.Body.String(), "no such resource")) || (f[1] == "/api/tasks/runs/{runID}" && rec.Code == 404 && strings.Contains(rec.Body.String(), "run not found"))
		// The queue detail reads (task #25576) name a queue the rig does not have, so the owner's answer is the route's own 404; the merge queue read answers the stamped owner (task #26297) and its own 404 for the rig's missing queue.
		queueDetailAbsent := (f[1] == "/api/queues/{name}" || f[1] == "/api/spend-queues/{name}") && rec.Code == 404 || (f[1] == "/api/merges/queues/{id}" && rec.Code == 404 && strings.Contains(rec.Body.String(), "no such merge queue")) // the owner now passes the read gate (task #26297), and the rig has no queue
		// The Live preview of a Hub-started link (#28291) answers the owner only with "Allow Live from the Hub" on, on a link started from the Hub: the rig has neither, so the owner's answer is the route's own typed refusal (the plain hub caller was refused above).
		livePreviewRefused := ownerOnly[f[1]] && f[1] == "/api/live/links/{id}/preview" && ((rec.Code == 403 && strings.Contains(rec.Body.String(), "live_from_hub_off")) || (rec.Code == 404 && (strings.Contains(rec.Body.String(), "live_closed") || strings.Contains(rec.Body.String(), "not_found"))))
		if rec.Code == 200 || livePreviewRefused || queueDetailAbsent || batchAAbsent || skillAbsent || attachmentAbsent || thumbnailAbsent || threadAbsent || versionsAbsent || editAbsent || resolveAnswered || updateOff || savedAbsent || (strings.HasPrefix(f[1], "/api/templates/") && rec.Code == 404 && strings.Contains(rec.Body.String(), "template_not_found")) {
			answered++
		}
		for _, home := range homes {
			if strings.Contains(sweepScreenless(f[1], rec.Body.String()), home) {
				leaks = append(leaks, f[1]+" ("+strings.Join(jsonFieldsHolding(rec.Body.String(), home), ", ")+")")
				break
			}
		}
	}
	sort.Strings(tried)
	t.Logf("tried %d View GETs: %s", len(tried), strings.Join(tried, ", "))
	if len(leaks) > 0 {
		t.Errorf("home path through the tunnel on: %s", strings.Join(leaks, ", "))
	}
	// The sweep only guards what answers: if the rig or the stamp broke, every route would be
	// refused and nothing checked.
	require.Equal(t, len(tried), answered, "every View route answers 200 through the tunnel (#3561 (d)): %s", strings.Join(tried, ", "))
}

var hubSweepQueries = func() map[string]string {
	src, _ := os.ReadFile("../../pkg/tunnel/routes_query.go")
	out := map[string]string{}
	for _, m := range regexp.MustCompile(`"GET ([^"]+)":\s*"([^"]*)"`).FindAllStringSubmatch(string(src), -1) {
		out[m[1]] = m[2]
	}
	return out
}()

func hubSweepQuery(route, sid string) string {
	key := regexp.MustCompile(`\{[^}]+\}`).ReplaceAllString(route, "{}")
	allowed, ok := hubSweepQueries[key]
	if !ok {
		return ""
	}
	vals := map[string]string{"target": "Dev", "session_id": sid, "filepath": "README.md", "agent_type": "terminal", "q": "hi", "query": "hi",
		"dir": ".", "message_index": "0", "window": "5", "pids": "1", "page": "1", "limit": "5", "subscriber_id": "x", "timeout": "1", "ref": "1", // ref: GET /api/record-actors (#25364)
		"since": time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)} // since: GET /api/away (#19628)
	if route == "/api/record-actors" { // kind names a record kind here, an artifact kind on the artifact lists (#25364)
		vals["kind"] = "terminal_input"
	}
	var parts []string
	for _, k := range strings.Split(allowed, ",") {
		k = strings.TrimSuffix(k, "*")
		if v, ok := vals[k]; ok {
			parts = append(parts, k+"="+v)
		}
	}
	if len(parts) == 0 {
		return ""
	}
	return "?" + strings.Join(parts, "&")
}

// withoutTerminalScreen is a JSON answer without the terminal's screen: its "capture" field (the
// poll) and its "pane_capture" field (the session detail), which the hub is shown as written
// (hubLongText; the terminal websocket streams the same screen). A prompt there can show the
// working folder: PowerShell's always does ("PS C:\Users\...>"), and the test types pwd so
// every platform shows it. The sweep is about the paths Coral itself answers (#3914; the
// Windows-only failure on /api/sessions/live/{name} was its pane_capture, v1.4.72's gate).
func withoutTerminalScreen(body string) string {
	var m map[string]any
	if json.Unmarshal([]byte(body), &m) != nil {
		return body
	}
	screen := false
	for _, k := range []string{"capture", "pane_capture"} {
		if _, ok := m[k]; ok {
			delete(m, k)
			screen = true
		}
	}
	if !screen {
		return body
	}
	b, _ := json.Marshal(m)
	return string(b)
}

// jsonFieldsHolding names the JSON fields (dotted, [] for list elements) whose string value
// contains needle: which part of an answer carries a path.
func jsonFieldsHolding(body, needle string) []string {
	var v any
	if json.Unmarshal([]byte(body), &v) != nil {
		return []string{"(not JSON)"}
	}
	var out []string
	var walk func(path string, v any)
	walk = func(path string, v any) {
		switch x := v.(type) {
		case map[string]any:
			for k, val := range x {
				walk(strings.TrimPrefix(path+"."+k, "."), val)
			}
		case []any:
			for _, val := range x {
				walk(path+"[]", val)
			}
		case string:
			if strings.Contains(x, needle) {
				out = append(out, path)
			}
		}
	}
	walk("", v)
	sort.Strings(out)
	return out
}

// sweepScreenless is withoutTerminalScreen for a route: GET /api/board/{project}/peek answers an agent's pane text in "output", a terminal screen as capture is, which shows the working folder wherever the agent's shell does (#20257).
func sweepScreenless(route, body string) string {
	body = withoutTerminalScreen(body)
	if route != "/api/board/{project}/peek" {
		return body
	}
	var m map[string]any
	if json.Unmarshal([]byte(body), &m) != nil {
		return body
	}
	delete(m, "output")
	b, _ := json.Marshal(m)
	return string(b)
}
