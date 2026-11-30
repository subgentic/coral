package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #22935: the Reef's read-only feed of one team: a window of events from what Coral already stores, capped, the Operator's alone, never through Coral Hub, and never a post's text.

const reefPath = "/api/board/team-a/reef"

func reefEvents(out map[string]any) []map[string]any {
	var evs []map[string]any
	for _, e := range out["events"].([]any) {
		evs = append(evs, e.(map[string]any))
	}
	return evs
}

func reefKinds(out map[string]any) []string {
	var ks []string
	for _, e := range reefEvents(out) {
		ks = append(ks, e["kind"].(string))
	}
	return ks
}

func TestTheReefFeedHasTheTeamsEventsInTheWindowAndNoPostText(t *testing.T) {
	rig := newCmtRig(t)
	ctx := context.Background()
	rig.agent(1, "Dev", false)
	rig.agent(2, "QA", false)
	rig.turn(1, "Dev", "prompt_submit")
	rig.turn(1, "Dev", "stop")
	task, err := rig.h.bs.CreateTask(ctx, "team-a", "Build the reef", "the secret body of the task", "high", "Operator", "Dev")
	require.NoError(t, err)
	_, err = rig.h.bs.PostDefusedMessage(ctx, "team-a", "Dev", "hello @QA, the password is hunter2-secret-text")
	require.NoError(t, err)

	code, out := rig.do("GET", reefPath, cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code, fmt.Sprint(out))
	assert.Equal(t, "team-a", out["board"])
	assert.Equal(t, false, out["truncated"])
	kinds := reefKinds(out)
	assert.Contains(t, kinds, "agent.working")
	assert.Contains(t, kinds, "agent.idle")
	assert.Contains(t, kinds, "task.added")
	assert.Contains(t, kinds, "post")
	for _, e := range reefEvents(out) {
		switch e["kind"] {
		case "post":
			assert.Equal(t, "Dev", e["agent"])
			assert.Equal(t, []any{"QA"}, e["to"], "who it names")
		case "task.added":
			assert.Equal(t, float64(task.ID), e["task"].(map[string]any)["id"])
		case "agent.working":
			assert.Equal(t, "Dev", e["agent"])
		}
	}
	raw, _ := json.Marshal(out)
	assert.NotContains(t, string(raw), "hunter2", "a post's text is never in the feed")
	assert.NotContains(t, string(raw), "secret body", "nor a task's body")

	// a window that ended before the events has none of them
	past := time.Now().UTC().Add(-3 * time.Hour)
	code, out = rig.do("GET", reefPath+"?from="+past.Add(-time.Hour).Format(time.RFC3339)+"&to="+past.Format(time.RFC3339), cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code)
	assert.Empty(t, reefEvents(out))
}

func TestTheReefFeedIsCappedAndSaysWhereToContinue(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	for i := 0; i < 6; i++ {
		rig.turn(1, "Dev", "prompt_submit")
		rig.turn(1, "Dev", "stop")
	}
	code, out := rig.do("GET", reefPath+"?limit=5", cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code, fmt.Sprint(out))
	assert.Len(t, reefEvents(out), 5, "the window answers at most limit events")
	assert.Equal(t, true, out["truncated"])
	assert.NotEmpty(t, out["next"], "and says where the next read starts")

	code, out = rig.do("GET", reefPath+"?limit=999999", cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code)
	assert.Equal(t, float64(reefMaxLimit), out["limit"], "a limit over the largest is the largest")
}

func TestTheReefFeedRefusesWindowsThatAreTooBigOrBackwards(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	now := time.Now().UTC()
	for name, q := range map[string]string{
		"over a week": "?from=" + now.Add(-8*24*time.Hour).Format(time.RFC3339) + "&to=" + now.Format(time.RFC3339),
		"backwards":   "?from=" + now.Format(time.RFC3339) + "&to=" + now.Add(-time.Hour).Format(time.RFC3339),
		"not a time":  "?from=yesterday",
		"bad limit":   "?limit=0",
	} {
		code, out := rig.do("GET", reefPath+q, cmtAsOwner, nil)
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", name, out)
	}
	code, _ := rig.do("GET", reefPath+"?from="+now.Add(-7*24*time.Hour).Format(time.RFC3339)+"&to="+now.Format(time.RFC3339), cmtAsOwner, nil)
	assert.Equal(t, http.StatusOK, code, "exactly a week is fine")
}

func TestTheReefFeedIsTheOperatorsAloneAndNeverThroughTheHub(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	for _, p := range []string{reefPath, reefPath + "/now"} {
		code, _ := rig.do("GET", p, cmtAsOwner, nil)
		assert.Equal(t, http.StatusOK, code, p)
		for name, h := range map[string]map[string]string{"an agent": cmtAsAgent, "a hub viewer": cmtAsHub, "the owner through the tunnel": cmtAsOwnerThroughTunnel, "the hub owner": cmtAsHubOwner, "nobody": nil} {
			code, out := rig.do("GET", p, h, nil)
			assert.Contains(t, []int{http.StatusForbidden, http.StatusUnauthorized}, code, "%s %s: %v", p, name, out)
		}
	}
	code, _ := rig.do("GET", "/api/board/no-such-team/reef", cmtAsOwner, nil)
	assert.Equal(t, http.StatusNotFound, code)
}

func TestTheReefNowSaysWhatEachAgentIsDoing(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.agent(2, "QA", true)
	rig.turn(1, "Dev", "prompt_submit")
	code, out := rig.do("GET", reefPath+"/now", cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code, fmt.Sprint(out))
	states := map[string]string{}
	for _, m := range out["members"].([]any) {
		mm := m.(map[string]any)
		states[mm["name"].(string)], _ = mm["state"].(string)
	}
	assert.Equal(t, "working", states[findName(states, "Dev")])
	assert.Equal(t, "asleep", states[findName(states, "QA")])
}

// findName is the key of states that holds title: the subscriber id carries the agent type after the title.
func findName(states map[string]string, title string) string {
	for k := range states {
		if strings.HasPrefix(k, title) {
			return k
		}
	}
	return title
}

func reefMemberByName(out map[string]any, name string) map[string]any {
	for _, m := range out["members"].([]any) {
		if mm := m.(map[string]any); mm["name"] == name {
			return mm
		}
	}
	return nil
}

func TestTheReefFeedSaysWhereEachAgentStoodWhenTheWindowBegan(t *testing.T) {
	rig := newCmtRig(t)
	rig.agent(1, "Dev", false)
	rig.agent(2, "QA", false)
	rig.turn(1, "Dev", "prompt_submit")
	rig.turn(1, "Dev", "stop")
	rig.turn(2, "QA", "prompt_submit")
	now := time.Now().UTC()

	// a window that begins after those events: Dev stood idle (its last event was a stop), QA was working
	code, out := rig.do("GET", reefPath+"?from="+now.Add(time.Hour).Format(time.RFC3339)+"&to="+now.Add(2*time.Hour).Format(time.RFC3339), cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code, fmt.Sprint(out))
	dev := reefMemberByName(out, "Dev")["state_at_from"].(map[string]any)
	assert.Equal(t, "idle", dev["state"])
	assert.NotEmpty(t, dev["at"], "and since when")
	assert.Equal(t, "working", reefMemberByName(out, "QA")["state_at_from"].(map[string]any)["state"])

	// a window that begins before them: nothing is known of that moment, and it is said so, not guessed from today
	code, out = rig.do("GET", reefPath+"?from="+now.Add(-2*time.Hour).Format(time.RFC3339)+"&to="+now.Add(-time.Hour).Format(time.RFC3339), cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code)
	dev = reefMemberByName(out, "Dev")["state_at_from"].(map[string]any)
	assert.Equal(t, "unknown", dev["state"])
	assert.NotContains(t, dev, "at")
	assert.NotContains(t, dev, "context_pct")

	// the snapshot has no such field: it is today's
	code, out = rig.do("GET", reefPath+"/now", cmtAsOwner, nil)
	require.Equal(t, http.StatusOK, code)
	assert.NotContains(t, reefMemberByName(out, "Dev"), "state_at_from")
}
