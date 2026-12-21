package queueroutes

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// Queues, slice 2 (#24836, spec section 9): one read over the two stores that exist, resources and merges, in the shared shape of the queues spec (section 1): a queue is a list of items that move through
// stages under limits. It changes nothing and has no store of its own; each type keeps its own code, commands and routes.
//
//	GET /api/queues[?type=resources|deploys|spend]   every queue, without its items, each with how many items stand where
//	GET /api/queues/{name}[?type=...]          one queue with its items. A name is unique across types except that a merge queue and a resource can share one: then ?type= says which
//
// Through Coral Hub only the summary list is reachable, and only by the computer owner (#24848). Detail and mutation routes stay closed. A deploys queue's folder (repo) is the Operator's at this computer to read.
type QueuesHandler struct {
	R *ResourcesHandler
	B *board.Store
	M *MergesHandler // the deploys queues' stage reader and create/edit routes
	// Spend reads the spend queues (task #24844); nil leaves them out.
	Spend *SpendQueuesHandler
}

// QueueStage is one place an item can be.
type QueueStage struct {
	Key  string `json:"key"`
	Word string `json:"word"`
}

// QueueItem is one item of a queue, in the shared shape. Fields that do not apply to a type are left out.
type QueueItem struct {
	ID         string `json:"id"`
	Stage      string `json:"stage"`
	StageValue string `json:"stage_value,omitempty"`
	Who        string `json:"who,omitempty"`  // resources: the agent that holds or waits
	Task       int64  `json:"task,omitempty"` // the task it serves
	Board      string `json:"board,omitempty"`
	Place      int    `json:"place,omitempty"` // the place in line
	Since      string `json:"since,omitempty"` // when it joined the line, or was granted
	Until      string `json:"until,omitempty"` // resources: when the lease ends
	Batch      int    `json:"batch,omitempty"` // deploys: the batch it is in
	BatchIs    string `json:"batch_state,omitempty"`
	Note       string `json:"note,omitempty"`
	Why        string `json:"why,omitempty"` // why a waiter cannot be granted a slot now
}

// QueueDoc is a queue as one document. The top level is the same for every type (spec section 1).
type QueueDoc struct {
	Name        string            `json:"name"`
	Type        string            `json:"type"` // resources | deploys | spend
	Description string            `json:"description,omitempty"`
	Teams       []string          `json:"teams"`
	Movers      []string          `json:"movers"`
	Words       map[string]string `json:"words"`
	Limits      map[string]any    `json:"limits"`
	Stages      []QueueStage      `json:"stages"`
	// Rules are a spend queue's stages as its definition has them: the share of the budget at which each happens (spec section 4).
	Rules []board.SpendStage `json:"rules,omitempty"`
	Done  map[string]string  `json:"done"`
	// Counts say where the items stand: stage key -> how many.
	Counts map[string]int `json:"counts"`
	// Source names the route of the type's own store that holds the whole record and changes it.
	Source string `json:"source"`
	// Details are what only this type has (a resource's machine, a deploys queue's branch).
	Details map[string]any `json:"details,omitempty"`
	Items   []QueueItem    `json:"items,omitempty"`
}

func (h *QueuesHandler) resourceDocs(r *http.Request, withItems bool) []QueueDoc {
	h.R.reapForRead()
	views := []resourceView{}
	for _, st := range h.R.M.Queue().All() {
		views = append(views, viewStatus(st))
	}
	hidePrelude(r, views)
	if cloud.Tunneled(r) {
		redactNotes(views) // an item's note and goal title are an agent's free text: through the Hub they leave only after the secret rules (task #25576)
	}
	out := make([]QueueDoc, 0, len(views))
	for _, v := range views {
		out = append(out, resourceDoc(v, withItems))
	}
	return out
}

func resourceDoc(v resourceView, withItems bool) QueueDoc {
	limits := map[string]any{"slots": v.Slots, "lease_seconds": v.MaxLease}
	d := QueueDoc{
		Name: v.Name, Type: "resources", Description: v.Description,
		Teams: []string{}, Movers: []string{"operator", "orchestrator"}, Words: map[string]string{}, Limits: limits,
		Stages: []QueueStage{{"waiting", "Waiting"}, {"holding", "Holding"}, {"done", "Done"}},
		Done:   map[string]string{"action": "the slot goes back"},
		Counts: map[string]int{"waiting": len(v.Queue), "holding": len(v.Holders)},
		Source: "/api/resources/" + v.Name,
	}
	det := func(k string, val any) {
		if d.Details == nil {
			d.Details = map[string]any{}
		}
		d.Details[k] = val
	}
	if len(v.Allowed) > 0 {
		det("allowed_agents", v.Allowed) // --allow names agents, not teams: the spec's teams field comes with the resources slice
	}
	if v.Machine != "" {
		det("machine", v.Machine)
	}
	if v.Where != "" {
		det("where", v.Where)
	}
	if len(v.Members) > 0 {
		det("members", v.Members)
	}
	if len(v.Match) > 0 {
		det("match", v.Match)
	}
	if v.HasPrelude || v.Prelude != "" {
		det("has_setup", true)
	}
	if !withItems {
		return d
	}
	for _, e := range v.Holders {
		d.Items = append(d.Items, QueueItem{ID: "entry-" + strconv.FormatInt(e.ID, 10), Stage: "holding", Who: e.Agent, Task: int64(e.Task), Board: e.Project, Since: e.Granted, Until: e.Lease, Note: e.Note})
	}
	for _, e := range v.Queue {
		d.Items = append(d.Items, QueueItem{ID: "entry-" + strconv.FormatInt(e.ID, 10), Stage: "waiting", Who: e.Agent, Task: int64(e.Task), Board: e.Project, Place: e.Place, Since: e.Enqueued, Note: e.Note, Why: e.Skipped})
	}
	return d
}

func (h *QueuesHandler) deployDocs(r *http.Request, withItems bool) ([]QueueDoc, error) {
	qs, err := h.B.ListMergeQueues(r.Context())
	if err != nil {
		return nil, err
	}
	out := make([]QueueDoc, 0, len(qs))
	for _, q := range qs {
		d, err := h.deployDoc(r, q, withItems)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, nil
}

func (h *QueuesHandler) deployDoc(r *http.Request, q board.MergeQueue, withItems bool) (QueueDoc, error) {
	words := map[string]string{}
	for k, v := range q.Definition.Columns {
		words["column."+k] = v
	}
	// The queue's stage list (its own, or the default Waiting, Landed, Released), then sent_back: an item can be sent back out of the queue, so the list and the counts name the same places.
	stages := []QueueStage{}
	for _, st := range q.EffectiveStages() {
		stages = append(stages, QueueStage{Key: st.Key, Word: st.Word})
		words["stage."+st.Key] = st.Word
	}
	stages = append(stages, QueueStage{Key: "sent_back", Word: "Sent back"})
	words["stage.sent_back"] = "Sent back"
	teams, movers := q.Teams, q.Movers
	if teams == nil {
		teams = []string{}
	}
	if len(movers) == 0 {
		movers = []string{"operator", "orchestrator"}
	}
	d := QueueDoc{
		Name: q.Name, Type: "deploys", Description: q.Definition.Description, Teams: teams, Movers: movers, Words: words,
		Limits: map[string]any{"batches_in_flight": 1}, Stages: stages, Done: map[string]string{"post": "teams"},
		Counts: map[string]int{}, Source: "/api/merges/queues/" + strconv.FormatInt(q.ID, 10),
		Details: map[string]any{"id": q.ID, "branch": q.Branch},
	}
	if operatorAtThisComputer(r) {
		d.Details["repo"] = q.Repo
	}
	entries, err := h.B.MergeEntriesOf(r.Context(), q.ID)
	if err != nil {
		return d, err
	}
	if len(entries) == 0 {
		return d, nil
	}
	if h.M == nil {
		return d, fmt.Errorf("the merge reader is unavailable")
	}
	// Use precisely the same git checks as Merges, including release tags. The
	// stored batch state alone cannot tell whether a change has shipped.
	req := r.Clone(r.Context())
	req.URL = &url.URL{Path: "/api/merges", RawQuery: "queue=" + strconv.FormatInt(q.ID, 10)}
	c := &captured{h: http.Header{}}
	h.M.merges(c, req, true)
	if c.code != http.StatusOK {
		return d, fmt.Errorf("could not read merge stages (HTTP %d)", c.code)
	}
	var view struct {
		Rows        []mergesRow        `json:"rows"`
		StageCounts []mergesStageCount `json:"stage_counts"`
	}
	if err := json.Unmarshal(c.buf.Bytes(), &view); err != nil {
		return d, err
	}
	for _, count := range view.StageCounts {
		if count.Key == "unknown" {
			d.Stages = append(d.Stages, QueueStage{Key: count.Key, Word: count.Word})
		}
	}
	for _, row := range view.Rows {
		d.Counts[row.Stage]++
		if withItems {
			item := QueueItem{ID: "task-" + strconv.FormatInt(row.TaskID, 10), Stage: row.Stage, StageValue: row.StageValue, Task: row.TaskID, Board: row.Board}
			if row.Place != nil {
				item.Place = *row.Place
			}
			if row.Batch != nil {
				item.Batch, item.BatchIs = row.Batch.Number, row.Batch.State
			}
			d.Items = append(d.Items, item)
		}
	}
	return d, nil
}

func queueTypeParam(r *http.Request) (string, bool) {
	t := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("type")))
	return t, t == "" || t == "resources" || t == "deploys" || t == "spend"
}

// spendStageWords are the words of the spend stages (spec section 1).
var spendStageWords = map[string]string{"running": "Running", "told": "Told", "slowed": "Slowed", "waiting": "Waiting", "asked": "Asked"}

// spendDocs are the spend queues in the shared shape: limits.budgets is the definition's, details.meters where each budget stands, and the items are the agents whose work is held.
func (h *QueuesHandler) spendDocs(r *http.Request, withItems bool, team string) ([]QueueDoc, error) {
	if h.Spend == nil {
		return nil, nil
	}
	views, err := h.Spend.views(r.Context(), false)
	if err != nil {
		return nil, err
	}
	out := make([]QueueDoc, 0, len(views))
	for _, v := range views {
		if team != "" && !ownTeamBudgets(v.Budgets, team) {
			continue
		}
		out = append(out, spendDoc(v, withItems))
	}
	return out, nil
}

// canReadDeploys matches MergesHandler.reader: Operator, Hub owner, or registered Orchestrator.
func (h *QueuesHandler) canReadDeploys(r *http.Request) bool {
	if cloud.Tunneled(r) && routekit.HubOwnerRequest(r).Owner {
		return true
	}
	actor := routekit.CallerActor(r)
	if actor.IsOperator() {
		return true
	}
	if actor.Kind == routekit.ActorToken && actor.Session != "" && h.B != nil {
		is, err := h.B.SessionIsRegisteredOrchestrator(r.Context(), actor.Session)
		return err == nil && is
	}
	return false
}

func spendDoc(v SpendQueueView, withItems bool) QueueDoc {
	stages := make([]QueueStage, 0, len(v.Stages))
	words := map[string]string{}
	for k, w := range v.Words {
		words[k] = w
	}
	for _, st := range v.Stages {
		w := spendStageWords[st.Key]
		if mine := v.Words["stage."+st.Key]; mine != "" {
			w = mine
		}
		stages = append(stages, QueueStage{Key: st.Key, Word: w})
	}
	movers := v.Movers
	if len(movers) == 0 {
		movers = []string{"operator", "orchestrator"}
	}
	d := QueueDoc{
		Name: v.Name, Type: "spend", Description: v.Description, Teams: v.Teams, Movers: movers, Words: words,
		Limits: map[string]any{"budgets": v.Budgets}, Stages: stages, Rules: v.Stages, Done: map[string]string{"reset": v.Reset},
		Counts: map[string]int{}, Source: "/api/spend-queues/" + url.PathEscape(v.Name),
		Details: map[string]any{"meters": v.Meters},
	}
	for _, m := range v.Meters {
		d.Counts[m.Stage]++ // where the budgets stand: running or told
	}
	if len(v.Held) > 0 {
		d.Counts["provider_limit"] = len(v.Held)
	}
	if withItems {
		for i, hd := range v.Held {
			d.Items = append(d.Items, QueueItem{ID: "held-" + strconv.Itoa(i+1), Stage: hd.State, Who: hd.Who, Board: hd.Team, Since: hd.Since, Until: hd.ResetAt, Note: hd.What})
		}
	}
	return d
}

// List answers GET /api/queues.
func (h *QueuesHandler) List(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	typ, ok := queueTypeParam(r)
	if !ok {
		routekit.WriteError(w, http.StatusBadRequest, "bad_type", "type is resources, deploys or spend")
		return
	}
	docs := []QueueDoc{}
	if typ == "" || typ == "resources" {
		docs = append(docs, h.resourceDocs(r, false)...)
	}
	if typ == "" || typ == "deploys" {
		if h.canReadDeploys(r) {
			d, err := h.deployDocs(r, false)
			if err != nil {
				routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the deploys queues")
				return
			}
			docs = append(docs, d...)
		} else if typ == "deploys" {
			routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can read deploys queues")
			return
		}
	}
	if (typ == "" || typ == "spend") && h.Spend != nil {
		allowed, team := h.Spend.canRead(r)
		if allowed {
			d, err := h.spendDocs(r, false, team)
			if err != nil {
				routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the spend queues")
				return
			}
			docs = append(docs, d...)
		} else if typ == "spend" {
			routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can read spend queues")
			return
		}
	}
	sort.SliceStable(docs, func(i, j int) bool { return docs[i].Type+"/"+docs[i].Name < docs[j].Type+"/"+docs[j].Name })
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"queues": docs})
}

// Show answers GET /api/queues/{name}: the queue with its items.
func (h *QueuesHandler) Show(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	typ, ok := queueTypeParam(r)
	if !ok {
		routekit.WriteError(w, http.StatusBadRequest, "bad_type", "type is resources, deploys or spend")
		return
	}
	name := chi.URLParam(r, "name")
	var found []QueueDoc
	if typ == "" || typ == "resources" {
		for _, d := range h.resourceDocs(r, true) {
			if d.Name == name {
				found = append(found, d)
			}
		}
	}
	if typ == "" || typ == "deploys" {
		if h.canReadDeploys(r) {
			qs, err := h.B.ListMergeQueues(r.Context())
			if err != nil {
				routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the deploys queues")
				return
			}
			for _, q := range qs {
				if q.Name != name {
					continue
				}
				d, err := h.deployDoc(r, q, true)
				if err != nil {
					routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the deploys queue")
					return
				}
				found = append(found, d)
			}
		} else if typ == "deploys" {
			routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can read deploys queues")
			return
		}
	}
	if (typ == "" || typ == "spend") && h.Spend != nil {
		allowed, team := h.Spend.canRead(r)
		if allowed {
			q, err := h.B.GetSpendQueue(r.Context(), name)
			if err != nil {
				routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the spend queue")
				return
			}
			if q != nil {
				if team != "" && !ownTeamBudgets(q.Budgets, team) {
					if typ == "spend" {
						routekit.WriteError(w, http.StatusForbidden, "own_team_only", "this queue has a budget beyond your team ("+team+"): only the Operator reads it")
						return
					}
				} else {
					v, err := h.Spend.view(r.Context(), *q, false)
					if err != nil {
						routekit.WriteError(w, http.StatusInternalServerError, "", "could not read the token use")
						return
					}
					found = append(found, spendDoc(v, true))
				}
			}
		} else if typ == "spend" {
			routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can read spend queues")
			return
		}
	}
	switch len(found) {
	case 0:
		routekit.ErrNotFound(w, "no queue named "+name)
	case 1:
		routekit.WriteJSON(w, http.StatusOK, found[0])
	default:
		routekit.WriteError(w, http.StatusConflict, "ambiguous_name", "two queues of different types share the name "+name+": add ?type=resources, ?type=deploys or ?type=spend")
	}
}

// Register mounts the one read over every queue (#24836) and apply/check from a definition (task #24849) on r.
func (h *QueuesHandler) Register(r chi.Router) {
	r.Get("/api/queues", h.List)
	r.Get("/api/queues/templates", h.Templates)
	r.Put("/api/queues/{name}", h.Apply)
	r.Get("/api/queues/{name}", h.Show)
}
