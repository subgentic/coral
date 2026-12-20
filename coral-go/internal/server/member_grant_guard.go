package server

import (
	"context"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Codes of a request the owner's grant refuses (#20473, S2).
const (
	memberGrantEndedCode = "member_grant_ended"
	memberGrantLowCode   = "member_grant_too_low"
	memberGrantScopeCode = "member_grant_out_of_scope"
)

// grantRoute is the request a grant is checked against for its scope: nil to check the tier alone.
type grantRoute struct {
	method, path string
	viewOnly     bool               // set by memberGrantAllows: the person holds View grants and no Full one
	used         *board.MemberGrant // set by memberGrantAllows: the best live grant, the one that let the request through
}

// memberGrantTier is the most a grant gives, as a tunnel tier. A view grant reads; a full grant is the link's cap and no more, so it is as high as the cap lets it be (the lower of the two is
// taken by the caller, on every request).
func memberGrantTier(level string) tunnel.Mode {
	switch level {
	case board.MemberLevelFull:
		return tunnel.TierLaunch
	case board.MemberLevelView:
		return tunnel.TierView
	}
	return tunnel.TierNever // an unknown level gives nothing
}

// memberGrantAllows decides one request of a Hub person who has been given a grant: the person's best live grant, lowered by the link's cap now, must reach the tier the route needs. A person who
// never had a grant on the link is not decided here (the owner and the Hub's own roles are as before until the owner pin lands), but one whose grants were all ended, expired or whose link is no
// longer active gets nothing: ending a grant must close access, not hand the person back an unbounded one. Nothing is cached: the table and the link are read again on every request.
func memberGrantAllows(ctx context.Context, bs *board.Store, linkCap func(context.Context, string) (tunnel.Mode, bool), v cloud.Via, need tunnel.Tier, now time.Time, route *grantRoute) (ok bool, code string) {
	ok, code, err := memberGrantDecide(ctx, bs, linkCap, v, need, now, route)
	if err != nil {
		slog.Warn("[cloud] could not read a Hub person's access; the request is refused", "link", v.LinkID, "error", err)
	}
	return ok, code
}

// readMemberGrants reads a person's grants on a link; a test swaps it to make the read fail (task #28206).
var readMemberGrants = (*board.Store).MemberGrantsOfPerson

// memberGrantDecide is memberGrantAllows with the read error kept apart: err is set when the grant table could not be read, and then ok is false (a request is refused, fail closed). The sweeper uses
// the error to tell a table it cannot read from a person it has read and refuses (task #28206).
func memberGrantDecide(ctx context.Context, bs *board.Store, linkCap func(context.Context, string) (tunnel.Mode, bool), v cloud.Via, need tunnel.Tier, now time.Time, route *grantRoute) (ok bool, code string, err error) {
	if bs == nil || v.HubUser == "" {
		return true, "", nil
	}
	live, ever, err := readMemberGrants(bs, ctx, v.LinkID, v.HubUser, now)
	if err != nil {
		return false, memberGrantEndedCode, err
	}
	if !ever {
		return true, "", nil
	}
	if len(live) == 0 {
		return false, memberGrantEndedCode, nil
	}
	capMode, active := linkCap(ctx, v.LinkID)
	if !active {
		return false, memberGrantEndedCode, nil // the link is removed or revoked: a grant never outlives it
	}
	best := tunnel.TierNever
	full := false
	for _, g := range live {
		if t := memberGrantTier(g.Level); t > best {
			best = t
		}
		if g.Level == board.MemberLevelFull {
			full = true
		}
	}
	if tunnel.Lower(best, capMode) < need {
		return false, memberGrantLowCode, nil
	}
	// A person with only View grants reaches the closed View list, and only for a board they were given (V1, V4): the tier says what a route may do, the scope says whose it is. A Full grant is the whole computer.
	if route != nil {
		for i := range live {
			if route.used == nil || memberGrantTier(live[i].Level) > memberGrantTier(route.used.Level) {
				route.used = &live[i]
			}
		}
	}
	if !full && route != nil {
		route.viewOnly = true
		if !viewScopeAllows(live, route) {
			return false, memberGrantScopeCode, nil
		}
	}
	return true, "", nil
}

// viewScopeAllows is true when the request is on the View list and its board is the board of one of the person's live board grants. An agent-scope grant gives nothing here (that scope stays off, V5), and an empty or unknown
// scope gives nothing, never everything (B5).
func viewScopeAllows(live []board.MemberGrant, route *grantRoute) bool {
	b, ok := tunnel.ViewGrantBoard(route.method, route.path)
	if !ok {
		return false
	}
	for _, g := range live {
		if g.Level == board.MemberLevelView && g.ScopeKind == board.MemberScopeBoard && g.ScopeID != "" && g.ScopeID == b {
			return true
		}
	}
	return false
}

// MemberGrantGuard is the S2 check on every tunneled request: after the link stamp (so the pair is the connector's own) and before any route. A local request has no pair and is not touched. Cloud.Guard
// has already refused a route that is not in the table, so a route that classifies as never here is left to it.
func MemberGrantGuard(bs *board.Store, linkCap func(context.Context, string) (tunnel.Mode, bool)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			v, tunneled := cloud.ViaFrom(r.Context())
			if !tunneled {
				next.ServeHTTP(w, r)
				return
			}
			need := tunnel.Classify(r.Method, r.URL.Path, r.URL.RawQuery)
			if need == tunnel.TierNever {
				next.ServeHTTP(w, r)
				return
			}
			route := &grantRoute{method: r.Method, path: r.URL.Path}
			if ok, code := memberGrantAllows(r.Context(), bs, linkCap, v, need, time.Now(), route); !ok {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusForbidden)
				msg := "the access you were given has ended"
				if code == memberGrantLowCode || code == memberGrantScopeCode {
					msg = "the access you were given does not include this"
				}
				_, _ = w.Write([]byte(`{"error":"` + msg + `","code":"` + code + `"}`))
				return
			}
			noteGrantUse(r.Context(), bs, route.used)
			if route.viewOnly { // a View person is answered by a typed shape of allowlisted fields (V2)
				r = r.WithContext(cloud.WithViewOnly(r.Context()))
			}
			next.ServeHTTP(w, r)
		})
	}
}

// memberGrantSweepEvery is how often the open streams of Hub people are checked against the grant table: a revoked or expired grant closes its streams within this long.
const memberGrantSweepEvery = 2 * time.Second

// memberGrantSweepMisses is how many sweeps in a row may fail to read the grant table before the open streams are ended anyway (Security, task #28206). One failed read (a busy database) used to end
// every open stream of every Hub person on the computer, the owner's included; a table that stays unreadable still fails closed within this many sweeps (6 s at memberGrantSweepEvery). Only a read
// ERROR is forgiven: a read that finds the grant ended ends its streams on that sweep, and a new request on a read error is refused as before.
const memberGrantSweepMisses = 3

// SweepOpenStreams asks, for every open stream of a Hub person, the same question a new request is asked (the grant table and the link's cap, read now), and ends the streams that no longer pass. It returns how many it
// ended. A person who never had a grant is not decided here, as for a request. A stream whose person's grants cannot be read is ended (fail closed): the sweeper's grace for a failed read is grantSweeper's.
func SweepOpenStreams(ctx context.Context, bs *board.Store, linkCap func(context.Context, string) (tunnel.Mode, bool), now time.Time) int {
	n, _ := sweepOpenStreams(ctx, bs, linkCap, now, true)
	return n
}

// sweepOpenStreams is one sweep. With failClosed false a stream whose person's grants could not be read is left open; readErr is the first read error of the sweep, whether or not it ended anything.
func sweepOpenStreams(ctx context.Context, bs *board.Store, linkCap func(context.Context, string) (tunnel.Mode, bool), now time.Time, failClosed bool) (ended int, readErr error) {
	for _, k := range tunnel.OpenStreamKeys() {
		if k.Need == tunnel.TierNever {
			continue
		}
		ok, _, err := memberGrantDecide(ctx, bs, linkCap, cloud.Via{LinkID: k.Link, HubUser: k.User}, k.Need, now, &grantRoute{method: k.Method, path: k.Path})
		if err != nil {
			if readErr == nil {
				readErr = err
			}
			if !failClosed {
				continue
			}
		}
		if !ok {
			n := tunnel.EndOpenStreams(k)
			ended += n
			slog.Info("[cloud] open streams of a Hub person were closed: their access ended", "link", k.Link, "streams", n)
		}
	}
	return ended, readErr
}

// grantSweeper counts the sweeps in a row that could not read the grant table (task #28206). A sweep that reads the table resets the count; until it reaches memberGrantSweepMisses the streams it could
// not decide stay open, and from then on every sweep that cannot read fails closed, until a read works again. The first failed read is logged once, not on every sweep.
type grantSweeper struct {
	misses int
}

func (g *grantSweeper) sweep(ctx context.Context, bs *board.Store, linkCap func(context.Context, string) (tunnel.Mode, bool), now time.Time) int {
	failClosed := g.misses+1 >= memberGrantSweepMisses
	n, err := sweepOpenStreams(ctx, bs, linkCap, now, failClosed)
	switch {
	case err == nil:
		if g.misses > 0 {
			slog.Info("[cloud] the Hub people's access can be read again", "failed_sweeps", g.misses)
		}
		g.misses = 0
	case g.misses == 0 && !failClosed:
		slog.Warn("[cloud] could not read the Hub people's access; their open streams stay open and are checked again on the next sweep", "error", err)
		g.misses++
	case g.misses+1 == memberGrantSweepMisses:
		slog.Warn("[cloud] still could not read the Hub people's access; their open streams were closed", "failed_sweeps", g.misses+1, "streams", n, "error", err)
		g.misses++
	default:
		g.misses++
	}
	return n
}

// RunMemberGrantSweeper sweeps every interval until ctx ends.
func RunMemberGrantSweeper(ctx context.Context, bs *board.Store, linkCap func(context.Context, string) (tunnel.Mode, bool), every time.Duration) {
	if bs == nil {
		return
	}
	t := time.NewTicker(every)
	defer t.Stop()
	var g grantSweeper
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			g.sweep(ctx, bs, linkCap, time.Now())
		}
	}
}

// firstUseSeen holds the grants whose first use this process has already noted, so the table is written once per grant and a request pays nothing more.
var firstUseSeen sync.Map

// noteGrantUse records the first use of a grant that let a request through (F5): the owner sees it in Needs you. A failure to record is logged and never refuses the request.
func noteGrantUse(ctx context.Context, bs *board.Store, g *board.MemberGrant) {
	if bs == nil || g == nil {
		return
	}
	if _, seen := firstUseSeen.LoadOrStore(g.GrantID, true); seen {
		return
	}
	if _, err := bs.NoteMemberGrantFirstUse(context.WithoutCancel(ctx), *g); err != nil {
		firstUseSeen.Delete(g.GrantID) // try again on the next request
		slog.Warn("[cloud] could not record the first use of a Hub person's access", "link", g.LinkID, "error", err)
	}
}
