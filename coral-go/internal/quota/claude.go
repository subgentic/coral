package quota

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/subgentic/coral/internal/fsreplace"
)

const (
	claudeFile    = "claude_rate_limits.json"
	captureMaxIn  = 1 << 20 // the most standard input the capture reads
	claudeFileMax = 4 << 10 // the most the capture file may hold when read back
)

type claudeLimit struct {
	UsedPercentage *float64 `json:"used_percentage"`
	ResetsAt       int64    `json:"resets_at"`
}

// claudeCapture is the whole of what the capture keeps: four numbers and the time it was taken. Never the standard input (it carries the folder, the transcript path, the cost and the model).
type claudeCapture struct {
	AsOf     string       `json:"as_of"`
	FiveHour *claudeLimit `json:"five_hour,omitempty"`
	SevenDay *claudeLimit `json:"seven_day,omitempty"`
}

func validLimit(l *claudeLimit, now time.Time) *claudeLimit {
	if l == nil || l.UsedPercentage == nil {
		return nil
	}
	p := *l.UsedPercentage
	if p != p || p < 0 || p > 100 || !plausibleReset(time.Unix(l.ResetsAt, 0), now) {
		return nil
	}
	return &claudeLimit{UsedPercentage: &p, ResetsAt: l.ResetsAt}
}

// CaptureClaude is what Coral's statusLine command does with Claude Code's status JSON on standard input: it keeps only the rate_limits numbers (Claude Code fills them for a Pro or Max
// subscription only, so their presence is the evidence of a subscription), validated, and writes them atomically to a 0600 file in dir. A payload with no valid window changes nothing. It prints nothing.
func CaptureClaude(in io.Reader, dir string, now time.Time) error {
	data, err := io.ReadAll(io.LimitReader(in, captureMaxIn+1))
	if err != nil || len(data) > captureMaxIn {
		return errors.New("quota: the status input is unreadable or too large")
	}
	var v struct {
		RateLimits *struct {
			FiveHour *claudeLimit `json:"five_hour"`
			SevenDay *claudeLimit `json:"seven_day"`
		} `json:"rate_limits"`
	}
	if json.Unmarshal(data, &v) != nil || v.RateLimits == nil {
		return nil
	}
	c := claudeCapture{AsOf: now.UTC().Format(time.RFC3339), FiveHour: validLimit(v.RateLimits.FiveHour, now), SevenDay: validLimit(v.RateLimits.SevenDay, now)}
	if c.FiveHour == nil && c.SevenDay == nil {
		return nil
	}
	out, err := json.Marshal(c)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, claudeFile+".*.tmp") // 0600
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err := tmp.Write(out); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err := fsreplace.Rename(name, filepath.Join(dir, claudeFile)); err != nil {
		os.Remove(name)
		return err
	}
	return nil
}

// Claude reads the capture file. The file is untrusted input: it is read with a size cap, decoded strictly and every number checked again.
type Claude struct {
	Dir string // the folder the capture writes to (<data dir>/quota)
}

func (Claude) Name() string         { return "claude" }
func (Claude) TTL() time.Duration   { return 60 * time.Second }
func (Claude) Floor() time.Duration { return FileFloor }

func (c Claude) Read(_ context.Context, now time.Time) ([]Provider, error) {
	f, err := os.Open(filepath.Join(c.Dir, claudeFile))
	if err != nil {
		return nil, nil // no capture yet: nothing is shown
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, claudeFileMax+1))
	if err != nil || len(data) > claudeFileMax {
		return nil, nil
	}
	var v claudeCapture
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if dec.Decode(&v) != nil {
		return nil, nil
	}
	asOf, err := time.Parse(time.RFC3339, v.AsOf)
	if err != nil || asOf.After(now.Add(5*time.Minute)) {
		return nil, nil
	}
	var ws []Window
	for _, w := range []struct {
		name string
		l    *claudeLimit
	}{{"5h", validLimit(v.FiveHour, asOf)}, {"weekly", validLimit(v.SevenDay, asOf)}} {
		if w.l == nil {
			continue
		}
		reset := time.Unix(w.l.ResetsAt, 0).UTC()
		ws = append(ws, Window{Window: w.name, UsedFraction: clamp01(*w.l.UsedPercentage / 100), ResetsAt: reset.Format(time.RFC3339)})
	}
	if len(ws) == 0 {
		return nil, nil
	}
	return []Provider{{Provider: "claude", Source: "session", AsOf: asOf.UTC().Format(time.RFC3339), Windows: ws}}, nil
}
