package tunnel

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

// Server collaborators (Hub #28573, task #28585). A person the owner invited to this server reaches the owner routes with the owner's rights, but is NOT the owner: Coral Hub says who they are as two
// fields of the stream (Header.ServerCollabID, Header.CollabEpoch), never as an HTTP header a browser could send; the connector turns them into the two headers below on an owner route and nowhere
// else, and the server honours them only on a request this connector stamped. A collaborator stream is never also an owner, a team member, a guide or the Hub's service (collabStreamOK).

// The local headers the connector sets from the stream's collaborator fields. Neither is in forwardRequestHeaders, so a request's own copy never reaches the server.
const (
	HubServerCollabHeader = "X-Coral-Hub-Server-Collab"
	HubCollabEpochHeader  = "X-Coral-Hub-Collab-Epoch"
)

// CapServerCollab is the capability "server_collab/1" in Hello.Capabilities and in Welcome.Capabilities: this Coral knows server collaborators, and the Hub sends one only to a Coral that says so
// (checked on the connection and again on every stream).
const CapServerCollab = "server_collab/1"

// CapServerCollabControls is the capability "server_collab_controls/1" in Hello.Capabilities (task #28999): on this Coral a server collaborator is stamped on a team's working mode and its presets,
// on a goal's driver and on attaching an approved skill to a running agent, each recorded under collab:<id>. A Coral without it answers those three 403 owner_only to a collaborator, so the Hub
// offers them only where it reads this. It changes nothing else: a collaborator's launch still takes the computer's defaults only (collab_launch_override).
// It also covers the collaborator team-settings writes of task #28860 (a Coral that advertises it since v2.2.2 has them): no capability string of their own was added, so the Hub reads these
// the same word for both. (A preset's text stays the owner's: a stamped collaborator gets 403 owner_only, task #29372.)
const CapServerCollabControls = "server_collab_controls/1"

// CapServerCollabGovernance is the capability "server_collab_governance/1" in Hello.Capabilities (task #29428): on this Coral a server collaborator at Launch changes a team's two goal rules
// (require_goal, goal_requests) through PUT /api/board/{project}/settings, recorded under collab:<id> in the board's settings log, the Operator's Activity and a notice on the board, and reads a
// team's lifecycle log (GET /api/board/{project}/lifecycle-log) without its notes and without the Operator's own Chief team, and reads and changes the names a team's agents read for its guides
// (GET and PUT /api/board/{project}/guide-roster, task #29451), recorded the same way; that PUT must carry If-Match with the revision the read answered (428 precondition_required without it, 412
// stale_revision when the roster changed since, task #29484). A Coral without it answers all of these 403 owner_only to a collaborator. It opens nothing else: the cross-team links and switches, the
// Orchestrator's access, "keep full access", private files and locked comments stay the owner's own.
const CapServerCollabGovernance = "server_collab_governance/1"

// CapServerCollabWorkspace is the capability "server_collab_workspace/1" in Hello.Capabilities (task #29436, Hub #29389 Slice F1): on this Coral a server collaborator's launch may also make a team (up to 20
// teams on the computer) and relabel an old one to free its name, start in a managed git worktree on an existing branch (up to 5 for each person), and name approved skills by id. It inherits the Launch
// grant and has no switch of its own; every limit of collab_launch_override stays (no flags, tools, hooks, MCP, permission mode, Full access, trust or confirm flags, folder creation, checkout, or custom
// path). A Coral without it refuses those fields as before, so the Hub offers them only where it reads this. The list of /1 never changes: a later addition gets its own capability.
const CapServerCollabWorkspace = "server_collab_workspace/1"

// CapServerCollabPresets is the capability "server_collab_presets/1" in Hello.Capabilities (task #29462, Hub #29389 Slice D): on this Coral a Launch server collaborator may create, edit and reset a team's
// working-mode presets, each stored with their name ("collab:<id>") as its author and shown with it; the owner's presets and every older one stay the owner's. Each earlier list is unchanged.
const CapServerCollabPresets = "server_collab_presets/1"

// CapServerCollabControlsActor is the capability "server_collab_controls_actor/1" (task #29516, Hub #380496), said in Hello.ExtraCapabilities only (never in Capabilities, which a Hub of v2.2.0 and older
// reads at most 16 of): on this Coral a server collaborator's agent and team controls (task #29395) and the board writes of task #29459 are recorded as the collaborator, "collab:<id>", in the Operator's
// Activity and, where the write keeps an author, in the stored row. It signals attribution ONLY and grants no access: every route keeps the tier it had. The list of /1 never changes (CollabAttributionMatrix).
const CapServerCollabControlsActor = "server_collab_controls_actor/1"

// ServerCollab reports whether the Hub advertised CapServerCollab on this connection: the same fact every collaborator stream of it is checked against (Stream.collabCap). A yes or no about
// the connection, nothing of the Hub's or of any collaborator.
func (c *ClientSession) ServerCollab() bool { return c.advertised(CapServerCollab) }

// ErrCollabUnsupported: a collaborator stream was asked for on a connection that did not advertise CapServerCollab.
var ErrCollabUnsupported = errors.New("tunnel: this computer does not take server collaborators")

// ValidCollabEpoch reports whether s is a collaborator epoch: a canonical base-10 unsigned 64-bit number above zero (no sign, no space, no leading zero, no empty string).
func ValidCollabEpoch(s string) bool {
	if s == "" || (len(s) > 1 && s[0] == '0') {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	n, err := strconv.ParseUint(s, 10, 64)
	return err == nil && n > 0
}

// HubCollab is who a collaborator request is for, as the Hub states it: the collaborator's id (ValidHubUserID form) and their epoch.
type HubCollab struct {
	ID, Epoch string
}

type hubCollabKey struct{}

// WithHubCollab returns ctx carrying the collaborator a request is for. Session.RoundTrip sends it with the stream. A malformed id or epoch is not kept: a half-stamp is no stamp.
func WithHubCollab(ctx context.Context, c HubCollab) context.Context {
	if !ValidHubUserID(c.ID) || !ValidCollabEpoch(c.Epoch) {
		return ctx
	}
	return context.WithValue(ctx, hubCollabKey{}, c)
}

func hubCollabFrom(ctx context.Context) HubCollab {
	c, _ := ctx.Value(hubCollabKey{}).(HubCollab)
	return c
}

// collabStreamOK reports whether a stream's collaborator fields are consistent: both or neither, each well formed, and never beside another identity (an owner role, an organisation, a team role, a
// user id, a guide or the Hub's service). The label (HubUser) may ride along: it is how the person is shown.
func (h Header) collabStreamOK() bool {
	if h.ServerCollabID == "" && h.CollabEpoch == "" {
		return true
	}
	return ValidHubUserID(h.ServerCollabID) && ValidCollabEpoch(h.CollabEpoch) &&
		h.HubRole == "" && h.HubOrg == "" && h.HubTeamRole == "" && h.HubUserID == "" &&
		h.GuideBoard == "" && h.GuideLabel == "" && h.GuideSince == "" && !h.HubService && h.AskServer == "" && h.AskBoard == ""
}

// collabStamped reports whether the stream is a complete collaborator stamp.
func collabStamped(h Header) bool { return h.ServerCollabID != "" && h.collabStreamOK() }

// collabDeniedPrefixes and collabDeniedParts are the owner routes a server collaborator is never stamped on (task #28585): the person's own account and link, the update, the host's policy and
// modes, the Orchestrator's access, the people lists, analytics, queues, Live and automations. Without the stamp such a request is ordinary Hub traffic and the route answers 403 owner_only, as for a
// grantee. A route not named here, and in the owner table as OwnerRefuse or OwnerSees, is stamped; TestEveryOwnerRouteHasACollabDecision makes each new owner route choose. The reads of Analytics,
// Resources, Queues and Automations that "server_collab_areas/1" opens are named one by one in collabAreaRoutes (task #29335); the prefixes here still deny every other route of those areas.
var collabDeniedPrefixes = []string{
	"/api/analytics/", "/api/queues", "/api/task-pools", "/api/spend-queues", "/api/merges", "/api/live/", "/api/scheduled/", "/api/workflows", "/api/automations/",
	"/api/device-keys/", "/api/custom-models", "/api/custom-modes", "/api/chief", "/api/away", "/api/resource", "/api/sessions/record-agents",
	"/api/system/", "/api/hub", "/api/activity", "/api/search-access/", "/api/dropbox/", "/api/teams/detail/{name}/daily-knowledge", PromptInspectionPath, UpdateRelaunchPath, UpdateCheckPath,
}

// "/lifecycle-log" is NOT here since "server_collab_governance/1" (task #29428): a read, stamped so that the handler can leave out what is not a collaborator's to read.
// "/guide-roster" is NOT here either (task #29451, same capability): the names a team's agents read for its guides grant nobody anything, and a collaborator's change of them is told and
// recorded under their own id. Their PUT must name the revision it replaces in If-Match (task #29484).
var collabDeniedParts = []string{"/orchestrator-grant", "/keep-full-access", "/comments/lock", "/trust-preview", "/private", "/cross-team/",
	// "/working-mode/presets" is NOT here (task #29462): a Launch collaborator is stamped on the three preset routes, and every preset they write is stored under their name.
	// Routes that speak or decide in the Operator's name (task #28710, Security): each stays denied until its own commit gives it a true collab:<id> attribution and tests.
	// Opened so, each by its own commit (task #28999): /working-mode (the settings notice and the Activity row name the collaborator),
	// /goals/{id}/driver (the board line names the collaborator; the Activity row is theirs), /sessions/live/{name}/skills (the skills access log and the Activity row name the collaborator).
	"/operator-artifacts"}

// CollabStampRoute reports whether the connector may stamp a server collaborator's identity on (method, decodedPath): an owner route whose mode lets the handler decide (OwnerRefuse, OwnerSees) and
// that is not one of the denied routes above (and not the deletion of an artifact).
func CollabStampRoute(method, decodedPath string) bool {
	pattern, mode := OwnerRoute(method, decodedPath)
	return collabAllowedRoute(method, pattern, mode)
}

func collabAllowedRoute(method, pattern string, mode OwnerMode) bool {
	if collabUpdateRoute(method, pattern, mode) {
		return true // "server_collab_update/1" (hubcollab_update.go): the update's status, check and relaunch, under a prefix that is otherwise denied
	}
	if mode != OwnerRefuse && mode != OwnerSees {
		return false
	}
	if _, ok := collabAreaRoutes[OwnerRouteKey(method, pattern)]; ok {
		return true // a route of "server_collab_areas/1" (hubcollab_areas.go): named one by one, under a prefix that is otherwise denied
	}
	for _, p := range collabDeniedPrefixes {
		if strings.HasPrefix(pattern, p) {
			return false
		}
	}
	for _, p := range collabDeniedParts {
		if strings.Contains(pattern, p) {
			return false
		}
	}
	if method == http.MethodDelete && pattern == "/api/artifacts/{hex64}" {
		return false
	}
	return true
}

// stampCollab sets the two collaborator headers (and the label, as stampTeam does) on a request for an owner route whose stream carries a complete collaborator stamp, after removing whatever the
// request carried. Any other stream, and any other route, gets neither.
func stampCollab(out http.Header, h Header, method, decodedPath string) {
	out.Del(HubServerCollabHeader)
	out.Del(HubCollabEpochHeader)
	if !CollabStampRoute(method, decodedPath) || !collabStamped(h) {
		return
	}
	out.Set(HubServerCollabHeader, h.ServerCollabID)
	out.Set(HubCollabEpochHeader, h.CollabEpoch)
	out.Del(HubUserHeader)
	if h.HubUser != "" {
		out.Set(HubUserHeader, h.HubUser)
	}
}
