// Package server provides the HTTP server, router, and middleware for Coral.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/limitwaits"
	"github.com/subgentic/coral/internal/live"
	"github.com/subgentic/coral/internal/opencode"
	"github.com/subgentic/coral/internal/operatortouch"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/tracking"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"html/template"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/machinehealth"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/server/routes"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/stallwatch"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/frontend"
)

// Frontend assets are embedded at build time. The directories must exist
// under pkg/frontend/ (with .gitkeep placeholders where empty).
// To serve the real Python frontend, copy src/coral/static/ and
// src/coral/templates/ into these directories before building.

// staticFS is the shared UI assets from pkg/frontend, so the Cloud Hub serves
// the identical frontend.
var staticFS = frontend.Static

// openBoardStore opens the board database; a variable so a test package can start from a migrated copy (UseBoardOpener, #14893). Production never changes it.
var openBoardStore = board.NewStoreWithKey

// UseBoardOpener replaces how the server opens its board database. It is for a test package's TestMain; nothing in the program calls it.
func UseBoardOpener(open func(path, key string) (*board.Store, error)) { openBoardStore = open }

// Server holds dependencies and exposes the HTTP router.
type Server struct {
	merges          *routes.MergesHandler // the Merges view (#24502)
	mergesOnce      sync.Once
	releaseMu       sync.Mutex         // guards releaseTimers
	releasing       sync.WaitGroup     // the release timers not yet finished (#20799)
	releaseTimers   []*time.Timer      // the post-build memory release timers buildBundleFamily set (#20782)
	resourceMgr     *resources.Manager // the resource queue, when it is open (its history file closes with the server, #13671)
	limitWaits      *limitwaits.Store  // the record of the agents' limit waits, when it is open (#21020)
	cloudHandler    *routes.CloudHandler
	liveHandler     *routes.LiveHandler           // Coral Live (#21047); its ticker is StartLive
	cloudMgr        atomic.Pointer[cloud.Manager] // the connector, once SetCloud runs (#3966)
	hubSignin       *auth.HubSignin               // Sign in with Coral Hub (#3966)
	authRoutes      *auth.Routes                  // made in useMiddleware (the Hub sign-in guard needs it), routed in registerAuth
	cfg             *config.Config
	db              *store.DB
	boardStore      *board.Store
	resourceStats   *resources.StatsBoard      // the machines' last samples (registerResources); nil when the queue is off
	resourceQueue   *resourcequeue.Queue       // the resource lines (registerResources); nil when the queue is off
	spendQueues     *routes.SpendQueuesHandler // the spend queues (task #24844)
	backend         ptymanager.TerminalBackend
	terminal        ptymanager.SessionTerminal
	keyStore        *auth.KeyStore
	identity        *routes.IdentityObserver
	router          chi.Router
	indexTmpl       *template.Template
	indexPage       renderedPage // the dashboard page, rendered and compressed once per data
	staticVersion   string       // build version of the static tree: /static/b/<staticVersion>/
	bundleBase      string       // /static/bb/<staticVersion>/ when the bundled family is served (#4228), else ""
	tasksHandler    *routes.TasksHandler
	boardHandler    *routes.BoardHandler
	historyHandler  *routes.HistoryHandler
	sessHandler     *routes.SessionsHandler
	opencode        *opencode.Manager       // one opencode server per opencode agent; stopped with the server
	touches         *operatortouch.Recorder // the Operator's touches of agents, shared by the handlers that record them (#11225)
	sysHandler      *routes.SystemHandler   // the update notice's source is set where the updater is built (registerCloud, #9726)
	remoteAgents    *background.RemoteAgentHub
	hubNeedsRemotes *routes.NeedsYouRemotes // a Hub's reading of its computers' Needs you (#15380); nil off hub mode
	goalMetrics     *routes.GoalMetricsHandler
	systemHandler   *routes.SystemHandler
	workflowHandler *routes.WorkflowHandler
	chiefChecks     *routes.ChiefChecksHandler
	schedHandler    *routes.ScheduleHandler

	// The server's own background work (recoveries, the auto-accept loop) runs on bgCtx and
	// is waited for by Close, before the board database closes (#3914).
	bgCtx     context.Context
	bgStop    context.CancelFunc
	bg        sync.WaitGroup
	closeOnce sync.Once
}

// remoteAgentHubConfig tunes the hub's remote poller. Zero values mean the
// production defaults; only in-package tests set it (to poll quickly).
var remoteAgentHubConfig background.RemoteAgentHubConfig

// templateData is passed to Go templates during rendering.
type templateData = frontend.PageData

// NewWithKey constructs the server and opens its separate board database with
// the same optional SQLCipher key used by the primary store. An error (the API key store
// can't be read or made) is returned, so the tray can show it, never an exit (#4157).
func NewWithKey(cfg *config.Config, db *store.DB, backend ptymanager.TerminalBackend, terminal ptymanager.SessionTerminal, dbKey string) (*Server, error) {
	tightenDataPermissions(cfg.CoralDir()) // #3552
	// Initialize upload directory from config
	routes.InitUploadDir(cfg.CoralDir())
	if db != nil {
		routes.SetUploadSettings(store.NewSessionStore(db).GetSettings)
		routes.SetUploadSessionCheck(func(ctx context.Context, sid string) bool { // an image pasted for an agent is shared only for a session that exists here (#5284)
			ls, err := store.NewSessionStore(db).GetLiveSession(ctx, sid)
			return err == nil && ls != nil
		})
	}

	// Open the board store (separate SQLite DB)
	boardStore, err := openBoardStore(filepath.Join(cfg.CoralDir(), "messageboard.db"), dbKey)
	if err != nil {
		log.Printf("Warning: failed to open board store: %v", err)
	}
	if boardStore != nil && db != nil {
		boardStore.SetSessionsDB(db.Reader())
		if n, err := boardStore.BackfillJobBoards(context.Background()); err != nil { // boards past job runs used are marked, so no search level reads them (#11076)
			log.Printf("[boards] marking the boards job runs used failed: %v", err)
		} else if n > 0 {
			log.Printf("[boards] marked %d boards job runs used", n)
		}
	}
	if boardStore != nil {
		agent.SetBoardGoalsBrief(boardGoalsPromptBlock(boardStore))     // an agent's board system prompt lists the board's open goals (#7296)
		agent.SetBoardWorkersBrief(boardWorkersPromptBlock(boardStore)) // the Orchestrator's system prompt lists the workers its team approved
		agent.SetBoardTeamLed(func(boardName string) bool {             // a team an ask or playbook started: its Orchestrator leads it on its own (#25132)
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			return boardStore.TeamLed(ctx, boardName)
		})
		agent.SetBoardAbilities(routes.BoardAbilitiesSection(boardStore, store.NewSessionStore(db))) // an Orchestrator's system prompt lists what its team's settings let it do (#17622)
	}
	if db != nil {
		routes.SetUploaderLookup(routes.NewUploaderLookup(store.NewSessionStore(db), boardStore))       // each upload records its board, agent and role
		routes.SetUploaderFolderLookup(routes.NewUploaderFolderLookup(store.NewSessionStore(db)))       // an agent on no team keeps its files across a restart by name and folder (#18131)
		routes.SetUploaderTeamCheck(routes.NewUploaderTeamCheck(store.NewSessionStore(db), boardStore)) // the one decision that must not guess: a file for review needs to know the team (#13527) (#5575)
		routes.SetArtifactCircle(routes.NewArtifactCircle(store.NewSessionStore(db), boardStore))       // the one artifact read check: an agent reads what its team's owner owns (#5577)
	}
	applyBoardRekeys(context.Background(), boardStore, db, cfg.CoralDir())

	// Coral doesn't configure MCP servers (#3644): every stored MCP configuration, with the
	// tokens in its env and headers, is removed from the database, and removed for real.
	if n, err := store.WipeMCPConfig(context.Background(), db); err != nil {
		log.Printf("[mcp] clearing stored MCP server settings: %v", err)
	} else if n > 0 {
		log.Printf("[mcp] cleared stored MCP server settings from %d records (Coral no longer configures MCP servers)", n)
	}
	// Coral doesn't send webhooks (#3646): their URLs, usually secrets, are removed from both
	// databases, and removed for real.
	if n, err := store.WipeWebhookData(context.Background(), db); err != nil {
		log.Printf("[webhooks] clearing stored webhook data: %v", err)
	} else if n > 0 {
		log.Printf("[webhooks] cleared stored webhook data (%d records; Coral no longer sends webhooks)", n)
	}
	// connected_apps (OAuth secrets and tokens of a retired feature) is dropped, for real (#3628 F8).
	if n, err := store.DropConnectedApps(context.Background(), db); err != nil {
		log.Printf("[store] dropping the retired connected_apps table: %v", err)
	} else if n > 0 {
		log.Printf("[store] dropped the retired connected_apps table (%d rows)", n-1)
	}
	if boardStore != nil { // a board that could not be opened is logged above and left out (#4888)
		if n, err := boardStore.WipeWebhookURLs(context.Background()); err != nil {
			log.Printf("[webhooks] clearing board subscriptions' webhook URLs: %v", err)
		} else if n > 0 {
			log.Printf("[webhooks] cleared the webhook URL of %d board subscriptions", n)
		}
	}

	// Initialize API key auth
	keyStore, err := auth.NewKeyStore(cfg.CoralDir())
	if err != nil {
		if boardStore != nil {
			boardStore.Close()
		}
		return nil, fmt.Errorf("could not read or create the API key (%s): %w", filepath.Join(cfg.CoralDir(), "api_key"), err)
	}
	// Never log any part of the key (#3356): Settings > Coral Hub and remote access shows it on this machine.
	log.Printf("API key loaded (Settings > Coral Hub and remote access shows it on this computer)")
	// Browser sign-ins live in sessions.db, so they survive a restart (#3949).
	if db != nil {
		keyStore.SetSessionBackend(store.NewBrowserSessions(db))
		keyStore.ApplyRevokeMarker()
	}
	// A data folder this start made private: the API key is renewed (signing out the browser sign-ins above) and the notice says what is
	// left for the person (open_datadir.go).
	replaceAfterOpenDataDir(context.Background(), cfg.CoralDir(), keyStore, db)
	if p := os.Getenv("CORAL_INITIAL_PASSWORD_FILE"); p != "" {
		keyStore.ApplyInitialPasswordFile(p)
	}
	keyStore.SetupCode() // no password yet: the setup code goes to the console (never coral.log)
	if err := keyStore.SetTrustedProxies(os.Getenv("CORAL_TRUSTED_PROXIES")); err != nil {
		log.Printf("[auth] CORAL_TRUSTED_PROXIES ignored: %v", err)
	}
	// require_auth_on_loopback (#3585): read once at startup; PutSettings re-applies it on change.
	// A failed read leaves it at the default (off); it never flips silently on a later read error.
	// CORAL_REQUIRE_AUTH_ON_LOOPBACK overrides the stored value (the HTTP-free recovery, point C).
	if auth.EnvOverridesRequireAuthOnLoopback() {
		auth.SetRequireAuthOnLoopback(auth.ResolveRequireAuthOnLoopback(""))
		log.Printf("[auth] %s overrides the stored require_auth_on_loopback setting", auth.RequireAuthOnLoopbackEnv)
	} else {
		ss := store.NewSessionStore(db)
		st, err := ss.GetSettings(context.Background())
		if err != nil { // a security switch must not fail silently open: say so and retry once (#3585 NIT 3)
			log.Printf("[auth] WARNING: could not read settings for require_auth_on_loopback (%v); retrying once", err)
			st, err = ss.GetSettings(context.Background())
		}
		if err != nil {
			log.Printf("[auth] WARNING: require_auth_on_loopback could not be read (%v); leaving it OFF until the next change saves it", err)
		} else {
			auth.SetRequireAuthOnLoopback(setreg.Bool(st, auth.RequireAuthOnLoopbackSetting))
		}
	}

	if auth.HubOnly() { // hub-only: a credential on this computer too, whatever was stored or set in the environment (#21558)
		auth.SetRequireAuthOnLoopback(true)
	}

	s := &Server{
		cfg:        cfg,
		db:         db,
		boardStore: boardStore,
		backend:    backend,
		terminal:   terminal,
		keyStore:   keyStore,
	}
	s.bgCtx, s.bgStop = context.WithCancel(context.Background())

	// Parse Go templates from embedded FS
	indexTmpl, err := frontend.ParseIndex()
	if err != nil {
		log.Printf("Warning: failed to parse index template: %v (serving placeholder)", err)
	}
	s.indexTmpl = indexTmpl

	s.router = s.buildRouter()

	return s, nil
}

// goBackground runs f on the server's background context, tracked for Close.
func (s *Server) goBackground(f func(ctx context.Context)) {
	s.bg.Add(1)
	go func() {
		defer safego.Recover("server/server:189")
		defer s.bg.Done()
		f(s.bgCtx)
	}()
}

// closeWait bounds how long Close waits for the background work to stop.
const closeWait = 5 * time.Second

// Close stops the server's own background work and closes its board database (#3914). The
// sessions database belongs to the caller, which closes it after this. Call it after the HTTP
// server has stopped; it is safe to call more than once.
// HubLinked reports whether this Coral is enrolled with a Hub (hub-only's first-start hint asks).
func (s *Server) HubLinked() bool { return s.cloudHandler != nil && s.cloudHandler.Linked() }

func (s *Server) Close() {
	ptymanager.SetAutoRecorder(nil) // its handler reads a database this closes
	s.closeOnce.Do(func() {
		if !s.stopReleaseTimers(closeWait) {
			log.Printf("[server] the post-build memory release is still running after %s; closing anyway", closeWait)
		}
		// the post-build memory release is cancelled, or finished, before anything it could touch closes (#20782)
		if s.resourceMgr != nil {
			s.resourceMgr.Close() // writes what the history still holds
		}
		if s.limitWaits != nil {
			_ = s.limitWaits.Close()
		}
		if s.opencode != nil {
			s.opencode.Close() // every opencode server Coral started ends with it, by its own pid
		}
		routes.StopDocIDMigration(s.cfg.CoralDir(), closeWait) // the startup stamping of document ids is a writer in the artifacts folder: it stops, and is waited for, with the rest (#14759)
		if s.bgStop != nil {
			s.bgStop()
		}
		// The server's loops, and the work board requests started after answering (a task's changes.diff, #243): both may
		// still use the board database, so they finish, or closeWait passes, before it closes.
		done := make(chan struct{})
		go func() {
			defer safego.Recover("server/server:206")
			if s.bgStop != nil {
				s.bg.Wait()
			}
			if s.boardHandler != nil {
				s.boardHandler.WaitBackground()
			}
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(closeWait):
			log.Printf("[server] background work still running after %s; closing the board database anyway", closeWait)
		}
		s.cloudHandler.ReleaseDropboxBackup()
		s.sessHandler.ReleaseArtifactStore() // the process-wide tables would keep the closed server in memory (#20892)
		if s.boardStore != nil {
			routes.UnbindArtifactRevisions(s.cfg.CoralDir(), s.boardStore) // the process-wide table would keep the closed server in memory (#20892)
			if err := s.boardStore.Close(); err != nil {
				log.Printf("[server] closing the board database: %v", err)
			}
		}
	})
}

// Router returns the configured chi.Router for use with http.Server.
func (s *Server) Router() chi.Router {
	return s.router
}

// HasRemoteAgents reports whether this server runs the remote agent hub
// (hub mode only). Callers use it to decide whether to start RunRemoteAgents.
func (s *Server) HasRemoteAgents() bool {
	return s.remoteAgents != nil
}

// RunRemoteAgents polls registered remote servers and feeds the merged agent
// list until ctx ends. It blocks until ctx is done, even outside hub mode, so a
// supervisor never sees it return early.
func (s *Server) RunRemoteAgents(ctx context.Context) {
	if s.remoteAgents == nil {
		<-ctx.Done()
		return
	}
	s.remoteAgents.Run(ctx)
}

// StartLinkRemovalRetry asks again, about every hour, for each Hub link whose removal the Hub has not confirmed (#20346).
func (s *Server) StartLinkRemovalRetry(ctx context.Context) {
	if s.cloudHandler != nil {
		s.cloudHandler.StartRemovalRetry(ctx)
	}
}

// liveSend sends one live request through the tunnel of the Hub link via and no other. The pusher and the named-viewer calls (task #25883) both use it.
func (s *Server) liveSend(ctx context.Context, via, path string, body []byte) ([]byte, error) {
	m := s.cloudMgr.Load()
	if m == nil {
		return nil, cloud.ErrNotLinked
	}
	r, err := m.Live(ctx, via, path, body)
	return r.Body, err
}

// liveSendStatus is liveSend with the Hub's status and Retry-After, for the named-viewer calls, which tell the Hub's answers by status (404 not_live, 429, 503).
func (s *Server) liveSendStatus(ctx context.Context, via, path string, body []byte) (live.StatusReply, error) {
	m := s.cloudMgr.Load()
	if m == nil {
		return live.StatusReply{}, cloud.ErrNotLinked
	}
	r, err := m.Live(ctx, via, path, body)
	return live.StatusReply{Status: r.Status, Body: r.Body, WaitS: r.RetryAfter}, err
}

// StartLive runs Coral Live's pusher once a second until ctx ends, sending through the tunnel of the Hub link each live link names (never another). While the gate (live.Open, a const) is shut it does nothing.
func (s *Server) StartLive(ctx context.Context) {
	if s.liveHandler == nil {
		return
	}
	send := s.liveSend
	// Tracked by Close (a pusher left running wrote live_links.json into a data folder a test was removing; it ends with ctx or with Close, whichever comes first).
	s.goBackground(func(bg context.Context) {
		run, stop := context.WithCancel(ctx)
		defer stop()
		defer context.AfterFunc(bg, stop)()
		s.liveHandler.Run(run, send, time.Second)
	})
}

// SetScheduler injects the job scheduler into the tasks handler for launching/killing.
// SetCloud attaches the Cloud Hub connector manager to the /api/cloud routes.
// CloseCloud removes the command-line token at a graceful shutdown (#3285).
func (s *Server) CloseCloud() {
	if s.cloudHandler != nil {
		s.cloudHandler.Close()
	}
}

func (s *Server) SetCloud(m *cloud.Manager) {
	s.cloudMgr.Store(m)
	if s.cloudHandler != nil {
		s.cloudHandler.SetManager(m)
	}
	// Cross-team messages to another Coral go through the same Coral Hub tunnel (#3489).
	if s.boardHandler != nil && m != nil {
		s.boardHandler.SetRelay(m.Relay)
		s.boardHandler.SetRelayArtifact(m.RelayArtifact)
	}
}

func (s *Server) SetScheduler(sched *background.JobScheduler) {
	if s.chiefChecks != nil {
		s.chiefChecks.SetScheduler(sched)
	}
	if s.tasksHandler != nil {
		s.tasksHandler.SetScheduler(sched)
	}
	if s.schedHandler != nil {
		s.schedHandler.SetScheduler(sched)
	}
	if s.boardHandler != nil {
		s.boardHandler.SetGrantedScheduler(sched) // Run now of a job the team's Orchestrator made (audit 1.3)
	}
	if s.sessHandler != nil {
		s.sessHandler.SetKnowledgeScheduler(s.bgCtx, sched)
	}
}

// OpencodeManager is the manager of the opencode servers (the history indexer reads their sessions through it).
func (s *Server) OpencodeManager() *opencode.Manager { return s.opencode }

// SetIndexer injects the session indexer for manual refresh triggers.
func (s *Server) SetIndexer(idx routes.Indexer) {
	if s.systemHandler != nil {
		s.systemHandler.SetIndexer(idx)
	}
	if k, ok := idx.(routes.IndexKicker); ok {
		if s.sessHandler != nil {
			s.sessHandler.SetIndexKick(k.Kick)
		}
		if s.historyHandler != nil {
			s.historyHandler.SetIndexKick(k.Kick)
		}
	}
	if p, ok := idx.(routes.IndexProgress); ok && s.historyHandler != nil {
		s.historyHandler.SetIndexReady(p.FirstPassDone)
	}
}

// SetWorkflowRunner injects the workflow runner into the workflow handler for triggering/killing.
func (s *Server) SetWorkflowRunner(wr *background.WorkflowRunner) {
	if s.sessHandler != nil {
		s.sessHandler.SetKnowledgeWorkflowRunner(wr) // the body of a workflow's "knowledge" step (#25602)
	}
	if s.workflowHandler != nil {
		s.workflowHandler.SetWorkflowRunner(wr)
	}
	if s.boardHandler != nil {
		s.boardHandler.SetAutomationRunner(wr) // the test run, and the question filed again when an approved automation changed (#21505)
	}
}

// SetSummarizeFn injects the summarize function into the history handler for sync resummarize.
func (s *Server) SetSummarizeFn(fn func(ctx context.Context, sessionID string) error) {
	if s.historyHandler != nil {
		s.historyHandler.SetSummarizeFn(fn)
	}
}

// SetGoalGenerator wires the goal generator into the sessions handler (the
// sparkle endpoint) and the metrics endpoint.
func (s *Server) SetGoalGenerator(g *background.GoalGenerator) {
	if s.sessHandler != nil {
		s.sessHandler.SetGoalRequester(g)
	}
	if s.goalMetrics != nil {
		s.goalMetrics.SetStatusProvider(g)
	}
}

// LatestUpload is the digest of the newest artifact the agent session uploaded under name at or after since ("" none): the handoff note the context reset waits for (#14849).
func (s *Server) LatestUpload(sessionID, name string, since time.Time) string {
	return routes.LatestUploadNamed(s.cfg.CoralDir(), sessionID, name, since)
}

// BoardHandler returns the board handler (used by notifier and sleep/wake).
func (s *Server) BoardHandler() *routes.BoardHandler {
	return s.boardHandler
}

// BoardStore returns the board store (used by board notifier background service).
// WriteLoginToken mints the startup dashboard login token and writes it to
// <data>/login_token (#3387). "" when there is no key store.
func (s *Server) WriteLoginToken() (string, error) {
	if s.keyStore == nil {
		auth.RemoveLoginTokenFile(s.cfg.CoralDir()) // no token to give: none left from a run before
		return "", nil
	}
	return s.keyStore.WriteLoginTokenFile(s.cfg.CoralDir())
}

// RemoveLoginToken removes <data>/login_token at a clean shutdown (#3628 F7).
func (s *Server) RemoveLoginToken() {
	auth.RemoveLoginTokenFile(s.cfg.CoralDir())
}

// MintLoginToken mints a fresh single-use dashboard sign-in token (#3387), for an app
// that runs Coral in-process (launch-coral, coral-tray): no API key, file or prompt.
func (s *Server) MintLoginToken() (string, error) {
	if s.keyStore == nil {
		return "", errors.New("no key store")
	}
	return s.keyStore.MintLoginToken()
}

// ServerLost hears that the terminal server went away under running agents: the notice and the recovery (#12592).
func (s *Server) ServerLost(ctx context.Context, loss background.ServerLoss) {
	if s.sessHandler != nil {
		s.sessHandler.ServerLost(ctx, loss)
	}
}

// StartMachineHealth samples this machine's health every 15 s for the feeds (#3444): Coral's own
// process, the agents' process trees (the backend's agent processes), the host, the data folder's
// disk, and the stall watchdog's probe latencies (wd may be nil: the watchdog is off).
// WakeIdleForDelivery wakes an auto-asleep agent for a delivery (#12111) and reports whether the agent is awake; false when there is no sessions handler.
func (s *Server) WakeIdleForDelivery(ctx context.Context, sessionID string) bool {
	return s.sessHandler != nil && s.sessHandler.WakeIdleForDelivery(ctx, sessionID)
}

// SeedStarterSkills adds the example skills Coral ships to the Skills Store, approved and published by Coral (#12463). Quick, once at start; a store that cannot be written is logged.
func (s *Server) SeedStarterSkills(ctx context.Context) {
	routes.NewSkillsHandler(s.db, s.cfg).SeedStarterSkills(ctx)
}

// RunAutoSleep puts agents idle past the Operator's minutes to sleep, once a minute (#12111). It blocks until ctx is done.
func (s *Server) RunAutoSleep(ctx context.Context) {
	if s.sessHandler == nil {
		<-ctx.Done()
		return
	}
	s.sessHandler.RunAutoSleep(ctx)
}

// RunCommentReplyNudges reminds an agent, once, to answer in the thread of an artifact comment that was relayed to it and that it only answered on the board (#11722). It blocks until ctx is done.
func (s *Server) RunCommentReplyNudges(ctx context.Context) {
	if s.sessHandler == nil {
		<-ctx.Done()
		return
	}
	s.sessHandler.RunCommentReplyNudges(ctx)
}

// RunCommentHolds posts the comments held for busy agents once they are free (#14860). It blocks until ctx is done.
func (s *Server) RunCommentHolds(ctx context.Context) {
	if s.sessHandler == nil {
		<-ctx.Done()
		return
	}
	s.sessHandler.RunCommentHolds(ctx)
}

// RunIntakeCloseout closes out the asks POST /api/intake started once their goal closes: the summary to Needs you, the signed callback, the team's sleep (#24682). It blocks until ctx is done.
func (s *Server) RunIntakeCloseout(ctx context.Context) {
	if s.sessHandler == nil || s.boardStore == nil {
		<-ctx.Done()
		return
	}
	routes.NewIntakeCloseout(s.sessHandler, s.boardStore).Run(ctx)
}

// RunMergeBatches keeps the merge queues' release batches current from git until ctx ends (#25153).
func (s *Server) RunMergeBatches(ctx context.Context) {
	if s.boardStore == nil {
		<-ctx.Done()
		return
	}
	mergesHandler(s).RunBatchReconciler(ctx)
}

// AutoWakeAfterRestart wakes the agents that were running when this pty Coral last stopped
// (#3636); startup calls it once, on pty.
func (s *Server) AutoWakeAfterRestart(ctx context.Context) {
	if s.sessHandler != nil {
		s.sessHandler.AutoWakeAfterRestart(ctx)
	}
}

// AgentsSlept hears the agents the session reconciler found dead, for the exit notice and
// auto-resume (#3613).
func (s *Server) AgentsSlept(ctx context.Context, sessionIDs []string) {
	if s.sessHandler != nil {
		s.sessHandler.AgentsSlept(ctx, sessionIDs)
	}
}

// CodexUpdated relaunches, off the reconciler's pass, a Codex agent whose CLI updated itself and exited (#28979).
func (s *Server) CodexUpdated(ctx context.Context, sessionID string) {
	if s.sessHandler != nil {
		safego.Go("server/server:CodexUpdated", func() { s.sessHandler.RelaunchUpdatedCodex(context.WithoutCancel(ctx), sessionID) })
	}
}

// RunDialogWatch reads the awake agents' screens for a prompt that waits for the person (#11437) until ctx ends.
func (s *Server) RunDialogWatch(ctx context.Context) {
	if s.sessHandler != nil {
		s.sessHandler.RunDialogWatch(ctx)
	}
}

// RunArtifactRetention runs #3554's artifact retention job (off unless the Operator sets
// artifact_retention_days) until ctx ends.
func (s *Server) RunArtifactRetention(ctx context.Context) {
	if s.sessHandler != nil {
		s.sessHandler.RunArtifactRetention(ctx)
	}
}

// PurgePastedImages removes the pasted images older than cutoff from the artifact store (#5284); the uploads retention calls it after it removes the files.
func (s *Server) PurgePastedImages(ctx context.Context, cutoff time.Time) {
	if s.sessHandler != nil {
		s.sessHandler.PurgePastedImages(ctx, cutoff)
	}
}

func (s *Server) StartMachineHealth(ctx context.Context, wd *stallwatch.Watchdog) {
	src := machinehealth.Source{DataDir: s.cfg.CoralDir()}
	if ap, ok := s.backend.(ptymanager.AgentProcesses); ok {
		src.AgentPIDs = ap.AgentPIDs
	}
	if wd != nil {
		src.Responsive = func() (machinehealth.Responsiveness, bool) {
			st := wd.Stats()
			return machinehealth.Responsiveness{Last: st.Last, P95: st.P95, LastSlow: st.LastSlow}, true
		}
	}
	sampler := machinehealth.Start(ctx, src)
	if s.sessHandler != nil {
		s.sessHandler.SetMachineHealth(sampler)
	}
}

// ResourceQueue is the resource queue's lines, for the health check (#13707); nil when the queue is off.
func (s *Server) ResourceQueue() *resourcequeue.Queue { return s.resourceQueue }

// OrphanReports are the CPU-bound processes over an hour old that no active claim could own, on each machine of the queue (task #26883), from the last samples: it reads nothing itself, so it never waits on ssh.
func (s *Server) OrphanReports() []background.OrphanReport {
	if s.resourceQueue == nil || s.resourceStats == nil {
		return nil
	}
	all := s.resourceQueue.All()
	now := time.Now()
	var out []background.OrphanReport
	seen := map[string]bool{}
	for _, st := range all {
		r := st.Resource
		if len(r.Members) > 0 || r.Where == "" || seen[r.Machine] {
			continue
		}
		seen[r.Machine] = true
		sample := s.resourceStats.Cached(r.SSHHost(), r.Where)
		if sample == nil {
			continue
		}
		for _, o := range resources.Orphans(sample.Busy, resources.HeldAges(all, r.Machine, now)) {
			out = append(out, background.OrphanReport{Machine: r.Machine, PID: o.PID, Age: time.Duration(o.AgeMin) * time.Minute, CPU: o.CPU, Program: o.Program})
		}
	}
	return out
}

// SetBranches gives the sessions routes the git poller's worktree snapshot (the Branches tab).
func (s *Server) SetBranches(src routes.BranchesSource) {
	if s.sessHandler != nil {
		s.sessHandler.SetBranches(src)
	}
}

func (s *Server) BoardStore() *board.Store {
	return s.boardStore
}

// Proxy returns the LLM proxy instance, or nil if not yet initialized.
// RestoreSleepingBoards restores board pause state for sleeping teams on startup.
func (s *Server) RestoreSleepingBoards() {
	ss := store.NewSessionStore(s.db)
	ctx := context.Background()

	// Clean up orphaned sleeping duplicates (from old wake code that created new rows)
	cleaned, _ := ss.CleanupOrphanedSleeping(ctx)
	if cleaned > 0 {
		log.Printf("Cleaned up %d orphaned sleeping session(s)", cleaned)
	}

	if s.boardHandler == nil {
		return
	}
	s.boardHandler.LoadPaused(ctx) // the Operator's pauses survive a restart (#3668)
	boards, _ := ss.GetSleepingBoardNames(ctx)
	awake, _ := ss.GetAwakeBoardNames(ctx)
	resumed := s.boardHandler.RestoreSleepPauses(boards, awake)
	if len(boards) > 0 {
		log.Printf("Restored pause state for %d sleeping board(s)", len(boards))
	}
	for _, b := range resumed {
		log.Printf("Resumed board %q: the sleep pause was saved before the restart and an agent of it is awake", b)
	}
}

func (s *Server) buildRouter() chi.Router {
	r := chi.NewRouter()
	s.useMiddleware(r)
	s.registerAuth(r)
	h := s.newRouteHandlers()
	s.registerSessions(r, h)
	s.registerCloud(r)
	s.registerSystem(r, h)
	s.registerBoard(r, h)
	s.registerStatic(r)
	r.NotFound(s.notFoundPage) // a page that is not here has a way back (#10281)
	if err := routes.ValidateGuardedRoutes(r, s.cfg.HubMode); err != nil {
		panic(err) // an Operator-only route the guard could never match (#3670)
	}
	if err := routes.ValidateAgentSessionRoutes(r); err != nil {
		panic(err) // a per-session read the agent scope could never match (#5013)
	}
	return r
}

// servePagePath serves the shell for a dashboard page path, with one canonical form (#3532):
// a trailing slash redirects 301 to the path without it (the query kept), and a bare /team or
// /board, which names no view, redirects 301 to /agents. Coral Hub follows the same rule.
func (s *Server) servePagePath(w http.ResponseWriter, r *http.Request) {
	// The ESCAPED path: a redirect built from the decoded one would undo %40, %2F, %3F, %23 and
	// %20 and change what the link means (QA and Security on the 1a delta).
	p := r.URL.EscapedPath()
	clean := strings.TrimRight(p, "/")
	if clean == "/team" || clean == "/board" {
		clean = "/agents"
	}
	if clean != p {
		target := clean
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, target, http.StatusMovedPermanently)
		return
	}
	s.serveIndex(w, r)
}

// DashboardPagePaths are the dashboard's page routes (#3532): each family is its base path and
// everything under it, serving the same shell as "/", GET only, behind the same middleware.
// The client router reads the view from the path and validates its segments; the server
// doesn't. An explicit list, never a NotFound
// catch-all that serves the shell: a miss under /api, /ws, /auth or /static stays a 404 that isn't HTML, and a miss anywhere else gets the small
// "Page not found" page with its way back (not_found_page.go, #10281), which serves no shell and names nothing of the request.
// Coral Hub's webui serves the same families (the contract in #3532's hub spec).
var DashboardPagePaths = []string{
	"/agents", "/agents/*",
	"/chats", "/chats/*",
	"/inbox/goals", "/inbox/goals/*",
	"/inbox/tasks", "/inbox/tasks/*", "/inbox/boards", "/inbox/boards/*",
	"/team/*",
	"/board/*",
	"/inbox/*", // the Inbox folders (#8652): /inbox/<folder>; a bare /inbox is Coral Hub's own page and is not served here
	"/workflows", "/workflows/*",
	"/jobs", "/jobs/*",
	"/automations", "/automations/*", // Workflows and Jobs as one screen (Goal #74): /automations/<folder>[/<id>]; /jobs and /workflows stay and are redirected by the client
	"/analytics", "/analytics/*",
	"/docs", "/docs/*",
	"/servers", "/servers/*",
	"/reef",                // the Reef page (task #21996): the router parses only the bare /reef, so a reload must serve the shell
	"/queue",               // the Queue tab (#16030): the router parses only the bare /queue (a longer path is no page), so a reload must serve the shell (#17385)
	"/skills", "/skills/*", // the Skills tab and one skill's approval view (/skills/<id>): the client router parses them, so a reload must serve the shell (#12078)
}

// noCacheHandler wraps an http.Handler to set Cache-Control headers that force
// the browser to revalidate on every request. This prevents stale JS/CSS after
// a server rebuild.
func noCacheHandler(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		h.ServeHTTP(w, r)
	})
}

// staticBase is the versioned prefix, with its trailing slash, that the shell
// templates put in front of every static URL ("" before the version is known,
// which the templates render as /static/).
func (s *Server) staticBase() string {
	if s.staticVersion == "" {
		return ""
	}
	return "/static/b/" + s.staticVersion + "/"
}

// dashboardCSPBase and dashboardCSPFor are the policy of the dashboard pages (#3515, #5009):
//   - img-src: images only from this server, data: and blob:. A remote image in an agent's
//     post or chat is never fetched (the sanitizer already turns it into a link; this is the
//     second layer). Nothing on these pages needs a remote image (avatars are emoji; icons
//     and the logo are served from /static; external previews are sandboxed iframes).
//   - base-uri 'self' and object-src 'none': no injected <base> or plugin content.
//   - frame-ancestors 'self': no other site can frame the dashboard or the terminal view
//     (clickjacking). Nothing frames these pages but Coral itself: the native app shows them
//     top-level, Coral Hub serves its own copy (its proxy drops this header), and the
//     dashboard's own iframes load agent panels, previews and views, never these pages.
//   - script-src 'self' (#3623 stage 1, #3645 stage 2; Coral Hub's copy has the same): scripts
//     only from this server, and no inline script or on* handler runs. Controls name a data-on-*
//     action that actions.js runs (tests/frontend/action_census.test.mjs keeps the UI free of
//     inline handlers). No eval: nothing in the dashboard or its vendored libraries uses eval or
//     new Function.
//   - form-action 'self': a form can only post to this server.
//   - media-src 'self' blob: data: (Security's SHOULD on #3622): audio and video only from this
//     server, so remote media can't be fetched from the page (agent content can't carry media
//     tags at all; this is the second layer).
//   - default-src 'self' (#5009): every kind of load not named below (fetch, XHR, EventSource, workers, manifest,
//     prefetch) goes only to this server.
//   - connect-src 'self' plus this page's own ws:// and wss:// origin: the live-update and terminal sockets. 'self'
//     covers them in current Chromium and Safari; the explicit origin is for engines that do not match a socket to 'self'.
//     The origin is the Host the page was requested with, and only when it is a plain host[:port].
//   - style-src 'self' 'unsafe-inline': stylesheets from this server, and inline style, which is still needed for two things: some
//     330 style attributes (the markup and the JS templates build them), and the HTML previews (artifact_preview.js, preview_pane.js),
//     which are srcdoc frames: a srcdoc frame inherits this policy on top of its own, so an artifact's own <style> is refused if
//     this one refuses inline style. Inline style cannot run script, and with every other kind of load held to this server (the
//     rest of this policy) it has nowhere to send anything. Dropping it means moving those attributes to classes and serving the
//     previews as documents of their own.
//   - font-src 'self' data: and worker-src 'self' (the service worker): fonts and workers from this server only.
//   - frame-src 'self' http: https: : the dashboard's own frames (agent panels, previews, views, the hub Inbox) are same-origin
//     or srcdoc; the Linked preview (artifact_preview.js) frames an artifact's http(s) address in an empty sandbox, so a
//     frame to a page on another site is the one cross-origin load the dashboard makes on purpose.
//   - Known gap: Chromium applies no directive to <link rel=prefetch>, so a prefetch request is not stopped by this policy (measured
//     under the enforced policy in tests/frontend/dashboard_csp_browser.test.js, which therefore does not assert it). It needs an
//     injected <link> element, which the sanitizers strip; the other loads (fetch, XHR, sockets, stylesheets, fonts, workers,
//     objects, frames) are held.
const dashboardCSPBase = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
	"font-src 'self' data:; form-action 'self'; media-src 'self' blob: data:; img-src 'self' data: blob:; " +
	"frame-src 'self' http: https:; worker-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'"

// plainHost matches a Host header that can go into a source list as it is: letters, digits, '.', '-', and one optional
// ":port", or a bracketed IPv6 literal. Anything else (a space, ';', ',' or a quote) leaves the explicit socket origin out.
var plainHost = regexp.MustCompile(`^([A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(:[0-9]{1,5})?$`)

// dashboardCSPFor is the dashboard's policy for a page requested with this Host: connect-src is this server and its sockets.
func dashboardCSPFor(host string) string {
	connect := "connect-src 'self'"
	if plainHost.MatchString(host) {
		connect += " ws://" + host + " wss://" + host
	}
	return connect + "; " + dashboardCSPBase
}

func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request) {
	tracking.NoteDashboardPageServed() // in memory only: the stall watch (#19088) tells a page never requested from one that never reported ready
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", dashboardCSPFor(r.Host))
	// Team, board and session names are in the page path now (#3532): a link out of the
	// dashboard never carries them in Referer.
	w.Header().Set("Referrer-Policy", "same-origin")
	purgePreSandboxCache(w, r)

	if s.indexTmpl == nil {
		w.Write([]byte(`<!DOCTYPE html><html><body>Template not loaded</body></html>`))
		return
	}
	data := templateData{CoralRoot: s.cfg.CoralRoot, StaticBase: s.staticBase(), ModulePreloads: frontend.StartupModules()}
	unseen := s.launchNoticeUnseen(r)
	data.BootJSON = bootJSON(unseen)
	if s.bundleBase != "" { // the dashboard starts from one script and one stylesheet; the agent pop-out stays on the original files (#4228)
		// No per-module hints: under the bundled prefix every module URL is a stub, and hinting 133 stubs would fetch what the bundle replaces.
		data.StaticBase, data.StylesheetBundle, data.ModulePreloads = s.bundleBase, frontend.BundleStylesheet, nil
	}
	render := func(out io.Writer) error { return s.indexTmpl.Execute(out, data) }
	key := data.CoralRoot + "\x00" + data.StaticBase
	if unseen {
		key += "\x00launch-unseen" // the page differs while the first-launch notice is unseen, so it is cached apart
	}
	if err := s.indexPage.serve(w, r, key, render); err != nil {
		log.Printf("Error rendering index template: %v", err)
		http.Error(w, "Template render error", http.StatusInternalServerError)
	}
}

// chiefRecorded is what the Operator recorded as Chief (#11450), read on every request and the one place that decides it: whether the page is on (the chief_page setting) and, only when the session they
// recorded (chief_session) is a live one on the team they recorded (chief_team), that session and team. Never a team picked by its name: a team an agent made is not Chief. A session that is not live on
// the recorded team comes back empty, with enabled still true.
func (s *Server) chiefRecorded(ctx context.Context) (enabled bool, sessionID, team string) {
	ss := store.NewSessionStore(s.db)
	st, err := ss.GetSettings(ctx)
	if err != nil || !setreg.Bool(st, "chief_page") {
		return false, "", ""
	}
	sessionID, team = strings.TrimSpace(setreg.Text(st, "chief_session")), strings.TrimSpace(setreg.Text(st, "chief_team"))
	if parsed, perr := uuid.Parse(sessionID); perr != nil || parsed.String() != sessionID || team == "" {
		return true, "", ""
	}
	if ls, lerr := ss.GetLiveSession(ctx, sessionID); lerr != nil || ls == nil || ls.BoardName == nil || !s.isRecordedTeam(ctx, *ls.BoardName, team) {
		return true, "", ""
	}
	return true, sessionID, team
}

// chiefBoardID is the id of the board Chief's recorded session is on, or "": the one board whose messages to another team may be labelled "Chief" (#11508). It is what chiefRecorded decides, resolved
// to the board of the LIVE row: the chief_page setting is on, chief_session is a valid session id that is live, and the board that row is on is the recorded chief_team (written as its id or, exactly, its
// label). Never a board picked by its name alone: a team an agent made is not Chief.
func (s *Server) chiefBoardID(ctx context.Context) string {
	ss := store.NewSessionStore(s.db)
	st, err := ss.GetSettings(ctx)
	if err != nil || !setreg.Bool(st, "chief_page") {
		return ""
	}
	sessionID, team := strings.TrimSpace(setreg.Text(st, "chief_session")), strings.TrimSpace(setreg.Text(st, "chief_team"))
	if parsed, perr := uuid.Parse(sessionID); perr != nil || parsed.String() != sessionID || team == "" {
		return ""
	}
	ls, lerr := ss.GetLiveSession(ctx, sessionID)
	if lerr != nil || ls == nil || ls.BoardName == nil || *ls.BoardName == "" {
		return ""
	}
	if id := *ls.BoardName; s.isRecordedTeam(ctx, id, team) {
		return id
	}
	return ""
}

// chiefState answers GET /api/chief: {enabled, session_id, team} of chiefRecorded, for the Hub's own Chief page (#11470). Through Coral Hub it is the computer owner's alone (the route table's owner-only
// mark; the machine refuses a viewer, a guest or a guide here before any setting is read). No data of its own: the session id is the one the page is already addressed by.
func (s *Server) chiefState(w http.ResponseWriter, r *http.Request) {
	if routes.RefuseNonOwner(w, r) {
		return
	}
	enabled, sessionID, team := s.chiefRecorded(r.Context())
	w.Header().Set("Cache-Control", "no-store")
	out := map[string]any{"enabled": enabled, "session_id": sessionID, "team": team}
	if enabled {
		look := chiefLook(s.chiefSettings(r.Context()))
		out["name"], out["avatar"], out["avatar_letter"], out["fronts"] = look.Name, look.Avatar, look.Letter, look.Fronts
	}
	writeChiefJSON(w, out)
}

// chiefSettings is the settings map, empty when it cannot be read.
func (s *Server) chiefSettings(ctx context.Context) map[string]string {
	st, err := store.NewSessionStore(s.db).GetSettings(ctx)
	if err != nil {
		return map[string]string{}
	}
	return st
}

// ChiefLook is what the Operator chose for Chief's face (#11796), every part cleaned: a name of at most 40 characters with no control or direction-changing character, one of the eight avatar colours
// ("1".."8", "1" when it is anything else), at most one letter or digit for the avatar ("" is the name's first letter, drawn by the page) and the team it fronts (the name as written, cleaned the same way).
type ChiefLook struct{ Name, Avatar, Letter, Fronts string }

func chiefLook(st map[string]string) ChiefLook {
	clean := func(v string, max int) string {
		var b strings.Builder
		n := 0
		for _, r := range strings.TrimSpace(v) {
			if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
				continue
			}
			if n++; n > max {
				break
			}
			b.WriteRune(r)
		}
		return strings.TrimSpace(b.String())
	}
	look := ChiefLook{Name: clean(setreg.Text(st, "chief_name"), 40), Avatar: "1", Fronts: clean(setreg.Text(st, "chief_fronts"), 80)}
	look.Avatar = setreg.Enum(st, "chief_avatar") // one of "1".."8", the default "1" for anything else
	for _, r := range strings.TrimSpace(setreg.Text(st, "chief_avatar_letter")) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			look.Letter = strings.ToUpper(string(r))
		}
		break
	}
	return look
}

func writeChiefJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// serveChief is the Operator's phone page for one agent (#11450): the agent popout, with nothing of the app around it. It is a view over the existing routes and
// adds no data of its own. It answers only while chief_page is on (404 otherwise); the agent is the session the Operator RECORDED (chief_session) on the team they recorded
// (chief_team), read on every request, never a team picked by its name: a team an agent made is not Chief.
func (s *Server) serveChief(w http.ResponseWriter, r *http.Request) {
	enabled, sessionID, _ := s.chiefRecorded(r.Context())
	if !enabled {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", dashboardCSPFor(r.Host))
	w.Header().Set("Referrer-Policy", "same-origin")
	w.Header().Set("Cache-Control", "no-store")
	if sessionID == "" || s.indexTmpl == nil {
		w.Write([]byte(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Chief</title></head><body style="font-family:system-ui,sans-serif;padding:24px"><a href="/" style="display:inline-flex;align-items:center;min-height:44px;min-width:44px">Back to Coral</a><p>Chief is not set up on this computer.</p></body></html>`))
		return
	}
	data := templateData{CoralRoot: s.cfg.CoralRoot, EntryMode: "agent", TargetSessionID: sessionID, Chief: true, StaticBase: s.staticBase(), ModulePreloads: frontend.StartupModules(), BootJSON: testHooksBoot()}
	var page renderedPage
	render := func(out io.Writer) error { return s.indexTmpl.Execute(out, data) }
	if err := page.serve(w, r, "", render); err != nil {
		log.Printf("Error rendering the Chief page: %v", err)
		http.Error(w, "Template render error", http.StatusInternalServerError)
	}
}

// isRecordedTeam: the board a live row is on (its id) is the team the Operator recorded, which they may have written as the board's id or as its name (its label, exact: what they see in the dashboard and
// type in coral-board link). The row's own board is the one compared, so a team of that name that the recorded session is not on is not Chief (#11499, QA's Chief walk).
func (s *Server) isRecordedTeam(ctx context.Context, boardID, recorded string) bool {
	if boardID == recorded {
		return true
	}
	if s.boardStore == nil {
		return false
	}
	b, err := s.boardStore.GetBoard(ctx, boardID)
	return err == nil && b != nil && b.Label != "" && b.Label == recorded
}

// serveAgentPopout renders the dashboard bundle in single-agent mode. A valid
// but currently unknown session still gets the shell so the client can
// distinguish indexing lag, a historical session, and a genuinely unknown ID.
func (s *Server) serveAgentPopout(w http.ResponseWriter, r *http.Request) {
	sessionID := chi.URLParam(r, "sessionID")
	parsed, err := uuid.Parse(sessionID)
	if err != nil || parsed.String() != sessionID {
		http.Error(w, "invalid session ID", http.StatusBadRequest)
		return
	}

	// /agent/{server}/{id} addresses an agent on a registered remote. The
	// server segment is only ever echoed to the page, never dialed here, but
	// it must still be a valid slug.
	server := chi.URLParam(r, "server")
	if server != "" && store.ValidateRemoteID(server) != nil {
		http.Error(w, "invalid server ID", http.StatusBadRequest)
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", dashboardCSPFor(r.Host))
	w.Header().Set("Referrer-Policy", "same-origin") // as the dashboard shell (#3532)
	if s.indexTmpl == nil {
		w.Write([]byte(`<!DOCTYPE html><html><body>Template not loaded</body></html>`))
		return
	}
	data := templateData{
		CoralRoot:       s.cfg.CoralRoot,
		EntryMode:       "agent",
		TargetSessionID: sessionID,
		TargetServer:    server,
		StaticBase:      s.staticBase(),
		ModulePreloads:  frontend.StartupModules(),
		BootJSON:        testHooksBoot(),
	}
	// Rendered per request (the data names the session); served with the same
	// revalidation and compression as the dashboard page.
	var page renderedPage
	render := func(out io.Writer) error { return s.indexTmpl.Execute(out, data) }
	if err := page.serve(w, r, "", render); err != nil {
		log.Printf("Error rendering agent popout template: %v", err)
		http.Error(w, "Template render error", http.StatusInternalServerError)
	}
}

// corsSameOrigin is the CORS rule: only this server's own origin, the Origin's host
// being the request's Host (#3511).
func corsSameOrigin(r *http.Request, origin string) bool {
	parsed, err := url.Parse(origin)
	return err == nil && parsed.Host != "" && strings.EqualFold(parsed.Host, r.Host)
}

// markWelcomePending records that the first-launch screen is due, unless the user has
// already chosen (welcome_choice) or it is already due. The dashboard clears it.
func markWelcomePending(db *store.DB) {
	if db == nil {
		return
	}
	if _, err := db.Exec(`INSERT INTO user_settings (key, value)
		SELECT 'welcome_pending', 'True' WHERE NOT EXISTS (SELECT 1 FROM user_settings WHERE key = 'welcome_choice')
		ON CONFLICT(key) DO NOTHING`); err != nil {
		log.Printf("first-launch screen: %v", err)
	}
}

// seedNewInstallInboxWelcome turns on the Inbox's welcome items (#11443) for an install that has never run: the same test as seedNewInstallDiffMode (no row that says it has),
// so it runs before that seed and before the demo workflow and the first-launch screen are marked. An install that has run keeps none and never sees them; the dashboard clears
// the setting when the person hides them or they are all done.
// An install with any session on record or any team on a board is not new, whatever else it lacks (hasBoards: the board database is a separate file).
func seedNewInstallInboxWelcome(db *store.DB, hasBoards bool) {
	if db == nil || hasBoards {
		return
	}
	// The first-team item (#23922) is seeded before both, under the same test.
	if _, err := db.Exec(`INSERT INTO user_settings (key, value)
		SELECT 'inbox_first_team', 'on'
		WHERE NOT EXISTS (SELECT 1 FROM user_settings WHERE key IN ('demo_workflows_seeded', 'welcome_pending', 'welcome_choice', 'git_diff_mode', 'inbox_welcome', 'inbox_welcome_setup'))
		AND NOT EXISTS (SELECT 1 FROM live_sessions) AND NOT EXISTS (SELECT 1 FROM session_index)
		ON CONFLICT(key) DO NOTHING`); err != nil {
		log.Printf("first-team item: %v", err)
	}
	// The set-up row (#18752) is seeded first, under the same test: the inbox_welcome row below would make that test fail.
	if _, err := db.Exec(`INSERT INTO user_settings (key, value)
		SELECT 'inbox_welcome_setup', 'on'
		WHERE NOT EXISTS (SELECT 1 FROM user_settings WHERE key IN ('demo_workflows_seeded', 'welcome_pending', 'welcome_choice', 'git_diff_mode', 'inbox_welcome'))
		AND NOT EXISTS (SELECT 1 FROM live_sessions) AND NOT EXISTS (SELECT 1 FROM session_index)
		ON CONFLICT(key) DO NOTHING`); err != nil {
		log.Printf("inbox welcome set-up row: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO user_settings (key, value)
		SELECT 'inbox_welcome', 'on'
		WHERE NOT EXISTS (SELECT 1 FROM user_settings WHERE key IN ('demo_workflows_seeded', 'welcome_pending', 'welcome_choice', 'git_diff_mode', 'inbox_welcome'))
		AND NOT EXISTS (SELECT 1 FROM live_sessions) AND NOT EXISTS (SELECT 1 FROM session_index)
		ON CONFLICT(key) DO NOTHING`); err != nil {
		log.Printf("inbox welcome items: %v", err)
	}
}

// seedNewInstallDiffMode stores 'Since my last commit' (uncommitted) as the compare mode of a
// new install (#10806). An install that has run before keeps what it had: with no stored value
// that is the branch point, so the server default stays branch_point and only this seed, which runs
// before the demo workflow and the first-launch screen are marked, moves a new one. A previous
// start left demo_workflows_seeded, welcome_pending or welcome_choice behind; a value the user
// stored is never replaced.
func seedNewInstallDiffMode(db *store.DB) {
	if db == nil {
		return
	}
	if _, err := db.Exec(`INSERT INTO user_settings (key, value)
		SELECT 'git_diff_mode', 'uncommitted'
		WHERE NOT EXISTS (SELECT 1 FROM user_settings WHERE key IN ('demo_workflows_seeded', 'welcome_pending', 'welcome_choice', 'git_diff_mode'))
		ON CONFLICT(key) DO NOTHING`); err != nil {
		log.Printf("new install compare mode: %v", err)
	}
}

// envTrue reports whether the environment variable is set to 1 or true.
func envTrue(name string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(name))) {
	case "1", "true", "yes":
		return true
	}
	return false
}

// cacheMarkerCookie records that this browser has had the v1.4.12 cache purge.
const cacheMarkerCookie = "coral_csd"

// purgePreSandboxCache clears this origin's HTTP cache once per browser (v1.4.12, #3168).
//
// Before 1.4.12 /api/artifacts/<digest> served agent-written HTML and SVG inline, with no
// sandbox, as "public, max-age=1y, immutable". A browser that opened such a link keeps that
// response and can answer the same link from it for a year, whatever the server now sends.
// Clear-Site-Data: "cache" drops those entries (the static bundle is versioned and simply
// reloads).
//
// Browsers act on Clear-Site-Data only in a secure context (https, or a loopback host), so
// the marker is set only there: over plain http on a LAN address the header is ignored and
// sent again on every load, and the purge happens as soon as the dashboard is opened over
// https or on this machine.
func purgePreSandboxCache(w http.ResponseWriter, r *http.Request) {
	if _, err := r.Cookie(cacheMarkerCookie); err == nil {
		return
	}
	w.Header().Set("Clear-Site-Data", `"cache"`)
	secure := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	if !secure && !loopbackHost(r.Host) {
		// Ignored here: keep revalidating normally and try again on the next load.
		return
	}
	// The purge runs once: send the full page so it is not a 304 that might bypass the
	// browser's handling of the header.
	r.Header.Del("If-None-Match")
	r.Header.Del("If-Modified-Since")
	http.SetCookie(w, &http.Cookie{
		Name:     cacheMarkerCookie,
		Value:    "1412",
		Path:     "/",
		MaxAge:   30 * 24 * 60 * 60, // a flag, not an identity: if it lapses the purge runs once more (#3682)
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
	})
}

// loopbackHost reports whether a Host header names this machine the way browsers treat as a
// secure context: localhost (and *.localhost), 127.0.0.0/8 or ::1.
func loopbackHost(hostport string) bool {
	host := hostport
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		host = h
	}
	host = strings.TrimSuffix(strings.Trim(host, "[]"), ".")
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// SetUpdateQuitter lets the local "Install update" make this process quit with the exit code the tray reads as "the updater has Coral" (#166); nil (the
// default) offers no install.
func (s *Server) SetUpdateQuitter(fn func() error) {
	if s.cloudHandler != nil {
		s.cloudHandler.QuitForUpdate = fn
	}
}

// SetRestarter lets Settings restart this process (#3460); nil (the default) offers no
// Restart button.
func (s *Server) SetRestarter(fn func() error) {
	if s.cloudHandler != nil {
		s.cloudHandler.Restart = fn
	}
}

// newTeamResolver maps an agent session to its board, for spacing automated sends (#3613),
// cached for 30 s so a notifier pass doesn't query the board database for every send.
func newTeamResolver(bs *board.Store) func(string) string {
	type entry struct {
		team string
		at   time.Time
	}
	var mu sync.Mutex
	cache := map[string]entry{}
	return func(sessionName string) string {
		if bs == nil || sessionName == "" {
			return ""
		}
		mu.Lock()
		if e, ok := cache[sessionName]; ok && time.Since(e.at) < 30*time.Second {
			mu.Unlock()
			return e.team
		}
		mu.Unlock()
		team := ""
		if sub, err := bs.GetSubscriptionBySessionName(context.Background(), sessionName); err == nil && sub != nil {
			team = sub.Project
		}
		mu.Lock()
		cache[sessionName] = entry{team: team, at: time.Now()}
		mu.Unlock()
		return team
	}
}

// noStoreAPI marks every /api/ and /ws response Cache-Control: no-store unless its handler says
// otherwise (#3682, the browser storage audit's finding 4): board content, file previews,
// terminal captures and the rest of Coral's JSON are never kept by a browser or a shared cache.
// It is set before the handler runs, so a handler that chooses its own caching (content-addressed
// artifacts, an ETag-validated reply) replaces it.
func noStoreAPI(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A browser never guesses another type for any answer of Coral's: the /auth pages, the dashboard shell, the static files and the 404 page as much as the API (#4032, Security's #4031 finding 2; #21544).
		// Set before the handler runs; a handler that sets it again sets the same value.
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if p := r.URL.Path; strings.HasPrefix(p, "/api/") || p == "/ws" || strings.HasPrefix(p, "/ws/") {
			w.Header().Set("Cache-Control", "no-store")
			// Another page can't load an answer as an image or a script.
			w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		}
		next.ServeHTTP(w, r)
	})
}

// buildHeaderName carries this server's static build (the /static/b/<build>/ id) on every /api/ answer.
// A dashboard tab left open across a server update still runs the old scripts; it compares the header
// with the build it loaded from and offers a reload (update_banner.js, #3751). Nothing is sent while the
// build is unknown, and it is the same id the page's own URLs carry, so it says nothing new.
const buildHeaderName = "X-Coral-Build"

func (s *Server) buildHeader(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if v := s.staticVersion; v != "" && strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set(buildHeaderName, v)
		}
		next.ServeHTTP(w, r)
	})
}

// testHooksBoot is the boot data a dev build gives its pages when CORAL_TEST_HOOKS=1 (the dashboard test suites): the page installs window.__coralTest (#5015).
// Empty everywhere else, so the page takes the template's default and a release build can never ask for the hooks.
// launchNoticeUnseen is whether this page's reader will be offered the first-launch notice (#14935): a direct request (not the Hub's tunnel) while the current words are not acknowledged. The page says so, so its
// room is reserved before first paint; the notice itself is still read from /api/launch-disclosure, whose answer decides.
func (s *Server) launchNoticeUnseen(r *http.Request) bool {
	if cloud.Tunneled(r) || s.db == nil {
		return false
	}
	ss := store.NewSessionStore(s.db)
	st, err := ss.GetSettings(r.Context())
	if err != nil || routes.LaunchDisclosureSeen(st) {
		return false
	}
	// The notice is drawn only for a person with a local agent, and only while the saved default is Auto (launch_disclosure.js says the same): a page is told to reserve its row only
	// when the notice will draw into it, so a row is never reserved and then given back (#22033).
	if mode := setreg.Enum(st, "default_permission_mode"); mode != "" && mode != "auto" {
		return false
	}
	if config.TestHooksEnvHonoured && os.Getenv("CORAL_TEST_HOOKS") == "1" && r.URL.Query().Get("test_agent") == "1" {
		return true // a dev build's dashboard suites stand in for the live agent row with this (a release build never reads it: TestHooksEnvHonoured is a constant false there)
	}
	n, err := ss.CountLiveSessions(r.Context())
	return err == nil && n > 0
}

// bootJSON is the page's boot data: the mode, the test hooks when they are on, and whether the first-launch notice is unseen.
func bootJSON(launchUnseen bool) template.JS {
	hooks := testHooksBoot() != ""
	if !hooks && !launchUnseen {
		return ""
	}
	out := `{"mode":"local"`
	if hooks {
		out += `,"testHooks":true`
	}
	if launchUnseen {
		out += `,"launch_unseen":true`
	}
	return template.JS(out + `}`)
}

func testHooksBoot() template.JS {
	if config.TestHooksEnvHonoured && os.Getenv("CORAL_TEST_HOOKS") == "1" {
		return template.JS(`{"mode":"local","testHooks":true}`)
	}
	return ""
}

// TranscriptReader is the server-owned incremental reader shared by its background services.
func (s *Server) TranscriptReader() *jsonl.SessionReader {
	if s.sessHandler == nil {
		return nil
	}
	return s.sessHandler.SessionReader()
}
