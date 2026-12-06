package routes

import (
	"context"
	"encoding/json"
	"hash/fnv"
	"sort"
	"strconv"

	"github.com/subgentic/coral/internal/board"
)

// inboxRevs is the Inbox's change signatures for one live-feed build (task #24634, goal #376): one short string per Needs you list, from the board file
// (questions, waiting on agent, proposals, Hub grants), the sessions file (skills, runs, device keys, Hub link requests, file comments), and the counters the
// build already has (goals, artifacts). The page reads a list again only when its signature moved, a second after the frame that moved it; an idle Inbox
// asks nothing. A kind missing from the map (an older file, a failed read) keeps its old timer on the page.
func (h *SessionsHandler) inboxRevs(ctx context.Context, p *wsLocalPart) (map[string]string, string) {
	out := map[string]string{}
	if h.bs != nil {
		for k, v := range h.bs.InboxSignatures(ctx) {
			out[k] = v
		}
	}
	if h.db != nil {
		for k, v := range h.db.InboxSignatures(ctx) {
			out[k] = v
		}
	}
	if h.bs != nil {
		out["goals"] = goalsSignature(p.goals)
		hs := fnv.New64a()
		hs.Write([]byte(p.artifactsJSON))
		out["artifacts"] = strconv.FormatUint(hs.Sum64(), 36)
	}
	if len(out) == 0 {
		return nil, ""
	}
	b, _ := json.Marshal(out)
	return out, string(b)
}

// goalsSignature is the goals list's signature: every board's goals change counter, not the highest one. The counters are per board, so a goal that
// finishes on a board whose counter is below another board's moved nothing when the signature was the highest counter (task #24695: inbox_live_goal).
func goalsSignature(goals map[string]board.GoalsBrief) string {
	ids := make([]string, 0, len(goals))
	for id := range goals {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	hs := fnv.New64a()
	for _, id := range ids {
		hs.Write([]byte(id + "\x00" + strconv.FormatInt(goals[id].Seq, 10) + "\x00"))
	}
	return strconv.FormatUint(hs.Sum64(), 36) + ":" + strconv.Itoa(len(goals))
}
