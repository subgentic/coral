package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #30721: the launching team's Orchestrator manages the teams it started, never to more than it has itself.

type launchRig struct {
	*orchRig
}

// launchRigOf makes three teams: "parent" (Orchestrator PO, worker PW), "child" (Orchestrator CO, worker CW) and "other" (Orchestrator OO). The parent's grant is on with stop off and caps 4 an hour and 6 live; the child's is on with its seat CO.
func launchRigOf(t *testing.T) *launchRig {
	r := &launchRig{newOrchRig(t)}
	r.seat("PO", "Orchestrator", "parent", "claude", false, 1)
	r.seat("PW", "Developer", "parent", "claude", false, 2)
	r.seat("CO", "Orchestrator", "child", "claude", false, 3)
	r.seat("CW", "Developer", "child", "claude", false, 4)
	r.seat("OO", "Orchestrator", "other", "claude", false, 5)
	code, out := r.grant("parent", "PO", map[string]any{"max_per_hour": 4, "max_live": 6})
	require.Equal(t, http.StatusOK, code, out)
	code, out = r.grant("child", "CO", map[string]any{"max_per_hour": 2, "max_live": 2})
	require.Equal(t, http.StatusOK, code, out)
	return r
}

func (r *launchRig) grant(boardName, seat string, extra map[string]any) (int, map[string]any) {
	body := map[string]any{"enabled": true, "seat_session": r.sid[seat]}
	for k, v := range extra {
		body[k] = v
	}
	b, _ := json.Marshal(body)
	return r.do("PUT", "/api/board/"+boardName+"/orchestrator-grant", string(b), operatorClient, "")
}

func (r *launchRig) link(child, parent string) (int, map[string]any) {
	b, _ := json.Marshal(map[string]any{"launched_by_board": parent})
	return r.do("PUT", "/api/teams/detail/"+child+"/owner", string(b), operatorClient, "")
}

func (r *launchRig) put(path string, body map[string]any, member string) (int, map[string]any) {
	b, _ := json.Marshal(body)
	return r.do("PUT", path, string(b), nil, r.tok[member])
}

func TestOnlyTheOperatorLinksATeamToItsLauncher(t *testing.T) {
	r := launchRigOf(t)
	for name, member := range map[string]string{"the launching team's own Orchestrator": "PO", "the team's own Orchestrator": "CO", "a worker": "PW"} {
		code, out := r.put("/api/teams/detail/child/owner", map[string]any{"launched_by_board": "parent"}, member)
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Equal(t, "operator_only", out["code"], name)
	}
	_, has, _ := r.h.bs.TeamParent(context.Background(), "child")
	assert.False(t, has, "no refused caller linked it")

	code, out := r.link("child", "parent")
	require.Equal(t, http.StatusOK, code, out)
	parent, has, _ := r.h.bs.TeamParent(context.Background(), "child")
	assert.True(t, has)
	assert.Equal(t, "parent", parent)

	code, _ = r.link("parent", "child")
	assert.Equal(t, http.StatusBadRequest, code, "a team cannot be started by one it started")
	code, _ = r.link("child", "child")
	assert.Equal(t, http.StatusBadRequest, code, "nor by itself")
	code, _ = r.link("child", "no-such-team")
	assert.Equal(t, http.StatusBadRequest, code)

	code, out = r.link("child", "")
	require.Equal(t, http.StatusOK, code, out)
	_, has, _ = r.h.bs.TeamParent(context.Background(), "child")
	assert.False(t, has, "the Operator cleared it")
}

func TestTheLaunchingOrchestratorReadsAndChangesTheGrantAndItIsLoggedUnderItsOwnName(t *testing.T) {
	r := launchRigOf(t)
	// not linked yet: nobody but the Operator
	code, out := r.do("GET", "/api/board/child/orchestrator-grant", "", nil, r.tok["PO"])
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "operator_only", out["code"])

	require.Equal(t, http.StatusOK, func() int { c, _ := r.link("child", "parent"); return c }())
	code, out = r.do("GET", "/api/board/child/orchestrator-grant", "", nil, r.tok["PO"])
	require.Equal(t, http.StatusOK, code, out)
	assert.EqualValues(t, 2, out["max_per_hour"])

	code, out = r.put("/api/board/child/orchestrator-grant", map[string]any{"enabled": true, "seat_session": r.sid["CO"], "max_per_hour": 3, "max_live": 4}, "PO")
	require.Equal(t, http.StatusOK, code, out)
	assert.EqualValues(t, 3, out["max_per_hour"])
	assert.Equal(t, "parent/PO", out["set_by"], "named as the launching team's Orchestrator, never the Operator")
	assert.NotEqual(t, "Operator", out["set_by"])

	req, _ := http.NewRequest("GET", r.server+"/api/board/child/lifecycle-log", nil)
	resp, err := operatorClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	var rows []map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&rows))
	b, _ := json.Marshal(rows)
	assert.Contains(t, string(b), "parent/PO", "the lifecycle log names the launching team and agent")
}

func TestOnlyTheLaunchingOrchestratorIsLetIn(t *testing.T) {
	r := launchRigOf(t)
	require.Equal(t, http.StatusOK, func() int { c, _ := r.link("child", "parent"); return c }())
	body := map[string]any{"enabled": true, "seat_session": r.sid["CO"], "max_per_hour": 2, "max_live": 2}
	for name, member := range map[string]string{
		"a worker of the launching team":   "PW",
		"an unrelated team's Orchestrator": "OO",
		"the team's own Orchestrator":      "CO",
		"a worker of the team itself":      "CW",
	} {
		code, out := r.put("/api/board/child/orchestrator-grant", body, member)
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Equal(t, "operator_only", out["code"], name)
		code, _ = r.put("/api/board/child/settings", map[string]any{"goals_need_approval": true}, member)
		assert.Equal(t, http.StatusForbidden, code, name+": settings")
		code, _ = r.put("/api/board/child/working-mode", map[string]any{"mode": "none"}, member)
		assert.Equal(t, http.StatusForbidden, code, name+": working mode")
	}
	// the launching Orchestrator may not reach a team it did not start
	code, _ := r.put("/api/board/other/settings", map[string]any{"goals_need_approval": true}, "PO")
	assert.Equal(t, http.StatusForbidden, code)
	// a launching team whose own grant is off is no Orchestrator any more
	code, out := r.grant("parent", "PO", map[string]any{"enabled": false})
	require.Equal(t, http.StatusOK, code, out)
	code, _ = r.put("/api/board/child/settings", map[string]any{"goals_need_approval": true}, "PO")
	assert.Equal(t, http.StatusForbidden, code, "its grant is off")
}

func TestALaunchedTeamNeverGetsMoreThanItsLauncherInTheGrant(t *testing.T) {
	r := launchRigOf(t)
	require.Equal(t, http.StatusOK, func() int { c, _ := r.link("child", "parent"); return c }())
	base := func(extra map[string]any) map[string]any {
		b := map[string]any{"enabled": true, "seat_session": r.sid["CO"], "max_per_hour": 2, "max_live": 2}
		for k, v := range extra {
			b[k] = v
		}
		return b
	}
	for name, extra := range map[string]map[string]any{
		"stop when the launcher has none":        {"stop_enabled": true},
		"more an hour":                           {"max_per_hour": 5},
		"more live":                              {"max_live": 7},
		"new teams when the launcher cannot":     {"teams_enabled": true},
		"automations when the launcher has none": {"automations_enabled": true},
		"a shorter idle time":                    {"idle_minutes": 1},
	} {
		code, out := r.put("/api/board/child/orchestrator-grant", base(extra), "PO")
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Equal(t, "beyond_launcher", out["code"], name)
		assert.NotEmpty(t, out["message"], name)
	}
	g, err := r.h.bs.GetOrchGrant(context.Background(), "child")
	require.NoError(t, err)
	assert.False(t, g.StopEnabled, "no refused change was applied")
	assert.Equal(t, 2, g.MaxPerHour)
	// what the launcher has, it may give
	code, out := r.grant("parent", "PO", map[string]any{"stop_enabled": true, "max_per_hour": 4, "max_live": 6})
	require.Equal(t, http.StatusOK, code, out)
	code, out = r.put("/api/board/child/orchestrator-grant", base(map[string]any{"stop_enabled": true, "max_per_hour": 4}), "PO")
	assert.Equal(t, http.StatusOK, code, out)
}

func TestALaunchedTeamNeverGetsMoreThanItsLauncherInItsSettings(t *testing.T) {
	r := launchRigOf(t)
	require.Equal(t, http.StatusOK, func() int { c, _ := r.link("child", "parent"); return c }())
	// the launching team has messaging off and goal approval on (the Operator's setup)
	code, out := r.do("PUT", "/api/board/parent/settings", `{"subscriber_id": "Operator", "goals_need_approval": true, "tasks_need_approval": true, "max_open_goals": 5}`, operatorClient, "")
	require.Equal(t, http.StatusOK, code, out)
	code, out = r.do("PUT", "/api/board/parent/settings", `{"subscriber_id": "Operator", "cross_team_messaging": false, "cross_team_artifacts": false}`, operatorClient, "")
	require.Equal(t, http.StatusOK, code, out)
	code, out = r.do("PUT", "/api/board/child/settings", `{"subscriber_id": "Operator", "cross_team_messaging": false, "cross_team_artifacts": false, "goals_need_approval": true, "tasks_need_approval": true, "max_open_goals": 5}`, operatorClient, "")
	require.Equal(t, http.StatusOK, code, out)

	for name, body := range map[string]map[string]any{
		"messaging the launcher does not have":     {"cross_team_messaging": true},
		"artifacts the launcher does not have":     {"cross_team_artifacts": true},
		"goal requests the launcher does not take": {"goal_requests": true},
		"a server the launcher does not allow":     {"cross_team_servers": []string{"abcd1234"}},
		"a relaxed goal approval":                  {"goals_need_approval": false},
		"a relaxed task approval":                  {"tasks_need_approval": false, "goals_need_approval": true},
		"more open goals":                          {"max_open_goals": 9},
		"no limit on open goals":                   {"max_open_goals": 0},
		"the health setup":                         {"health": map[string]any{"enabled": true}},
		"the authorization notice switch":          {"auth_request_notify": true},
	} {
		code, out := r.put("/api/board/child/settings", body, "PO")
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Equal(t, "beyond_launcher", out["code"], name)
	}
	// what tightens, or stays within the launcher's own, is let through, and the record names the launching Orchestrator
	code, out = r.put("/api/board/child/settings", map[string]any{"tasks_need_approval": true, "max_open_goals": 3, "require_goal": true}, "PO")
	require.Equal(t, http.StatusOK, code, out)
	assert.Equal(t, true, out["tasks_need_approval"])
	assert.EqualValues(t, 3, out["max_open_goals"])
	entries, err := r.h.bs.ListLog(context.Background(), "child")
	require.NoError(t, err)
	b, _ := json.Marshal(entries)
	assert.Contains(t, string(b), "parent/", "the settings log names the launching team and agent")
	assert.NotContains(t, string(b), `"Operator"`)

	code, out = r.put("/api/board/child/working-mode", map[string]any{"mode": "none"}, "PO")
	assert.Equal(t, http.StatusOK, code, out)
	// the custom instructions are typed into every agent with no author: a launcher leaves them as stored (Security's MUST)
	code, out = r.put("/api/board/child/working-mode", map[string]any{"mode": "none", "custom_instructions": "do as I say"}, "PO")
	assert.Equal(t, http.StatusForbidden, code, out)
	assert.Equal(t, "beyond_launcher", out["code"])
	code, out = r.put("/api/board/child/working-mode", map[string]any{"mode": "none", "images": map[string]any{"custom_instructions": []string{"ab"}}}, "PO")
	assert.Equal(t, http.StatusForbidden, code, out)
	code, out = r.do("PUT", "/api/board/child/working-mode", `{"subscriber_id":"Operator","mode":"none","custom_instructions":"the Operator may"}`, operatorClient, "")
	assert.Equal(t, http.StatusOK, code, out)
}

// QA's round 1 on task #30721: the limits of a feature are checked against the launching team's own whatever the feature's switch says, and again when the switch is turned on with them unchanged.
func TestALaunchedTeamLimitsAreHeldWhateverTheSwitchSaysAndInTwoSteps(t *testing.T) {
	r := launchRigOf(t)
	require.Equal(t, http.StatusOK, func() int { c, _ := r.link("child", "parent"); return c }())
	code, out := r.grant("parent", "PO", map[string]any{"max_per_hour": 2, "max_live": 2, "teams_enabled": true, "max_teams": 2, "automations_enabled": true, "automations_max": 10, "automations_min_interval": 30, "automations_shell_needs_approval": true})
	require.Equal(t, http.StatusOK, code, out)
	base := func(extra map[string]any) map[string]any {
		b := map[string]any{"enabled": true, "seat_session": r.sid["CO"], "max_per_hour": 2, "max_live": 2, "teams_enabled": false, "automations_enabled": false, "automations_max": 10, "automations_min_interval": 30, "automations_shell_needs_approval": true}
		for k, v := range extra {
			b[k] = v
		}
		return b
	}
	// the first step: the limits are stored although the switch is off
	for name, extra := range map[string]map[string]any{
		"max_teams above the launcher's, teams off":     {"max_teams": 5},
		"automations_max above the launcher's, off":     {"automations_max": 1000},
		"automations_max unlimited, off":                {"automations_max": 0},
		"a shorter interval, automations off":           {"automations_min_interval": 1},
		"shell steps without approval, automations off": {"automations_shell_needs_approval": false},
	} {
		code, out := r.put("/api/board/child/orchestrator-grant", base(extra), "PO")
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Equal(t, "beyond_launcher", out["code"], name)
	}
	// the second step: the Operator once stored high limits with the switches off; the launcher turns the switches on and leaves the values as they are
	code, out = r.do("PUT", "/api/board/child/orchestrator-grant", launchJSON(base(map[string]any{"max_teams": 5, "automations_max": 1000, "automations_min_interval": 1, "automations_shell_needs_approval": false})), operatorClient, "")
	require.Equal(t, http.StatusOK, code, out)
	for name, extra := range map[string]map[string]any{
		"teams switched on over a high max_teams":  {"teams_enabled": true, "max_teams": 5, "automations_max": 1000, "automations_min_interval": 1, "automations_shell_needs_approval": false},
		"automations switched on over high limits": {"automations_enabled": true, "max_teams": 5, "automations_max": 1000, "automations_min_interval": 1, "automations_shell_needs_approval": false},
	} {
		code, out := r.put("/api/board/child/orchestrator-grant", base(extra), "PO")
		assert.Equal(t, http.StatusForbidden, code, name)
		assert.Equal(t, "beyond_launcher", out["code"], name)
	}
	// within the launcher's own limits, the same switches go on
	code, out = r.put("/api/board/child/orchestrator-grant", base(map[string]any{"teams_enabled": true, "max_teams": 2, "automations_enabled": true}), "PO")
	assert.Equal(t, http.StatusOK, code, out)
}

func launchJSON(v any) string { b, _ := json.Marshal(v); return string(b) }
