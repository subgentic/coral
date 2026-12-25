package resources

import (
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/fsreplace"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Policy is the part of the resource queue that was fixed in code and is configuration now (design-14170 Areas 8 and 9): which agent types the shell hook is enforced for, and when a machine is closed to new
// runs through a pool. The zero value is not used: DefaultPolicy is today's behaviour, and every field a stored file leaves out takes its default.
type Policy struct {
	// Enforce lists the agent types whose shell commands go through the hook (Area 8): "claude", "codex", "pi". A type that is not listed runs its commands as it always did, never held.
	Enforce []string  `json:"enforce"`
	Veto    VetoRules `json:"veto"`
}

// VetoRules say when a machine is too stalled to take a new run through a pool (Area 9). An unreachable machine is always closed. The numbers are the least free memory and disk a machine must have.
type VetoRules struct {
	MinMemMB  int `json:"min_mem_mb"`  // free memory every pool needs (default 1024)
	MinDiskGB int `json:"min_disk_gb"` // free disk every pool needs (default 2)
	MaxAskMB  int `json:"max_ask_mb"`  // the most one claim may ask for with --min-mem (default 65536)
	// PoolMinMemMB is the free memory a named pool needs when that is more than MinMemMB (a browser pool needs room for Chrome); none by default. A pool or a machine can carry its own floors as facts instead: min_mem_mb and min_disk_gb.
	PoolMinMemMB map[string]int `json:"pool_min_mem_mb"`
}

// The facts a resource may carry to give its own floors; a member's fact wins over the rules above.
const (
	FactMinMemMB  = resourcequeue.MinMemFact
	FactMinDiskGB = "min_disk_gb"
)

// KnownEnforceTypes are the agent types the hook has an adapter for (see docs: resource-queue.md, "The hook contract").
var KnownEnforceTypes = []string{at.Claude, at.Codex, at.Pi}

// DefaultPolicy is the queue's rules with nothing configured: no pool has a memory floor of its own. A pool that needs one says so itself, as a fact (min_mem_mb on the pool, resourcequeue.MinMemFact): Coral's
// browser pool's 4 GB (task #28362) is in the example resources.yml, not here (task #29271).
func DefaultPolicy() Policy {
	return Policy{
		Enforce: append([]string(nil), KnownEnforceTypes...),
		Veto:    VetoRules{MinMemMB: 1024, MinDiskGB: 2, MaxAskMB: 65536},
	}
}

const (
	maxPolicyMemMB   = 1 << 22 // 4 TB: a typo, not a machine
	maxPolicyDiskGB  = 1 << 20
	maxPolicyPools   = 100
	maxPolicyNameLen = 100
)

// Normalize fills what is unset with the default and refuses what is out of range or names an agent type nobody can enforce. A stored policy that fails it is an error, never "enforce nothing".
func (p Policy) Normalize() (Policy, error) {
	def := DefaultPolicy()
	if p.Enforce == nil {
		p.Enforce = def.Enforce
	}
	seen := map[string]bool{}
	var enforce []string
	for _, e := range p.Enforce {
		e = strings.ToLower(strings.TrimSpace(e))
		ok := false
		for _, k := range KnownEnforceTypes {
			ok = ok || k == e
		}
		if !ok {
			return p, fmt.Errorf("enforce: %q is not an agent type with a hook adapter (%s)", e, strings.Join(KnownEnforceTypes, ", "))
		}
		if !seen[e] {
			seen[e] = true
			enforce = append(enforce, e)
		}
	}
	sort.Strings(enforce)
	p.Enforce = enforce
	v := p.Veto
	if v.MinMemMB == 0 {
		v.MinMemMB = def.Veto.MinMemMB
	}
	if v.MinDiskGB == 0 {
		v.MinDiskGB = def.Veto.MinDiskGB
	}
	if v.MaxAskMB == 0 {
		v.MaxAskMB = def.Veto.MaxAskMB
	}
	if v.PoolMinMemMB == nil {
		v.PoolMinMemMB = def.Veto.PoolMinMemMB
	}
	if v.MinMemMB < 0 || v.MinMemMB > maxPolicyMemMB || v.MaxAskMB < 0 || v.MaxAskMB > maxPolicyMemMB {
		return p, fmt.Errorf("veto: memory is 1 to %d MB", maxPolicyMemMB)
	}
	if v.MinDiskGB < 0 || v.MinDiskGB > maxPolicyDiskGB {
		return p, fmt.Errorf("veto: disk is 0 to %d GB", maxPolicyDiskGB)
	}
	if len(v.PoolMinMemMB) > maxPolicyPools {
		return p, fmt.Errorf("veto: at most %d pools can have their own floor", maxPolicyPools)
	}
	pools := make(map[string]int, len(v.PoolMinMemMB))
	for name, mb := range v.PoolMinMemMB {
		if name == "" || len(name) > maxPolicyNameLen || mb < 0 || mb > maxPolicyMemMB {
			return p, fmt.Errorf("veto: pool %q: a name and 0 to %d MB", name, maxPolicyMemMB)
		}
		pools[name] = mb
	}
	v.PoolMinMemMB = pools
	p.Veto = v
	return p, nil
}

// Enforces says whether the shell hook holds a command of this agent type.
func (p Policy) Enforces(agentType string) bool {
	for _, e := range p.Enforce {
		if e == agentType {
			return true
		}
	}
	return false
}

func factInt(facts map[string]string, key string) (int, bool) {
	n, err := strconv.Atoi(strings.TrimSpace(facts[key]))
	return n, err == nil && n > 0
}

// MemFloor is the free memory (MB) a machine must have to take a claim through pool: the member's own min_mem_mb fact, else the pool's floor, else the rules' default; a claim's --min-mem raises it, and no
// floor is more than MaxAskMB.
func (v VetoRules) MemFloor(pool string, asked int, member map[string]string) int {
	floor := v.MinMemMB
	if f, ok := v.PoolMinMemMB[pool]; ok && f > floor {
		floor = f
	}
	if f, ok := factInt(member, FactMinMemMB); ok {
		floor = f
	}
	if asked > floor {
		floor = asked
	}
	if v.MaxAskMB > 0 && floor > v.MaxAskMB {
		floor = v.MaxAskMB
	}
	return floor
}

// DiskFloor is the free disk (GB) a machine must have: the member's min_disk_gb fact, else the rules'.
func (v VetoRules) DiskFloor(member map[string]string) int {
	if f, ok := factInt(member, FactMinDiskGB); ok {
		return f
	}
	return v.MinDiskGB
}

// PolicyStore holds the policy, in a file when it has a path, and hands the current one to whoever asks: a change is seen by the next claim.
type PolicyStore struct {
	mu   sync.RWMutex
	p    Policy
	path string
}

// OpenPolicy loads the policy file ("" keeps it in memory). A file that is not valid is an error: a policy that cannot be read must not become "enforce nothing".
func OpenPolicy(path string) (*PolicyStore, error) {
	s := &PolicyStore{p: mustNormalize(DefaultPolicy()), path: path}
	if path == "" {
		return s, nil
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var stored Policy
	if err := json.Unmarshal(b, &stored); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if s.p, err = stored.Normalize(); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return s, nil
}

func mustNormalize(p Policy) Policy {
	n, err := p.Normalize()
	if err != nil {
		panic(err)
	}
	return n
}

// Get is the policy now; a nil store is the default.
func (s *PolicyStore) Get() Policy {
	if s == nil {
		return mustNormalize(DefaultPolicy())
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.p
}

// Set validates, saves and applies p, and returns what was saved. Nothing changes when it is refused.
func (s *PolicyStore) Set(p Policy) (Policy, error) {
	n, err := p.Normalize()
	if err != nil {
		return n, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.path != "" {
		b, err := json.Marshal(n)
		if err != nil {
			return n, err
		}
		if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
			return n, err
		}
		tmp, err := os.CreateTemp(filepath.Dir(s.path), ".resource-policy-*")
		if err != nil {
			return n, err
		}
		name := tmp.Name()
		_, werr := tmp.Write(b)
		cerr := tmp.Close()
		if werr != nil || cerr != nil || os.Chmod(name, 0o600) != nil || fsreplace.Rename(name, s.path) != nil {
			os.Remove(name)
			return n, errors.Join(werr, cerr, errors.New("the policy file could not be written"))
		}
	}
	s.p = n
	return n, nil
}

// Veto is the queue's veto (Config.Veto): a member is closed to a pool's new runs when it is unreachable or below the floors of the policy now. It answers from the last sample and never blocks.
func (s *PolicyStore) Veto(stats *StatsBoard) func(member resourcequeue.Resource, claim resourcequeue.Entry) bool {
	return func(m resourcequeue.Resource, c resourcequeue.Entry) bool {
		v := s.Get().Veto
		return stats.ClosedUnder(m.Machine, m.Where, v.MemFloor(c.Resource, c.MinMemMB, m.Facts), v.DiskFloor(m.Facts))
	}
}
