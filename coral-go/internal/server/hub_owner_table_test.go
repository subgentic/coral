package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #5610: the route table (pkg/tunnel) is the one list of the owner's routes. The connector stamps the marker from it (pkg/tunnel's census, through the real connector) and the machine refuses a
// non-owner from it: this census sends, through the real router, a grantee and a marker of another label to EVERY route the table marks owner-only, and the owner too, and holds the answers.
func TestEveryOwnerOnlyRouteOfTheTableRefusesANonOwnerOnTheRealRouter(t *testing.T) {
	r := newE2ERemote(t, "owner-table", nil)
	h := r.srv.Router()
	js := map[string]string{"Content-Type": "application/json"}
	ctx := t.Context()
	r.srv.cloudHandler.SetLinkedCheck(func() bool { return true })
	cs := store.NewCloudStore(r.db, store.NewRemoteServerStore(r.db, r.cfg.CoralDir()))
	require.NoError(t, cs.Save(ctx, "https://hub.example.invalid", "srv_1", "L", "coralhub_srv_abcd1234_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"))
	pinned, err := cs.PinOwnerUser(ctx, "srv_1", "hub-user-1234abcd")
	require.NoError(t, err)
	require.True(t, pinned)
	require.Equal(t, 200, call(h, "PUT", "/api/cloud/max-mode", `{"mode":"launch"}`, js).Code)

	owner := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: "hub-user-1234abcd", "Content-Type": "application/json"}
	grantee := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubUserHeader: "hub-user-9999ffff", "Content-Type": "application/json"}
	otherOwner := map[string]string{tunnel.ViaHeader: cloud.ViaSecret(), tunnel.HubRoleHeader: "owner", tunnel.HubUserHeader: "hub-user-9999ffff", "Content-Type": "application/json"}

	refused := func(code int, body string) bool {
		var out struct {
			Code string `json:"code"`
		}
		return code == 403 && json.Unmarshal([]byte(body), &out) == nil && out.Code == "owner_only"
	}
	checked := 0
	for _, route := range tunnel.OwnerRoutes() {
		if !route.Mode.Refuses() {
			continue
		}
		segs := strings.Split(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(route.Pattern, "{hex64}", strings.Repeat("a", 64)), "{goal}", "goal:team-a:1"), "{diff}", "diff:coral-go-team:agent-12345:0123456789abcdef"), "{hex32}", strings.Repeat("a", 32)), "/")
		for i, seg := range segs {
			if strings.HasPrefix(seg, "{") {
				segs[i] = "x"
			}
		}
		path := strings.Join(segs, "/")
		body := ""
		if route.Method != "GET" {
			body = "{}"
		}
		key := route.Method + " " + path
		g := call(h, route.Method, path, body, grantee)
		assert.True(t, refused(g.Code, g.Body.String()), "%s: a grantee gets 403 owner_only, got %d %s", key, g.Code, g.Body.String())
		o := call(h, route.Method, path, body, otherOwner)
		assert.True(t, refused(o.Code, o.Body.String()), "%s: a marker with another label gets 403 owner_only, got %d %s", key, o.Code, o.Body.String())
		ow := call(h, route.Method, path, body, owner)
		assert.False(t, refused(ow.Code, ow.Body.String()), "%s: the owner is not refused as a non-owner: %d %s", key, ow.Code, ow.Body.String())
		checked++
	}
	assert.GreaterOrEqual(t, checked, 14, "every owner-only route of the table was driven")
}

// The owner decision has one implementation: nothing but hub_owner.go reads the owner marker or runs the stamp checks, and every owner-only refusal goes through refuseNonOwner.
func TestTheOwnerDecisionHasOneImplementation(t *testing.T) {
	dir := filepath.Join("routes")
	entries, err := os.ReadDir(dir)
	require.NoError(t, err)
	scanned := 0
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") || name == "hub_owner.go" {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, name))
		require.NoError(t, err)
		src := string(b)
		scanned++
		assert.NotContains(t, src, "identifyOwner(", "%s: the stamp checks live in hub_owner.go only", name)
		assert.NotContains(t, src, "tunnel.HubRoleHeader", "%s: the owner marker is read in hub_owner.go only", name)
		for _, h := range []string{"tunnel.HubOrgHeader", "tunnel.HubTeamRoleHeader", "tunnel.HubUserIDHeader"} {
			assert.NotContains(t, src, h, "%s: a team's stamp is read in hub_owner.go only (#7061)", name)
		}
		assert.NotContains(t, src, "refuseArtifactsToNonOwner", "%s: one refusal helper, refuseNonOwner", name)
	}
	assert.Greater(t, scanned, 100, "the scan must not go blind")
}

// The set of owner routes is pinned here, so that a route cannot leave the table (and stop being stamped and refused) without this test saying so: a change to it is a reviewed act.
func TestTheOwnerRoutesOfTheTableAreTheReviewedSet(t *testing.T) {
	want := map[string]string{
		"GET /api/launch-disclosure": "owner-only", "GET /api/device-keys/list": "owner-only", "GET /api/device-keys/link": "owner-only", // the trusted-device list, display only (#19971)
		"GET /api/artifacts": "owner-only", "GET /api/artifacts/resolve": "owner-only", "GET /api/artifacts/{hex64}": "owner-only", "GET /api/artifacts/{hex64}/meta": "owner-only", "GET /api/artifacts/{hex64}/thumbnail": "owner-only", "GET /api/artifacts/{hex64}/comments": "owner-only", "GET /api/artifacts/{goal}/comments": "owner-only", "GET /api/artifacts/{diff}/comments": "owner-only", "GET /api/artifacts/{hex64}/readers": "owner-only",
		"DELETE /api/artifacts/{hex64}": "owner-only", "PUT /api/artifacts/{hex64}/star": "owner-only", "DELETE /api/artifacts/{hex64}/star": "owner-only", "POST /api/artifacts/{hex64}/opened": "owner-only", // the star (#9819) and the opened version (#13910)
		// Hub parity batch A (#20257)
		"GET /api/board-seats/foreign": "owner-only", "GET /api/board/{project}/goal-requests": "owner-only", "GET /api/board/{project}/groups": "owner-only", "GET /api/board/{project}/groups/{groupID}/members": "owner-only", "GET /api/board/{project}/messages/check": "owner-only", "GET /api/board/{project}/peek": "owner-only", "GET /api/board/{project}/queue": "owner-only", "GET /api/board/{project}/reminder": "owner-only", "GET /api/board/{project}/waits": "owner-only", "GET /api/board/{project}/waits/poll": "owner-only", "GET /api/resources/{name}": "owner-only", "GET /api/search-access/log": "owner-only", "GET /api/sessions/live/{name}/waiting": "owner-only", "GET /api/sessions/live/{sessionID}/agent-candidate": "owner-only", "GET /api/sessions/resolve": "owner-only", "GET /api/tasks/runs": "owner-only", "GET /api/tasks/runs/{runID}": "owner-only", "GET /api/teams/detail/{name}/uncommitted": "owner-only", "GET /api/waiting-on-agent": "owner-only", "POST /api/scheduled/validate-cron": "owner-only",
		"GET /api/board/{project}/glossary": "owner-only", "GET /api/board/{project}/glossary/{id}": "owner-only", // a team's words (#24907)
		"GET /api/resource-spread": "owner-only", "GET /api/merges": "owner-only", // the Queue tab's spread panel and the Merges view (#26297)
		"GET /api/board/{project}/proposals":               "owner-only",
		"GET /api/proposals":                               "owner-only",
		"POST /api/board/{project}/proposals/{id}/approve": "owner-only", "POST /api/board/{project}/goals/{id}/driver": "owner-only", "POST /api/board/{project}/goals/{id}/done-state": "owner-only", "POST /api/sessions/record-agents": "owner-only", "POST /api/board/{project}/goals/{id}/move": "owner-only", // #13517
		"POST /api/board/{project}/proposals/{id}/reject": "owner-only",
		"PUT /api/teams/detail/{name}/daily-knowledge":    "owner-only", "PUT /api/teams/detail/{name}/daily-knowledge/auto-apply": "owner-only", "POST /api/teams/detail/{name}/daily-knowledge/accept": "owner-only", "POST /api/teams/detail/{name}/daily-knowledge/revert": "owner-only", // #13928
		"GET /api/board/{project}/artifacts": "owner-only", "GET /api/board/{project}/tasks/{id}/artifact-content": "owner-only", "GET /api/board/{project}/tasks/{id}/changes.diff": "owner-only", "GET /api/sessions/live/{name}/attachment/{ref}": "owner-only",
		"GET /api/session-artifacts": "owner-only", "GET /api/team-artifacts": "owner-only", "GET /api/settings/prompt-inspection": "owner-only", "PUT /api/board/{project}/settings": "owner-only",
		"POST /api/board/{project}/cross-team/enable": "owner-only-hub", "POST /api/board/{project}/cross-team/disable": "owner-only-hub",
		"POST /api/board/{project}/cross-team/files/enable": "owner-only-hub", "POST /api/board/{project}/cross-team/files/disable": "owner-only-hub",
		"GET /api/board/{project}/cross-team/settings": "owner-only-hub",
		"GET /api/custom-models":                       "owner-only", "PUT /api/custom-models": "owner-only", // #5996
		"GET /api/custom-modes": "owner-only", "PUT /api/custom-modes": "owner-only", // #15950
		"GET /api/artifacts/{hex64}/review-drafts": "owner-only", "POST /api/artifacts/{hex64}/review-drafts": "owner-only", "POST /api/artifacts/{hex64}/review-drafts/send": "owner-only", "PATCH /api/artifacts/{hex64}/review-drafts/{id}": "owner-only", "DELETE /api/artifacts/{hex64}/review-drafts/{id}": "owner-only", "GET /api/review-drafts/counts": "owner-only", // a reviewer's drafts (#21189)
		"GET /api/live/links/stop-targets": "owner-only",                                                        // which one-agent links a phone can Stop (#25896)
		"POST /api/live/links/{id}/stop":   "owner-only",                                                        // a phone stops a Live link (#25887); every other Live action stays local
		"GET /api/skills/search":           "owner-only", "POST /api/sessions/live/{name}/skills": "owner-only", // the $ menu through the Hub (#19430)
		"GET /api/skills": "owner-only", "GET /api/skills/{hex32}": "owner-only", // the Skills page's two reads through the Hub (#19627)
		"GET /api/saved":                                "owner-only",
		"GET /api/saved/{id}/message":                   "owner-only",
		"POST /api/saved":                               "owner-only",
		"PATCH /api/saved/{id}":                         "owner-only",
		"DELETE /api/saved/{id}":                        "owner-only",
		"POST /api/hub-auto-accept":                     "owner-only-hub",
		"POST /api/dropbox/prepare":                     "owner-only-hub", // #16109
		"POST /api/dropbox/push":                        "owner-only-hub",
		"POST /api/dropbox/shared":                      "owner-only-hub",
		"GET /api/analytics/activity":                   "owner-only", // the activity counts of the Analytics tabs (#11225)
		"GET /api/analytics/efficiency":                 "owner-only", // the rest of the Analytics page on the Hub (coral-hub #261001)
		"GET /api/analytics/inbox-vs-chat":              "owner-only",
		"GET /api/analytics/resource-queue":             "owner-only",
		"GET /api/analytics/task-costs":                 "owner-only",
		"GET /api/analytics/tasks":                      "owner-only",
		"POST /api/sessions/live/{name}/notices/pause":  "owner-only", // pausing Coral's notices to an agent (#11387)
		"POST /api/sessions/live/{name}/notices/resume": "owner-only",
		"GET /api/operator-asks":                        "owner-only",                                   // the questions agents asked the Operator, for Needs you (#11417)
		"GET /api/needs-you":                            "owner-only",                                   // what is waiting for the Operator, for the Hub's phone push (#11596)
		"GET /api/activity":                             "owner-only",                                   // the record of what the Operator did in Needs you, read only (#12070)
		"GET /api/thread":                               "owner-only", "GET /api/threads": "owner-only", // the story of a goal or task, and the summaries of a page of them (#14440)
		"GET /api/board/{project}/orchestrator-grant": "owner-only", // the grant to a board's orchestrator (#11432)
		"PUT /api/board/{project}/orchestrator-grant": "owner-only",
		"GET /api/board/{project}/lifecycle-log":      "owner-only",
		"GET /api/chief":                              "owner-only", // the recorded Chief, for the Hub's own Chief page (#11470)
		"GET /api/queues":                             "owner-only", // #24848
		"GET /api/queues/templates":                   "owner-only", // task #25576
		"GET /api/queues/{name}":                      "owner-only", // task #25576
		"GET /api/spend-queues":                       "owner-only", // task #25576
		"GET /api/spend-queues/{name}":                "owner-only", // task #25576
		"GET /api/merges/queues":                      "owner-only", // task #25576
		"GET /api/merges/queues/{id}":                 "owner-only", // task #25576
		"GET /api/resources":                          "owner-only", // #16140
		"GET /api/scheduled/jobs":                     "owner-only",
		"GET /api/scheduled/jobs/{id}":                "owner-only",
		"GET /api/scheduled/jobs/{id}/runs":           "owner-only",
		"GET /api/scheduled/runs/recent":              "owner-only",
		"GET /api/automations/runs":                   "owner-only",
		"GET /api/workflows":                          "owner-only",
		"GET /api/workflows/runs/recent":              "owner-only",
		"GET /api/workflows/{id}":                     "owner-only",
		"GET /api/workflows/{id}/runs":                "owner-only",
		"GET /api/workflows/runs/{id}":                "owner-only",
		"GET /api/workflows/by-name/{name}":           "owner-only",
		"GET /api/artifacts/{hex64}/private":          "owner-only", // the manager's private mark (#11457)
		"PUT /api/artifacts/{hex64}/private":          "owner-only",
		"GET /api/board/{project}/guide-roster":       "owner-only", // which name goes with which guide (#11457)
		"PUT /api/board/{project}/guide-roster":       "owner-only",
		// A comment (or reply), a resolve and a reopen through the Hub are the owner's alone (#7052).
		"POST /api/artifacts/{hex64}/comments":              "owner-only",
		"POST /api/artifacts/{hex64}/comments/{id}/resolve": "owner-only",
		"POST /api/artifacts/{hex64}/comments/{id}/reopen":  "owner-only",
		// The owner's version list and series reads, comment edit, delete, lock and the change-request send through the Hub (#11354).
		"GET /api/artifacts/{hex64}/versions": "owner-only", "GET /api/artifacts/series/{series}": "owner-only", "GET /api/artifacts/series/{series}/versions": "owner-only",
		"PATCH /api/artifacts/{hex64}/comments/{id}": "owner-sees", "DELETE /api/artifacts/{hex64}/comments/{id}": "owner-sees",
		"GET /api/artifacts/{hex64}/trust-preview": "owner-only", "PUT /api/artifacts/{hex64}/trust-preview": "owner-only", "DELETE /api/artifacts/{hex64}/trust-preview": "owner-only", "PUT /api/artifacts/{hex64}/comments/lock": "owner-only", "DELETE /api/artifacts/{hex64}/comments/lock": "owner-only", "POST /api/artifacts/{hex64}/comments/{id}/send": "owner-only", "POST /api/artifacts/{hex64}/comment-images": "owner-only", "POST /api/board/{project}/goal-images": "owner-only",
		// Approve, or ask changes of, a for-review artifact through the Hub is the owner's alone (#136584, #11354).
		"POST /api/board/{project}/artifacts/{id}/review":                      "owner-only",
		"PUT /api/board/{project}/artifacts/{id}/review":                       "owner-only",
		"DELETE /api/board/{project}/artifacts/{id}/review":                    "owner-only",
		"PUT /api/board/{project}/artifacts/{id}/tags":                         "owner-only",
		"POST /api/board/{project}/asks/{messageID}/answer":                    "owner-only",
		"POST /api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim":  "owner-only",
		"POST /api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle": "owner-only",
		"POST /api/board/{project}/asks/{messageID}/close":                     "owner-only", // Ignore and Undo in the owner's Needs you table on the Hub (#13446)
		"POST /api/sessions/live/{name}/dismiss-wait":                          "owner-only",
		"POST /api/agent-asks/{id}/answer":                                     "owner-only", // an agent's own question, answered in the Hub's Needs you (#19628)
		"POST /api/agent-asks/{id}/dismiss":                                    "owner-only",
		"POST /api/agent-asks/{id}/images":                                     "owner-only",
		"GET /api/away":                                                        "owner-only", // the away counts (#19628)
		"POST /api/sessions/live/{name}/auto-sleep":                            "owner-only", // an agent's auto-sleep switch (#12111)
		"POST /api/sessions/live/{name}/keep-full-access":                      "owner-only", // a Codex agent's Full access across restarts (#14061)
		"GET /api/board/{project}/artifacts/{digest}/edit":                     "owner-only",
		"GET /api/board/{project}/artifacts/{digest}/edit/send":                "owner-only",
		"POST /api/board/{project}/artifacts/{digest}/edit/send":               "owner-only",
		"POST /api/board/{project}/artifacts/{digest}/edit":                    "owner-only",
		"POST /api/board/{project}/operator-artifacts":                         "owner-only",
		"POST /api/board/{project}/operator-artifacts/message":                 "owner-only",
		"POST /api/board/{project}/messages":                                   "owner-sees", "POST /api/board/{project}/subscribe": "owner-sees", "POST /api/board/{project}/tasks": "owner-sees", "POST /api/board/{project}/goals": "owner-sees", // they can start a new board (#11627)
		"POST /api/board/{project}/working-mode/presets": "owner-sees", "PUT /api/board/{project}/working-mode": "owner-sees",
		"GET /api/sessions/live":              "owner-sees", // the live list: everyone gets it, the stamped owner also gets waits_on_this (#12377)
		"GET /api/goals":                      "owner-sees", // the goals reads (#14047): everyone gets the goals, the stamped owner also gets each one's done-state
		"GET /api/board/{project}/goals":      "owner-sees",
		"GET /api/board/{project}/goals/{id}": "owner-sees",
		"GET /api/board/{project}/settings":   "owner-sees", "GET /api/system/update": "owner-update",
		// The Operator's clicks the Activity record keeps by their route (#21435): stamped so the row names the owner, refused to nobody.
		"POST /api/sessions/live/{name}/send": "owner-sees", "POST /api/sessions/live/{name}/answer-prompt": "owner-sees",
		"POST /api/workflows/runs/{id}/seen": "owner-sees", "POST /api/scheduled/runs/{id}/seen": "owner-sees",
		"POST /api/board/{project}/tasks/{id}/complete": "owner-sees", "POST /api/board/{project}/tasks/{id}/cancel": "owner-sees", "POST /api/board/{project}/tasks/{id}/nudge": "owner-sees",
		"POST /api/board/{project}/tasks/{id}/reminder": "owner-sees", "POST /api/board/{project}/tasks/{id}/publish": "owner-sees", "POST /api/board/{project}/goals/{id}/close": "owner-sees",
		"PUT /api/board/{project}/tasks/{id}/goal": "owner-sees",
		"PATCH /api/board/{project}/tasks/{id}":    "owner-sees", "PATCH /api/board/{project}/tasks/{id}/amend": "owner-sees", "PATCH /api/board/{project}/goals/{id}": "owner-sees",
		"DELETE /api/board/{project}/tasks/{id}/reminder": "owner-sees",
		"POST /api/sessions/live/{name}/waiting/send":     "owner-only", "POST /api/sessions/live/{name}/waiting/dismiss": "owner-only", // the Waiting panel (#27090)
		"POST /api/system/update/relaunch": "owner-only", "POST /api/system/update/check-hub": "owner-only", // the Hub updates a computer only as its stamped owner, behind the person's switch (#13258)
	}
	got := map[string]string{}
	for _, r := range tunnel.OwnerRoutes() {
		got[r.Method+" "+r.Pattern] = r.Mode.String()
	}
	assert.Equal(t, want, got)
}

const ownerGolden = "testdata/owner_routes.golden"

// Every route the server registers that the table marks as the owner's, with its tier and owner mode: the owner routes of the table and the routes of the server are the same set (a route
// the table marks that the server does not register, or the reverse, is a reviewed change). OWNER_GOLDEN_UPDATE=1 go test -tags 'dev fts5' ./internal/server -run OwnerRouteCensus
func TestOwnerRouteCensus(t *testing.T) {
	var lines []string
	for _, rt := range registeredRoutes(t) {
		method, route, _ := strings.Cut(rt, " ")
		if !strings.HasPrefix(route, "/api/") {
			continue
		}
		if _, mode := tunnel.OwnerRoute(method, concrete(route)); mode.Stamped() {
			lines = append(lines, method+" "+route+" "+tunnel.Classify(method, concrete(route), "").String()+" "+mode.String())
		}
	}
	// The goal thread's read (#20061) is the artifact comments route the server registers once ({id}), reached with a goal key: the table lists it as its own row.
	if _, mode := tunnel.OwnerRoute("GET", "/api/artifacts/goal:team-a:1/comments"); mode.Stamped() && slices.Contains(registeredRoutes(t), "GET /api/artifacts/{id}/comments") {
		lines = append(lines, "GET /api/artifacts/{goal}/comments "+tunnel.Classify("GET", "/api/artifacts/goal:team-a:1/comments", "").String()+" "+mode.String())
	}
	// The diff thread's read (#20255) likewise.
	if _, mode := tunnel.OwnerRoute("GET", "/api/artifacts/diff:coral-go-team:agent-12345:0123456789abcdef/comments"); mode.Stamped() && slices.Contains(registeredRoutes(t), "GET /api/artifacts/{id}/comments") {
		lines = append(lines, "GET /api/artifacts/{diff}/comments "+tunnel.Classify("GET", "/api/artifacts/diff:coral-go-team:agent-12345:0123456789abcdef/comments", "").String()+" "+mode.String())
	}
	got := strings.Join(lines, "\n") + "\n"
	if os.Getenv("OWNER_GOLDEN_UPDATE") == "1" {
		require.NoError(t, os.WriteFile(ownerGolden, []byte(got), 0o644))
	}
	want, err := os.ReadFile(ownerGolden)
	require.NoError(t, err)
	require.Equal(t, string(want), got, "the owner routes changed: review them, then OWNER_GOLDEN_UPDATE=1 go test -tags 'dev fts5' ./internal/server -run OwnerRouteCensus")
	assert.Len(t, lines, len(tunnel.OwnerRoutes()), "every owner route of the table is a route of the server")
}

// #7061: both owner checks read what the machine is enrolled as. A wiring that forgot it would treat a team's machine as a person's, so the two places that build the check name the record, and
// the owner check never reads the personal label of a team.
func TestBothOwnerChecksAreWiredToTheEnrolmentRecord(t *testing.T) {
	router, err := os.ReadFile("router.go")
	require.NoError(t, err)
	assert.Contains(t, string(router), "routes.SetHubOwnerRecord(ownerRecordOf)")
	wire, err := os.ReadFile(filepath.Join("routes", "system_update_relaunch_wire.go"))
	require.NoError(t, err)
	assert.Contains(t, string(wire), "OwnerRecord: ownerRecordOf")
}
