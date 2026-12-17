package routes

import (
	"context"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/store"
)

// teamLaunchNoticeWindow is how long a linked team's start stays a Needs you notice, as a new device key does.
const teamLaunchNoticeWindow = 24 * time.Hour

func agentCount(n int) string {
	if n == 1 {
		return "1 agent"
	}
	return strconv.Itoa(n) + " agents"
}

// sameWorkDir reports whether two working directories are one folder, however each was spelled (a symlink, another letter case). When either cannot be read, only the same words are.
func sameWorkDir(a, b string) bool {
	if a == b {
		return true
	}
	ai, aerr := os.Stat(a)
	bi, berr := os.Stat(b)
	return aerr == nil && berr == nil && os.SameFile(ai, bi)
}

// TeamLaunchNoticeItems lists one notice for each linked team a seat started lately (#27315): who started it, how many agents it has, its folder, and whether another team already works there.
func TeamLaunchNoticeItems(bs *board.Store, ss *store.SessionStore, now func() time.Time) func(ctx context.Context) ([]NeedsYouItem, error) {
	return func(ctx context.Context) ([]NeedsYouItem, error) {
		children, err := bs.TeamChildrenSince(ctx, now().Add(-teamLaunchNoticeWindow))
		if err != nil || len(children) == 0 {
			return nil, err
		}
		sessions, err := ss.GetAllLiveSessions(ctx)
		if err != nil {
			return nil, err
		}
		var items []NeedsYouItem
		for _, c := range children {
			seat, folder, members := "The Orchestrator", "", 0
			for _, s := range sessions {
				if s.SessionID == c.SeatSession {
					if name := ptr.Value(s.DisplayName); name != "" {
						seat = name
					}
				}
				if ptr.Value(s.BoardName) == c.Child && s.IsArchived != 1 {
					members++
					folder = s.WorkingDir
				}
			}
			if members == 0 {
				continue
			}
			shared := false
			for _, s := range sessions {
				if b := ptr.Value(s.BoardName); b != "" && b != c.Child && s.IsArchived != 1 && sameWorkDir(s.WorkingDir, folder) {
					shared = true
					break
				}
			}
			detail := "Folder: " + strings.Join(strings.Fields(clitext.Clean(folder)), " ")
			if shared {
				detail += " (another team already works here)"
			}
			items = append(items, NeedsYouItem{Kind: "team_launch", Line: needsYouLine(orchName(seat) + " on " + bs.BoardLabel(ctx, c.Parent) + " started the team " + bs.BoardLabel(ctx, c.Child) + " (" + agentCount(members) + ") and linked them"), From: needsYouLine(bs.BoardLabel(ctx, c.Child)), Detail: detail,
				Team: c.Child, ID: "team_launch:" + c.Child + ":" + c.At, At: needsYouTime(c.At)})
		}
		return items, nil
	}
}
