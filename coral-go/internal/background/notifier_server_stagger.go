package background

import (
	"context"
	"encoding/json"
	"io"
	"math/rand/v2"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/safego"
)

// ServerNudgeGap is the least time between two board nudges to agents that share one local model server (task #26728): the Windows team's board notifier nudged 3 Pi agents on one llama-server within 3 s,
// their full-context turns reached it together and all failed. A nudge to the next agent on that server waits this long plus up to ServerNudgeJitter, as start_stagger.go spaces starts. Agents on a paid or
// cloud provider, and agents on another server, are not delayed. Variables so a test need not wait.
var (
	ServerNudgeGap    = 5 * time.Second
	ServerNudgeJitter = 2 * time.Second
)

// SetModelServerFn gives the notifier the way to tell which local model server an agent's turns go to: a key (its base URL) for an agent on a local server, "" for any other. nil (tests, and before the server
// sets it) staggers nothing. Set before Run.
func (n *BoardNotifier) SetModelServerFn(fn func(AgentInfo) string) { n.modelServerFn = fn }

// serverStagger is the notifier's per-server nudge spacing: when each local server's next nudge may go, and the agents whose nudge is waiting for its slot (a later pass does not nudge them again).
type serverStagger struct {
	mu      sync.Mutex
	next    map[string]time.Time // server key -> the earliest time its next nudge may be typed
	waiting map[string]bool      // session name -> a nudge is waiting for its slot
	wg      sync.WaitGroup       // the waiting nudges (a test waits for them)
}

// modelServer is the local model server a's turns go to, or "" (none known, or not local).
func (n *BoardNotifier) modelServer(a AgentInfo) string {
	if n.modelServerFn == nil {
		return ""
	}
	return n.modelServerFn(a)
}

// nudgeWaiting says whether sessName's nudge is waiting for its server's slot: the pass leaves it alone.
func (n *BoardNotifier) nudgeWaiting(sessName string) bool {
	n.stagger.mu.Lock()
	defer n.stagger.mu.Unlock()
	return n.stagger.waiting[sessName]
}

// reserveServerSlot takes server's next nudge slot and returns how long from now the nudge must wait for it (zero: at once). The slot after it is ServerNudgeGap plus a random part of ServerNudgeJitter later.
func (n *BoardNotifier) reserveServerSlot(server string) time.Duration {
	n.stagger.mu.Lock()
	defer n.stagger.mu.Unlock()
	now := n.now()
	slot := now
	if next, ok := n.stagger.next[server]; ok && next.After(now) {
		slot = next
	}
	if n.stagger.next == nil {
		n.stagger.next = map[string]time.Time{}
	}
	gap := ServerNudgeGap
	if ServerNudgeJitter > 0 {
		gap += rand.N(ServerNudgeJitter + 1)
	}
	n.stagger.next[server] = slot.Add(gap)
	return slot.Sub(now)
}

// sendStaggered types a nudge through send: at once when its server's slot is now (or a has no local server), else from a goroutine once the slot is reached, so the pass and the agents on other servers are
// not held up meanwhile. A context that ends first drops it: the next pass nudges what is still unread.
func (n *BoardNotifier) sendStaggered(ctx context.Context, a AgentInfo, sessName string, send func()) {
	server := n.modelServer(a)
	if server == "" {
		send()
		return
	}
	wait := n.reserveServerSlot(server)
	if wait <= 0 {
		send()
		return
	}
	n.stagger.mu.Lock()
	if n.stagger.waiting == nil {
		n.stagger.waiting = map[string]bool{}
	}
	n.stagger.waiting[sessName] = true
	n.stagger.wg.Add(1)
	n.stagger.mu.Unlock()
	n.logger.Debug("nudge waits for its model server's slot", "session", sessName, "wait", wait)
	go func() {
		defer safego.Recover("notifier stagger") // a panic in send() must not end the server; the deferred cleanup below still runs first (task #26865)
		defer func() {
			n.stagger.mu.Lock()
			delete(n.stagger.waiting, sessName)
			n.stagger.mu.Unlock()
			n.stagger.wg.Done()
		}()
		if n.serverWait(ctx, wait) == nil {
			send()
		}
	}()
}

// serverWait waits d for a staggered nudge (a test's stand-in moves its clock instead).
func (n *BoardNotifier) serverWait(ctx context.Context, d time.Duration) error {
	if n.serverWaitFn != nil {
		return n.serverWaitFn(ctx, d)
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// PiLocalModelServer is the model server key for a Pi agent whose provider is a local server: the base URL (scheme://host:port) of the defaultProvider in Pi's settings, as Pi's models.json names it
// (PI_CODING_AGENT_DIR, else ~/.pi/agent), when its host is this computer or one on the local network (loopback, a private or link-local address, a name with no dot, or a .local name). "" for every other
// agent type, a cloud provider, or settings that cannot be read. Coral starts Pi with no --provider, so every Pi agent of this Coral starts on that provider.
func PiLocalModelServer(a AgentInfo) string {
	if a.AgentType != at.Pi {
		return ""
	}
	dir := os.Getenv("PI_CODING_AGENT_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		dir = filepath.Join(home, ".pi", "agent")
	}
	return piLocalServerIn(dir)
}

// piLocalServerIn is PiLocalModelServer for Pi's folder dir.
func piLocalServerIn(dir string) string {
	var settings struct {
		DefaultProvider string `json:"defaultProvider"`
	}
	if !readSmallJSON(filepath.Join(dir, "settings.json"), &settings) || settings.DefaultProvider == "" {
		return ""
	}
	var models struct {
		Providers map[string]struct {
			BaseURL string `json:"baseUrl"`
		} `json:"providers"`
	}
	if !readSmallJSON(filepath.Join(dir, "models.json"), &models) {
		return ""
	}
	return localServerKey(models.Providers[settings.DefaultProvider].BaseURL)
}

func readSmallJSON(path string, v any) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	return json.NewDecoder(io.LimitReader(f, 1<<20)).Decode(v) == nil
}

// localServerKey is base's scheme://host:port when its host is local (see PiLocalModelServer), else "". No path, user or query: two providers on one server share a key.
func localServerKey(base string) string {
	u, err := url.Parse(strings.TrimSpace(base))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	here := host == "localhost" || strings.HasSuffix(host, ".localhost")
	local := here || strings.HasSuffix(host, ".local") || !strings.Contains(host, ".")
	if ip := net.ParseIP(host); ip != nil {
		here = ip.IsLoopback() || ip.IsUnspecified()
		local = here || ip.IsPrivate() || ip.IsLinkLocalUnicast()
	}
	if !local {
		return ""
	}
	if here {
		host = "localhost" // 127.0.0.1, ::1 and localhost are one server
	}
	port := u.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[u.Scheme]
	}
	return u.Scheme + "://" + net.JoinHostPort(host, port)
}
