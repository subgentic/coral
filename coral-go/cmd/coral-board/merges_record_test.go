package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

// #24581: the batch record's commands send what the server's routes read, and refuse a malformed call before any request.
func TestMergesRecordCommandsCallTheBatchRoutes(t *testing.T) {
	isolateBoardEnv(t)
	type call struct {
		method, path string
		body         map[string]any
	}
	var got []call
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		got = append(got, call{r.Method, r.URL.Path, b})
		w.Header().Set("Content-Type", "application/json")
		if r.Method == "POST" && r.URL.Path == "/api/merges/queues/3/batches" {
			w.WriteHeader(http.StatusCreated)
		}
		_, _ = w.Write([]byte(`{"number":2,"state":"building","task_ids":[]}`))
	}))
	defer server.Close()
	serverURL = server.URL
	run := func(args ...string) {
		before := os.Args
		defer func() { os.Args = before }()
		os.Args = append([]string{"coral-board", "merges"}, args...)
		cmdMerges()
	}
	captureStdout(t, func() {
		run("batch", "start", "3", "--run", "run 9")
		run("batch", "start", "3", "--release", "v2.1.31")
		run("batch", "edit", "3", "2", "--release", "v2.1.32")
		run("batch", "edit", "3", "2", "--release", "")
		run("batch", "add", "3", "2", "101", "#102", "--base", "abc1234")
		run("batch", "tested", "3", "2", "--head", "0123456789ab", "--result", "pass", "--run", "https://ci/9")
		run("batch", "landed", "3", "2")
		run("send-back", "3", "102", "--reason", "red in the batch")
		run("order", "3", "102", "101")
	})
	want := []call{
		{"POST", "/api/merges/queues/3/batches", map[string]any{"run": "run 9", "release": ""}},
		{"POST", "/api/merges/queues/3/batches", map[string]any{"run": "", "release": "v2.1.31"}},
		{"PATCH", "/api/merges/queues/3/batches/2", map[string]any{"release": "v2.1.32"}},
		{"PATCH", "/api/merges/queues/3/batches/2", map[string]any{"release": ""}},
		{"POST", "/api/merges/queues/3/batches/2/tasks", map[string]any{"tasks": []any{101.0, 102.0}, "base": "abc1234"}},
		{"PATCH", "/api/merges/queues/3/batches/2", map[string]any{"head": "0123456789ab", "result": "pass", "run": "https://ci/9"}},
		{"PATCH", "/api/merges/queues/3/batches/2", map[string]any{"landed": true}},
		{"POST", "/api/merges/queues/3/send-back", map[string]any{"task": 102.0, "reason": "red in the batch"}},
		{"POST", "/api/merges/queues/3/order", map[string]any{"tasks": []any{102.0, 101.0}}},
	}
	if len(got) != len(want) {
		t.Fatalf("calls = %d, want %d: %v", len(got), len(want), got)
	}
	for i, w := range want {
		g := got[i]
		gb, _ := json.Marshal(g.body)
		wb, _ := json.Marshal(w.body)
		if g.method != w.method || g.path != w.path || string(gb) != string(wb) {
			t.Errorf("call %d = %s %s %s, want %s %s %s", i, g.method, g.path, gb, w.method, w.path, wb)
		}
	}

	got = nil
	for _, bad := range [][]string{{"batch", "add", "3", "2"}, {"batch", "tested", "3", "2"}, {"send-back", "3", "102"}, {"order", "3"}, {"batch", "start", "x"}, {"batch", "jump", "3"}} {
		if !captureExit(t, func() { run(bad...) }) {
			t.Errorf("%v should be refused", bad)
		}
	}
	if len(got) != 0 {
		t.Errorf("a malformed call sent a request: %v", got)
	}
}
