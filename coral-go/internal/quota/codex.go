package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"
)

const (
	codexTailBytes   = 256 << 10 // the end of a rollout that is read: a token_count line is about a kilobyte
	codexMaxFiles    = 8         // the newest rollouts looked at
	codexRecentDays  = 3         // the newest day folders of ~/.codex/sessions looked in when no Coral Codex agent is live
	codexRecentFiles = 8         // and at most this many rollouts from each
)

// codexPlans is the allow-list of Codex plans that are a subscription. Anything else (free, an API key, an unknown word) is left out.
// "prolite" is the plan word a current Codex CLI writes for the Pro Lite subscription (seen in the rollouts of v2.1.58's day: the live agent's own file carried it, and with it left out Codex was hidden from Subscriptions).
var codexPlans = map[string]bool{"plus": true, "pro": true, "prolite": true, "team": true, "business": true, "enterprise": true}

// Codex reads the newest rate_limits from Codex rollouts: those of the Coral-launched sessions and the newest ones on disk (RecentCodexRollouts), which can include the person's own Codex use. The account's limits are the same for every
// Codex session, so that is what is wanted from them, and nothing else: the tail of each file only, the one field kept (the plan word, the used percent, the window and its reset), the line discarded and never logged or returned.
type Codex struct {
	// Paths lists the rollout files to look in: the Coral-launched Codex sessions' and the recent ones under CODEX_HOME. Their conversations are private: only the rate-limit numbers are read from them (Read keeps nothing else).
	Paths func(ctx context.Context) []string
}

func (Codex) Name() string         { return "codex" }
func (Codex) TTL() time.Duration   { return 60 * time.Second }
func (Codex) Floor() time.Duration { return FileFloor }

type codexLimit struct {
	UsedPercent   *float64 `json:"used_percent"`
	WindowMinutes int      `json:"window_minutes"`
	ResetsAt      int64    `json:"resets_at"`
}

type codexLine struct {
	Timestamp string `json:"timestamp"`
	Payload   struct {
		Type       string `json:"type"`
		RateLimits *struct {
			Primary   *codexLimit `json:"primary"`
			Secondary *codexLimit `json:"secondary"`
			PlanType  string      `json:"plan_type"`
		} `json:"rate_limits"`
	} `json:"payload"`
}

func (c Codex) Read(ctx context.Context, now time.Time) ([]Provider, error) {
	if c.Paths == nil {
		return nil, nil
	}
	paths := c.Paths(ctx)
	type fm struct {
		p string
		m time.Time
	}
	var files []fm
	for _, p := range paths {
		if st, err := os.Stat(p); err == nil && st.Mode().IsRegular() {
			files = append(files, fm{p, st.ModTime()})
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].m.After(files[j].m) })
	if len(files) > codexMaxFiles {
		files = files[:codexMaxFiles]
	}
	var best *codexLine
	var bestAt time.Time
	for _, f := range files {
		l, at := lastRateLimits(f.p)
		if l != nil && (best == nil || at.After(bestAt)) {
			best, bestAt = l, at
		}
	}
	if best == nil {
		return nil, nil
	}
	rl := best.Payload.RateLimits
	if !codexPlans[rl.PlanType] {
		return nil, nil // no subscription plan shown: hidden
	}
	var ws []Window
	for _, l := range []*codexLimit{rl.Primary, rl.Secondary} {
		if l == nil || l.UsedPercent == nil {
			continue
		}
		name := windowName(l.WindowMinutes)
		reset := time.Unix(l.ResetsAt, 0).UTC()
		if name == "" || !plausibleReset(reset, now) {
			continue
		}
		ws = append(ws, Window{Window: name, UsedFraction: clamp01(*l.UsedPercent / 100), ResetsAt: reset.Format(time.RFC3339)})
	}
	if len(ws) == 0 {
		return nil, nil
	}
	return []Provider{{Provider: "codex", Source: "rollout", AsOf: bestAt.UTC().Format(time.RFC3339), Windows: ws}}, nil
}

// lastRateLimits is the newest token_count line of a rollout that carries rate_limits, read from the tail of the file. Nothing else of any line is kept.
func lastRateLimits(path string) (*codexLine, time.Time) {
	f, err := os.Open(path)
	if err != nil {
		return nil, time.Time{}
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, time.Time{}
	}
	off := st.Size() - codexTailBytes
	if off < 0 {
		off = 0
	}
	buf := make([]byte, st.Size()-off)
	if _, err := f.ReadAt(buf, off); err != nil && err != io.EOF {
		return nil, time.Time{}
	}
	lines := bytes.Split(buf, []byte("\n"))
	for i := len(lines) - 1; i >= 0; i-- {
		if i == 0 && off > 0 {
			break // the first line of a tail may be cut
		}
		ln := lines[i]
		if !bytes.Contains(ln, []byte(`"rate_limits"`)) || !bytes.Contains(ln, []byte(`"token_count"`)) {
			continue
		}
		var l codexLine
		if json.Unmarshal(ln, &l) != nil || l.Payload.Type != "token_count" || l.Payload.RateLimits == nil {
			continue
		}
		at, err := time.Parse(time.RFC3339, l.Timestamp)
		if err != nil {
			at = st.ModTime()
		}
		return &l, at
	}
	return nil, time.Time{}
}

// CodexHome is where Codex keeps its data: CODEX_HOME, else ~/.codex.
func CodexHome() string {
	if h := os.Getenv("CODEX_HOME"); h != "" {
		return h
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".codex")
}

// RecentCodexRollouts lists the newest rollout files under codexHome/sessions (YYYY/MM/DD/rollout-*.jsonl): the newest codexRecentDays day folders, at most codexRecentFiles files from each, newest name first (a rollout's name starts
// with its start time). It is the bounded look for the rate_limits of a Codex that Coral did not launch, or whose agent is asleep: the account's limits are the same for every Codex session. It never follows a link, reads no file (Read does,
// from its tail only, and keeps one number set), and returns nothing when the folder is missing.
func RecentCodexRollouts(codexHome string) []string {
	if codexHome == "" {
		return nil
	}
	base := filepath.Join(codexHome, "sessions")
	var days []string
	for _, y := range subdirsNewestFirst(base, 4) {
		for _, m := range subdirsNewestFirst(y, 2) {
			for _, d := range subdirsNewestFirst(m, 2) {
				days = append(days, d)
				if len(days) >= codexRecentDays {
					return rolloutsIn(days)
				}
			}
		}
	}
	return rolloutsIn(days)
}

// subdirsNewestFirst is the real sub-folders of dir whose names are all digits of the given width (or 4 for a year), largest name first. A link is not a folder here.
func subdirsNewestFirst(dir string, width int) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		n := e.Name()
		if !e.IsDir() || len(n) != width {
			continue
		}
		digits := true
		for _, c := range n {
			if c < '0' || c > '9' {
				digits = false
			}
		}
		if digits {
			names = append(names, n)
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(names)))
	out := make([]string, 0, len(names))
	for _, n := range names {
		out = append(out, filepath.Join(dir, n))
	}
	return out
}

func rolloutsIn(days []string) []string {
	var out []string
	for _, d := range days {
		entries, err := os.ReadDir(d)
		if err != nil {
			continue
		}
		var names []string
		for _, e := range entries {
			n := e.Name()
			if e.Type().IsRegular() && len(n) > len("rollout-.jsonl") && n[:8] == "rollout-" && filepath.Ext(n) == ".jsonl" {
				names = append(names, n)
			}
		}
		sort.Sort(sort.Reverse(sort.StringSlice(names)))
		if len(names) > codexRecentFiles {
			names = names[:codexRecentFiles]
		}
		for _, n := range names {
			out = append(out, filepath.Join(d, n))
		}
	}
	return out
}
