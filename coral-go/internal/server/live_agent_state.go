package server

import (
	"context"
	"time"

	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/sessionstate"
	"github.com/subgentic/coral/internal/store"
)

// agentStateReader is the part of the stores the Coral Live agent state reads.
type agentStateReader struct {
	sessionOf func(ctx context.Context, subscriberID string) (sessionID string, ok bool)
	row       func(ctx context.Context, sessionID string) (store.LiveSessionState, bool, error)
	events    func(ctx context.Context, sessionID string) []sessionstate.Event
}

// liveAgentState is what Coral Live shows of one agent: asleep or archived from its session row, and working or waiting from its hook events (the same derivation the health rules use). An agent with no session
// or no event is idle, as before the wiring (audit 6.4: SetAgentState had no caller, so every agent read as idle).
func (a agentStateReader) state(subscriberID string) live.AgentState {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	sid, ok := a.sessionOf(ctx, subscriberID)
	if !ok || sid == "" {
		return live.AgentState{}
	}
	var st live.AgentState
	row, found, err := a.row(ctx, sid)
	if err == nil && found {
		st.Sleeping, st.Archived = row.Sleeping, row.Archived
	}
	if st.Sleeping || st.Archived {
		return st
	}
	if evs := a.events(ctx, sid); len(evs) > 0 {
		d := sessionstate.Derive(sessionstate.Input{Events: evs, StalenessSeconds: time.Since(evs[len(evs)-1].At).Seconds()})
		st.Working, st.Waiting = d.Working, d.NeedsInput
	}
	return st
}

// liveAgentStateOf wires the reader to the server's stores.
func (s *Server) liveAgentStateOf() func(string) live.AgentState {
	sessions, tasks := store.NewSessionStore(s.db), store.NewTaskStore(s.db)
	return agentStateReader{
		sessionOf: func(ctx context.Context, id string) (string, bool) {
			sub, err := s.boardStore.GetSubscription(ctx, id)
			if err != nil || sub == nil {
				return "", false
			}
			if sub.SessionName != "" {
				return naming.SessionIDFromName(sub.SessionName), true
			}
			return sub.SessionID, true
		},
		row: sessions.LiveSessionStateByID,
		events: func(ctx context.Context, sid string) []sessionstate.Event {
			byID, err := tasks.GetSessionStateEvents(ctx, []string{sid})
			if err != nil {
				return nil
			}
			var out []sessionstate.Event
			for _, ev := range byID[sid] {
				out = append(out, ev.StateEvent())
			}
			return out
		},
	}.state
}
