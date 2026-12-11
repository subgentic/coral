package routes

import (
	"context"
	"fmt"
	"net/url"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25812: Team Artifacts' calendar. A month's per-day counts are what each day's list holds, in the zone asked for (the day of an upload is the
// person's day, which for a zone far from UTC is not the UTC day), the list is cut by from, to and tz, and a bad value or a mix with since/until is refused.
func TestTeamArtifactsCalendarCountsAreTheDaysLists(t *testing.T) {
	p := newPinnedRig(t)
	k := p.k
	ctx := context.Background()
	for _, name := range []string{"one.md", "two.md", "three.md"} {
		task, err := k.h.bs.CreateTask(ctx, "alpha", "OPERATOR "+name, "", "medium", "lead", "Backend")
		require.NoError(t, err)
		code, out := k.upTask("s1", task.ID, "file "+name, "&name="+name)
		require.Equal(t, 201, code, out)
	}
	for _, tz := range []string{"Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"} {
		loc, err := time.LoadLocation(tz)
		require.NoError(t, err)
		now := time.Now().In(loc)
		month := now.Format("2006-01")
		code, cal := p.get(t, "/api/team-artifacts?calendar="+month+"&tz="+url.QueryEscape(tz), nil)
		require.Equal(t, 200, code, cal)
		assert.Equal(t, month, cal["calendar"])
		assert.Equal(t, tz, cal["tz"])
		days, _ := cal["days"].(map[string]any)
		sum := 0
		for day, n := range days {
			sum += int(n.(float64))
			code, list := p.get(t, fmt.Sprintf("/api/team-artifacts?from=%s&to=%s&tz=%s&limit=50", day, day, url.QueryEscape(tz)), nil)
			require.Equal(t, 200, code, list)
			assert.Equal(t, n, list["total"], "%s %s: the count is the day's list", tz, day)
		}
		assert.Equal(t, 3, sum, "%s: every file is on a day of this month", tz)
		other := now.AddDate(0, -2, 0).Format("2006-01-02")
		code, list := p.get(t, "/api/team-artifacts?from="+other+"&to="+other+"&tz="+url.QueryEscape(tz), nil)
		require.Equal(t, 200, code)
		assert.Equal(t, float64(0), list["total"], "a day with no upload is an empty list")
	}
	for name, q := range map[string]string{
		"unknown zone":     "from=2026-12-08&tz=Mars/Base",
		"bad day":          "to=2026-12-32",
		"bad month":        "calendar=december",
		"mixed with since": "from=2026-12-08&since=2026-12-01T00:00:00Z",
		"month with until": "calendar=2026-12&until=2026-12-01T00:00:00Z",
	} {
		code, _ := p.get(t, "/api/team-artifacts?"+q, nil)
		assert.Equal(t, 400, code, name)
	}
	code, cal := p.get(t, "/api/board/alpha/artifacts?calendar="+time.Now().UTC().Format("2006-01"), nil)
	require.Equal(t, 200, code, cal)
	assert.NotNil(t, cal["days"], "the team's own list answers the same")
}
