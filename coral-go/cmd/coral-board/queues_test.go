package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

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
	require.Equal(t, 1, runQueuesExit(t, "list", "--type", "budgets"), "a type that is none of the three (spend is read since task #24844)")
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

// Spend slice 9 (task #24844): a spend queue is one line per budget, with how much is used and what is next, and its held agents with their provider's reset.
func TestQueuesShowSaysEachBudgetAndItsHeldAgents(t *testing.T) {
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.URL.RequestURI())
		w.Header().Set("Content-Type", "application/json")
		meters := `"details":{"meters":[
			{"name":"Everything","scope":"all","per":"day","amount":8000000,"unit":"tokens","used":6200000,"share":77,"stage":"running","next":{"key":"told","at":80},"period":{"word":"today"}},
			{"name":"Web app team","scope":{"team":"Web app"},"per":"day","amount":3000000,"unit":"tokens","used":2900000,"share":96,"stage":"told","period":{"word":"today"}},
			{"name":"QA Engineer","scope":{"agent":"QA Engineer","team":"Web app"},"per":"week","amount":1000000,"unit":"tokens","used":1000000,"share":100,"stage":"told","period":{"word":"this week"}},
			{"name":"Paid","scope":"all","per":"month","amount":50,"unit":"usd","used":12.5,"share":25,"stage":"running","period":{"word":"this month"}}]}`
		if strings.HasPrefix(r.URL.Path, "/api/queues/") {
			_, _ = w.Write([]byte(`{"name":"Daily budgets","type":"spend","teams":[],"movers":["operator","orchestrator"],"limits":{"budgets":[]},"stages":[{"key":"running","word":"Running"},{"key":"told","word":"Told"}],"counts":{"running":2,"told":2,"provider_limit":1},"source":"/api/spend-queues/Daily%20budgets",` + meters + `,"items":[{"id":"held-1","stage":"provider_limit","who":"Docs Writer","board":"Docs","until":"2026-12-09T17:00:00Z"}]}`))
			return
		}
		_, _ = w.Write([]byte(`{"queues":[{"name":"Daily budgets","type":"spend","limits":{"budgets":[]},"stages":[{"key":"running","word":"Running"},{"key":"told","word":"Told"}],"counts":{"running":2,"told":2,"provider_limit":1},` + meters + `}]}`))
	}))
	defer srv.Close()
	old := serverURL
	serverURL = srv.URL
	defer func() { serverURL = old }()

	out := captureStdout(t, func() { runQueues(t, "list", "--type", "spend") })
	assert.Contains(t, out, "Daily budgets (spend): 4 budgets, 2 told, 1 waiting for a provider's limit")
	out = captureStdout(t, func() { runQueues(t, "show", "Daily budgets") })
	for _, want := range []string{
		"Everything (everything, per day): 6.2M of 8M tokens today, 77%; next: tell the Orchestrators at 80%",
		"Web app team (team Web app, per day): 2.9M of 3M tokens today, 96%; the Orchestrators were told",
		"QA Engineer (QA Engineer of Web app, per week): 1M of 1M tokens this week, 100%; the Orchestrators were told",
		"Paid (everything, per month): $12.50 of $50.00 usd this month, 25%",
		"Provider limit: Docs Writer, its provider's limit resets at 2026-12-09T17:00:00Z (not a Coral budget)",
	} {
		assert.Contains(t, out, want)
	}
	assert.NotContains(t, out, "meters:", "the meters are said one a line, not printed raw")
	assert.Equal(t, []string{"/api/queues?type=spend", "/api/queues/Daily%20budgets"}, got)
}

// Spend slice 11 (task #24846): coral-board queues spend records a paid call, exits 3 when it used a budget up, and with --wait asks first and waits for room.
func TestQueuesSpendRecordsAPaidCallOrWaitsForRoom(t *testing.T) {
	var bodies []map[string]any
	answers := []func(w http.ResponseWriter){}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "POST", r.Method)
		require.Equal(t, "/api/spend-queues/Paid%20APIs/spend", r.URL.EscapedPath())
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		bodies = append(bodies, b)
		w.Header().Set("Content-Type", "application/json")
		next := answers[0]
		if len(answers) > 1 {
			answers = answers[1:]
		}
		next(w)
	}))
	defer srv.Close()
	old, oldPoll := serverURL, spendPoll
	serverURL, spendPoll = srv.URL, time.Millisecond
	defer func() { serverURL, spendPoll = old, oldPoll }()
	recorded := func(usedUp bool) func(w http.ResponseWriter) {
		return func(w http.ResponseWriter) {
			w.WriteHeader(201)
			_, _ = fmt.Fprintf(w, `{"ok":true,"id":4,"used_up":%v,"budgets":[{"budget":"Web app team","used":12.4,"amount":20,"unit":"usd","share":62,"word":"today","used_up":false},{"budget":"QA Engineer","used":5.2,"amount":5,"unit":"usd","share":104,"word":"today","used_up":%v}]}`, usedUp, usedUp)
		}
	}
	noRoom := func(w http.ResponseWriter) {
		w.WriteHeader(409)
		_, _ = w.Write([]byte(`{"ok":false,"code":"no_room","budget":"QA Engineer","error":"no room: \"QA Engineer\" (Paid APIs) has used $5.20 of $5.00 today, and this call is $0.10. Nothing was recorded. It starts again at midnight, or the Operator adds to it."}`))
	}

	answers = []func(http.ResponseWriter){recorded(false)}
	var code int
	out := captureStdout(t, func() { code = runQueuesExit(t, "spend", "Paid APIs", "--amount", "0.40", "--what", "image API") })
	assert.Equal(t, 0, code)
	assert.Contains(t, out, `Recorded $0.40 for "image API" in Paid APIs: Web app team $12.40 of $20.00 today (62%); QA Engineer $5.20 of $5.00 today (104%).`)
	assert.Equal(t, map[string]any{"amount": 0.4, "unit": "usd", "what": "image API", "ask": false}, bodies[0], "usd when no unit is named; recorded after, not asked")

	answers = []func(http.ResponseWriter){recorded(true)}
	out = captureStdout(t, func() {
		code = runQueuesExit(t, "spend", "Paid APIs", "--amount=4.80", "--unit", "usd", "--what", "image API")
	})
	assert.Equal(t, 3, code, "a call that used a budget up is recorded, and says stop")
	assert.Contains(t, out, "A budget is used up: make no more paid calls it counts until it starts again")

	bodies = nil
	answers = []func(http.ResponseWriter){noRoom, noRoom, recorded(false)}
	out = captureStdout(t, func() {
		code = runQueuesExit(t, "spend", "Paid APIs", "--amount", "0.10", "--what", "image API", "--wait")
	})
	assert.Equal(t, 0, code)
	assert.Equal(t, 1, strings.Count(out, "no room:"), "the wait is said once: %s", out)
	assert.Contains(t, out, "Waiting for room; nothing is recorded until there is.")
	assert.Contains(t, out, "There is room: recorded $0.10")
	require.Len(t, bodies, 3)
	assert.Equal(t, true, bodies[0]["ask"], "--wait asks first")

	answers = []func(http.ResponseWriter){noRoom}
	assert.Equal(t, 4, runQueuesExit(t, "spend", "Paid APIs", "--amount", "0.10", "--what", "image API", "--wait", "--timeout", "1ns"), "gave up: nothing recorded")
	answers = []func(http.ResponseWriter){noRoom}
	assert.Equal(t, 1, runQueuesExit(t, "spend", "Paid APIs", "--amount", "0.10", "--what", "image API"), "without --wait a 409 is a failure, not a wait")

	for _, bad := range [][]string{{"spend", "Paid APIs", "--amount", "1"}, {"spend", "Paid APIs", "--what", "x"}, {"spend", "--amount", "1", "--what", "x"},
		{"spend", "Paid APIs", "--amount", "abc", "--what", "x"}, {"spend", "Paid APIs", "--amount", "1", "--what", "x", "--unit", "eur"}, {"spend", "Paid APIs", "--amount", "1", "--what", "x", "--colour", "red"}} {
		assert.Equal(t, 1, runQueuesExit(t, bad...), "%v", bad)
	}
}

func TestQueuesReleasedItemNamesItsTag(t *testing.T) {
	var q queueDoc
	require.NoError(t, json.Unmarshal([]byte(`{"name":"Main","type":"deploys","stages":[{"key":"released","word":"Released"}],"items":[{"stage":"released","stage_value":"v9.9.9-rc1","task":42}]}`), &q))
	require.Len(t, q.Items, 1)
	assert.Equal(t, "Released v9.9.9-rc1 (task #42)", queueItemLine(q.Items[0], q))
}
