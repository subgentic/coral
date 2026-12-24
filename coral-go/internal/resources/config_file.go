package resources

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"

	"gopkg.in/yaml.v3"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// A declarative resources file (task #29236, design-14170 area 10): a repository carries its own machines, and Coral imports the file into the resource configuration. The command line and the API write the
// same shape (resourcequeue.Resource); the file is one more way to make them, and nothing changes while there is none. Only the fields every resource already has are read; a key this version does not know
// is an error, never skipped (a file written for a newer Coral must not half apply). Shell the Operator alone may set (a box's prelude, its cleanup, the runner fact) is not read from a file.
//
//	resources:
//	  - name: build-box
//	    slots: 2
//	    machine: "Build server"
//	    where: remote
//	    match: ["cargo test", "pytest -m slow"]
//	    lease: 30m
//	    idle_grace: 5m
//	    description: "Linux, 16 cores. Claim it, then run tests over ssh buildbox."
//	settings:
//	  queue:
//	    default_lease: 45m
//	    entries_per_agent: 5
type ConfigFile struct {
	Resources []ConfigResource `yaml:"resources"`
	Settings  ConfigSettings   `yaml:"settings"`
}

// ConfigSettings is the file's settings block.
type ConfigSettings struct {
	Queue *QueueSettingsPatch `yaml:"queue"`
}

// ConfigResource is one resource of the file.
type ConfigResource struct {
	Name        string            `yaml:"name"`
	Slots       int               `yaml:"slots"`
	Members     []string          `yaml:"members"` // a pool: the resources whose slots it hands out
	Machine     string            `yaml:"machine"`
	Where       string            `yaml:"where"` // here or remote
	Lease       string            `yaml:"lease"`
	IdleGrace   string            `yaml:"idle_grace"`
	Allowed     []string          `yaml:"allowed"`
	Match       []string          `yaml:"match"`
	Description string            `yaml:"description"`
	HowTo       string            `yaml:"how_to"` // the same as description
	Facts       map[string]string `yaml:"facts"`
	Weight      int               `yaml:"weight"`
	Needs       []string          `yaml:"needs"`
	OverflowFor []string          `yaml:"overflow_for"`
}

// MaxConfigFile bounds a file: a few hundred resources at most.
const MaxConfigFile = 256 << 10

// MaxConfigResources bounds how many resources one file defines.
const MaxConfigResources = 200

var configNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// ErrBadConfigFile is the error of a file that cannot be imported; its message names the resource and the field.
var ErrBadConfigFile = errors.New("bad resources file")

func badFile(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrBadConfigFile, fmt.Sprintf(format, a...))
}

// ParseConfigFile reads a resources file. It checks the file on its own (names, shapes, durations); whether each resource is accepted by the queue is checked by Manager.PlanImport.
func ParseConfigFile(data []byte) (*ConfigFile, error) {
	if len(data) > MaxConfigFile {
		return nil, badFile("the file is larger than %d KB", MaxConfigFile>>10)
	}
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	var cf ConfigFile
	if err := dec.Decode(&cf); err != nil && !errors.Is(err, io.EOF) {
		return nil, badFile("%s", strings.TrimPrefix(err.Error(), "yaml: "))
	}
	var extra ConfigFile
	if err := dec.Decode(&extra); err == nil {
		return nil, badFile("one document only: the file has a second one")
	}
	if len(cf.Resources) > MaxConfigResources {
		return nil, badFile("at most %d resources in one file", MaxConfigResources)
	}
	seen := map[string]bool{}
	for i := range cf.Resources {
		r := &cf.Resources[i]
		if !configNameRe.MatchString(r.Name) {
			return nil, badFile("resource %d: name %q must be letters, digits, dot, dash and underscore, up to 64", i+1, r.Name)
		}
		if seen[r.Name] {
			return nil, badFile("resource %q is defined twice", r.Name)
		}
		seen[r.Name] = true
		if r.Description != "" && r.HowTo != "" && r.Description != r.HowTo {
			return nil, badFile("resource %q: description and how_to are the same field; give one", r.Name)
		}
		if r.Description == "" {
			r.Description = r.HowTo
		}
		if _, err := r.build(); err != nil {
			return nil, err
		}
	}
	if cf.Settings.Queue != nil {
		if _, err := cf.Settings.Queue.Apply(DefaultQueueSettings()); err != nil {
			return nil, badFile("settings.queue: %s", strings.TrimPrefix(err.Error(), ErrBadSettings.Error()+": "))
		}
	}
	return &cf, nil
}

// build is the resource as the queue takes it. A field left out is left out: a redefine keeps what it is not given, as `resource define` does.
func (r ConfigResource) build() (resourcequeue.Resource, error) {
	out := resourcequeue.Resource{
		Key: r.Name, Slots: r.Slots, Members: r.Members, Machine: r.Machine, Where: r.Where, Allowed: r.Allowed, Match: r.Match,
		Description: strings.TrimSpace(r.Description), Facts: r.Facts, Weight: r.Weight, Needs: r.Needs, OverflowFor: r.OverflowFor,
	}
	if _, set := r.Facts[resourcequeue.RunnerFact]; set {
		return out, badFile("resource %q: facts.%s says a box may be sent runs by Coral by itself: only the Operator sets it (resource define --facts), never a file", r.Name, resourcequeue.RunnerFact)
	}
	for _, f := range []struct {
		field, text string
		to          *time.Duration
		lo, hi      time.Duration
	}{
		{"lease", r.Lease, &out.MaxLease, time.Minute, 24 * time.Hour},
		{"idle_grace", r.IdleGrace, &out.IdleGrace, resourcequeue.MinIdleGrace, 24 * time.Hour},
	} {
		if f.text == "" {
			continue
		}
		d, err := time.ParseDuration(f.text)
		if err != nil {
			return out, badFile("resource %q: %s %q is not a length of time such as 30m", r.Name, f.field, f.text)
		}
		if d < f.lo || d > f.hi {
			return out, badFile("resource %q: %s must be between %s and %s", r.Name, f.field, f.lo, f.hi)
		}
		*f.to = d
	}
	// Free text is printed to people and into agents' terminals: refused, not trimmed, when it holds a control character or is too long (the API trims; a file is read once and should say what it means).
	text := func(field, v string, maxRunes, maxLines int) error {
		for _, c := range v {
			if (unicode.IsControl(c) && c != '\n') || c == '\u2028' || c == '\u2029' {
				return badFile("resource %q: %s holds a control character", r.Name, field)
			}
		}
		if len([]rune(v)) > maxRunes || strings.Count(strings.TrimSpace(v), "\n")+1 > maxLines {
			return badFile("resource %q: %s is longer than %d characters or %d lines", r.Name, field, maxRunes, maxLines)
		}
		return nil
	}
	if err := text("description", out.Description, 600, 6); err != nil {
		return out, err
	}
	if err := text("machine", out.Machine, 128, 1); err != nil {
		return out, err
	}
	for _, a := range r.Allowed {
		if err := text("allowed", a, 128, 1); err != nil {
			return out, err
		}
	}
	for _, m := range append(append([]string(nil), r.Members...), r.OverflowFor...) {
		if !configNameRe.MatchString(m) {
			return out, badFile("resource %q: %q is not a resource name", r.Name, m)
		}
	}
	if len(r.Members) == 0 && (r.Slots < 1 || r.Slots > 100) {
		return out, badFile("resource %q: slots must be 1 to 100 (a pool names members and has none)", r.Name)
	}
	if len(r.Members) > 0 && r.Slots != 0 {
		return out, badFile("resource %q: a pool has members and no slots of its own", r.Name)
	}
	if len(r.Members) > resourcequeue.MaxMembers {
		return out, badFile("resource %q: a pool has at most %d members", r.Name, resourcequeue.MaxMembers)
	}
	if len(r.Allowed) > 100 {
		return out, badFile("resource %q: at most 100 allowed agents", r.Name)
	}
	return out, nil
}

// ImportItem says what an import did, or would do, to one resource.
type ImportItem struct {
	Name   string `json:"name"`
	Action string `json:"action"` // "created" or "updated"
}

// ImportResult is what an import did, or with a dry run would do.
type ImportResult struct {
	DryRun          bool          `json:"dry_run"`
	Resources       []ImportItem  `json:"resources"`
	SettingsChanged bool          `json:"settings_changed"`
	Settings        QueueSettings `json:"settings"`
}

// order puts the resources that name no members first, so a pool defined in the same file finds them.
func (cf *ConfigFile) order() []ConfigResource {
	out := append([]ConfigResource(nil), cf.Resources...)
	sort.SliceStable(out, func(i, j int) bool { return len(out[i].Members) == 0 && len(out[j].Members) > 0 })
	return out
}

// Import checks the file against the queue as it is now and, unless dryRun, applies it: every resource defined as `resource define` would, the settings block merged onto the current settings. All or
// nothing as far as can be checked first: the whole file is tried on a scratch copy of the queue, and nothing is applied if any resource or setting is refused. A new resource needs a description.
func (m *Manager) Import(cf *ConfigFile, dryRun bool) (ImportResult, error) {
	res := ImportResult{DryRun: dryRun}
	cur := m.Queue().Snapshot()
	existing := map[string]bool{}
	old := map[string]resourcequeue.Resource{}
	for _, r := range cur.Resources {
		existing[r.Key] = true
		old[r.Key] = r
	}
	// 1. the settings
	next := m.Settings()
	if cf.Settings.Queue != nil {
		n, err := cf.Settings.Queue.Apply(next)
		if err != nil {
			return res, badFile("settings.queue: %s", strings.TrimPrefix(err.Error(), ErrBadSettings.Error()+": "))
		}
		res.SettingsChanged = n != next
		next = n
	}
	res.Settings = next
	// 2. the resources, on a scratch queue that holds the same definitions
	scratch, err := resourcequeue.New(resourcequeue.Config{})
	if err != nil {
		return res, err
	}
	seed := append([]resourcequeue.Resource(nil), cur.Resources...)
	sort.SliceStable(seed, func(i, j int) bool { return len(seed[i].Members) == 0 && len(seed[j].Members) > 0 })
	for _, r := range seed {
		r.Dirty = nil
		_ = scratch.Define(r) // a definition the scratch refuses (a stale handout) is left out: the file is judged on what it names
	}
	built := make([]resourcequeue.Resource, 0, len(cf.Resources))
	for _, cr := range cf.order() {
		r, err := cr.build()
		if err != nil {
			return res, err
		}
		if o, ok := old[r.Key]; ok { // what a file cannot say stays as the Operator left it: a drained box stays drained, and a file's facts do not drop the runner fact (as `resource define` keeps both)
			r.Drained = o.Drained
			if rv, has := o.Facts[resourcequeue.RunnerFact]; has && len(r.Facts) > 0 {
				facts := make(map[string]string, len(r.Facts)+1)
				for k, v := range r.Facts {
					facts[k] = v
				}
				facts[resourcequeue.RunnerFact] = rv
				r.Facts = facts
			}
		}
		if !existing[r.Key] && r.Description == "" {
			return res, badFile("resource %q is new and needs a description: what it runs, how to reach it and its rules (description or how_to)", r.Key)
		}
		if err := scratch.Define(r); err != nil {
			return res, badFile("resource %q: %s", r.Key, err)
		}
		action := "created"
		if existing[r.Key] {
			action = "updated"
		}
		res.Resources = append(res.Resources, ImportItem{Name: r.Key, Action: action})
		built = append(built, r)
	}
	if dryRun {
		return res, nil
	}
	// 3. apply
	if res.SettingsChanged {
		if err := m.SetSettings(next); err != nil {
			return res, err
		}
	}
	for i, r := range built {
		if err := m.Queue().Define(r); err != nil {
			return res, fmt.Errorf("%w: resource %q was refused after %d were applied: %v", ErrBadConfigFile, r.Key, i, err)
		}
	}
	return res, nil
}
