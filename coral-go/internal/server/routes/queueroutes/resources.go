package queueroutes

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"github.com/subgentic/coral/pkg/tunnel"
)

// The resource queue (#13613, goal #225): resources with slots that agents claim, wait for and release. One server's; the ids may carry a server later (hub-wide).
//
//	GET    /api/resources                       every resource: slots, holders, the line in order
//	GET    /api/resources/{name}                one
//	POST   /api/resources/{name}/claim          {subscriber_id, note}   a slot, or a place in line
//	POST   /api/resources/{name}/release        {subscriber_id}         give it up, or leave the line
//	POST   /api/resources/{name}/renew          {subscriber_id, stage?} a full lease from now; stage: how far a remote run got before its command started (#23727)
//	PUT    /api/resources/{name}                {slots, machine, max_lease_seconds, allowed}   define or change (the Operator or an Orchestrator)
//	DELETE /api/resources/{name}                                                                remove (the Operator or an Orchestrator)
//	POST   /api/resources/entries/{id}/move     {how: first|up|down}    reorder the line (the Operator or an Orchestrator)
//	DELETE /api/resources/entries/{id}                                  kick a holder or drop an entry (the Operator or an Orchestrator)
//
// A claim is ranked by the claimer's own task (internal/resources), and the claimer is the verified caller, not what the body says (attributedTo).
type ResourcesHandler struct {
	M     *resources.Manager
	Board *board.Store
	Watch *resources.Watcher // a holder stuck at a prompt or idle (#13705); may be nil
	Hook  *resources.Hook    // the shell hook, swept with every call (#13645); may be nil
	// ToolCalls are the tool_use ids of the calls the session has in flight (the one running coral-board resource claim is among them; tools run in parallel); none when not known: a claim then keeps its lease (#13718); nil: hand claims are not tied to a call.
	ToolCalls func(sessionID string) []string
	// Stats samples each resource's machine (#17560); nil shows no stats.
	Stats *resources.StatsBoard
	// AgentPID is the process of the agent itself (its session's), 0 when not known: a shell that IS the agent (a simple command a shell ran directly leaves the agent as the claim's parent) says nothing about the job, so such a claim follows its call alone (#13718).
	AgentPID func(sessionName string) int
	// Wake tells an agent with an open `coral-board wait` that its run ended (task #24452); nil: nobody is told. It sends one private line and returns whether it was sent.
	Wake func(ctx context.Context, agent, text string) bool
	// Policy is which agent types the shell hook holds and when a machine is closed to a pool's runs (design-14170 Areas 8, 9); nil: the default policy, which cannot be changed.
	Policy *resources.PolicyStore
}

type entryView struct {
	ID        int64                        `json:"id"`
	Agent     string                       `json:"agent"`
	Task      int                          `json:"task,omitempty"`
	Project   string                       `json:"project,omitempty"` // the task's board (#13704)
	GoalID    int64                        `json:"goal_id,omitempty"` // the task's goal, read from the board with the list (#13704)
	GoalTitle string                       `json:"goal_title,omitempty"`
	Priority  int                          `json:"priority"`
	Note      string                       `json:"note,omitempty"`
	Enqueued  string                       `json:"enqueued_at"`
	Granted   string                       `json:"granted_at,omitempty"`
	Lease     string                       `json:"lease_until,omitempty"`
	Pinned    bool                         `json:"pinned,omitempty"`
	Place     int                          `json:"place,omitempty"`
	Stuck     string                       `json:"stuck,omitempty"`      // "prompt" or "idle" once the holder has been told of (#13705)
	StuckMin  int                          `json:"stuck_min,omitempty"`  // how long, in minutes
	IdleMin   *int                         `json:"idle_min,omitempty"`   // #14079: minutes with nothing running under the claim (0 is shown too); absent: working, or not a claim Coral can look at
	Member    string                       `json:"member,omitempty"`     // a pool's hold: the member it was granted (#13719)
	Machine   string                       `json:"machine,omitempty"`    // and that member's machine, for people to read
	Host      string                       `json:"host,omitempty"`       // the host a remote run is reached by (the resource's host, or its machine when it has none)
	Label     string                       `json:"label,omitempty"`      // the machine's name for people, when it is not the id
	Refuse    []string                     `json:"refuse,omitempty"`     // a command holding one of these is not sent to another machine under this grant
	Where     string                       `json:"where,omitempty"`      // here or remote, of the resource that was granted (the member's for a pool): what heavy run decides by (#14354)
	Stage     string                       `json:"stage,omitempty"`      // #23727: a run sent to another machine that has not started its command yet: how far it got
	StageMin  *int                         `json:"stage_min,omitempty"`  // and for how many minutes
	Skipped   string                       `json:"skipped,omitempty"`    // task #24441: why this waiter cannot be granted a slot now (away, or nothing it needs is free to it)
	Slot      int                          `json:"slot,omitempty"`       // task #24837: which slot of the box the hold is, the one its handouts are cut for
	Handouts  []resourcequeue.HandoutValue `json:"handouts,omitempty"`   // and what it was handed: a port range, a folder, a name
	RunsCount int                          `json:"runs_count,omitempty"` // task #28473: how many runs share the hold
	Base      bool                         `json:"base,omitempty"`       // and whether a plain claim stands on it too
	Resource  string                       `json:"resource,omitempty"`   // task #29014: the resource the entry claimed (a waiter is on the one line of every name that shares its slots, so the page tells whose it is by this)
	session   string                       // the verified session the claim came from, to look up its current task; never sent
}

type dirtyView struct {
	Slot   int    `json:"slot"`
	Failed bool   `json:"failed,omitempty"`
	Why    string `json:"why,omitempty"`
}

type resourceView struct {
	Prelude    string `json:"prelude,omitempty"`     // #24199: the box's setup line, the Operator's text; shown to the Operator at this computer only (#24213)
	HasPrelude bool   `json:"has_prelude,omitempty"` // what everyone else sees: that the box has one
	// Cleanup (task #24838) is the line that runs when a slot goes back, and CleanupProposed an Orchestrator's text waiting for the Operator: shell text, so like the prelude only the Operator at this computer reads
	// it; the others see that there is one. Dirty are the slots closed because their cleanup is running or failed.
	Held            int         `json:"held"` // slots in use: a pool counts the holds on its members too (#27704)
	Cleanup         string      `json:"cleanup,omitempty"`
	CleanupProposed string      `json:"cleanup_proposed,omitempty"`
	HasCleanup      bool        `json:"has_cleanup,omitempty"`
	HasProposal     bool        `json:"has_cleanup_proposal,omitempty"`
	Dirty           []dirtyView `json:"dirty,omitempty"`
	Name            string      `json:"name"`
	Slots           int         `json:"slots"`
	Drained         bool        `json:"drained,omitempty"`
	Machine         string      `json:"machine,omitempty"`
	Host            string      `json:"host,omitempty"`   // the ssh alias a remote run goes through; empty: the machine's id
	Label           string      `json:"label,omitempty"`  // the machine's name for people; empty: the id
	Refuse          []string    `json:"refuse,omitempty"` // a command holding one of these is not sent to another machine under this resource
	Where           string      `json:"where,omitempty"`  // here or remote; empty says nothing (#14354)
	MaxLease        int         `json:"max_lease_seconds"`
	Members         []string    `json:"members,omitempty"` // a pool: its members, in the order they are tried
	Allowed         []string    `json:"allowed,omitempty"`
	Match           []string    `json:"match,omitempty"`
	// Description is the resource's own how-to (#17560); Stats the machine as it is now (a minute old at most). Plain text: the page and the CLI escape it.
	Description string                  `json:"description,omitempty"`
	Facts       map[string]string       `json:"facts,omitempty"` // #17586: what the box can run (os, go, cores ...), its weight when work is spread, and what a pool's commands need of a member
	Weight      int                     `json:"weight,omitempty"`
	OverflowFor []string                `json:"overflow_for,omitempty"` // #27099
	Needs       []string                `json:"needs,omitempty"`
	Handouts    []resourcequeue.Handout `json:"handouts,omitempty"` // task #24837: what each slot hands its holder
	Stats       *resources.Stats        `json:"stats,omitempty"`
	Orphans     []resources.Orphan      `json:"orphans,omitempty"` // task #26883: busy processes an hour old or more that no active claim on this machine could own; reported, never stopped
	Holders     []entryView             `json:"holders"`
	Queue       []entryView             `json:"queue"`
}

func viewEntry(e resourcequeue.Entry, place int) entryView {
	v := entryView{ID: e.ID, Agent: e.Agent, Task: e.Task, Project: e.Project, Priority: e.Priority, Note: e.Note, Enqueued: e.Enqueued.UTC().Format(time.RFC3339), Member: e.Member, Pinned: e.Pin > 0, Place: place, Skipped: e.Skipped, Slot: e.Slot, Handouts: e.Handouts, RunsCount: len(e.Runs), Base: e.Base, Resource: e.Resource, session: e.Session}
	if !e.Granted.IsZero() {
		v.Granted = e.Granted.UTC().Format(time.RFC3339)
		v.Lease = e.Lease.UTC().Format(time.RFC3339)
	}
	if e.Stage != "" && !e.StageAt.IsZero() {
		m := int(time.Since(e.StageAt) / time.Minute)
		v.Stage, v.StageMin = e.Stage, &m
	}
	return v
}

func viewStatus(st resourcequeue.Status) resourceView {
	lease := st.Resource.MaxLease
	if lease <= 0 {
		lease = resourcequeue.DefaultLease
	}
	var dirty []dirtyView
	for _, d := range st.Resource.Dirty {
		dirty = append(dirty, dirtyView{Slot: d.Slot, Failed: d.Failed, Why: d.Why})
	}
	v := resourceView{Drained: st.Resource.Drained, Cleanup: st.Resource.Cleanup, CleanupProposed: st.Resource.CleanupProposed, Dirty: dirty, Prelude: st.Resource.Prelude, Name: st.Resource.Key, Slots: st.Resource.Slots, Machine: st.Resource.Machine, Host: st.Resource.Host, Label: st.Resource.Label, Refuse: st.Resource.Refuse, Where: st.Resource.Where, MaxLease: int(lease / time.Second), Members: st.Resource.Members, Allowed: st.Resource.Allowed, Match: st.Resource.Match, Description: st.Resource.Description, Facts: st.Resource.Facts, Weight: st.Resource.Weight, Needs: st.Resource.Needs, OverflowFor: st.Resource.OverflowFor, Handouts: st.Resource.Handouts, Held: st.Held, Holders: []entryView{}, Queue: []entryView{}}
	for _, e := range st.Holders {
		v.Holders = append(v.Holders, viewEntry(e, 0))
	}
	for _, e := range st.Queue {
		v.Queue = append(v.Queue, viewEntry(e, e.Place)) // the place in the one line (task #24441), not the row's index
	}
	return v
}

func (h *ResourcesHandler) fail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, resourcequeue.ErrNoResource), errors.Is(err, resourcequeue.ErrNoEntry):
		routekit.WriteError(w, http.StatusNotFound, "not_found", err.Error())
	case errors.Is(err, resourcequeue.ErrNotAllowed):
		routekit.WriteError(w, http.StatusForbidden, "not_allowed", err.Error())
	case errors.Is(err, resourcequeue.ErrWrongTarget):
		routekit.WriteError(w, http.StatusConflict, "wrong_resource_target", err.Error())
	case errors.Is(err, resourcequeue.ErrQueueFull):
		routekit.WriteError(w, http.StatusConflict, "queue_full", err.Error())
	case errors.Is(err, resourcequeue.ErrNotHolder):
		routekit.WriteError(w, http.StatusConflict, "not_holder", err.Error())
	case errors.Is(err, resourcequeue.ErrHoldTooLong):
		routekit.WriteError(w, http.StatusConflict, "hold_too_long", err.Error())
	case errors.Is(err, resourcequeue.ErrInPool):
		routekit.WriteError(w, http.StatusConflict, "in_pool", err.Error())
	case errors.Is(err, resourcequeue.ErrBadResource), errors.Is(err, resourcequeue.ErrBadMatch), errors.Is(err, resourcequeue.ErrBadHandout), errors.Is(err, resourcequeue.ErrBadCleanup), errors.Is(err, resourcequeue.ErrNoProposal), errors.Is(err, resourcequeue.ErrBadFacts), errors.Is(err, resourcequeue.ErrBadPrelude), errors.Is(err, resourcequeue.ErrBadNeeds), errors.Is(err, resourcequeue.ErrBadWeight):
		routekit.ErrBadRequest(w, err.Error())
	case errors.Is(err, resourcequeue.ErrNoCapable):
		routekit.WriteError(w, http.StatusConflict, "no_capable_member", err.Error())
	default:
		routekit.ErrInternalServer(w, "internal error")
	}
}

// reap keeps the line honest on every call: leases that ran out end and agents that are gone are dropped before the answer is made.
func (h *ResourcesHandler) reap() {
	_, _ = h.M.Queue().Reap()
	h.Hook.Sweep() // the hook's claims that should end (a nil Hook does nothing)
}

// reapForRead is reap for a page that only reads: leases that ran out still end, but the hook's sweep (a process list, a renewal per holder) is left to its 15 s background tick, so a poll costs neither a ps nor a write (#27680).
func (h *ResourcesHandler) reapForRead() {
	_, _ = h.M.Queue().Reap()
}

// List answers GET /api/resources.
func (h *ResourcesHandler) List(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) { // through Coral Hub the computer owner's alone: the queue spans every team here (#16140, Security on #16030)
		return
	}
	h.reapForRead()
	out := []resourceView{}
	for _, st := range h.M.Queue().All() {
		out = append(out, viewStatus(st))
	}
	h.hideShell(r, out)
	h.addCurrentWork(r.Context(), out)
	h.addGoals(r.Context(), out)
	h.addStuck(out)
	h.addMachines(out)
	h.addStats(out)
	if cloud.Tunneled(r) {
		redactNotes(out) // an agent's note is free text: through the Hub it leaves only after the secret rules, and without the note when they cannot run
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"resources": out})
}

// redactNotes puts every note and goal title of the list through redactComment (the secret scanner plus the Hub's keyword rules). Text the redactor cannot check is dropped, never sent as it was (#16140; a goal's title is free text too, #16247).
func redactNotes(views []resourceView) {
	clean := func(text string) string {
		if text == "" {
			return ""
		}
		if red, ok := hooks.RedactComment(text); ok {
			return red
		}
		return ""
	}
	fix := func(e *entryView) {
		e.Note = clean(e.Note)
		e.GoalTitle = clean(e.GoalTitle)
	}
	for i := range views {
		for j := range views[i].Holders {
			fix(&views[i].Holders[j])
		}
		for j := range views[i].Queue {
			fix(&views[i].Queue[j])
		}
	}
}

// addCurrentWork gives each entry the task its agent is on now, and the team's board, read as the list is read (task #29014). The claim kept the task it was made under: a hold that
// outlasts its task showed a finished one (#28906 after #28964 began), and a claim made between tasks showed none, with no team. The task is the agent's task in progress on the boards
// of the session the claim came from (any board for a claim with no session); with none in progress the entry has no task, and its team is the board that session is on when it is on
// only one. One lookup per agent and session, whatever the number of rows. A board that cannot be read leaves the entry as it was claimed.
func (h *ResourcesHandler) addCurrentWork(ctx context.Context, views []resourceView) {
	if h.Board == nil {
		return
	}
	type key struct{ agent, session string }
	type work struct {
		task    int
		project string
		ok      bool
	}
	cache := map[key]work{}
	lookup := func(e *entryView) work {
		k := key{e.Agent, e.session}
		if w, hit := cache[k]; hit {
			return w
		}
		var w work
		if e.session != "" {
			boards, err := h.Board.BoardsOfSession(ctx, e.session)
			if err == nil {
				id, project, _, found, err := h.Board.ClaimedTaskOnBoards(ctx, e.Agent, boards)
				if err == nil {
					w = work{int(id), project, true}
					if !found {
						w = work{ok: true}
						if len(boards) == 1 {
							w.project = boards[0]
						}
					}
				}
			}
		} else if id, project, _, found, err := h.Board.ClaimedTaskAnywhere(ctx, e.Agent); err == nil {
			w = work{int(id), project, true}
			if !found {
				w = work{ok: true}
			}
		}
		cache[k] = w
		return w
	}
	fix := func(e *entryView) {
		if w := lookup(e); w.ok {
			e.Task = w.task
			if w.project != "" { // none: the board the claim was made on still says whose it is
				e.Project = w.project
			}
		}
	}
	for i := range views {
		for j := range views[i].Holders {
			fix(&views[i].Holders[j])
		}
		for j := range views[i].Queue {
			fix(&views[i].Queue[j])
		}
	}
}

// addGoals gives each entry whose task has a goal that goal's id and title (#13704, the Queue folder links it): one lookup per board for every task on it, never one per row. A board that cannot be read leaves its entries without a goal: the line itself is unaffected.
func (h *ResourcesHandler) addGoals(ctx context.Context, views []resourceView) {
	if h.Board == nil {
		return
	}
	ids := map[string][]int64{}
	seen := map[string]bool{}
	each := func(f func(*entryView)) {
		for i := range views {
			for j := range views[i].Holders {
				f(&views[i].Holders[j])
			}
			for j := range views[i].Queue {
				f(&views[i].Queue[j])
			}
		}
	}
	each(func(e *entryView) {
		k := e.Project + "#" + strconv.Itoa(e.Task)
		if e.Project != "" && e.Task > 0 && !seen[k] {
			seen[k] = true
			ids[e.Project] = append(ids[e.Project], int64(e.Task))
		}
	})
	goals := map[string]map[int64]board.TaskGoalRef{}
	for project, list := range ids {
		if g, err := h.Board.TaskGoals(ctx, project, list); err == nil {
			goals[project] = g
		}
	}
	each(func(e *entryView) {
		if g, ok := goals[e.Project][int64(e.Task)]; ok && e.Project != "" {
			e.GoalID, e.GoalTitle = g.ID, g.Title
		}
	})
}

// addStuck marks the holders the watcher has told the Orchestrator of (#13705): the Queue folder shows them as Stuck.
func (h *ResourcesHandler) addStuck(views []resourceView) {
	for i := range views {
		for j := range views[i].Holders {
			e := &views[i].Holders[j]
			if d, ok := h.Hook.IdleFor(views[i].Name, e.Agent); ok {
				m := int(d / time.Minute)
				e.IdleMin = &m
			}
			if h.Watch == nil {
				continue
			}
			if info, ok := h.Watch.Stuck(e.ID); ok {
				e.Stuck, e.StuckMin = info.Kind, int(info.Age/time.Minute)
			}
		}
	}
}

// Get answers GET /api/resources/{name}.
func (h *ResourcesHandler) Get(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) { // the owner's alone through Coral Hub (#20257)
		return
	}
	h.reapForRead()
	st, err := h.M.Queue().Status(chi.URLParam(r, "name"))
	if err != nil {
		h.fail(w, err)
		return
	}
	one := []resourceView{viewStatus(st)}
	h.hideShell(r, one)
	h.addCurrentWork(r.Context(), one)
	h.addGoals(r.Context(), one)
	h.addStuck(one)
	h.addMachines(one) // a pool's holds say which machine they are on here too (#13751)
	h.addStats(one)
	routekit.WriteJSON(w, http.StatusOK, one[0])
}

type agentBody struct {
	Pattern      string  `json:"pattern,omitempty"` // a configured pattern name, checked by ClaimRun; never command text
	SubscriberID string  `json:"subscriber_id"`
	Note         string  `json:"note"`
	KeepPlace    bool    `json:"keep_place,omitempty"` // release: a wait that ended without a turn (the CLI's --timeout): the place in line is kept for a grace, not dropped (#13706)
	PollEntry    int64   `json:"poll_entry,omitempty"` // a claim --wait looking again: the entry its first claim queued. If that entry is gone (released, kicked), the answer is "cancelled", not a new place in line (#20345)
	MinMemMB     int     `json:"min_mem_mb,omitempty"` // a claim: the least free memory the box needs (the CLI's --min-mem), on top of the pool's own floor (task #28362)
	RunID        string  `json:"run_id,omitempty"`     // a claim --run: its own id, so two runs of one agent on one resource share its entry and each gives back only its share (#21790)
	RunPID       int     `json:"run_pid,omitempty"`    // a claim --run: the coral-board process that runs the command; believed only from this computer, so a killed run frees its share (#21800)
	WaitPID      int     `json:"wait_pid,omitempty"`   // a claim --wait: the coral-board process that waits; believed only from this computer, so a killed wait is skipped at once and never granted a slot (task #29235)
	ParentPID    int     `json:"parent_pid,omitempty"` // a claim by an agent: the shell that ran coral-board (a job in the background keeps the slot while it runs, #13718)
	ExitCode     *int    `json:"exit_code,omitempty"`  // release of a claim --run: how the run ended, so an agent waiting on it is told (#24452)
	Log          string  `json:"log,omitempty"`        // release of a claim --run: the path of the run's full-output log on the caller's computer, which the "ended" notice names (task #26109)
	Stage        *string `json:"stage,omitempty"`      // renew: how far a claim --run sent to another machine got before its command started ("" clears it, #23727)
}

// agent reads the body and the verified name of the caller.
func (h *ResourcesHandler) agent(w http.ResponseWriter, r *http.Request) (agentBody, string, bool) {
	var body agentBody
	if !routekit.ReadJSONMax(w, r, &body, 4096) {
		return body, "", false
	}
	who, ok := hooks.AttributedTo(w, r, body.SubscriberID)
	if !ok {
		return body, "", false
	}
	who = strings.TrimSpace(who)
	if who == "" {
		routekit.ErrBadRequest(w, "subscriber_id required")
		return body, "", false
	}
	return body, who, true
}

// Claim answers POST /api/resources/{name}/claim: 200 with granted true, or 202 with the place in line.
func (h *ResourcesHandler) Claim(w http.ResponseWriter, r *http.Request) {
	body, who, ok := h.agent(w, r)
	if !ok {
		return
	}
	name := chi.URLParam(r, "name")
	if body.PollEntry > 0 {
		h.M.Queue().TouchPoll(name, who, body.PollEntry) // the ask is counted before the sweep looks for silent places: a late poll is not an abandoned one (#28726)
		h.reapForRead()                                  // a claim --wait looking again: ended leases still end, but no ps and no renewal per poll; the 15 s sweep does those (#27814)
	} else {
		h.reap()
	}
	if body.PollEntry > 0 && !h.M.Queue().HasEntry(name, who, body.PollEntry) {
		routekit.WriteError(w, http.StatusGone, "cancelled", "your place in line for "+cleanText(name, 80)+" was cancelled (released or removed): nothing was claimed")
		return
	}
	runID := cleanText(body.RunID, 64)
	runPID := localRunPID(r, body.RunPID)
	claimCtx := resources.WithWaitPID(resources.WithMinMem(resources.WithSession(r.Context(), routekit.CallerActor(r).Session), clampMinMem(body.MinMemMB)), localRunPID(r, body.WaitPID))
	res, err := h.M.ClaimRun(claimCtx, name, who, cleanText(body.Note, 200), runID, runPID, body.Pattern)
	if err != nil {
		h.fail(w, err)
		return
	}
	if owner, ok := routekit.VerifiedSession(r.Context()); !ok || owner == nil {
		slog.Info("[resource] a claim with no verified session keeps its lease", "agent", who, "resource", name)
	} else if runID == "" && h.Hook != nil && h.ToolCalls != nil { // an agent's plain claim belongs to the tool call it is made in (#13718); run claims (`heavy run`) track their own run_id/run_pid lifecycle (#28361)
		var agentPID int
		if h.AgentPID != nil {
			agentPID = h.AgentPID(owner.SessionName)
		}
		calls := h.ToolCalls(owner.SessionID)
		slog.Info("[resource] a claim by an agent is tied to its tool call", "agent", who, "resource", name, "calls_known", len(calls), "shell_given", body.ParentPID > 1, "session", owner.SessionID)
		h.Hook.BindHand(owner.SessionID, who, name, calls, body.ParentPID, agentPID) // the hook believes the shell only when it is below the agent
	}
	code := http.StatusOK
	if !res.Granted {
		code = http.StatusAccepted
	}
	ev := viewEntry(res.Entry, res.Place)
	granted := ev.Member // a pool's grant is on its member; any other is on the resource itself
	if granted == "" {
		granted = res.Entry.Resource
	}
	if ms, err := h.M.Queue().Status(granted); err == nil {
		ev.Machine = ms.Resource.Machine // the grant says which machine it is on: a pool member's, or the resource's own (#14262: a claim for the mini named no machine, and heavy run took it for the Mac; #14354: heavy run builds the ssh alias from it)
		ev.Where = ms.Resource.Where     // and whether that is here or remote
		ev.Host = ms.Resource.SSHHost()  // design-14170 area 1: what a remote run is reached by
		ev.Label = ms.Resource.Label
		ev.Refuse = ms.Resource.Refuse
	}
	out := map[string]any{"granted": res.Granted, "place": res.Place, "entry": ev}
	var all []resourcequeue.Status
	if !res.Granted {
		all = h.M.Queue().All()
	}
	if steer := resources.Steer(all, name, who, res.Granted, res.Entry.Via); steer != "" { // a wait on a plain Mac resource while a pool box is free (#24197)
		out["steer"] = steer
	}
	routekit.WriteJSON(w, code, out)
}

// Release answers POST /api/resources/{name}/release.
func (h *ResourcesHandler) Release(w http.ResponseWriter, r *http.Request) {
	body, who, ok := h.agent(w, r)
	if !ok {
		return
	}
	h.reap()
	runID := cleanText(body.RunID, 64)
	release := func(key, agent string) error { return h.M.Queue().ReleaseRun(key, agent, runID) }
	if body.KeepPlace {
		release = func(key, agent string) error { return h.M.Queue().Leave(key, agent, resourcequeue.DefaultAwayGrace) }
	}
	name := chi.URLParam(r, "name")
	_, queued := h.M.Queue().WaitingFor(name, who) // a queued place that this release cancels is said so, and a wait still polling for it stops (#20345)
	if err := release(name, who); err != nil {
		h.fail(w, err)
		return
	}
	if runID != "" && !queued && !body.KeepPlace && h.Wake != nil {
		h.Wake(r.Context(), who, FinishedRunTextLog(name, body.ExitCode, runLogFrom(r, body.Log))) // an agent that parked on `coral-board wait` for its run is woken with the result; one that is not parked is not interrupted
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "left_line": queued && !body.KeepPlace})
}

// Unhealthy answers POST /api/resources/{name}/unhealthy (the pool's name): the caller's run on the box it holds failed before its command started, so the pool gives that box no new claim for 15 minutes
// (task #24198). Only the holder of that box's slot may say so, and only for that box; the time is the queue's own, never the caller's.
func (h *ResourcesHandler) Unhealthy(w http.ResponseWriter, r *http.Request) {
	_, who, ok := h.agent(w, r)
	if !ok {
		return
	}
	h.reap()
	member, err := h.M.Queue().MarkUnhealthy(chi.URLParam(r, "name"), who, resourcequeue.MaxUnhealthy)
	if err != nil {
		h.fail(w, err)
		return
	}
	slog.Warn("[resource] a box failed its setup and is closed to new pool claims", "pool", chi.URLParam(r, "name"), "box", member, "minutes", int(resourcequeue.MaxUnhealthy/time.Minute))
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "box": member, "minutes": int(resourcequeue.MaxUnhealthy / time.Minute)})
}

// Renew answers POST /api/resources/{name}/renew.
func (h *ResourcesHandler) Renew(w http.ResponseWriter, r *http.Request) {
	body, who, ok := h.agent(w, r)
	if !ok {
		return
	}
	h.reap() // a lease that ran out is over: it cannot be renewed
	e, err := h.M.Queue().Renew(chi.URLParam(r, "name"), who)
	if err == nil && body.Stage != nil { // a run's stage rides on its renew (#23727)
		err = h.M.Queue().SetStage(chi.URLParam(r, "name"), who, *body.Stage)
	}
	if errors.Is(err, resourcequeue.ErrNotHolder) {
		// Say why and when the hold ended (#22131): a run stopped for a lost slot was told only "kicked, or its lease ran out".
		body := map[string]any{"error": err.Error(), "code": "not_holder"}
		if end, ok := h.M.Queue().LastEnd(chi.URLParam(r, "name"), who); ok {
			body["ended"], body["ended_why"], body["ended_at"] = end.Kind, end.Why, end.At.UTC().Format(time.RFC3339)
		}
		routekit.WriteJSON(w, http.StatusConflict, body)
		return
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"entry": viewEntry(e, 0)})
}

// manager is who may define, remove and reorder: the Operator, or an agent whose own session is a registered Orchestrator by its launch record (can_peek), looked up by the verified session. Never by the name
// or job title an agent gave when it joined: that is caller-supplied (Security, #13613).
func (h *ResourcesHandler) manager(w http.ResponseWriter, r *http.Request) bool {
	actor := routekit.CallerActor(r)
	if actor.IsOperator() {
		return true
	}
	if actor.Kind == routekit.ActorToken && actor.Session != "" && h.Board != nil {
		if is, err := h.Board.SessionIsRegisteredOrchestrator(r.Context(), actor.Session); err == nil && is {
			return true
		}
	}
	routekit.WriteError(w, http.StatusForbidden, "manager_only", "only the Operator or an Orchestrator can define, remove or reorder resources")
	return false
}

// resourceNameRe is a resource's name: letters, digits, dot, dash and underscore. Nothing else is ever printed into an agent's terminal.
var resourceNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// cleanText drops control characters, trims and cuts to n runes: free text others will read.
func cleanText(s string, n int) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if rs := []rune(out); len(rs) > n {
		out = string(rs[:n])
	}
	return out
}

// Define answers PUT /api/resources/{name}.
func (h *ResourcesHandler) Define(w http.ResponseWriter, r *http.Request) {
	if !h.manager(w, r) {
		return
	}
	if r.URL.Query().Get("check") == "1" { // may this caller define? Answers yes and defines nothing (resource setup asks before it reads a box, #17894)
		if !resourceNameRe.MatchString(chi.URLParam(r, "name")) { // the same name check a definition gets, so setup stops before any box is read (#18222)
			routekit.ErrBadRequest(w, "name: letters, digits, dot, dash and underscore, up to 64")
			return
		}
		routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "may_define": true})
		return
	}
	var body struct {
		Slots      int      `json:"slots"`
		Drained    *bool    `json:"drained"`
		Machine    string   `json:"machine"`
		Host       string   `json:"host"`   // the ssh alias of the machine; left out keeps the old one, "none" clears it
		Label      string   `json:"label"`  // the machine's name for people; left out keeps the old one, "none" clears it
		Refuse     []string `json:"refuse"` // left out keeps the old list, ["none"] clears it
		Where      string   `json:"where"`  // here or remote (#14354)
		MaxLeaseS  int      `json:"max_lease_seconds"`
		IdleGraceS int      `json:"idle_grace_seconds"` // task #29236: this resource's own idle grace; 0 keeps the old one, then the queue settings'
		Allowed    []string `json:"allowed"`
		Match      []string `json:"match"`
		Members    []string `json:"members"` // a pool (#13719)
		// Description is the how-to (#17560): required for a resource that is new, and kept when a redefine leaves it out.
		Description string                  `json:"description"`
		Facts       map[string]string       `json:"facts"`        // #17586
		Weight      int                     `json:"weight"`       // its share when work is spread (0: 1)
		Needs       []string                `json:"needs"`        // a pool: what a command it claims needs of the member that runs it
		OverflowFor []string                `json:"overflow_for"` // #27099: left out keeps the old list; ["none"] clears it
		Prelude     string                  `json:"prelude"`      // #24199: the box's setup line; "none" clears it
		Handouts    []resourcequeue.Handout `json:"handouts"`     // task #24837: left out keeps the old ones
		Cleanup     string                  `json:"cleanup"`      // task #24838: the Operator's line runs when a slot goes back; an Orchestrator's is a proposal; "none" clears it
	}
	if !routekit.ReadJSONMax(w, r, &body, 8192) {
		return
	}
	name := chi.URLParam(r, "name")
	if !resourceNameRe.MatchString(name) || (len(body.Members) == 0 && body.Slots < 1) || body.Slots > 100 || len(body.Members) > resourcequeue.MaxMembers || body.MaxLeaseS < 0 || body.MaxLeaseS > 24*3600 || (body.IdleGraceS != 0 && (body.IdleGraceS < int(resourcequeue.MinIdleGrace.Seconds()) || body.IdleGraceS > 24*3600)) || len(body.Allowed) > 100 {
		routekit.ErrBadRequest(w, "name: letters, digits, dot, dash and underscore, up to 64; slots 1 to 100 (none for a pool, which lists up to 8 members); a lease up to a day; an idle grace of 10 seconds to a day; at most 100 allowed agents")
		return
	}
	if body.Where != "" && body.Where != resourcequeue.WhereHere && body.Where != resourcequeue.WhereRemote {
		routekit.ErrBadRequest(w, "where: here (runs on the machine this Coral is on) or remote (runs on another one, through the Operator's ssh alias for it), or leave it out")
		return
	}
	allowed := make([]string, 0, len(body.Allowed))
	for _, a := range body.Allowed {
		if a = cleanText(a, 128); a != "" {
			allowed = append(allowed, a)
		}
	}
	// `runner` in the facts (a box that may be sent runs by the shell hook by itself) and the box's `prelude` (shell text its runs start with) are the Operator's alone, at this computer: never an Orchestrator,
	// never a request that came through the Hub (Security's MUSTs on steps 1 and 4, tasks #24198 and #24199). An Orchestrator who redefines the box keeps the values it has; asking to change one is refused.
	old, _ := h.M.Queue().Status(name)
	drained := old.Resource.Drained
	if body.Drained != nil {
		drained = *body.Drained
	}
	// Task #27682: the team's Orchestrator seat may do what the Operator does here when the Operator's grant says so (orchestrator_grant.resources_enabled, with the main switch); every change it makes is said on
	// its board and logged. Any other agent, and anything through the Hub, is still refused.
	var seat resourceSeat
	operatorHere := operatorAtThisComputer(r)
	if !operatorHere {
		seat = h.resourceSeat(r)
	}
	mayShell := func() bool { return operatorHere || seat.ok }
	if body.Facts[resourcequeue.RunnerFact] != old.Resource.Facts[resourcequeue.RunnerFact] && !mayShell() {
		if _, left := body.Facts[resourcequeue.RunnerFact]; left || old.Resource.Facts[resourcequeue.RunnerFact] == "" {
			routekit.WriteError(w, http.StatusForbidden, "runner_operator_only", "the runner fact says a box may be sent runs by Coral by itself: only the Operator, at this computer, or the team's Orchestrator seat while the Operator's resources setting is on, can set or change it")
			return
		}
		if len(body.Facts) > 0 { // facts given without it replace the list: it is kept as it is (no facts at all keeps the whole old list, runner too)
			body.Facts[resourcequeue.RunnerFact] = old.Resource.Facts[resourcequeue.RunnerFact]
		}
	}
	if body.Prelude != "" && body.Prelude != old.Resource.Prelude && !mayShell() {
		routekit.WriteError(w, http.StatusForbidden, "prelude_operator_only", "a box's prelude is shell text its runs start with: only the Operator, at this computer, or the team's Orchestrator seat while the Operator's resources setting is on, can set or change it")
		return
	}
	cleanup, propose := body.Cleanup, ""
	if cleanup != "" && cleanup != old.Resource.Cleanup && !mayShell() { // another Orchestrator's cleanup is only a proposal: nothing runs until the Operator, or the team's seat (task #27795), approves exactly this text
		cleanup, propose = "", body.Cleanup
	}
	desc := cleanDescription(body.Description)
	if _, missing := h.M.Queue().Status(name); missing != nil && desc == "" {
		routekit.ErrBadRequest(w, "description: a new resource needs one: what it runs, how to reach it (such as ssh buildbox) and its rules, in a few lines of plain text (--description)")
		return
	}
	if err := h.M.Queue().Define(resourcequeue.Resource{Drained: drained, Cleanup: cleanup, Prelude: body.Prelude, Description: desc, Key: name, Slots: body.Slots, Members: cleanMembers(body.Members), Machine: cleanText(body.Machine, 128), Host: cleanText(body.Host, 128), Label: cleanText(body.Label, 128), Refuse: body.Refuse, Where: body.Where, MaxLease: time.Duration(body.MaxLeaseS) * time.Second, IdleGrace: time.Duration(body.IdleGraceS) * time.Second, Allowed: allowed, Match: body.Match, Facts: body.Facts, Weight: body.Weight, Needs: body.Needs, Handouts: body.Handouts, OverflowFor: cleanMembers(body.OverflowFor)}); err != nil {
		h.fail(w, err)
		return
	}
	if propose != "" {
		if err := h.M.Queue().ProposeCleanup(name, propose); err != nil {
			h.fail(w, err)
			return
		}
	}
	if drained != old.Resource.Drained {
		h.announceDrain(r, name, drained)
	}
	st, _ := h.M.Queue().Status(name)
	if seat.ok {
		h.sayResourceChange(r, seat, name, boxShellChanges(old.Resource, st.Resource))
	}
	one := []resourceView{viewStatus(st)}
	h.hideShell(r, one)
	routekit.WriteJSON(w, http.StatusOK, one[0])
}

// Spread answers GET /api/resources/spread?since=4h (task #24213): the spread report, names and counts only, from the queue's history and its state now. The computer owner's alone, like the list.
func (h *ResourcesHandler) Spread(w http.ResponseWriter, r *http.Request) {
	if routekit.RefuseNonOwner(w, r) {
		return
	}
	since := 4 * time.Hour
	if v := r.URL.Query().Get("since"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 || d > resources.HistoryDays*24*time.Hour {
			routekit.ErrBadRequest(w, "since is a length of time such as 4h, at most the record's length")
			return
		}
		since = d
	}
	hist := h.M.History()
	if hist == nil {
		routekit.WriteError(w, http.StatusServiceUnavailable, "no_history", "the queue's own record is not open on this computer")
		return
	}
	h.reapForRead()
	hist.Flush()
	now := time.Now().UTC()
	evs, err := hist.Events(now.Add(-since), now.Add(time.Minute))
	if err != nil {
		routekit.ErrInternalServer(w, "the read failed")
		return
	}
	rep := resources.BuildSpread(evs, h.M.Queue().All(), now.Add(-since), now)
	rep.Dropped = hist.Dropped()
	routekit.WriteJSON(w, http.StatusOK, rep)
}

// operatorAtThisComputer is the Operator's own request here: not an Orchestrator, not an agent, not a request through the Hub.
// resourceSeat is a caller that is a team's Orchestrator seat allowed to set up resources (task #27682): the board it is the seat of, and its member name there.
type resourceSeat struct {
	ok      bool
	project string
	member  string
}

// resourceSeat says whether the request comes from the Orchestrator seat of a team whose grant has the main switch and resources_enabled on. Only an agent session's own token, on this computer: never a request
// through the Hub, never a member whose launch record is not an Orchestrator's, never a session that is not the seat the Operator named. Fail closed on every read error.
func (h *ResourcesHandler) resourceSeat(r *http.Request) resourceSeat {
	if h.Board == nil || r.Header.Get(tunnel.ViaHeader) != "" {
		return resourceSeat{}
	}
	actor := routekit.CallerActor(r)
	owner, verified := routekit.VerifiedSession(r.Context())
	if actor.Kind != routekit.ActorToken || actor.Session == "" || !verified || owner == nil {
		return resourceSeat{}
	}
	sub, err := h.Board.GetSubscriptionBySessionName(r.Context(), actor.Session)
	if err != nil || sub == nil || sub.IsActive == 0 || sub.CanPeek == 0 {
		return resourceSeat{}
	}
	if !h.Board.OrchSeatMayDefineResources(r.Context(), sub.Project, owner.SessionID) {
		return resourceSeat{}
	}
	return resourceSeat{ok: true, project: sub.Project, member: sub.SubscriberID}
}

// boxShellChanges are the words for what changed in the parts of a box only the Operator or the seat may set: the runner fact old -> new, and whether the prelude or the cleanup line was set, changed or cleared
// (their text is not put on the board: other agents do not see a box's shell text, see hidePrelude).
func boxShellChanges(old, cur resourcequeue.Resource) []string {
	var out []string
	if o, n := old.Facts[resourcequeue.RunnerFact], cur.Facts[resourcequeue.RunnerFact]; o != n {
		out = append(out, "runner "+orNone(o)+" -> "+orNone(n))
	}
	if w := textChange(old.Prelude, cur.Prelude); w != "" {
		out = append(out, "prelude "+w)
	}
	if w := textChange(old.Cleanup, cur.Cleanup); w != "" {
		out = append(out, "cleanup "+w)
	}
	return out
}

func orNone(v string) string {
	if v == "" {
		return "none"
	}
	return v
}

func textChange(old, cur string) string {
	switch {
	case old == cur:
		return ""
	case old == "":
		return fmt.Sprintf("set (%d characters)", len(cur))
	case cur == "":
		return "cleared"
	}
	return fmt.Sprintf("changed (%d -> %d characters)", len(old), len(cur))
}

// sayResourceChange posts a Coral notice on the seat's board and logs it, for each change the seat made to a box's runner, prelude or cleanup (task #27682). Nothing is posted when nothing changed.
func (h *ResourcesHandler) sayResourceChange(r *http.Request, seat resourceSeat, box string, changes []string) {
	if len(changes) == 0 {
		return
	}
	text := "[Coral] " + seat.member + " (Orchestrator) changed resource " + box + ": " + strings.Join(changes, "; ") + "."
	slog.Info("resource changed by the Orchestrator seat", "board", seat.project, "member", seat.member, "resource", box, "changes", strings.Join(changes, "; "))
	if _, err := h.Board.PostSystemDefusedMessage(r.Context(), seat.project, "Coral", text, nil); err != nil {
		slog.Warn("resource change notice not posted", "board", seat.project, "error", err)
	}
}

func operatorAtThisComputer(r *http.Request) bool {
	a := routekit.CallerActor(r)
	return a.Kind == routekit.ActorOperator && a.IsOperator() && r.Header.Get(tunnel.ViaHeader) == ""
}

// hidePrelude keeps a box's setup line (shell text) out of every view but the Operator's own: the others see only that there is one (task #24213, QA 2's SHOULD on #24199). The run that needs it asks for it with Prelude.
// hideShell is hidePrelude for this handler's views: the Orchestrator seat that may set a box's shell text (task #27682) also reads it, including another Orchestrator's waiting proposal, so it can approve exactly the line it sees (task #27795).
func (h *ResourcesHandler) hideShell(r *http.Request, views []resourceView) {
	if !operatorAtThisComputer(r) && h.resourceSeat(r).ok {
		return
	}
	hidePrelude(r, views)
}

func hidePrelude(r *http.Request, views []resourceView) {
	if operatorAtThisComputer(r) {
		return
	}
	for i := range views {
		if views[i].Prelude != "" {
			views[i].HasPrelude, views[i].Prelude = true, ""
		}
		if views[i].Cleanup != "" {
			views[i].HasCleanup, views[i].Cleanup = true, ""
		}
		if views[i].CleanupProposed != "" {
			views[i].HasProposal, views[i].CleanupProposed = true, ""
		}
	}
}

// Prelude answers POST /api/resources/{name}/prelude: the box's setup line, to the agent that holds a slot on that box right now (it is what its run starts with) and to nobody else.
func (h *ResourcesHandler) Prelude(w http.ResponseWriter, r *http.Request) {
	_, who, ok := h.agent(w, r)
	if !ok {
		return
	}
	name := chi.URLParam(r, "name")
	for _, st := range h.M.Queue().All() {
		for _, e := range st.Holders {
			box := e.Member
			if box == "" {
				box = st.Resource.Key
			}
			if box == name && e.Agent == who {
				b, err := h.M.Queue().Status(name)
				if err != nil {
					h.fail(w, err)
					return
				}
				routekit.WriteJSON(w, http.StatusOK, map[string]string{"prelude": b.Resource.Prelude})
				return
			}
		}
	}
	routekit.WriteError(w, http.StatusForbidden, "not_holder", "only an agent holding a slot on that box is told its setup line")
}

// Remove answers DELETE /api/resources/{name}.
func (h *ResourcesHandler) Remove(w http.ResponseWriter, r *http.Request) {
	if !h.manager(w, r) {
		return
	}
	if err := h.M.Queue().Remove(chi.URLParam(r, "name")); err != nil {
		h.fail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func entryID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
	if err != nil || id < 1 {
		routekit.ErrBadRequest(w, "entry id")
		return 0, false
	}
	return id, true
}

// Move answers POST /api/resources/entries/{id}/move.
func (h *ResourcesHandler) Move(w http.ResponseWriter, r *http.Request) {
	if !h.manager(w, r) {
		return
	}
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	var body struct {
		How string `json:"how"`
	}
	if err := routekit.DecodeJSONMax(w, r, &body, 1024); err != nil || (body.How != "first" && body.How != "up" && body.How != "down") {
		routekit.ErrBadRequest(w, `how is "first", "up" or "down"`)
		return
	}
	res, err := h.M.Queue().MoveEntry(id, body.How)
	if err != nil {
		h.fail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"moved":    res.Moved,
		"from":     res.From,
		"to":       res.To,
		"resource": res.Resource,
	})
}

// Cancel answers DELETE /api/resources/entries/{id}.
func (h *ResourcesHandler) Cancel(w http.ResponseWriter, r *http.Request) {
	if !h.manager(w, r) {
		return
	}
	id, ok := entryID(w, r)
	if !ok {
		return
	}
	if err := h.M.Queue().Cancel(id); err != nil {
		h.fail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// cleanMembers are the member names of a pool; a name that cannot be a resource becomes one that cannot exist, so the queue refuses the pool.
func cleanMembers(in []string) []string {
	var out []string
	for _, m := range in {
		if resourceNameRe.MatchString(m) {
			out = append(out, m)
		} else {
			out = append(out, "?")
		}
	}
	return out
}

// addMachines gives each hold of a pool the machine of the member it got (#13719).
func (h *ResourcesHandler) addMachines(views []resourceView) {
	machine := map[string]string{}
	for _, st := range h.M.Queue().All() {
		machine[st.Resource.Key] = st.Resource.Machine
	}
	for i := range views {
		for j := range views[i].Holders {
			if e := &views[i].Holders[j]; e.Member != "" {
				e.Machine = machine[e.Member]
			}
		}
	}
}

// cleanDescription keeps a resource's how-to as plain text: control characters dropped (a line break stays), at most 6 lines and 600 characters.
func cleanDescription(s string) string {
	var b strings.Builder
	for _, r := range strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n") {
		if r == '\n' || (!unicode.IsControl(r) && r != '\u2028' && r != '\u2029') {
			b.WriteRune(r)
		}
	}
	lines := strings.Split(strings.TrimSpace(b.String()), "\n")
	if len(lines) > 6 {
		lines = lines[:6]
	}
	out := strings.TrimSpace(strings.Join(lines, "\n"))
	if rs := []rune(out); len(rs) > 600 {
		out = string(rs[:600])
	}
	return out
}

// addStats gives each plain resource the stats of its machine (a pool has none of its own: its members do).
func (h *ResourcesHandler) addStats(views []resourceView) {
	if h.Stats == nil {
		return
	}
	for i := range views {
		if len(views[i].Members) == 0 {
			views[i].Stats = h.Stats.Get(hostOfView(views[i]), views[i].Where)
			if views[i].Stats != nil {
				views[i].Orphans = resources.Orphans(views[i].Stats.Busy, resources.HeldAges(h.M.Queue().All(), views[i].Machine, time.Now()))
			}
		}
	}
}

// localRunPID is a claim's run_pid only when it can be a process of this computer: from loopback and not carried by the Hub's tunnel (#21803: a tunnelled claim's pid is the remote machine's).
func localRunPID(r *http.Request, pid int) int {
	if r.Header.Get(tunnel.ViaHeader) != "" || !hooks.FromLoopback(r) {
		return 0
	}
	return pid
}

// FinishedRunText is the one line an agent waiting on its run is woken with (task #24452).
func FinishedRunText(resource string, exit *int) string {
	return FinishedRunTextLog(resource, exit, "")
}

// runLogFrom is the log path a release names, when it can be believed and typed back safely: from this computer only (a path told through the Hub is another machine's), absolute, plain
// characters only (the notice is typed into a terminal: no quote, parenthesis, backtick, dollar or control character), at most 300 of them. Anything else: "", and the notice leaves the path out.
func runLogFrom(r *http.Request, p string) string {
	if p == "" || len(p) > 300 || r.Header.Get(tunnel.ViaHeader) != "" || !hooks.FromLoopback(r) {
		return ""
	}
	if !strings.HasPrefix(p, "/") && !(len(p) > 2 && p[1] == ':' && (p[2] == '\\' || p[2] == '/')) {
		return ""
	}
	for _, c := range p {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("/\\:._-+@ ", c)) {
			return ""
		}
	}
	return p
}

// FinishedRunTextLog is FinishedRunText with the path of the run's full-output log, when the caller kept one: a filter after --run cannot cut what the log holds.
func FinishedRunTextLog(resource string, exit *int, log string) string {
	how := "ended"
	if exit != nil {
		how = fmt.Sprintf("ended with exit %d", *exit) // no parentheses: PowerShell reads (...) in a typed line as a command to run (TestTypedNoticeCensus on Windows, task #24972)
	}
	if log != "" {
		return "[Coral] Your run on " + board.TypedLabel(resource) + " " + how + ". Its full output is in " + log + ". Read its output."
	}
	return "[Coral] Your run on " + board.TypedLabel(resource) + " " + how + ". Read its output."
}

// ApproveCleanup answers POST /api/resources/{name}/cleanup/approve {"text"}: the yes to an Orchestrator's proposed cleanup line, for exactly that text (a changed proposal is pending again). The Operator at
// this computer, or the team's Orchestrator seat while the Operator's grant has the main switch and the resources setting on (task #27795: the identity layer lets only that seat through, see
// seatResourceRoutes); never another agent, never a request through the Hub. The seat's decision is said on its board.
func (h *ResourcesHandler) ApproveCleanup(w http.ResponseWriter, r *http.Request) {
	var seat resourceSeat
	if !operatorAtThisComputer(r) {
		if seat = h.resourceSeat(r); !seat.ok {
			routekit.WriteError(w, http.StatusForbidden, "cleanup_operator_only", "a cleanup is shell text that Coral runs: only the Operator, at this computer, or the team's Orchestrator seat while the Operator's resources setting is on, can approve it")
			return
		}
	}
	var body struct {
		Text string `json:"text"`
	}
	if !routekit.ReadJSONMax(w, r, &body, 4096) {
		return
	}
	if err := h.M.Queue().ApproveCleanup(chi.URLParam(r, "name"), body.Text); err != nil {
		h.fail(w, err)
		return
	}
	if seat.ok {
		h.sayResourceChange(r, seat, chi.URLParam(r, "name"), []string{fmt.Sprintf("cleanup approved (%d characters)", len(body.Text))})
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// DenyCleanup answers POST /api/resources/{name}/cleanup/deny: the Operator, or the seat as for ApproveCleanup, drops the waiting proposal.
func (h *ResourcesHandler) DenyCleanup(w http.ResponseWriter, r *http.Request) {
	var seat resourceSeat
	if !operatorAtThisComputer(r) {
		if seat = h.resourceSeat(r); !seat.ok {
			routekit.WriteError(w, http.StatusForbidden, "cleanup_operator_only", "only the Operator, at this computer, or the team's Orchestrator seat while the Operator's resources setting is on, can decide a cleanup proposal")
			return
		}
	}
	if err := h.M.Queue().DenyCleanup(chi.URLParam(r, "name")); err != nil {
		h.fail(w, err)
		return
	}
	if seat.ok {
		h.sayResourceChange(r, seat, chi.URLParam(r, "name"), []string{"cleanup proposal denied"})
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// Clean answers POST /api/resources/{name}/clean: run the cleanup of the slots still closed again (after a failure). Only the Operator or a registered Orchestrator may trigger cleanup execution.
func (h *ResourcesHandler) Clean(w http.ResponseWriter, r *http.Request) {
	if !h.manager(w, r) {
		return
	}
	name := chi.URLParam(r, "name")
	if _, err := h.M.Queue().Status(name); err != nil {
		h.fail(w, err)
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]int{"started": h.M.Clean(name)})
}

// Register mounts the resource queue's routes on r (#13613): the list, the spread, each resource and its entries.
func (h *ResourcesHandler) Register(r chi.Router) {
	r.Get("/api/resources", h.List)
	r.Get("/api/resource-spread", h.Spread)
	r.Get("/api/resource-settings", h.Settings)
	r.Put("/api/resource-settings", h.SetSettings)
	r.Post("/api/resource-import", h.Import)
	r.Get("/api/resource-policy", h.GetPolicy)
	r.Put("/api/resource-policy", h.PutPolicy)
	r.Get("/api/resources/{name}", h.Get)
	r.Post("/api/resources/{name}/claim", h.Claim)
	r.Post("/api/resources/{name}/release", h.Release)
	r.Post("/api/resources/{name}/cleanup/approve", h.ApproveCleanup)
	r.Post("/api/resources/{name}/cleanup/deny", h.DenyCleanup)
	r.Post("/api/resources/{name}/clean", h.Clean)
	r.Post("/api/resources/{name}/renew", h.Renew)
	r.Post("/api/resources/{name}/unhealthy", h.Unhealthy)
	r.Post("/api/resources/{name}/prelude", h.Prelude)
	r.Put("/api/resources/{name}", h.Define)
	r.Delete("/api/resources/{name}", h.Remove)
	r.Post("/api/resources/entries/{id}/move", h.Move)
	r.Delete("/api/resources/entries/{id}", h.Cancel)
}

// announceDrain attributes the notice to the verified session's subscription, never a board or name supplied in the body.
func (h *ResourcesHandler) announceDrain(r *http.Request, box string, drained bool) {
	actor := routekit.CallerActor(r)
	who, project := "Operator", ""
	if actor.Kind == routekit.ActorToken && h.Board != nil {
		sub, err := h.Board.GetSubscriptionBySessionName(r.Context(), actor.Session)
		if err != nil || sub == nil {
			return
		}
		who, project = sub.SubscriberID, sub.Project
	}
	action := "undrained"
	if drained {
		action = "drained"
	}
	slog.Info("resource drain changed", "who", who, "board", project, "resource", box, "drained", drained)
	// The Operator has no board subscription. Its changes remain in the system log.
	if project == "" || h.Board == nil {
		return
	}
	text := "[Coral] " + who + " " + action + " resource " + box + "."
	if _, err := h.Board.PostSystemDefusedMessage(r.Context(), project, "Coral", text, nil); err != nil {
		slog.Warn("resource drain notice not posted", "board", project, "error", err)
	}
}

// clampMinMem keeps a claim's --min-mem to something a box could have: 0 (none) up to 64 GB.
func clampMinMem(mb int) int {
	if mb < 0 {
		return 0
	}
	if mb > 65536 {
		return 65536
	}
	return mb
}

// hostOfView is the host a resource's machine is sampled and reached by: its host, or its machine when it has none.
func hostOfView(v resourceView) string {
	if v.Host != "" {
		return v.Host
	}
	return v.Machine
}
