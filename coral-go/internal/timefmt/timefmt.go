// Package timefmt is the one way Coral writes and reads a stored time (#25671).
//
// A stored time is text: RFC 3339, UTC, always "Z", always six fractional digits
// ("2026-12-10T14:25:00.123456Z"). Every stamp has the same width, so comparing two of them as
// text orders them as times, which is what the SQL "since" and range filters do. Older rows were
// written in other shapes (whole seconds, a trimmed fraction, "+00:00", a space for the T); Parse
// reads all of them, and Normalize turns any of them into the one shape.
package timefmt

import (
	"strings"
	"time"
)

// Layout is the one stored shape.
const Layout = "2006-01-02T15:04:05.000000Z"

// Width is the length of every stamp in Layout.
const Width = len("2026-12-10T14:25:00.123456Z")

// layouts are the shapes older rows and other writers carry, most common first.
var layouts = []string{
	time.RFC3339Nano,                      // ...Z, ...+00:00, ...-07:00, with or without a fraction
	"2006-01-02T15:04:05.999999999",       // no zone: UTC
	"2006-01-02 15:04:05.999999999Z07:00", // a space for the T, with a zone
	"2006-01-02 15:04:05.999999999",       // SQLite's own form: UTC
	"2006-01-02T15:04",                    // minutes only
}

// BoundLayout is Layout without its "Z": the form for a query bound against a column that holds more than one shape (the old
// rows' "...:00Z", "...:00.5Z" or "...:00.000000+00:00", and the new "...:00.000000Z"). A shorter text sorts before a longer one
// it is a prefix of, so for the same instant "since >= bound" keeps every row at that instant and "created_at < until" drops
// every row at it, whichever shape the row has.
const BoundLayout = "2006-01-02T15:04:05.000000"

// Bound is t, in UTC, in BoundLayout.
func Bound(t time.Time) string { return t.UTC().Format(BoundLayout) }

// Now is the current time in the stored shape.
func Now() string { return Format(time.Now()) }

// Format is t, in UTC, in the stored shape. The zero time is "" (an unset column).
func Format(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(Layout)
}

// Parse reads a stamp in any shape Coral has ever stored. A stamp with no zone is UTC. ok is false
// for anything else, including the empty string.
func Parse(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, l := range layouts {
		if t, err := time.Parse(l, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

// Normalize is s in the stored shape: the same instant, rewritten. A stamp that does not parse is
// returned unchanged with ok false, so a caller never turns a value it does not understand into
// another one.
func Normalize(s string) (string, bool) {
	t, ok := Parse(s)
	if !ok {
		return s, false
	}
	return Format(t), true
}

// IsStored reports whether s is already in the stored shape.
func IsStored(s string) bool {
	if len(s) != Width {
		return false
	}
	_, err := time.Parse(Layout, s)
	return err == nil
}

// ParseErr is Parse for a caller that wants an error, as time.Parse gives one.
func ParseErr(s string) (time.Time, error) {
	if t, ok := Parse(s); ok {
		return t, nil
	}
	return time.Time{}, &time.ParseError{Layout: Layout, Value: s, Message: ": not a stored time in any shape Coral has written"}
}

// SQLNow is the current time, in the stored shape, as a SQL expression: for a comparison such as "parked_until > now" the
// two sides then have the same width. (strftime's %f is seconds with three decimals; the last three digits are zeros.)
const SQLNow = `(strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z')`
