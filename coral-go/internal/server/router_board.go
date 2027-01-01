package server

import (
	"context"
	"github.com/go-chi/chi/v5"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/live"
	"log"
	"net/http"
	"time"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/devicekey"
	"github.com/subgentic/coral/internal/proxy"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/server/routes"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
)

// registerBoard: the board, board remotes and one-shot task routes, and the board handler's wiring.
func (s *Server) registerBoard(r *chi.Mux, h *routeHandlers) {
	s.registerBoardRemotes(r)
	boardHandler, notifHandler := s.configureBoardHandlers(h)
	agentAsks := routes.NewAgentAsksHandler(store.NewSessionStore(s.db), s.terminal) // a single agent's question to the Operator (#18106)
	agentAsks.SetCoralDir(s.cfg.CoralDir())
	boardHandler.SetAgentAsks(agentAsks.Rows)
	r.With(routes.RefuseSignInLink).Post("/api/agent-asks", agentAsks.Create) // text and options the Operator reads: no sign-in link (#232, the server side)
	r.With(routes.RefuseSignInLink).Post("/api/agent-asks/{id}/answer", agentAsks.Answer)
	r.Post("/api/agent-asks/{id}/dismiss", agentAsks.Dismiss)
	r.Post("/api/agent-asks/{id}/images", agentAsks.UploadImage)                    // the Operator's picture for the answer, kept as the asking agent's artifact
	r.With(routes.RefuseSignInLink).Post("/api/notifications", notifHandler.Create) // text people read: no sign-in link (#232, the server side)
	s.registerBoardAPI(r, boardHandler, h.sess)
	if s.liveHandler != nil { // Coral Live chat (#21094): how an agent's session is found and its chat read
		s.liveHandler.SetChat(h.sess.LiveChat())
	}
	s.registerOneShotTasks(r)
}

func (s *Server) registerBoardRemotes(r *chi.Mux) {
	// Board remotes
	brHandler := routes.NewBoardRemotesHandler(s.db, s.cfg)
	r.With(routes.RefuseSignInLink).Post("/api/board/remotes", brHandler.AddSubscription)
	r.Delete("/api/board/remotes", brHandler.RemoveSubscription)
	r.Get("/api/board/remotes", brHandler.ListSubscriptions)
	r.Get("/api/board/remotes/proxy/{remoteServer}/projects", brHandler.ProxyProjects)
	r.Get("/api/board/remotes/proxy/{remoteServer}/{project}/messages/all", brHandler.ProxyMessages)
	r.Get("/api/board/remotes/proxy/{remoteServer}/{project}/subscribers", brHandler.ProxySubscribers)
	r.Get("/api/board/remotes/proxy/{remoteServer}/{project}/messages/check", brHandler.ProxyCheckUnread)
}

func (s *Server) configureBoardHandlers(h *routeHandlers) (*routes.BoardHandler, *routes.NotificationHandler) {
	sessHandler, teamsHandler := h.sess, h.teams
	// Message board
	boardHandler := routes.NewBoardHandler(s.boardStore)
	boardHandler.SetTouches(s.touches) // the Operator's approval of a task is a touch (#11225); nil when the board store is not there
	boardHandler.SetTerminal(s.terminal)
	boardHandler.SetHubOperatorAllowed(func(r *http.Request) bool {
		return s.cloudHandler != nil && s.cloudHandler.HubOperatorAllowed(r)
	})
	boardHandler.SetRelayObserver(func(ctx context.Context, in devicekey.RelayIn) error { // shadow check of a relayed message's computer signature (#21890): counts, refuses nothing
		m := s.cloudMgr.Load()
		if m == nil {
			return devicekey.ErrNoRelayVerifier // not a pass: under required signed relays the caller refuses on any error
		}
		return m.ObserveRelay(ctx, store.NewSessionStore(s.db), in)
	})
	boardHandler.SetRelayEnforce(func(ctx context.Context) bool { // required signed relays (#21890 slice 6b): off unless the person turned it on; it depends on nothing else
		return routes.RelayMustBeSigned(ctx, store.NewSessionStore(s.db))
	})
	boardHandler.SetArchivedSessionLookup(routes.ArchivedSessionLookup(store.NewSessionStore(s.db)))
	boardHandler.SetLiveSessionLookup(routes.LiveSessionLookup(store.NewSessionStore(s.db)))
	boardHandler.SetSessionAsleepLookup(routes.SessionAsleepLookup(store.NewSessionStore(s.db)))
	boardHandler.SetLiveSessionRowLookup(store.NewSessionStore(s.db).GetLiveSession) // who is the launching team's Orchestrator seat (task #30721)
	boardHandler.SetChangeWords(sessHandler.ChangeRequestWords)
	boardHandler.SetNameRule(sessHandler.RefuseMemberName)
	boardHandler.SetMoverRule(mergesHandler(s).RefuseMoverName)
	boardHandler.SetMemberNameLookup(routes.MemberDisplayNames(s.boardStore, store.NewSessionStore(s.db))) // @<new name> of an agent renamed in the dashboard reaches it; its rows say the new name (#17421)
	boardHandler.SetMemberRestLookup(routes.MemberRestLookup(s.boardStore, store.NewSessionStore(s.db)))   // a post to an agent that will not read it now says so (#13189)
	boardHandler.SetNeedsYouAgents(sessHandler.NeedsYouAgents)
	boardHandler.SetNeedsYouRemotes(s.hubNeedsRemotes)
	boardHandler.SetCommentReadStamp(sessHandler.StampCommentReads)                                                         // the Operator's comment says when the asked agent read it (#14130)
	boardHandler.SetIdleWaker(sessHandler.WakeIdleForDelivery)                                                              // any typed delivery to an auto-asleep agent wakes it first (#12111)
	boardHandler.SetOperatorWaker(sessHandler.WakeForOperator)                                                              // the Operator's answer to an agent's question wakes a sleeping asker, whoever put it to sleep (#19901)
	boardHandler.SetAssignWaker(sessHandler.AutoWakeAssigneeForTask)                                                        // task assignment by the Orchestrator seat auto-wakes a sleeping assignee when enabled (#28366)
	boardHandler.SetNeedsYouDeviceKeys(routes.DeviceKeyNoticeItems(store.NewSessionStore(s.db), time.Now))                  // a device key a signed message added or raised, by its fingerprint (#20515 M4)
	boardHandler.SetNeedsYouTeamLaunches(routes.TeamLaunchNoticeItems(s.boardStore, store.NewSessionStore(s.db), time.Now)) // a team an Orchestrator's seat started and linked, for a day (#27315)
	boardHandler.SetNeedsYouMemberFull(routes.MemberGrantNoticeItems(s.boardStore, time.Now))                               // a live Full grant of a Hub person stays in Needs you until it ends (#20581 d)
	boardHandler.SetNeedsYouSkills(routes.SkillsNeedsYouItems(store.NewSessionStore(s.db)))                                 // the skills that wait for the Operator are items of Needs you (#12139)
	boardHandler.SetSessionThinkingLookup(routes.SessionThinkingLookup(store.NewSessionStore(s.db)))
	boardHandler.SetTaskArtifactWriter(s.cfg.CoralDir(), sessHandler.PersistTaskChanges)
	s.goBackground(func(context.Context) { boardHandler.WarmUploads() }) // the first artifacts read after a start no longer pays for reading every upload record (#13292)
	sessStore := store.NewSessionStore(s.db)
	s.goBackground(func(ctx context.Context) { runEvery(ctx, deviceHousekeepingEvery, deviceHousekeeping(sessStore)) }) // the trusted-device list and its nonces, daily (audit 6.4)
	boardHandler.SetBoardChatFlagsClearer(sessStore.DeleteBoardChatFlags)
	boardHandler.SetAllowlistFlag(routes.AllowlistEnabled(sessStore))
	boardHandler.SetChiefBoard(s.chiefBoardID)
	boardHandler.SetChiefFronts(func(ctx context.Context) string {
		st, err := sessStore.GetSettings(ctx)
		if err != nil {
			return ""
		}
		return setreg.Text(st, "chief_fronts")
	})
	boardHandler.SetGoalDoneHidden(func(ctx context.Context) []string {
		st, err := sessStore.GetSettings(ctx)
		if err != nil {
			return nil
		}
		return routes.GoalDoneHiddenFrom(st)
	})
	boardHandler.SetGoalDoneEdit(sessStore.EditSettingList)
	boardHandler.SetGoalDoneQuiet(func(ctx context.Context) time.Duration {
		st, err := sessStore.GetSettings(ctx)
		if err != nil {
			return 15 * time.Minute
		}
		return routes.GoalDoneQuietFrom(st)
	})
	boardHandler.SetGoalDoneRead(func(ctx context.Context) []string {
		st, err := sessStore.GetSettings(ctx)
		if err != nil {
			return nil
		}
		return routes.GoalDoneReadFrom(st)
	})
	boardHandler.SetInboxSettings(func(ctx context.Context) (map[string]string, error) { // the switches of what reaches Needs you (#12144)
		return sessStore.GetSettings(ctx)
	})
	boardHandler.SetReviewDrafts(sessHandler)                                       // a decision and the owner's draft comments in one step (#21195)
	boardHandler.SetDraftCounts(sessHandler.ReviewDraftCountsFor)                   // the owner's draft comments, per file (#21194)
	boardHandler.SetCommentNews(func(ctx context.Context) (map[string]int, error) { // replies agents left in the Operator's comment threads that they have not opened, per file (#12026)
		replies, err := sessStore.UnseenAgentReplies(ctx)
		if err != nil {
			return nil, err
		}
		news := map[string]int{}
		for _, rp := range replies {
			news[rp.ArtifactID] += rp.Count
		}
		return news, nil
	})
	boardHandler.SetReviewNotes(func(ctx context.Context) (map[string]string, error) { // the latest Request-changes note per file (#21989)
		return sessStore.LatestChangeNotes(ctx, routes.ChangeWordsPrefix)
	})
	boardHandler.SetAgentReplies(sessStore.LatestSendBackReplies)                               // the newest agent reply in each send-back thread (task #22827)
	boardHandler.SetGoalThreads(sessStore.OpenGoalThreads)                                      // open comment threads per goal, read-only (#21989)
	boardHandler.SetWaitingComments(func(ctx context.Context) ([]store.WaitingComment, error) { // the Operator's comments sent to an agent that it has not answered (#19916)
		return sessStore.WaitingComments(ctx, time.Now(), 7*24*time.Hour)
	})
	artifactNudger := routes.NewClaudeArtifactNudger(sessStore, s.terminal)
	boardHandler.SetArtifactNudger(artifactNudger)
	sessHandler.SetArtifactNudger(artifactNudger)
	boardHandler.SetHubCrossTeamLock(routes.HubCrossTeamLockFromSettings(sessStore.GetSettings))
	boardHandler.SetLinksSeen(routes.LinksSeenFromSettings(sessStore.GetSettings), routes.MarkLinksSeen(sessStore.SetSetting))
	boardHandler.SetOwnServerID(func(ctx context.Context) (string, error) {
		c, err := store.NewCloudStore(s.db, store.NewRemoteServerStore(s.db, s.cfg.CoralDir())).Get(ctx)
		if err != nil || c == nil {
			return "", err
		}
		return c.ServerID, nil
	})
	boardHandler.SetCheckTokens(s.cfg.CoralDir(), s.db)                                      // the snapshots of custom checks and the end of their run tokens (#20176)
	boardHandler.SetAutomations(store.NewWorkflowStore(s.db), store.NewTeamStore(s.db), nil) // the workflows a team's Orchestrator proposes; the runner comes later (#21505)
	boardHandler.SetGrantedAutomations(store.NewScheduleStore(s.db))                         // what an Orchestrator with the automations grant may make: without the job store every granted route answered 403 "not set up" (audit 1.3)
	boardHandler.SetAutoAttacher(routes.NewAutoAttacher(s.cfg.CoralDir(), routes.AutoAttachEnabled(sessStore), routes.SessionDirs(sessStore)))
	s.goBackground(boardHandler.RecoverTaskNotifications)
	s.goBackground(boardHandler.RunWaitTimeouts)
	boardHandler.SetPoolBusyLookup(background.AgentWaitingFromEvents(store.NewTaskStore(s.db))) // an agent at a person's prompt is not free for a pool's task (goal #474)
	boardHandler.SetPoolFleet(sessHandler)                                                      // a task that waits in a pool with a template may wake a sleeper or start a worker (Pools 4)
	s.goBackground(func(ctx context.Context) { boardHandler.RunPoolRouting(ctx, 20*time.Second) })
	s.goBackground(func(ctx context.Context) {
		if err := boardHandler.RestoreSubscriberReminders(ctx); err != nil {
			log.Printf("restore subscriber reminders: %v", err)
		}
	})
	s.boardHandler = boardHandler
	sessHandler.SetBoardHandler(boardHandler)
	// hold_new_work and the spend questions' buttons (task #24845): read through s.spendQueues at each call, which is made after this
	boardHandler.SetSpendClaim(func(ctx context.Context, project, agent string, requested int64) (int64, *routes.SpendRefusal) {
		if s.spendQueues == nil {
			return requested, nil
		}
		return s.spendQueues.ClaimCheck(ctx, project, agent, requested)
	})
	boardHandler.SetSpendSlow(func(ctx context.Context, project, agent string) { // cheaper_model (task #24847)
		if s.spendQueues != nil {
			s.spendQueues.SlowCheck(ctx, project, agent)
		}
	})
	boardHandler.SetSpendButtons(func(w http.ResponseWriter, r *http.Request, project string, askID int64, b board.AskButton, out map[string]any) {
		if s.spendQueues == nil {
			http.Error(w, "the spend queues are not running", http.StatusServiceUnavailable)
			return
		}
		s.spendQueues.RunButton(w, r, project, askID, b, out)
	})
	sessHandler.SetSpendMatch(func(ctx context.Context) bool { // a budget's match (task #24846), read through s.spendQueues at each call, which is made after this
		return s.spendQueues != nil && s.spendQueues.PaidActive(ctx)
	}, func(ctx context.Context, team, agent, command string) (string, func()) {
		if s.spendQueues == nil {
			return "", nil
		}
		return s.spendQueues.PaidMatch(ctx, team, agent, command)
	})
	sessHandler.SetSpendHeld(func(ctx context.Context, team, agent string) string {
		if s.spendQueues == nil {
			return ""
		}
		return s.spendQueues.HeldWords(ctx, team, agent)
	})
	h.sched.SetPictures(boardHandler) // the pictures of a scheduled job's prompt (#20750), and the lines a run is given after the words
	jobLines := h.sched.JobPictureLines
	background.JobPictureLines.Store(&jobLines)
	sessHandler.SetScheduleStore(store.NewScheduleStore(s.db))
	sessHandler.SetTeamStore(teamsHandler.Store())
	sessHandler.SetAgentOperatorGate(s.identity.AgentOperatorAction)
	sessHandler.SetTokenStore(store.NewTokenUsageStore(s.db))
	// Automated sends are spaced per team (#3613): a session's team is the board it is on.
	ptymanager.SetTeamResolver(newTeamResolver(s.boardStore))
	notifStore := routes.NewNotificationStore()
	sessHandler.SetNotificationStore(notifStore)
	if s.cloudHandler != nil {
		s.cloudHandler.SetNotificationStore(notifStore) // the relayed join tells the person here (#24095)
	}
	autoAccept := routes.NewAutoAcceptor(sessHandler)
	autoAccept.Start(s.bgCtx)
	s.goBackground(autoAccept.Run)
	routes.NewAutoRecommender(sessHandler) // driven by the dialog watch (dialog_watch.go)
	s.goBackground(sessHandler.RecoverPersonalTaskNotifications)
	// Sessions launched before their CLI version was recorded get it now (#3573).
	s.goBackground(sessHandler.BackfillCLIVersions)
	notifHandler := routes.NewNotificationHandler(notifStore)
	return boardHandler, notifHandler
}

func (s *Server) registerBoardAPI(r *chi.Mux, boardHandler *routes.BoardHandler, sessHandler *routes.SessionsHandler) {
	// Board routes need an open board store; when messageboard.db could not be opened they answer 503
	// instead of dereferencing a nil store (#4924). Routes that work without a board stay outside this
	// group: team availability self-guards on a nil board, and session artifacts use the artifact store.
	r.Group(func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				if s.boardStore == nil {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusServiceUnavailable)
					_, _ = w.Write([]byte(`{"error":"board unavailable","code":"board_unavailable"}`))
					return
				}
				next.ServeHTTP(w, req)
			})
		})
		agentTemplates := routes.NewIntakeHandler(sessHandler, s.boardStore)                                                     // team templates an agent made (task #26535): not the Operator's saved ones, launched only once approved
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/team-templates", agentTemplates.CreateAgentTemplate)          // the board's Orchestrator makes one
		r.Get("/api/board/{project}/team-templates", agentTemplates.ListBoardAgentTemplates)                                     // the board's own
		r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/team-templates/{slug}", agentTemplates.DeleteAgentTemplate) // its Orchestrator removes its own; the Operator any
		s.registerBoardMessageRoutes(r, boardHandler)
		s.registerBoardTaskRoutes(r, boardHandler)
		// The Operator's grant to a board's orchestrator (#11432): the switch, the seat and the caps (the Operator's alone), the log, and the seat's wake and sleep of its own board's agents (an agent's, local only).
		r.With(routes.RefuseSignInLink).Get("/api/board/{project}/orchestrator-grant", sessHandler.OrchestratorGrant)
		r.With(routes.RefuseSignInLink).Put("/api/board/{project}/orchestrator-grant", sessHandler.OrchestratorGrant)
		r.Get("/api/board/{project}/lifecycle-log", sessHandler.LifecycleLog)
		r.Get("/api/board/{project}/reef", sessHandler.ReefFeed)                                                                          // the Reef page's history of one team in a window (task #22935): the Operator's alone, local, never through the Hub
		r.Get("/api/board/{project}/reef/now", sessHandler.ReefNow)                                                                       // who is on the team and what each is doing now
		r.With(routes.CollabAction("archive_team", "project", "project")).Post("/api/board/{project}/archive", sessHandler.ArchiveTeam)   // Archive team (#21850): sleep, archive each agent, flag and pause the board
		r.With(routes.CollabAction("restore_team", "project", "project")).Delete("/api/board/{project}/archive", sessHandler.RestoreTeam) // Restore team
		sessHandler.RegisterEditSend(r)                                                                                                   // Send to agent with the diff (#13802)
		r.Get("/api/board/{project}/branches", sessHandler.TeamBranches)                                                                  // the team's Branches tab (goal #11): read-only, from the git poller's snapshot
		r.With(routes.RefuseSignInLink).Get("/api/board/{project}/workers", boardHandler.Workers)                                         // the workers a team approves (mock v3 idea 2): read by the team, written by the Operator, launched by the Orchestrator
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/workers", boardHandler.Workers)
		r.With(routes.RefuseSignInLink).Get("/api/board/{project}/workers/{name}", boardHandler.Worker)
		r.With(routes.RefuseSignInLink).Put("/api/board/{project}/workers/{name}", boardHandler.Worker)
		r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/workers/{name}", boardHandler.Worker)
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/workers/{name}/launch", sessHandler.LaunchWorker)
		r.With(routes.RefuseSignInLink).Get("/api/board/{project}/guide-roster", boardHandler.GuideRoster) // #11457: which name goes with which guide: the Operator's, the owner's through Coral Hub
		r.With(routes.RefuseSignInLink).Put("/api/board/{project}/guide-roster", boardHandler.GuideRoster)
		r.With(routes.RefuseSignInLink).Get("/api/board/{project}/member-grants", boardHandler.MemberGrants) // #20387: who a Hub's people may reach on this team: written only at this computer, never through a Hub
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/member-grants", boardHandler.MemberGrants)
		r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/member-grants/{id}", boardHandler.RevokeMemberGrant)
		r.With(routes.RefuseSignInLink).Get("/api/member-grants", boardHandler.ComputerMemberGrants) // #20511: every grant of this computer, and a full one (shut until Security reads its commit)
		r.With(routes.RefuseSignInLink).Post("/api/member-grants", boardHandler.ComputerMemberGrants)
		r.With(routes.RefuseSignInLink).Delete("/api/member-grants/{id}", boardHandler.RevokeMemberGrant)
		r.With(routes.RefuseSignInLink).Get("/api/relayed-grant-notices", boardHandler.RelayedGrantNotices) // #20914: what a Hub gave, for the Operator here; local only, never in the tunnel table
		r.With(routes.RefuseSignInLink).Post("/api/relayed-grant-notices/{id}/revoke", boardHandler.RevokeRelayedGrantNotice)
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/agents/{subscriber}/wake", sessHandler.OrchestratorWake)
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/agents/{subscriber}/sleep", sessHandler.OrchestratorSleep)
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/agents/{subscriber}/restart", sessHandler.OrchestratorRestart)
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/agents/{subscriber}/stop", sessHandler.OrchestratorStop)
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/agents/{subscriber}/interrupt", sessHandler.OrchestratorInterrupt)
		r.With(routes.RefuseSignInLink).Post("/api/board/{project}/teams", sessHandler.LaunchLinkedTeam) // the seat starts a new team linked to its own (#27313)
	})

	// These work without an open board, so they stay outside the board group (#4924): team
	// availability self-guards on a nil board store, and session artifacts come from the artifact store.
	r.With(routes.ReadScope).Get("/api/board/{project}/status", sessHandler.TeamAvailability)
	r.Get("/api/session-artifacts", boardHandler.ListSessionArtifacts)
	r.Get("/api/team-artifacts", boardHandler.ListAllTeamArtifacts) // every team's artifacts in one list (Goal #62), the owner's
}

func (s *Server) registerBoardMessageRoutes(r chi.Router, boardHandler *routes.BoardHandler) {
	r.Get("/api/board/projects", boardHandler.ListProjects)
	r.Get("/api/system/message-search-index", boardHandler.MessageSearchIndexStatus) // Settings: the board message search index, on by default (#9685)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/subscribe", boardHandler.Subscribe)
	r.Delete("/api/board/{project}/subscribe", boardHandler.Unsubscribe)
	r.Delete("/api/board/{project}/seats/{subscriberID}", boardHandler.RemoveSeat) // the Operator removes a seat (#11112); never through the Hub
	r.Get("/api/board-seats/foreign", boardHandler.ListForeignSeats)               // the seats of agents launched on another board (#11112)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/messages", boardHandler.PostMessage)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automation/post", boardHandler.PostAutomation) // an automation step's post, with its run's token only (#21502)
	r.Get("/api/board/{project}/messages", boardHandler.ReadMessages)
	r.Post("/api/board/{project}/clashes", boardHandler.FileClash)   // #11457, S6: an agent files two people's different directions; Coral asks the Operator to decide
	r.Get("/api/board/{project}/guide-asks", boardHandler.GuideAsks) // #11457: the questions put to a guide (the guide's own label, from the connector's stamp)
	r.Get("/api/waiting-on-agent", boardHandler.WaitingOnAgent)      // what the Operator answered or commented that an agent has not acted on yet, for Inbox tab 2 (#19916): the Operator's alone, local, never through the Hub (not in the tunnel table)
	r.Get("/api/operator-asks", boardHandler.OperatorAsks)           // the questions agents asked the Operator (post --ask, wait --operator), for Needs you (#11417)
	// The thread reads filter operator_actions by (team, goal_id) and (team, task_id): both are indexed (idx_operator_actions_team_goal and _team_task in board/operator_actions.go, #14440, Security's INFO 4), so
	// a thread never reads the whole record; a new filter on these routes needs its index too.
	// A thread's replies are every board message that carries the task's id, whoever sent it (the board view already shows them all to the Operator): the entry's "from" says who, and nothing here narrows
	// them to agents only (Security's INFO 4 on S3).
	r.Get("/api/thread", boardHandler.Thread)                                                                  // #14440: the story of one goal or task, owner only
	r.Get("/api/threads", boardHandler.Threads)                                                                // #14440: one summary per task for the list pages, owner only
	r.With(routes.ReadScope).Get("/api/activity", boardHandler.ListActivity)                                   // the Activity record of what the Operator did in Needs you (#12069): the Operator's alone, local, never through the Hub (not in the tunnel table)
	r.Get("/api/away", boardHandler.Away)                                                                      // what happened since a time, as counts: the Needs you line "While you were away" (#17537)
	r.Get("/api/needs-you", boardHandler.NeedsYou)                                                             // what waits for the Operator, in one read, for the Hub's phone push (#11596): the owner's alone
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/asks/{messageID}/close", boardHandler.CloseAsk) // close a question answered elsewhere (ask close, #11417)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/asks/{messageID}/answer", boardHandler.AnswerOperatorAsk)
	// Scoped, single-use authorization requests (task #30181, goal #533): the worker makes, reads and uses its own through its token; the person decides on the card. create, consume and withdraw are never forwarded through the tunnel.
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/auth-requests", boardHandler.CreateAuthRequest)
	r.Get("/api/board/{project}/auth-requests", boardHandler.ListAuthRequests)
	r.Get("/api/board/{project}/auth-requests/{id}", boardHandler.GetAuthRequest)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/auth-requests/{id}/decide", boardHandler.DecideAuthRequest)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/auth-requests/{id}/consume", boardHandler.ConsumeAuthRequest)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/auth-requests/{id}/withdraw", boardHandler.WithdrawAuthRequest)
	r.Post("/api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim", boardHandler.ClaimAskButton)   // the Operator's click on a button an agent declared on a question: claims it once, answers with the stored action (#11643)
	r.Post("/api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle", boardHandler.SettleAskButton) // the page ran an open or wake action: done closes the question, failed gives the button back
	r.Get("/api/board/{project}/messages/all", boardHandler.ListAllMessages)
	r.With(routes.ReadScope).Get("/api/board/{project}/messages/search", boardHandler.SearchMessages)
	r.Get("/api/board/{project}/search", boardHandler.SearchBoardWork) // the dashboard's search of tasks and goals: the one coral-board search makes (#19237)
	r.Post("/api/board/{project}/messages/mark-read", boardHandler.MarkRead)
	r.Get("/api/board/{project}/messages/check", boardHandler.CheckUnread)
	r.Delete("/api/board/{project}/messages/{messageID}", boardHandler.DeleteMessage)
	r.Get("/api/board/{project}/subscribers", boardHandler.ListSubscribers)
	r.Get("/api/board/{project}/peek", boardHandler.PeekAgent)
	r.With(routes.CollabAction("pause_board", "project", "project")).Post("/api/board/{project}/pause", boardHandler.PauseBoard)
	r.With(routes.CollabAction("resume_board", "project", "project")).Post("/api/board/{project}/resume", boardHandler.ResumeBoard)
	r.Get("/api/board/{project}/paused", boardHandler.GetPaused)
	r.Get("/api/board/{project}/settings", boardHandler.GetBoardSettings)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/settings", boardHandler.UpdateBoardSettings)
	r.Get("/api/board/{project}/submit-review-hook", boardHandler.SubmitReviewHook)
	r.With(routes.RefuseSignInLink).Post("/api/board/submit-review-hook", boardHandler.SetSubmitReviewHook)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/external-messages", boardHandler.PostExternalMessage)
	r.Post("/api/board/{project}/external-artifacts", boardHandler.PostExternalArtifact) // its metadata is checked for a sign-in link in the handler, not its file
	// To another Coral through Coral Hub (#3489); this computer only (not in the tunnel's table).
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/relay-messages", boardHandler.PostRelayMessage)
	r.Get("/api/board/{project}/relay-targets", boardHandler.ListRelayTargets)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/hub-notice", boardHandler.PostHubNotice)
	// Coral Hub's full list of cross-team links (#5572): only through this computer's own connector, only from Coral Hub.
	r.Post("/api/cloud/cross-team-links", boardHandler.PostCrossTeamLinks)
	r.Post("/api/cloud/guide-revoked", boardHandler.PostGuideRevoked) // #11457: Coral Hub's word that a guide's grant ended (hub only: the stamp and its own header)
	// Coral Hub's owner turns a team's two cross-team switches on or off (#5572): Launch tier, the owner marker, the local lock.
	r.Get("/api/board/{project}/cross-team/settings", boardHandler.GetCrossTeamSettingsForHub)
	r.Post("/api/board/{project}/cross-team/enable", boardHandler.HubCrossTeamEnable)
	r.Post("/api/board/{project}/cross-team/disable", boardHandler.HubCrossTeamDisable)
	r.Post("/api/board/{project}/cross-team/files/enable", boardHandler.HubCrossTeamFilesEnable)
	r.Post("/api/board/{project}/cross-team/files/disable", boardHandler.HubCrossTeamFilesDisable)
	r.Delete("/api/board/{project}", boardHandler.DeleteBoard)
	r.Get("/api/board/{project}", boardHandler.GetBoardInfo)
	r.With(routes.RefuseSignInLink).Patch("/api/board/{project}", boardHandler.RenameBoard)
	r.Get("/api/board/{project}/groups", boardHandler.ListGroups)
	r.Get("/api/board/{project}/groups/{groupID}/members", boardHandler.ListGroupMembers)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/groups/{groupID}/members", boardHandler.AddGroupMember)
	r.Delete("/api/board/{project}/groups/{groupID}/members/{sessionID}", boardHandler.RemoveGroupMember)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/waits", boardHandler.RegisterWait)
	r.Get("/api/board/{project}/waits", boardHandler.GetActiveWait)
	r.Delete("/api/board/{project}/waits", boardHandler.CancelWait)
	r.Get("/api/board/{project}/waits/poll", boardHandler.PollWait)
}

func (s *Server) registerBoardTaskRoutes(r chi.Router, boardHandler *routes.BoardHandler) {
	// Board tasks (global)
	r.With(routes.ReadScope).Get("/api/board/tasks", boardHandler.ListAllTasks)
	// Board tasks (per-project)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks", boardHandler.CreateTask)
	r.Get("/api/board/{project}/working-mode", boardHandler.GetWorkingMode)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/working-mode", boardHandler.SetWorkingMode)
	r.Get("/api/board/{project}/cross-team-state", boardHandler.GetCrossTeamState)
	r.Get("/api/board/{project}/cross-team-links", boardHandler.ListLocalLinks)                               // #9893: the links between this computer's teams: the Operator's, never through Coral Hub
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/cross-team-links", boardHandler.AddLocalLinks) // #9893
	r.Delete("/api/board/{project}/cross-team-links", boardHandler.RemoveLocalLinks)                          // #9893
	r.Get("/api/board/{project}/cross-team-candidates", boardHandler.GetCrossTeamCandidates)
	r.Get("/api/board/{project}/settings/log", boardHandler.GetCrossTeamLog)
	r.Get("/api/board/{project}/working-mode/presets", boardHandler.ListWorkflowPresets)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/working-mode/presets", boardHandler.SaveWorkflowPreset)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/working-mode/presets/{presetID}", boardHandler.SaveWorkflowPreset)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/working-mode/presets/{presetID}/reset", boardHandler.ResetWorkflowPreset)
	r.With(routes.ReadScope).Get("/api/board/{project}/tasks", boardHandler.ListTasks)
	spendHandler(s).Register(r) // the Analytics view (#7525)
	// the Analytics view's tokens per commit and task time, grouped (#8915); never through Coral Hub
	efficiencyHandler, tasksAnalyticsHandler := routes.NewEfficiencyHandler(s.db, s.boardStore), routes.NewTasksAnalyticsHandler(s.db, s.boardStore)
	efficiencyHandler.SetAnswerTTL(routes.AnalyticsAnswerTTL) // the reads take over a second cold; the page asks again every 15 s from each open tab (task #24529)
	tasksAnalyticsHandler.SetAnswerTTL(routes.AnalyticsAnswerTTL)
	efficiencyHandler.Register(r)
	tasksAnalyticsHandler.Register(r) // tasks completed by agent, team, model or provider (#17206)
	// the Analytics tabs Operator interaction and Team communication (#11222): counts from the board, the Hub owner only
	activityHandler := routes.NewActivityHandler(s.boardStore)
	activityHandler.Register(r)
	routes.NewInboxVsChatHandler(s.boardStore, store.NewSessionStore(s.db)).Register(r) // the Operator's Inbox-versus-chat counts (#12158)
	// Goals (#7087): board text, written by the Operator or an orchestrator, readable like tasks.
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goals", boardHandler.CreateGoal)
	r.Post("/api/board/{project}/goal-images", boardHandler.UploadGoalImage)   // the Operator's picture for a new goal's description (#11650)
	r.Post("/api/board/{project}/field-images", boardHandler.UploadFieldImage) // the Operator's picture for a task, chat or instruction field (#20731)
	r.Post("/api/field-images", boardHandler.UploadPersonFieldImage)           // the same for a field with no team (#20731)
	r.Get("/api/goals", boardHandler.ListAllGoals)                             // every board's goals (#7260), the Operator's; /api/goals/metrics is the Jobs metrics
	r.With(routes.ReadScope).Get("/api/board/{project}/goals", boardHandler.ListGoals)
	r.Get("/api/board/{project}/goals/{goalID}", boardHandler.GetGoal)
	r.With(routes.RefuseSignInLink).Patch("/api/board/{project}/goals/{goalID}", boardHandler.UpdateGoal)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goals/{goalID}/close", boardHandler.CloseGoal)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goals/{goalID}/driver", boardHandler.SetGoalDriver)        // the Operator changes who drives a goal (#12693)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goals/{goalID}/done-state", boardHandler.SetGoalDoneState) // Not yet, Dismiss, Undo and Mark read or unread on a goal-looks-done row (#13834)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goals/{goalID}/move", boardHandler.MoveGoal)               // the Operator gives a goal to another team (#12693)
	r.Get("/api/board/{project}/proposals", boardHandler.ListProposals)                                                   // what agents asked to add and the Operator has not decided (#11389; owner-only through Coral Hub)
	r.Get("/api/proposals", boardHandler.ListProposals)                                                                   // every board's: the Needs you rows
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/proposals/{id}/approve", boardHandler.ApproveProposal)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/proposals/{id}/reject", boardHandler.RejectProposal)
	r.Put("/api/board/{project}/tasks/{taskID}/goal", boardHandler.SetTaskGoal)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/waive", boardHandler.WaiveTaskRule) // the Operator waives one playbook rule on one task, with a reason (#24790); an agent never can
	r.Get("/api/board/{project}/playbook/steps", boardHandler.ListPlaybookSteps)                                  // a team's workflow steps (task #25149)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/playbook/steps", boardHandler.EditPlaybookSteps)   // the Operator, or the team's Orchestrator when its playbook is open, adds or removes a step (task #25149)
	// Goal requests between two boards of this computer (#7361): not carried through Coral Hub yet.
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goal-requests", boardHandler.PostGoalRequest)
	r.Get("/api/goal-links", boardHandler.GoalLinks) // the Hub's service-only read of the tasks made for one accepted goal request (#7364); 403 for everyone else
	r.Get("/api/board/{project}/goal-requests", boardHandler.ListGoalRequests)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goal-requests/{requestID}/accept", boardHandler.AcceptGoalRequest)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/goal-requests/{requestID}/decline", boardHandler.DeclineGoalRequest)
	r.Post("/api/board/{project}/tasks/claim", boardHandler.ClaimTask)
	r.Post("/api/board/{project}/tasks/current", boardHandler.ActiveTask)
	r.Get("/api/board/{project}/tasks/{taskID}", boardHandler.GetTask)
	r.Get("/api/board/{project}/tasks/{taskID}/history", boardHandler.TaskHistory)
	r.Get("/api/board/{project}/tasks/{taskID}/steps", boardHandler.TaskSteps) // a task's steps with who took each (#25366)
	r.Get("/api/board/{project}/tasks/{taskID}/artifact-content", boardHandler.TeamArtifactContent)
	r.Get("/api/board/{project}/artifacts", boardHandler.ListTeamArtifacts)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/artifacts/{id}/tags", boardHandler.SetArtifactTags)                          // the Operator's and the team owner's (#8583); no tunnel row
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/artifacts/{id}/review", boardHandler.ReviewArtifact)                        // the Operator approves an artifact tagged for review, or asks changes (#136584); local only, no tunnel row
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/artifacts/{id}/review", boardHandler.MarkArtifactForReview)                  // the Operator sends a file for review: the tag and a question (#13217)
	r.Delete("/api/board/{project}/artifacts/{id}/review", boardHandler.UnmarkArtifactForReview)                                           // and takes it out again (#13217)
	r.Get("/api/board/{project}/artifacts/{digest}/edit", boardHandler.GetArtifactEdit)                                                    // the Markdown editor: can this file be edited, and the newest version (#13757)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/artifacts/{digest}/edit", boardHandler.SaveArtifactEdit)                    // and its save: a new version, compare-and-swap on the newest
	r.Post("/api/board/{project}/operator-artifacts", boardHandler.UploadOperatorArtifact)                                                 // the Operator shares a file with an agent: stored on the agent's team (#11376; owner-only through Coral Hub)
	r.Post("/api/board/{project}/operator-artifacts/message", boardHandler.ShareOperatorArtifacts)                                         // and the one message that tells the agent
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/subscribers/{subscriberID}/review-settings", boardHandler.SetReviewSettings) // an agent's Reviews only switch and areas: the Operator's (#8957); no tunnel row
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/complete", boardHandler.CompleteTaskByID)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/submit-review", boardHandler.SubmitCompletionReview)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/release-review", boardHandler.ReleaseCompletionReview)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/review", boardHandler.DelegateReview)  // #3725
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/approve", boardHandler.ApproveReview)  // #3725
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/reject", boardHandler.RejectReview)    // #3725
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/attach", boardHandler.AttachPatches)   // the merge queue (#5689)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/send-back", boardHandler.SendBack)     // the merge queue (#5689)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/mark-landed", boardHandler.MarkLanded) // the merge queue (#5689)
	r.Get("/api/board/{project}/queue", boardHandler.MergeQueue)                                                     // the merge queue (#5689)
	glossary := routes.NewGlossaryHandler(s.boardStore)                                                              // the glossary (#24907): a team's words and their meanings; reads and adds for the board's agents, the Operator removes; owner only through the Hub
	glossary.Register(r)
	mergesHandler(s).Register(r) // the Merges view: a Coral-wide merge queue and its approved tasks joined to git (#24502), owner only and never through the Hub; the queue definitions (#24505), reads for every agent, create and edit the Operator's or a registered Orchestrator's; the durable batch record (#24581), holds (#24842), a stage's OK and the order
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/cancel", boardHandler.CancelTaskByID)
	r.With(routes.RefuseSignInLink).Patch("/api/board/{project}/tasks/{taskID}", boardHandler.UpdateTask)
	r.With(routes.RefuseSignInLink).Patch("/api/board/{project}/tasks/{taskID}/amend", boardHandler.AmendTask)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/reassign", boardHandler.ReassignTask)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/nudge", boardHandler.NudgeTask)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/reply", boardHandler.ReplyToTask) // a message linked to the task, the creator mentioned (#5463)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/park", boardHandler.ParkTask)
	r.Delete("/api/board/{project}/tasks/{taskID}/park", boardHandler.ParkTask)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/wait-on", boardHandler.SetTaskWaitOn)   // the owner marks a task waiting on a member or a condition (#21697)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/release", boardHandler.ReleaseTaskByID) // "not now" work back to the queue (#11660)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/health/ack", boardHandler.AckHealthItem)
	r.With(routes.RefuseSignInLink).Get("/api/board/{project}/health/items", boardHandler.ListHealthItems)     // the open items with their ack ids (#20495)
	r.With(routes.RefuseSignInLink).Get("/api/board/{project}/review-size", boardHandler.GetReviewSizeSetting) // the review size guard (#21022): the team's setting, the Operator's or the Orchestrator's, never through the Hub
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/review-size", boardHandler.PutReviewSizeSetting)
	r.With(routes.RefuseSignInLink).Get("/api/board/{project}/heavy-posts", boardHandler.GetHeavyPostRules) // the board-post baseline of the resource queue's analytics (design-14170 Area 7): off until the team turns it on; the Operator's or the Orchestrator's, never through the Hub
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/heavy-posts", boardHandler.PutHeavyPostRules)
	r.With(routes.RefuseSignInLink).Get("/api/board/{project}/tasks/{taskID}/review-size", boardHandler.TaskReviewSize)                // the banner's verdict on a task's changes.diff: a warning only
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/review-size/split", boardHandler.SplitReviewSize)        // Split on the banner (#21059): ask the Orchestrator for follow-up tasks
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/review-size/send-back", boardHandler.SendBackReviewSize) // Send back on the banner (#21059): the task returns to its author with the note
	// Task pools (goal #474): read by the board's members; every change is the Orchestrator's or the Operator's, locally.
	r.Get("/api/task-pools", boardHandler.TaskPoolsOverview) // every team's pools in one read (task #29054, the Queues page): the Operator's, and the owner's through Coral Hub
	r.With(routes.RefuseSignInLink).Get("/api/board/{project}/pools", boardHandler.ListPools)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/pools", boardHandler.CreatePool)
	r.With(routes.RefuseSignInLink).Get("/api/board/{project}/pools/{poolID}", boardHandler.GetPool)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/pools/{poolID}", boardHandler.RenamePool)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/pools/{poolID}/launch", boardHandler.SetPoolLaunch)
	r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/pools/{poolID}", boardHandler.DeletePool)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/pools/{poolID}/members", boardHandler.AddPoolMember)
	r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/pools/{poolID}/members/{member}", boardHandler.RemovePoolMember)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/tasks/{taskID}/pool", boardHandler.SetTaskPool)
	r.With(routes.RefuseSignInLink).Get("/api/board/{project}/health/settings", boardHandler.GetHealthSettings)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/health/settings", boardHandler.PutHealthSettings)
	// Coral Live (#21047): the person's own controls at this computer, never through the Hub; every one answers 404 live_closed while the gate is shut.
	liveHandler := routes.NewLiveHandler(boardHandler)
	s.liveHandler = liveHandler
	liveHandler.SetAgentState(s.liveAgentStateOf()) // working, waiting and asleep on the public frame; unset, every agent read as idle (audit 6.4)
	liveHandler.SetViewerHub(live.TunnelViewerHub{Send: s.liveSendStatus})
	liveHandler.SetLinkCreator(live.TunnelViewerHub{Send: s.liveSendStatus})
	liveHandler.SetLinkStopper(live.TunnelViewerHub{Send: s.liveSendStatus})
	liveHandler.SetHubLinks(func(ctx context.Context) []routes.HubLinkInfo {
		ls, err := store.NewCloudStore(s.db, nil).ListLinks(ctx)
		if err != nil {
			return nil
		}
		var out []routes.HubLinkInfo
		for _, l := range ls {
			out = append(out, routes.HubLinkInfo{ID: l.LinkID, Label: l.Label, Active: l.State == store.LinkStateActive})
		}
		return out
	})
	liveHandler.Register(r.With(routes.RefuseSignInLink))
	r.Get("/api/board/{project}/health/checks", boardHandler.ListHealthChecksRoute)                                              // a team's custom health checks (#20176)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/health/checks", boardHandler.AddHealthCheckRoute)                 // pending until the Operator approves its record
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/health/checks/{name}", boardHandler.ChangeHealthCheckRoute)        // any change is pending again, live tokens end
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/health/checks/{name}/pause", boardHandler.PauseHealthCheckRoute)  // {"paused": bool}
	r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/health/checks/{name}", boardHandler.RemoveHealthCheckRoute)     // live tokens end
	r.Get("/api/board/{project}/automations", boardHandler.ListAutomationsRoute)                                                 // a team's proposed automations, read by its Orchestrator or the Operator (#21505)
	r.Get("/api/board/{project}/automations/{name}", boardHandler.GetAutomationRoute)                                            // one, whole, with its latest runs
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automations", boardHandler.ProposeAutomationRoute)                // stored OFF; the Operator is asked
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/automations/{name}", boardHandler.ChangeAutomationRoute)           // any change turns it off and asks again
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automations/{name}/disable", boardHandler.DisableAutomationRoute) // off; there is no route that turns one on
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automations/{name}/run", boardHandler.RunAutomationRoute)         // one test run of an approved one
	r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/automations/{name}", boardHandler.DeleteAutomationRoute)
	r.Get("/api/board/{project}/automation-jobs", boardHandler.GrantedJobs)
	r.Get("/api/board/{project}/automation-jobs/{id}", boardHandler.GrantedJob)
	r.Get("/api/board/{project}/automation-jobs/{id}/runs", boardHandler.GrantedJobRuns)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automation-jobs", boardHandler.CreateGrantedJob)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/automation-jobs/{id}", boardHandler.ChangeGrantedJob)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automation-jobs/{id}/toggle", boardHandler.ToggleGrantedJob)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automation-jobs/{id}/run", boardHandler.RunGrantedJob)
	r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/automation-jobs/{id}", boardHandler.DeleteGrantedJob)
	r.Get("/api/board/{project}/automation-workflows", boardHandler.GrantedWorkflows)
	r.Get("/api/board/{project}/automation-workflows/{id}", boardHandler.GrantedWorkflow)
	r.Get("/api/board/{project}/automation-workflows/{id}/runs", boardHandler.GrantedWorkflowRuns)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automation-workflows", boardHandler.CreateGrantedWorkflow)
	r.With(routes.RefuseSignInLink).Put("/api/board/{project}/automation-workflows/{id}", boardHandler.ChangeGrantedWorkflow)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/automation-workflows/{id}/run", boardHandler.RunGrantedWorkflow)
	r.With(routes.RefuseSignInLink).Delete("/api/board/{project}/automation-workflows/{id}", boardHandler.DeleteGrantedWorkflow)
	r.Get("/api/board/{project}/context-reset-status", boardHandler.GetContextResetStatus) // each agent's last compaction or skip reason, for Team settings (#15066)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/tasks/{taskID}/reminder", boardHandler.RemindTask)
	r.Delete("/api/board/{project}/tasks/{taskID}/reminder", boardHandler.RemindTask)
	r.With(routes.RefuseSignInLink).Post("/api/board/{project}/reminder", boardHandler.RemindSubscriber)
	r.Delete("/api/board/{project}/reminder", boardHandler.RemindSubscriber)
	r.Get("/api/board/{project}/reminder", boardHandler.GetSubscriberReminder) // the instruction in force, for a person only and never through the Hub (#6329)
	r.Post("/api/board/{project}/tasks/{taskID}/publish", boardHandler.PublishTask)
	r.Get("/api/board/{project}/tasks/{taskID}/cost", boardHandler.TaskLiveCost)
	r.Get("/api/board/{project}/tasks/{taskID}/changes.diff", boardHandler.TaskChangesDiff)
}

func (s *Server) registerOneShotTasks(r *chi.Mux) {
	// One-shot tasks
	tasksHandler := routes.NewTasksHandler(s.db, s.cfg)
	s.tasksHandler = tasksHandler
	r.With(routes.RefuseSignInLink).Post("/api/tasks/run", tasksHandler.SubmitTask)
	r.Get("/api/tasks/runs", tasksHandler.ListTasks)
	r.Get("/api/tasks/active", tasksHandler.ListActiveRuns)
	r.Get("/api/tasks/runs/{runID}", tasksHandler.GetTaskStatus)
	r.Post("/api/tasks/runs/{runID}/kill", tasksHandler.KillTask)

	// Proxy interception, CONNECT, proxy dashboards, and provider-key loading
	// are retired. Keep the historical proxy store read-only for cost reports.
	historicalProxyStore := proxy.NewStore(s.db.DB)
	tasksHandler.SetProxyStore(historicalProxyStore)
}

// spendHandler is the Analytics read, sharing the sessions handler's transcript reader (a Pi agent's tool calls are counted from its session file, #11105).
func spendHandler(s *Server) *routes.SpendHandler {
	h := routes.NewSpendHandler(s.db, s.boardStore)
	if s.sessHandler != nil {
		h.SetSessionReader(s.sessHandler.SessionReader())
	}
	return h
}

// mergesHandler is the Merges view's read; one per server so its git answers are cached across requests.
func mergesHandler(s *Server) *routes.MergesHandler {
	s.mergesOnce.Do(func() { s.merges = routes.NewMergesHandler(s.boardStore, store.NewSessionStore(s.db)) })
	return s.merges
}
