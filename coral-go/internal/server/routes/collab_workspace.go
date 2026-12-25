package routes

import (
	"context"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/coralnames"
	"github.com/subgentic/coral/internal/gitutil"
)

// What a server collaborator may do with a launch beyond the computer's defaults ("server_collab_workspace/1", task #29436, Hub #29389 Slice F1; Operator and Security Reviewer: it inherits the Launch grant, no
// switch of its own, and every host trust boundary of collab_launch.go stays):
//
//  1. Make a team (a launch that names a new board) and relabel an old one to free its name (rename_old_board), while the boards table holds fewer than collabMaxBoards rows. The count is the table's, read by the
//     insert itself (board.CreateBoardCapped), never anything the request says.
//  2. Start in a managed git worktree: new_worktree for one agent, worktree and base_branch for a team. The base must be an existing local branch (git for-each-ref), the folder is Coral's own pick (never a path
//     the body gives), and at most collabMaxWorktrees worktrees stand, counted from the teams table and from git's own list. checkout_branch stays refused: it moves a folder of the host.
//  3. Name skills that are installed and approved, by id (the same check as the owner's launch: GetApprovedSkill); nothing is uploaded or installed.
//
// Each is part of the launch's own Activity row (collab:<id>), whose note says what was made.
// collabWorktreeKind is the kind of the launch row of a worktree.
const collabWorktreeKind = "worktree"

const (
	collabMaxBoards    = 20
	collabMaxWorktrees = 5
)

// collabFacts is what one collaborator's launch made, filled by the helpers it passes through and read when the launch's Activity row is noted. Nil for anyone else.
type collabFacts struct {
	createdTeam bool
	renamedFrom string
	renamedTo   string
	worktree    string
	skills      int
}

type collabFactsKey struct{}

// withCollabFacts is r with a collabFacts in its context when the caller is a server collaborator, and r itself for anyone else.
func withCollabFacts(r *http.Request) (*http.Request, *collabFacts) {
	if _, ok := collabCaller(r); !ok {
		return r, nil
	}
	f := &collabFacts{}
	return r.WithContext(context.WithValue(r.Context(), collabFactsKey{}, f)), f
}

func collabFactsOf(r *http.Request) *collabFacts {
	f, _ := r.Context().Value(collabFactsKey{}).(*collabFacts)
	return f
}

// note is the Activity row's note: what the launch made beyond the agent or team itself, "" for nothing.
func (f *collabFacts) note() string {
	if f == nil {
		return ""
	}
	var parts []string
	if f.createdTeam {
		parts = append(parts, "created_team")
	}
	if f.renamedFrom != "" {
		parts = append(parts, "renamed_team:"+f.renamedFrom+"->"+f.renamedTo)
	}
	if f.worktree != "" {
		parts = append(parts, "worktree:"+f.worktree)
	}
	if f.skills > 0 {
		parts = append(parts, "skills:"+strconv.Itoa(f.skills))
	}
	if len(parts) == 0 {
		return ""
	}
	return "workspace:" + strings.Join(parts, ",")
}

// noteCollabLaunch notes a collaborator's launch as noteCollabAction does, with what it made in the row's note.
func noteCollabLaunch(kind, item, team, title string, r *http.Request) {
	if _, ok := collabCaller(r); ok {
		noteActivity(r, board.ActCollabAction, kind, item, team, title, collabFactsOf(r).note())
	}
}

// collabWorktreeShapeBad reports whether a collaborator's new_worktree asks for what is not theirs: a folder of their own choosing (path), or no base branch named. Nil (none asked) is not bad.
func collabWorktreeShapeBad(nw *launchNewWorktree) bool {
	return nw != nil && (nw.Path != "" || nw.Base == "")
}

// collabWorktreeBaseOK reports whether base is an existing local branch of the repository at root. A base git could read as anything but one plain branch name never reaches git: it starts with "-", holds
// ".." or a glob character, whitespace or a control character (gitutil.ValidRef and the rest). The ref is passed after "--" and the answer is git's own list of refs under refs/heads, compared whole
// (a prefix of a longer branch is not a branch).
func collabWorktreeBaseOK(ctx context.Context, root, base string) bool {
	if gitutil.ValidRef(base) != nil || strings.Contains(base, "..") || strings.ContainsAny(base, "*?[") {
		return false
	}
	out, err := gitutil.Command(ctx, root, "for-each-ref", "--format=%(refname)", "--", "refs/heads/"+base).Output()
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(out), "\n") {
		if strings.TrimSpace(line) == "refs/heads/"+base {
			return true
		}
	}
	return false
}

// collabWorktreeCount is how many worktrees collaborator id has standing: the worktrees their launches made (the rows of collab_launch kind worktree, each still a registered worktree of a repository) and
// the teams they started that run in a worktree under Coral's worktrees folder whose folder is still there (the rows of kind team and the teams table). Per person, so one collaborator cannot use up the
// others' places; nothing the request says is counted.
func (h *SessionsHandler) collabWorktreeCount(ctx context.Context, id string) int {
	if h.bs == nil {
		return collabMaxWorktrees // no record to count from: fail closed
	}
	n := 0
	paths, err := h.bs.CollabLaunchSubjects(ctx, id, collabWorktreeKind)
	if err != nil {
		return collabMaxWorktrees
	}
	for _, p := range paths {
		if fi, err := os.Stat(p); err == nil && fi.IsDir() {
			if repo := gitutil.RepoOfWorktree(ctx, p); repo != "" && gitutil.IsRegisteredWorktree(ctx, repo, p) {
				n++
			}
		}
	}
	names, err := h.bs.CollabLaunchSubjects(ctx, id, "team")
	if err != nil {
		return collabMaxWorktrees
	}
	if len(names) > 0 && h.teamStore != nil && h.cfg != nil {
		mine := map[string]bool{}
		for _, nm := range names {
			mine[nm] = true
		}
		teams, err := h.teamStore.ListTeams(ctx, "")
		if err != nil {
			return collabMaxWorktrees
		}
		for _, t := range teams {
			if !mine[t.Name] || t.IsWorktree != 1 || t.WorkingDir == "" || !coralnames.InWorktreesRoot(h.cfg.CoralDir(), t.WorkingDir) {
				continue
			}
			if fi, err := os.Stat(t.WorkingDir); err == nil && fi.IsDir() {
				n++
			}
		}
	}
	return n
}

// refuseCollabWorktree answers 403 and returns true when a collaborator's worktree is not the allowed kind: the base is not an existing local branch of the repository, or this collaborator already has
// collabMaxWorktrees standing. Anyone else is not asked. Nothing is created here.
func (h *SessionsHandler) refuseCollabWorktree(w http.ResponseWriter, r *http.Request, workingDir, base string) bool {
	id, ok := collabCaller(r)
	if !ok {
		return false
	}
	ctx := r.Context()
	root := gitutil.TopLevel(ctx, workingDir)
	if root == "" {
		writeError(w, http.StatusBadRequest, "collab_worktree_base", "this folder is not a git repository, so there is no branch to start a worktree from")
		return true
	}
	if !collabWorktreeBaseOK(ctx, root, base) { // not trimmed: a base with a space or a newline is refused, never tidied into a branch
		writeError(w, http.StatusForbidden, "collab_worktree_base", "a worktree starts from an existing branch of the repository: name one in base")
		return true
	}
	if h.collabWorktreeCount(ctx, id) >= collabMaxWorktrees {
		writeError(w, http.StatusForbidden, "collab_worktree_limit", "you already have "+strconv.Itoa(collabMaxWorktrees)+" worktrees: end one before starting another")
		return true
	}
	return false
}

// collabRecordWorktree notes a worktree a collaborator's launch made, the row collabWorktreeCount counts.
func (h *SessionsHandler) collabRecordWorktree(r *http.Request, path string) {
	if id, ok := collabCaller(r); ok && h.bs != nil {
		_ = h.bs.RecordCollabLaunch(r.Context(), id, collabWorktreeKind, path)
	}
}
