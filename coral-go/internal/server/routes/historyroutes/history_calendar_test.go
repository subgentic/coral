package historyroutes

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jmoiron/sqlx"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	_ "modernc.org/sqlite"

	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/store/storetest"
)

// Task #25812: the calendar on All chats. A month's per-day counts (agent chats and group chats) are what each day's list holds, in the zone asked for,
// and a day's list is cut by from, to and tz.
func TestHistoryCalendarCountsAreTheDaysLists(t *testing.T) {
	ctx := context.Background()
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "test.db"))
	require.NoError(t, err)
	t.Cleanup(func() { db.Close() })
	boardPath := filepath.Join(t.TempDir(), "board.db")
	bs, err := boardtest.Open(boardPath)
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	raw, err := sqlx.Open("sqlite", boardPath+"?_pragma=busy_timeout(30000)")
	require.NoError(t, err)
	t.Cleanup(func() { raw.Close() })

	agent := map[string]string{ // Los Angeles is UTC-8 in December
		"a1": "2026-12-08T07:59:59.9Z", // Dec 7 23:59 there
		"a2": "2026-12-08T08:00:00Z",   // Dec 8 00:00
		"a3": "2026-12-08T17:30:00Z",
		"a4": "2026-12-09T07:59:59Z", // Dec 8 23:59
		"a5": "2026-12-09T08:00:00Z", // Dec 9 00:00
	}
	for id, at := range agent {
		_, err := db.ExecContext(ctx, `INSERT INTO session_index(session_id, source_type, source_file, first_timestamp, last_timestamp, indexed_at, file_mtime) VALUES (?, 'claude', '/f', ?, ?, ?, 0)`, id, at, at, at)
		require.NoError(t, err)
	}
	board := map[string]string{"b-dec8": "2026-12-08T20:00:00Z", "b-dec9": "2026-12-09T12:00:00Z"}
	for project, at := range board {
		_, err := bs.Subscribe(ctx, project, "poster", "Poster", "", nil, "all")
		require.NoError(t, err)
		m, err := bs.PostMessage(ctx, project, "poster", "hello", nil)
		require.NoError(t, err)
		_, err = raw.ExecContext(ctx, `UPDATE board_messages SET created_at = ? WHERE id = ?`, at, m.ID)
		require.NoError(t, err)
	}

	h := NewHistoryHandler(db, &config.Config{}, bs)
	r := chi.NewRouter()
	r.Get("/api/sessions/history", h.ListSessions)
	server := httptest.NewServer(r)
	t.Cleanup(server.Close)
	get := func(query string) (int, []byte) {
		resp, err := http.Get(server.URL + "/api/sessions/history?" + query)
		require.NoError(t, err)
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, body
	}

	for _, tz := range []string{"America/Los_Angeles", "UTC"} {
		for _, typ := range []string{"all", "agent", "group"} {
			code, body := get("calendar=2026-12&tz=" + tz + "&type=" + typ)
			require.Equal(t, 200, code, string(body))
			var cal struct {
				Calendar string         `json:"calendar"`
				TZ       string         `json:"tz"`
				Days     map[string]int `json:"days"`
			}
			require.NoError(t, json.Unmarshal(body, &cal))
			assert.Equal(t, "2026-12", cal.Calendar)
			assert.Equal(t, tz, cal.TZ)
			for d := 1; d <= 31; d++ {
				day := fmt.Sprintf("2026-12-%02d", d)
				code, body := get(fmt.Sprintf("from=%s&to=%s&tz=%s&type=%s&page_size=200", day, day, tz, typ))
				require.Equal(t, 200, code, string(body))
				var list struct {
					Total int `json:"total"`
				}
				require.NoError(t, json.Unmarshal(body, &list))
				assert.Equal(t, list.Total, cal.Days[day], "%s %s %s: the count is the day's list", tz, typ, day)
			}
			if tz == "America/Los_Angeles" && typ == "all" {
				assert.Equal(t, map[string]int{"2026-12-07": 1, "2026-12-08": 4, "2026-12-09": 2}, cal.Days, "a1 is the 7th there; a5 and b-dec9 are the 9th; a2, a3, a4 and b-dec8 the 8th")
			}
		}
	}

	for name, q := range map[string]string{
		"unknown zone": "from=2026-12-08&tz=Mars/Base",
		"bad day":      "from=2026-12-32",
		"bad month":    "calendar=2026-13",
		"backwards":    "from=2026-12-09&to=2026-12-08",
	} {
		code, _ := get(q)
		assert.Equal(t, 400, code, name)
	}
}
