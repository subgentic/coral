package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Queues slice 2 (#24836): the CLI is a read and prints what the route answers.
func TestQueuesListAndShowPrintTheSharedShapeAndRefuseBadFlags(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.URL.RequestURI())
		w.Header().Set("Content-Type", "application/json")
		if strings.HasPrefix(r.URL.Path, "/api/queues/") {
			_, _ = w.Write([]byte(`{"name":"mac-heavy","type":"resources","description":"the Mac","teams":[],"movers":["operator"],"limits":{"slots":2},"stages":[{"key":"waiting","word":"Waiting"},{"key":"holding","word":"Holding"}],"counts":{"waiting":1,"holding":1},"source":"/api/resources/mac-heavy","items":[{"id":"entry-1","stage":"holding","who":"Dev A","task":7},{"id":"entry-2","stage":"waiting","who":"Dev B","place":1}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"queues":[{"name":"mac-heavy","type":"resources","limits":{"slots":2},"stages":[{"key":"waiting","word":"Waiting"},{"key":"holding","word":"Holding"}],"counts":{"waiting":1,"holding":1}}]}`))
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()

	out := captureStdout(t, func() { runQueues(t, "list", "--type", "resources") })
	assert.Contains(t, out, "mac-heavy (resources): 1 waiting, 1 holding; limits: slots 2")
	out = captureStdout(t, func() { runQueues(t, "show", "mac-heavy") })
	assert.Contains(t, out, "Holding: Dev A (task #7)")
	assert.Contains(t, out, "Waiting: Dev B, place 1")
	assert.Contains(t, out, "/api/resources/mac-heavy")
	assert.Equal(t, []string{"/api/queues?type=resources", "/api/queues/mac-heavy"}, got)
	require.Equal(t, 1, runQueuesExit(t, "list", "--type", "spend"))
	require.Equal(t, 1, runQueuesExit(t, "create"))
	require.Equal(t, 1, runQueuesExit(t, "show"))
}

func runQueues(t *testing.T, args ...string) { t.Helper(); _ = runQueuesExit(t, args...) }

func runQueuesExit(t *testing.T, args ...string) (code int) {
	t.Helper()
	old, oldExit := os.Args, exitFn
	defer func() { os.Args, exitFn = old, oldExit }()
	exitFn = func(c int) { code = c }
	os.Args = append([]string{"coral-board", "queues"}, args...)
	cmdQueues()
	return code
}

func TestQueuesMarkResolvesNameAndSendsObservation(t *testing.T) {
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.RequestURI())
		if r.Method == "GET" {
			_, _ = w.Write([]byte(`{"name":"Shop web","type":"deploys","source":"/api/merges/queues/7","details":{"id":7}}`))
			return
		}
		var body map[string]string
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		assert.Equal(t, map[string]string{"stage": "staging", "commit": "abc1234", "ref": "https://ci.example/1"}, body)
		_, _ = w.Write([]byte(`{"who":"Deploy"}`))
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()
	out := captureStdout(t, func() {
		assert.Zero(t, runQueuesExit(t, "mark", "Shop web", "staging", "--commit", "abc1234", "--ref", "https://ci.example/1"))
	})
	assert.Contains(t, out, "Recorded staging for Shop web")
	assert.Equal(t, []string{"GET /api/queues/Shop%20web?type=deploys", "POST /api/merges/queues/7/markers"}, paths)
	assert.Equal(t, 1, runQueuesExit(t, "mark", "Shop web", "staging", "--ref", "x"))
	assert.Len(t, paths, 2, "missing SHA never makes a request")
}

// Queues slice 7 (#24842): hold, release and ask resolve the queue by name and send exactly what the route reads.
func TestQueuesHoldReleaseAndAskSendTheRoutesBodies(t *testing.T) {
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			_, _ = w.Write([]byte(`{"name":"Shop web","type":"deploys","source":"/api/merges/queues/7","details":{"id":7}}`))
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		b, _ := json.Marshal(body)
		calls = append(calls, r.Method+" "+r.URL.Path+" "+string(b))
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()

	out := captureStdout(t, func() {
		runQueues(t, "hold", "Shop web", "#41", "--reason", "wait for the legal note")
		runQueues(t, "release", "Shop web", "41")
		runQueues(t, "ask", "Shop web", "production", "--batch", "12")
	})
	assert.Equal(t, []string{
		`POST /api/merges/queues/7/holds {"reason":"wait for the legal note","task_id":41}`,
		`DELETE /api/merges/queues/7/holds/41 null`,
		`POST /api/merges/queues/7/oks {"batch":12,"stage":"production"}`,
	}, calls)
	assert.Contains(t, out, "Held task 41")
	assert.Contains(t, out, "Asking moves nothing")
	require.Equal(t, 1, runQueuesExit(t, "hold", "Shop web", "41"))
	require.Equal(t, 1, runQueuesExit(t, "ask", "Shop web", "production"))
}
