package board

import (
	"context"
	"fmt"
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/calday"
)

// Task #25812: the Activity record's per-day counts are what each day's list holds, in the person's zone, under the list's own filters.
func TestActivityDayCountsMatchEachDaysList(t *testing.T) {
	s := activityStore(t)
	ctx := context.Background()
	stamps := []struct{ at, team string }{
		{"2026-12-08T07:59:59.123456789Z", "a"}, // Dec 7 23:59 in Los Angeles
		{"2026-12-08T08:00:00Z", "a"},           // Dec 8 00:00
		{"2026-12-09T07:59:59Z", "b"},           // Dec 8 23:59
		{"2026-12-09T08:00:00Z", "a"},           // Dec 9 00:00
		{"2026-12-10T12:00:00Z", "a"},
	}
	for i, st := range stamps {
		require.NoError(t, s.RecordActivity(ctx, opMeta, ActAnswer, "question", fmt.Sprint(i+1), "", st.team))
	}
	for i, st := range stamps { // set each row's time by its item (the record's chain is not what this reads)
		_, err := s.db.ExecContext(ctx, `UPDATE operator_actions SET at = ? WHERE item_id = ?`, st.at, fmt.Sprint(i+1))
		require.NoError(t, err)
	}
	for _, team := range []string{"", "a"} {
		month, err := calday.ParseMonth(url.Values{"calendar": {"2026-12"}, "tz": {"America/Los_Angeles"}})
		require.NoError(t, err)
		f := ActivityFilter{Team: team, After: month.AfterStamp(), Before: month.BeforeStamp()}
		expr, args := month.SQLDay("at")
		got, err := s.ActivityDayCounts(ctx, f, expr, args)
		require.NoError(t, err)
		for d := 1; d <= 31; d++ {
			day := fmt.Sprintf("2026-12-%02d", d)
			w, err := calday.ParseRange(url.Values{"from": {day}, "to": {day}, "tz": {"America/Los_Angeles"}})
			require.NoError(t, err)
			list, err := s.ListActivity(ctx, ActivityFilter{Team: team, After: w.AfterStamp(), Before: w.BeforeStamp(), Limit: 100})
			require.NoError(t, err)
			assert.Equal(t, len(list), got[day], "team %q %s: the count is the day's list", team, day)
		}
		if team == "" {
			assert.Equal(t, map[string]int{"2026-12-07": 1, "2026-12-08": 2, "2026-12-09": 1, "2026-12-10": 1}, got)
		}
	}
}
