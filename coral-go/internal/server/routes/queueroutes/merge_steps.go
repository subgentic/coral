package queueroutes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/landedcommits"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// The steps a move can need (Queues slice 7, task #24842): a hold a mover puts on one item, and the Operator's OK for a batch at a stage. A step moves nothing: it is what the view shows under "Waiting on" and what the
// landing agent reads before it acts. A stage is still reached only when its own check says so.

// mergesWaiting is what a row waits on, in words: kind is gate, ok, ok_given, hold, author, unknown, next or done.
type mergesWaiting struct {
	Kind   string `json:"kind"`
	Text   string `json:"text"`
	Detail string `json:"detail,omitempty"`
}

// mergesOKAsk is an OK question the Operator has not answered yet, for the banner above the rows.
type mergesOKAsk struct {
	Stage    string `json:"stage"`
	Word     string `json:"word"`
	FromWord string `json:"from_word"`
	Batch    int    `json:"batch"`
	Changes  int    `json:"changes"`
	Gate     string `json:"gate,omitempty"` // the batch's test result when the stage also needs a gate run
	AskedBy  string `json:"asked_by"`
	AskedAt  string `json:"asked_at"`
	Since    string `json:"since,omitempty"` // when the batch reached the stage before this one, when a marker says so
	AskBoard string `json:"ask_board"`
	AskID    int64  `json:"ask_id"`
	Approve  int64  `json:"approve_button,omitempty"` // the ids of the question's two buttons, which the page claims as the Operator's click
	Deny     int64  `json:"deny_button,omitempty"`
}

// batchBasis names exactly what an OK is about: the batch's changes by task and approved commit. Change the batch and an OK given before no longer counts.
func batchBasis(pairs []string) string {
	sort.Strings(pairs)
	sum := sha256.Sum256([]byte(strings.Join(pairs, "\n")))
	return hex.EncodeToString(sum[:8])
}

func needsOf(st board.MergeStage) (gate, ok bool) {
	for _, n := range st.Needs {
		gate = gate || n.Gate == "batch"
		ok = ok || n.OK == "operator"
	}
	return
}

// stageIndex is where the row stands in the list, -1 when it stands in none (unknown, sent back).
func stageIndex(stages []board.MergeStage, key string) int {
	for i, s := range stages {
		if s.Key == key {
			return i
		}
	}
	return -1
}

// nextCheckWords says what the next stage's own check waits on.
func nextCheckWords(st board.MergeStage, defaultBranch string) string {
	switch {
	case st.Reached == nil:
		return ""
	case st.Reached.Marker != "":
		return "The " + strings.ToLower(st.Word) + " deploy"
	case st.Reached.InTag != "":
		return "A " + st.Reached.InTag + " tag"
	case st.Reached.OnRelease:
		return "Landing on its release's branch"
	}
	b := st.Reached.OnBranch
	if b == "" {
		b = defaultBranch
	}
	return "Landing on " + b
}

// placeWaiting fills what a row waits on and its hold. oks are the OK records by batch and stage; basis is each batch's basis as the rows show it.
func placeWaiting(row *mergesRow, stages []board.MergeStage, holds map[int64]board.MergeHold, oks map[string]board.MergeStageOK, basis map[int]string, defaultBranch string) {
	if hd, ok := holds[row.TaskID]; ok {
		row.Hold = &hd
	}
	switch {
	case row.SentBack != nil:
		row.Waiting = &mergesWaiting{Kind: "author", Text: "Its author", Detail: row.SentBack.Reason}
		return
	case row.Stage == "unknown" && row.Checking:
		row.Waiting = &mergesWaiting{Kind: "unknown", Text: landedcommits.CheckingText, Detail: "Git is still reading the repository for it; it will be placed on the next refresh"}
		return
	case row.Stage == "unknown":
		row.Waiting = &mergesWaiting{Kind: "unknown", Text: "Git could not place it"}
		return
	case row.Hold != nil:
		row.Waiting = &mergesWaiting{Kind: "hold", Text: "On hold", Detail: "Hold: \"" + row.Hold.Reason + "\" · " + row.Hold.By}
		return
	}
	at := stageIndex(stages, row.Stage)
	if at < 0 || at+1 >= len(stages) {
		if at >= 0 {
			row.Waiting = &mergesWaiting{Kind: "done", Text: ""}
		}
		return
	}
	next := stages[at+1]
	gate, needOK := needsOf(next)
	if gate {
		switch {
		case row.Batch == nil:
			row.Waiting = &mergesWaiting{Kind: "gate", Text: "Gate run", Detail: "not in a batch"}
			return
		case row.Batch.Result != "pass":
			state := "has not been tested"
			switch row.Batch.Result {
			case "testing":
				state = "is testing"
			case "fail":
				state = "failed its test"
			}
			row.Waiting = &mergesWaiting{Kind: "gate", Text: "Gate run", Detail: "batch " + strconv.Itoa(row.Batch.Number) + " " + state}
			return
		}
	}
	if needOK {
		if row.Batch == nil {
			row.Waiting = &mergesWaiting{Kind: "ok", Text: "Your OK", Detail: "needs a batch"}
			return
		}
		rec, found := oks[strconv.Itoa(row.Batch.Number)+"/"+next.Key]
		current := found && rec.Basis == basis[row.Batch.Number]
		switch {
		case current && rec.State == board.StageOKGiven:
			row.Waiting = &mergesWaiting{Kind: "ok_given", Text: "OK given", Detail: "not there yet"}
		case current && rec.State == board.StageOKDenied:
			row.Waiting = &mergesWaiting{Kind: "ok", Text: "Your OK", Detail: "refused for batch " + strconv.Itoa(row.Batch.Number)}
		case current:
			row.Waiting = &mergesWaiting{Kind: "ok", Text: "Your OK", Detail: "asked by " + rec.AskedBy}
		default:
			row.Waiting = &mergesWaiting{Kind: "ok", Text: "Your OK", Detail: "not asked yet"}
		}
		return
	}
	row.Waiting = &mergesWaiting{Kind: "next", Text: nextCheckWords(next, defaultBranch)}
}

// batchBases is each batch's basis as the rows show it.
func batchBases(rows []mergesRow) map[int]string {
	pairs := map[int][]string{}
	for _, r := range rows {
		if r.Batch != nil && r.SentBack == nil {
			pairs[r.Batch.Number] = append(pairs[r.Batch.Number], strconv.FormatInt(r.TaskID, 10)+":"+r.ApprovedHead)
		}
	}
	out := map[int]string{}
	for n, p := range pairs {
		out[n] = batchBasis(p)
	}
	return out
}

// okAsks lists the OK questions still waiting for the Operator and still about the batch as it is.
func okAsks(stages []board.MergeStage, recs []board.MergeStageOK, rows []mergesRow, basis map[int]string) []mergesOKAsk {
	out := []mergesOKAsk{}
	for _, rec := range recs {
		at := stageIndex(stages, rec.Stage)
		if rec.State != board.StageOKAsked || at < 1 || rec.Basis != basis[rec.Batch] {
			continue
		}
		a := mergesOKAsk{Stage: rec.Stage, Word: stages[at].Word, FromWord: stages[at-1].Word, Batch: rec.Batch, AskedBy: rec.AskedBy, AskedAt: rec.AskedAt, AskBoard: rec.AskBoard, AskID: rec.AskID}
		for _, r := range rows {
			if r.Batch != nil && r.Batch.Number == rec.Batch && r.SentBack == nil {
				a.Changes++
				if a.Gate == "" {
					a.Gate = r.Batch.Result
				}
				if r.StageMarker != nil && r.Stage == stages[at-1].Key && (a.Since == "" || r.StageMarker.At < a.Since) {
					a.Since = r.StageMarker.At
				}
			}
		}
		out = append(out, a)
	}
	return out
}

func okIndex(recs []board.MergeStageOK) map[string]board.MergeStageOK {
	out := make(map[string]board.MergeStageOK, len(recs))
	for _, r := range recs {
		out[strconv.Itoa(r.Batch)+"/"+r.Stage] = r
	}
	return out
}

// HoldItem answers POST /api/merges/queues/{id}/holds: a mover stops one item, with a reason.
func (h *MergesHandler) HoldItem(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	var b struct {
		TaskID int64  `json:"task_id"`
		Reason string `json:"reason"`
	}
	if err := routekit.DecodeJSONMax(w, r, &b, 4096); err != nil || b.TaskID < 1 {
		routekit.ErrBadRequest(w, "name the item (a task number) and a reason")
		return
	}
	if err := h.tasksOnCovered(r.Context(), rc, []int64{b.TaskID}); err != nil {
		h.recordFailure(w, err)
		return
	}
	if err := h.bs.HoldMergeItem(r.Context(), rc.q.ID, b.TaskID, b.Reason, rc.who); err != nil {
		h.recordFailure(w, err)
		return
	}
	h.announceRecord(r, rc, "put task "+strconv.FormatInt(b.TaskID, 10)+" on hold: "+strings.TrimSpace(b.Reason))
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"task_id": b.TaskID, "reason": strings.TrimSpace(b.Reason), "by": rc.who})
}

// ReleaseItem answers DELETE /api/merges/queues/{id}/holds/{task}: a mover lifts the hold.
func (h *MergesHandler) ReleaseItem(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	task, err := strconv.ParseInt(chi.URLParam(r, "task"), 10, 64)
	if err != nil || task < 1 {
		routekit.ErrNotFound(w, "no such item")
		return
	}
	had, err := h.bs.ReleaseMergeItem(r.Context(), rc.q.ID, task)
	if err != nil {
		h.recordFailure(w, err)
		return
	}
	if !had {
		routekit.ErrNotFound(w, "that item is not on hold")
		return
	}
	h.announceRecord(r, rc, "released task "+strconv.FormatInt(task, 10)+" from its hold")
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"task_id": task, "released": true})
}

// AskStageOK answers POST /api/merges/queues/{id}/oks: a mover asks for the Operator's OK for a batch at a stage. The question is one yes or no in Needs you, filed on the team of the batch's first change.
func (h *MergesHandler) AskStageOK(w http.ResponseWriter, r *http.Request) {
	rc, ok := h.writer(w, r)
	if !ok {
		return
	}
	var b struct {
		Stage string `json:"stage"`
		Batch int    `json:"batch"`
	}
	if err := routekit.DecodeJSONMax(w, r, &b, 4096); err != nil || b.Batch < 1 {
		routekit.ErrBadRequest(w, "name the stage and the batch")
		return
	}
	stages := rc.q.EffectiveStages()
	at := stageIndex(stages, b.Stage)
	if at < 1 {
		routekit.ErrBadRequest(w, "name a stage of this queue's list after the first")
		return
	}
	gate, needOK := needsOf(stages[at])
	if !needOK {
		routekit.ErrBadRequest(w, "that stage does not need the Operator's OK: add needs: [ { ok: operator } ] to its definition")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	batch, err := h.bs.GetMergeBatch(ctx, rc.q.ID, b.Batch)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the batch")
		return
	}
	if batch == nil {
		routekit.ErrNotFound(w, "no such batch")
		return
	}
	if gate && batchResult(batch.State) != "pass" {
		routekit.ErrConflict(w, "batch "+strconv.Itoa(batch.Number)+" has not passed its gate run: ask when it has")
		return
	}
	entries, err := h.bs.MergeEntriesOf(ctx, rc.q.ID)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the batch's changes")
		return
	}
	heads := map[int64]string{}
	for _, t := range rc.teams {
		got, _, gerr := h.bs.ApprovedMerges(ctx, t, MergesMaxRows)
		if gerr != nil {
			routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the batch's changes")
			return
		}
		for _, m := range got {
			heads[m.TaskID] = m.Head
		}
	}
	var pairs []string
	project := ""
	for _, e := range entries {
		if e.Batch == b.Batch && !e.SentBack {
			pairs = append(pairs, strconv.FormatInt(e.TaskID, 10)+":"+heads[e.TaskID])
			if project == "" {
				project = e.Board
			}
		}
	}
	if len(pairs) == 0 || project == "" {
		routekit.ErrConflict(w, "batch "+strconv.Itoa(b.Batch)+" has no changes to ask about")
		return
	}
	basis := batchBasis(pairs)
	// an earlier question for the same batch and stage is out of date: it is closed, the new one replaces it
	if recs, rerr := h.bs.MergeStageOKs(ctx, rc.q.ID); rerr == nil {
		for _, rec := range recs {
			if rec.Batch == b.Batch && rec.Stage == b.Stage && rec.AskID > 0 && rec.State == board.StageOKAsked {
				_ = h.bs.CloseAsk(ctx, rec.AskBoard, rec.AskID, "Coral", "asked again: a new question replaces this one")
			}
		}
	}
	n := hooks.Notices(h.bs)
	c := func(x string) string { return n.NoticeText(ctx, project, x) }
	words := "@Operator [Coral] Needs your OK: " + c(stages[at-1].Word) + " to " + c(stages[at].Word) + " (queue " + strconv.Quote(c(rc.q.Name)) + "). " + strconv.Itoa(len(pairs)) + " changes · batch " + strconv.Itoa(b.Batch)
	if gate {
		words += " passed its gate run"
	}
	words += " · asked by " + c(rc.who)
	msg, err := h.bs.PostSystemDefusedMessage(ctx, project, "Coral", words, nil)
	if err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not post the question")
		return
	}
	if err := h.bs.RecordAsk(ctx, project, msg, []string{board.OperatorName}); err != nil {
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not file the question")
		return
	}
	arg := board.StageOKArg(rc.q.ID, b.Batch, b.Stage, basis)
	buttons := []board.AskButton{{Label: "Approve", Action: board.ActionApproveStageOK, Arg: arg}, {Label: "Deny", Action: board.ActionDenyStageOK, Arg: arg}}
	if err := h.bs.RecordAskButtons(ctx, project, msg.ID, buttons, time.Now()); err != nil {
		slog.Warn("stage OK buttons not stored", "board", project, "queue", rc.q.ID, "error", err)
		_ = h.bs.CloseAsk(ctx, project, msg.ID, "Coral", "the question could not be filed")
		routekit.WriteError(w, http.StatusInternalServerError, "", "could not store the question's buttons")
		return
	}
	if err := h.bs.AskStageOK(ctx, rc.q.ID, board.MergeStageOK{Batch: b.Batch, Stage: b.Stage, Basis: basis, AskBoard: project, AskID: msg.ID, AskedBy: rc.who}); err != nil {
		_ = h.bs.CloseAsk(ctx, project, msg.ID, "Coral", "the question could not be recorded")
		h.recordFailure(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"stage": b.Stage, "batch": b.Batch, "ask_id": msg.ID, "board": project, "state": board.StageOKAsked})
}

// withButtons adds the ids of each question's Approve and Deny.
func (h *MergesHandler) withButtons(ctx context.Context, asks []mergesOKAsk) []mergesOKAsk {
	for i := range asks {
		got, err := h.bs.AskButtonsOf(ctx, asks[i].AskBoard, []int64{asks[i].AskID})
		if err != nil {
			continue
		}
		for _, b := range got[asks[i].AskID] {
			switch b.Action {
			case board.ActionApproveStageOK:
				asks[i].Approve = b.ID
			case board.ActionDenyStageOK:
				asks[i].Deny = b.ID
			}
		}
	}
	return asks
}

// buttonBoard is what a board button's run needs of the board (routes' BoardHandler runs the merge queue's two buttons from its claim route, task #24843): its store, its
// notices (the notice census) and its notify. The runs moved here with the merge queue (task #25656).
type buttonBoard struct {
	bs       *board.Store
	notifyFn func(project string)
}

func (h buttonBoard) noticeText(ctx context.Context, project, text string) string {
	return hooks.Notices(h.bs).NoticeText(ctx, project, text)
}

func (h buttonBoard) postNotice(ctx context.Context, project, content string, from ...string) (*board.Message, error) {
	return hooks.Notices(h.bs).PostNotice(ctx, project, content, from...)
}

// RunStageOKButton is the board's Approve or Deny of a stage's OK question (runStageOKButton): bs is the board's store, notify its notify (nil: none).
func RunStageOKButton(bs *board.Store, notify func(project string), w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
	buttonBoard{bs: bs, notifyFn: notify}.runStageOKButton(w, r, project, askID, b, out)
}

// runStageOKButton runs a claimed Approve or Deny of a stage's OK question. It answers the request itself. The click has passed buttonClickCaller (the person's own act) and the Hub refusal. The answer is stored only
// for the question that is still the current one for that batch, stage and basis: a batch that changed since, or a newer question, gets a closed question and no OK.
func (h buttonBoard) runStageOKButton(w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
	ctx := r.Context()
	stale := func(why string) {
		_ = h.bs.CloseAsk(ctx, project, askID, "Coral", why)
		routekit.WriteError(w, http.StatusConflict, "ok_gone", why)
	}
	qid, batch, stage, basis, ok := board.SplitStageOKArg(b.Arg)
	if !ok {
		stale("this question names no batch")
		return
	}
	given := b.Action == board.ActionApproveStageOK
	if err := h.bs.AnswerStageOK(ctx, qid, batch, stage, basis, askID, given); err != nil {
		if errors.Is(err, board.ErrStageOKGone) {
			stale("the batch or the question changed since this was asked: look at the new question")
			return
		}
		_, _ = h.bs.ReleaseAskButton(ctx, project, askID, b.ID) // the question stays, to be clicked again
		routekit.ErrInternalServer(w, "could not store the answer")
		return
	}
	verb := "denied"
	if given {
		verb = "gave"
	}
	out["result"] = map[bool]string{true: "ok", false: "denied"}[given]
	out["ran"] = true
	_ = h.bs.CloseAsk(ctx, project, askID, "Operator", verb+" the OK for batch "+strconv.Itoa(batch)+" at "+stage)
	text := "[Coral] The Operator said " + map[bool]string{true: "yes", false: "no"}[given] + " to batch " + strconv.Itoa(batch) + " at " + h.noticeText(ctx, project, stage) + ". " +
		map[bool]string{true: "The OK moves nothing: the change is there when its stage's check says so.", false: "Ask again when the batch is ready."}[given]
	_, _ = h.postNotice(ctx, project, text, "Coral Merges")
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
	routekit.WriteJSON(w, http.StatusOK, out)
}
