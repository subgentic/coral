package routes

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/gitutil"
)

// The durable merge-batch record's writes (task #24581, goal #378): the landing agent records the order, the batches, each batch's tested head and run, and what was sent back. The writers are the Operator, an
// Orchestrator of a team the queue covers, and the agents the queue names as movers when they are on a covered team too. Never through the Hub.

type recordCtx struct {
	q     *board.MergeQueue
	who   string
	teams []string
	admin bool // the Operator: not limited to the covered teams
}

// writer finds the queue named in the URL and checks that the caller may write its record; false means the response is written.
func (h *MergesHandler) writer(w http.ResponseWriter, r *http.Request) (recordCtx, bool) {
	var rc recordCtx
	if refuseNonOwner(w, r) {
		return rc, false
	}
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		errNotFound(w, "no such merge queue")
		return rc, false
	}
	q, err := h.bs.GetMergeQueue(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "", "could not read the merge queue")
		return rc, false
	}
	if q == nil {
		errNotFound(w, "no such merge queue")
		return rc, false
	}
	rc.q = q
	rc.teams = h.teams(r.Context(), q, gitutil.ResolveGitRoot(r.Context(), q.Repo))
	actor := callerActor(r)
	if actor.IsOperator() {
		rc.who, rc.admin = "Operator", true
		return rc, true
	}
	if actor.Kind == ActorToken && actor.Session != "" {
		// /api/merges is not a board route, so the actor carries no member name (#25020): the name is the one the verified session's own subscription holds on a team the queue covers.
		for _, team := range rc.teams {
			sub, err := h.bs.SessionSubscription(r.Context(), team, actor.Session)
			if err != nil || sub == nil {
				continue
			}
			orch, _ := h.bs.SessionIsRegisteredOrchestrator(r.Context(), actor.Session)
			named := sub.SubscriberID != "operator" && sub.SubscriberID != "orchestrator" && slices.Contains(q.Movers, sub.SubscriberID) // the keywords are not member names
			if orch || named {
				rc.who = sub.SubscriberID
				return rc, true
			}
		}
	}
	writeError(w, http.StatusForbidden, "mover_only", "only the Operator, an Orchestrator of a team this queue covers, or an agent the queue names as a mover can change its merge record")
	return rc, false
}

// tasksOnCovered checks that every task is on a board the queue covers (the Operator may name any).
func (h *MergesHandler) tasksOnCovered(ctx context.Context, rc recordCtx, ids []int64) error {
	for _, t := range ids {
		b, err := h.bs.MergeTaskBoard(ctx, t)
		if err != nil {
			return err
		}
		if !rc.admin && !slices.Contains(rc.teams, b) {
			return errors.Join(board.ErrMergeRecordInvalid, errors.New("task "+strconv.FormatInt(t, 10)+" is not on a team this queue covers"))
		}
	}
	return nil
}

func (h *MergesHandler) recordFailure(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, board.ErrMergeRecordInvalid):
		errBadRequest(w, err.Error())
	case errors.Is(err, board.ErrMergeRecordMissing):
		errNotFound(w, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, "", "could not store the merge record")
	}
}

func (h *MergesHandler) announceRecord(r *http.Request, rc recordCtx, text string) {
	h.announceRecordCtx(r.Context(), rc, text)
}

// announceRecordCtx is announceRecord without a request: Coral's own automatic steps (#25153) post the same notice.
func (h *MergesHandler) announceRecordCtx(ctx context.Context, rc recordCtx, text string) {
	for _, team := range rc.teams {
		n := &BoardHandler{bs: h.bs} // the notice census: the author's name, the queue's name and the text are stored text, defused before they are posted
		c := func(x string) string { return n.noticeText(ctx, team, x) }
		_, _ = n.postNotice(ctx, team, "[Coral] "+c(rc.who)+" "+c(text)+" (merge queue "+strconv.Quote(c(rc.q.Name))+" #"+strconv.FormatInt(rc.q.ID, 10)+"; coral-board merges show "+strconv.FormatInt(rc.q.ID, 10)+")", "Coral Merges")
	}
}

func batchNumber(w http.ResponseWriter, r *http.Request) (int, bool) {
	n, err := strconv.Atoi(chi.URLParam(r, "n"))
	if err != nil || n < 1 {
		errNotFound(w, "no such batch")
		return 0, false
	}
	return n, true
}

// nameReleaseBranch stores the release's branch, once for the release: the one the caller named, else (only when the release has none yet) the queue's own release_branch rule with {version} filled in. Coral never
// works a branch out from a version or from the branches it finds; no rule and no name means the release has none. It returns the line that says where a filled-in branch came from.
func (h *MergesHandler) nameReleaseBranch(ctx context.Context, rc recordCtx, release string, branch *string) (string, error) {
	if release == "" {
		if branch != nil && *branch != "" {
			return "", errors.Join(board.ErrMergeRecordInvalid, errors.New("a branch belongs to a release: name the release with --release"))
		}
		return "", nil
	}
	if branch != nil {
		return "", h.bs.SetMergeReleaseBranch(ctx, rc.q.ID, release, *branch, rc.who)
	}
	have, err := h.bs.ReleaseBranchOf(ctx, rc.q.ID, release)
	if err != nil || have != "" || rc.q.Definition.ReleaseBranch == "" {
		return "", err
	}
	name := strings.ReplaceAll(rc.q.Definition.ReleaseBranch, "{version}", release)
	if err := h.bs.SetMergeReleaseBranch(ctx, rc.q.ID, release, name, rc.who); err != nil {
		return "", err
	}
	return "branch " + name + ", from this queue's pattern " + rc.q.Definition.ReleaseBranch, nil
}

// StartBatch answers POST /api/merges/queues/{id}/batches {run, release}.
func (h *MergesHandler) StartBatch(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	var b struct {
		Run     string  `json:"run"`
		Release string  `json:"release"`
		Branch  *string `json:"branch"` // the release's branch, named by the caller; "" clears it
	}
	if err := decodeJSONMax(w, r, &b, 4096); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	out, err := h.bs.StartMergeBatch(r.Context(), rc.q.ID, rc.who, b.Run, b.Release)
	if err != nil {
		h.recordFailure(w, err)
		return
	}
	note, err := h.nameReleaseBranch(r.Context(), rc, out.Release, b.Branch)
	if err != nil {
		h.recordFailure(w, err)
		return
	}
	if again, gerr := h.bs.GetMergeBatch(r.Context(), rc.q.ID, out.Number); gerr == nil && again != nil {
		out = again
	}
	writeJSON(w, http.StatusCreated, batchReply{out, note})
}

// AddToBatch answers POST /api/merges/queues/{id}/batches/{n}/tasks {tasks, base}: the order given is the order of the queue.
func (h *MergesHandler) AddToBatch(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	n, ok := batchNumber(w, r)
	if !ok {
		return
	}
	var b struct {
		Tasks []int64 `json:"tasks"`
		Base  string  `json:"base"`
	}
	if err := decodeJSONMax(w, r, &b, 8192); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	if err := h.tasksOnCovered(r.Context(), rc, b.Tasks); err != nil {
		h.recordFailure(w, err)
		return
	}
	out, err := h.bs.AddToMergeBatch(r.Context(), rc.q.ID, n, b.Tasks, b.Base, rc.who)
	if err != nil {
		h.recordFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// EditBatch answers PATCH /api/merges/queues/{id}/batches/{n} {head, run, result, note, landed, release}.
func (h *MergesHandler) EditBatch(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	n, ok := batchNumber(w, r)
	if !ok {
		return
	}
	var b struct {
		Head    *string `json:"head"`
		Run     *string `json:"run"`
		Result  *string `json:"result"`
		Note    *string `json:"note"`
		Landed  bool    `json:"landed"`
		Release *string `json:"release"` // the release the batch is planned for; "" clears it
		Branch  *string `json:"branch"`  // the release's branch: stored once for the release, every batch of it reads it; "" clears it
	}
	if err := decodeJSONMax(w, r, &b, 8192); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	var out *board.MergeBatch
	var err error
	if b.Head != nil || b.Run != nil || b.Result != nil || b.Note != nil {
		out, err = h.bs.SetMergeBatchResult(r.Context(), rc.q.ID, n, board.MergeBatchResult{Head: b.Head, Run: b.Run, Result: b.Result, Note: b.Note})
	}
	if err == nil && b.Landed {
		out, err = h.bs.MarkMergeBatchLanded(r.Context(), rc.q.ID, n)
	}
	if err == nil && b.Release != nil {
		out, err = h.bs.SetMergeBatchRelease(r.Context(), rc.q.ID, n, *b.Release)
	}
	note := ""
	if err == nil && (b.Release != nil || b.Branch != nil) {
		if out == nil || out.Number != n {
			out, err = h.bs.GetMergeBatch(r.Context(), rc.q.ID, n)
		}
		if err == nil && out != nil {
			note, err = h.nameReleaseBranch(r.Context(), rc, out.Release, b.Branch)
			if again, gerr := h.bs.GetMergeBatch(r.Context(), rc.q.ID, n); err == nil && gerr == nil && again != nil {
				out = again
			}
		}
	}
	if err == nil && out == nil {
		err = errors.Join(board.ErrMergeRecordInvalid, errors.New("send head, run, result, note, landed, release or branch"))
	}
	if err != nil {
		h.recordFailure(w, err)
		return
	}
	if b.Landed { // one line per outcome (a landing, a send-back), not one per step: a long queue would fill the board
		h.announceRecord(r, rc, "recorded merge batch "+strconv.Itoa(n)+" as landed")
	}
	writeJSON(w, http.StatusOK, batchReply{out, note})
}

// batchReply is the batch as it always was, with branch_note added when a branch was filled in from the queue's rule.
type batchReply struct {
	*board.MergeBatch
	BranchNote string `json:"branch_note,omitempty"`
}

// SendBack answers POST /api/merges/queues/{id}/send-back {task, reason}.
func (h *MergesHandler) SendBack(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	var b struct {
		Task   int64  `json:"task"`
		Reason string `json:"reason"`
	}
	if err := decodeJSONMax(w, r, &b, 4096); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	if err := h.tasksOnCovered(r.Context(), rc, []int64{b.Task}); err != nil {
		h.recordFailure(w, err)
		return
	}
	out, err := h.bs.SendBackFromMerge(r.Context(), rc.q.ID, b.Task, b.Reason, rc.who)
	if err != nil {
		h.recordFailure(w, err)
		return
	}
	h.announceRecord(r, rc, "sent task #"+strconv.FormatInt(b.Task, 10)+" back out of the merge queue: "+out.Reason)
	writeJSON(w, http.StatusOK, out)
}

// Order answers POST /api/merges/queues/{id}/order {tasks}.
func (h *MergesHandler) Order(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	var b struct {
		Tasks []int64 `json:"tasks"`
	}
	if err := decodeJSONMax(w, r, &b, 8192); err != nil {
		errBadRequest(w, "invalid JSON")
		return
	}
	if err := h.tasksOnCovered(r.Context(), rc, b.Tasks); err != nil {
		h.recordFailure(w, err)
		return
	}
	if err := h.bs.OrderMergeTasks(r.Context(), rc.q.ID, b.Tasks, rc.who); err != nil {
		h.recordFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
