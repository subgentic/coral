package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"io/fs"
	"log"
	"log/slog"
	"net/http"
	"path/filepath"
	"time"

	"github.com/go-chi/cors"
	"github.com/subgentic/coral/internal/agent"
	"github.com/subgentic/coral/internal/agentsignin"
	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/logexit"
	"github.com/subgentic/coral/internal/opencode"
	"github.com/subgentic/coral/internal/operatortouch"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/internal/serverproof"
	"github.com/subgentic/coral/internal/sshprov"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/terminalinput"
	"github.com/subgentic/coral/internal/tracking"
	"github.com/subgentic/coral/pkg/hubowner"
	"github.com/subgentic/coral/pkg/tunnel"
)

// The router is built in this order; registration and wiring order are as they were in one
// function (#3825 F2), and buildRouter in server.go calls these in sequence.

// routeHandlers are the handlers more than one register function uses.
type routeHandlers struct {
	sess     *routes.SessionsHandler
	sys      *routes.SystemHandler
	hist     *routes.HistoryHandler
	sched    *routes.ScheduleHandler
	workflow *routes.WorkflowHandler
	theme    *routes.ThemesHandler
	teams    *routes.TeamsHandler // set by registerSystem, used by registerBoard
}

// useMiddleware: the middleware chain, in order: recovery, headers, the Hub guard, CORS, auth and the identity checks.
func (s *Server) useMiddleware(r *chi.Mux) {
	// Middleware
	r.Use(recoverer)            // logs through coral.log's redaction (#3763)
	r.Use(routes.BodyLimit)     // every request body capped (#3998)
	r.Use(routes.WriteDeadline) // a reply to a client that never reads it is cut after 60 s, per write (#4602)
	r.Use(httputil.GzipAPI)     // /api/ JSON over 1 KB, gzipped for a client that accepts it (#3724)
	r.Use(noStoreAPI)
	r.Use(s.buildHeader)
	if routerTestWrap != nil { // nil outside tests (router_link_seam.go)
		r.Use(routerTestWrap(s.db))
	}

	// Requests that came through the Cloud Hub tunnel (marked by the connector) are
	// re-checked against the connector's route policy before anything else sees them.
	r.Use(routes.EnrollmentQRLocalOnly)                              // the secret-bearing image is absent through every tunnel
	r.Use(auth.HubOnlyGate(cloud.TunneledAuthentic, cloud.Tunneled)) // hub-only: a proxied request is refused here, before anything else (#21558)
	r.Use(cloud.Guard(routes.MaxModeFromSettings(store.NewSessionStore(s.db))))
	// The connector's stamp of which Hub link a request arrived on and which Hub person is behind it (#20312): a request with no known link is refused, the pair goes in the context for
	// every writer, and Allow (which allows everything in this build) is the one check point.
	linkStamps := store.NewCloudStore(s.db, nil)
	r.Use(cloud.LinkStamp(linkStamps.LinkExists, cloud.AskAllow(linkStamps))) // a request that answers an ask passes only for a link that may answer that kind (#20413)
	// A request a Hub carries on a relayed kind's route with the four Coral-Device-* headers is checked here, before any handler: the signed text is rebuilt from this computer's own state (#20879).
	relayedVerifier := func() *devicekey.Verifier {
		m := s.cloudMgr.Load()
		if m == nil {
			return nil
		}
		return m.NewDeviceVerifier(store.NewSessionStore(s.db))
	}
	relayedOwner, _ := routes.LinkOwnerSources(linkStamps)
	requireDevice := routes.RequireTrustedDeviceReader(store.NewSessionStore(s.db).GetSettings) // read on each request; an unreadable store keeps the last value, or is on (#21931)
	r.Use(routes.RelayedGuard(relayedVerifier, relayedOwner, requireDevice))
	routes.SetRelayedSpoolDir(s.cfg.CoralDir())                                                      // where a signed upload over 1 MiB is held while it is hashed (#21917)
	routes.SetRelayedSignerMode(func(ctx context.Context, kid string) (string, bool, bool, string) { // #20966: the mode of the device that signed a relayed join request, and whether it is the owner's, from this computer's own list
		v := relayedVerifier()
		if v == nil {
			return "", false, false, ""
		}
		k, err := v.Store.ActiveDeviceKey(ctx, kid, time.Now())
		if err != nil {
			return "", false, false, ""
		}
		owner, _ := k.PairState()
		return k.Mode, owner, true, k.Origin
	})
	routes.SetRelayedSignerLabel(func(ctx context.Context, kid string) string { // #24095: the notice names the device by its label
		if v := relayedVerifier(); v != nil {
			if k, err := v.Store.ActiveDeviceKey(ctx, kid, time.Now()); err == nil {
				return k.Label
			}
		}
		return ""
	})
	routes.SetRelayedMemberVerify(func(ctx context.Context, digest []byte, kid, sig string) (string, error) { // #20883: the owner's device signing a grant that a Hub carried
		v := relayedVerifier()
		if v == nil {
			return "", errors.New("no device verifier")
		}
		return v.VerifyOwnerGrant(ctx, digest, kid, sig, time.Now())
	})
	// A tunneled write on a route in pairRecordedRoutes leaves one Operator-actions row with the link and the Hub person, after its handler (#20369); the census (pair_census_test.go) proves each one.
	r.Use(routes.RecordPairWrites(s.boardStore, pairRecordedRoutes, pairUpgradeRoutes, r))
	// What the owner's signed grants give a Hub person (#20473, S2): the better of their live grants, lowered by the link's cap read now, must reach the route's tier; the table is read on every request.
	cloud.LinkEnded = func(ctx context.Context, linkID string) {
		if s.boardStore == nil {
			return
		}
		if n, err := s.boardStore.RevokeMemberGrantsOfLink(context.WithoutCancel(ctx), linkID, time.Now()); err != nil {
			slog.Warn("[cloud] could not end the access given through a link that ended", "link", linkID, "error", err)
		} else if n > 0 {
			slog.Info("[cloud] the access given through a link that ended was ended with it", "link", linkID, "grants", n)
		}
		if err := s.boardStore.ForgetHubPeopleOfLink(context.WithoutCancel(ctx), linkID); err != nil { // the names given through it (#25340); the names themselves are never logged
			slog.Warn("[cloud] could not forget the names given through a link that ended", "link", linkID, "error", err)
		}
	}
	linkCap := func(ctx context.Context, id string) (tunnel.Mode, bool) {
		ls, err := store.NewCloudStore(s.db, nil).ListLinks(ctx)
		if err != nil {
			return tunnel.TierNever, false
		}
		for _, l := range ls {
			if l.LinkID == id && l.State == store.LinkStateActive {
				m, ok := tunnel.ParseMode(l.MaxMode)
				return m, ok
			}
		}
		return tunnel.TierNever, false
	}
	r.Use(MemberGrantGuard(s.boardStore, linkCap))
	// A stream already open when a grant ends, expires or is lowered is closed within a moment, not left to run on (#20581 b, B4).
	s.goBackground(func(ctx context.Context) { RunMemberGrantSweeper(ctx, s.boardStore, linkCap, memberGrantSweepEvery) })
	// Through Coral Hub, no path under the home directory and no hidden file names (#3559).
	r.Use(routes.HubPaths)
	r.Use(routes.HubTargetByList(s.ownHubServerID)) // acting on one agent or team through the hub: the server the hub names must be this one, for every route in tunnel.HubTargetPatterns (#16032, task #28939 item 5.4)
	// While Coral listens on this computer only, a request that came through a proxy is worth a warning (never a refusal) (#21527).
	r.Use(s.watchForProxy)
	// NOTE: middleware.RealIP was intentionally removed. It rewrites r.RemoteAddr
	// from X-Forwarded-For headers, which would allow an attacker to spoof
	// 127.0.0.1 and bypass auth.IsLocalhost(). Coral is a desktop app with no
	// reverse proxy, so RealIP is not needed.

	// CORS: only this server's own origin (the Origin's host is the request's Host,
	// which also covers remote access by IP or hostname). Other ports of localhost are
	// NOT allowed: a page there is the same site as the dashboard, so the sign-in
	// cookie goes with its requests (#3511).
	r.Use(cors.Handler(cors.Options{
		AllowOriginFunc:  corsSameOrigin,
		AllowedMethods:   []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowedHeaders:   []string{"*"},
		AllowCredentials: true,
	}))

	// A write from another page in a browser is refused before any auth: a page on
	// another localhost port or any site can make the browser send one (#3511). Behind a
	// reverse proxy that rewrites Host, a trusted proxy's X-Forwarded-Host is Coral's own host
	// too (loopback, or CORAL_TRUSTED_PROXIES).
	r.Use(routes.ForeignBrowserWrites(s.keyStore.ForwardedHost))

	// API key auth — gates remote access behind an auto-generated key.
	// Localhost connections bypass auth entirely.
	// The auth routes are made here: Sign in with Coral Hub's guard (#3966) runs right after the
	// sign-in middleware, on every route.
	s.authRoutes = auth.NewRoutes(s.keyStore)
	if s.keyStore != nil {
		r.Use(auth.Middleware(s.keyStore))
		// Ending a browser session closes its open WebSockets too (#3966 (c)).
		r.Use(s.keyStore.SessionRequests)
		s.hubSignin = s.newHubSignin(s.authRoutes)
		r.Use(s.hubSignin.HubSessionGuard)
	}

	// Debug request logger (session/ws calls only, when CORAL_DEBUG=1)
	r.Use(routes.DebugRequestLogger)
	// First of the board's guards: a body's identity keys are in one spelling, so every guard
	// below reads what the handler decodes (#4233).
	r.Use(routes.CanonicalIdentityKeys)
	// Board identities never carry control characters (#3376).
	r.Use(routes.RejectBadIdentities)
	// Through Coral Hub, nobody acts with an orchestrator's rights on a board (#3377).
	r.Use(routes.TunnelIdentityGuard(s.boardStore, func(r *http.Request) bool {
		return s.cloudHandler != nil && s.cloudHandler.HubOperatorAllowed(r)
	}))
	// Record API traffic centrally so clients do not need to post metrics.
	r.Use(routes.RequestMetrics(s.db))
	// Identity phase 1 (#3387): who each request is from; mismatches logged, never refused.
	s.identity = routes.NewIdentityObserver(s.db, s.boardStore, s.keyStore.HasValidSession)
	sshprov.UseOwnKnownHosts(filepath.Join(s.cfg.CoralDir(), "ssh_known_hosts"))             // the hub's ssh checks, and a confirmed host key is written, in its own file: no host block can point the check elsewhere or turn it off (#12027)
	if d := sshprov.UseControlDir(filepath.Join(s.cfg.CoralDir(), "ssh_control")); d != "" { // one shared SSH session per far computer (#12221): the folder is the hub user's alone, and sharing is off when it cannot be made so
		log.Printf("[ssh] sharing one SSH session per computer, sockets in %s", d)
	}
	s.identity.SetHubOwnerDir(s.cfg.CoralDir(), routes.ProcessStart) // the self-hosted hub's owner stamp (#11378): verified against a secret only a human act writes
	// In every mode a bare local caller needs a credential (#3421 v2): the API key or a
	// command-line signature (checked once here, then marked for the cloud routes).
	s.identity.SetVerifiers(s.keyStore.HasValidKey, func(r *http.Request) (*http.Request, bool) {
		if s.cloudHandler == nil {
			return r, false
		}
		return s.cloudHandler.VerifyCLI(r)
	})
	s.identity.SetLinkKeys(func(ctx context.Context, key string) (string, bool) { return s.cloudHandler.VerifyLinkKey(ctx, key) }) // a self-hosted Hub's request key: three calls only (#20944)
	s.identity.SetLinkKeyRevoked(func(ctx context.Context, key string) bool { return s.cloudHandler.LinkKeyWasRevoked(ctx, key) }) // a closure: the handler is made after this line runs (#21645)
	s.identity.SetLinkKeyFailures(s.keyStore.RecordLinkKeyFailure)                                                                 // a wrong request key is throttled like a wrong API key (#21220)
	s.identity.SetHostedLinks(linkStamps.HostedLink)                                                                               // a key link's request is never the person (#21220, Security's round 1 MUST)
	s.identity.SetKeyLinkHubs(linkStamps.KeyLinkHubID)                                                                             // the hub id a key link's Hub gave at its join: its owner stamps are checked against the secret held under exactly that id (#21261)
	s.identity.SetKeyLinks(func(w http.ResponseWriter, r *http.Request, keyID string) bool {
		return s.cloudHandler.ServeKeyLink(w, r, keyID)
	}) // a linked request key, through its link (#21220)
	s.identity.SetOtherUser(func(r *http.Request) bool { return s.cloudHandler != nil && s.cloudHandler.OtherUser(r) })
	if s.cfg.StrictLocalAuth {
		// Phase 2 (#3418): refuse what the report lists instead of logging it.
		log.Printf("[identity] strict local auth is on: requests from this computer need an agent session token, the dashboard sign-in (coral open) or a command-line signature")
		s.identity.SetStrict()
	}
	r.Use(routes.BoardResolveMemo) // one board resolve per request, shared by the identity layer and the resolver below (#4303)
	r.Use(s.identity.Middleware)
	// One write budget per agent session for the routes an agent can loop on (#4602): a burst of 60, then 240 a minute.
	r.Use(routes.AgentWriteLimit())
	// Nobody but the Operator writes as the Operator; after the identity binding, so its 403 stands (#4207).
	r.Use(routes.RejectOperatorImpersonation)
	// A board's name in /api/board/<key>/... resolves to its id (#3536), after the identity
	// checks so only an authenticated caller sees an ambiguity's candidates.
	r.Use(routes.BoardKeyResolver(s.boardStore, store.NewSessionStore(s.db)))
	// Idempotency-Key for the six routes that start something, through Coral Hub (#5841): last, so that only a request the layers above admitted is recorded.
	// The routes are named once, by tunnel.ForwardsIdempotencyKey, which is also what the connector and the hub proxy forward the header by.
	r.Use(routes.NewIdempotency().Middleware)
	// A server collaborator on Analytics, Resources, Queues or Automations (task #29335): the area's local switch is asked here, before any handler, and off answers 403 collab_area_off.
	r.Use(routes.CollabAreaGate(store.NewSessionStore(s.db).GetSettings))
	// The Operator's clicks that are recorded by their route (#13609): after the handler answered 2xx, for a person only.
	r.Use(routes.ActivityRecorder(s.boardStore, func(id string) string { return routes.StoredFileName(s.cfg.CoralDir(), id) })) // a file click names the file (#14422)
}

// registerAuth: the health check and the sign-in routes.
func (s *Server) registerAuth(r *chi.Mux) {
	// Health check — the native app polls this every 5s to detect crashes.
	// Auth middleware bypasses localhost.
	r.Get("/api/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		// "version" is additive; older hubs ignore unknown fields.
		// "hub" tells the frontend whether to show the multi-server UI.
		// "instance_id" names this server run: a command that found its address in the data folder's lock file checks it before it sends a credential (config.VerifiedServer).
		_, leftover := hubowner.Leftover(s.cfg.CoralDir()) // an older single-file secret a hub's link shadows (#21251): a flag only, never a name
		json.NewEncoder(w).Encode(map[string]any{"hub_owner_leftover": leftover, "status": "ok", "version": config.ReportedVersion(), "hub": s.cfg.HubMode, "instance_id": s.cfg.InstanceID, "hub_owner_stamp": hubowner.Installed(s.cfg.CoralDir()), "hub_owner_stamp_at": stampAt(s.identity), "hub_owner_routes": hubowner.RoutesVersion, "hub_owner_links": hubowner.LinksVersion})
	})

	// Auth endpoints
	authRoutes := s.authRoutes
	authRoutes.SetStrictLocal(s.cfg.StrictLocalAuth) // /auth here shows the locked page (#3418)
	// The key routes need the Operator the identity layer verified, strict or not (#4290).
	authRoutes.SetOperatorCheck(func(r *http.Request) bool {
		a, ok := routes.ActorOf(r.Context())
		return ok && a.Kind == routes.ActorOperator && a.IsOperator()
	})
	r.Get("/auth", authRoutes.AuthPage)
	r.Post("/auth/key", authRoutes.ValidateKey)
	r.Post(auth.LocalOpenPath, authRoutes.LocalOpen) // "Open Coral on this computer": this computer, Coral's own account, only
	r.Post("/auth/logout", authRoutes.Logout)
	r.Get("/api/system/api-key", authRoutes.GetAPIKey)
	r.Post("/api/system/api-key/regenerate", authRoutes.RegenerateKey)
	r.Get("/api/system/auth-status", authRoutes.AuthStatus)
	// The password (#3949): never in Coral Hub's tunnel table; an agent's token gets none of
	// them (operatorOnlyRoutes).
	authRoutes.SetCLIVerified(cliauth.Verified)
	authRoutes.SetAfterReset(func() { // a reset also replaces the command-line token (#4041)
		if s.cloudHandler != nil {
			s.cloudHandler.RotateCLIToken()
		}
	})
	peerUser := func(r *http.Request) (bool, bool) {
		if s.cloudHandler == nil {
			return false, false
		}
		return s.cloudHandler.SameUser(r)
	}
	authRoutes.SetPeerUser(peerUser)
	// A sign-in link opened by another OS user is refused (#3970). The refusal and the "could not tell" answer both come from the connection's own cached verdict (auth.PeerReason: a few
	// bounded, throttled table reads per connection, under attributeSlots), never from a fresh table read per request, so looping on a link cannot force reads (#385).
	s.keyStore.SetPeerUser(func(r *http.Request) (bool, bool) {
		if auth.PeerReason(r) != "" {
			return false, true // positively another user's, or not told yet (SetPeerUnknown says which)
		}
		return peerUser(r)
	})
	s.keyStore.SetPeerUnknown(func(r *http.Request) bool { return auth.PeerReason(r) == auth.PeerUnattributed }) // ... but one whose opener could not be told is retried, not used up (#385)
	s.keyStore.SetPeerRelay(auth.PeerIsRelay)                                                                    // except through WSL's localhost relay, which hides the user and may open the link (#396)
	r.Post("/auth/password", authRoutes.SignInWithPassword)
	r.Post("/auth/password/create", authRoutes.CreatePassword)
	r.Get("/api/auth/setup-code", authRoutes.GetSetupCode)
	r.Get("/api/auth/setup-code/show", authRoutes.ShowSetupCode) // the signed-in person at this computer (#6410); never in the tunnel's table
	r.Post("/api/auth/password/set", authRoutes.SetPassword)
	r.Post("/api/auth/password/change", authRoutes.ChangePassword)
	r.Post("/api/auth/password/reset", authRoutes.ResetPassword)
	r.Get("/api/auth/sessions", authRoutes.Sessions)
	r.Post("/api/auth/sessions/sign-out-others", authRoutes.SignOutOthers)
	r.Delete("/api/auth/sessions/{id}", authRoutes.RevokeSessionByID)
	// Sign in with Coral Hub (#3966): never in the tunnel's table; agent tokens are refused.
	if hs := s.hubSignin; hs != nil {
		r.Post("/auth/hub/start", hs.Start)
		r.Get("/auth/hub/callback", hs.Callback)
		r.Post("/auth/hub/link", hs.Link)
		r.Get("/auth/hub/link/status", hs.LinkStatus)
		r.Get("/api/auth/hub-signin", hs.Settings)
		r.Put("/api/auth/hub-signin", hs.SetSettings)
		r.Post("/api/auth/hub-signin/dismiss", hs.DismissOffer)
		r.Get("/api/auth/hub-origins", hs.GetOrigins)
		r.Put("/api/auth/hub-origins", hs.SetOrigins)
		s.goBackground(hs.Run)
	}
}

// newRouteHandlers makes the API handlers and seeds what they serve.
func (s *Server) newRouteHandlers() *routeHandlers {
	// ── API Routes ──────────────────────────────────────────────
	sessHandler := routes.NewSessionsHandler(s.db, s.cfg, s.backend, s.terminal, s.boardStore)
	// A tmux agent's tag, for Kill, sleep and Restart to find what it started and detached (#6141): read from its row at the moment of the kill.
	runTagStore := store.NewSessionStore(s.db)
	ptymanager.SetRunTagLookup(func(sessionID string) string { return runTagStore.RunTagOf(context.Background(), sessionID) })
	s.sessHandler = sessHandler
	ptymanager.SetAutoRecorder(sessHandler.AutoRecorder())                                                  // an agent whose CLI restarted or updated is recorded again by itself (task #23887)
	sessHandler.WireForReviewFeed(s.boardStore)                                                             // a tag on or off "for review" reaches the Hub's feed at once (#15996)
	s.opencode = opencode.NewManager(opencode.Config{DataDir: filepath.Join(s.cfg.CoralDir(), "opencode")}) // the binary comes from the person's settings at each launch
	s.opencode.Redact = func(text string) (string, bool) {                                                  // the newest message is kept on disk redacted, for the list of an agent with no server
		out, err := secrets.Redactor().Text([]byte(text))
		return string(out), err == nil
	}
	s.opencode.SkipLast = func(m opencode.Message) bool { return m.Role == "user" && agent.IsCoralDelivery(m.Text) } // a nudge or task notice Coral typed is not what was said
	sessHandler.SetOpencodeRuntime(routes.OpencodeRuntimeOf(s.opencode))
	opencodeDir := filepath.Join(s.cfg.CoralDir(), "opencode")
	agentsignin.SetOpencodeEnv(func(base []string) []string { return opencode.ToolEnv(base, opencodeDir) }) // sign-in is asked of the agents' servers' own folder, not the person's opencode
	s.opencode.StartReaper(30*time.Second, 2*time.Minute, sessHandler.OpencodeAlive)                        // a server whose agent is gone, by a path that never said so, does not outlive it
	// The Operator's touches of agents are counted for the Analytics tab (#11225): which session, what kind, never what was typed. The terminal's person path, the answer, stop, wake and restart routes
	// and the Operator's task approval write them; a session that is on no board is not recorded.
	if s.boardStore != nil {
		ss := store.NewSessionStore(s.db)
		touches := operatortouch.New(s.boardStore, func(ctx context.Context, sessionID string) (string, string, bool) {
			ls, err := ss.GetLiveSession(ctx, sessionID)
			if err != nil || ls == nil || ls.BoardName == nil || *ls.BoardName == "" {
				return "", "", false
			}
			agent := ls.AgentName
			if ls.DisplayName != nil && *ls.DisplayName != "" {
				agent = *ls.DisplayName
			}
			return *ls.BoardName, agent, agent != ""
		})
		sessHandler.SetTouches(touches)
		s.touches = touches
		terminalinput.SetPersonSink(touches.TypedTo)
	}
	// Coral's own data folder (wherever --home or CORAL_DATA_DIR put it) is never served by Browse or a file read (#4531).
	routes.ProtectDataDir(s.cfg.CoralDir())
	sysHandler := routes.NewSystemHandler(s.db, s.cfg)
	s.sysHandler = sysHandler
	sysHandler.SetPeerCheck(func(r *http.Request) (bool, bool) { // the settings routes refuse another OS user (task #28939 item 5.3)
		if s.cloudHandler == nil {
			return false, false
		}
		return s.cloudHandler.SameUser(r)
	})
	sysHandler.SetPasswordSet(s.keyStore.PasswordSet)
	sessHandler.SetRequireDevice(routes.RequireTrustedDeviceFromSettings(store.NewSessionStore(s.db))) // a terminal frame through the Hub cannot be signed (#21883)
	sessHandler.SetPiModelCheck(sysHandler.PiModelProblem)                                             // a Pi model that Pi does not list is said so at launch (#11105)
	sessHandler.SetModelValues(sysHandler.ModelValues)                                                 // the Orchestrator's restart onto a model takes one the picker lists (task #28310)
	sysHandler.SetTerminal(s.terminal)
	sysHandler.SetSigninTerminal(sessHandler.LaunchSigninTerminal)
	if s.boardStore != nil {
		sysHandler.SetBoardAuthor(func(ctx context.Context, project string, id int64) (string, bool, error) {
			m, err := s.boardStore.GetMessageByID(ctx, project, id)
			if errors.Is(err, sql.ErrNoRows) {
				return "", false, nil
			}
			if err != nil {
				return "", false, err
			}
			return m.JobTitle, true, nil
		})
	}
	s.systemHandler = sysHandler
	histHandler := routes.NewHistoryHandler(s.db, s.cfg, s.boardStore)
	s.historyHandler = histHandler
	// "Read the whole message" of a bookmark (#5753): a board's message by board and id, an agent's by its session and key.
	var savedBoard func(ctx context.Context, project string, id int64) (string, bool, error)
	if s.boardStore != nil {
		savedBoard = func(ctx context.Context, project string, id int64) (string, bool, error) {
			m, err := s.boardStore.GetMessageByID(ctx, project, id)
			if errors.Is(err, sql.ErrNoRows) {
				return "", false, nil
			}
			if err != nil {
				return "", false, err
			}
			return m.Content, true, nil
		}
	}
	sysHandler.SetSavedSources(savedBoard, histHandler.SavedAgentText)
	var savedBoardHas func(ctx context.Context, project string, ids []int64) (map[int64]bool, error)
	if s.boardStore != nil {
		savedBoardHas = s.boardStore.ExistingMessageIDs     // the Saved list marks a deleted message without a request per bookmark (#5802)
		sysHandler.SetSavedGoals(s.boardStore.MessageGoals) // and shows a board message's goal (#22133)
	}
	sysHandler.SetSavedPresence(savedBoardHas, histHandler.SavedAgentPresence)
	schedHandler := routes.NewScheduleHandler(s.db, s.cfg)
	schedHandler.SetKnowledgeTeamCheck(sessHandler.TeamHasKnowledgeToDistill)
	s.schedHandler = schedHandler
	s.chiefChecks = routes.NewChiefChecksHandler(s.db, sessHandler)
	sessHandler.SetTemplateReminders(s.chiefChecks.AddTemplateReminders)
	workflowHandler := routes.NewWorkflowHandler(s.db, s.cfg)
	s.workflowHandler = workflowHandler
	workflowHandler.SetBoardStore(s.boardStore)
	themeHandler := routes.NewThemesHandler(s.cfg)
	themeHandler.SetDB(s.db)
	themeHandler.SeedBundledThemes()
	if !envTrue("CORAL_NO_WELCOME") {
		hasBoards := false
		if s.boardStore != nil { // a board that could not be opened (board_open_error_test.go) has no boards to list
			projects, _ := s.boardStore.ListProjects(context.Background())
			hasBoards = len(projects) > 0
		}
		seedNewInstallInboxWelcome(s.db, hasBoards) // before the diff-mode seed: its row says an install has run
	}
	seedNewInstallDiffMode(s.db) // before the seeds below, whose rows say an install has run
	// CORAL_NO_DEMO_SEED=1 (test servers): no demo workflow and no scheduled
	// job for it, so a test server never runs a real agent on its own (#3136).
	if !envTrue("CORAL_NO_DEMO_SEED") {
		workflowHandler.SeedDemoWorkflow(store.NewScheduleStore(s.db))
	}
	// The first-launch "ways to run Coral" screen (#3221) is shown once per install:
	// until the user picks one, the dashboard finds welcome_pending in its settings.
	// CORAL_NO_WELCOME=1 (test servers) never asks.
	if !envTrue("CORAL_NO_WELCOME") {
		markWelcomePending(s.db)
	}
	return &routeHandlers{sess: sessHandler, sys: sysHandler, hist: histHandler, sched: schedHandler, workflow: workflowHandler, theme: themeHandler}
}

// registerSessions: the live-session, agent task, note, event and WebSocket routes.
func (s *Server) registerSessions(r *chi.Mux, h *routeHandlers) {
	sessHandler := h.sess
	// Live sessions
	r.Get("/api/sessions/resolve", sessHandler.ResolveByPIDs)
	r.Get("/api/sessions/live", sessHandler.List)
	r.Get("/api/sessions/{sessionID}/resolve", sessHandler.ResolveSession)
	r.Get("/api/sessions/{sessionID}/status", sessHandler.SessionStatus)
	r.Get("/api/sessions/{sessionID}/changes", sessHandler.SessionChanges)
	r.Get("/api/sessions/{sessionID}/changes.diff", sessHandler.SessionChangesArtifact)
	r.Get("/api/sessions/live/{name}", sessHandler.Detail)
	r.Get("/api/sessions/live/{name}/capture", sessHandler.Capture)
	r.Get("/api/sessions/live/{name}/poll", sessHandler.Poll)
	r.Get("/api/sessions/live/{name}/chat", sessHandler.Chat)
	r.Get("/api/sessions/live/{name}/attachment/{ref}", sessHandler.ChatAttachment) // a pasted image of the chat, for its chip (#5032)
	r.Get("/api/sessions/live/{name}/info", sessHandler.Info)
	r.Get("/api/sessions/live/{name}/background-jobs", sessHandler.BackgroundJobs)                  // one agent's background jobs (task #26260)
	r.Get("/api/sessions/live/{name}/background-jobs/{id}/output", sessHandler.BackgroundJobOutput) // the end of a job's output file, redacted; the job by id alone
	r.Get("/api/sessions/live/{name}/loaded-skills", sessHandler.AgentLoadedSkills)                 // #13208: the skills the agent LOADED through skills get (a record, not a folder scan), read-only
	r.Get("/api/sessions/live/{name}/mcp-servers", sessHandler.AgentMCPServers)                     // #9769: which MCP servers the agent has configured, read-only
	r.Get("/api/sessions/live/{name}/files", sessHandler.Files)
	r.Get("/api/sessions/live/{name}/memory", sessHandler.ListMemory)      // an agent's instruction and memory files (#7454): the Operator's, never through the Hub
	r.Get("/api/sessions/live/{name}/memory/{id}", sessHandler.ReadMemory) // one of them as text, by an id the list issued
	r.Post("/api/sessions/live/{name}/files/refresh", sessHandler.RefreshFiles)
	r.Get("/api/sessions/live/{name}/diff", sessHandler.Diff)
	r.Get("/api/sessions/live/{name}/changes.diff", sessHandler.ChangesDiff)
	r.Get("/api/sessions/live/{name}/search-files", sessHandler.SearchFiles)
	r.Get("/api/sessions/live/{name}/git", sessHandler.Git)
	r.Get("/api/sessions/live/{name}/branches", sessHandler.Branches)
	r.Get("/api/sessions/live/{name}/branches/detail", sessHandler.BranchDetail) // one branch: its commits and changed files over the base (#17543)
	r.Post("/api/sessions/live/{name}/send", sessHandler.Send)
	r.Delete("/api/sessions/live/{name}/held/{id}", sessHandler.CancelHeld)
	r.With(routes.RefuseSignInLink).Post("/api/sessions/live/{name}/goal", sessHandler.RequestGoal)
	s.goalMetrics = routes.NewGoalMetricsHandler(s.db)
	r.Get("/api/goals/metrics", s.goalMetrics.Metrics)
	callMetrics := routes.NewCallMetricsHandler(s.db)
	callMetrics.Register(r)
	r.With(routes.CollabAction("keys", "name", "")).Post("/api/sessions/live/{name}/keys", sessHandler.Keys)
	r.Post("/api/sessions/live/{name}/resize", sessHandler.Resize)
	r.Post("/api/sessions/live/{name}/kill", sessHandler.Kill)
	r.Get("/api/sessions/live/{name}/waiting", sessHandler.ListWaiting)             // what waits for the agent: its unread board messages and the last send not typed (#7727)
	r.Post("/api/sessions/live/{name}/waiting/send", sessHandler.SendWaitingNow)    // Send now (#7727)
	r.Post("/api/sessions/live/{name}/waiting/dismiss", sessHandler.DismissWaiting) // Dismiss: mark the listed messages read for the agent without typing anything (#12713)
	r.With(routes.CollabAction("restart", "name", "")).Post("/api/sessions/live/{name}/restart", sessHandler.Restart)
	r.With(routes.CollabAction("model", "name", "")).Post("/api/sessions/live/{name}/model", sessHandler.SwitchModel) // the live model and thinking-level switch (#4969)
	r.With(routes.CollabAction("resume", "name", "")).Post("/api/sessions/live/{name}/resume", sessHandler.Resume)
	r.Post("/api/sessions/live/{name}/notices/pause", sessHandler.PauseNotices)   // hold Coral's notices to one agent (#11387): the Operator's, the owner's through the Hub
	r.Post("/api/sessions/live/{name}/notices/resume", sessHandler.ResumeNotices) // end the pause: what was held is told once
	r.Post("/api/sessions/live/{name}/attach", sessHandler.Attach)
	r.With(routes.RefuseSignInLink, routes.CollabAction("display_name", "name", "")).Put("/api/sessions/live/{name}/display-name", sessHandler.SetDisplayName)
	r.With(routes.RefuseSignInLink).Put("/api/sessions/live/{name}/instructions", sessHandler.SetInstructions) // what the agent is told at its next restart (#10133)
	r.Get("/api/sessions/live/{name}/file-content", sessHandler.GetFileContent)
	r.Get("/api/sessions/live/{name}/resolve-path", sessHandler.ResolvePath)
	r.Post("/api/sessions/live/{name}/open-in-editor", sessHandler.OpenInEditor)
	r.Post("/api/sessions/live/{name}/open-in-browser", sessHandler.OpenInBrowser)
	r.Post("/api/sessions/live/{name}/reveal-file", sessHandler.RevealFile)
	r.Get("/api/system/editors", sessHandler.ListEditors)
	r.Get("/api/sessions/live/{name}/file-original", sessHandler.GetFileOriginal)
	r.Put("/api/sessions/live/{name}/file-content", sessHandler.SaveFileContent)
	r.Post("/api/sessions/live/{name}/share-file", sessHandler.ShareFileArtifact)
	r.With(routes.CollabAction("icon", "name", "")).Put("/api/sessions/live/{name}/icon", sessHandler.SetIcon)
	r.Put("/api/sessions/live/{name}/name-color", sessHandler.SetNameColor)
	r.With(routes.CollabAction("auto_accept_enable", "name", "")).Post("/api/sessions/live/{name}/auto-accept/enable", sessHandler.EnableAutoAccept)
	r.With(routes.CollabAction("auto_accept_disable", "name", "")).Post("/api/sessions/live/{name}/auto-accept/disable", sessHandler.DisableAutoAccept)
	r.Post("/api/auto-accept/disable-all", sessHandler.DisableAllAutoAccept)
	r.Post("/api/sessions/live/{name}/context-window", sessHandler.UpdateContextWindow)
	r.With(routes.RefuseSignInLink).Post("/api/sessions/launch", sessHandler.Launch)
	r.With(routes.RefuseSignInLink).Post("/api/sessions/launch-team", sessHandler.LaunchTeam)
	intakeH := routes.NewIntakeHandler(sessHandler, s.boardStore)
	r.Get("/api/playbooks", intakeH.Playbooks)
	r.Get("/api/team-templates", intakeH.ListAgentTemplates)                                                 // the Operator's list of every agent-made template, with approval
	r.With(routes.RefuseSignInLink).Post("/api/team-templates/{slug}/approve", intakeH.ApproveAgentTemplate) // the Operator's approval of the exact agents shown
	r.Get("/api/playbooks/{id}", intakeH.Playbook)
	r.Get("/api/intakes", intakeH.List)                                                             // Automations > Asks: every ask, newest first (task #24794)
	r.Get("/api/intakes/{id}", intakeH.Get)                                                         // one ask's page: its team, tasks with evidence, rule warnings and close-out
	r.With(routes.RefuseSignInLink).Post("/api/intakes/{id}/callback/retry", intakeH.RetryCallback) // the Operator's "Send again" for a failed callback
	r.With(routes.RefuseSignInLink).Post("/api/intake", intakeH.Post)                               // an ask posted by the Operator or a script with the API key starts the team a playbook names (goal #382)
	r.Post("/api/sessions/live/team/{boardName}/kill", sessHandler.KillTeam)
	r.Post("/api/sessions/live/team/{boardName}/reset", sessHandler.ResetTeam)

	// Bulk sleep/wake all (must be registered before {name} routes to avoid conflicts)
	r.With(routes.CollabAction("sleep_all", "", "")).Post("/api/sessions/live/sleep-all", sessHandler.SleepAll)
	r.Post("/api/sessions/live/sleep-gone", sessHandler.SleepGone) // agents whose terminal is gone move to plain sleeping (#13171)
	r.With(routes.CollabAction("wake_all", "", "")).Post("/api/sessions/live/wake-all", sessHandler.WakeAll)

	// Team sleep/wake
	r.Get("/api/sessions/live/team/{boardName}/sleep-status", sessHandler.SleepStatus)
	r.With(routes.CollabAction("sleep_team", "boardName", "boardName")).Post("/api/sessions/live/team/{boardName}/sleep", sessHandler.Sleep)
	r.With(routes.CollabAction("wake_team", "boardName", "boardName")).Post("/api/sessions/live/team/{boardName}/wake", sessHandler.Wake)

	// Individual session sleep/wake
	r.With(routes.CollabAction("sleep", "sessionID", "")).Post("/api/sessions/live/{sessionID}/sleep", sessHandler.SleepSession)
	r.With(routes.CollabAction("wake", "sessionID", "")).Post("/api/sessions/live/{sessionID}/wake", sessHandler.WakeSession)
	r.Get("/api/sessions/live/{sessionID}/agent-candidate", sessHandler.AgentCandidate) // #391: Operator only (operatorOnlyRoutes)
	r.Post("/api/sessions/live/{sessionID}/record-agent", sessHandler.RecordAgent)
	r.Post("/api/sessions/record-agents", sessHandler.RecordAgents)
	r.Post("/api/sessions/live/{sessionID}/refresh-hooks", sessHandler.RefreshHooks) // #3665
	r.Get("/api/system/hooks-status", sessHandler.HooksStatus)                       // #3665
	// #3636: the start's wake of the agents running when a pty Coral stopped.
	r.Get("/api/system/auto-wake", sessHandler.AutoWakeStatus)
	r.Post("/api/system/auto-wake/dismiss", sessHandler.DismissAutoWake)
	r.Post("/api/system/data-folder/adopt", sessHandler.AdoptDataFolder) // "This is my data folder" (#12591): the person's alone
	r.With(routes.CollabAction("archive", "sessionID", "")).Post("/api/sessions/live/{sessionID}/archive", sessHandler.ArchiveSession)
	r.With(routes.CollabAction("unarchive", "sessionID", "")).Post("/api/sessions/live/{sessionID}/unarchive", sessHandler.UnarchiveSession)

	s.spendQueues = s.registerSpendQueues(r) // the spend queues (task #24844): before the resources, whose /api/queues reads them
	s.registerResources(r, sessHandler)      // the resource queue (#13613) and its shell hook (#13645)
	s.registerLimitWaits(r)                  // the limit waits of the agents on the cost page (#21020)
	s.registerQuota(r)                       // the subscription quota (#28569): the Operator's alone
	// Agent tasks
	sessHandler.RegisterAgentArtifacts(r)
	sessHandler.RegisterArtifactComments(r)                                                 // #5176
	sessHandler.RegisterReviewDrafts(r)                                                     // #21189
	sessHandler.RegisterReviewDraftsSend(r)                                                 // #21194
	sessHandler.RegisterGdocShare(r)                                                        // #19996
	s.goBackground(func(ctx context.Context) { sessHandler.GdocSyncRun(ctx, time.Minute) }) // #20010 C: one loop for every shared Doc; a pass does nothing while the switch is off
	sessHandler.RegisterTerminalLogs(r)
	r.Get("/api/sessions/live/{name}/tasks", sessHandler.ListTasks)
	r.With(routes.RefuseSignInLink).Post("/api/sessions/live/{name}/tasks", sessHandler.CreateTask)
	r.With(routes.RefuseSignInLink).Patch("/api/sessions/live/{name}/tasks/{taskID}", sessHandler.UpdateTask)
	r.Delete("/api/sessions/live/{name}/tasks/{taskID}", sessHandler.DeleteTask)
	r.Post("/api/sessions/live/{name}/tasks/reorder", sessHandler.ReorderTasks)
	// The agent's own tasks (coral-agent task ...), mirroring the board task API
	r.Get("/api/agent/tasks", sessHandler.ListAgentTasksForAgent)
	r.Get("/api/agent/tasks/{taskID}", sessHandler.GetAgentTaskForAgent)
	r.With(routes.RefuseSignInLink).Patch("/api/agent/tasks/{taskID}", sessHandler.UpdateAgentTaskForAgent)
	r.Post("/api/agent/tasks/{taskID}/publish", sessHandler.PublishAgentTaskForAgent)
	r.With(routes.RefuseSignInLink).Post("/api/agent/tasks", sessHandler.AddAgentTaskForAgent)
	r.Post("/api/agent/tasks/claim", sessHandler.ClaimAgentTaskForAgent)
	r.Post("/api/agent/tasks/current", sessHandler.CurrentAgentTaskForAgent)
	r.With(routes.RefuseSignInLink).Post("/api/agent/tasks/{taskID}/complete", sessHandler.CompleteAgentTaskForAgent)
	r.With(routes.RefuseSignInLink).Post("/api/agent/tasks/{taskID}/cancel", sessHandler.CancelAgentTaskForAgent)

	// Agent session history search & context (coral-agent history search / context)
	skillsHandler := routes.NewSkillsHandler(s.db, s.cfg) // the Skills Store, read by an agent (#12021): approved skills only
	skillsHandler.SetActivity(s.boardStore)               // the Operator's decisions on skills are in the Activity record (#12129)
	skillsHandler.Register(r)                             // an agent's reads and publish of approved skills (#12021); the Operator's side, where only a person decides (#12022); the $skill menu and attach (#12676)
	r.Get("/api/agent/history/search", sessHandler.SearchAgentHistory)
	r.Get("/api/agent/board/search", sessHandler.SearchAgentBoard)
	r.Get("/api/agent/history/context", sessHandler.GetAgentHistoryContext)
	r.Get("/api/sessions/live/{name}/history/search", sessHandler.SearchAgentHistoryForLive)
	r.Get("/api/sessions/live/{name}/history/context", sessHandler.GetAgentHistoryContextForLive)

	r.Get("/api/sessions/live/{name}/subagents", sessHandler.ListSubagents)
	r.Get("/api/sessions/live/{name}/subagents/{subagentID}", sessHandler.GetSubagent)

	// Agent notes
	r.Get("/api/sessions/live/{name}/notes", sessHandler.ListNotes)
	r.With(routes.RefuseSignInLink).Post("/api/sessions/live/{name}/notes", sessHandler.CreateNote)
	r.With(routes.RefuseSignInLink).Patch("/api/sessions/live/{name}/notes/{noteID}", sessHandler.UpdateNote)
	r.Delete("/api/sessions/live/{name}/notes/{noteID}", sessHandler.DeleteNote)

	// Agent events
	r.Get("/api/sessions/live/{name}/events", sessHandler.ListEvents)
	r.With(routes.RedactSignInLink).Post("/api/sessions/live/{name}/events", sessHandler.CreateEvent)
	r.With(routes.RedactSignInLink).Post("/api/sessions/live/{name}/turn-end", sessHandler.TurnEndHandoff)
	r.With(routes.RedactSignInLink).Post("/api/sessions/live/{name}/pending-tool", sessHandler.SetPendingTool)
	r.Post("/api/sessions/live/{name}/answer-prompt", sessHandler.AnswerPrompt)
	r.Post("/api/sessions/live/{name}/dismiss-wait", sessHandler.DismissWait)
	r.Post("/api/sessions/live/{name}/auto-sleep", sessHandler.AutoSleepOpt)
	r.Post("/api/sessions/live/{name}/keep-full-access", sessHandler.KeepFullAccessOpt)
	r.Get("/api/launch-disclosure", sessHandler.GetLaunchDisclosure)                                          // #14353: the first-launch notice, owner only
	r.Post("/api/launch-disclosure/ack", sessHandler.AckLaunchDisclosure)                                     // the owner has read it
	r.With(routes.RefuseSignInLink).Post("/api/launch/permission-args", sessHandler.PostLaunchPermissionArgs) // #15719: what a launch would add for the chosen permissions (the New agent dialog shows it)
	r.Delete("/api/launch-disclosure/ack", sessHandler.ClearLaunchDisclosure)                                 // only the owner takes that back
	r.Get("/api/sessions/live/{name}/events/counts", sessHandler.EventCounts)
	r.Delete("/api/sessions/live/{name}/events", sessHandler.ClearEvents)
	r.Post("/api/sessions/live/{name}/token-usage", sessHandler.RecordTokenUsage)

	// WebSocket
	r.Get("/ws/coral", sessHandler.WSCoral)
	r.Get("/ws/terminal/{name}", sessHandler.WSTerminal)
}

// registerCloud: the Coral Hub connector and the system routes the cloud handler serves.
func (s *Server) registerCloud(r *chi.Mux) {
	// Cloud Hub connector settings (never reachable through the tunnel)
	s.cloudHandler = routes.NewCloudHandler(store.NewSessionStore(s.db), s.cfg.CoralDir())
	s.cloudHandler.OfferAtLaunch = s.cfg.OffersCloudConnect()
	s.cloudHandler.HubUpdateAtLaunch = s.cfg.AllowHubUpdate
	r.Get("/api/cloud/status", s.cloudHandler.GetStatus)
	r.Get("/api/cloud/enroll-qr", s.cloudHandler.EnrollmentQR)
	r.Post("/api/cloud/connect", s.cloudHandler.Connect)
	r.Post("/api/cloud/connect/cancel", s.cloudHandler.CancelConnect)
	r.Get("/api/cloud/pair-browser", s.cloudHandler.PairBrowserState) // #21880: pair a browser to this connected computer; the person here only, never tunneled
	r.Post("/api/cloud/pair-browser", s.cloudHandler.PairBrowserStart)
	r.Delete("/api/cloud/pair-browser", s.cloudHandler.PairBrowserCancel)
	r.Post("/api/cloud/pair-browser/allow", s.cloudHandler.PairBrowserAllow)
	r.Post("/api/cloud/pair-browser/deny", s.cloudHandler.PairBrowserDeny)
	// Dropbox sign-in (#14609): the Operator's, from this computer's dashboard only.
	s.cloudHandler.SetDropbox(store.NewDropboxStore(s.db, store.NewRemoteServerStore(s.db, s.cfg.CoralDir())), s.cfg.CoralDir())
	r.Get("/api/dropbox/status", s.cloudHandler.DropboxStatus)
	r.Post("/api/dropbox/connect", s.cloudHandler.DropboxConnect)
	r.Post("/api/dropbox/disconnect", s.cloudHandler.DropboxDisconnect)
	// Share providers (task #25474): the sealed per-provider sign-in store is attached BEFORE the backup is made below (it registers the providers); the three routes are the Operator's, on this computer only, never on the Hub.
	s.cloudHandler.SetShareConnections(store.NewShareConnectionStore(s.db, store.NewRemoteServerStore(s.db, s.cfg.CoralDir())))
	r.Get("/api/share/providers", s.cloudHandler.ShareProviders)
	r.Post("/api/share/providers/{id}/connect", s.cloudHandler.ShareProviderConnect)
	r.Post("/api/share/providers/{id}/disconnect", s.cloudHandler.ShareProviderDisconnect)
	s.cloudHandler.SetGoogle(store.NewGoogleStore(s.db, store.NewRemoteServerStore(s.db, s.cfg.CoralDir()))) // the Google sign-in for Google Doc share (#20022): the Operator's only, never on the Hub
	routes.WireGdocGoogle(s.cloudHandler)                                                                    // the sealed sign-in is the token source of Google Doc share (#20212)
	r.Get("/api/google/status", s.cloudHandler.GoogleStatus)
	r.Post("/api/google/connect", s.cloudHandler.GoogleConnect)
	r.Post("/api/google/disconnect", s.cloudHandler.GoogleDisconnect)
	r.Post("/api/dropbox/switch", s.cloudHandler.DropboxConfirmSwitch)
	r.Post("/api/dropbox/takeover", s.cloudHandler.DropboxTakeOver)
	r.Put("/api/dropbox/app-key", s.cloudHandler.DropboxSetAppKey)                              // #15638: the person's own Dropbox app key
	r.Put("/api/dropbox/filters", s.cloudHandler.DropboxSetFilters)                             // stage 4 (#14655): what to back up
	r.Post("/api/dropbox/check", s.cloudHandler.DropboxCheckAgain)                              // stage 4c (#14693): Check again after freeing space
	r.Put("/api/dropbox/retention", s.cloudHandler.DropboxSetRetention)                         // stage 4b (#14703): Keep in Dropbox for N days
	r.Put("/api/dropbox/autosync", s.cloudHandler.DropboxSetAutoSync)                           // 5a auto-sync (#14714): take edits made in Dropbox as new versions
	r.Put("/api/dropbox/offload", s.cloudHandler.DropboxSetOffload)                             // stage 6b (#14845): Free up space
	r.Post("/api/dropbox/undo/{digest}", s.cloudHandler.DropboxUndoEdit)                        // auto-sync: undo an edit made in Dropbox that became the newest version
	r.Post("/api/dropbox/edits/{doc}/promote", s.cloudHandler.DropboxPromoteEdit)               // stage 5a (#14714): use an edit made in Dropbox as the next version
	r.Post("/api/dropbox/edits/{doc}/separate", s.cloudHandler.DropboxSeparateEdit)             // stage 5a: keep it as its own artifact
	r.Post("/api/dropbox/remove/{digest}", s.cloudHandler.DropboxRemove)                        // stage 6a (#14814): remove an artifact from Dropbox
	r.Get("/api/dropbox/removals", s.cloudHandler.DropboxRemovals)                              // #14814 rework: removals after a delete here (Settings)
	r.Post("/api/dropbox/removals/cancel", s.cloudHandler.DropboxCancelRemovals)                // keep files in Dropbox: one, the waiting or the held
	r.Post("/api/dropbox/removals/confirm", s.cloudHandler.DropboxConfirmRemovals)              // let the held removals go
	r.Post("/api/dropbox/resend/{digest}", s.cloudHandler.DropboxResend)                        // stage 6a: send a removed artifact to Dropbox again
	r.Get("/api/dropbox/artifact/{digest}", s.cloudHandler.DropboxArtifact)                     // stage 6a: what the backup holds of one artifact
	r.Get("/api/dropbox/share/{digest}", s.cloudHandler.DropboxShareInfo)                       // Share via Dropbox (#14944): what the dialog needs, the file's shares
	r.Post("/api/dropbox/share/{digest}", s.cloudHandler.DropboxShare)                          // #14944: copy and share (people, team or anyone with the link)
	r.Get("/api/dropbox/share-contacts", s.cloudHandler.DropboxShareContacts)                   // #16170: addresses to suggest in the share dialog (no Hub path)
	r.Post("/api/dropbox/share/stop/{id}", s.cloudHandler.DropboxStopShare)                     // #14944: Stop sharing one copy
	r.Get("/api/dropbox/shares", s.cloudHandler.DropboxShares)                                  // #14944: every share, for Settings
	r.Post("/api/dropbox/shares/stop-all", s.cloudHandler.DropboxStopAllShares)                 // #14944: Stop all
	r.Post("/api/dropbox/share-chat/{project}/preview", s.cloudHandler.DropboxShareChatPreview) // #14944: a chat page, built here, before anything leaves
	r.Post("/api/dropbox/share-chat/{project}", s.cloudHandler.DropboxShareChat)                // #14944: share that page exactly as previewed
	r.Post("/api/dropbox/share-remote", s.cloudHandler.DropboxShareRemote)                      // task #27545: another computer's file, pulled through the Hub proxy and shared from here (local only)
	routes.CleanRemoteShareStaging(s.cfg.CoralDir())                                            // a pull's staged copy does not outlive its process (MUST 2)
	// The Dropbox backup worker (#14655): one background loop; a pass every five minutes or soon after an upload, only while connected.
	dbxBackup := s.cloudHandler.NewDropboxBackup(store.NewDropboxOutbox(s.db))
	if s.boardStore != nil {
		dbxBackup.SetPrivate(s.boardStore.PrivateArtifacts)                             // without the board store nothing is sent (private marks fail closed)
		dbxBackup.SetReferences(routes.ArtifactReferencesOf(s.db, s.cfg, s.boardStore)) // stage 6b: nothing a running task or an open session names is freed
		dbxBackup.SetChat(s.boardStore.GetMessageByID)                                  // #14944: a board chat's messages, for Share via Dropbox
	}
	s.goBackground(func(ctx context.Context) { dbxBackup.Run(ctx, 5*time.Minute) })
	// Share through Coral Hub (#16109): the Hub calls prepare, push and shared on this computer as the owner (OwnerHubOnly, tier Interact); "Upload anyway" is the owner's click here and never in the tunnel table.
	hubDropbox := s.cloudHandler.NewHubDropbox(s.cfg.CoralDir(), s.boardStore)
	r.Post("/api/dropbox/prepare", hubDropbox.Prepare)
	r.Post("/api/dropbox/push", hubDropbox.Push)
	r.Post("/api/dropbox/shared", hubDropbox.SharedHint)
	r.Post("/api/dropbox/upload-anyway/{digest}", hubDropbox.LocalUploadAnyway(s.cloudHandler))
	r.Put("/api/cloud/hub-dropbox-share", s.cloudHandler.SetHubDropboxShare)
	r.Post("/api/cloud/disconnect", s.cloudHandler.Disconnect)
	r.Get("/api/cloud/links", s.cloudHandler.Links) // #20346: link list, add (refused for now), cap and remove: this computer only
	r.Post("/api/cloud/links", s.cloudHandler.AddLink)
	r.Post("/api/cloud/links/cancel", s.cloudHandler.CancelLinkEnrollment)    // #20385: end a Hub being added
	r.Post("/api/cloud/links/confirm-owner", s.cloudHandler.ConfirmLinkOwner) // #20407: the Operator names the owner of an added Hub, at this computer
	r.Put("/api/cloud/links/{id}/cap", s.cloudHandler.SetLinkCap)
	r.Get("/api/cloud/links/{id}/asks", s.cloudHandler.LinkAsks) // which asks a Hub added here may answer (#20413): the person at this computer's, never tunneled
	r.Put("/api/cloud/links/{id}/asks", s.cloudHandler.SetLinkAsk)
	r.Delete("/api/cloud/links/{id}", s.cloudHandler.RemoveLink)
	r.Post("/api/cloud/link-requests", s.cloudHandler.LinkRequestCreate) // #20936: a second Hub asks to join; this computer only, never tunneled
	r.Get("/api/cloud/link-requests", s.cloudHandler.LinkRequestFeed)
	r.Get("/api/cloud/link-requests/{id}", s.cloudHandler.LinkRequestStatus)
	r.Post("/api/cloud/link-requests/{id}/allow", s.cloudHandler.LinkRequestAllow)
	r.Post("/api/cloud/link-requests/{id}/deny", s.cloudHandler.LinkRequestDeny)
	r.Post("/api/cloud/link-requests/{id}/finish", s.cloudHandler.LinkRequestFinish)
	r.Post("/api/cloud/link-keys", s.cloudHandler.LinkKeyCreate) // #20944: a self-hosted Hub's request key; this computer only, never tunneled
	r.Get("/api/cloud/link-keys", s.cloudHandler.LinkKeyList)
	r.Delete("/api/cloud/link-keys/{id}", s.cloudHandler.LinkKeyRevoke)
	r.Post("/api/cloud/rekey", s.cloudHandler.Rekey)                   // #3698
	r.Get("/api/cloud/owner-label", s.cloudHandler.OwnerLabel)         // #6108: is the owner recorded, and who would be
	r.Post("/api/cloud/owner-label/arm", s.cloudHandler.ArmOwnerLabel) // #6108: Confirm owner: arms the adoption for a minute, from this computer's dashboard only
	r.Get("/api/system/hub-operator", s.cloudHandler.HubOperator)
	// Who sent what (#25340): the names behind the person keys, for this computer's dashboard only; and a Hub person's own name, on a stamped request only.
	r.Get("/api/people", s.cloudHandler.People)
	r.Get("/api/record-actors", s.cloudHandler.RecordActors) // who sent an input to an agent, who decided a file (#25364): this computer's dashboard only
	r.With(routes.RefuseSignInLink).Put("/api/people/{key}/name", s.cloudHandler.SetPersonName)
	r.Get("/api/people/me", s.cloudHandler.MyPerson)
	r.With(routes.RefuseSignInLink).Put("/api/people/me/name", s.cloudHandler.SetMyPersonName)
	s.cloudHandler.HubModeRunning, s.cloudHandler.HubModeForced = s.cfg.HubMode, s.cfg.HubModeForced
	r.Get("/api/system/hub-mode", s.cloudHandler.HubMode)
	r.Put("/api/system/hub-mode", s.cloudHandler.HubMode)
	r.Post("/api/system/restart", s.cloudHandler.RestartServer)
	// The backend in use (startup can fall back to pty, #3634), and whether --backend chose it.
	s.cloudHandler.BackendRunning, s.cloudHandler.BackendForced = routes.TerminalKind(s.terminal), s.cfg.TerminalBackendForced
	r.Get("/api/system/terminal-backend", s.cloudHandler.TerminalBackend)
	r.Put("/api/system/terminal-backend", s.cloudHandler.TerminalBackend)
	r.Post("/api/system/terminal-backend/end-leftover", s.cloudHandler.EndLeftoverTmuxAgents)
	r.Post("/api/system/terminal-backend/notice-seen", s.cloudHandler.DismissDefaultNotice)
	r.Put("/api/system/hub-operator", s.cloudHandler.HubOperator)
	s.cloudHandler.SetIdentityObserver(s.identity)
	s.cloudHandler.SetBoardStore(s.boardStore)
	// #3404: the v1.4.18 opt-in is replaced by an opt-out.
	if s.keyStore != nil {
		s.cloudHandler.SetLoginMinter(s.keyStore.MintLoginToken)
	}
	r.Post("/api/system/login-token", s.cloudHandler.LoginToken)
	r.Get("/api/system/identity-report", s.cloudHandler.IdentityReport)
	r.Put("/api/system/identity-actor", s.cloudHandler.SetIdentityActor)
	routes.LoadIdentityActor(context.Background(), store.NewSessionStore(s.db))
	r.Put("/api/cloud/max-mode", s.cloudHandler.SetMaxMode)
	r.Put("/api/cloud/allow-auto-accept", s.cloudHandler.SetAllowHubAutoAccept)
	r.Post("/api/hub-auto-accept", s.cloudHandler.HubOwnerSetAutoAccept) // #5840: Coral Hub's owner, through the tunnel only
	r.Put("/api/cloud/redact-tokens", s.cloudHandler.SetRedactTokens)
	// Device keys, slice 5 (#19669): this computer's person lists, lowers and removes the devices Coral Hub's owner trusts. Local only, never through the tunnel.
	r.Get("/api/cloud/devices", s.cloudHandler.Devices)
	r.Put("/api/cloud/device-web-mode", s.cloudHandler.SetDeviceWebMode)
	r.Post("/api/cloud/devices/clear-clock", s.cloudHandler.ClearDevicesClock)
	r.Put("/api/cloud/devices/{kid}/mode", s.cloudHandler.SetDeviceMode)
	r.Delete("/api/cloud/devices/{kid}", s.cloudHandler.RemoveDevice)
	r.Get("/api/cloud/devices/{kid}/signed-grants", s.cloudHandler.DeviceSignedGrants) // how many live grants this device signed, for the Remove offer (#20899); local only
	// Device keys, slice 7 (#19669): what a trusted browser signed, forwarded by the Hub unstamped. The signature is the only authority; these routes read no Hub user, owner or account header.
	r.Post("/api/device-keys/message", s.cloudHandler.DeviceKeyMessage)
	r.Post("/api/device-keys/certificate", s.cloudHandler.DeviceKeyCertificate)
	r.Post("/api/device-keys/pair", s.cloudHandler.DeviceKeyPair) // a browser's answer to a pairing the person started here (#21880): MAC-proved, unsigned, through the Hub
	// Sign once (#21889): the person here decides about owner-certified browsers (local only, human input, never through a Hub)
	r.Get("/api/cloud/owner-cert", s.cloudHandler.OwnerCertState)
	r.Put("/api/cloud/owner-cert/accept", s.cloudHandler.OwnerCertSetAccept)
	r.Post("/api/cloud/owner-cert/devices/{kid}/keep", s.cloudHandler.OwnerCertKeep)
	r.Delete("/api/cloud/owner-cert/devices/{kid}", s.cloudHandler.OwnerCertRemove)
	r.Delete("/api/cloud/owner-cert/anchor", s.cloudHandler.OwnerCertRemoveAnchor)
	// Cross-computer relays (#21890): the person here decides which other computers may relay to this one (local only, human input, never through a Hub)
	r.Get("/api/cloud/relay-grants", s.cloudHandler.RelayGrantsState)
	r.Post("/api/cloud/relay-grants", s.cloudHandler.RelayGrantAdd)
	r.Post("/api/cloud/relay-grants/{id}/keep", s.cloudHandler.RelayGrantKeep)
	r.Post("/api/cloud/relay-grants/{id}/revoke", s.cloudHandler.RelayGrantRevoke)
	r.Delete("/api/cloud/relay-grants/{id}", s.cloudHandler.RelayGrantRemove)
	r.Post("/api/cloud/computer-revokes", s.cloudHandler.ComputerRevokeAdd)
	r.Get("/api/cloud/computer-certificate", s.cloudHandler.OwnComputerCertState)
	r.Post("/api/cloud/computer-certificate", s.cloudHandler.OwnComputerCertSet)
	r.Delete("/api/cloud/computer-certificate", s.cloudHandler.OwnComputerCertClear)
	r.Put("/api/cloud/relay-require-signed", s.cloudHandler.SetRelayRequireSigned)
	r.Get("/api/device-keys/list", s.cloudHandler.TunnelDevices)                              // the owner's read-only display list through the Hub (#19971); owner only, Launch tier, in the tunnel table
	r.Get("/api/device-keys/self", s.cloudHandler.TunnelSelf)                                 // the arrival link, this computer's key id and whether the stamp named the person by their 128-bit id, for a Hub person to sign their own name (task #29631)
	r.Get("/api/device-keys/link", s.cloudHandler.TunnelLink)                                 // the link this request arrived on, for the Hub owner to name in a signed text (#20903); owner only, Launch tier, in the tunnel table
	r.Put("/api/cloud/hub-relaunch", s.cloudHandler.SetHubRelaunch)                           // #5280
	r.Put("/api/cloud/collab-area", s.cloudHandler.SetCollabArea)                             // task #29335: the person here only
	r.Put("/api/cloud/hub-relayed-join", s.cloudHandler.SetHubRelayedJoin)                    // #24095: the person here only
	r.Put("/api/cloud/hub-cross-team", s.cloudHandler.SetHubCrossTeam)                        // #5572
	r.Get("/api/system/codex-trust-hooks", s.cloudHandler.CodexTrustHooks)                    // #153
	r.Put("/api/cloud/hub-require-trusted-device", s.cloudHandler.SetHubRequireTrustedDevice) // #21883: the person here only
	r.Put("/api/system/codex-trust-hooks", s.cloudHandler.SetCodexTrustHooks)
	// Coral Hub's relaunch into a staged update (#5280): 404 until the feature is switched on and the updater exists.
	// Where the owner routes read the owner's label recorded at enrolment (#5307).
	ownerCloud := store.NewCloudStore(s.db, store.NewRemoteServerStore(s.db, s.cfg.CoralDir()))
	ownerLabelOf, ownerRecordOf := routes.LinkOwnerSources(ownerCloud) // by the link a request came through (#20407)
	routes.SetHubOwnerLabel(ownerLabelOf)
	routes.SetHubLinkAdded(ownerCloud)
	routes.SetHubLinkAdopt(ownerCloud)
	s.cloudHandler.SetLinkStore(ownerCloud)
	hubDropbox.Enrolment = func(ctx context.Context) (string, string, error) { // the Hub's own Share page is opened at the enrolled address only (#16109)
		c, err := ownerCloud.Get(ctx)
		if err != nil || c == nil {
			return "", "", errors.New("not enrolled")
		}
		return c.HubURL, c.ServerID, nil
	}
	routes.SetReplyAllowed(func(ctx context.Context, id string) (bool, error) {
		return ownerCloud.LinkAskAllowed(ctx, id, tunnel.AskKindMessageReply)
	}) // a reply that answers an ask (#20413)
	routes.SetHubOwnerRecord(ownerRecordOf)                                            // and what it is enrolled as: a person's or an organisation's (#7061)
	routes.SetMemberLinkCap(func(ctx context.Context, id string) (tunnel.Mode, bool) { // the cap of an active link, for a member grant (#20387)
		ls, err := ownerCloud.ListLinks(ctx)
		if err != nil {
			return tunnel.TierNever, false
		}
		for _, l := range ls {
			if l.LinkID == id && l.State == store.LinkStateActive {
				m, ok := tunnel.ParseMode(l.MaxMode)
				return m, ok
			}
		}
		return tunnel.TierNever, false
	})
	routes.SetNoticeLookups(func(ctx context.Context, id string) string { // the feed of access given through a Hub (#20914): the link's Hub and the signing device's label
		ls, err := ownerCloud.ListLinks(ctx)
		if err != nil {
			return ""
		}
		for _, l := range ls {
			if l.LinkID == id {
				return l.HubOrigin
			}
		}
		return ""
	}, func(ctx context.Context, kid string) string {
		ks, err := store.NewSessionStore(s.db).ListDeviceKeys(ctx)
		if err != nil {
			return ""
		}
		for _, k := range ks {
			if k.KID == kid && k.RemovedAt == 0 {
				return k.Label
			}
		}
		return ""
	})
	s.cloudHandler.SetOwnerLabelStore(ownerCloud) // and where the person at this computer records it when it is missing (#6108)
	updater := routes.BuildRelaunchUpdater(s.cfg.CoralDir(), func() { s.endForUpdate(endThisServer) })
	if s.sysHandler != nil {
		s.sysHandler.SetUpdaterRecord(updater.Record) // the update notice reads what the updater's last check found, and asks GitHub for nothing where the updater checks (#9726)
	}
	upd := routes.NewUpdateRelaunchHandler(store.NewSessionStore(s.db), s.cfg.CoralDir(), func() string { return routes.TerminalKind(s.terminal) }, updater)
	if s.boardStore != nil {
		upd.Activity = s.boardStore.RecordActivity // the Hub's update check and relaunch are rows of the Operator's record (#13340)
	}
	upd.Notify = func(n routes.Notification) { // a server collaborator's check or relaunch tells the person here (task #29424); the store is wired later (registerBoard), so read at the time
		if s.cloudHandler != nil {
			if ns := s.cloudHandler.NotificationStore(); ns != nil {
				ns.Push(n)
			}
		}
	}
	r.Get("/api/system/update", upd.Status)
	r.Post("/api/system/update/relaunch", upd.Relaunch)
	r.Post("/api/system/update/install", s.cloudHandler.InstallUpdate) // #166: the local "Install update" (Windows), never through Coral Hub
	r.Post("/api/system/update/relaunch-local", upd.RelaunchLocal)     // #5280 step 3: the person at this computer; local only, 404 until the feature is on
	r.Post("/api/system/update/check", upd.CheckNow)                   // #5280 step 3 B: local only, 404 until the feature is on
	r.Post("/api/system/update/check-hub", upd.CheckHub)               // #13258: the Hub owner asks for a check (the owner and the switch gate it); never installs
	r.Put("/api/system/update/settings", upd.SetAuto)                  // check automatically
	s.goBackground(upd.RunBackgroundChecks)                            // returns at once while the feature is off
	upd.Idle, upd.InFlight, upd.LastPerson, upd.Work = s.sessHandler.UpdateIdleReason, ptymanager.AutomatedInputInFlight, terminalinput.LastPersonInput, background.BusyWork
	s.goBackground(upd.RunAutoInstall) // install a verified update once Coral has been idle (#11170); returns at once without an updater
	// Hermes homes no session record reaches (a failed launch, a crash) hold a copy of the person's .env: swept a minute after start, then daily (#11949)
	hermesSessions := store.NewSessionStore(s.db)
	hermesSweep := background.NewHermesHomeSweep(s.cfg.CoralDir(), func(ctx context.Context) (map[string]bool, error) {
		all, err := hermesSessions.GetAllLiveSessions(ctx)
		if err != nil {
			return nil, err
		}
		ids := make(map[string]bool, len(all))
		for _, ls := range all {
			ids[ls.SessionID] = true
		}
		return ids, nil
	})
	s.goBackground(func(ctx context.Context) { _ = hermesSweep.Run(ctx) })
	// the background jobs a Claude agent starts and ends, read from its transcript (task #26260)
	bgJobs := background.NewClaudeBgJobs(store.NewTaskStore(s.db), hermesSessions)
	s.goBackground(func(ctx context.Context) { _ = bgJobs.Run(ctx) })
	if s.boardStore != nil {
		touchPrune := background.NewOperatorTouchPrune(s.boardStore)
		s.goBackground(func(ctx context.Context) { _ = touchPrune.Run(ctx) }) // touches older than 90 days (#11225)
	}
	// the Activity record is trimmed to a year or 50,000 rows, daily, with the count logged (#12069)
	if s.boardStore != nil {
		activityTrim := background.NewActivityTrim(s.boardStore)
		s.goBackground(func(ctx context.Context) { _ = activityTrim.Run(ctx) })
	}
	// a park whose end passed gives its task the slot back: settled for the reads that do not settle it themselves (#11659)
	if s.boardStore != nil {
		parkSweep := background.NewParkSweep(s.boardStore)
		s.goBackground(func(ctx context.Context) { _ = parkSweep.Run(ctx) })
	}
	// the goal events the feed names are pruned to the newest thousand per board (#7355)
	if s.boardStore != nil {
		prune := background.NewGoalEventsPrune(s.boardStore)
		s.goBackground(func(ctx context.Context) { _ = prune.Run(ctx) })
	}
	r.Post("/api/cloud/redeem", s.cloudHandler.Redeem)
	r.Post("/api/cloud/cli-hello", s.cloudHandler.CLIHello)
	r.Method(http.MethodGet, serverproof.Path, s.cloudHandler.Proof()) // #6103: a tool asks before it sends a credential; public, never through Coral Hub
}

// registerSystem: settings, teams, token usage, tags, history, schedules, workflows, themes, templates, uploads, views and (in hub mode) the remote servers.
func (s *Server) registerSystem(r *chi.Mux, h *routeHandlers) {
	sessHandler, sysHandler, histHandler := h.sess, h.sys, h.hist
	schedHandler, workflowHandler, themeHandler := h.sched, h.workflow, h.theme
	// System / settings
	r.Get("/api/settings", sysHandler.GetSettings)
	r.With(routes.RefuseSignInLink).Put("/api/settings", sysHandler.PutSettings)
	r.Get("/api/custom-models", sysHandler.GetCustomModels)
	r.With(routes.RefuseSignInLink).Put("/api/custom-models", sysHandler.PutCustomModels)
	r.Get("/api/custom-modes", sysHandler.GetCustomModes)
	r.With(routes.RefuseSignInLink).Put("/api/custom-modes", sysHandler.PutCustomModes)
	r.Put("/api/settings/git-diff-mode", sysHandler.PutGitDiffMode)
	r.Get("/api/system/privacy", sysHandler.GetPrivacyStatus)
	// The models each agent CLI offers (#4065): the cached list, and the Operator's Refresh.
	r.Get("/api/agents/models", sysHandler.GetAgentCLIModels)
	r.Post("/api/agents/models/refresh", sysHandler.RefreshAgentCLIModels)
	r.Delete("/api/system/debug-input-log", sysHandler.DeleteDebugInputLog)
	r.Get("/api/system/database-security", sysHandler.DatabaseSecurityStatus)
	r.Put("/api/system/database-security", sysHandler.SetDatabaseSecurity)
	r.Get("/api/settings/default-prompts", sysHandler.GetDefaultPrompts)
	r.Get("/api/settings/prompt-inspection", sysHandler.GetPromptInspection)
	r.Get("/api/agent-models", sysHandler.GetAgentModels)
	r.Get("/api/system/status", sysHandler.Status)
	tracking.OnDashboardLoaded(sysHandler.FunnelOnDashboardLoaded) // the funnel's first-load steps (#7455), from the server's own state
	trackHandler := routes.NewTrackingHandler(s.cfg.CoralDir())
	trackHandler.SetInboxCounts(func(r *http.Request) map[string]int { // the Inbox's waiting counts (#7512), read when it is opened; the board handler is set by registerBoard
		if s.boardHandler == nil {
			return nil
		}
		return s.boardHandler.InboxOpenedCounts(r)
	})
	trackHandler.Register(r)
	r.Get("/api/system/update-check", sysHandler.UpdateCheck)
	r.Get("/api/system/cli-check", sysHandler.CLICheck)
	r.Post("/api/system/cli-signin", sysHandler.CLISignIn)
	r.Get("/api/system/qr", sysHandler.QRCode)
	r.Get("/api/system/network-info", sysHandler.NetworkInfo)
	r.Get("/api/filesystem/list", sysHandler.ListFilesystem)
	r.Get("/api/filesystem/is-git", sysHandler.IsGitDir)
	r.Get("/api/launch/where", sysHandler.LaunchWhere) // #20388: the launch's where step: repo, branch state, branches, worktrees, recent folders (read-only)
	r.Get("/api/launch/check", sysHandler.LaunchCheck) // #20388: the setup check before a launch: folder, repo, branch, worktree (read-only)
	r.Get("/api/filesystem/trust-probe", sysHandler.TrustFolderProbe)
	r.Post("/api/indexer/refresh", sysHandler.RefreshIndexer)
	r.With(routes.RefuseSignInLink).Post("/api/teams/import", sysHandler.ImportTeam)
	r.With(routes.RefuseSignInLink).Post("/api/teams/generate", sysHandler.GenerateTeam)
	r.Get("/api/teams/generate/{jobId}", sysHandler.GenerateTeamStatus)

	// Team persistence
	teamsHandler := routes.NewTeamsHandler(s.db)
	teamsHandler.SetBoardStore(s.boardStore)
	r.Get("/api/teams/all", teamsHandler.ListTeams)
	r.Get("/api/teams/detail/{name}/availability", sessHandler.TeamAvailability)
	r.Get("/api/teams/detail/{name}", teamsHandler.GetTeam)
	r.Delete("/api/teams/detail/{name}", teamsHandler.DeleteTeam)
	r.Post("/api/teams/detail/{name}/resurrect", sessHandler.ResurrectTeam)
	r.Put("/api/teams/detail/{name}/home-folder", sessHandler.SetTeamHomeFolder)
	r.With(routes.RefuseSignInLink).Put("/api/teams/detail/{name}/owner", sessHandler.SetTeamOwner) // which team started this one (task #30721)
	r.Get("/api/teams/detail/{name}/uncommitted", sessHandler.TeamUncommitted)
	r.With(routes.RefuseSignInLink).Post("/api/teams/detail/{name}/commit", sessHandler.TeamCommit)
	r.Put("/api/team-members/{memberID}/search-access", sessHandler.SetMemberSearchAccess)
	r.Put("/api/board-search-access", sessHandler.SetBoardSearchAccess)
	r.Get("/api/board-search-access", sessHandler.BoardSearchAccess)
	r.Get("/api/jump-search", sessHandler.JumpSearch) // the Cmd/Ctrl+K box over every team (task #26571): Operator only
	r.Get("/api/search-access/log", sessHandler.SearchAccessLog)

	// Worktrees Coral made and kept (#6736)
	worktreesHandler := routes.NewWorktreesHandler(s.db, s.cfg)
	r.Get("/api/worktrees", worktreesHandler.List)
	r.Post("/api/worktrees/remove", worktreesHandler.Remove)

	// Team knowledge distillation
	r.Post("/api/teams/detail/{name}/distill-knowledge", sessHandler.DistillKnowledge)
	r.Get("/api/teams/detail/{name}/distill-knowledge", sessHandler.GetKnowledgeStatus)
	// The team's daily knowledge (#13928): the switch, the waiting candidate and its accept and revert.
	r.Get("/api/teams/detail/{name}/daily-knowledge", sessHandler.DailyKnowledgeStatus)
	r.With(routes.RefuseSignInLink).Put("/api/teams/detail/{name}/daily-knowledge", sessHandler.SetDailyKnowledge)
	r.With(routes.RefuseSignInLink).Put("/api/teams/detail/{name}/daily-knowledge/auto-apply", sessHandler.SetDailyKnowledgeAutoApply)
	r.With(routes.RefuseSignInLink).Post("/api/teams/detail/{name}/daily-knowledge/accept", sessHandler.AcceptDailyKnowledge)
	r.With(routes.RefuseSignInLink).Post("/api/teams/detail/{name}/daily-knowledge/revert", sessHandler.RevertDailyKnowledge)
	r.Get("/api/teams/detail/{name}/knowledge", sessHandler.GetTeamKnowledge)
	r.With(routes.RefuseSignInLink).Post("/api/teams/detail/{name}/knowledge", sessHandler.AddKnowledgeNote)
	r.Get("/api/teams/detail/{name}/knowledge/{agentName}", sessHandler.GetAgentKnowledge)
	r.With(routes.RefuseSignInLink).Put("/api/teams/detail/{name}/knowledge/{agentName}", sessHandler.SaveAgentKnowledge)

	// Token usage
	tokenHandler := routes.NewTokenUsageHandler(s.db)
	tokenHandler.SetBoardStore(s.boardStore) // the by-team rows carry the team's label (#10936)
	tokenHandler.Register(r)                 // token usage and the cost page's task costs, Waste and Outside calls cards

	// Tags
	r.Get("/api/tags", sysHandler.ListTags)
	r.With(routes.RefuseSignInLink).Post("/api/tags", sysHandler.CreateTag)
	r.Delete("/api/tags/{tagID}", sysHandler.DeleteTag)
	r.With(routes.RefuseSignInLink).Post("/api/sessions/history/{sessionID}/tags", sysHandler.AddSessionTag)
	r.Delete("/api/sessions/history/{sessionID}/tags/{tagID}", sysHandler.RemoveSessionTag)

	// Folder tags
	r.Get("/api/folder-tags", sysHandler.GetAllFolderTags)
	r.Get("/api/folder-tags/{folderName}", sysHandler.GetFolderTags)
	r.With(routes.RefuseSignInLink).Post("/api/folder-tags/{folderName}", sysHandler.AddFolderTag)
	r.Delete("/api/folder-tags/{folderName}/{tagID}", sysHandler.RemoveFolderTag)
	r.Get("/api/pinned-folders", sysHandler.ListPinnedFolders)
	r.Post("/api/pinned-folders", sysHandler.PinFolder)
	r.Delete("/api/pinned-folders", sysHandler.UnpinFolder)
	// Save for Later (#4510): the Operator's bookmarks on chat and board messages.
	r.Get("/api/saved", sysHandler.SavedList)
	r.With(routes.RefuseSignInLink).Post("/api/saved", sysHandler.SavedAdd)
	r.Get("/api/saved/{id}/message", sysHandler.SavedMessage) // the whole text of a bookmark's source (#5753)
	r.With(routes.RefuseSignInLink).Patch("/api/saved/{id}", sysHandler.SavedUpdate)
	r.Delete("/api/saved/{id}", sysHandler.SavedDelete)

	// History
	histHandler.Register(r) // History: the past chats, their search, detail and notes, and the import of earlier chats

	// Scheduled jobs
	s.chiefChecks.Register(r)
	r.With(routes.RefuseSignInLink).Post("/api/scheduled/jobs", schedHandler.CreateJob)
	r.With(routes.HubJobs).Get("/api/scheduled/jobs", schedHandler.ListJobs) // the Automations reads are cut to coral-hub's field list for a request through Coral Hub (#19570)
	r.With(routes.HubJob).Get("/api/scheduled/jobs/{jobID}", schedHandler.GetJob)
	r.Post("/api/scheduled/jobs/init-repo", schedHandler.InitJobRepo)
	r.With(routes.RefuseSignInLink).Put("/api/scheduled/jobs/{jobID}", schedHandler.UpdateJob)
	r.Delete("/api/scheduled/jobs/{jobID}", schedHandler.DeleteJob)
	r.With(routes.HubRuns).Get("/api/scheduled/jobs/{jobID}/runs", schedHandler.GetJobRuns)
	r.With(routes.HubRuns).Get("/api/scheduled/runs/recent", schedHandler.GetRecentRuns)
	r.With(routes.HubRuns).Get("/api/automations/runs", schedHandler.AutomationRuns) // Recent runs as pages: 50 a request, search and filters before the cut, the true total (#13183)
	r.Post("/api/scheduled/jobs/{jobID}/toggle", schedHandler.ToggleJob)
	r.Post("/api/scheduled/jobs/{jobID}/run", schedHandler.RunJob)
	r.Post("/api/scheduled/runs/{runID}/seen", schedHandler.MarkRunSeen)
	r.Post("/api/scheduled/validate-cron", schedHandler.ValidateCron)

	// Workflows
	r.With(routes.HubWorkflows).Get("/api/workflows", workflowHandler.ListWorkflows)
	r.With(routes.HubRuns).Get("/api/workflows/runs/recent", workflowHandler.ListRecentRuns)
	r.With(routes.HubWorkflow).Get("/api/workflows/by-name/{name}", workflowHandler.GetWorkflowByName)
	r.With(routes.HubWorkflow).Get("/api/workflows/{workflowID}", workflowHandler.GetWorkflow)
	r.With(routes.HubRuns).Get("/api/workflows/{workflowID}/runs", workflowHandler.ListWorkflowRuns)
	r.With(routes.HubRun).Get("/api/workflows/runs/{runID}", workflowHandler.GetWorkflowRun)
	r.With(routes.RefuseSignInLink).Post("/api/workflows", workflowHandler.CreateWorkflow)
	r.With(routes.RefuseSignInLink).Post("/api/workflows/by-name/{name}/trigger", workflowHandler.TriggerWorkflowByName)
	r.With(routes.RefuseSignInLink).Put("/api/workflows/{workflowID}", workflowHandler.UpdateWorkflow)
	r.Delete("/api/workflows/{workflowID}", workflowHandler.DeleteWorkflow)
	r.With(routes.RefuseSignInLink).Post("/api/workflows/{workflowID}/trigger", workflowHandler.TriggerWorkflow)
	r.Post("/api/workflows/runs/{runID}/kill", workflowHandler.KillWorkflowRun)
	r.Post("/api/workflows/runs/{runID}/seen", workflowHandler.MarkRunSeen)
	r.Get("/api/workflows/runs/{runID}/steps/{stepIndex}/files/*", workflowHandler.GetStepFile)

	// Connected Apps/OAuth endpoints are retired. Existing rows remain in the
	// database for operator-managed cleanup and are never loaded by startup.

	// Themes
	themeHandler.Register(r)

	// Templates
	tmplHandler := routes.NewTemplatesHandler()
	tmplHandler.Register(r)

	// Uploads
	r.Post("/api/upload", routes.UploadFile)
	r.Get("/api/upload/{name}", routes.GetUpload) // an uploaded image, for the chat chips (#5028)
	r.Delete("/api/upload/{name}", routes.DeleteUpload)

	sessHandler.RegisterAgentUI(r)

	// Custom views
	viewsHandler := routes.NewViewsHandler(s.db)
	viewsHandler.Register(r)

	// Remote server registry (multi-server hub). Hub-local, never proxied.
	// Only registered in hub mode (--hub or CORAL_HUB=1); otherwise these
	// paths do not exist and the server behaves as a standalone Coral.
	if s.cfg.HubMode {
		rsHandler := routes.NewRemoteServersHandler(s.db, s.cfg)
		// The list and its edits, the owner secret, Reconnect, and a second Hub's join with a computer's request key (#21220): start, the person's answer there, the code.
		rsHandler.SetSSHLinkKeyMaker(routes.SSHCreateLinkKey)
		rsHandler.Register(r)
		// Set a Coral server up on another computer over SSH (#11370): hub mode only, the Operator's.
		prov := routes.NewProvisioner(rsHandler.Store())
		prov.SetUploadDir(filepath.Join(s.cfg.CoralDir(), "provision-uploads")) // an uploaded package is held here until its run ends (#15691)
		r.Get("/api/servers/provision/options", prov.Options)
		r.Get("/api/servers/provision", prov.List)
		r.Post("/api/servers/provision/plan", prov.Plan)
		r.Post("/api/servers/provision/{plan}/connect", prov.Connect)
		r.Post("/api/servers/provision/{plan}/run", prov.Run)
		r.Post("/api/servers/provision/{plan}/upload", prov.Upload) // the package (or the signed sums) for a set up or an upgrade, from the browser (#15691)
		r.Get("/api/servers/provision/{plan}", prov.Status)
		r.Post("/api/servers/provision/{plan}/forget-key", prov.ForgetKey)
		r.Delete("/api/servers/provision/{plan}", prov.Cancel)
		// Connect to a Coral already running on another computer, over SSH (task #25318): the plan and host-key step above, then the check and the save.
		r.With(routes.RefuseSignInLink).Post("/api/servers/connect-ssh/{plan}/check", prov.ConnectCheck)
		r.With(routes.RefuseSignInLink).Post("/api/servers/connect-ssh/{plan}/save", prov.ConnectSave)
		remoteResolver := routes.NewRemoteResolver(rsHandler.Store())
		if id, err := hubowner.HubID(s.cfg.CoralDir()); err == nil {
			routes.SetHubLinkID(id) // sent beside each owner stamp, so a computer two hubs reach checks this hub's against its own secret (#21213)
		} else {
			slog.Warn("[hub owner stamp] this hub's link id could not be read or made: stamps go without it", "error", err.Error())
		}
		proxyHandler := routes.MountRemoteProxy(r, remoteResolver)
		s.hubNeedsRemotes = &routes.NeedsYouRemotes{List: rsHandler.Store().List, Proxy: proxyHandler}      // the board's Needs you reads the computers through this same proxy (#15380)
		s.cloudHandler.SetRemotePull(&routes.RemotePull{List: rsHandler.Store().List, Proxy: proxyHandler}) // Share via Dropbox of a computer's file reads it through this proxy too (task #27545)
		s.remoteAgents = background.NewRemoteAgentHub(rsHandler.Store(), remoteResolver, remoteAgentHubConfig)
		rsHandler.SetStatusListener(s.remoteAgents.Refresh) // an edited key shows at once (#3649)
		rsHandler.SetOnDelete(func(id string) { remoteResolver.Forget(id); s.hubNeedsRemotes.Forget() })
		s.authRoutes.SetOnSignOut(s.hubNeedsRemotes.Forget) // a signed-out owner leaves no merged answer behind (#15404)
		prov.SetOnRemoved(remoteResolver.Forget)
		prov.SetStatusListener(s.remoteAgents.Refresh) // a server the setup registered shows at once
		prov.SetReconnector(s.remoteAgents.Reconnect)  // a Start that brought a computer back dials it again from scratch (#19885)
		rsHandler.SetReconnector(s.remoteAgents.Reconnect)
		remoteResolver.SetFailureSink(s.remoteAgents)
		sessHandler.SetRemoteAgents(s.remoteAgents)
	}
	h.teams = teamsHandler
}

// registerStatic: static files, the API spec, agent docs, the manifest and the dashboard pages.
func (s *Server) registerStatic(r *chi.Mux) {
	// ── Static Files ────────────────────────────────────────────
	staticSub, err := fs.Sub(staticFS, "static")
	if err != nil {
		logexit.Fatalf("Failed to embed static files: %v", err)
	}
	if v, err := staticBuildVersion(staticSub); err == nil {
		s.staticVersion = v
	} else {
		log.Printf("static build version unavailable, serving plain /static paths: %v", err)
	}
	// The bundled family (#4228): app.js's module graph and the shell's stylesheets as one file each, next to the unchanged files.
	bundleFS := s.buildBundleFamily(staticSub)
	// The build id of the frontend this binary serves (it hashes every embedded static file and the bundle's bytes): two
	// servers that print the same id serve the same JavaScript, whatever tree they were built from (#4528).
	if s.staticVersion != "" {
		family := "bundled"
		if s.bundleBase == "" {
			family = "original files"
		}
		log.Printf("[STARTUP] dashboard build %s (%s)", s.staticVersion, family)
	}
	// Service worker needs wider scope header
	r.Get("/static/sw.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Service-Worker-Allowed", "/")
		w.Header().Set("Content-Type", "application/javascript")
		http.ServeFileFS(w, r, staticFS, "static/sw.js")
	})
	// The host document of a trusted HTML preview (#14730): loaded by URL so its own headers govern it, never the dashboard's policy.
	r.Get("/static/artifact_host.html", serveArtifactHost(staticFS))
	// Files: ETag + no-cache revalidation, gzip for text (static_assets.go). Directories
	// and misses keep the old no-store FileServer behaviour.
	r.Handle("/static/*", http.StripPrefix("/static/", staticAssetHandler(staticSub, noCacheHandler(http.FileServer(http.FS(staticSub))), cacheRevalidate)))
	// The shell's static URLs load from /static/b/<build>/ (immutable); relative
	// module imports, CSS url()s and import.meta.url-based URLs inherit the
	// prefix. Plain /static/ paths above keep working (service worker,
	// panel_host.html, links, older pages).
	r.Handle("/static/b/*", versionedStaticHandler(staticSub, s.staticVersion))
	if bundleFS != nil {
		r.Handle("/static/bb/*", versionedStaticHandlerAt("/static/bb/", bundleFS, s.staticVersion))
	}

	// API spec for custom views
	r.Get("/api/spec.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		http.ServeFileFS(w, r, staticFS, "static/api-spec.json")
	})

	// Agent docs — embedded API reference documentation
	agentDocsSub, err := fs.Sub(staticFS, "static/agent_docs")
	if err != nil {
		log.Printf("Warning: failed to load agent_docs: %v", err)
	} else {
		docsFS := newGzDocsFS(agentDocsSub)     // the docs are embedded gzipped (#6814); this shows them as the plain .md files
		log.Print(agentDocsStartupLine(docsFS)) // a synced copy: say what this build carries (agent_docs_digest.go)
		docsHandler := routes.NewAgentDocsHandler(docsFS)
		r.Get("/api/agent-docs", docsHandler.List)
		r.Get("/api/agent-docs/all", docsHandler.GetAll)
		r.Get("/api/agent-docs/{name}", docsHandler.Get)
	}

	// PWA manifest (also at /static/manifest.json and under the versioned prefix)
	r.Get("/manifest.json", rootManifestHandler(staticFS))

	// ── Dashboard SPA ───────────────────────────────────────────
	r.Get("/agent/{sessionID}", s.serveAgentPopout)
	r.Get("/agent/{server}/{sessionID}", s.serveAgentPopout)
	r.Get("/chief", s.serveChief)
	r.Get("/api/chief", s.chiefState) // the recorded Chief for the Hub (#11470); owner-only through it
	r.Get("/", s.serveIndex)
	for _, p := range DashboardPagePaths {
		r.Get(p, s.servePagePath)
	}
	// Bare /team and /board name no view: they go to /agents (QA, one rule with the slashes).
	r.Get("/team", s.servePagePath)
	r.Get("/board", s.servePagePath)
}

// stampAt is when the owner stamp secret file was last written, as the health answer says it ("" when none): a rotation shows there, and in the log, every time the file changes (#11378).
func stampAt(o *routes.IdentityObserver) string {
	if at, ok := o.HubOwnerStampAt(); ok {
		return at.Format(time.RFC3339)
	}
	return ""
}

// ownHubServerID is this computer's Coral Hub server id, "" when it is not linked to a hub.
func (s *Server) ownHubServerID(ctx context.Context) (string, error) {
	c, err := store.NewCloudStore(s.db, store.NewRemoteServerStore(s.db, s.cfg.CoralDir())).Get(ctx)
	if err != nil || c == nil {
		return "", err
	}
	return c.ServerID, nil
}

// watchForProxy notes a proxied request while remote access is off, for the Settings warning and the startup log. It never changes or refuses the request; a request Coral Hub's connector forwarded is not one.
func (s *Server) watchForProxy(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if config.IsLoopbackHost(s.cfg.Host) && !cloud.Tunneled(r) && auth.ProxiedRequest(r) {
			auth.NoteProxied(s.keyStore.PasswordSet, s.cfg.StrictLocalAuth)
		}
		next.ServeHTTP(w, r)
	})
}
