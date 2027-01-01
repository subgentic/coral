package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/devicekey"
	"io"
	"log/slog"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cliauth"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Cross-team messaging lets a board's Orchestrator (or the Operator) message
// another board's Orchestrators on the same server. It is off by default and
// needs both boards to enable it. A received message is a request from
// another team, never an instruction that overrides the operator or the
// receiving team's rules (agent_docs say so).

const (
	crossTeamBurst      = 3               // messages a sender can send a target at once
	crossTeamRefill     = 6 * time.Second // then one more every 6s (10 a minute)
	maxCrossTeamContent = 8000
	crossTeamOperatorID = "Operator"
	crossTeamSenderRole = "Orchestrator"

	// A cross-team message relayed by Coral Hub from another Coral (#3489).
	maxRelayedContent  = 32 << 10 // the hub's whole relay body is capped at 64 KiB
	maxRelayHops       = 3        // replies to replies: a cap on two Orchestrators looping
	maxCrossTeamServer = 20       // source servers one board may allow
)

// relayIDRe is a Coral Hub server id (as enrollment accepts it) or a relay message id.
var relayIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// relaySource returns the X-Coral-Hub-Server value of a request: present is true when
// the header is there at all; a repeated header gives "" (malformed).
func relaySource(r *http.Request) (server string, present bool) {
	vals := r.Header.Values(tunnel.HubServerHeader)
	if len(vals) == 0 {
		return "", false
	}
	if len(vals) != 1 {
		return "", true
	}
	return strings.TrimSpace(vals[0]), true
}

// isAuthenticRelay reports whether r is a cross-team message Coral Hub relayed from
// another Coral: POST .../external-messages with X-Coral-Hub-Server, stamped by this
// process's connector. The browser identity guard leaves it to PostExternalMessage, which
// checks the source server against the board's allowlist instead.
func isAuthenticRelay(r *http.Request) bool {
	if r.Method != http.MethodPost || !(strings.HasSuffix(r.URL.Path, "/external-messages") || strings.HasSuffix(r.URL.Path, "/external-artifacts")) {
		return false
	}
	_, present := relaySource(r)
	return present && cloud.TunneledAuthentic(r)
}

// crossTeamLimiter rate-limits per (sender board, sender, target board), so
// two Orchestrators cannot drive each other into a reply loop. It is GCRA: a
// burst of crossTeamBurst, then one message per crossTeamRefill, tracked as a
// "theoretical arrival time" per key in integer durations (no float drift).
type crossTeamLimiter struct {
	mu   sync.Mutex
	tats map[string]time.Time
	now  func() time.Time // tests inject a clock
	// burst and refill override crossTeamBurst and crossTeamRefill when set (the coarse relay limiters, #5514).
	burst  int
	refill time.Duration
}

// allow admits one message for key, or returns how long until one would be.
func (l *crossTeamLimiter) allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if l.now != nil {
		now = l.now()
	}
	if l.tats == nil {
		l.tats = map[string]time.Time{}
	}
	// A key whose arrival time has passed has a full burst again; drop it so
	// the map only holds senders that are currently limited.
	for k, tat := range l.tats {
		if !tat.After(now) {
			delete(l.tats, k)
		}
	}
	tat := l.tats[key]
	if tat.Before(now) {
		tat = now
	}
	burst, refill := int64(crossTeamBurst), crossTeamRefill
	if l.burst > 0 && l.refill > 0 {
		burst, refill = int64(l.burst), l.refill
	}
	if wait := tat.Sub(now) - time.Duration(burst-1)*refill; wait > 0 {
		return false, wait
	}
	l.tats[key] = tat.Add(refill)
	return true, 0
}

// refund gives back the message allow just admitted for key, when it never went anywhere
// (a relayed send that couldn't reach Coral Hub, #3489).
func (l *crossTeamLimiter) refund(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if tat, ok := l.tats[key]; ok {
		l.tats[key] = tat.Add(-crossTeamRefill)
	}
}

// GetBoardSettings returns a board's settings.
// GET /api/board/{project}/settings
func (h *BoardHandler) GetBoardSettings(w http.ResponseWriter, r *http.Request) {
	settings, err := h.bs.GetBoardSettings(r.Context(), urlParam(r, "project"))
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if cloud.Tunneled(r) {
		w.Header().Set("Cache-Control", "no-store") // the owner's reply holds the health setup (#5307)
	}
	if cloud.Tunneled(r) && !hubOwnerRequest(r).Owner {
		// The health check's configuration (its recipient, its default reviewers) is the
		// local dashboard's: Coral Hub's view of the settings leaves it out (Security's #4176
		// rule 17, on step 2), except for this computer's owner (#5307), who sets it through the hub.
		raw, err := json.Marshal(settings)
		var fields map[string]json.RawMessage
		if err != nil || json.Unmarshal(raw, &fields) != nil {
			errInternalServer(w, "settings")
			return
		}
		delete(fields, "health")
		writeJSON(w, http.StatusOK, fields)
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

// boardSettingsHubMax is the largest body a board settings save accepts through Coral Hub (a health setup is well under 2 KB).
const boardSettingsHubMax = 16 << 10

// UpdateBoardSettings changes a board's settings. Only the Operator (the
// dashboard's reserved identity, the same trust model as task planning) may
// change them, so an agent cannot open its own board to other teams.
// PUT /api/board/{project}/settings {"subscriber_id": "Operator", "cross_team_messaging": true}
func (h *BoardHandler) UpdateBoardSettings(w http.ResponseWriter, r *http.Request) {
	if h.bs.StaysDeleted(r.Context(), urlParam(r, "project")) { // a save from a page left open elsewhere must not start a deleted board again (#12995)
		writeError(w, http.StatusNotFound, "board_deleted", "this board was deleted")
		return
	}
	var body struct {
		SubscriberID string `json:"subscriber_id"`
		board.BoardSettingsUpdate
		// HealthRaw takes the "health" key before the embedded update's own field can (the shallower field wins), so the update sees the request's own keys and a health body that names only
		// some settings changes only those.
		HealthRaw json.RawMessage `json:"health"`
		// Launch says the save is the team launch's own: the dialog's choices applied once the board exists (team_launch_settings.js). That is how the team starts, not a change to tell its Orchestrator about (#13221).
		Launch bool `json:"launch"`
	}
	if cloud.Tunneled(r) {
		// Through Coral Hub this is the owner's alone, decided before the body is read (#5307), and the body is strict: one JSON object of at
		// most boardSettingsHubMax bytes whose every key (the health setup's included) is known.
		if refuseNonOwner(w, r) { // the table's owner route (PUT /api/board/{project}/settings)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, boardSettingsHubMax))
		if err != nil {
			var tooBig *http.MaxBytesError
			if errors.As(err, &tooBig) {
				writeError(w, http.StatusRequestEntityTooLarge, "too_large", "the body is larger than the 16 KB a board settings save accepts through Coral Hub")
				return
			}
			errBadRequest(w, "the body is unreadable")
			return
		}
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&body); err != nil {
			errBadRequest(w, "invalid JSON: only subscriber_id and the known settings are accepted")
			return
		}
		if _, err := dec.Token(); err != io.EOF {
			errBadRequest(w, "invalid JSON: one object only")
			return
		}
	} else if !readJSON(w, r, &body) {
		return
	}
	// An edit of who may message this board (the list, or the old switch that is now a view of it) that is refused for ANY reason is counted: one audit row an hour per board, ids and a
	// count, never text (#5508, coral-hub's SPEC-2). A refusal by the Operator gate, by the hub, by validation or by the edit limit all count.
	touchesList := body.CrossTeamAllowed != nil || body.CrossTeamMessaging != nil
	listEditRefused := touchesList
	defer func() {
		if listEditRefused {
			h.noteEditRefused(r.Context(), urlParam(r, "project"))
		}
	}()
	// The Operator only, decided here and not only by the guard in front of the route: these
	// settings decide what Coral types into every agent (Security's #4176 rule 16). A claimed
	// name is not enough; an agent's token, or its command line without the Operator's
	// signature, is refused whatever subscriber_id it gives.
	// By the actor alone under enforce (#4255): the Operator the identity layer verified (a claim of
	// the Operator's name, when given, must be it); in log mode the claim-and-caller test above stands,
	// and where the two differ it is counted.
	legacy := body.SubscriberID == crossTeamOperatorID && !agentCaller(r) && !(isAgentTool(r) && !cliauth.Verified(r))
	byActor := callerActor(r).Kind == ActorOperator && (strings.TrimSpace(body.SubscriberID) == "" || board.IsOperatorName(body.SubscriberID))
	allowed := legacy
	if identityActorEnforced() {
		allowed = byActor
	} else if legacy != byActor {
		noteEnforceDiffers("board-settings", r)
	}
	if !allowed {
		// The Orchestrator of the team that started this one may change it too (task #30721), and never to more than its own team has: a launched team does not get a setting its launcher lacks.
		if r2, parent, ok := launchedBy(r, h.bs, h.liveSession, urlParam(r, "project")); ok {
			p, perr := h.bs.GetBoardSettings(r.Context(), parent)
			c, cerr := h.bs.GetBoardSettings(r.Context(), urlParam(r, "project"))
			if perr != nil || cerr != nil {
				errInternalServer(w, "could not read the settings")
				return
			}
			why := launcherSettingsRaise(p, c, body.BoardSettingsUpdate)
			if hp := bytes.TrimSpace(body.HealthRaw); why == "" && len(hp) > 0 && !bytes.Equal(hp, []byte("null")) {
				why = launcherRaise("health", "the health setup is the Operator's alone")
			}
			if why != "" {
				orchRefusal(w, http.StatusForbidden, "beyond_launcher", why)
				return
			}
			r, allowed = r2, true
		}
	}
	if !allowed {
		errForbidden(w, "only the Operator can change board settings")
		return
	}
	viaHub := cloud.Tunneled(r)
	touchesCrossTeam := body.CrossTeamMessaging != nil || body.CrossTeamServers != nil || body.CrossTeamArtifacts != nil || body.CrossTeamAllowed != nil || body.RequireGoal != nil || body.GoalRequests != nil || body.AuthRequestNotify != nil // whether a board requires a goal is the owner's through Coral Hub too (the operator, 2026-10-24, #7329)
	var hubID callerIdentity
	if viaHub {
		if touchesCrossTeam {
			// Coral Hub is the authority for cross-team settings (the operator's decision of 2026-10-24, #7329, reversing #3377 and #4379): the owner of this computer (on a team's machine, the owner or an admin of
			// the organisation: hubOwnerRequest) may set them through the settings route, as through the four switch routes, under the same local lock, the same rate limit, a record naming the hub user and a
			// notice on the board. The table's owner route has refused everyone else already; it is checked again here because these settings decide what Coral types into every agent.
			hubID = hubOwnerRequest(r)
			// A server collaborator changes the board's other settings (health, roles_only, goals_need_approval, tasks_need_approval, max_open_goals, goals_remind_min; task #28860) and, since
			// "server_collab_governance/1" (task #29428), its two goal rules: require_goal and goal_requests, under the same local lock, the same rate limit and a record, an Activity row and a notice
			// that name them as collab:<id>. A body that names any cross_team_* setting is refused whole: the links between teams and accounts are the owner's own.
			touchesLinks := body.CrossTeamMessaging != nil || body.CrossTeamServers != nil || body.CrossTeamArtifacts != nil || body.CrossTeamAllowed != nil
			collabRules := hubID.Owner && hubID.Collab && hubID.HubUserID != "" && !touchesLinks
			if !hubID.IsActualOwner() && !collabRules {
				writeError(w, http.StatusForbidden, "owner_only", "only the owner of this computer can change cross-team settings through Coral Hub")
				return
			}
			if !h.hubMayChange(r.Context()) {
				writeError(w, http.StatusForbidden, "hub_changes_off", textHubChangesOff)
				return
			}
			if ok, wait := h.allowHubSwitch(urlParam(r, "project")); !ok {
				httputil.WriteActionLimit(w, wait, "hub_switch_rate_limited", textHubSwitchRateLimited)
				return
			}
		}
	}
	if body.CrossTeamServers != nil {
		var clean []string
		seen := map[string]bool{}
		for _, id := range *body.CrossTeamServers {
			id = strings.ToLower(strings.TrimSpace(id))
			if !relayIDRe.MatchString(id) {
				errBadRequest(w, fmt.Sprintf("cross_team_servers: %q is not a Coral Hub server id", id))
				return
			}
			if !seen[id] {
				seen[id] = true
				clean = append(clean, id)
			}
		}
		if len(clean) > maxCrossTeamServer {
			errBadRequest(w, fmt.Sprintf("cross_team_servers: at most %d servers", maxCrossTeamServer))
			return
		}
		body.CrossTeamServers = &clean
	}
	if p := bytes.TrimSpace(body.HealthRaw); len(p) > 0 && !bytes.Equal(p, []byte("null")) {
		merged, ok := h.checkHealthPatch(w, r, urlParam(r, "project"), p, viaHub)
		if !ok {
			return
		}
		body.HealthPatch = p
		body.Health = &merged
	}
	if body.AuthRequestNotify != nil && viaHub && !hubID.IsActualOwner() { // what Coral types into a worker's terminal is the owner of this computer's to switch, not a collaborator's (task #30181)
		writeError(w, http.StatusForbidden, "owner_only", "only the owner of this computer can change what Coral types into an agent")
		return
	}
	if body.GoalsRemindMin != nil && (*body.GoalsRemindMin < 0 || *body.GoalsRemindMin > board.MaxGoalsRemindMin) {
		errBadRequest(w, fmt.Sprintf("goals_remind_min is 0 (only on goal changes) to %d", board.MaxGoalsRemindMin))
		return
	}
	project := urlParam(r, "project")
	var before board.BoardSettings
	if body.CrossTeamAllowed != nil {
		// The WHOLE list, checked as a whole (#5508): the owner's edit limit first, then each entry's shape, the cap, duplicates and the board's own id; one transaction applies it.
		if !h.allowEditSlot(callerActor(r)) {
			httputil.WriteActionLimit(w, 0, "edit_rate_limited", "too many edits of who may message this board in the last hour; try again later") // marked X-Coral-Limit: action like every per-action limit (limit census)
			return
		}
		self, _ := h.senderIDOf(r.Context(), project)
		clean, row, field, msg := board.AllowedProblem(*body.CrossTeamAllowed, self)
		if field != "" {
			writeErrorWith(w, http.StatusBadRequest, fmt.Sprintf("cross_team_allowed entry %d, %s: %s", row+1, field, msg), map[string]any{"code": "bad_allowlist", "row": row, "field": field, "message": msg})
			return
		}
		body.CrossTeamAllowed = &clean
		before, _ = h.bs.GetBoardSettings(r.Context(), project)
	}
	var beforeRequire board.BoardSettings
	if body.RequireGoal != nil || body.GoalRequests != nil {
		beforeRequire, _ = h.bs.GetBoardSettings(r.Context(), project)
	}
	var beforeSwitches board.BoardSettings
	touchesSwitch := body.CrossTeamMessaging != nil || body.CrossTeamArtifacts != nil
	if touchesSwitch {
		beforeSwitches, _ = h.bs.GetBoardSettings(r.Context(), project)
	}
	var beforeHub board.BoardSettings
	hubRecorded := viaHub && touchesCrossTeam
	if hubRecorded {
		beforeHub, _ = h.bs.GetBoardSettings(r.Context(), project)
	}
	priorSettings, _ := h.bs.GetBoardSettings(r.Context(), project) // what the Orchestrator is told changed (#13173)
	settings, err := h.bs.UpdateBoardSettings(r.Context(), project, body.BoardSettingsUpdate)
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if !(body.Launch && callerActor(r).Kind != ActorToken) { // an agent's token cannot silence the notice for its own change
		noteSettingsChange(h.bs, r, project, priorSettings, settings)
	}
	listEditRefused = false
	if hubRecorded {
		// The change and its record are one or neither: if the record cannot be written the change is undone and the owner is told (the switch routes' rule, Security's #5572 condition 4).
		if !h.recordHubSettings(w, r, project, hubID, beforeHub, settings, body.BoardSettingsUpdate) {
			return
		}
	}
	if body.RequireGoal != nil && *body.RequireGoal != beforeRequire.RequireGoal && !viaHub { // through Coral Hub the record names the hub user (recordHubSettings)
		// Who changed it and when, in the board's settings log like the other owner changes (#7116).
		actor := editLogActor(r)
		if err := h.bs.AppendEditLog(context.WithoutCancel(r.Context()), project, actor, "require_goal", fmt.Sprint(beforeRequire.RequireGoal), fmt.Sprint(*body.RequireGoal)); err != nil {
			slog.Warn("goals: could not log a require_goal change", "board", project, "error", err)
		}
	}
	if body.GoalRequests != nil && *body.GoalRequests != beforeRequire.GoalRequests && !viaHub { // through Coral Hub the record names the hub user (recordHubSettings)
		actor := editLogActor(r)
		if err := h.bs.AppendEditLog(context.WithoutCancel(r.Context()), project, actor, "goal_requests", fmt.Sprint(beforeRequire.GoalRequests), fmt.Sprint(*body.GoalRequests)); err != nil {
			slog.Warn("goals: could not log a goal_requests change", "board", project, "error", err)
		}
	}
	if touchesSwitch && !viaHub {
		// So "last changed by" on the Messaging tab never names a hub user after the owner here changed the switch again (#5572).
		ctx := context.WithoutCancel(r.Context())
		if body.CrossTeamMessaging != nil && *body.CrossTeamMessaging != beforeSwitches.CrossTeamMessaging {
			_ = h.bs.NoteSwitchChangeLocal(ctx, project, board.SwitchMessaging, beforeSwitches.CrossTeamMessaging, *body.CrossTeamMessaging)
		}
		if body.CrossTeamArtifacts != nil && *body.CrossTeamArtifacts != beforeSwitches.CrossTeamArtifacts {
			_ = h.bs.NoteSwitchChangeLocal(ctx, project, board.SwitchFiles, beforeSwitches.CrossTeamArtifacts, *body.CrossTeamArtifacts)
		}
	}
	if body.CrossTeamAllowed != nil && !viaHub { // through Coral Hub the record names the hub user (recordHubSettings)
		// Every successful edit is audited by id: who (the verified Operator identity), when, and the list before and after (ids only).
		actor := editLogActor(r)
		if err := h.bs.AppendEditLog(context.WithoutCancel(r.Context()), project, actor, "cross_team_allowed", allowedForLog(before.CrossTeamAllowed), allowedForLog(settings.CrossTeamAllowed)); err != nil {
			slog.Warn("cross-team: could not log a list edit", "board", project, "error", err)
		}
	}
	h.bs.NoteArtifactsChanged(project)
	writeJSON(w, http.StatusOK, settings)
}

// PostExternalMessage sends a cross-team message to the {project} board.
// The sender is subscriber_id on from_board; its role and display name come
// from that subscription, never from the request. It is delivered to the
// target board's Orchestrators (or the one named by "to") with an @mention,
// and mirrored on the sender's board.
// POST /api/board/{project}/external-messages
// {"from_board": "...", "subscriber_id": "...", "session_name": "...", "content": "...", "to": "..."}
func (h *BoardHandler) PostExternalMessage(w http.ResponseWriter, r *http.Request) {
	if src, present := relaySource(r); present {
		h.postRelayedExternalMessage(w, r, src)
		return
	}
	target := urlParam(r, "project")
	var body externalMessage
	if !readJSON(w, r, &body) {
		return
	}
	body.Content = strings.TrimSpace(unescapeLineBreaks(body.Content))
	body.FromBoard = strings.TrimSpace(body.FromBoard)
	if refused := body.refusal(target); refused != nil {
		refused(w)
		return
	}
	ctx := r.Context()
	if refused := body.hubOperatorPrefix(r); refused != nil {
		refused(w)
		return
	}
	role, senderSession, refused := h.crossTeamSenderRole(ctx, &body)
	if refused != nil {
		refused(w)
		return
	}
	recipients, rateTaken, refused := h.crossTeamAdmit(ctx, &body, role, target)
	if refused != nil {
		refused(w)
		return
	}
	if !rateTaken { // the allowlist's door takes the token itself, before it decides (#5508, so a refused send costs what an accepted one does)
		if secs, limited := h.crossTeamWait(body.FromBoard + "\x00" + body.SubscriberID + "\x00" + target); limited {
			// A limit on this sender's posts, not a busy server (#3434).
			httputil.WriteActionLimit(w, secs, "rate_limited", fmt.Sprintf("too many messages to %q; retry in %ds", target, secs))
			return
		}
	}
	attached, refused := h.crossTeamAttachments(ctx, r, &body, target, senderSession, role)
	if refused != nil {
		refused(w)
		return
	}
	if body.ReplyTo > 0 {
		if refused := h.checkLocalReplyTo(ctx, &body, target); refused != nil {
			refused(w)
			return
		}
	}
	// After every refusal: a send that is refused charges no upload window and grants nothing. The links are read from the text as written, with --attach's own lines on it.
	linked, linkTried := h.linkLocalArtifacts(ctx, r, &body, target, senderSession, role, attached)
	inbound, outbound, err := h.bs.PostCrossTeamMessage(ctx, board.CrossTeamPost{
		ChiefBoard: h.chiefBoardNow(ctx),
		Origin: board.MessageOrigin{
			ServerID: store.LocalServerID, Board: body.FromBoard, Sender: body.SubscriberID, SenderRole: role,
			TargetServerID: store.LocalServerID, TargetBoard: target,
			FromCrossTeamID: func() string { id, _ := h.senderIDOf(ctx, body.FromBoard); return id }(),
		},
		Mentions: recipients,
		Content:  body.Content,
	})
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	notices := h.resolveMessageWaitsForMessage(target, inbound) // before the notifier is asked: the wait-resolved notice stands for the unread nudge (#28774)
	if h.notifyFn != nil {
		// Both boards got a message: the target the inbound one, the sender's the outbound copy.
		h.notifyFn(target)
		h.notifyFn(body.FromBoard)
	}
	h.goBG(notices)
	if body.ReplyTo > 0 && outbound != nil { // the sender's copy says which message it answers (and a question it answers counts as answered)
		_ = h.bs.RecordReply(ctx, body.FromBoard, outbound.ID, body.ReplyTo)
	}
	resp := map[string]any{"message": inbound, "mirror": outbound, "delivered_to": recipients}
	if all := append(attached, linked...); len(all) > 0 {
		ids := h.recordCrossTeamArtifacts(all, body.FromBoard, target, body.SubscriberID, outbound.ID, inbound.ID)
		resp["attached"] = ids
		if len(linked) > 0 {
			resp["auto_attached"] = ids[len(attached):]
		}
	}
	if linkTried { // the links the text names that the target was not given (task #30209): named as a relayed send names them (#5499)
		if links := unattachedArtifactLinks(body.Content, &attachPrepared{atts: append(attached, linked...)}); len(links) > 0 {
			resp["warnings"] = []string{"unattached_artifact_links"}
			resp["unattached_links"] = links
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// externalMessage is a PostExternalMessage request.
type externalMessage struct {
	FromBoard    string `json:"from_board"`
	SubscriberID string `json:"subscriber_id"`
	// SessionName is the caller's own session (coral-board sends
	// CORAL_SESSION_NAME). It must match the sender's subscription: a
	// speed bump against sending as another agent, not authentication;
	// local identity is trusted at the OS-user level.
	SessionName string `json:"session_name"`
	Content     string `json:"content"`
	To          string `json:"to"`
	// Attach are coral://artifacts links sent with the message (#4379): see resolveAttachments.
	Attach []string `json:"attach"`
	// ReplyTo is the id, on the SENDER's board, of the message from the target board this one answers (#9054). It must be a message that board sent there.
	ReplyTo int64 `json:"reply_to"`
}

// refusal refuses a message with no text, text over the limit, no sender, or sent to its own board.
func (m *externalMessage) refusal(target string) answer {
	switch {
	case m.Content == "":
		return func(w http.ResponseWriter) { errBadRequest(w, "content required") }
	case len(m.Content) > maxCrossTeamContent:
		return func(w http.ResponseWriter) {
			errBadRequest(w, fmt.Sprintf("content must be at most %d bytes", maxCrossTeamContent))
		}
	case m.FromBoard == "" || m.SubscriberID == "":
		return func(w http.ResponseWriter) { errBadRequest(w, "from_board and subscriber_id are required") }
	case m.FromBoard == target:
		return func(w http.ResponseWriter) { errBadRequest(w, "use a normal board post to message your own board") }
	case !strings.EqualFold(m.SubscriberID, crossTeamOperatorID) && startsWithOperator(m.Content) && operatorFormatProblem(m.Content) != "": // a message to the target team's Operator is laid out as one to a local Operator is (#12517)
		return func(w http.ResponseWriter) { refuseOperatorFormat(w, m.SubscriberID, m.Content, true) }
	}
	return nil
}

// hubOperatorPrefix: the Operator through Coral Hub (#3404) is admitted by TunnelIdentityGuard with the Coral Hub
// user, and the text says so, so the receiving Orchestrator can tell it from the local Operator. Without that user
// it is refused.
func (m *externalMessage) hubOperatorPrefix(r *http.Request) answer {
	if m.SubscriberID != crossTeamOperatorID || !cloud.Tunneled(r) {
		return nil
	}
	hubUser := hubOperatorUser(r)
	if hubUser == "" {
		return func(w http.ResponseWriter) {
			writeError(w, http.StatusForbidden, "operator_identity_required", "Through Coral Hub you can't act as the Operator here")
		}
	}
	m.Content = HubOperatorPrefix(hubUser) + m.Content
	return nil
}

// crossTeamSenderRole is the sender's role and session on its board: only its active Orchestrators and the Operator
// may send, from the sender's own session.
func (h *BoardHandler) crossTeamSenderRole(ctx context.Context, m *externalMessage) (string, string, answer) {
	role, senderSession, refusal, err := h.checkCrossTeamSender(ctx, m.FromBoard, m.SubscriberID, m.SessionName)
	switch {
	case err != nil:
		return "", "", func(w http.ResponseWriter) { errInternalServer(w, err.Error()) }
	case refusal == senderNoBoard:
		return "", "", func(w http.ResponseWriter) { errNotFound(w, fmt.Sprintf("board %q not found", m.FromBoard)) }
	case refusal == senderNotOrchestrator:
		return "", "", func(w http.ResponseWriter) {
			errForbidden(w, fmt.Sprintf("only an active Orchestrator of %q or the Operator can send cross-team messages", m.FromBoard))
		}
	case refusal == senderSessionMismatch:
		return "", "", func(w http.ResponseWriter) {
			errForbidden(w, fmt.Sprintf("session_name does not match %q's subscription on %q; send from that agent's own session", m.SubscriberID, m.FromBoard))
		}
	}
	return role, senderSession, nil
}

// crossTeamRecipients is who receives the message on the target board: its active Orchestrators, or the one named
// by to. The target must exist (an unknown one is a typo, not a disabled board), and both boards must have opted in.
// launched says the two teams are linked by a team launch (#27312): a team whose messaging switch was never set then counts as opted in for this pair. Only the message door passes it; goal requests do not.
func (h *BoardHandler) crossTeamRecipients(ctx context.Context, from, target, to string, launched bool) ([]string, answer) {
	if ok, err := h.bs.BoardExists(ctx, target); err != nil {
		return nil, func(w http.ResponseWriter) { errInternalServer(w, err.Error()) }
	} else if !ok {
		return nil, func(w http.ResponseWriter) { errNotFound(w, fmt.Sprintf("board %q not found", target)) }
	}
	var disabled, unset []string
	for _, b := range []string{from, target} {
		settings, err := h.bs.GetBoardSettings(ctx, b)
		if err != nil {
			return nil, func(w http.ResponseWriter) { errInternalServer(w, err.Error()) }
		}
		if !settings.ExplicitMessagingOn() && !(launched && !settings.MessagingStored) { // an explicit opt-in: no default opens two teams of one computer to each other (#5916)
			if settings.CrossTeamMessaging && !settings.MessagingStored {
				unset = append(unset, strconv.Quote(b)) // on only by default: the page says so, and so does the refusal (#11708)
			} else {
				disabled = append(disabled, strconv.Quote(b))
			}
		}
	}
	if len(disabled) > 0 || len(unset) > 0 {
		return nil, func(w http.ResponseWriter) {
			errForbidden(w, joinRefusals(textCrossTeamNotSet, unset, textCrossTeamOff, disabled))
		}
	}
	recipients, err := h.bs.TargetOrchestrators(ctx, target, strings.TrimSpace(to))
	if err != nil {
		if errors.Is(err, board.ErrNoTargetOrchestrator) {
			return nil, func(w http.ResponseWriter) {
				errConflict(w, fmt.Sprintf("board %q has no active Orchestrator to receive the message", target))
			}
		}
		return nil, func(w http.ResponseWriter) { errNotFound(w, err.Error()) }
	}
	return recipients, nil
}

// crossTeamAttachments (#4379): both boards must accept artifacts, and every one is checked and read through before
// anything is posted; their links are appended to the message.
func (h *BoardHandler) crossTeamAttachments(ctx context.Context, r *http.Request, m *externalMessage, target, senderSession, role string) ([]attachedArtifact, answer) {
	if len(m.Attach) == 0 {
		return nil, nil
	}
	if refused := h.localFilesGate(ctx, m.FromBoard, target, role); refused != nil {
		return nil, refused
	}
	sender := h.attachSenderFor(ctx, r, m.FromBoard, m.SubscriberID, senderSession)
	attached, refused := h.resolveAttachments(m.Attach, sender)
	if refused != nil {
		return nil, refused.write
	}
	m.Content += attachmentLines(attached)
	return attached, nil
}

// localFilesGate is whether a file may go from board from to board target on this computer, for --attach and for a link in the text alike (task #30209): both boards' files switches SET on
// (#11708), and, with the list in force or between a launched pair, a link that shares files with this sender (#9893, #27312). nil when it may; else the refusal.
func (h *BoardHandler) localFilesGate(ctx context.Context, from, target, role string) answer {
	var off, unset []string
	for _, b := range []string{from, target} {
		settings, err := h.bs.GetBoardSettings(ctx, b)
		if err != nil {
			return func(w http.ResponseWriter) { errInternalServer(w, err.Error()) }
		}
		if !settings.ExplicitFilesOn() {
			if settings.CrossTeamArtifacts && !settings.ArtifactsStored {
				unset = append(unset, strconv.Quote(b)) // on only by default: the page says so, and so does the refusal (#11708)
			} else {
				off = append(off, strconv.Quote(b))
			}
		}
	}
	if len(off) > 0 || len(unset) > 0 {
		return func(w http.ResponseWriter) {
			writeError(w, http.StatusForbidden, "artifacts_off", joinRefusals(textFilesNotSet, unset, textFilesOff, off))
		}
	}
	// With the list in force, a link may turn files off for one sender (#9893): the sender is already admitted, so saying so reveals nothing.
	launched := h.bs.LaunchedPair(ctx, from, target) // a launch link opens messages only (#27312): its entries say no files, with the list in force or not
	if (h.allowlistOn(ctx) || launched) && role != crossTeamOperatorID {
		refuseFiles := func(w http.ResponseWriter) {
			writeError(w, http.StatusForbidden, "link_files_off", "the link between these teams does not share files: ask the Operator to turn files on for it (coral-board link <team> <other>, without --no-files)")
		}
		settings, err := h.bs.GetBoardSettings(ctx, target)
		if err != nil {
			return refuseFiles // fails closed: what cannot be read does not grant files
		}
		if senderID, ok := h.senderIDOf(ctx, from); !ok || !settings.AllowsFilesFrom(board.LocalServer, senderID) {
			return refuseFiles
		}
	}
	return nil
}

// linkLocalArtifacts are the files a local send's text names by link (task #30209), after the ones --attach named: each becomes a received row on the target board and a shared row on the
// sender's, exactly as --attach makes them, so the target's agents read, list and cite that one file and nothing else of the sender's. Nothing here is a new permission: the gate is --attach's
// own (localFilesGate), and so is each file's check (for an agent, its team's own upload made while on the board; the stored object, read through and hashed; 8 MiB; the hourly upload window),
// within the limits of one send (4 files and 16 MiB, the --attach ones counted). A link that fails any of it is not granted and the message is sent all the same. tried is false when the gate
// is closed: then nothing was looked up and the reply says nothing of links, as before.
func (h *BoardHandler) linkLocalArtifacts(ctx context.Context, r *http.Request, m *externalMessage, target, senderSession, role string, attached []attachedArtifact) (linked []attachedArtifact, tried bool) {
	ids := linkedArtifactIDs(m.Content)
	if len(ids) == 0 || h.localFilesGate(ctx, m.FromBoard, target, role) != nil {
		return nil, false
	}
	if len(ids) > maxLinkedConsidered { // a text of thousands of links must not cost a store lookup for each (#5504 review)
		ids = ids[:maxLinkedConsidered]
	}
	have := map[string]bool{}
	count := len(attached)
	var total int64
	for _, a := range attached {
		have[a.ID] = true
		total += a.Size
	}
	sender := h.attachSenderFor(ctx, r, m.FromBoard, m.SubscriberID, senderSession)
	for _, id := range ids {
		if have[id] {
			continue
		}
		if count >= maxCrossTeamAttachments {
			break
		}
		meta, ok := h.objectMeta(id)
		if !ok || meta.Size < 1 || meta.Size > maxCrossTeamAttachBytes || total+meta.Size > maxCrossTeamAttachTotal {
			continue
		}
		atts, refused := h.resolveAttachments([]string{"coral://artifacts/" + id}, sender)
		if refused != nil || len(atts) != 1 {
			continue
		}
		// The size that counts is the one read from the file itself (the sidecar's is only a first filter).
		if atts[0].Size > maxCrossTeamAttachBytes || total+atts[0].Size > maxCrossTeamAttachTotal {
			continue
		}
		linked = append(linked, atts[0])
		have[id] = true
		total += atts[0].Size
		count++
	}
	return linked, true
}

// recordCrossTeamArtifacts writes each attached artifact's shared row (on the sender's board, with the mirror) and
// received row (on the target board, with the message), and returns their links.
func (h *BoardHandler) recordCrossTeamArtifacts(attached []attachedArtifact, from, target, by string, outboundID, inboundID int64) []string {
	now := time.Now().UTC().Format(time.RFC3339)
	var ids []string
	var listed []board.MessageAttachment
	for _, a := range attached {
		base := crossTeamArtifactRecord{ID: a.ID, Name: a.Name, MediaType: a.MediaType, Size: a.Size, Server: "local", By: by, At: now}
		shared, received := base, base
		shared.Board, shared.OtherBoard, shared.MessageID = from, target, outboundID
		received.Board, received.OtherBoard, received.MessageID = target, from, inboundID
		if err := h.writeCrossTeamRecord("shared", shared); err != nil {
			slog.Warn("cross-team artifact: could not record the shared row", "board", from, "id", a.ID, "error", err)
		}
		if err := h.writeCrossTeamRecord("received", received); err != nil {
			slog.Warn("cross-team artifact: could not record the received row", "board", target, "id", a.ID, "error", err)
		}
		ids = append(ids, "coral://artifacts/"+a.ID)
		listed = append(listed, board.MessageAttachment{ID: a.ID, Name: a.Name, MediaType: a.MediaType, Size: a.Size})
	}
	h.listAttachmentsOnMessage(target, inboundID, listed) // the message's own envelope lists them (#5506)
	return ids
}

// relayRefuse answers a relayed message with one of the fixed error codes Coral Hub maps
// (#3489): never free text from this server beyond the message.
func relayRefuse(w http.ResponseWriter, status int, code, msg string) {
	writeErrorWith(w, status, code, map[string]any{"ok": false, "message": msg})
}

// postRelayedExternalMessage delivers a cross-team message that Coral Hub relayed from
// another Coral of the same account (#3489). The hub sets X-Coral-Hub-Server from the
// sending Coral's tunnel; it is trusted only on a request this process's connector
// stamped. The sender's own checks (Orchestrator or Operator, its session, its board's
// opt-in) are the sending Coral's; here the target board must have cross-team messaging
// on and list the source server in cross_team_servers (Operator-only). Only the inbound
// copy is stored (the sender keeps the mirror), de-duplicated on (source server,
// relay.message_id), and the reply names no recipients.
// POST /api/board/{project}/external-messages with X-Coral-Hub-Server
// {"from_board", "subscriber_id", "content", "to", "relay": {"message_id", "hops"}}
func (h *BoardHandler) postRelayedExternalMessage(w http.ResponseWriter, r *http.Request, src string) {
	if r.Header.Get(tunnel.HubUserHeader) != "" {
		relayRefuse(w, http.StatusBadRequest, "ambiguous_origin", "a relayed message comes from a server, never a Coral Hub user")
		return
	}
	if !cloud.TunneledAuthentic(r) {
		relayRefuse(w, http.StatusForbidden, "hub_server_untrusted", "X-Coral-Hub-Server is only accepted from Coral Hub")
		return
	}
	src = strings.ToLower(src)
	if !relayIDRe.MatchString(src) {
		relayRefuse(w, http.StatusBadRequest, "bad_request", "malformed source server")
		return
	}
	target := urlParam(r, "project")
	var body struct {
		FromBoard    string `json:"from_board"`
		SubscriberID string `json:"subscriber_id"`
		Content      string `json:"content"`
		To           string `json:"to"`
		// FromCrossTeamID is the sending Coral's claim of its board's cross-team id (#5508): checked for its shape before anything compares it, never echoed.
		FromCrossTeamID string `json:"from_cross_team_id"`
		// FromBoardLabel is the sending team's name as its own Coral shows it (#11506), so the message reads "Orchestrator (Coral Go Team, server ...)" and not the board id. Optional: a hub or a Coral that
		// does not send it leaves the id, as before. Never trusted: it passes board.CleanTeamLabel here whatever the sender did.
		FromBoardLabel string `json:"from_board_label"`
		Relay          *struct {
			MessageID string `json:"message_id"`
			Hops      int    `json:"hops"`
		} `json:"relay"`
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4*maxRelayedContent)) // capped (the hub's own cap is 64 KiB); the body as sent: the computer signature covers these values before any trim below (#21890)
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			relayRefuse(w, http.StatusRequestEntityTooLarge, "too_large", "the relayed body is too large")
			return
		}
		relayRefuse(w, http.StatusBadRequest, "bad_request", "invalid JSON")
		return
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		relayRefuse(w, http.StatusBadRequest, "bad_request", "invalid JSON")
		return
	}
	body.Content = strings.TrimSpace(unescapeLineBreaks(body.Content))
	body.FromBoard = strings.TrimSpace(body.FromBoard)
	body.SubscriberID = strings.TrimSpace(body.SubscriberID)
	switch {
	case body.Relay == nil || !relayIDRe.MatchString(body.Relay.MessageID):
		relayRefuse(w, http.StatusBadRequest, "bad_request", "relay.message_id is required")
		return
	case body.Relay.Hops < 0 || body.Relay.Hops > maxRelayHops:
		relayRefuse(w, http.StatusBadRequest, "too_many_hops", fmt.Sprintf("a relayed reply chain is limited to %d hops", maxRelayHops))
		return
	case body.Content == "" || body.FromBoard == "" || body.SubscriberID == "":
		relayRefuse(w, http.StatusBadRequest, "bad_request", "from_board, subscriber_id and content are required")
		return
	case !plainLabel(body.FromBoard): // shown as the message's origin: bounded plain text, as a received file's from_board already is (#4901)
		relayRefuse(w, http.StatusBadRequest, "bad_request", "from_board must be plain text of at most 200 bytes")
		return
	case len(body.Content) > maxRelayedContent:
		relayRefuse(w, http.StatusRequestEntityTooLarge, "too_large", fmt.Sprintf("content must be at most %d bytes", maxRelayedContent))
		return
	}
	ctx := r.Context()
	// Required signed relays (#21890 slice 6b, the person's switch): what the signature does not cover is not acted on. The sender's own claim of its board's cross-team id and its team label are unsigned, so they are dropped
	// here, before the door and everything after it reads them; the hop count is unsigned too but only bounded (above) and never grants anything. session_name is signed and never used.
	enforce := h.relayEnforcing(ctx)
	if enforce {
		body.FromCrossTeamID, body.FromBoardLabel = "", ""
	}
	// The sender's rate token FIRST and for every path, keyed on the source and what it says it is, before anything about the target is looked up: a 429 that only an existing team could
	// earn would be the probe the uniform refusal removes (Security's condition 9, #5572). A refused send costs a token as an accepted one does.
	if ok, wait := h.relayRateAllow(src, body.FromBoard, body.SubscriberID, target); !ok {
		secs := int(math.Ceil(wait.Seconds()))
		httputil.WriteActionLimitBody(w, secs, map[string]any{"ok": false, "error": "rate_limited", "message": fmt.Sprintf("retry in %ds", secs)})
		return
	}
	// Then ONE door, the same reads in the same order whatever the answer. A relayed sender is never the local Operator, whatever it says its role is, and the sending Coral's board id is a
	// claim checked for its shape before it is compared (#5508).
	sender := doorSender{server: src, crossTeamID: validIDOrEmpty(body.FromCrossTeamID), relayed: true}
	var settings board.BoardSettings
	var recipients []string
	var admitted bool
	mode := doorOld // which door took it, for the shadow count below (the board's server list is read only by the old one)
	if h.allowlistOn(ctx) {
		recipients, settings, admitted, err = h.crossTeamDoor(ctx, target, sender, strings.TrimSpace(body.To))
	} else {
		// The door follows what the connection's hub advertised (#5862): cross_team_links/1 admits by the hub's link snapshot; a hub that advertised it before and no longer does is refused
		// (never sent back to the old door); a hub that never did keeps the board's server list as it always was.
		mode = h.DoorMode(ctx, r)
		switch mode {
		case doorLinks:
			recipients, settings, admitted, err = h.linksDoor(ctx, target, src, hubSourceTeam(r), strings.TrimSpace(body.To), false)
		case doorRefuse:
			recipients, settings, admitted, err = h.linksDoor(ctx, target, src, hubSourceTeam(r), strings.TrimSpace(body.To), true)
		default:
			recipients, settings, admitted, err = h.relayedDoor(ctx, target, src, strings.TrimSpace(body.To))
		}
	}
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	if !admitted {
		if h.allowlistOn(ctx) {
			h.noteDoor(ctx, target, board.LogRefused, sender)
		}
		// One answer for every cause (no such team, not linked, switched off, nobody to tell): the same status, code, text and size (coral-hub's requirement 5).
		writeRelayedRefused(w)
		return
	}
	if !h.allowlistOn(ctx) && mode == doorOld && !sender.listed(settings) {
		// Shadow (#5508): what the list would have refused, counted, not acted on.
		h.noteDoor(ctx, target, board.LogWouldRefuse, sender)
	}
	if err := h.checkRelay(ctx, r, raw, src, target, body.Relay.MessageID, enforce); err != nil { // counted always; refused only when the person turned the switch on
		slog.Warn("[cloud] relayed cross-team message refused: not signed by its computer", "source_server", src, "board", target, "code", devicekey.RelayCode(err))
		writeRelayedRefused(w)
		return
	}
	role := crossTeamSenderRole
	if body.SubscriberID == crossTeamOperatorID {
		role = crossTeamOperatorID
	}
	inbound, duplicate, err := h.bs.PostRelayedCrossTeamMessage(ctx, board.CrossTeamPost{
		Origin: board.MessageOrigin{
			ServerID: src, Board: body.FromBoard, Sender: body.SubscriberID, SenderRole: role,
			TargetServerID: store.LocalServerID, TargetBoard: target, BoardLabel: relayedTeamLabel(body.FromBoardLabel, body.FromBoard),
			RelayMessageID: body.Relay.MessageID, Hops: body.Relay.Hops, FromCrossTeamID: validIDOrEmpty(body.FromCrossTeamID),
		},
		Mentions: recipients,
		Content:  body.Content,
	})
	if err != nil {
		errInternalServer(w, err.Error())
		return
	}
	// Ids, sizes and the outcome only: never the content (as Coral Hub's audit).
	slog.Info("[cloud] relayed cross-team message", "source_server", src, "board", target, "bytes", len(body.Content), "duplicate", duplicate)
	// The files this message names (pushed before it, with its message id) are listed now, if the board
	// still takes files (#4440).
	if settings.CrossTeamArtifacts {
		if on, err := h.receivingOn(ctx, r, target, src, validIDOrEmpty(body.FromCrossTeamID), true); err == nil && on {
			h.promotePending(target, src, body.Relay.MessageID, inbound.ID)
		}
	}
	if duplicate {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "duplicate": true, "target_message_id": inbound.ID})
		return
	}
	notices := h.resolveMessageWaitsForMessage(target, inbound) // before the notifier is asked (#28774)
	if h.notifyFn != nil {
		h.notifyFn(target)
	}
	h.goBG(notices)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "target_message_id": inbound.ID})
}

// recordHubSettings records a cross-team settings change Coral Hub's owner made (#7329): the switches that moved and the edits of the list and the servers, the hub user named, in one transaction; then one
// notice on the board for each, in fixed words. When the record cannot be written the change is undone, the owner is told, and false is returned. It answers nothing on success.
func (h *BoardHandler) recordHubSettings(w http.ResponseWriter, r *http.Request, project string, id callerIdentity, before, after board.BoardSettings, u board.BoardSettingsUpdate) bool {
	var switches []board.SwitchChange
	var edits []board.HubSettingsEdit
	if u.CrossTeamMessaging != nil && before.CrossTeamMessaging != *u.CrossTeamMessaging {
		switches = append(switches, board.SwitchChange{Key: board.SwitchMessaging, Old: before.CrossTeamMessaging, New: *u.CrossTeamMessaging})
	}
	if u.CrossTeamArtifacts != nil && before.CrossTeamArtifacts != *u.CrossTeamArtifacts {
		switches = append(switches, board.SwitchChange{Key: board.SwitchFiles, Old: before.CrossTeamArtifacts, New: *u.CrossTeamArtifacts})
	}
	if u.RequireGoal != nil && before.RequireGoal != *u.RequireGoal {
		edits = append(edits, board.HubSettingsEdit{Field: "require_goal", Old: fmt.Sprint(before.RequireGoal), New: fmt.Sprint(*u.RequireGoal)})
	}
	if u.GoalRequests != nil && before.GoalRequests != *u.GoalRequests {
		edits = append(edits, board.HubSettingsEdit{Field: "goal_requests", Old: fmt.Sprint(before.GoalRequests), New: fmt.Sprint(*u.GoalRequests)})
	}
	if u.CrossTeamAllowed != nil && allowedForLog(before.CrossTeamAllowed) != allowedForLog(after.CrossTeamAllowed) {
		edits = append(edits, board.HubSettingsEdit{Field: "cross_team_allowed", Old: allowedForLog(before.CrossTeamAllowed), New: allowedForLog(after.CrossTeamAllowed)})
	}
	if u.CrossTeamServers != nil && strings.Join(before.CrossTeamServers, ",") != strings.Join(after.CrossTeamServers, ",") {
		edits = append(edits, board.HubSettingsEdit{Field: "cross_team_servers", Old: strings.Join(before.CrossTeamServers, ","), New: strings.Join(after.CrossTeamServers, ",")})
	}
	ctx := context.WithoutCancel(r.Context())
	who, whoID := id.Pseudo, id.HubUserID
	if id.Collab { // a server collaborator's change (require_goal, goal_requests: task #29428) is recorded as theirs, by their own id, in the Operator-actions row and in the board's settings log
		whoID = "collab:" + id.HubUserID
		who = whoID
		for i := range edits {
			edits[i].Actor = whoID
		}
	}
	if err := h.bs.RecordHubSettingsChange(ctx, project, id.Pseudo, whoID, r.Method, r.URL.Path, hubOperatorUser(r) == "", switches, edits); err != nil {
		slog.Warn("[cloud] Coral Hub's change of cross-team settings was not recorded and is undone", "board", project, "error", err)
		undo := board.BoardSettingsUpdate{}
		if u.CrossTeamMessaging != nil {
			undo.CrossTeamMessaging = &before.CrossTeamMessaging
		}
		if u.CrossTeamServers != nil {
			undo.CrossTeamServers = &before.CrossTeamServers
		}
		if u.CrossTeamArtifacts != nil {
			undo.CrossTeamArtifacts = &before.CrossTeamArtifacts
		}
		if u.CrossTeamAllowed != nil {
			undo.CrossTeamAllowed = &before.CrossTeamAllowed
		}
		if u.RequireGoal != nil {
			undo.RequireGoal = &before.RequireGoal
		}
		if u.GoalRequests != nil {
			undo.GoalRequests = &before.GoalRequests
		}
		if u.Health != nil || u.HealthPatch != nil { // the health setup sent in the same body was applied with the rest: it is undone with it (QA's #7329 finding)
			undo.Health = &before.Health
		}
		if undone, uerr := h.bs.UpdateBoardSettings(ctx, project, undo); uerr != nil {
			slog.Error("[cloud] could not undo a Coral Hub settings change that was not recorded", "board", project, "error", uerr)
		} else {
			noteSettingsChange(h.bs, r, project, after, undone) // the change was told when it was made: the undo cancels it in the same window, or is told as its own change after it
		}
		writeError(w, http.StatusInternalServerError, "record_failed", textHubSwitchNotRecorded)
		return false
	}
	notices := []string{}
	for _, c := range switches {
		notices = append(notices, textHubSwitchNotice(id.Pseudo, c.Key == board.SwitchFiles, c.New, true))
	}
	for _, e := range edits {
		what := "the servers it accepts messages from"
		switch e.Field {
		case "cross_team_allowed":
			what = "who may message it (the allow-list)"
		case "require_goal":
			what = "whether it requires a goal for every task"
		case "goal_requests":
			what = "whether other teams may ask it to create a task for a goal"
		}
		if id.Collab {
			notices = append(notices, textCollabSettingsNotice(id.HubUserID, what))
			continue
		}
		notices = append(notices, textHubSettingsNotice(id.Pseudo, what))
	}
	if id.Collab && len(edits) > 0 { // and a row of the Operator's Activity under their own id, as their other writes have (task #28999); nothing for the owner
		noteCollabAction("team_rules", project, project, "Team rules", "", r)
	}
	for _, n := range notices {
		if _, err := h.bs.PostHubNotice(ctx, project, n); err != nil {
			slog.Warn("[cloud] could not post the notice of a Coral Hub settings change", "board", project, "error", err)
		}
	}
	if len(notices) > 0 && h.notifyFn != nil {
		h.notifyFn(project)
	}
	slog.Info("[cloud] cross-team settings or goal rules were changed through Coral Hub", "board", project, "switches", len(switches), "edits", len(edits), "by", who)
	return true
}

// checkLocalReplyTo refuses a reply_to that is not a message the target board sent to the sender's board: a message of that board, inbound, from the target (a typo
// or a message of another conversation must not be recorded as the answer).
func (h *BoardHandler) checkLocalReplyTo(ctx context.Context, body *externalMessage, target string) answer {
	bad := func(msg string) answer { return func(w http.ResponseWriter) { errBadRequest(w, msg) } }
	orig, err := h.bs.GetMessageByID(ctx, body.FromBoard, body.ReplyTo)
	if err != nil || orig == nil {
		return bad(fmt.Sprintf("--reply-to %d is not a message on board %q", body.ReplyTo, body.FromBoard))
	}
	var o board.MessageOrigin
	if len(orig.External) == 0 || json.Unmarshal(orig.External, &o) != nil || o.Direction != "inbound" || !strings.EqualFold(o.Board, target) || o.ServerID != store.LocalServerID {
		return bad(fmt.Sprintf("message #%d is not one that board %q sent to this board", body.ReplyTo, target))
	}
	return nil
}

// relayedTeamLabel is the sending team's name from a relay's from_board_label (#11506), or "" when the id is to be shown: never trusted, it passes the one rule for a team name, and a name that is only the id adds nothing.
func relayedTeamLabel(label, id string) string {
	if l, ok := board.CleanTeamLabel(label); ok && l != id {
		return l
	}
	return ""
}

// checkHealthPatch is every check a save of the health settings goes through, whoever makes it (the Operator's settings route, the Orchestrator's health settings route): a health body is a patch (what it
// does not name keeps its stored value, at every depth), and the checks are of the settings it names, on what they would become. It writes the refusal and returns false, or returns the settings the patch makes.
func (h *BoardHandler) checkHealthPatch(w http.ResponseWriter, r *http.Request, project string, p []byte, viaHub bool) (board.HealthSettings, bool) {
	// A health body is a patch: what it does not name keeps its stored value, at every depth (the store applies it in the same transaction as the rest). The checks below are of the
	// settings it names, on what they would become.
	merged := h.bs.GetHealthSettings(r.Context(), project)
	dec := json.NewDecoder(bytes.NewReader(p))
	if viaHub {
		dec.DisallowUnknownFields()
	}
	var named map[string]json.RawMessage
	if err := dec.Decode(&merged); err != nil || json.Unmarshal(p, &named) != nil {
		errBadRequest(w, "invalid JSON")
		return merged, false
	}
	_, landing := named["landing"]
	_, release := named["release"]
	_, goalsReady := named["goals_ready"]
	_, unowned := named["unowned_tasks"]
	_, recipient := named["recipient"]
	if msg := merged.Landing.Problem(); landing && msg != "" {
		errBadRequest(w, msg)
		return merged, false
	}
	if msg := merged.Release.Problem(); release && msg != "" {
		errBadRequest(w, msg)
		return merged, false
	}
	if _, dialog := named["dialog_timeout"]; dialog {
		if msg := merged.DialogTimeout.Problem(); msg != "" {
			errBadRequest(w, msg)
			return merged, false
		}
	}
	if _, recommend := named["auto_recommend"]; recommend {
		if msg := merged.AutoRecommend.Problem(); msg != "" {
			errBadRequest(w, msg)
			return merged, false
		}
	}
	for field, who := range map[string]string{"landing": merged.Landing.Nudge, "release": merged.Release.Nudge} {
		if who = strings.TrimSpace(who); who != "" && (field == "landing" && landing || field == "release" && release) {
			if sub, err := h.bs.GetProjectSubscription(r.Context(), project, who); err != nil || sub == nil {
				errBadRequest(w, fmt.Sprintf("health.%s.nudge: %q is not a member of this team", field, board.OneLine(who)))
				return merged, false
			}
		}
	}
	for _, wc := range []struct {
		name string
		c    board.HealthWaitCheck
	}{{"goals_ready", merged.GoalsReady}, {"unowned_tasks", merged.UnownedTasks}} {
		if wc.name == "goals_ready" && !goalsReady || wc.name == "unowned_tasks" && !unowned {
			continue
		}
		if msg := wc.c.Problem(wc.name); msg != "" {
			errBadRequest(w, msg)
			return merged, false
		}
		if who := strings.TrimSpace(wc.c.Nudge); who != "" {
			if sub, err := h.bs.GetProjectSubscription(r.Context(), project, who); err != nil || sub == nil {
				errBadRequest(w, fmt.Sprintf("health.%s.nudge: %q is not a member of this team", wc.name, board.OneLine(who)))
				return merged, false
			}
		}
	}
	// The check's recipient is a member of this team, never anyone else (#4176 rule 18).
	if rcpt := strings.TrimSpace(merged.Recipient); recipient && rcpt != "" {
		if sub, err := h.bs.GetProjectSubscription(r.Context(), project, rcpt); err != nil || sub == nil {
			errBadRequest(w, fmt.Sprintf("health.recipient: %q is not a member of this team", board.OneLine(rcpt)))
			return merged, false
		}
	}

	// Each rule's recipient and text level (#20136): the levels are Coral's own, a recipient is a member of this team and never the Operator, and a rule that does not read one refuses it.
	var rules map[string]map[string]json.RawMessage
	_ = json.Unmarshal(p, &rules)
	keys := map[string]map[string]bool{}
	named2 := map[string]bool{}
	for rule, fields := range rules {
		keys[rule] = map[string]bool{}
		for f := range fields {
			keys[rule][f] = true
		}
		named2[rule] = true
	}
	if msg := merged.RouteProblems(named2); msg != "" {
		errBadRequest(w, msg)
		return merged, false
	}
	if msg := board.RouteKeyProblems(keys, merged); msg != "" {
		errBadRequest(w, "health."+msg)
		return merged, false
	}
	for key, who := range merged.RouteMembers() {
		rule, field, _ := strings.Cut(key, ".")
		if !keys[rule][field] {
			continue
		}
		if sub, err := h.bs.GetProjectSubscription(r.Context(), project, who); err != nil || sub == nil {
			errBadRequest(w, fmt.Sprintf("health.%s: %q is not a member of this team", key, board.OneLine(who)))
			return merged, false
		}
	}
	return merged, true
}
