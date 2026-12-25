package routes

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"sort"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/safefs"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/timefmt"
	"github.com/subgentic/coral/pkg/tunnel"
)

// The pending reviews of the Hub owner's feed (task #29311, coral-hub #29308): /ws/coral tells the owner's Hub which reviews wait for them, so the Hub can notify them, as
//
//	"pending_reviews": {"v": 1, "state": "ok", "items": [{"key": "pr_…", "at": "2026-12-25T01:02:03Z"}], "truncated": false}
//
// It is the whole list each time (a snapshot that replaces the last one): in the first frame (coral_update), and in a coral_diff whenever it differs from the one this connection was
// last sent, also when nothing else changed. A key that is in no later snapshot is a review that no longer waits on the Operator (decided, ignored, superseded, untagged, or sent back for changes). A coral_update without the key is a Coral that does not send it (an
// older one, or a connection that is not the owner's); a coral_diff without it says nothing changed.
//
// state is "ok", or "unavailable" when the list could not be read (items is then empty and says nothing). truncated says the list is not all of it: more than pendingReviewsMax wait, or
// one waits with no sent time; the Hub treats that as unavailable.
//
// An item is a key and a time, nothing else: no name, text, path, board, sender, file id or link. The key is a keyed hash (HMAC-SHA256 with a secret that never leaves this computer) of
// the board, the file and the time it was sent, so it cannot be turned back into any of them, it is the same on every connection and after a restart, and a file sent again for a new
// round gets a new one.
//
// It goes to the owner alone, through the connector: on the owner's own connection, and on the Hub's background feed for the owner of a personal computer (pendingReviewsBackgroundFeed). Not to a server collaborator, a guide or any other Hub user, not to a ?feed=hub connection that did not come through the tunnel,
// not to a dashboard and not to an agent. A connection whose owner cannot be told gets no key at all.

// pendingReviewsMax bounds the items of one snapshot.
const pendingReviewsMax = 256

const pendingReviewKeyFile = "pending_review_key"

type pendingReviewItem struct {
	Key string `json:"key"`
	At  string `json:"at"`
}

type pendingReviews struct {
	V         int                 `json:"v"`
	State     string              `json:"state"`
	Items     []pendingReviewItem `json:"items"`
	Truncated bool                `json:"truncated"`
}

func pendingReviewsUnavailable() pendingReviews {
	return pendingReviews{V: 1, State: "unavailable", Items: []pendingReviewItem{}}
}

// pendingReviewsOwner reports whether the connection is the Hub owner's own, through this process's connector. Anything else, and anything uncertain, is false.
func pendingReviewsOwner(r *http.Request) bool {
	if _, agent := VerifiedSession(r.Context()); agent {
		return false
	}
	if !cloud.TunneledAuthentic(r) {
		return false
	}
	if _, guide := guideOf(r); guide {
		return false
	}
	if marks := r.Header.Values(tunnel.HubOwnerFeedHeader); len(marks) != 0 {
		return len(marks) == 1 && marks[0] == "1" && pendingReviewsBackgroundFeed(r) // a mark that is not exactly the connector's gets nothing, on either path
	}
	id := hubOwnerRequest(r)
	return id.IsActualOwner() && (!id.Team || id.TeamOwner)
}

// pendingReviewsIdentityHeaders are the headers that say who a tunnelled request is for: the background feed carries none of them.
var pendingReviewsIdentityHeaders = []string{
	tunnel.HubUserHeader, tunnel.HubRoleHeader, tunnel.HubOrgHeader, tunnel.HubTeamRoleHeader, tunnel.HubUserIDHeader,
	tunnel.HubGuideBoardHeader, tunnel.HubGuideLabelHeader, tunnel.HubGuideSinceHeader,
	tunnel.HubServiceHeader, tunnel.HubAskServerHeader, tunnel.HubAskBoardHeader,
	tunnel.HubServerCollabHeader, tunnel.HubCollabEpochHeader, tunnel.ActorHeader,
}

// pendingReviewsBackgroundFeed reports whether a request the connector marked as the Hub's background feed for the owner (task #29318, pkg/tunnel/hubownerfeed.go) is given the list: exactly
// /ws/coral?feed=hub, no identity of any kind, through the Hub this computer is enrolled to (not an added link: the connector's own stamp of the link says which), on a personal computer
// with an owner label recorded. A team's or an organisation's computer, and a record or a label that cannot be read, get nothing. The caller has checked the connector's stamp and the mark.
// This is not an owner: nothing else reads the mark, and every owner check (hubOwnerRequest, IsActualOwner) answers no for this connection.
func pendingReviewsBackgroundFeed(r *http.Request) bool {
	if r.URL.Path != tunnel.OwnerFeedPath || r.URL.RawQuery != tunnel.OwnerFeedQuery {
		return false
	}
	for _, n := range pendingReviewsIdentityHeaders {
		if len(r.Header.Values(n)) != 0 {
			return false
		}
	}
	if routekit.ViaAddedLink(r.Context()) {
		return false
	}
	if routekit.MachineIsTeam(r.Context(), routekit.HubOwnerRecord) {
		return false
	}
	return routekit.OwnerLabelRecordedWith(r, routekit.HubOwnerLabel)
}

// pendingReviewKey is the opaque key of one occurrence: a keyed hash of the board, the file and the sent time, each with its length so no two triples share an input.
func pendingReviewKey(secret []byte, boardID, hexID, at string) string {
	m := hmac.New(sha256.New, secret)
	var n [8]byte
	for _, s := range []string{boardID, hexID, at} {
		binary.BigEndian.PutUint64(n[:], uint64(len(s)))
		m.Write(n[:])
		m.Write([]byte(s))
	}
	return "pr_" + hex.EncodeToString(m.Sum(nil)[:16])
}

// pendingReviewsOf makes the snapshot of rows: a row with no readable sent time has no item and makes the list truncated.
func pendingReviewsOf(secret []byte, rows []board.PendingReviewRow, more bool) pendingReviews {
	out := pendingReviews{V: 1, State: "ok", Items: make([]pendingReviewItem, 0, len(rows)), Truncated: more}
	for _, r := range rows {
		at, err := time.Parse(timefmt.Layout, r.At)
		if err != nil {
			out.Truncated = true
			continue
		}
		out.Items = append(out.Items, pendingReviewItem{Key: pendingReviewKey(secret, r.Board, r.Hex, r.At), At: at.UTC().Format(time.RFC3339)})
	}
	sort.Slice(out.Items, func(i, j int) bool { // by time, then by key: the order says nothing of the boards or the files
		if out.Items[i].At != out.Items[j].At {
			return out.Items[i].At < out.Items[j].At
		}
		return out.Items[i].Key < out.Items[j].Key
	})
	return out
}

// pendingReviewSecret reads the key's secret from the data folder, making it the first time (32 random bytes, readable by Coral's user only). The file is opened inside the folder, never through a link.
func pendingReviewSecret(dir string) ([]byte, error) {
	if dir == "" {
		return nil, errors.New("no data folder")
	}
	root, err := safefs.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	for range 2 {
		if b, err := root.ReadFile(pendingReviewKeyFile, 32); err == nil {
			if len(b) != 32 {
				return nil, errors.New("the pending review key is not 32 bytes")
			}
			return b, nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		b := make([]byte, 32)
		if _, err := rand.Read(b); err != nil {
			return nil, err
		}
		f, err := root.CreateNew(pendingReviewKeyFile, 0o600)
		if errors.Is(err, os.ErrExist) {
			continue // another connection made it: read theirs
		}
		if err != nil {
			return nil, err
		}
		_, werr := f.Write(b)
		if cerr := f.Close(); werr == nil {
			werr = cerr
		}
		if werr != nil {
			root.Remove(pendingReviewKeyFile)
			return nil, werr
		}
		return b, nil
	}
	return nil, errors.New("the pending review key could not be made")
}

// pendingReviewsNow is the snapshot now and its JSON (what a connection compares with the one it was last sent). Any failure is "unavailable", never an empty "ok".
func (h *SessionsHandler) pendingReviewsNow(ctx context.Context) (pendingReviews, string) {
	snap := pendingReviewsUnavailable()
	if h.bs != nil && h.cfg != nil {
		secret := h.pendingKey.Load()
		if secret == nil {
			if b, err := pendingReviewSecret(h.cfg.CoralDir()); err == nil {
				h.pendingKey.CompareAndSwap(nil, &b)
				secret = h.pendingKey.Load()
			}
		}
		if secret != nil {
			ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			rows, more, err := h.bs.PendingReviewRows(ctx, pendingReviewsMax)
			cancel()
			if err == nil {
				snap = pendingReviewsOf(*secret, rows, more)
			}
		}
	}
	b, _ := json.Marshal(snap)
	return snap, string(b)
}
