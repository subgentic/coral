package resources

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/subgentic/coral/internal/fsreplace"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// QueueSettings is the queue's timing as configuration (task #29236, design-14170 area 4): what was constants in code. The zero value is not usable: start from DefaultQueueSettings, which is
// today's behaviour, so a Coral with no settings file behaves as it always did. A resource may override the lease (Resource.MaxLease) and the idle grace (Resource.IdleGrace).
type QueueSettings struct {
	DefaultLease time.Duration // the lease of a resource that sets none
	WaitStale    time.Duration // a waiting entry nobody has asked about for this long is taken for abandoned
	ClaimWindow  time.Duration // how long a slot granted to a waiting auto-claim waits for its agent to run something before it passes on
	IdleGrace    time.Duration // how long a held hand claim may have nothing running under it before the slot goes back
	MaxPerAgent  int           // entries one agent may have waiting per resource
	AgeStep      time.Duration // every AgeStep spent waiting is worth one point of priority; 0 turns aging off
	AgeCap       int           // aging adds at most this many points
}

// DefaultQueueSettings is the queue's behaviour before it was configurable.
func DefaultQueueSettings() QueueSettings {
	return QueueSettings{
		DefaultLease: resourcequeue.DefaultLease,
		WaitStale:    resourcequeue.WaitStale,
		ClaimWindow:  DefaultClaimWindow,
		IdleGrace:    DefaultIdleGrace,
		MaxPerAgent:  resourcequeue.DefaultMaxPerAgent,
		AgeStep:      resourcequeue.DefaultAgeStep,
		AgeCap:       resourcequeue.DefaultAgeCap,
	}
}

// DefaultClaimWindow is how long a slot granted to a waiting auto-claim waits for its agent to run something.
const DefaultClaimWindow = 2 * time.Minute

// ErrBadSettings is the error of a settings value out of its bounds; the message names the field.
var ErrBadSettings = errors.New("bad queue settings")

// Validate says whether every value is inside its bounds. The bounds only keep a typo from stopping the queue (a lease of 5 seconds, a window of a week); they are not policy.
func (s QueueSettings) Validate() error {
	bad := func(field, rule string) error { return fmt.Errorf("%w: %s %s", ErrBadSettings, field, rule) }
	within := func(d, lo, hi time.Duration) bool { return d >= lo && d <= hi }
	switch {
	case !within(s.DefaultLease, time.Minute, 24*time.Hour):
		return bad("default_lease", "must be between 1m and 24h")
	case !within(s.WaitStale, 10*time.Second, time.Hour):
		return bad("wait_stale", "must be between 10s and 1h")
	case !within(s.ClaimWindow, 10*time.Second, time.Hour):
		return bad("claim_window", "must be between 10s and 1h")
	case !within(s.IdleGrace, resourcequeue.MinIdleGrace, 24*time.Hour):
		return bad("idle_grace", "must be between 10s and 24h")
	case s.MaxPerAgent < 1 || s.MaxPerAgent > 20:
		return bad("entries_per_agent", "must be between 1 and 20")
	case s.AgeStep != 0 && !within(s.AgeStep, 10*time.Second, 24*time.Hour):
		return bad("aging_step", "must be 0 (no aging) or between 10s and 24h")
	case s.AgeCap < 1 || s.AgeCap > 1000:
		return bad("aging_cap", "must be between 1 and 1000")
	}
	return nil
}

// timing is the part the queue itself holds.
func (s QueueSettings) timing() resourcequeue.Timing {
	step := s.AgeStep
	if step == 0 {
		step = -1 // the queue's word for no aging
	}
	return resourcequeue.Timing{DefaultLease: s.DefaultLease, WaitStale: s.WaitStale, MaxPerAgent: s.MaxPerAgent, AgeStep: step, AgeCap: s.AgeCap}
}

// QueueSettingsPatch is a settings block as a person writes it: a field left out keeps the current value. Durations are text such as "30m". It is the shape of the settings file, of the API and of the
// settings block in a resources.yml (the yaml names are the same words).
type QueueSettingsPatch struct {
	DefaultLease *string `json:"default_lease,omitempty" yaml:"default_lease,omitempty"`
	WaitStale    *string `json:"wait_stale,omitempty" yaml:"wait_stale,omitempty"`
	ClaimWindow  *string `json:"claim_window,omitempty" yaml:"claim_window,omitempty"`
	IdleGrace    *string `json:"idle_grace,omitempty" yaml:"idle_grace,omitempty"`
	MaxPerAgent  *int    `json:"entries_per_agent,omitempty" yaml:"entries_per_agent,omitempty"`
	AgeStep      *string `json:"aging_step,omitempty" yaml:"aging_step,omitempty"` // "0" or "off": no aging
	AgeCap       *int    `json:"aging_cap,omitempty" yaml:"aging_cap,omitempty"`
}

// Apply is base with the patch's fields set, validated. A duration that does not parse is an error naming its field.
func (p QueueSettingsPatch) Apply(base QueueSettings) (QueueSettings, error) {
	out := base
	set := func(field string, text *string, to *time.Duration) error {
		if text == nil {
			return nil
		}
		if field == "aging_step" && (*text == "off" || *text == "0") {
			*to = 0
			return nil
		}
		d, err := time.ParseDuration(*text)
		if err != nil {
			return fmt.Errorf("%w: %s %q is not a length of time such as 30m", ErrBadSettings, field, *text)
		}
		*to = d
		return nil
	}
	for _, f := range []struct {
		name string
		text *string
		to   *time.Duration
	}{
		{"default_lease", p.DefaultLease, &out.DefaultLease},
		{"wait_stale", p.WaitStale, &out.WaitStale},
		{"claim_window", p.ClaimWindow, &out.ClaimWindow},
		{"idle_grace", p.IdleGrace, &out.IdleGrace},
		{"aging_step", p.AgeStep, &out.AgeStep},
	} {
		if err := set(f.name, f.text, f.to); err != nil {
			return base, err
		}
	}
	if p.MaxPerAgent != nil {
		out.MaxPerAgent = *p.MaxPerAgent
	}
	if p.AgeCap != nil {
		out.AgeCap = *p.AgeCap
	}
	if err := out.Validate(); err != nil {
		return base, err
	}
	return out, nil
}

// settingsView is QueueSettings as the API and the file show it: durations as text.
type settingsView struct {
	DefaultLease    string `json:"default_lease"`
	WaitStale       string `json:"wait_stale"`
	ClaimWindow     string `json:"claim_window"`
	IdleGrace       string `json:"idle_grace"`
	EntriesPerAgent int    `json:"entries_per_agent"`
	AgingStep       string `json:"aging_step"`
	AgingCap        int    `json:"aging_cap"`
}

// MarshalJSON shows the durations as text ("30m"), the way they are written.
func (s QueueSettings) MarshalJSON() ([]byte, error) {
	step := s.AgeStep.String()
	if s.AgeStep == 0 {
		step = "off"
	}
	return json.Marshal(settingsView{s.DefaultLease.String(), s.WaitStale.String(), s.ClaimWindow.String(), s.IdleGrace.String(), s.MaxPerAgent, step, s.AgeCap})
}

// maxSettingsFile bounds what is read from the settings file.
const maxSettingsFile = 16 << 10

// LoadQueueSettings reads the settings file: defaults with the file's fields set. No file is the defaults; a file that cannot be read or holds a bad value is an error (the caller decides what to do).
func LoadQueueSettings(path string) (QueueSettings, error) {
	def := DefaultQueueSettings()
	if path == "" {
		return def, nil
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return def, nil
	}
	if err != nil {
		return def, err
	}
	if len(b) > maxSettingsFile {
		return def, fmt.Errorf("%w: the file is too large", ErrBadSettings)
	}
	var p QueueSettingsPatch
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return def, fmt.Errorf("%w: %v", ErrBadSettings, err)
	}
	return p.Apply(def)
}

// saveQueueSettings writes the file whole and moves it into place, so a crash leaves the old file or the new one.
func saveQueueSettings(path string, s QueueSettings) error {
	if path == "" {
		return nil
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".queue-settings-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	if _, err := tmp.Write(append(b, '\n')); err != nil {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err := os.Chmod(name, 0o600); err != nil {
		os.Remove(name)
		return err
	}
	return fsreplace.Rename(name, path) // never a bare os.Rename over an existing file (TestNoBareRename)
}
