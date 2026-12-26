package routes

import (
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/logparse"
)

// Who just sent input to an agent, told to every dashboard view of that agent (task #25364). A view is an open terminal socket; the event is a control frame of its own on each, {type: human_input, id, person, kind,
// at}, never in the terminal's bytes and never on an agent-facing read. It is sent BEFORE the input is written to the agent, so the echo that follows cannot arrive first; an input that is then held or refused is
// taken back with {type: human_input_void, id} (and a held one is announced again when it is typed). A key link watches and is told nothing.
type inputViews struct {
	mu sync.Mutex
	by map[string]map[*terminalStream]struct{}
}

func (v *inputViews) add(session string, t *terminalStream) (remove func()) {
	if session == "" {
		return func() {}
	}
	v.mu.Lock()
	if v.by == nil {
		v.by = map[string]map[*terminalStream]struct{}{}
	}
	if v.by[session] == nil {
		v.by[session] = map[*terminalStream]struct{}{}
	}
	v.by[session][t] = struct{}{}
	v.mu.Unlock()
	return func() {
		v.mu.Lock()
		delete(v.by[session], t)
		if len(v.by[session]) == 0 {
			delete(v.by, session)
		}
		v.mu.Unlock()
	}
}

func (v *inputViews) announce(session string, frame map[string]any) {
	v.mu.Lock()
	streams := make([]*terminalStream, 0, len(v.by[session]))
	for t := range v.by[session] {
		if !t.keyLink {
			streams = append(streams, t)
		}
	}
	v.mu.Unlock()
	for _, t := range streams {
		wsWriteJSON(t.ctx, t.conn, frame)
	}
}

// inputSession is the session id an input is kept under: the one the request names, else the one a name like claude-<id> carries.
func inputSession(name, sessionID string) string {
	if sessionID != "" {
		return sessionID
	}
	_, sid := logparse.ParseSessionName(name)
	return sid
}

// announceInput keeps who is about to send input to the session and tells every view of it. text is what is typed ("" for keys). kind is "typed" or "pressed". It returns the record's number, 0 when the sender is no
// person (an agent, or a Hub request the connector did not stamp): nothing is kept or sent then. actor is "Operator" at this computer.
func (h *SessionsHandler) announceInput(ctx context.Context, session, actor, text, kind string) int64 {
	if h.bs == nil || session == "" {
		return 0
	}
	id, person, err := h.bs.NoteInputActor(ctx, session, actor, text)
	if err != nil || id == 0 {
		return 0
	}
	frame := h.inputFrame(ctx, id, person, kind)
	h.inputViews.announce(session, frame)
	return id
}

// inputFrame is the human_input frame of one input: who and when, and (task #29611) who they are by the four Hub-safe fields, read from the stamped pair with one stored row and no directory scan.
func (h *SessionsHandler) inputFrame(ctx context.Context, id int64, person, kind string) map[string]any {
	frame := map[string]any{"type": "human_input", "id": id, "person": person, "kind": kind, "at": time.Now().UTC().Format(time.RFC3339Nano)}
	if person != "" {
		link, user := board.PersonLocal, ""
		if v, ok := board.ActionViaFrom(ctx); ok && v.LinkID != "" {
			link, user = v.LinkID, v.PersonID()
		}
		if p, ok := h.personShownOfPair(ctx, link, user); ok {
			p.put(frame)
		}
	}
	return frame
}

// voidInput takes an announced input back: it was held behind a prompt, refused or not delivered. Its record goes too, so it does not count as a writer.
func (h *SessionsHandler) voidInput(ctx context.Context, session string, id int64) {
	if h.bs == nil || id == 0 {
		return
	}
	_ = h.bs.ForgetInputActor(context.WithoutCancel(ctx), id)
	h.inputViews.announce(session, map[string]any{"type": "human_input_void", "id": id})
}

// inputActorFor is who a person's typed input is from, for its record: a server collaborator by their own id (task #28710, never "Operator"), anyone else as before. A request through a Hub is
// recorded by its (link, Hub person) pair whatever this label says; the label is what a local request falls back to.
func inputActorFor(r *http.Request) string {
	if id, ok := collabCaller(r); ok {
		return "collab:" + id
	}
	return "Operator"
}
