package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// Task #28698: the Orchestrator seat follows a restart by the server's own record of who replaced whom, never by a name, and only from the Operator's acts and one pass after Coral starts.

// replaceSeat makes the session a restart makes: the store's own replacement, which writes the lineage and ends the old row. member is the agent name of the new row.
func (r *orchRig) replaceSeat(old, member string, n int) string {
	r.t.Helper()
	board := orchBoard
	sid := "dddddddd-2898-1b00-0000-" + strings.Repeat("0", 10) + string(rune('0'+n/10)) + string(rune('0'+n%10))
	require.NoError(r.t, r.ss.ReplaceLiveSession(context.Background(), old, &store.LiveSession{SessionID: sid, AgentType: "claude", AgentName: member, WorkingDir: r.work, BoardName: &board}))
	r.term.addSession(naming.SessionName("claude", sid), "/w")
	return sid
}

func (r *orchRig) wakeDevAs(sid string) (int, map[string]any) {
	return r.do("POST", "/api/board/"+orchBoard+"/agents/Dev/wake", "", nil, agentToken(r.t, r.h, sid, naming.SessionName("claude", sid)))
}

func (r *orchRig) lifecycleText() string {
	r.t.Helper()
	code, rows := r.doList("GET", "/api/board/"+orchBoard+"/lifecycle-log", operatorClient)
	require.Equal(r.t, http.StatusOK, code)
	return seatJSON(rows)
}

func seatRigWithGrant(t *testing.T) (*orchRig, string) {
	r := newOrchRig(t)
	r.usualBoard()
	code, _ := r.operatorGrant("Orchestrator", map[string]any{"max_live": 7})
	require.Equal(t, http.StatusOK, code)
	return r, r.sid["Orchestrator"]
}

func TestTheSeatFollowsItsSuccessorAfterCoralStartsAndOnlySeatSessionMoves(t *testing.T) {
	r, old := seatRigWithGrant(t)
	now := r.replaceSeat(old, "Orchestrator", 1) // a restart an agent asked, or an auto-wake after Coral stopped
	require.Equal(t, old, r.seatSession(), "nothing moves it until the pass")

	code, out := r.wakeDevAs(now)
	assert.Equal(t, http.StatusForbidden, code, "%v", out)
	assert.Equal(t, "not_the_seat", out["code"], "the request of the new session fails closed and moves nothing")
	require.Equal(t, old, r.seatSession())

	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, now, r.seatSession())
	g, _ := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	assert.True(t, g.Enabled)
	assert.Equal(t, 7, g.MaxLive, "only seat_session changes")
	code, out = r.wakeDevAs(now)
	assert.NotEqual(t, "not_the_seat", out["code"], "%d %v", code, out)
	assert.Contains(t, r.lifecycleText(), "seat follows its successor")

	// a second pass changes nothing
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, now, r.seatSession())
}

func TestTheSeatFollowsAChainOfReplacements(t *testing.T) {
	r, old := seatRigWithGrant(t)
	a := r.replaceSeat(old, "Orchestrator", 2)
	b := r.replaceSeat(a, "Orchestrator", 3)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, b, r.seatSession())
}

func TestTheOperatorsRestartKeepsTheIdentityForALaterRebind(t *testing.T) {
	r, old := seatRigWithGrant(t)
	require.Equal(t, http.StatusOK, r.dashboardRestart("Orchestrator"))
	first := r.restartedFrom(old)
	require.Equal(t, first, r.seatSession())
	later := r.replaceSeat(first, "Orchestrator", 4)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, later, r.seatSession(), "the identity moved with the seat, so the next successor is found")
}

func TestAnOperatorsResumeOfTheSeatMovesTheSeat(t *testing.T) {
	r, old := seatRigWithGrant(t)
	b, _ := json.Marshal(map[string]any{"session_id": "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", "current_session_id": old, "agent_type": "claude"})
	code, out := r.do("POST", "/api/sessions/live/"+url.PathEscape(naming.SessionName("claude", old))+"/resume", string(b), operatorClient, "")
	require.Equal(t, http.StatusOK, code, "%v", out)
	now, _ := out["session_id"].(string)
	require.NotEmpty(t, now)
	assert.Equal(t, now, r.seatSession())
	assert.Contains(t, r.lifecycleText(), "seat follows its restart")
}

func TestAnAgentThatCallsItselfOrchestratorNeverGetsTheSeat(t *testing.T) {
	r, old := seatRigWithGrant(t)
	// the seat's session ends with no successor, and a new agent subscribes under the title and the name
	_, err := r.ss.DB().ExecContext(context.Background(), `UPDATE live_sessions SET status = 'inactive' WHERE session_id = ?`, old)
	require.NoError(t, err)
	imp := r.seat("Orchestrator", "Orchestrator", orchBoard, "claude", false, 7)
	code, out := r.wakeDevAs(imp)
	assert.Equal(t, "not_the_seat", out["code"], "before the pass: %d %v", code, out)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, old, r.seatSession(), "a name or a title decides nothing")
	code, out = r.wakeDevAs(imp)
	assert.Equal(t, "not_the_seat", out["code"], "after the pass: %d %v", code, out)

	// and beside a real successor the impostor is still passed over
	real := r.replaceSeat(old, "Orchestrator", 5)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, real, r.seatSession())
	assert.NotEqual(t, imp, r.seatSession())
}

func TestALiveOrAsleepSeatIsNeverStolen(t *testing.T) {
	r, old := seatRigWithGrant(t)
	// a session whose record says it replaced the seat, while the seat itself is still there
	other := r.replaceSeat(old, "Orchestrator", 6)
	_, err := r.ss.DB().ExecContext(context.Background(), `UPDATE live_sessions SET status = 'active', stopped_at = NULL WHERE session_id = ?`, old)
	require.NoError(t, err)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, old, r.seatSession(), "an awake seat stays")
	_, err = r.ss.DB().ExecContext(context.Background(), `UPDATE live_sessions SET is_sleeping = 1 WHERE session_id = ?`, old)
	require.NoError(t, err)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, old, r.seatSession(), "a sleeping seat stays")
	_ = other
}

func TestAnOperatorsStopOfTheSeatPromotesNobody(t *testing.T) {
	r, old := seatRigWithGrant(t)
	_ = r.replaceSeat(old, "Orchestrator", 8)
	_, err := r.ss.DB().ExecContext(context.Background(), `UPDATE live_sessions SET is_archived = 1 WHERE session_id = ?`, old)
	require.NoError(t, err)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, old, r.seatSession())
}

func TestTwoSuccessorsLeaveTheSeatAndSayWhy(t *testing.T) {
	r, old := seatRigWithGrant(t)
	_ = r.replaceSeat(old, "Orchestrator", 9)
	b := "dddddddd-2898-1b00-0000-000000000099"
	board := orchBoard
	require.NoError(t, r.ss.RegisterLiveSession(context.Background(), &store.LiveSession{SessionID: b, AgentType: "claude", AgentName: "Orchestrator", WorkingDir: r.work, BoardName: &board}))
	_, err := r.ss.DB().ExecContext(context.Background(), `INSERT INTO session_lineage (session_id, replaces, board, at) VALUES (?, ?, ?, 'now')`, b, old, orchBoard)
	require.NoError(t, err)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, old, r.seatSession())
	assert.Contains(t, r.lifecycleText(), "seat left as it is")
}

func TestARowWithNoRecordedIdentityIsLeftAlone(t *testing.T) {
	r := newOrchRig(t)
	r.usualBoard()
	old := r.sid["Orchestrator"]
	g, err := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	require.NoError(t, err)
	g.Enabled, g.SeatSession = true, old
	require.NoError(t, r.h.bs.SetOrchGrant(context.Background(), g, "Operator")) // a row written before the identity existed: the store records none
	_, ok, err := r.h.bs.GetOrchSeatIdentity(context.Background(), orchBoard)
	require.NoError(t, err)
	require.False(t, ok)
	_ = r.replaceSeat(old, "Orchestrator", 10)
	r.h.reconcileOrchSeats(context.Background())
	assert.Equal(t, old, r.seatSession(), "a legacy row gets no rebind")
}

func TestAnOffGrantStaysOffAndItsSeatIsNotMoved(t *testing.T) {
	r, old := seatRigWithGrant(t)
	code, _ := r.operatorGrant("Orchestrator", map[string]any{"enabled": false})
	require.Equal(t, http.StatusOK, code)
	_ = r.replaceSeat(old, "Orchestrator", 11)
	r.h.reconcileOrchSeats(context.Background())
	g, _ := r.h.bs.GetOrchGrant(context.Background(), orchBoard)
	assert.False(t, g.Enabled)
	assert.Equal(t, old, g.SeatSession)
}

// No request path can cause the move: the callers that answer not_the_seat do not know the helpers.
func TestNoRequestPathCallsTheSeatRebind(t *testing.T) {
	for _, f := range []string{"orchestrator_agents.go", "team_workers.go", "agent_launch_dir.go", "reminders.go", "board_post_asleep.go", "granted_automations.go"} {
		b, err := os.ReadFile(f)
		require.NoError(t, err)
		for _, word := range []string{"reconcileOrchSeat", "MoveOrchSeat", "SeatSuccessors"} {
			assert.NotContains(t, string(b), word, "%s must not move the seat", f)
		}
	}
}
