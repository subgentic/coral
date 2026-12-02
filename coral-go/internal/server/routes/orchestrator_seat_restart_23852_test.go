package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
)

// Task #23852: the Operator restarted the Orchestrator, the new session was not the seat, and every wake and sleep was refused not_the_seat until the Operator re-pointed it by hand.

func (r *orchRig) seatSession() string {
	r.t.Helper()
	g, err := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	require.NoError(r.t, err)
	return g.SeatSession
}

// the session a restart of this one made: the row that resumes from it
func (r *orchRig) restartedFrom(old string) string {
	r.t.Helper()
	var id string
	_ = r.ss.DB().GetContext(context.Background(), &id, `SELECT session_id FROM live_sessions WHERE resume_from_id = ?`, old)
	return id
}

func (r *orchRig) dashboardRestart(member string) int {
	r.t.Helper()
	b, _ := json.Marshal(map[string]any{"session_id": r.sid[member], "agent_type": "claude"})
	code, out := r.do("POST", "/api/sessions/live/"+url.PathEscape(naming.SessionName("claude", r.sid[member]))+"/restart", string(b), operatorClient, "")
	assert.Equal(r.t, http.StatusOK, code, "%v", out)
	return code
}

func TestTheOperatorsRestartOfTheSeatMovesTheSeatToTheNewSession(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	code, _ := r.operatorGrant("Orchestrator", map[string]any{"max_live": 7})
	require.Equal(t, http.StatusOK, code)
	old := r.sid["Orchestrator"]
	require.Equal(t, old, r.seatSession())

	require.Equal(t, http.StatusOK, r.dashboardRestart("Orchestrator"))
	now := r.restartedFrom(old)
	require.NotEmpty(t, now)
	require.NotEqual(t, old, now, "the restart made a new session")
	assert.Equal(t, now, r.seatSession(), "the seat is the new session")
	g, _ := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	assert.True(t, g.Enabled, "the other settings are untouched")
	assert.Equal(t, 7, g.MaxLive)

	// the new session can act as the seat at once
	code, out := r.do("POST", "/api/board/"+orchBoard+"/agents/Dev/wake", "", nil, agentToken(t, r.h, now, naming.SessionName("claude", now)))
	assert.NotEqual(t, "not_the_seat", out["code"], "%d %v", code, out)

	// and the change is in the log the grant's own changes are in
	code, rows := r.doList("GET", "/api/board/"+orchBoard+"/lifecycle-log", operatorClient)
	require.Equal(t, http.StatusOK, code)
	assert.Contains(t, seatJSON(rows), "seat follows its restart")
}

func seatJSON(v any) string { b, _ := json.Marshal(v); return string(b) }

func TestARestartOfAnotherAgentOrAnAgentsOwnRestartLeavesTheSeatAlone(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	code, _ := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)
	seat := r.sid["Orchestrator"]

	// the Operator restarts a worker: the seat stays
	require.Equal(t, http.StatusOK, r.dashboardRestart("Dev2"))
	assert.Equal(t, seat, r.seatSession())

	// the seat restarts a worker as the grant lets it: the seat stays
	code, out := r.agentPost("Orchestrator", "restart", "Dev", "")
	_ = out
	_ = code
	assert.Equal(t, seat, r.seatSession())

	// an agent's own request to the dashboard's route is not the Operator's restart
	b, _ := json.Marshal(map[string]any{"session_id": seat, "agent_type": "claude"})
	code, out = r.do("POST", "/api/sessions/live/"+url.PathEscape(naming.SessionName("claude", seat))+"/restart", string(b), nil, r.tok["Orchestrator"])
	t.Logf("agent's own restart answered %d %v", code, out)
	assert.Equal(t, seat, r.seatSession(), "an agent's own restart never moves the seat")
}

func TestANewLaunchOfTheSeatsNameAndAnArchivedSeatLeaveTheSeatAlone(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	code, _ := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)
	seat := r.sid["Orchestrator"]

	// another session of the same name on the board (a fresh launch, not a restart)
	other := r.seat("Orchestrator", "Orchestrator", orchBoard, "claude", false, 5)
	require.NotEqual(t, seat, other)
	assert.Equal(t, seat, r.seatSession(), "a new launch of the same name is not the seat")

	// an archived seat holder is not restarted (it is refused), so the seat is not moved
	_, err := r.ss.DB().ExecContext(context.Background(), `UPDATE live_sessions SET is_archived = 1 WHERE session_id = ?`, seat)
	require.NoError(t, err)
	b, _ := json.Marshal(map[string]any{"session_id": seat, "agent_type": "claude"})
	code, _ = r.do("POST", "/api/sessions/live/"+url.PathEscape(naming.SessionName("claude", seat))+"/restart", string(b), operatorClient, "")
	assert.Equal(t, http.StatusConflict, code, "an archived session is not restarted")
	assert.Equal(t, seat, r.seatSession())
}

func TestTheWakeHintIsOnlyForTheSeatSession(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	other := r.seat("Orchestrator 2", "Orchestrator", orchBoard, "claude", false, 6)
	code, _ := r.operatorGrant("Orchestrator", nil)
	require.Equal(t, http.StatusOK, code)
	ctx := context.Background()
	h := &BoardHandler{bs: r.h.bs, memberRest: MemberRestLookup(r.h.bs, r.ss)}

	note := func(poster, session string) string {
		notes := h.postRestNotes(ctx, orchBoard, poster, session, []string{"Dev"})
		require.Len(t, notes, 1)
		return notes[0]["note"].(string)
	}
	assert.Contains(t, note("Orchestrator", r.sid["Orchestrator"]), "you may wake it", "the seat is told")
	assert.NotContains(t, note("Orchestrator 2", other), "you may wake it", "an orchestrator that is not the seat is not")
	assert.NotContains(t, note("Orchestrator", ""), "you may wake it", "no verified session is not the seat")
	assert.NotContains(t, note("Orchestrator", "old-session-of-the-seat"), "you may wake it", "a session that is not the seat's now is not")
}
