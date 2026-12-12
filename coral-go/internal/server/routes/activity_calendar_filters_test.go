package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// Task #26023: the Activity folder's Calendar dots and its "N of M" follow every filter the folder shows (search, agent, goal, decision, kinds, Important), as the browser matches its rows, and leave out
// the chat_send rows the folder never draws. Before, a month and a count were by team and action alone.
func TestActivityCalendarFollowsTheFoldersFilters(t *testing.T) {
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewBoardHandler(bs)
	t.Cleanup(h.WaitBackground)
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, asPerson(withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})))
		})
	})
	r.Get("/api/activity", h.ListActivity)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	ctx := context.Background()
	rec := func(action, kind, id string, meta board.ActivityMeta) {
		meta.Actor, meta.Source = "local", "local"
		require.NoError(t, bs.RecordActivity(ctx, meta, action, kind, id, "", "team"))
	}
	rec(board.ActAnswer, "question", "1", board.ActivityMeta{Title: "Which port?", Asker: "Lead Developer"})
	rec(board.ActAnswer, "question", "2", board.ActivityMeta{Title: "Ship it?", Asker: "QA Engineer"})
	rec(board.ActDeny, "permission", "3", board.ActivityMeta{Title: "rm the cache"})
	rec(board.ActMarkRead, "message", "4", board.ActivityMeta{}) // noise: out of the Important view
	rec(board.ActChatSend, "agent", "5", board.ActivityMeta{})   // never a row of the folder
	rec(board.ActMessage, "message", "6", board.ActivityMeta{Note: "the port is 8450"})
	month := time.Now().UTC().Format("2006-01")
	get := func(q string) map[string]any {
		resp, err := http.Get(srv.URL + "/api/activity?" + q)
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, 200, resp.StatusCode, q)
		var out map[string]any
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		return out
	}
	sum := func(q string) int {
		days, _ := get("calendar=" + month + "&tz=UTC&" + q)["days"].(map[string]any)
		n := 0
		for _, v := range days {
			n += int(v.(float64))
		}
		return n
	}
	now := time.Now().UTC()
	first := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	window := "&from=" + first.Format("2006-01-02") + "&to=" + first.AddDate(0, 1, -1).Format("2006-01-02") + "&tz=UTC" // a search is counted only in a window of at most a month (task #26037)
	count := func(q string) int { return int(get("count=1&" + q + window)["count"].(float64)) }
	for _, c := range []struct {
		q    string
		want int
		why  string
	}{
		{"", 6, "no browser filter: every row, as before"},
		{"shown=1", 5, "the folder's rows: chat_send is never one"},
		{"shown=1&important=1", 4, "Important leaves out mark_read"},
		{"shown=1&important=1&action=mark_read", 1, "an action the person picked is shown even if it is noise"},
		{"shown=1&agent=" + "QA%20Engineer", 1, "the agent who asked"},
		{"shown=1&decision=answer", 2, "Answered"},
		{"shown=1&decision=deny", 1, "Denied"},
		{"shown=1&kind=answers", 2, "the Answers kind"},
		{"shown=1&kind=words,answers", 3, "two kinds: either"},
		{"shown=1&q=port", 2, "the search: a title and a note"},
		{"shown=1&q=answered", 2, "the search covers the action's words"},
		{"shown=1&goal_name=" + "No%20goal", 5, "no row has a goal"},
		{"shown=1&goal_name=Goal%20%237", 0, "a goal none of them served"},
	} {
		assert.Equal(t, c.want, sum(c.q), "month %q: %s", c.q, c.why)
		assert.Equal(t, c.want, count(c.q), "count %q: %s", c.q, c.why)
	}
	// the window still holds: a day with nothing has no count under the filters either
	assert.Equal(t, 0, int(get("count=1&shown=1&q=port&from=2020-01-01&to=2020-01-31&tz=UTC")["count"].(float64)))
	// with no search, agent, goal or kind the count needs no window: it is SQL (TestActivityCountWithoutASearchIsSQL)
	assert.Equal(t, 4, int(get("count=1&shown=1&important=1")["count"].(float64)))
	assert.Equal(t, 2, int(get("count=1&shown=1&decision=answer")["count"].(float64)))
	// a search is never counted over the whole record, nor over more than a month
	for _, q := range []string{"count=1&shown=1&q=port", "count=1&shown=1&agent=QA%20Engineer&from=2026-01-01&tz=UTC", "count=1&shown=1&kind=answers&from=2026-01-01&to=2026-03-31&tz=UTC"} {
		resp, err := http.Get(srv.URL + "/api/activity?" + q)
		require.NoError(t, err)
		resp.Body.Close()
		assert.Equal(t, 400, resp.StatusCode, q)
	}
	// and the rows the list draws for the same filters are the ones counted (the list is matched in the browser; this is its rule, here: operator_activity_filters.js)
	acts, _ := get("limit=50")["actions"].([]any)
	assert.Len(t, acts, 6)
}

// The words the server matches the search against, and the decision and noise rules, are the browser's (operator_activity_filters.js): a label changed there and not here would make the dots and the
// list disagree again.
func TestActivityMatchWordsAreTheBrowsers(t *testing.T) {
	src, err := os.ReadFile("../../../pkg/frontend/static/operator_activity_filters.js")
	require.NoError(t, err)
	js := string(src)
	block := func(start string) string {
		i := regexp.MustCompile(regexp.QuoteMeta(start)).FindStringIndex(js)
		require.NotNil(t, i, start)
		rest := js[i[1]:]
		end := regexp.MustCompile(`\n?\};`).FindStringIndex(rest)
		require.NotNil(t, end, start)
		return rest[:end[0]]
	}
	pairs := func(b string) map[string]string {
		out := map[string]string{}
		for _, m := range regexp.MustCompile(`(\w+): (?:'([^']*)'|"([^"]*)")`).FindAllStringSubmatch(b, -1) {
			out[m[1]] = m[2] + m[3]
		}
		return out
	}
	assert.Equal(t, pairs(block("export const ACTION_LABEL = {")), activityActionLabel, "ACTION_LABEL")
	assert.Equal(t, pairs(block("export const DECISION_LABEL = {")), activityDecisionLabel, "DECISION_LABEL")
	alias := regexp.MustCompile(`export const decisionOf = row => \(\{([^}]*)\}`).FindStringSubmatch(js)
	require.NotNil(t, alias)
	assert.Equal(t, pairs(alias[1]), activityDecisionAlias, "decisionOf")
	noise := regexp.MustCompile(`export const NOISE_ACTIONS = \[([^\]]*)\]`).FindStringSubmatch(js)
	require.NotNil(t, noise)
	got := map[string]bool{}
	for _, m := range regexp.MustCompile(`'(\w+)'`).FindAllStringSubmatch(noise[1], -1) {
		got[m[1]] = true
	}
	assert.Equal(t, got, activityNoise, "NOISE_ACTIONS")
	kinds := regexp.MustCompile(`export const KINDS = \[([^\]]*)\]`).FindStringSubmatch(js)
	require.NotNil(t, kinds)
	n := 0
	for _, m := range regexp.MustCompile(`'(\w+)'`).FindAllStringSubmatch(kinds[1], -1) {
		_, ok := activityKinds[m[1]]
		assert.True(t, ok, "kind %s", m[1])
		n++
	}
	assert.Equal(t, n, len(activityKinds), "KINDS")
	folder, err := os.ReadFile("../../../pkg/frontend/static/inbox_activity.js")
	require.NoError(t, err)
	assert.Contains(t, string(folder), fmt.Sprintf("r.action !== '%s'", activityHidden), "the folder's hidden action")
}

// Task #26037 (Security's SHOULD, a MUST after the CPU problem of task #26033): the Calendar's count and month with no search, agent, goal or kind are one SQL count each, never a read of
// the record row by row, however many rows it holds; shown=1, the Important view and the Decision filter are in the SQL. A search reads its rows only in a window of at most a month.
func TestActivityCountWithoutASearchIsSQL(t *testing.T) {
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	h := NewBoardHandler(bs)
	t.Cleanup(h.WaitBackground)
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, asPerson(withActor(req, Actor{Kind: ActorOperator, Name: "Operator"})))
		})
	})
	r.Get("/api/activity", h.ListActivity)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	ctx := context.Background()
	const rows = 4000 // a tenth chat_send, a quarter of the rest mark_read (noise), the others answers
	want := 0
	for i := 0; i < rows; i++ {
		action := board.ActAnswer
		switch {
		case i%10 == 0:
			action = board.ActChatSend
		case i%4 == 1:
			action = board.ActMarkRead
		default:
			want++
		}
		require.NoError(t, bs.RecordActivity(ctx, board.ActivityMeta{Actor: "local", Source: "local", Title: fmt.Sprintf("Question %d", i)}, action, "question", fmt.Sprint(i), "", "team"))
	}
	get := func(q string) (map[string]any, time.Duration) {
		start := time.Now()
		resp, err := http.Get(srv.URL + "/api/activity?" + q)
		require.NoError(t, err)
		defer resp.Body.Close()
		took := time.Since(start)
		require.Equal(t, 200, resp.StatusCode, q)
		var out map[string]any
		require.NoError(t, json.NewDecoder(resp.Body).Decode(&out))
		return out, took
	}
	scans := activityRowScans.Load()
	whole, sqlTook := get("count=1&shown=1&important=1")
	assert.Equal(t, want, int(whole["count"].(float64)), "the folder's rows: no chat_send, no noise")
	month, monthTook := get("calendar=" + time.Now().UTC().Format("2006-01") + "&tz=UTC&shown=1&important=1")
	n := 0
	for _, v := range month["days"].(map[string]any) {
		n += int(v.(float64))
	}
	assert.Equal(t, want, n, "the month's dots, the same rows")
	decided, _ := get("count=1&shown=1&decision=answer")
	assert.Equal(t, want, int(decided["count"].(float64)), "Answered, in SQL")
	assert.Equal(t, scans, activityRowScans.Load(), "no search, agent, goal or kind: SQL counts, no row-by-row read")
	now := time.Now().UTC()
	first := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	searched, scanTook := get("count=1&shown=1&important=1&q=question&from=" + first.Format("2006-01-02") + "&to=" + first.AddDate(0, 1, -1).Format("2006-01-02") + "&tz=UTC")
	assert.Equal(t, want, int(searched["count"].(float64)), "a search in the month's window")
	assert.Equal(t, scans+1, activityRowScans.Load(), "a search reads its rows, once")
	t.Logf("%d rows: count in SQL %v, month in SQL %v, a search in the month's window row by row %v", rows, sqlTook, monthTook, scanTook)
}
