package resources

import (
	"fmt"
	"sort"
	"strings"
	"sync"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// HostConfirmPolls is how many fresh reads in a row it takes to believe a machine changed (task #28374): one failed ssh is a blip, three is a machine that is down.
const HostConfirmPolls = 3

// HostSample is one read of one machine, with the resources defined on it (task #28374). Drained is true when any of them is drained.
type HostSample struct {
	Key       string // where:machine, the stats key
	Machine   string
	Resources []string
	Drained   bool
	Stats     Stats
}

// HostSamples reads each machine the queue knows once: pools are left out (their members are read), and so is a resource with no Where (no way to read it). get is StatsBoard.Get.
func HostSamples(all []resourcequeue.Status, get func(machine, where string) *Stats) []HostSample {
	byKey := map[string]*HostSample{}
	var keys []string
	for _, st := range all {
		r := st.Resource
		if len(r.Members) > 0 || r.Where == "" {
			continue
		}
		key := r.Where + ":" + r.SSHHost()
		s, ok := byKey[key]
		if !ok {
			s = &HostSample{Key: key, Machine: r.Machine}
			if s.Machine == "" {
				s.Machine = r.Key
			}
			if got := get(r.SSHHost(), r.Where); got != nil {
				s.Stats = *got
			}
			byKey[key] = s
			keys = append(keys, key)
		}
		s.Resources = append(s.Resources, r.Key)
		s.Drained = s.Drained || r.Drained
	}
	sort.Strings(keys)
	out := make([]HostSample, 0, len(keys))
	for _, k := range keys {
		out = append(out, *byKey[k])
	}
	return out
}

// HostHealth remembers, per machine, the state it was last confirmed in and the run of fresh reads that disagree with it. It says something only when a change is confirmed, once per change, and it
// never changes a resource: a drained machine that is back is reported for the Orchestrator to undrain, never undrained here.
type HostHealth struct {
	mu    sync.Mutex
	hosts map[string]*hostState
}

type hostState struct {
	confirmed  string // "up", "down" or "" (not yet known)
	pending    string
	streak     int
	lastSample string // the SampledAtUTC last counted: a cached read seen again is not a new poll
}

// hostUpDown maps a read to up, down or "" (says nothing: still checking, no way to read it).
func hostUpDown(state string) string {
	switch state {
	case "ok", NoStats:
		return "up"
	case "unreachable":
		return "down"
	}
	return ""
}

// Observe counts one read and answers the notice to post, or "" for none.
func (h *HostHealth) Observe(s HostSample) string {
	now := hostUpDown(s.Stats.State)
	if now == "" {
		return ""
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.hosts == nil {
		h.hosts = map[string]*hostState{}
	}
	st := h.hosts[s.Key]
	if st == nil {
		st = &hostState{}
		h.hosts[s.Key] = st
	}
	if s.Stats.SampledAtUTC != "" {
		if s.Stats.SampledAtUTC == st.lastSample {
			return ""
		}
		st.lastSample = s.Stats.SampledAtUTC
	}
	if now == st.confirmed {
		st.pending, st.streak = "", 0
		return ""
	}
	if now == st.pending {
		st.streak++
	} else {
		st.pending, st.streak = now, 1
	}
	if st.streak < HostConfirmPolls {
		return ""
	}
	was := st.confirmed
	st.confirmed, st.pending, st.streak = now, "", 0
	switch {
	case now == "down":
		return fmt.Sprintf("machine %s (%s) has been unreachable for %d checks in a row (ssh failed or timed out): runs sent there will fail or wait. Drain it if it stays down.",
			s.Machine, strings.Join(s.Resources, ", "), HostConfirmPolls)
	case was == "down" && s.Drained:
		return fmt.Sprintf("drained machine %s (%s) is reachable again, up for %d checks in a row: %s. Coral leaves it drained; undrain it if it should take runs again.",
			s.Machine, strings.Join(s.Resources, ", "), HostConfirmPolls, s.Stats.Words())
	}
	return ""
}
