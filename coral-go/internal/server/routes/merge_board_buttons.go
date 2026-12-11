package routes

import (
	"net/http"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/queueroutes"
)

// The merge queue's two board buttons, a stage's OK and a url stage's address (task #24843): the claim route runs them. Their runs moved to queueroutes with the merge
// queue (task #25656); they are given the board's store and its notify.

// runStageOKButton runs a claimed Approve or Deny of a stage's OK question (queueroutes.RunStageOKButton).
func (h *BoardHandler) runStageOKButton(w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
	queueroutes.RunStageOKButton(h.bs, h.notifyFn, w, r, project, askID, b, out)
}

// runQueueURLButton runs a claimed Approve or Deny of an address (queueroutes.RunQueueURLButton).
func (h *BoardHandler) runQueueURLButton(w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
	queueroutes.RunQueueURLButton(h.bs, w, r, project, askID, b, out)
}
