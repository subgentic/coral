package routes

import (
	"context"

	"github.com/subgentic/coral/internal/board"
)

// Who typed each message of a chat (task #25364). A person's message to an agent is kept with its maker and the hash of its text (board.InputTextKey); the chat read puts the maker's opaque key on the message as "person",
// for the person at the dashboard only (an agent's read of a chat carries none). The match is by order, never by text alone, because two people can send the same words:
//   - for each text, the nth message of that text takes the nth recorded input of that text;
//   - when the window is the whole transcript the two counts must be equal; when it is a tail, its messages take the same number of the newest recorded inputs, and there must be at least as many;
//   - any text that does not fit that is left with no person (a held or lost input, a line typed raw in the terminal, a transcript cut short): no one is named rather than the wrong one.
//
// msgs is not changed: a message that gets a person is a copy.
func matchInputPersons(msgs []map[string]any, actors []board.RecordActor, whole bool) []map[string]any {
	byText := map[string][]string{} // text key -> the persons who sent it, oldest first
	for _, a := range actors {
		byText[a.Detail] = append(byText[a.Detail], a.Person)
	}
	var at map[string][]int // text key -> the window's indexes of it
	for i, m := range msgs {
		if m["type"] != "user" {
			continue
		}
		if notice, _ := m["coral_notice"].(bool); notice {
			continue
		}
		text, _ := m["content"].(string)
		if text == "" {
			continue
		}
		if at == nil {
			at = map[string][]int{}
		}
		k := board.InputTextKey(text)
		at[k] = append(at[k], i)
	}
	if len(at) == 0 {
		return msgs
	}
	out := msgs
	copied := false
	for k, idx := range at {
		persons := byText[k]
		m, c := len(idx), len(persons)
		if m == 0 || c == 0 || (whole && m != c) || m > c {
			continue
		}
		persons = persons[c-m:]
		for j, i := range idx {
			if persons[j] == "" {
				continue
			}
			if !copied {
				out = append([]map[string]any(nil), msgs...)
				copied = true
			}
			cp := make(map[string]any, len(msgs[i])+1)
			for key, v := range msgs[i] {
				cp[key] = v
			}
			cp["person"] = persons[j]
			out[i] = cp
		}
	}
	return out
}

// withInputPersons is matchInputPersons over a session's kept inputs, for a chat read by a person's dashboard; a read it cannot make leaves the messages as they were.
func (h *SessionsHandler) withInputPersons(ctx context.Context, session string, msgs []map[string]any, total int) []map[string]any {
	if h.bs == nil || session == "" || len(msgs) == 0 {
		return msgs
	}
	actors, err := h.bs.ActorsOf(ctx, "", board.ActorTerminalInput, session)
	if err != nil || len(actors) == 0 {
		return msgs
	}
	out := matchInputPersons(msgs, actors, total == len(msgs))
	keys := map[string]bool{}
	for _, m := range out {
		if k, _ := m["person"].(string); k != "" {
			keys[k] = true
		}
	}
	if len(keys) == 0 {
		return out
	}
	shown := h.personsShown(ctx, keys) // task #29611: the person's name and where they come from on the row itself, resolved now, so a rename shows on the next read
	for _, m := range out {
		if k, _ := m["person"].(string); k != "" { // a message with a person is a copy made by matchInputPersons: safe to add to
			if p, ok := shown[k]; ok {
				p.put(m)
			}
		}
	}
	return out
}
