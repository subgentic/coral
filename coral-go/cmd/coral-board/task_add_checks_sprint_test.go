package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// CLI sprint item d: task add takes --blocked-by as people write task numbers, and the JSON it always took.
func TestTaskAddTakesBlockedByAsPeopleWriteIt(t *testing.T) {
	for in, want := range map[string]string{
		"2,3":                                   `[2,3]`,
		"2 3":                                   `[2,3]`,
		"#2 #3":                                 `[2,3]`,
		"#4":                                    `[4]`,
		"[2,3]":                                 `[2,3]`,
		`[{"task_id":2,"condition":"success"}]`: `[{"condition":"success","task_id":2}]`,
	} {
		srv := newRecordingServer(t)
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "add", "Ship it", "--blocked-by", in, "--goal", "1")
		require.Equal(t, 0, res.code, "%q: %s", in, res.stderr)
		var sent struct {
			BlockedBy json.RawMessage `json:"blocked_by"`
		}
		post := lastTaskCreate(t, srv)
		require.NoError(t, json.Unmarshal([]byte(post), &sent), post)
		assert.JSONEq(t, want, string(sent.BlockedBy), in)
	}
}

// CLI sprint item d: every value of task add is checked before the first request, so a bad one creates nothing: the agent's run made Task #3 and
// then refused its --blocked-by. A word too many (an unquoted title, or "--blocked-by 2 3" without quotes) is refused, not dropped.
func TestTaskAddWithABadValueCreatesNothing(t *testing.T) {
	for name, args := range map[string][]string{
		"blocked-by is no task list":    {"task", "add", "Ship it", "--goal", "1", "--blocked-by", "2;3"},
		"blocked-by is bad JSON":        {"task", "add", "Ship it", "--goal", "1", "--blocked-by", "[2,"},
		"blocked-by is task 0":          {"task", "add", "Ship it", "--goal", "1", "--blocked-by", "0"},
		"blocked-by is only a comma":    {"task", "add", "Ship it", "--goal", "1", "--blocked-by", ","},
		"blocked-by 2 3 without quotes": {"task", "add", "Ship it", "--goal", "1", "--blocked-by", "2", "3"},
		"a title of two unquoted words": {"task", "add", "Ship", "it", "--goal", "1"},
		"remind-at is no time":          {"task", "add", "Ship it", "--goal", "1", "--remind-at", "someday"},
		"goal 0":                        {"task", "add", "Ship it", "--goal", "0"},
		"completion-gates is bad JSON":  {"task", "add", "Ship it", "--goal", "1", "--completion-gates", "{"},
		"a bad value after a follow-up": {"task", "add", "Ship it", "--follow-up", "5", "--blocked-by", "x"},
		"a bad value with --self":       {"task", "add", "Ship it", "--self", "--goal", "1", "--blocked-by", "x"},
		"an unknown option":             {"task", "add", "Ship it", "--goal", "1", "--blockedby", "2"},
	} {
		srv := newRecordingServer(t)
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), args...)
		assert.NotEqual(t, 0, res.code, "%s: %s", name, res.stderr)
		assert.Empty(t, srv.requests(), "%s: no request is sent, so nothing is created", name)
	}
	srv := newRecordingServer(t)
	res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "add", "Ship it", "--goal", "1", "--blocked-by", "2;3")
	assert.Equal(t, 2, res.code)
	assert.Contains(t, res.stderr, `"2 3"`, "the error shows the forms it takes")
	assert.Contains(t, res.stderr, "Nothing was created")

	// --force is a switch: the title after it is the title (it was taken as --force's value).
	srv = newRecordingServer(t)
	res = runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "add", "--force", "Ship it", "--goal", "1")
	require.Equal(t, 0, res.code, res.stderr)
	assert.Contains(t, lastTaskCreate(t, srv), `"title":"Ship it"`)
	assert.Contains(t, lastTaskCreate(t, srv), `"force":true`)
}

// lastTaskCreate is the JSON body of the last POST .../tasks the server saw.
func lastTaskCreate(t *testing.T, srv *recordingServer) string {
	t.Helper()
	reqs := srv.requests()
	for i := len(reqs) - 1; i >= 0; i-- {
		if strings.HasPrefix(reqs[i], "POST /api/board/team/tasks {") {
			return reqs[i][strings.Index(reqs[i], "{"):]
		}
	}
	t.Fatalf("no task was created: %v", reqs)
	return ""
}

// A repeated --blocked-by adds up, in order, each task once; it used to keep only the last value (#649).
func TestTaskAddMergesARepeatedBlockedBy(t *testing.T) {
	for _, c := range []struct {
		values []string
		want   string
	}{
		{[]string{"1", "2"}, `[1,2]`},
		{[]string{"2,1", "[3]", "#4 #5"}, `[2,1,3,4,5]`},
		{[]string{"2", "#2"}, `[2]`},
		{[]string{"2", `[{"task_id":2,"condition":"success"}]`, "2"}, `[{"condition":"success","task_id":2}]`},
		// A dependency that names a board never takes the place of this board's task of the same number, in either order.
		{[]string{"2", `[{"task_id":2,"board_id":"other"}]`}, `[2,{"board_id":"other","task_id":2}]`},
		{[]string{`[{"task_id":2,"board_id":"other"}]`, "2", `[{"task_id":2,"board_id":"other"}]`}, `[{"board_id":"other","task_id":2},2]`},
	} {
		srv := newRecordingServer(t)
		args := []string{"task", "add", "Ship it", "--goal", "1"}
		for _, v := range c.values {
			args = append(args, "--blocked-by", v)
		}
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), args...)
		require.Equal(t, 0, res.code, "%q: %s", c.values, res.stderr)
		var sent struct {
			BlockedBy json.RawMessage `json:"blocked_by"`
		}
		post := lastTaskCreate(t, srv)
		require.NoError(t, json.Unmarshal([]byte(post), &sent), post)
		assert.JSONEq(t, c.want, string(sent.BlockedBy), "%q", c.values)
	}
	for _, values := range [][]string{{"x", "2"}, {"2", "x"}} {
		srv := newRecordingServer(t)
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "add", "Ship it", "--goal", "1", "--blocked-by", values[0], "--blocked-by", values[1])
		assert.Equal(t, 2, res.code, res.stderr)
		assert.Empty(t, srv.requests(), "%q: nothing is created", values)
	}
}

// #25202: a repeated --outputs, --reviewers or --notify adds up, in order, each name once (reviewers and members in any case); a value that
// names nothing is refused before any request. Each kept only its last value.
func TestTaskAddMergesARepeatedNameList(t *testing.T) {
	for _, c := range []struct {
		flag, field string
		values      []string
		want        string
	}{
		{"outputs", "required_outputs", []string{"build", "report"}, `["build","report"]`},
		{"outputs", "required_outputs", []string{"build,report", "build", "Build"}, `["build","report","Build"]`},
		{"reviewers", "reviewers", []string{"QA Engineer", "Security Reviewer"}, `["QA Engineer","Security Reviewer"]`},
		{"reviewers", "reviewers", []string{"QA Engineer,DevOps", "qa engineer"}, `["QA Engineer","DevOps"]`},
		{"notify", "notify", []string{"DevOps", "QA Engineer"}, `["DevOps","QA Engineer"]`},
		{"notify", "notify", []string{"DevOps", "devops,QA Engineer"}, `["DevOps","QA Engineer"]`},
	} {
		srv := newRecordingServer(t)
		args := []string{"task", "add", "Ship it", "--goal", "1"}
		for _, v := range c.values {
			args = append(args, "--"+c.flag, v)
		}
		res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), args...)
		require.Equal(t, 0, res.code, "%s %q: %s", c.flag, c.values, res.stderr)
		var sent struct {
			Workflow map[string]json.RawMessage `json:"workflow"`
		}
		post := lastTaskCreate(t, srv)
		require.NoError(t, json.Unmarshal([]byte(post), &sent), post)
		assert.JSONEq(t, c.want, string(sent.Workflow[c.field]), "%s %q", c.flag, c.values)
	}
	for _, f := range []string{"outputs", "reviewers", "notify"} {
		for _, values := range [][]string{{",", "A"}, {"A", " , "}} {
			srv := newRecordingServer(t)
			res := runBoard(t, srv.URL, subscribedDataDir(t, srv.URL), "task", "add", "Ship it", "--goal", "1", "--"+f, values[0], "--"+f, values[1])
			assert.Equal(t, 2, res.code, "%s %q: %s", f, values, res.stderr)
			assert.Contains(t, res.stderr, "--"+f, "%s %q: the error names the option", f, values)
			assert.Empty(t, srv.requests(), "%s %q: nothing is created", f, values)
		}
	}
}
