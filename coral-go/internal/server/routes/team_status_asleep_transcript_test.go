package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Goal #501, N2 (task #29006): team status does not open a sleeping or archived agent's transcript. The differential test below feeds one fleet to the new status and to the old
// one (statusReadsAsleepTranscripts) and compares every field of every agent.

const (
	tsClosed = `{"type":"assistant","timestamp":"2026-10-15T00:00:00.000Z","message":{"role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"All done."}]}}` + "\n"
	tsOpen   = `{"type":"user","timestamp":"2026-10-15T00:00:00.000Z","message":{"role":"user","content":"please keep going"}}` + "\n"
)

type asleepScenario struct{ kind, agentType, events, transcript string }

func statusJSON(t *testing.T, h *SessionsHandler, team string) map[string]any {
	t.Helper()
	r := chi.NewRouter()
	r.Get("/api/board/{project}/status", h.teamAvailabilityUncached)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/board/"+team+"/status", nil))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var out map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
	delete(out, "observed_at")
	return out
}

// seedAsleepFleet registers one agent per scenario and returns each one's name.
func seedAsleepFleet(t *testing.T, h *SessionsHandler, ss *store.SessionStore, terminal *mockSessionTerminal, scenarios []asleepScenario) (team string, names []string) {
	t.Helper()
	ctx := context.Background()
	team = "asleep"
	projects := t.TempDir()
	t.Setenv("CLAUDE_PROJECTS_DIR", projects)
	for i, sc := range scenarios {
		sid := uuid.NewString()
		name := fmt.Sprintf("%s-%s-%s-%d", sc.kind, sc.agentType, sc.events, i)
		names = append(names, name)
		workdir := filepath.Join(t.TempDir(), name)
		require.NoError(t, os.MkdirAll(workdir, 0o755))
		s := &store.LiveSession{SessionID: sid, AgentName: name, AgentType: sc.agentType, BoardName: &team, WorkingDir: workdir}
		switch sc.kind {
		case "sleeping":
			s.IsSleeping = 1
		case "archived":
			s.IsArchived = 1
			s.IsSleeping = 1
		case "autosleep": // put to sleep below, as the idle sweep does
		}
		require.NoError(t, ss.RegisterLiveSession(ctx, s))
		if sc.kind == "autosleep" {
			require.NoError(t, ss.SetSessionAutoSleeping(ctx, sid, time.Now()))
		}
		_, err := h.bs.Subscribe(ctx, team, name, "Developer", sc.agentType+"-"+sid, nil, "all")
		require.NoError(t, err)
		if sc.kind == "awake" {
			terminal.addSession(sc.agentType+"-"+sid, workdir)
		}
		if sc.events != "none" {
			ev := &store.AgentEvent{AgentName: name, SessionID: &sid, EventType: sc.events}
			if sc.events == "notification" {
				ev.Summary = "Claude needs your approval"
			}
			_, err = h.ts.InsertAgentEvent(ctx, ev)
			require.NoError(t, err)
		}
		if sc.transcript != "" {
			dir := filepath.Join(projects, strings.ReplaceAll(workdir, "/", "-"))
			require.NoError(t, os.MkdirAll(dir, 0o755))
			require.NoError(t, os.WriteFile(filepath.Join(dir, sid+".jsonl"), []byte(sc.transcript), 0o644))
		}
		// work: a task in progress, and a personal one
		_, err = h.bs.CreateTask(ctx, team, "Board work "+name, "", "medium", "lead", name)
		require.NoError(t, err)
		_, _ = h.bs.ClaimTask(ctx, team, name) // refused for some (an archived agent has none): the same fleet goes to both paths
		_, err = h.ts.CreateAgentTask(ctx, name, "Personal "+name, &sid, nil)
		require.NoError(t, err)
	}
	return team, names
}

// Every field of every agent's status is the same as before, for sleeping, archived and auto-asleep agents of each type, whatever their hooks said and whatever their transcript
// holds, and an awake agent (the control) is read as always. The one change is the documented one, in TestStatusOfAnAgentSleptMidTurn.
func TestStatusDifferential_AsleepAgentsLoseNoDetail(t *testing.T) {
	_, h, terminal, ss := setupSessionsTestServer(t)
	var scenarios []asleepScenario
	for _, kind := range []string{"sleeping", "archived", "autosleep", "awake"} {
		for _, typ := range []string{"claude", "codex", "pi", "gemini"} {
			for _, ev := range []string{"none", "stop", "tool_use", "notification"} {
				for _, tr := range []string{"", tsClosed, tsOpen} {
					if ev == "tool_use" && kind != "awake" {
						continue // slept with a turn open in its hooks: the documented change, in TestStatusOfAnAgentSleptMidTurn
					}
					scenarios = append(scenarios, asleepScenario{kind, typ, ev, tr})
				}
			}
		}
	}
	team, _ := seedAsleepFleet(t, h, ss, terminal, scenarios)
	opens := func() int64 { return jsonlOpens() }

	h.statusReadsAsleepTranscripts = true
	old := statusJSON(t, h, team)
	oldOpened := opens()
	h.statusReadsAsleepTranscripts = false
	before := opens()
	got := statusJSON(t, h, team)
	newOpened := opens() - before
	byName := func(out map[string]any) map[string]map[string]any {
		m := map[string]map[string]any{}
		for _, a := range out["agents"].([]any) {
			a := a.(map[string]any)
			m[a["name"].(string)] = a
		}
		return m
	}
	oldBy, gotBy := byName(old), byName(got)
	require.Equal(t, len(oldBy), len(gotBy))
	for name, o := range oldBy {
		for field, ov := range o {
			if field == "tasks" || field == "task_since" {
				continue // ids and times are the same fleet's; compared whole below
			}
			require.Equal(t, ov, gotBy[name][field], "%s: field %s changed", name, field)
		}
	}
	require.Equal(t, old, got, "status of an asleep agent changed")
	require.Greater(t, oldOpened, int64(0), "the old path read transcripts: the fleet exercises them")
	t.Logf("%d agents: %d transcript opens before, %d now", len(scenarios), oldOpened, newOpened)
	require.Less(t, newOpened, oldOpened)
}

// An agent put to sleep in the middle of a turn (its last hook event opens one): it was "active" on its task before, unless its transcript closed the turn; a sleeping agent has no
// turn going on, so it is idle now, whatever its transcript holds. Nothing else in its status moves.
func TestStatusOfAnAgentSleptMidTurn(t *testing.T) {
	_, h, terminal, ss := setupSessionsTestServer(t)
	team, _ := seedAsleepFleet(t, h, ss, terminal, []asleepScenario{{"sleeping", "claude", "tool_use", tsOpen}})
	h.statusReadsAsleepTranscripts = true
	was := statusJSON(t, h, team)
	h.statusReadsAsleepTranscripts = false
	now := statusJSON(t, h, team)
	wa, na := was["agents"].([]any)[0].(map[string]any), now["agents"].([]any)[0].(map[string]any)
	require.Equal(t, "active", wa["task_state"])
	require.Equal(t, "idle", na["task_state"])
	delete(wa, "task_state")
	delete(na, "task_state")
	require.Equal(t, wa, na, "only the task state moves")
}
