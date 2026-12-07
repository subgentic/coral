package server

import (
	"context"
	"errors"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/limitwaits"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/store"
)

// registerSpendQueues serves the spend queues (task #24844, queues spec section 4) and starts their one-minute look, which tells the Orchestrators once per budget and period. It does not depend on the
// resource queue: a resource state file that cannot be read leaves the budgets working. With no budget, the look reads nothing and posts nothing.
func (s *Server) registerSpendQueues(r chi.Router) *routes.SpendQueuesHandler {
	ts, ss := store.NewTokenUsageStore(s.db), store.NewSessionStore(s.db)
	h := &routes.SpendQueuesHandler{
		B: s.boardStore,
		Usage: func(ctx context.Context, since string) ([]store.AgentUsageSummary, error) {
			return ts.GetUsageSummaryByAgentBoardGrossUntil(ctx, since, "", "")
		},
		Live: ss.GetAllLiveSessions,
		Waits: func() ([]limitwaits.Wait, error) {
			if s.limitWaits == nil { // read at each call: the limit waits are opened after this
				return nil, nil
			}
			return s.limitWaits.Open()
		},
		Taken: s.queueNameTaken,
		// cheaper_model (task #24847): the Operator's checked live switch for a Claude agent, the stored model for another kind; read through s.sessHandler at each call
		SwitchModel: func(ctx context.Context, sessionID, model string) (bool, error) {
			if s.sessHandler == nil {
				return false, errors.New("the sessions are not running")
			}
			return s.sessHandler.SpendSwitchModel(ctx, sessionID, model)
		},
		// A goal's budget (task #24845) counts what the Cost page's By goal counts: each request once, in the work window of the task it belongs to.
		GoalUsage: func(ctx context.Context, since string) (map[string]routes.GoalSpend, error) {
			from, err := time.Parse(time.RFC3339, since)
			if err != nil {
				return nil, err
			}
			until := time.Now().UTC()
			windows, err := s.boardStore.UsageWindows(ctx, from, until)
			if err != nil {
				return nil, err
			}
			gw := make([]store.GoalUsageWindow, 0, len(windows))
			for _, v := range windows {
				gw = append(gw, store.GoalUsageWindow{TaskID: v.TaskID, Session: v.Session, Board: v.Board, Key: v.GoalKey, Label: v.GoalLabel, Claimed: v.Claimed, Ended: v.Ended})
			}
			buckets, err := ts.GoalUsageSeries(ctx, store.TimeSeriesQuery{Since: since, Until: until.Format("2006-01-02T15:04:05.000Z"), Interval: "1d", GroupBy: "goal", GrossInput: true}, gw)
			if err != nil {
				return nil, err
			}
			out := map[string]routes.GoalSpend{}
			for _, b := range buckets {
				for _, sr := range b.Series {
					g := out[sr.Key]
					g.Tokens += float64(sr.InputTokens + sr.OutputTokens)
					g.CostUSD += sr.CostUSD
					out[sr.Key] = g
				}
			}
			return out, nil
		},
		Notify: func(project string) {
			if s.boardHandler != nil {
				s.boardHandler.NotifyProject(project)
			}
		},
	}
	r.Get("/api/spend-queues", h.List)
	r.Get("/api/spend-queues/{name}", h.Show)
	r.Put("/api/spend-queues/{name}", h.Put)
	r.Delete("/api/spend-queues/{name}", h.Delete)
	r.Post("/api/spend-queues/{name}/spend", h.RecordPaid) // a paid call (task #24846): the agent's own, by its token
	s.goBackground(func(ctx context.Context) { h.Run(ctx, time.Minute) })
	return h
}

// queueNameTaken is the type of a resource or merge queue named name, "" when none is.
func (s *Server) queueNameTaken(ctx context.Context, name string) string {
	if q := s.resourceQueue; q != nil {
		for _, st := range q.All() {
			if st.Resource.Key == name {
				return "resources"
			}
		}
	}
	if qs, err := s.boardStore.ListMergeQueues(ctx); err == nil {
		for _, q := range qs {
			if q.Name == name {
				return "deploys"
			}
		}
	}
	return ""
}
