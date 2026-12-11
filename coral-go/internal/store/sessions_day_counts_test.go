package store

import (
	"context"
	"fmt"
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/calday"
)

// Task #25812: a month's per-day chat counts are what each day's list holds, in the person's zone, across a daylight-saving change.
func TestSessionDayCountsMatchEachDaysList(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	ss := NewSessionStore(db)
	add := func(id, last string) {
		_, err := db.ExecContext(ctx, `INSERT INTO session_index(session_id, source_type, source_file, first_timestamp, last_timestamp, indexed_at, file_mtime) VALUES (?, 'claude', '/f', ?, ?, ?, 0)`, id, last, last, last)
		require.NoError(t, err)
	}
	// Los Angeles: UTC-8 until 2026-03-08 10:00 UTC, then UTC-7. The edges of local days sit at 08:00 UTC before it and 07:00 UTC after.
	stamps := []string{
		"2026-03-01T07:59:59.9Z", // Feb 28 23:59 in LA: the month before
		"2026-03-01T08:00:00Z",   // Mar 1 00:00 LA
		"2026-03-02T07:59:59Z",   // Mar 1 23:59 LA
		"2026-03-08T09:59:59Z",   // Mar 8 01:59 LA (still -8)
		"2026-03-08T10:00:00Z",   // Mar 8 03:00 LA (now -7)
		"2026-03-09T06:59:59Z",   // Mar 8 23:59 LA
		"2026-03-09T07:00:00Z",   // Mar 9 00:00 LA
		"2026-03-31T06:59:59Z",   // Mar 30 23:59 LA
		"2026-03-31T07:00:00Z",   // Mar 31 00:00 LA
		"2026-04-01T06:59:59Z",   // Mar 31 23:59 LA
		"2026-04-01T07:00:00Z",   // Apr 1 00:00 LA: the month after
	}
	for i, s := range stamps {
		add(fmt.Sprintf("s%02d", i), s)
	}
	for _, tz := range []string{"America/Los_Angeles", "UTC", "Asia/Kolkata", "Pacific/Auckland"} {
		month, err := calday.ParseMonth(url.Values{"calendar": {"2026-03"}, "tz": {tz}})
		require.NoError(t, err)
		expr, args := month.SQLDay("si.last_timestamp")
		got, err := ss.SessionDayCounts(ctx, SessionListParams{After: month.AfterStamp(), Before: month.BeforeStamp()}, expr, args)
		require.NoError(t, err)
		total := 0
		for d := 1; d <= 31; d++ {
			day := fmt.Sprintf("2026-03-%02d", d)
			w, err := calday.ParseRange(url.Values{"from": {day}, "to": {day}, "tz": {tz}})
			require.NoError(t, err)
			res, err := ss.ListSessionsPaged(ctx, SessionListParams{After: w.AfterStamp(), Before: w.BeforeStamp(), PageSize: 200})
			require.NoError(t, err)
			assert.Equal(t, res.Total, got[day], "%s %s: the count is the day's list", tz, day)
			total += res.Total
		}
		sum := 0
		for _, n := range got {
			sum += n
		}
		assert.Equal(t, total, sum, "%s: no day outside the month", tz)
	}
	// the two edges of the Los Angeles month are where the contract says
	month, _ := calday.ParseMonth(url.Values{"calendar": {"2026-03"}, "tz": {"America/Los_Angeles"}})
	expr, args := month.SQLDay("si.last_timestamp")
	got, err := ss.SessionDayCounts(ctx, SessionListParams{After: month.AfterStamp(), Before: month.BeforeStamp()}, expr, args)
	require.NoError(t, err)
	assert.Equal(t, map[string]int{"2026-03-01": 2, "2026-03-08": 3, "2026-03-09": 1, "2026-03-30": 1, "2026-03-31": 2}, got)
}
