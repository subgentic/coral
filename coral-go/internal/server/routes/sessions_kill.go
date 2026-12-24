package routes

import (
	"context"
	"errors"
	"log"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/store"
)

// Kill terminates a tmux session.
// POST /api/sessions/live/{name}/kill
func (h *SessionsHandler) Kill(w http.ResponseWriter, r *http.Request) {
	defer h.kickWS() // the feed shows the change now, not on the next tick
	name := chi.URLParam(r, "name")
	var body struct {
		AgentType string `json:"agent_type"`
		SessionID string `json:"session_id"`
	}
	decodeJSON(r, &body)
	if namesNoSession(name, body.SessionID) {
		writeSessionIDRequired(w)
		return
	}
	// The row the session id names, read once and BEFORE anything changes (task #28939 item 5.1). The route name must be that agent's: a mismatched pair used to remove one agent's row and end another's terminal. Row gone (the terminal may still be there), sleeping and stopped rows all go on as before.
	var found *store.LiveSession
	if body.SessionID != "" {
		if ls, err := h.ss.GetLiveSession(r.Context(), body.SessionID); err == nil && ls != nil {
			found = ls
		}
	}
	if found != nil && !killNameMatches(found, name) {
		slog.Warn("kill refused: the name is not the session's", "session_id", body.SessionID, "route_name", name, "stored_name", found.AgentName)
		writeError(w, http.StatusConflict, "session_target_mismatch", errSessionTargetMismatch)
		return
	}
	if _, ok := collabCaller(r); ok { // a server collaborator may end any agent on the server; the creator is kept in the Activity row (#28585)
		team := ""
		if found != nil && found.BoardName != nil {
			team = *found.BoardName
		}
		noteCollabAction("kill", body.SessionID, team, name, collabCreator(r, h.bs, "session", body.SessionID, team), r)
	}

	slog.Info("killing agent", "agent_name", name, "session_id", body.SessionID, "agent_type", body.AgentType)
	h.modelSwitches.end(body.SessionID, "The agent was ended before the change was confirmed.") // a pending model or level switch does not outlive it (#6219)
	h.stopOpencode(body.SessionID)                                                              // an opencode agent's server ends with it

	// Use a background context for DB operations so they complete even if
	// the HTTP request context is cancelled (e.g., during tmux command failures).
	bgCtx := context.Background()

	// Look up the live session before deleting so we can clean up board/worktree state
	var boardName, sessionWorkdir string
	var wasSleeping, sessionFound bool
	var worktreePathForCleanup, worktreeRepoForCleanup string
	if body.SessionID != "" {
		if ls, err := h.ss.GetLiveSession(bgCtx, body.SessionID); err == nil && ls != nil {
			sessionFound = true
			sessionWorkdir = ls.WorkingDir
			if ls.BoardName != nil {
				boardName = *ls.BoardName
			}
			wasSleeping = ls.IsSleeping == 1
			if ls.WorktreePath != nil {
				worktreePathForCleanup = *ls.WorktreePath
			}
			if ls.WorktreeRepo != nil {
				worktreeRepoForCleanup = *ls.WorktreeRepo
			}
		}
	}

	snapshotDir := sessionWorkdir
	if snapshotDir == "" && body.SessionID != "" && body.AgentType != at.Terminal {
		snapshotDir = h.resolveGitRoot(bgCtx, "", "", body.SessionID)
	}

	// Mark the team member as stopped (if this session belongs to a team)
	if body.SessionID != "" && h.teamStore != nil {
		if member, err := h.teamStore.GetMemberBySessionID(bgCtx, body.SessionID); err == nil && member != nil {
			h.teamStore.UpdateMemberStatus(bgCtx, member.ID, "stopped", member.SessionID)
		}
	}

	// Unregister from DB BEFORE killing the tmux/pty session.
	// This ordering is critical: KillSession may hang or take a long time
	// (e.g., if the tmux socket is in a bad state), and we must ensure the
	// DB row is removed so sleeping sessions don't reappear on server restart.
	if body.SessionID != "" {
		h.chatMeta.forget(body.SessionID)
		if err := h.ss.UnregisterLiveSession(bgCtx, body.SessionID); err != nil {
			log.Printf("[kill] failed to unregister session %s: %v", body.SessionID, err)
		}
		h.forgetInstructionPictures(bgCtx, body.SessionID) // its instructions' pictures go with it (#20768)
	}

	h.kickWS() // the list drops the row now, not when the terminal and the worktree are done (#15370)

	// Snapshot the checkout before removing an owned worktree. A snapshot failure
	// is reported but does not make agents in non-git directories impossible to
	// terminate. It runs after the row is gone (#15370): a diff of a big checkout takes seconds, and the
	// person's list should not wait for it. Its folder is read first, from the row, which is gone by then.
	changesArtifact := ""
	artifactError := ""
	if body.SessionID != "" && body.AgentType != at.Terminal {
		artifactCtx, cancel := context.WithTimeout(bgCtx, 30*time.Second)
		if path, err := h.persistSessionChanges(artifactCtx, body.SessionID, snapshotDir); errors.Is(err, errNoGitCheckout) {
			slog.Info("no changes artifact: the session's folder isn't a git checkout", "session_id", body.SessionID)
		} else if err != nil {
			artifactError = changesArtifactProblem
			slog.Warn("persist session changes artifact failed", "session_id", body.SessionID, "error", err)
		} else {
			changesArtifact = path
		}
		cancel()
	}

	// Clear board pause state if no sleeping sessions remain.
	// The board is paused during sleep, so we must unpause when either:
	// (a) all sessions are gone, or
	// (b) only awake sessions remain (sleeping agents were killed).
	if boardName != "" && h.boardHandler != nil {
		remaining, _ := h.ss.CountBoardSessions(bgCtx, boardName)
		if remaining == 0 {
			h.boardHandler.SetPaused(boardName, false)
			if wasSleeping {
				log.Printf("[kill] cleared board pause state for sleeping board %q (no remaining sessions)", boardName)
			}
		} else if wasSleeping {
			// There are remaining sessions but we just killed a sleeping one.
			// Check if any sleeping sessions are left; if not, unpause.
			var sleepingCount int
			allSessions, _ := h.ss.GetAllLiveSessions(bgCtx)
			for _, ls := range allSessions {
				if ls.BoardName != nil && *ls.BoardName == boardName && ls.IsSleeping == 1 {
					sleepingCount++
				}
			}
			if sleepingCount == 0 {
				h.boardHandler.SetPaused(boardName, false)
				log.Printf("[kill] cleared board pause state for board %q (no sleeping sessions remain, %d awake)", boardName, remaining)
			}
		}
	}

	// Clean up board state file so it doesn't accumulate over time
	removeBoardStateFile(name, h.cfg)

	// Clean up temp files (system prompts, settings, action prompts): only a session that was
	// live, by its own id (#3598).
	if sessionFound {
		agent.CleanupTempFiles(body.SessionID)
	}
	// A Hermes agent's home goes after its process is ended, not while it still runs: Hermes writes to its state.db until it exits, and a removal that raced that write left the folder behind (#11936).
	dropHermesHome := func() {
		if sessionFound {
			h.removeHermesHome(body.AgentType, boardName, body.SessionID)
		}
	}

	// Sleeping agents have no tmux session (it was terminated when they were
	// put to sleep). Skip all tmux operations — calling KillSession here
	// risks the fuzzy FindPane fallback matching a different agent's session.
	if wasSleeping {
		dropHermesHome() // no process to wait for
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "changes_artifact": changesArtifact, "changes_artifact_error": artifactError})
		return
	}

	// Kill tmux/pty session for awake agents
	if err := h.terminal.KillSession(r.Context(), name, body.AgentType, body.SessionID); err != nil && !errors.Is(err, ptymanager.ErrTerminalGone) {
		// The row is already gone (above), so it cannot be put back: its agent token is revoked and the orphan sweep (background killOrphans, two minutes after a row is marked stopped) ends a process that is still
		// running. Say so instead of "ok": nothing below (its Hermes home, its worktree) is touched while the process may still be using it (#15431, Security's INFO on #15370).
		slog.Warn("kill: the agent's terminal did not end", "session_id", body.SessionID, "error", err)
		writeErrorWith(w, http.StatusInternalServerError, "Stop failed: the agent's terminal did not end. Coral ends it again within a few minutes.", map[string]any{"ok": false})
		return
	}
	dropHermesHome()

	// Clean up git worktree if this was the last session using it, unless something in it is unsaved (#6701)
	resp := map[string]any{"ok": true, "changes_artifact": changesArtifact, "changes_artifact_error": artifactError}
	if worktreePathForCleanup != "" && worktreeRepoForCleanup != "" {
		// Check if any remaining sessions use this worktree
		remaining, _ := h.ss.CountSessionsWithWorktree(bgCtx, worktreePathForCleanup)
		if remaining == 0 {
			resp["worktree"] = h.removeOwnedWorktree(bgCtx, "kill", worktreeRepoForCleanup, worktreePathForCleanup, h.teamBranchOf(worktreePathForCleanup))
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// putSubscriptionBack returns a board subscription to the session it was on, when a launch failed
// after the subscription had moved to the session that was to start (restart and resume move it
// first, so the new process's first request is a member's). sub is the subscription as it was
// before the move; nil is nothing to put back.
func (h *SessionsHandler) putSubscriptionBack(ctx context.Context, sub *board.Subscriber) {
	if sub == nil || h.bs == nil {
		return
	}
	if _, err := h.bs.Subscribe(ctx, sub.Project, sub.SubscriberID, sub.JobTitle, sub.SessionName,
		sub.OriginServer, sub.ReceiveMode, sub.CanPeek == 1); err != nil {
		log.Printf("[launch] putting %s back on its board %s after a failed launch: %v", sub.SessionName, sub.Project, err)
		return
	}
	writeBoardStateFile(sub.SessionName, sub.Project, sub.JobTitle, h.cfg)
}

// killNameMatches reports whether the route name is the one of the live row it kills: the stored agent name or the canonical terminal name (type-<id>), the two spellings validateExactLiveTarget accepts. Task #28939 item 5.1.
func killNameMatches(ls *store.LiveSession, name string) bool {
	return name == ls.AgentName || name == naming.SessionName(ls.AgentType, ls.SessionID)
}
