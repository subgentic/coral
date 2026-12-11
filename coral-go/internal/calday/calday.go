// Package calday is the one rule the calendar filter of Coral's lists reads its days by (task #25812): a list takes
// from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive local days) and tz (an IANA name, the browser's), and a list asked for
// calendar=YYYY-MM answers how many items each day of that month holds. A day is a day of the person's own zone, so a
// chat at 23:30 in Los Angeles is on that evening's day, not the next UTC day.
package calday

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// Window is a span of days in one zone, as the two UTC instants it covers: After (included) up to Before (not included).
type Window struct {
	Loc    *time.Location
	After  time.Time
	Before time.Time
}

// Month is a calendar=YYYY-MM request: the window of that whole month.
type Month struct {
	Window
	Name string // "2026-12"
}

const maxSpanDays = 366 // a range wider than a year is refused: the calendar never asks for it

// Time layouts: a day, and the UTC time text the stores keep (a prefix of an RFC 3339 time: later characters only extend the seconds).
const (
	dayLayout   = "2006-01-02"
	stampLayout = "2006-01-02T15:04:05"
)

// loadZone reads tz: an IANA name; empty is UTC. "Local" is refused (it is the server's zone, not the person's).
func loadZone(name string) (*time.Location, error) {
	if name == "" {
		return time.UTC, nil
	}
	if len(name) > 64 || strings.EqualFold(name, "local") {
		return nil, errors.New("tz is an IANA time zone name such as Europe/Paris")
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil, errors.New("tz is an IANA time zone name such as Europe/Paris")
	}
	return loc, nil
}

func parseDay(name, v string, loc *time.Location) (time.Time, error) {
	t, err := time.ParseInLocation(dayLayout, v, loc)
	if err != nil || t.Format(dayLayout) != v {
		return time.Time{}, fmt.Errorf("%s is a day as YYYY-MM-DD", name)
	}
	return t, nil
}

// ParseRange reads from, to and tz. It returns nil, nil when neither from nor to is given. One alone is open on the other side
// (from: that day on, to: up to the end of that day). Errors are words for the person who sent the request.
func ParseRange(q url.Values) (*Window, error) {
	from, to := q.Get("from"), q.Get("to")
	if from == "" && to == "" {
		if q.Get("tz") != "" {
			if _, err := loadZone(q.Get("tz")); err != nil {
				return nil, err
			}
		}
		return nil, nil
	}
	loc, err := loadZone(q.Get("tz"))
	if err != nil {
		return nil, err
	}
	w := &Window{Loc: loc}
	var first, last time.Time
	if from != "" {
		if first, err = parseDay("from", from, loc); err != nil {
			return nil, err
		}
		w.After = first.UTC()
	}
	if to != "" {
		if last, err = parseDay("to", to, loc); err != nil {
			return nil, err
		}
		w.Before = last.AddDate(0, 0, 1).UTC() // the start of the day after: the whole of the to day is in
	}
	if from != "" && to != "" {
		if last.Before(first) {
			return nil, errors.New("from is after to")
		}
		if last.Sub(first) > maxSpanDays*24*time.Hour {
			return nil, errors.New("the range is longer than a year")
		}
	}
	return w, nil
}

// ParseMonth reads calendar and tz. It returns nil, nil when calendar is not given.
func ParseMonth(q url.Values) (*Month, error) {
	name := q.Get("calendar")
	if name == "" {
		return nil, nil
	}
	loc, err := loadZone(q.Get("tz"))
	if err != nil {
		return nil, err
	}
	start, err := time.ParseInLocation("2006-01", name, loc)
	if err != nil || start.Format("2006-01") != name {
		return nil, errors.New("calendar is a month as YYYY-MM")
	}
	m := &Month{Name: name}
	m.Loc, m.After, m.Before = loc, start.UTC(), start.AddDate(0, 1, 0).UTC()
	return m, nil
}

// Parse reads what a list takes of the calendar: a month (calendar=) or a day range (from= and to=), never both: a month asks for every day's count.
func Parse(q url.Values) (*Month, *Window, error) {
	month, err := ParseMonth(q)
	if err != nil || month != nil {
		return month, nil, err
	}
	w, err := ParseRange(q)
	return nil, w, err
}

// HasAfter and HasBefore say which side of the window is set (a one-sided range leaves the other open).
func (w Window) HasAfter() bool  { return !w.After.IsZero() }
func (w Window) HasBefore() bool { return !w.Before.IsZero() }

// AfterStamp and BeforeStamp are the bounds as the stores' UTC time text (to the second), "" when open: a stored time t is in the window
// when t >= AfterStamp and t < BeforeStamp as text (a time that carries fractions or a Z only extends the seconds, so the text order is the time order).
func (w Window) AfterStamp() string {
	if !w.HasAfter() {
		return ""
	}
	return w.After.Format(stampLayout)
}
func (w Window) BeforeStamp() string {
	if !w.HasBefore() {
		return ""
	}
	return w.Before.Format(stampLayout)
}

// Contains is whether the instant t is in the window.
func (w Window) Contains(t time.Time) bool {
	return (!w.HasAfter() || !t.Before(w.After)) && (!w.HasBefore() || t.Before(w.Before))
}

// ParseStamp reads a stored time: RFC 3339 with or without fractions, or the plain "2006-01-02T15:04:05" (UTC) or "2006-01-02 15:04:05".
func ParseStamp(s string) (time.Time, bool) {
	for _, l := range []string{time.RFC3339Nano, stampLayout, "2006-01-02 15:04:05"} {
		if t, err := time.Parse(l, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// DayOf is the local day (YYYY-MM-DD) of the instant t in the month's zone.
func (m Month) DayOf(t time.Time) string { return t.In(m.Loc).Format(dayLayout) }

// CountDay adds one to the day of the stored time s in days, when s is in the month; a time that cannot be read is not counted.
func (m Month) CountDay(days map[string]int, s string) {
	if t, ok := ParseStamp(s); ok && m.Contains(t) {
		days[m.DayOf(t)]++
	}
}

type segment struct {
	until  time.Time // the first instant after the segment (zero: the last one)
	offset int       // seconds east of UTC
}

// segments splits the month where the zone's offset changes (a daylight-saving change), so one SQL expression can name each time's local day.
func (m Month) segments() []segment {
	var out []segment
	_, off := m.After.In(m.Loc).Zone()
	for t := m.After.Add(time.Hour); !t.After(m.Before); t = t.Add(time.Hour) {
		_, o := t.In(m.Loc).Zone()
		if o == off {
			continue
		}
		lo, hi := t.Add(-time.Hour), t // the change is in (lo, hi]: find the first second at the new offset
		for hi.Sub(lo) > time.Second {
			mid := lo.Add(hi.Sub(lo) / 2)
			if _, mo := mid.In(m.Loc).Zone(); mo == off {
				lo = mid
			} else {
				hi = mid
			}
		}
		out = append(out, segment{until: hi.UTC(), offset: off})
		off = o
	}
	return append(out, segment{offset: off})
}

// SQLDay is a SQLite expression, with its arguments, for the local day (YYYY-MM-DD) of the stored UTC time text in col: one GROUP BY of it
// counts a month's days in one read. The caller keeps rows to the month with the window's bounds (AfterStamp, BeforeStamp).
func (m Month) SQLDay(col string) (string, []any) {
	segs := m.segments()
	ts := "substr(" + col + ", 1, 19)"
	if len(segs) == 1 {
		return fmt.Sprintf("date(datetime(%s, ?))", ts), []any{modifier(segs[0].offset)}
	}
	var sb strings.Builder
	var args []any
	sb.WriteString("date(datetime(" + ts + ", CASE")
	for _, s := range segs[:len(segs)-1] {
		sb.WriteString(" WHEN " + ts + " < ? THEN ?")
		args = append(args, s.until.Format(stampLayout), modifier(s.offset))
	}
	sb.WriteString(" ELSE ? END))")
	args = append(args, modifier(segs[len(segs)-1].offset))
	return sb.String(), args
}

func modifier(offset int) string { return fmt.Sprintf("%+d seconds", offset) }
