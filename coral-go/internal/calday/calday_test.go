package calday

import (
	"net/url"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRangeIsInclusiveLocalDays(t *testing.T) {
	w, err := ParseRange(url.Values{"from": {"2026-12-08"}, "to": {"2026-12-09"}, "tz": {"America/Los_Angeles"}})
	require.NoError(t, err)
	assert.Equal(t, "2026-12-08T08:00:00", w.AfterStamp(), "midnight in Los Angeles is 08:00 UTC")
	assert.Equal(t, "2026-12-10T08:00:00", w.BeforeStamp(), "the to day is whole: up to the start of the next")
	assert.True(t, w.Contains(time.Date(2026, 12, 10, 7, 59, 59, 0, time.UTC)))
	assert.False(t, w.Contains(time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)))
	assert.False(t, w.Contains(time.Date(2026, 12, 8, 7, 59, 59, 0, time.UTC)))
}

func TestOneSidedRangeIsOpenOnTheOtherSide(t *testing.T) {
	w, err := ParseRange(url.Values{"from": {"2026-12-08"}})
	require.NoError(t, err)
	assert.Equal(t, "", w.BeforeStamp())
	assert.Equal(t, "2026-12-08T00:00:00", w.AfterStamp(), "no tz is UTC")
	none, err := ParseRange(url.Values{})
	require.NoError(t, err)
	assert.Nil(t, none)
}

func TestBadValuesAreRefused(t *testing.T) {
	for name, q := range map[string]url.Values{
		"not a day":      {"from": {"2026-13-01"}},
		"not padded":     {"from": {"2026-1-1"}},
		"backwards":      {"from": {"2026-12-09"}, "to": {"2026-12-08"}},
		"too wide":       {"from": {"2020-01-01"}, "to": {"2026-12-08"}},
		"unknown zone":   {"from": {"2026-12-08"}, "tz": {"Mars/Base"}},
		"server's zone":  {"from": {"2026-12-08"}, "tz": {"Local"}},
		"bad month":      {"calendar": {"2026-13"}},
		"month day text": {"calendar": {"2026-12-01"}},
		"zone alone":     {"tz": {"Mars/Base"}},
	} {
		_, _, err := Parse(q)
		assert.Error(t, err, name)
	}
}

func TestMonthDaysFollowTheZoneAcrossADaylightChange(t *testing.T) {
	m, err := ParseMonth(url.Values{"calendar": {"2026-03"}, "tz": {"America/Los_Angeles"}})
	require.NoError(t, err)
	assert.Equal(t, "2026-03-01T08:00:00", m.AfterStamp())
	assert.Equal(t, "2026-04-01T07:00:00", m.BeforeStamp(), "the month is 31 days and 23 hours long here")
	assert.Equal(t, "2026-03-08", m.DayOf(time.Date(2026, 3, 9, 6, 59, 0, 0, time.UTC)))
	days := map[string]int{}
	m.CountDay(days, "2026-03-09T07:00:00.5Z")
	m.CountDay(days, "2026-04-01T06:59:59Z")
	m.CountDay(days, "2026-04-01T07:00:00Z") // the next month
	m.CountDay(days, "not a time")
	assert.Equal(t, map[string]int{"2026-03-09": 1, "2026-03-31": 1}, days)
	assert.Len(t, m.segments(), 2)
	utc, _ := ParseMonth(url.Values{"calendar": {"2026-03"}})
	assert.Len(t, utc.segments(), 1)
}
