package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/clierr"
)

func TestBoardStatusCurrentAndExplicitBoard(t *testing.T) {
	isolateBoardEnv(t)
	var path, query string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "GET", r.Method)
		path = r.URL.Path
		query = r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"board":"routing","agents":[{"subscriber_id":"QA","available":true}],"unassigned_tasks":[{"id":9007199254740993}]}`))
	}))
	defer server.Close()
	serverURL = server.URL
	saveState(&boardState{Project: "routing", JobTitle: "Orchestrator", ServerURL: server.URL})
	var out bytes.Buffer
	require.NoError(t, runBoardStatus(nil, &out))
	require.Equal(t, "/api/board/routing/status", path)
	require.True(t, json.Valid(out.Bytes()))
	require.Contains(t, out.String(), "9007199254740993")
	out.Reset()
	require.NoError(t, runBoardStatus([]string{"--board", "other board"}, &out))
	require.Equal(t, "/api/board/other board/status", path)
	out.Reset()
	require.NoError(t, runBoardStatus([]string{"--activity"}, &out))
	require.Equal(t, "/api/board/routing/status", path)
	require.Equal(t, "activity=1&subscriber_id=Orchestrator", query)
}

func TestBoardStatusErrors(t *testing.T) {
	isolateBoardEnv(t)
	var out bytes.Buffer
	require.ErrorContains(t, runBoardStatus(nil, &out), "not subscribed")
	require.ErrorContains(t, runBoardStatus([]string{"extra"}, &out), "usage")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Error(w, "unavailable", 503) }))
	defer server.Close()
	serverURL = server.URL
	require.ErrorContains(t, runBoardStatus([]string{"--board", "routing"}, &out), "HTTP 503")
	require.Empty(t, out.String())
}

// #285: a board the server says is not there (exists:false) is not found (exit 6), with nothing on stdout; a board that exists,
// and a server from before the field, print the status as before.
func TestBoardStatusOfAnAbsentBoard(t *testing.T) {
	isolateBoardEnv(t)
	reply := `{"board":"nope","exists":false,"agents":[],"health_report":["No queue health issues detected."]}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(reply))
	}))
	defer server.Close()
	serverURL = server.URL
	var out bytes.Buffer
	clierr.Note(clierr.Other)
	defer clierr.Note(clierr.Other)
	require.ErrorContains(t, runBoardStatus([]string{"--board", "nope"}, &out), "Board not found: nope")
	require.Empty(t, out.String())
	require.Equal(t, clierr.ExitNotFound, clierr.Noted().Code())

	for _, r := range []string{`{"board":"yes","exists":true,"agents":[]}`, `{"board":"old","agents":[]}`} {
		reply = r
		out.Reset()
		require.NoError(t, runBoardStatus([]string{"--board", "x"}, &out), r)
		require.True(t, json.Valid(out.Bytes()))
	}
}

func statusFixturePayload() string {
	longProse := strings.Repeat("Detailed team workflow instructions and rules. ", 40)
	return `{
		"artifacts_rev": 12,
		"artifacts_all_rev": 99,
		"board": "large-team",
		"team": "large-team",
		"exists": true,
		"observed_at": "2026-12-20T09:00:00Z",
		"working_mode": {
			"mode": "none",
			"dependency_guidance": false,
			"asks_are_tasks": false,
			"instructions": "` + longProse + `",
			"custom_instructions": "` + longProse + `"
		},
		"summary": {"total": 8, "available": 2, "busy": 1, "sleeping": 2, "archived": 2, "waiting": 1},
		"agents": [
			{
				"session_id": "11111111-0000-4000-8000-000000000001",
				"subscriber_id": "Busy Dev",
				"name": "Busy Dev",
				"agent_type": "claude",
				"role": "Busy Dev",
				"availability": "busy",
				"available": false,
				"reason": "Has an in-progress task and is working",
				"task_state": "active",
				"tasks": [{"id": 101, "scope": "board", "title": "Fix race", "status": "in_progress"}],
				"open_tasks": 1
			},
			{
				"session_id": "11111111-0000-4000-8000-000000000002",
				"subscriber_id": "Free Dev",
				"name": "Free Dev",
				"agent_type": "claude",
				"role": "Free Dev",
				"availability": "available",
				"available": true,
				"reason": "Free: nothing to do",
				"tasks": [],
				"open_tasks": 0
			},
			{
				"session_id": "11111111-0000-4000-8000-000000000003",
				"subscriber_id": "Auto Asleep Dev",
				"name": "Auto Asleep Dev",
				"agent_type": "agy",
				"role": "Auto Asleep Dev",
				"availability": "available",
				"available": true,
				"reason": "Agent is auto-asleep: a task or a message wakes it",
				"tasks": [],
				"open_tasks": 0
			},
			{
				"session_id": "11111111-0000-4000-8000-000000000004",
				"subscriber_id": "Sleeping Idle",
				"name": "Sleeping Idle",
				"agent_type": "agy",
				"role": "Sleeping Idle",
				"availability": "sleeping",
				"available": false,
				"reason": "Agent is sleeping",
				"tasks": [],
				"open_tasks": 0
			},
			{
				"session_id": "11111111-0000-4000-8000-000000000005",
				"subscriber_id": "Sleeping With Task",
				"name": "Sleeping With Task",
				"agent_type": "codex",
				"role": "Sleeping With Task",
				"availability": "sleeping",
				"available": false,
				"reason": "Agent is sleeping",
				"tasks": [{"id": 42, "scope": "board", "title": "Parked work", "status": "pending"}],
				"open_tasks": 1
			},
			{
				"subscriber_id": "Archived Idle",
				"name": "Archived Idle",
				"role": "Archived Idle",
				"availability": "archived",
				"available": false,
				"reason": "Archived. Start it to bring it back.",
				"tasks": [],
				"open_tasks": 0,
				"ended_session": {"session_id": "deadbeef-0000-4000-8000-000000000006", "agent_type": "claude"}
			},
			{
				"session_id": "11111111-0000-4000-8000-000000000007",
				"subscriber_id": "Archived With Task",
				"name": "Archived With Task",
				"agent_type": "claude",
				"role": "Archived With Task",
				"availability": "archived",
				"available": false,
				"reason": "Agent is archived; unarchive it before assigning work",
				"tasks": [{"id": 43, "scope": "board", "title": "Orphaned task", "status": "pending"}],
				"open_tasks": 1
			},
			{
				"session_id": "11111111-0000-4000-8000-000000000008",
				"subscriber_id": "Waiting Dev Sub",
				"name": "Waiting Dev",
				"agent_type": "claude",
				"role": "Waiting Dev",
				"availability": "waiting",
				"available": false,
				"reason": "Waiting for task #99",
				"tasks": [{"id": 99, "scope": "board", "title": "Waiter", "status": "in_progress"}],
				"open_tasks": 1,
				"waiting_on": {"type": "task", "task_id": 99},
				"activity": "running tests"
			}
		],
		"unassigned_tasks": [{"id": 9007199254740993, "title": "Unassigned"}],
		"health_report": ["No queue health issues detected."]
	}`
}

// #28327: coral-board status supports --active and --compact filters while keeping default output unchanged.
func TestBoardStatusActiveAndCompactFilters(t *testing.T) {
	isolateBoardEnv(t)
	payload := statusFixturePayload()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(payload))
	}))
	defer server.Close()
	serverURL = server.URL
	saveState(&boardState{Project: "large-team", JobTitle: "Orchestrator", ServerURL: server.URL})

	decode := func(t *testing.T, raw string) map[string]any {
		t.Helper()
		dec := json.NewDecoder(strings.NewReader(raw))
		dec.UseNumber()
		var m map[string]any
		require.NoError(t, dec.Decode(&m))
		return m
	}
	agentNames := func(m map[string]any) []string {
		rawAgents, _ := m["agents"].([]any)
		names := make([]string, 0, len(rawAgents))
		for _, item := range rawAgents {
			a, _ := item.(map[string]any)
			names = append(names, a["name"].(string))
		}
		return names
	}

	var defaultOut, defaultJSON bytes.Buffer
	require.NoError(t, runBoardStatus(nil, &defaultOut))
	require.NoError(t, runBoardStatus([]string{"--json"}, &defaultJSON))
	assert.Equal(t, defaultOut.String(), defaultJSON.String(), "default output unchanged and identical with --json")
	defaultMap := decode(t, defaultOut.String())
	assert.Len(t, agentNames(defaultMap), 8)
	assert.Contains(t, defaultOut.String(), "Detailed team workflow instructions")
	assert.Contains(t, defaultOut.String(), "9007199254740993")

	t.Run("active_excludes_sleeping_auto_asleep_and_archived_with_zero_tasks", func(t *testing.T) {
		var out, outJSON bytes.Buffer
		require.NoError(t, runBoardStatus([]string{"--active"}, &out))
		require.NoError(t, runBoardStatus([]string{"--active", "--json"}, &outJSON))
		assert.Equal(t, out.String(), outJSON.String())

		got := decode(t, out.String())
		assert.Equal(t, []string{
			"Busy Dev",
			"Free Dev",
			"Sleeping With Task",
			"Archived With Task",
			"Waiting Dev",
		}, agentNames(got))
		assert.NotNil(t, got["summary"], "board summary stays intact")
		assert.Contains(t, out.String(), "9007199254740993")
	})

	t.Run("compact_omits_verbose_fields", func(t *testing.T) {
		var out, outJSON bytes.Buffer
		require.NoError(t, runBoardStatus([]string{"--compact"}, &out))
		require.NoError(t, runBoardStatus([]string{"--compact", "--json"}, &outJSON))
		assert.Equal(t, out.String(), outJSON.String())

		got := decode(t, out.String())
		assert.Len(t, agentNames(got), 8, "--compact alone keeps all agents")
		assert.NotContains(t, got, "team")
		assert.NotContains(t, got, "exists")
		assert.NotContains(t, got, "artifacts_rev")
		assert.NotContains(t, got, "artifacts_all_rev")
		wm, ok := got["working_mode"].(map[string]any)
		require.True(t, ok)
		assert.Equal(t, "none", wm["mode"])
		assert.NotContains(t, wm, "instructions")
		assert.NotContains(t, wm, "custom_instructions")
		assert.NotContains(t, out.String(), "Detailed team workflow instructions")
		assert.Contains(t, out.String(), "9007199254740993")

		byName := map[string]map[string]any{}
		for _, item := range got["agents"].([]any) {
			a := item.(map[string]any)
			byName[a["name"].(string)] = a
		}

		free := byName["Free Dev"]
		assert.Equal(t, "Free Dev", free["name"])
		assert.Equal(t, "available", free["availability"])
		assert.Equal(t, json.Number("0"), free["open_tasks"])
		assert.Equal(t, "Free: nothing to do", free["reason"])
		assert.NotContains(t, free, "tasks", "empty task arrays omitted")
		assert.NotContains(t, free, "session_id")
		assert.NotContains(t, free, "role")
		assert.NotContains(t, free, "agent_type")
		assert.NotContains(t, free, "available")
		assert.NotContains(t, free, "subscriber_id", "redundant subscriber_id omitted when equal to name")

		busy := byName["Busy Dev"]
		assert.Equal(t, "Busy Dev", busy["name"])
		assert.Equal(t, "busy", busy["availability"])
		assert.Equal(t, json.Number("1"), busy["open_tasks"])
		assert.Equal(t, "Has an in-progress task and is working", busy["reason"])
		assert.Contains(t, busy, "tasks", "non-empty tasks preserved")
		assert.NotContains(t, busy, "session_id")
		assert.NotContains(t, busy, "task_state")

		waiting := byName["Waiting Dev"]
		assert.Equal(t, "Waiting Dev Sub", waiting["subscriber_id"], "distinct subscriber_id preserved")
		assert.Contains(t, waiting, "waiting_on")
		assert.Equal(t, "running tests", waiting["activity"])

		archived := byName["Archived Idle"]
		assert.NotContains(t, archived, "ended_session")
	})

	t.Run("active_and_compact_combined", func(t *testing.T) {
		var out bytes.Buffer
		require.NoError(t, runBoardStatus([]string{"--active", "--compact", "--json"}, &out))
		got := decode(t, out.String())
		assert.Equal(t, []string{
			"Busy Dev",
			"Free Dev",
			"Sleeping With Task",
			"Archived With Task",
			"Waiting Dev",
		}, agentNames(got))
		assert.NotContains(t, out.String(), "Detailed team workflow instructions")
		assert.Less(t, out.Len(), defaultOut.Len()/2, "combined filters substantially shrink payload")
	})
}

func TestBoardStatusCompactOmitsEmptyTopLevelArrays(t *testing.T) {
	isolateBoardEnv(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"board":"quiet","team":"quiet","exists":true,"agents":[],"unassigned_tasks":[],"health_report":[]}`))
	}))
	defer server.Close()
	serverURL = server.URL
	saveState(&boardState{Project: "quiet", JobTitle: "Orchestrator", ServerURL: server.URL})

	var out bytes.Buffer
	require.NoError(t, runBoardStatus([]string{"--compact", "--json"}, &out))
	var got map[string]any
	require.NoError(t, json.Unmarshal(out.Bytes(), &got))
	assert.Equal(t, "quiet", got["board"])
	assert.NotContains(t, got, "unassigned_tasks")
	assert.NotContains(t, got, "health_report")
}

func TestBoardStatusHelpMentionsActiveAndCompact(t *testing.T) {
	var w bytes.Buffer
	handled, code := handleHelp([]string{"status", "--help"}, &w)
	require.True(t, handled)
	require.Zero(t, code)
	assert.Contains(t, w.String(), "--active")
	assert.Contains(t, w.String(), "--compact")
}
