package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"sort"
	"time"
)

const (
	codexTailBytes = 256 << 10 // the end of a rollout that is read: a token_count line is about a kilobyte
	codexMaxFiles  = 8         // the newest rollouts looked at
)

// codexPlans is the allow-list of Codex plans that are a subscription. Anything else (free, an API key, an unknown word) is left out.
var codexPlans = map[string]bool{"plus": true, "pro": true, "team": true, "business": true, "enterprise": true}

// Codex reads the newest rate_limits of Coral-launched Codex sessions' rollouts: the tail of each file only, the one field kept, the line discarded and never logged.
type Codex struct {
	// Paths lists the rollout files of the Coral-launched Codex sessions (never the person's own Codex use, whose rollouts hold private conversations).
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
