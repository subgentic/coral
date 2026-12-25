package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// Task #29009 (the 1,000-agent plan's N5): the per-agent caches of the live list were fixed sizes (256 captures, 512 log statuses and shared screens) and the captures and screens started over
// when full. They are sized for the agents there are, and a full one drops only the entry used longest ago.

func scaleSID(i int) string { return fmt.Sprintf("29009000-1111-4000-8000-%012d", i) }

// A full map of shared screens drops its oldest capture, and only that one: it started over at 512 before, so every poller's capture was taken again at once.
func TestScreenSnapsDropOnlyTheOldestWhenFull(t *testing.T) {
	var c screenSnaps
	ctx := context.Background()
	fetch := func(context.Context) (string, error) { return "screen", nil }
	t0 := time.Now()
	const extra = 40
	for i := 0; i < screenSnapsMax+extra; i++ {
		_, _, err := c.capture(ctx, fmt.Sprintf("agent-%d", i), 40, t0, fetch)
		require.NoError(t, err)
		c.mu.Lock()
		held := c.m.Len()
		c.mu.Unlock()
		if i >= screenSnapsMax {
			require.Equal(t, screenSnapsMax, held, "after %d captures the map is still full", i+1)
		}
	}
	c.mu.Lock()
	_, oldest := c.m.Peek("agent-0\x0040")
	_, lastDropped := c.m.Peek(fmt.Sprintf("agent-%d\x0040", extra-1))
	_, firstKept := c.m.Peek(fmt.Sprintf("agent-%d\x0040", extra))
	_, newest := c.m.Peek(fmt.Sprintf("agent-%d\x0040", screenSnapsMax+extra-1))
	c.mu.Unlock()
	assert.False(t, oldest)
	assert.False(t, lastDropped)
	assert.True(t, firstKept, "one capture went for each one added, the oldest first")
	assert.True(t, newest)

	c.sizeFor(1000)
	c.mu.Lock()
	assert.Equal(t, 1000*screenSnapsPerAgent, c.m.Cap(), "sized for its agents")
	assert.Equal(t, screenSnapsMax, c.m.Len(), "and growing drops nothing")
	c.mu.Unlock()
}

// With more agents than the fixed 256, a poll of every agent whose screen has not changed takes no capture when the cache is sized for them. A cache of the fixed size captures every one again
// at every pass.
func TestThePollsCaptureCacheIsSizedForItsAgents(t *testing.T) {
	defer func(old time.Duration) { screenSnapTTL = old }(screenSnapTTL)
	screenSnapTTL = 0 // the shared screens answer nothing here: only the capture cache does (zero, not a nanosecond: a coarse clock gives two captures the same time)
	const agents = captureCacheMax + 44
	pass := func(sized bool) (first, second int) {
		_, h, terminal, _ := setupSessionsTestServer(t)
		h.backend = &stampingBackend{stamp: "a"}
		if sized {
			h.sizeSessionCaches(agents)
		}
		ctx := context.Background()
		for i := 0; i < agents; i++ {
			name := naming.SessionName("claude", scaleSID(i))
			terminal.addSession(name, "/tmp")
			terminal.setOutput(name, fmt.Sprintf("screen of %d", i))
		}
		captures := func() int {
			terminal.mu.Lock()
			defer terminal.mu.Unlock()
			return len(terminal.captures)
		}
		poll := func() {
			for i := 0; i < agents; i++ {
				text, err := h.captureForPoll(ctx, naming.SessionName("claude", scaleSID(i)), "claude", scaleSID(i))
				require.NoError(t, err)
				require.Equal(t, fmt.Sprintf("screen of %d", i), text, "each agent gets its own screen")
			}
		}
		poll()
		first = captures()
		poll()
		return first, captures() - first
	}
	first, second := pass(true)
	assert.Equal(t, agents, first)
	assert.Zero(t, second, "sized for its agents: an unchanged screen is not captured again")
	first, second = pass(false)
	assert.Equal(t, agents, first)
	assert.Equal(t, agents, second, "a cache of the fixed size, with more agents than it holds, captures every one again")
}

// The log-status cache holds every agent's log once it is sized for them, and is never emptied.
func TestTheLogStatusCacheIsSizedForItsAgents(t *testing.T) {
	_, h, _, _ := setupSessionsTestServer(t)
	dir := t.TempDir()
	const agents = logStatusCacheMax + 60
	paths := make([]string, agents)
	for i := range paths {
		paths[i] = filepath.Join(dir, fmt.Sprintf("agent-%d.log", i))
		require.NoError(t, os.WriteFile(paths[i], []byte(fmt.Sprintf("log line of %d\n", i)), 0o644))
	}
	held := func() int {
		h.logStatusMu.Lock()
		defer h.logStatusMu.Unlock()
		return h.logStatusCache.Len()
	}
	for i, p := range paths {
		h.cachedLogStatus(p)
		if i >= logStatusCacheMax {
			require.Equal(t, logStatusCacheMax, held(), "not sized yet: full, and one entry goes for each one added")
		}
	}
	h.sizeSessionCaches(agents)
	for _, p := range paths {
		h.cachedLogStatus(p)
	}
	assert.Equal(t, agents, held(), "sized for its agents: every log's status is kept")
	for _, p := range paths {
		_, ready, fresh := h.readyLogStatus(p)
		require.True(t, ready && fresh, "%s is answered without reading the log", p)
	}
	h.sizeSessionCaches(3)
	assert.Equal(t, logStatusCacheMax, held(), "fewer agents: back to the floor, the entries used longest ago going first")
}

// scaleWorld is a team of agents of every kind the list shows: working, idle, waiting for a person, asleep (by a person, and for being idle), archived, resumed from an earlier session, and one
// that failed to start; a Claude and a Codex agent of each.
func scaleWorld(t *testing.T) (list, status func() []byte, h *SessionsHandler) {
	t.Helper()
	projects := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", projects)
	require.NoError(t, os.MkdirAll(filepath.Join(projects, "proj"), 0o755))
	_, h, terminal, ss := setupSessionsTestServer(t)
	ctx := context.Background()
	team := "scale29009"
	n := 0
	for _, agentType := range []string{"claude", "codex"} {
		for _, kind := range []string{"working", "idle", "waiting", "asleep", "autoasleep", "archived", "resumed", "failed"} {
			n++
			sid, name := scaleSID(n), agentType+"-"+kind
			ls := &store.LiveSession{SessionID: sid, AgentName: name, AgentType: agentType, BoardName: &team, WorkingDir: "/tmp"}
			if kind == "resumed" {
				from := scaleSID(100 + n)
				ls.ResumeFromID = &from
			}
			require.NoError(t, ss.RegisterLiveSession(ctx, ls))
			_, err := h.bs.Subscribe(ctx, team, name, "Developer", naming.SessionName(agentType, sid), nil, "all")
			require.NoError(t, err)
			screen := ""
			switch kind {
			case "working":
				screen = "Reading the code\n(esc to interrupt)"
			case "idle", "resumed":
				screen = "All done.\n> "
			case "waiting":
				screen = "Do you want to proceed?\n❯ 1. Yes\n  2. No"
			case "asleep":
				require.NoError(t, ss.SetSessionSleeping(ctx, sid, true))
			case "autoasleep":
				require.NoError(t, ss.SetSessionAutoSleeping(ctx, sid, time.Now().Add(-time.Hour)))
			case "archived":
				require.NoError(t, ss.SetSessionArchived(ctx, sid, true))
			case "failed": // a start that was refused leaves the agent asleep with the reason
				require.NoError(t, ss.SetSessionSleeping(ctx, sid, true))
				require.NoError(t, ss.SetStartFailure(ctx, sid, "the agent's program was not found"))
			}
			if screen != "" {
				terminal.addSession(naming.SessionName(agentType, sid), "/tmp")
				terminal.setOutput(naming.SessionName(agentType, sid), screen)
			}
			if agentType == "claude" {
				lines := []string{
					fmt.Sprintf(`{"type":"user","cwd":"/tmp","timestamp":"2026-12-24T10:00:00.000Z","message":{"content":"Task for %s"}}`, name),
					fmt.Sprintf(`{"type":"assistant","cwd":"/tmp","timestamp":"2026-12-24T10:00:05.000Z","message":{"content":[{"type":"text","text":"Reply of %s."}]}}`, name),
				}
				require.NoError(t, os.WriteFile(filepath.Join(projects, "proj", sid+".jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o644))
			}
		}
	}
	router := chi.NewRouter()
	router.Use(testIdentity(h.db))
	router.Get("/api/sessions/live", h.List)
	router.Get("/api/board/{project}/status", h.TeamAvailability)
	get := func(path string) func() []byte {
		return func() []byte {
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			return w.Body.Bytes()
		}
	}
	return get("/api/sessions/live"), get("/api/board/" + team + "/status"), h
}

// clockField reports a field that counts time from now: it differs between any two reads.
func clockField(k string) bool {
	for _, part := range []string{"staleness", "seconds", "elapsed", "uptime"} {
		if strings.Contains(k, part) {
			return true
		}
	}
	return k == "observed_at" || strings.HasSuffix(k, "_ago") || strings.HasSuffix(k, "_age") || strings.HasSuffix(k, "_ms")
}

// flat is a JSON answer as path = value lines, without the fields that count time: what two answers are compared by, field by field.
func flat(t *testing.T, raw []byte) map[string]string {
	t.Helper()
	var v any
	require.NoError(t, json.Unmarshal(raw, &v), string(raw))
	out := map[string]string{}
	var walk func(path string, v any)
	walk = func(path string, v any) {
		switch x := v.(type) {
		case map[string]any:
			for k, e := range x {
				if !clockField(k) {
					walk(path+"."+k, e)
				}
			}
		case []any:
			for i, e := range x {
				key := fmt.Sprint(i)
				if m, ok := e.(map[string]any); ok { // a row is named by its session or its member, not by its place
					for _, id := range []string{"session_id", "subscriber_id", "name"} {
						if s, ok := m[id].(string); ok && s != "" {
							key = s
							break
						}
					}
				}
				walk(path+"["+key+"]", e)
			}
		default:
			out[path] = fmt.Sprint(x)
		}
	}
	walk("", v)
	return out
}

// settled reads until two reads in a row say the same (the list fills some fields in the background after its first read) and returns that answer.
func settled(t *testing.T, read func() []byte) map[string]string {
	t.Helper()
	prev := flat(t, read())
	same := 0
	require.Eventually(t, func() bool {
		cur := flat(t, read())
		if reflect.DeepEqual(prev, cur) {
			same++
		} else {
			same = 0
		}
		prev = cur
		return same >= 3 // the same answer four reads in a row
	}, 10*time.Second, 30*time.Millisecond, "the answer never settled")
	return prev
}

func diffFlat(a, b map[string]string) []string {
	var out []string
	for k, v := range a {
		if b[k] != v {
			out = append(out, fmt.Sprintf("%s: %q, then %q", k, v, b[k]))
		}
	}
	for k, v := range b {
		if _, ok := a[k]; !ok {
			out = append(out, fmt.Sprintf("%s: missing, then %q", k, v))
		}
	}
	sort.Strings(out)
	return out
}

// Same answer, before and after: every field of the live list and of the team's status, for agents of every kind, is the same once every per-agent cache has dropped its entries as it does when
// it is full (here all of them at once, the most a cache can lose). What leaves a cache is read again; no answer comes from what is left.
func TestTheListAndTeamStatusAreTheSameAfterTheCachesDropTheirEntries(t *testing.T) {
	list, status, h := scaleWorld(t)
	wantList, wantStatus := settled(t, list), settled(t, status)
	require.GreaterOrEqual(t, len(wantList), 16*5, "the list has its sixteen agents' fields")
	for _, kind := range []string{"working", "idle", "waiting", "asleep", "autoasleep", "resumed", "failed"} {
		found := false
		for _, v := range wantList {
			if v == "claude-"+kind {
				found = true
				break
			}
		}
		assert.True(t, found, "the %s agent is in the list", kind)
	}

	// every cache down to one entry, then sized for the agents again: all but one entry of each is gone
	h.cacheFloorTest.Store(1)
	restore := jsonl.SetSessionCacheFloorForTest(1)
	h.sizeSessionCaches(1)
	h.jsonl.SizeFor(0)
	h.logStatusMu.Lock()
	leftLogs := h.logStatusCache.Len()
	h.logStatusMu.Unlock()
	h.cacheFloorTest.Store(0)
	restore()
	require.LessOrEqual(t, leftLogs, 1)
	h.sizeSessionCaches(16)

	gotList, gotStatus := settled(t, list), settled(t, status)
	assert.Empty(t, diffFlat(wantList, gotList), "the live list, field by field")
	assert.Empty(t, diffFlat(wantStatus, gotStatus), "the team's status, field by field")
}
