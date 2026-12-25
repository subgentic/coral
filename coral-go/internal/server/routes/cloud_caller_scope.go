package routes

import (
	"net/http"
	"sort"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
)

// callerScope is which boards a request may read people and record actors of (task #29404, Security's SHOULD on #29398): the person at this computer's dashboard and a Hub person whose link role is the
// whole computer read all of them; a Hub person who holds only board grants reads the boards of those grants; a Hub guide reads the grant's board; a verified server collaborator (the owner invited them to this computer) reads all of them (task #29454). The member-grant guard already refuses a View-only
// person on these two routes (they are not on the View list); this is the second, own check of the handler, so a route that is later added to a list does not leak other teams' people.
type callerScope struct {
	all    bool
	boards map[string]bool
}

func (c callerScope) has(board string) bool { return c.all || (board != "" && c.boards[board]) }

func (c callerScope) list() []string {
	out := make([]string, 0, len(c.boards))
	for b := range c.boards {
		out = append(out, b)
	}
	sort.Strings(out)
	return out
}

// callerScopeOf reads the scope of a request. ok is false when it could not be read (the grant table): the caller answers with a refusal, never with everything.
func (h *CloudHandler) callerScopeOf(r *http.Request) (sc callerScope, ok bool) {
	if _, collab := collabCaller(r); collab { // task #29454 ("server_collab_people/1"): a verified server collaborator, stamped by the connector with a current epoch, reads the whole computer's people, whatever grants they hold, held or never had
		return callerScope{all: true}, true
	}
	if g, isGuide := guideOf(r); isGuide {
		return callerScope{boards: map[string]bool{g.Board: g.Board != ""}}, true
	}
	v, tunneled := cloud.ViaFrom(r.Context())
	if !tunneled || v.HubUser == "" || h.bs == nil { // this computer's dashboard, or a link's own role (no Hub person behind it): the whole computer, as before
		return callerScope{all: true}, true
	}
	live, ever, err := h.bs.MemberGrantsOfPerson(r.Context(), v.LinkID, v.HubUser, time.Now())
	if err != nil {
		return callerScope{}, false
	}
	if !ever {
		return callerScope{all: true}, true // never given a grant: the link's own role decides, as for every other route
	}
	sc = callerScope{boards: map[string]bool{}}
	for _, g := range live {
		switch {
		case g.Level == board.MemberLevelFull:
			return callerScope{all: true}, true
		case g.Level == board.MemberLevelView && g.ScopeKind == board.MemberScopeBoard && g.ScopeID != "":
			sc.boards[g.ScopeID] = true
		case g.Level == board.MemberLevelView && g.ScopeKind == board.MemberScopeAgent && g.BoardID != "":
			sc.boards[g.BoardID] = true
		}
	}
	return sc, true // a person whose grants have all ended has no boards: nothing but themselves
}
