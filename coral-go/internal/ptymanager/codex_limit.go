package ptymanager

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Codex's usage-limit notice, from its screen (#9267). It says so only in its own text, and an agent that hit the limit after a nudge started
// a turn that never ends by a hook, so the health check showed it "working". Two wordings of the reset exist:
//
//	■ You've hit your usage limit. Upgrade to Pro (https://...) or try again at Nov 1st, 2026 10:07 PM.
//	■ You've hit your usage limit. Try again in 3 days 2 hours 5 minutes.
//
// The idle screen's "You have 1 usage limit reset available" is not one.

// codexLimitRe: the notice starts its line behind Codex's ■ bullet; a program's echo or a pasted line without it is not the notice.
var codexLimitRe = regexp.MustCompile(`(?i)^\s*\x{25A0}\s*you['’]ve hit your usage limit\b`)

// codexNewWorkRe: a line of Codex's own output that comes after a limit notice means the agent has run again since: its "Worked for 9s" summary, or a reply or a tool line behind a • or ▸ bullet.
// The notice's own wrapped lines carry no bullet, and its ■ is not one of these.
var codexNewWorkRe = regexp.MustCompile(`^\s*[\x{2022}\x{25B8}]\s*\S`)

// codexLimitLines is how much of the screen's bottom counts: the notice scrolls away once Codex works again.
const codexLimitLines = 10

var (
	codexAbsResetRe = regexp.MustCompile(`(?i)\btry again at\s+(?:([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?)?(\d{1,2}):(\d{2})\s*([ap])\.?m\b`)
	codexRelResetRe = regexp.MustCompile(`(?i)\btry again in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)`)
	codexRelPartRe  = regexp.MustCompile(`(?i)(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b`)
)

// CodexLimitOnScreen reports whether Codex's screen shows its usage-limit notice near the bottom, and how long until it resets (0 when the
// screen does not say, or says something that is not a time). A reset time with no date is today's, in now's zone; a date or time already behind now is a notice that is stale: the agent is not blocked.
func CodexLimitOnScreen(screen string, now time.Time) (resets time.Duration, ok bool) {
	lines := tailLines(screenText(screen), codexLimitLines)
	for i := len(lines) - 1; i >= 0; i-- {
		if codexNewWorkRe.MatchString(lines[i]) {
			return 0, false // Codex worked or answered after the notice (a "Worked for" line, a reply): what lies above is an old notice, and re-reading it would stop the nudges every 10 s (#28907)
		}
		if !codexLimitRe.MatchString(lines[i]) {
			continue
		}
		text := lines[i]
		for j := i + 1; j < len(lines) && j <= i+3; j++ { // the notice wraps at a narrow width
			if t := strings.TrimSpace(lines[j]); t != "" {
				text += " " + t
			}
		}
		resets, passed := codexResetIn(text, now)
		if passed {
			continue // the reset the notice names has come: the agent can work again, and an old notice must not stop the nudges that wake it
		}
		return resets, true
	}
	return 0, false
}

// codexResetIn is how long until the reset the notice names (0: it names none, or none that reads as a time), and passed when it names a
// date or time that is already behind now.
func codexResetIn(text string, now time.Time) (d time.Duration, passed bool) {
	if m := codexRelResetRe.FindStringSubmatch(text); m != nil {
		var d time.Duration
		for _, p := range codexRelPartRe.FindAllStringSubmatch(m[1], -1) {
			n, _ := strconv.Atoi(p[1])
			switch strings.ToLower(p[2])[0] {
			case 'd':
				d += time.Duration(n) * 24 * time.Hour
			case 'h':
				d += time.Duration(n) * time.Hour
			case 'm':
				d += time.Duration(n) * time.Minute
			case 's':
				d += time.Duration(n) * time.Second
			}
		}
		return d, false
	}
	m := codexAbsResetRe.FindStringSubmatch(text)
	if m == nil {
		return 0, false
	}
	hour, _ := strconv.Atoi(m[4])
	min, _ := strconv.Atoi(m[5])
	if hour < 1 || hour > 12 || min > 59 {
		return 0, false
	}
	hour %= 12
	if strings.EqualFold(m[6], "p") {
		hour += 12
	}
	at := time.Date(now.Year(), now.Month(), now.Day(), hour, min, 0, 0, now.Location()) // a time with no date: today
	if m[1] != "" {                                                                      // a dated reset
		month := parseMonth(m[1])
		day, _ := strconv.Atoi(m[2])
		if month == 0 || day < 1 || day > 31 {
			return 0, false
		}
		year := now.Year()
		if m[3] != "" {
			year, _ = strconv.Atoi(m[3])
		}
		at = time.Date(year, month, day, hour, min, 0, 0, now.Location())
	}
	if d := at.Sub(now); d > 0 {
		return d, false
	}
	return 0, true
}

func parseMonth(s string) time.Month {
	s = strings.ToLower(s)
	for m := time.January; m <= time.December; m++ {
		if strings.HasPrefix(strings.ToLower(m.String()), s[:min(len(s), 3)]) && len(s) >= 3 {
			return m
		}
	}
	return 0
}
