package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Task #30721: team-grant reads the grant of a launched team and saves the WHOLE grant back with the one change (a save that left a value out would reset it); team-owner is one PUT; the server's refusal is said with its words.
func TestTeamGrantSetSavesTheWholeGrantWithOneChange(t *testing.T) {
	isolateBoardEnv(t)
	var calls []string
	var put map[string]any
	status, reply := http.StatusOK, "{}"
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		if r.Method == http.MethodPut {
			put = nil
			_ = json.NewDecoder(r.Body).Decode(&put)
			w.WriteHeader(status)
			w.Write([]byte(reply))
			return
		}
		w.Write([]byte(`{"project":"child","enabled":true,"stop_enabled":false,"seat_session":"s1","max_per_hour":2,"max_live":2,"idle_minutes":5,"set_by":"Operator","set_at":"x"}`))
	}))
	defer ts.Close()
	old := serverURL
	serverURL = ts.URL
	defer func() { serverURL = old }()

	var out bytes.Buffer
	if err := runTeamGrant([]string{"set", "child", "--max-live", "3", "--stop=true"}, &out); err != nil {
		t.Fatal(err)
	}
	if strings.Join(calls, ",") != "GET /api/board/child/orchestrator-grant,PUT /api/board/child/orchestrator-grant" {
		t.Errorf("calls %v", calls)
	}
	if put["max_live"] != float64(3) || put["stop_enabled"] != true || put["max_per_hour"] != float64(2) || put["seat_session"] != "s1" || put["enabled"] != true {
		t.Errorf("the saved grant: %v", put)
	}
	if _, has := put["set_by"]; has {
		t.Errorf("a record field was sent back: %v", put)
	}

	status, reply = http.StatusForbidden, `{"code":"beyond_launcher","message":"stop_enabled: the launching team does not have it"}`
	err := runTeamGrant([]string{"set", "child", "--stop", "true"}, &out)
	if err == nil || !strings.Contains(err.Error(), "HTTP 403") || !strings.Contains(err.Error(), "beyond_launcher") {
		t.Errorf("a refusal is said with its words: %v", err)
	}

	out.Reset()
	if err := runTeamGrant([]string{"get", "child"}, &out); err != nil || !strings.Contains(out.String(), "child: orchestrator on") {
		t.Errorf("get: %v %q", err, out.String())
	}
	for _, bad := range [][]string{{}, {"get"}, {"put", "child"}, {"set", "child"}, {"set", "child", "--max-live", "x"}, {"set", "child", "--nope", "1"}, {"get", "child", "--max-live", "1"}, {"set", "child", "--stop", "maybe"}} {
		if err := runTeamGrant(bad, &out); err == nil {
			t.Errorf("%v is a usage error", bad)
		} else if _, ok := err.(errLinkUsage); !ok {
			t.Errorf("%v: %T, want a usage error", bad, err)
		}
	}
}

func TestTeamOwnerIsOnePutAndNeedsOneOfTwoForms(t *testing.T) {
	isolateBoardEnv(t)
	var gotPath string
	var got map[string]any
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.Method + " " + r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Write([]byte(`{"ok":true}`))
	}))
	defer ts.Close()
	old := serverURL
	serverURL = ts.URL
	defer func() { serverURL = old }()
	var out bytes.Buffer
	if err := runTeamOwner([]string{"child", "parent"}, &out); err != nil || gotPath != "PUT /api/teams/detail/child/owner" || got["launched_by_board"] != "parent" {
		t.Errorf("%v %s %v", err, gotPath, got)
	}
	if err := runTeamOwner([]string{"child", "--clear"}, &out); err != nil || got["launched_by_board"] != "" {
		t.Errorf("clear: %v %v", err, got)
	}
	for _, bad := range [][]string{{}, {"child"}, {"child", "parent", "--clear"}, {"a", "b", "c"}, {"--x", "a"}} {
		if err := runTeamOwner(bad, &out); err == nil {
			t.Errorf("%v is a usage error", bad)
		}
	}
}
