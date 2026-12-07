package server

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/proctree"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// registerResources serves the resource queue (#13613). Its state is one file under the data folder; a file that cannot be read leaves the routes out and says why, never an empty queue (an agent that holds
// the Mac would be forgotten) and never a server that does not start (upgrades must not break Coral).
func (s *Server) registerResources(r chi.Router, sess *routes.SessionsHandler) {
	rq := routes.NewResourceQueueAnalyticsHandler(nil, s.boardStore)
	r.Get("/api/analytics/resource-queue", rq.Read) // how much the queue is used and whether it helps (#13671): numbers only, the Operator's alone, this computer only; there with no queue too (it says so)
	if s.boardStore == nil {
		// The Operator-only routes the identity guard enforces stay mounted without a board (it refuses to start on a guarded route the router does not serve): they answer 503, like the board's own routes.
		off := func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "resource queue unavailable: the board could not be opened", http.StatusServiceUnavailable)
		}
		r.Post("/api/resources/{name}/cleanup/approve", off)
		r.Post("/api/resources/{name}/cleanup/deny", off)
		return
	}
	stats := &resources.StatsBoard{}
	mgr, err := resources.Open(resources.Options{
		Veto:        func(m resourcequeue.Resource) bool { return stats.Closed(m.Machine, m.Where) }, // a pool takes no new run on a box that is unreachable or out of memory or disk (#17586)
		Path:        filepath.Join(s.cfg.CoralDir(), "resources.json"),
		HistoryPath: filepath.Join(s.cfg.CoralDir(), "resource_history.db"), // the record of the queue's use (#13671): its own small file, so a file that fails loses analytics only
		Priorities:  resources.BoardPriorities{Store: s.boardStore},
		Tell: func(agent, text string) { // a cleanup failed: the Orchestrator of the holder's team is told (task #24838)
			sub, err := s.boardStore.GetSubscription(context.Background(), agent)
			if err != nil || sub == nil {
				slog.Warn("[resource] cleanup failed", "agent", agent, "text", text)
				return
			}
			_, _ = s.boardStore.PostSystemMessage(context.Background(), sub.Project, "Coral Queue", "@Orchestrator "+text, nil)
		},
		Alive: func(agent string) bool { return agentStillOnABoard(s, agent) },
	})
	if err != nil {
		slog.Warn("resource queue is off", "error", err)
		return
	}
	s.resourceMgr = mgr
	rq.SetManager(mgr)
	s.resourceQueue = mgr.Queue()
	hook := resources.NewHook(mgr, resources.HookOptions{
		Procs: func() ([]proctree.Proc, bool) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			return proctree.SnapshotCPU(ctx) // with each process's CPU share: a hold is kept only while something uses it (#14079)
		},
		IdleGrace: idleGraceFromEnv(),
		Notify: func(agent, text string) { // an idle holder lost its slot: the Orchestrator of its team is told
			slog.Info("[resource] idle holder released", "agent", agent, "text", text)
			sub, err := s.boardStore.GetSubscription(context.Background(), agent)
			if err != nil || sub == nil {
				return
			}
			_, _ = s.boardStore.PostSystemMessage(context.Background(), sub.Project, "Coral Queue", "@Orchestrator "+text, nil)
		},
		Agent: func(ctx context.Context, sessionName string) (string, bool) {
			sub, err := s.boardStore.GetSubscriptionBySessionName(ctx, sessionName)
			if err != nil || sub == nil || sub.IsActive == 0 || sub.SubscriberID == "" {
				return "", false
			}
			return sub.SubscriberID, true
		},
		Commands: func(sessionName string) []string { return s.commandsBelowSession(sessionName) },
		Event: func(e resources.HookEvent) {
			slog.Info("[resource] shell hook", "kind", e.Kind, "resource", e.Resource, "pattern", e.Pattern, "agent", e.Agent, "why", e.Why) // the pattern, never the command
		},
	})
	if sess != nil {
		sess.SetResourceHook(hook)
	}
	watch := resources.NewWatcher(mgr, resources.WatchOptions{
		Signal: func(agent string) (string, time.Time) {
			sub, err := s.boardStore.GetSubscription(context.Background(), agent)
			if err != nil || sub == nil || sub.SessionName == "" || sess == nil {
				return "", time.Time{} // not readable: left alone
			}
			kind, since := sess.ResourceSignal(naming.SessionIDFromName(sub.SessionName))
			if kind == resources.SignalIdle {
				cmds, known := s.commandsBelowSessionKnown(sub.SessionName)
				return resources.GuardIdle(kind, since, known, len(cmds))
			}
			return kind, since
		},
		Notify: func(agent, text string) { // the Orchestrator of the holder's team; a failed post loses the notice only
			sub, err := s.boardStore.GetSubscription(context.Background(), agent)
			if err != nil || sub == nil {
				return
			}
			slog.Info("[resource] holder stuck", "agent", agent, "text", text)
			_, _ = s.boardStore.PostSystemMessage(context.Background(), sub.Project, "Coral Queue", "@Orchestrator "+text, nil)
		},
	})
	s.goBackground(func(ctx context.Context) { // every 15 s: slots whose call ended while a background job ran go back when the job does (#13718), and a holder stuck at a prompt is looked at (#13705)
		t := time.NewTicker(15 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				hook.Sweep()
				watch.Check()
			}
		}
	})
	s.goBackground(func(ctx context.Context) { // every minute: each box's numbers are read in the background so a pool's veto always has them (#17586), and a page or a claim never waits on a first read
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		for {
			for _, st := range mgr.Queue().All() {
				if ctx.Err() != nil {
					return
				}
				if len(st.Resource.Members) == 0 && st.Resource.Where != "" {
					stats.Get(st.Resource.Machine, st.Resource.Where)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
		}
	})
	h := &routes.ResourcesHandler{M: mgr, Board: s.boardStore, Hook: hook, Watch: watch, Stats: stats}
	h.Wake = func(ctx context.Context, agent, text string) bool { // read when a run ends: the board handler is made after the queue
		return s.boardHandler != nil && s.boardHandler.WakeWaitingAgent(ctx, agent, text)
	}
	if sess != nil {
		h.ToolCalls = sess.ToolCallsInFlight // an agent's hand claim is tied to the tool call it is made in (#13718)
		h.AgentPID = s.sessionPID
	}
	r.Get("/api/resources", h.List)
	qh := &routes.QueuesHandler{R: h, B: s.boardStore, M: mergesHandler(s), Spend: s.spendQueues} // the one read over resources and merges (#24836), apply/check from a definition (task #24849), and the spend queues (task #24844)
	r.Get("/api/queues", qh.List)
	r.Get("/api/queues/templates", qh.Templates)
	r.Put("/api/queues/{name}", qh.Apply)
	r.Get("/api/queues/{name}", qh.Show)
	r.Get("/api/resource-spread", h.Spread)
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

// agentStillOnABoard is the queue's "is this agent alive": it still has an active subscription on some board. An agent that was removed (or the Operator's name) loses its place; a database error keeps it, because
// dropping a holder on a read failure would hand the Mac to a second agent.
func agentStillOnABoard(s *Server, agent string) bool {
	if agent == "Operator" {
		return true
	}
	sub, err := s.boardStore.GetSubscription(context.Background(), agent)
	return err != nil || sub != nil
}

// sessionPID is the agent's own process, 0 when the backend cannot say.
func (s *Server) sessionPID(sessionName string) int {
	p, ok := s.backend.(ptymanager.SessionPIDProvider)
	if !ok {
		return 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	pid, err := p.SessionPID(ctx, sessionName)
	if err != nil || pid <= 1 {
		return 0
	}
	return pid
}

// commandsBelowSession is the command lines of the processes the session's agent has started that still run, or nil when that is not known (no per-session process, no ps): the hook then gives a slot back
// when the call ends.
func (s *Server) commandsBelowSession(sessionName string) []string {
	cmds, _ := s.commandsBelowSessionKnown(sessionName)
	return cmds
}

// commandsBelowSessionKnown is commandsBelowSession with whether the answer is known: an empty list that is known means nothing runs below the agent, an unknown one says nothing.
func (s *Server) commandsBelowSessionKnown(sessionName string) ([]string, bool) {
	p, ok := s.backend.(ptymanager.SessionPIDProvider)
	if !ok {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	pid, err := p.SessionPID(ctx, sessionName)
	if err != nil || pid <= 1 {
		return nil, false
	}
	return proctree.CommandsBelow(ctx, pid)
}

// idleGraceFromEnv is CORAL_RESOURCE_IDLE_GRACE (a duration like 40s) for the isolated runs that test the idle release; unset or bad: the default of 3 minutes.
func idleGraceFromEnv() time.Duration {
	d, err := time.ParseDuration(os.Getenv("CORAL_RESOURCE_IDLE_GRACE"))
	if err != nil || d < 10*time.Second {
		return 0
	}
	return d
}
