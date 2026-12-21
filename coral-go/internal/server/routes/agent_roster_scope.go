package routes

import (
	"encoding/json"
	"reflect"

	"github.com/subgentic/coral/internal/board"
)

// An agent's token sees the live roster: who is running, on which board, in what state. It does not see what other boards' agents are working
// on (#5041, found in the v1.4.105 release QA): the row of a session that is not the agent's own or on its board carries only the fields below,
// never the prompt, the first prompt, the summary, the waiting text, the branch, the working directory, the log path, the git state or any text a
// later change adds to a row (an allow-list: a new field is private to the Operator until it is listed here). The agent's own row and its board
// mates' rows are unchanged but for the person's own words (personTextFields), and so is everything the Operator, the dashboard and the command line (no agent token) get.
var rosterFields = map[string]bool{
	"name": true, "agent_type": true, "session_id": true, "tmux_session": true, "display_name": true, "icon": true, "name_color": true,
	"board_project": true, "board_label": true, "board_job_title": true, "board_is_orchestrator": true,
	"status": true, "sleeping": true, "archived": true, "working": true, "waiting_for_input": true, "waiting_kind": true, "awaiting_user": true,
	"not_started": true, "done": true, "stuck": true, "staleness_seconds": true, "model": true, "thinking": true, "list_at": true, "server": true,
}

// agentMayReadRow says whether the row is the agent's own or on its board (board is the agent's board, "" when it has none). A row from another
// server (a registered remote's) is never one of them.
func agentMayReadRow(row map[string]any, ownerSessionID, board string) bool {
	if sid, _ := row["session_id"].(string); sid != "" && sid == ownerSessionID {
		return true
	}
	if srv, _ := row["server"].(string); srv != "" && srv != "local" {
		return false
	}
	bp, _ := row["board_project"].(string)
	return board != "" && bp == board
}

// agentBoardOf is the board of the agent's own row among rows ("" when it has none, or none is listed).
func agentBoardOf(rows []map[string]any, ownerSessionID string) string {
	for _, row := range rows {
		if sid, _ := row["session_id"].(string); sid != "" && sid == ownerSessionID {
			if srv, _ := row["server"].(string); srv != "" && srv != "local" {
				continue
			}
			bp, _ := row["board_project"].(string)
			return bp
		}
	}
	return ""
}

// personTextFields are the row's fields that hold what a person typed to an agent: the messages queued behind a question and the ones typed and not yet in the transcript. An agent's token never
// gets them, not even on its own row or a board mate's (#10510, Security): a person's words to one agent are not another agent's to read through the list.
var personTextFields = []string{"held_messages", "pending_sends", waitsOnThisField, "codex_live_mode", "codex_relaunch_narrows", keepFullAccessField, permissionEffectiveField, codexFullAccessOffField}

// waitsOnThisField is the row's "what waits on this" (#11455): task titles of every board, so it is the Operator's (the dashboard's) alone: an agent's token never gets it, not even on its own row.
const waitsOnThisField = "waits_on_this"

// withoutPersonText is row as an agent may see it when it may read the row: a copy with the person's own words nulled, or the row itself when it holds none (the rows are shared with other
// connections: never changed in place).
func withoutPersonText(row map[string]any) map[string]any {
	has := personLastMessage(row)
	for _, k := range personTextFields {
		if v, ok := row[k]; ok && v != nil {
			has = true
		}
	}
	if !has {
		return row
	}
	out := make(map[string]any, len(row))
	for k, v := range row {
		out[k] = v
	}
	for _, k := range personTextFields {
		if _, ok := out[k]; ok {
			out[k] = nil
		}
	}
	if personLastMessage(row) {
		out["last_message"] = nil // the person's latest words to that agent: an assistant-role one stays (#11097)
	}
	return out
}

// personLastMessage reports whether the row's last_message is the person's: its role is "user" (#11097, Security).
func personLastMessage(row map[string]any) bool {
	lm, ok := row["last_message"].(map[string]any)
	if !ok {
		return false
	}
	role, _ := lm["role"].(string)
	return role == "user"
}

// rosterRow is a copy of row with only the roster fields (the rows are shared with other connections: never changed in place).
func rosterRow(row map[string]any) map[string]any {
	out := make(map[string]any, len(rosterFields))
	for k, v := range row {
		if rosterFields[k] {
			out[k] = v
		}
	}
	return out
}

// scopeRowsForAgent is rows as the agent whose session this is may see them: other boards' rows reduced to the roster fields, the rest as they are.
// The slice and the rows it keeps are the caller's; the reduced rows are copies.
func scopeRowsForAgent(rows []map[string]any, ownerSessionID string) []map[string]any {
	board := agentBoardOf(rows, ownerSessionID)
	out := make([]map[string]any, len(rows))
	for i, row := range rows {
		if agentMayReadRow(row, ownerSessionID, board) {
			out[i] = withoutPersonText(row)
		} else {
			out[i] = rosterRow(row)
		}
	}
	return out
}

// scopeTickForAgent is the shared /ws/coral tick as the agent's socket may see it: the same rows reduced as scopeRowsForAgent does, with the
// serialized forms the connection diffs on recomputed for the reduced rows (the others keep theirs). The shared tick is never changed.
func scopeTickForAgent(tick *wsTick, ownerSessionID string) *wsTick {
	ownBoard := agentBoardOf(tick.sessions, ownerSessionID)
	t := *tick
	t.artifactsRev = map[string]uint64{}
	if n, ok := tick.artifactsRev[ownBoard]; ok && ownBoard != "" {
		t.artifactsRev[ownBoard] = n
	}
	b, _ := json.Marshal(t.artifactsRev)
	t.artifactsJSON = string(b)
	t.inboxRev, t.inboxJSON = nil, "" // the Operator's Needs you lists are not an agent's to watch (task #24634)
	t.msgsRev = map[string]uint64{}   // its own board's message counter only (task #25540)
	if n, ok := tick.msgsRev[ownBoard]; ok && ownBoard != "" {
		t.msgsRev[ownBoard] = n
	}
	mb, _ := json.Marshal(t.msgsRev)
	t.msgsJSON = string(mb)
	t.sessions = make([]map[string]any, 0, len(tick.sessions))
	copies := make(map[uintptr]map[string]any)
	dropped := make(map[uintptr]bool) // another server's rows: an agent's socket carries none of them
	for _, row := range tick.sessions {
		if srv, _ := row["server"].(string); srv != "" && srv != "local" {
			dropped[reflect.ValueOf(row).Pointer()] = true
			continue
		}
		if agentMayReadRow(row, ownerSessionID, ownBoard) {
			if cp := withoutPersonText(row); reflect.ValueOf(cp).Pointer() != reflect.ValueOf(row).Pointer() {
				copies[reflect.ValueOf(row).Pointer()] = cp // its serialized form is recomputed below: the words are in the shared one
				t.sessions = append(t.sessions, cp)
			} else {
				t.sessions = append(t.sessions, row)
			}
			continue
		}
		cp := rosterRow(row)
		copies[reflect.ValueOf(row).Pointer()] = cp
		t.sessions = append(t.sessions, cp)
	}
	t.servers, t.hasRemotes, t.serversJSON = nil, false, "" // nor the list of the remote servers
	// Operator one-shot task runs are never sent on an agent's socket.
	t.activeRuns = []map[string]any{}
	t.runsJSON = "[]"
	// Goals brief is scoped to the agent's own board only (never leak other boards' goal counts/seqs).
	t.goals = nil
	t.goalsJSON = ""
	t.goalsOpen = 0
	t.goalsSeq = 0
	if ownBoard != "" {
		if g, ok := tick.goals[ownBoard]; ok {
			t.goals = map[string]board.GoalsBrief{ownBoard: g}
			gb, _ := json.Marshal(t.goals)
			t.goalsJSON = string(gb)
			t.goalsOpen = g.Open
			t.goalsSeq = g.Seq
		}
	}
	t.goalScope = ownBoardGoalScope(ownBoard)
	t.goalEvents = ownBoardGoalEvents(tick.goalEvents, ownBoard) // the goal events of its own board only (#7355)
	t.current = make(map[string]string, len(tick.current))
	t.byKey = make(map[string]map[string]any, len(tick.byKey))
	for key, s := range tick.byKey {
		if dropped[reflect.ValueOf(s).Pointer()] {
			continue
		}
		if cp, ok := copies[reflect.ValueOf(s).Pointer()]; ok {
			b, _ := json.Marshal(cp)
			t.current[key], t.byKey[key] = string(b), cp
			continue
		}
		t.current[key], t.byKey[key] = tick.current[key], s
	}
	return &t
}
