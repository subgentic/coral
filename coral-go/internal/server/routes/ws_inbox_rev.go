package routes

import (
	"context"
	"encoding/json"
	"hash/fnv"
	"strconv"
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
	var goalsSeq int64
	for _, g := range p.goals {
		if g.Seq > goalsSeq {
			goalsSeq = g.Seq
		}
	}
	if h.bs != nil {
		out["goals"] = strconv.FormatInt(goalsSeq, 10) + ":" + strconv.Itoa(len(p.goals))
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
