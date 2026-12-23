// Package quota reads how much of a subscription's 5-hour and weekly allowance each agent provider has used (task #28569, goal #479). Only a provider that shows positive evidence of a
// subscription appears; an API-key, signed-out or unknown account is left out entirely, with no word for why. Nothing here reads a credential file, a keychain or a token; the sources
// are Coral's own captured files, the tail of Coral-launched Codex rollouts, and one fixed `agy usage --json` call. Pull only: nothing runs until a request asks.
package quota

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"
)

// Window is one allowance window of one provider.
type Window struct {
	Window       string  `json:"window"` // "5h" or "weekly"
	Group        *string `json:"group"`  // the model group the window is for (agy), else null
	UsedFraction float64 `json:"used_fraction"`
	ResetsAt     string  `json:"resets_at"` // RFC3339 UTC
}

// Provider is one provider's windows. It never carries an account id, email, token or raw plan string.
type Provider struct {
	Provider string   `json:"provider"` // "claude", "agy" or "codex"
	Source   string   `json:"source"`   // "session", "agy usage" or "rollout"
	AsOf     string   `json:"as_of"`    // when the numbers were taken
	Stale    bool     `json:"stale"`
	Windows  []Window `json:"windows"`
}

// Result is the body of GET /api/quota.
type Result struct {
	V           int        `json:"v"`
	RefreshedAt string     `json:"refreshed_at"`
	Stale       bool       `json:"stale"`
	Providers   []Provider `json:"providers"`
}

// ErrTransient marks a read that failed for a reason that says nothing about the account (a timeout): only then is the last good answer kept, marked stale. Any other error (a refused run, a signed-out
// CLI) drops it at once, so the numbers of a subscription the person has switched away from are never served.
var ErrTransient = errors.New("quota: transient")

// Source reads one provider. Read returns no providers when the account shows no subscription (it is left out), and an error when the read failed this time.
type Source interface {
	Name() string
	TTL() time.Duration
	Floor() time.Duration // the shortest time between two reads, a forced refresh included
	Read(ctx context.Context, now time.Time) ([]Provider, error)
}

const (
	// FileFloor is the shortest time between two reads of a provider that is read from a local file: just a double-click debounce, so a person who has switched subscription sees fresh numbers on Refresh.
	FileFloor = 3 * time.Second
	// SubprocessFloor is the same for the agy command, whose every run is a network call from the CLI.
	SubprocessFloor = 15 * time.Second
	// StaleFor is how long the last good answer is kept, marked stale, when a read fails.
	StaleFor = 30 * time.Minute
	// StaleAfter marks numbers older than this as stale.
	StaleAfter = 30 * time.Minute
)

type entry struct {
	mu      sync.Mutex // one read per provider at a time: a second caller waits and then sees the fresh answer
	ps      []Provider
	readAt  time.Time // when the last read ended, good or not
	goodAt  time.Time
	hasGood bool
}

// Service caches each provider's answer.
type Service struct {
	sources []Source
	now     func() time.Time
	ents    []*entry
}

// New makes a service over the sources.
func New(sources ...Source) *Service {
	s := &Service{sources: sources, now: time.Now}
	for range sources {
		s.ents = append(s.ents, &entry{})
	}
	return s
}

// SetClock replaces the clock, for tests.
func (s *Service) SetClock(f func() time.Time) { s.now = f }

// Get returns the providers' windows. force asks for a read now, but never within the source's floor of the last read.
func (s *Service) Get(ctx context.Context, force bool) Result {
	now := s.now()
	res := Result{V: 1, RefreshedAt: now.UTC().Format(time.RFC3339), Providers: []Provider{}}
	for i, src := range s.sources {
		for _, p := range s.providers(ctx, i, src, force) {
			cp := p
			cp.Windows = liveWindows(p.Windows, now)
			if len(cp.Windows) == 0 {
				continue // a window that has reset shows no percentage (the old number is not the new window's)
			}
			if asOf, err := time.Parse(time.RFC3339, cp.AsOf); err != nil || now.Sub(asOf) > StaleAfter {
				cp.Stale = true
			}
			if cp.Stale {
				res.Stale = true
			}
			res.Providers = append(res.Providers, cp)
		}
	}
	return res
}

func (s *Service) providers(ctx context.Context, i int, src Source, force bool) []Provider {
	e := s.ents[i]
	e.mu.Lock()
	defer e.mu.Unlock()
	now := s.now()
	age := now.Sub(e.readAt)
	fresh := !e.readAt.IsZero() && age < src.TTL()
	if !e.readAt.IsZero() && (fresh && !force || age < src.Floor()) {
		return e.ps
	}
	ps, err := src.Read(ctx, now)
	e.readAt = now
	switch {
	case err != nil:
		slog.Debug("quota: a source could not be read", "provider", src.Name()) // a fixed word: never the error, which could hold a path or the CLI's output
		if errors.Is(err, ErrTransient) && e.hasGood && now.Sub(e.goodAt) <= StaleFor {
			stale := make([]Provider, len(e.ps))
			for k, p := range e.ps {
				p.Stale = true
				stale[k] = p
			}
			e.ps = stale
		} else {
			e.ps, e.hasGood = nil, false // an account that cannot be read now may be another one: nothing of the old one is kept
		}
	case len(ps) == 0:
		e.ps, e.hasGood = nil, false // no subscription shown: nothing stale is kept for it
	default:
		e.ps, e.hasGood, e.goodAt = ps, true, now
	}
	return e.ps
}

// liveWindows drops a window whose reset time has passed: its percentage belongs to the window before.
func liveWindows(ws []Window, now time.Time) []Window {
	var out []Window
	for _, w := range ws {
		if w.ResetsAt == "" && w.UsedFraction == 0 {
			out = append(out, w) // a whole window that names no reset time (agy): nothing used, nothing to expire
			continue
		}
		t, err := time.Parse(time.RFC3339, w.ResetsAt)
		if err != nil || !t.After(now) {
			continue
		}
		out = append(out, w)
	}
	return out
}

func clamp01(f float64) float64 {
	if f != f || f < 0 { // NaN, negative
		return 0
	}
	if f > 1 {
		return 1
	}
	return f
}

// windowName maps a window's length in minutes to its name: 300 is the 5-hour window, 10080 the weekly one. Anything else is not shown.
func windowName(minutes int) string {
	switch minutes {
	case 300:
		return "5h"
	case 10080:
		return "weekly"
	}
	return ""
}

// plausibleReset is a reset time that is between now and 31 days away (a bounded epoch, never a wild number from an untrusted file).
func plausibleReset(t, now time.Time) bool {
	return t.After(now) && t.Before(now.Add(31*24*time.Hour))
}
