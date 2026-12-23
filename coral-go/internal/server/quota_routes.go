package server

import (
	"context"
	"net/http"
	"path/filepath"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/agent"
	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/quota"
	"github.com/subgentic/coral/internal/store"
)

// registerQuota serves the subscription quota (task #28569, goal #479): GET /api/quota and POST /api/quota/refresh. Both are the Operator's alone (operatorOnlyRoutes), never through Coral Hub in
// the first version (cloud_routes.golden: never), and no agent tool reads them. Nothing runs until one is asked: there is no poller.
func (s *Server) registerQuota(r chi.Router) {
	ss := store.NewSessionStore(s.db)
	svc := quota.New(
		quota.Claude{Dir: filepath.Join(s.cfg.CoralDir(), "quota")},
		quota.Codex{Paths: func(ctx context.Context) []string {
			// The rate limits belong to the account, not to one agent: the newest rollouts on disk count as well as the live Coral agents' own (task #28758: with no Coral Codex agent live, Codex was left out).
			paths := quota.RecentCodexRollouts(quota.CodexHome())
			live, err := ss.GetAllLiveSessions(ctx)
			if err != nil {
				return paths
			}
			for _, l := range live {
				if l.AgentType == at.Codex {
					if p := jsonl.CodexTranscriptPath(l.SessionID); p != "" {
						paths = append(paths, p)
					}
				}
			}
			return paths
		}},
		quota.Agy{Bin: agyBinary(ss)},
	)
	get := func(force bool) http.HandlerFunc {
		return func(w http.ResponseWriter, req *http.Request) {
			res := svc.Get(req.Context(), force)
			w.Header().Set("Cache-Control", "no-store")
			httputil.WriteJSON(w, http.StatusOK, res)
		}
	}
	r.Get("/api/quota", get(false))
	r.Post("/api/quota/refresh", get(true))
}

// agyBinary is the Antigravity CLI the way Coral's own launch finds it: the path set in Settings > Providers, else the one on PATH; "" when there is none (the quota then shows nothing for agy).
// The setting is read at each look, so a change takes effect without a restart.
func agyBinary(ss *store.SessionStore) func() string {
	return func() string {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		settings, _ := ss.GetSettingsForCLI(ctx)
		p, err := agent.FindCLI(settings, at.Agy) // the configured path, else PATH and the common places, as a launch finds it
		if err != nil {
			return ""
		}
		return p
	}
}
