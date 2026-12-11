package queueroutes

import (
	"context"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/gitutil"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

var markerCommitRE = regexp.MustCompile(`^[a-fA-F0-9]{7,64}$`)

// MarkStage records a mover's observation. It uses the same verified identity and
// covered-team rules as batch writes; it is never exposed through Coral Hub.
func (h *MergesHandler) MarkStage(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	var b struct {
		Stage  string `json:"stage"`
		Commit string `json:"commit"`
		Ref    string `json:"ref"`
	}
	if !routekit.ReadJSONMax(w, r, &b, 4096) {
		return
	}
	var name string
	for _, st := range rc.q.EffectiveStages() {
		if st.Key == b.Stage && st.Reached != nil {
			name = st.Reached.Marker
		}
	}
	if name == "" {
		routekit.ErrBadRequest(w, "name a stage whose check is a marker")
		return
	}
	if !markerCommitRE.MatchString(b.Commit) || (b.Ref != "" && !board.ValidLabel(b.Ref, 1000)) {
		routekit.ErrBadRequest(w, "a marker needs a commit SHA and an optional plain-text reference")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	head, err := gitutil.Command(ctx, rc.q.Repo, "rev-parse", "--verify", b.Commit+"^{commit}").Output()
	if err != nil {
		routekit.ErrBadRequest(w, "the marked commit is not available in this queue's repository")
		return
	}
	m := board.MergeMarker{Commit: strings.TrimSpace(string(head)), Ref: b.Ref, Who: rc.who, At: time.Now().UTC().Format(time.RFC3339)}
	if err := h.bs.RecordMergeMarker(ctx, rc.q.ID, name, m); err != nil {
		h.recordFailure(w, err)
		return
	}
	h.announceRecord(r, rc, "recorded "+b.Stage+" at "+m.Commit)
	routekit.WriteJSON(w, http.StatusOK, m)
}

// markerReached is ancestry, not patch equivalence: an unrelated cherry-pick is
// not evidence that a deploy script deployed this commit.
func markerReached(ctx context.Context, root, head, marked string) (string, string) {
	if marked == "" {
		return "no", ""
	}
	if !markerCommitRE.MatchString(head) || !markerCommitRE.MatchString(marked) {
		return "unknown", "the marker or approved commit is not a valid SHA"
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	err := gitutil.Command(ctx, root, "merge-base", "--is-ancestor", head, marked).Run()
	if err == nil {
		return "yes", ""
	}
	if e, ok := err.(*exec.ExitError); ok && e.ExitCode() == 1 {
		return "no", ""
	}
	return "unknown", "the marker's commit ancestry could not be read"
}
