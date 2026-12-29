package routes

import (
	"context"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// A person as a chat row and a live input frame show them (task #29611, Hub #382364, design #29609): four optional fields next to "person", the Hub-safe subset of what GET /api/people gives a Hub viewer.
//
//	person_name  the display name; absent when the person has none, or the stored one no longer passes the name rules (board.ValidDisplayName)
//	person_from  a fixed text of the person's kind, never a link's label: "this computer", "self-hosted" or "Coral Hub"
//	person_kind  local, self-hosted or coral-hub
//	person_n     the person's number on their Hub, in the order they first appeared (absent for the person at this computer; absent on a live frame, which does not scan the directory)
//
// Never an email, a hub_user label, a link id, the stamp, who gave the name, a time or a text hash. A person whose kind is not one of the three (a link that was removed) gets none of the four: the reader
// falls back to "Operator".

// fromOfKind is the fixed text person_from carries for a kind; "" for any other kind.
func fromOfKind(kind string) string {
	switch kind {
	case personKindLocal:
		return "this computer"
	case personKindSelfHosted:
		return "self-hosted"
	case personKindCoralHub:
		return "Coral Hub"
	}
	return ""
}

// personShown is one person as the four fields say.
type personShown struct {
	Name, Kind string
	N          int
}

// displayName is the name to show for a stored one: "" when there is none or it may no longer be shown.
func displayName(name string) string {
	if board.ValidDisplayName(name) {
		return name
	}
	return ""
}

// put sets the fields on a message or a frame; nothing when the kind is unknown.
func (p personShown) put(m map[string]any) {
	from := fromOfKind(p.Kind)
	if from == "" {
		return
	}
	if p.Name != "" {
		m["person_name"] = p.Name
	}
	m["person_from"], m["person_kind"] = from, p.Kind
	if p.N > 0 {
		m["person_n"] = p.N
	}
}

// linkKindsOf reads the links, as the people read does: the Hub's address says whether it is Coral Hub. Set with the link store; tests set it too.
var linkKindsOf = func(context.Context) (map[string]store.CloudLink, error) { return nil, nil }

var linkKindsMu sync.Mutex

func setLinkKindsOf(f func(context.Context) (map[string]store.CloudLink, error)) {
	linkKindsMu.Lock()
	linkKindsOf = f
	linkKindsMu.Unlock()
}

func linkKinds(ctx context.Context) map[string]store.CloudLink {
	linkKindsMu.Lock()
	f := linkKindsOf
	linkKindsMu.Unlock()
	m, err := f(ctx)
	if err != nil {
		return nil
	}
	return m
}

func kindOfLink(l store.CloudLink) string {
	_, kind := linkFrom(l)
	return kind
}

// personsShown resolves the distinct person keys of a chat window with one read of the directory (the order the people read uses, so person_n is the number it gives). A key that is not found, or whose link is gone, is
// left out.
func (h *SessionsHandler) personsShown(ctx context.Context, keys map[string]bool) map[string]personShown {
	return personsShownOf(ctx, h.bs, keys)
}

// personsShownOf is personsShown over a store, for a handler that is not the sessions one (the Activity read, task #29968).
func personsShownOf(ctx context.Context, bs *board.Store, keys map[string]bool) map[string]personShown {
	out := map[string]personShown{}
	if bs == nil || len(keys) == 0 {
		return out
	}
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).UTC().Format(time.RFC3339)
	ps, err := bs.HubPeopleAll(ctx, today)
	if err != nil {
		return out
	}
	links := linkKinds(ctx)
	perLink := map[string]int{}
	for _, p := range ps {
		if p.LinkID == board.PersonLocal {
			if keys[board.PersonLocal] {
				out[board.PersonLocal] = personShown{Name: displayName(p.Name), Kind: personKindLocal}
			}
			continue
		}
		l, ok := links[p.LinkID]
		if !ok {
			continue
		}
		perLink[p.LinkID]++
		key, err := bs.PersonKey(ctx, p.LinkID, p.HubUser)
		if err != nil || !keys[key] {
			continue
		}
		out[key] = personShown{Name: displayName(p.Name), Kind: kindOfLink(l), N: perLink[p.LinkID]}
	}
	return out
}

// personShownOfPair is one person by their stamped pair, for a live frame: one stored row and the link, no scan (so no number).
func (h *SessionsHandler) personShownOfPair(ctx context.Context, linkID, hubUser string) (personShown, bool) {
	if h.bs == nil {
		return personShown{}, false
	}
	name, _, err := h.bs.HubPersonRow(ctx, linkID, hubUser)
	if err != nil {
		return personShown{}, false
	}
	if linkID == "" || linkID == board.PersonLocal {
		return personShown{Name: displayName(name), Kind: personKindLocal}, true
	}
	l, ok := linkKinds(ctx)[linkID]
	if !ok {
		return personShown{}, false
	}
	return personShown{Name: displayName(name), Kind: kindOfLink(l)}, true
}
