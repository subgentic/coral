package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
)

// Task #25812: Activity's calendar (the Inbox's Activity and Done folder). The month's counts are the days' lists, the day is the zone's, and the owner-only
// read is the list's own.
func TestActivityCalendarCountsAreTheDaysLists(t *testing.T) {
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
	for i := 0; i < 3; i++ {
		require.NoError(t, bs.RecordActivity(ctx, board.ActivityMeta{Actor: "local", Source: "local"}, board.ActAnswer, "question", fmt.Sprint(i+1), "", "team"))
	}
	get := func(q string) (int, map[string]any) {
		resp, err := http.Get(srv.URL + "/api/activity?" + q)
		require.NoError(t, err)
		defer resp.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	for _, tz := range []string{"Pacific/Kiritimati", "Pacific/Pago_Pago"} {
		loc, _ := time.LoadLocation(tz)
		month := time.Now().In(loc).Format("2006-01")
		code, cal := get("calendar=" + month + "&tz=" + tz)
		require.Equal(t, 200, code, cal)
		days, _ := cal["days"].(map[string]any)
		sum := 0
		for day, n := range days {
			sum += int(n.(float64))
			code, list := get(fmt.Sprintf("from=%s&to=%s&tz=%s", day, day, tz))
			require.Equal(t, 200, code, list)
			assert.Len(t, list["actions"], int(n.(float64)), "%s %s: the count is the day's list", tz, day)
		}
		assert.Equal(t, 3, sum, tz)
	}
	// count=1 (task #25813): the number of actions the list holds, under its team and action filters, and the days when from and to are given; the Calendar's "5 of 148"
	require.NoError(t, bs.RecordActivity(ctx, board.ActivityMeta{Actor: "local", Source: "local"}, board.ActDeny, "permission", "9", "", "other"))
	code, n := get("count=1")
	require.Equal(t, 200, code, n)
	assert.Equal(t, float64(4), n["count"], "every action")
	assert.Nil(t, n["actions"], "a count, not the rows")
	code, n = get("count=1&team=team")
	require.Equal(t, 200, code, n)
	assert.Equal(t, float64(3), n["count"], "the team's")
	code, n = get("count=1&from=2020-01-01&to=2020-01-31&tz=UTC")
	require.Equal(t, 200, code, n)
	assert.Equal(t, float64(0), n["count"], "nothing on those days")
	code, cal := get("calendar=2020-01")
	require.Equal(t, 200, code)
	assert.Empty(t, cal["days"], "a month with nothing has no days")
	for name, q := range map[string]string{"unknown zone": "from=2026-12-08&tz=Mars/Base", "bad day": "from=2026-12-32", "bad month": "calendar=2026-13"} {
		code, _ := get(q)
		assert.Equal(t, 400, code, name)
	}
}
