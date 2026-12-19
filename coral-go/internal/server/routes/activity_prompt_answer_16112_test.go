package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/store"
)

// #16112 (from #16088): the Operator's answers to a Claude multiple-choice question and to a Codex dialog are recorded as prompt_answer, never as an allow or a reject: the page files that action under Answers and
// words it as the agent's question; only a recognised tool approval is a permission.
func TestAnAnswerToAClaudeQuestionAndToACodexDialogIsRecordedAsAnAnswer(t *testing.T) {
	for _, c := range []struct {
		name, agent, label string
		n                  int
	}{
		{"a Claude multiple-choice question", "claude", "Green", 2},
		{"a Codex dialog (hook review)", "codex", "Trust all and continue", 2},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, handler, term, ss := setupSessionsTestServer(t)
			const sid = "00000000-0000-0000-0000-000000016112"
			agentName := c.agent + "-q"
			require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: c.agent, AgentName: agentName, WorkingDir: "/tmp/test"}))
			term.addSession(agentName, "/tmp/test")
			fastPromptChecks(t)
			setScreen := func(s string) {
				term.mu.Lock()
				term.outputs[agentName] = s
				term.mu.Unlock()
			}
			if c.agent == "claude" {
				setScreen(screenQuestion)
				term.onRaw = func(string) { setScreen(screenIdleList) } // the agent takes the answer: the question goes
			} else {
				var mu sync.Mutex
				selected := 1
				setScreen(codexHookTrust(t, "tmux_open.txt"))
				term.onRaw = func(string) { // a digit only moves the selection on this menu; Enter confirms it
					mu.Lock()
					defer mu.Unlock()
					selected = 2
					setScreen(codexHookTrust(t, "tmux_selected_2.txt"))
				}
				term.onEnter = func(string) {
					mu.Lock()
					defer mu.Unlock()
					if selected == 2 {
						setScreen(codexHookTrust(t, "tmux_trusted.txt"))
					}
				}
			}
			bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
			require.NoError(t, err)
			t.Cleanup(func() { bs.Close() })
			r := chi.NewRouter()
			r.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
					next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie)))
				})
			})
			r.Use(ActivityRecorder(bs, nil))
			r.Post("/api/sessions/live/{name}/answer-prompt", handler.AnswerPrompt)
			body, _ := json.Marshal(map[string]any{"n": c.n, "label": c.label, "session_id": sid, "agent_type": c.agent})
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/sessions/live/"+agentName+"/answer-prompt", bytes.NewReader(body)))
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			rows, _, err := bs.ActivityPage(context.Background(), board.ActivityFilter{Limit: board.ActivityMaxLimit})
			require.NoError(t, err)
			require.Len(t, rows, 1)
			assert.Equal(t, board.ActPromptAnswer, rows[0].Action, "an answer, not prompt_allow or prompt_reject")
			assert.Equal(t, c.label, rows[0].Note)
			assert.Equal(t, agentName, rows[0].ItemID)
			if c.agent == "codex" {
				assert.Equal(t, activityTrustDialog, rows[0].Title, "the row says it answered a trust dialog (#16129)")
			} else {
				assert.Empty(t, rows[0].Title, "a plain question is no trust dialog")
			}
		})
	}
}

// #16129: a trust dialog is told by its structure, not by an option's words, so every answer to it ("No, quit" included) lists under Permissions; an agent's own question that says "trust" is not one.
func TestATrustDialogIsToldByItsStructure(t *testing.T) {
	assert.True(t, trustDialogOf(promptScreen{Title: "Hooks need review", Question: "Hooks need review 2 hooks are new or changed"}))
	assert.True(t, trustDialogOf(promptScreen{Question: "Do you trust the files in this folder?", Options: []promptOption{{Label: "Yes, continue"}, {Label: "No, quit"}}}))
	assert.True(t, trustDialogOf(promptScreen{Question: "Do you trust the contents of this folder?", TrustFolder: "/tmp/x"}))
	assert.False(t, trustDialogOf(promptScreen{Question: "Which colour do you trust most?", Options: []promptOption{{Label: "Green"}, {Label: "Blue"}}}))
	assert.False(t, trustDialogOf(promptScreen{Question: "Allow this command?"}))
	assert.Equal(t, "", trustDialogTitle(promptScreen{Question: "Which colour?"}))
	assert.Equal(t, "Trust dialog", trustDialogTitle(promptScreen{Title: "Hooks need review"}))
}

// Task #28054 (agy walk #28041 finding 10): a team agent's session is named after its folder ("teams"), so a row that named the
// agent by it read "teams's question" for both the Orchestrator and the Lead. The row records the agent's own name as its asker.
func TestAnAnsweredPromptNamesTheAgentByItsOwnName(t *testing.T) {
	_, handler, term, ss := setupSessionsTestServer(t)
	const sid = "00000000-0000-0000-0000-000000028054"
	const folderName = "teams"
	require.NoError(t, ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: folderName, WorkingDir: "/tmp/teams"}))
	require.NoError(t, ss.SetDisplayName(context.Background(), sid, "Lead"))
	term.addSession(folderName, "/tmp/teams")
	fastPromptChecks(t)
	setScreen := func(s string) {
		term.mu.Lock()
		term.outputs[folderName] = s
		term.mu.Unlock()
	}
	setScreen(screenQuestion)
	term.onRaw = func(string) { setScreen(screenIdleList) }
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerDashCookie)))
		})
	})
	r.Use(ActivityRecorder(bs, nil))
	r.Post("/api/sessions/live/{name}/answer-prompt", handler.AnswerPrompt)
	body, _ := json.Marshal(map[string]any{"n": 2, "label": "Green", "session_id": sid, "agent_type": "claude"})
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/sessions/live/"+folderName+"/answer-prompt", bytes.NewReader(body)))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	rows, _, err := bs.ActivityPage(context.Background(), board.ActivityFilter{Limit: board.ActivityMaxLimit})
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, folderName, rows[0].ItemID, "the item stays the session, so the row still opens it")
	assert.Equal(t, "Lead", rows[0].Asker, "the row names the agent as people know it, not its folder")
}
