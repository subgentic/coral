// Who is the machine's owner behind a Coral Hub request (#5280, #5307): the checks of section 13, shared by the update routes and the owner's
// configuration routes (a board's health check setup, the prompt inspection).

package routekit

import (
	"context"
	"crypto/subtle"
	"log/slog"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/hubowner"
	"github.com/subgentic/coral/pkg/tunnel"
)

// CallerIdentity is who the stamp says is asking: Owner is true only when every owner check passes.
type CallerIdentity struct {
	Owner  bool
	Pseudo string // the stamped hub user when it has the stamp's form; "" otherwise
	// Team is true when the machine is a Coral Hub organisation's (#7061) and the stamp passed the organisation checks: Org is then the organisation it matched (the machine's own record, never a
	// request's value) and HubUserID the person's stable id, scoped by that organisation. Both are empty on a personal machine. Pseudo is then the label the person is shown by.
	Team      bool
	Org       string
	HubUserID string
	TeamOwner bool // the stamp's organisation role is "owner" (an admin is not): the person the organisation's machine is the Operator's own (task #23688)
	// Collab is true for a server collaborator (#28585): the Hub owner invited them to this server, so they hold the owner's rights on the owner routes (Owner is true) but are NOT the owner. HubUserID is then their
	// ServerCollabID and CollabEpoch their epoch; Pseudo is the label they are shown by. Anything that needs the owner's own word, or is the owner's alone (enrolment, tokens, link, unlink, relink, people), asks
	// IsActualOwner, never Owner alone. Collab is never true with Team.
	Collab      bool
	CollabEpoch string
	// Local is the owner at this computer's own dashboard or command line (a request that did not come through the Hub's tunnel): no Hub gate applies to it, its pseudonym is "local".
	Local bool
}

// HubOwnerLabel is the owner's hub-user label recorded at enrolment, read from the enrolment record. The server sets it at startup
// (SetHubOwnerLabel); unset, a request has no record and the hub's marker alone decides (as for a machine enrolled before the label).
var (
	HubOwnerLabel      func(ctx context.Context) (string, error)
	HubOwnerNoLabelLog sync.Once
)

// SetHubOwnerLabel sets where the routes read the owner's enrolled label.
func SetHubOwnerLabel(f func(ctx context.Context) (string, error)) { HubOwnerLabel = f }

// HubOwnerRecord is what the machine is enrolled as (#7061): the kind and, for a team's machine, the organisation, read from the enrolment record at every request. Unset, a machine is personal
// (as with the label, a wiring that was never made adds no team); a record that cannot be read or understood is no owner.
var HubOwnerRecord func(ctx context.Context) (kind, org string, err error)

// SetHubOwnerRecord sets where the routes read what the machine is enrolled as.
func SetHubOwnerRecord(f func(ctx context.Context) (kind, org string, err error)) { HubOwnerRecord = f }

// OwnerRecordWith reads the record from record: personal when there is no source.
func OwnerRecordWith(ctx context.Context, record func(context.Context) (string, string, error)) (kind, org string, err error) {
	if record == nil {
		return tunnel.OwnerKindPersonal, "", nil
	}
	return record(ctx)
}

// MachineIsTeam reports whether the enrolment record says this machine is a team's. A record that cannot be read is not "personal": it is reported as a team's here, so that the callers that offer
// something only a personal machine has (adopting an owner label) offer nothing.
func MachineIsTeam(ctx context.Context, record func(context.Context) (string, string, error)) bool {
	kind, _, err := OwnerRecordWith(ctx, record)
	return err != nil || kind == tunnel.OwnerKindTeam
}

// HubOwnerRequest is THE owner check (#5610): who the stamp says is asking, with the server's enrolment record. Whether the enrolled owner label is REQUIRED is the route table's
// (tunnel.OwnerMode.LabelRequired): the owner routes need it (a machine whose enrolment recorded no owner label, linked before it was recorded, refuses them until it is linked again: the
// hub's marker alone is not enough to read or change the configuration or the artifacts), the update routes accept the marker alone (#5280). A route that is not in the table needs it.
func HubOwnerRequest(r *http.Request) CallerIdentity {
	return OwnerIdentityWith(r, HubOwnerLabel, HubOwnerRecord, &HubOwnerNoLabelLog)
}

// OwnerIdentityWith is HubOwnerRequest with another source of the enrolled label (the update handler has its own, set at wiring). It is the only caller of IdentifyOwner.
func OwnerIdentityWith(r *http.Request, label func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) CallerIdentity {
	if SelfHostedDocumentOwner(r) {
		return CallerIdentity{Owner: true}
	}
	id := IdentifyOwner(r, label, record, noLabelLogged)
	// A team's machine has no owner label to require: its record is the organisation, which the check has just matched.
	if id.Owner && !id.Team && !id.Collab && (RouteNeedsOwnerLabel(r) || ViaAddedLink(r.Context())) && !OwnerLabelRecordedWith(r, label) {
		id.Owner = false
	}
	return id
}

// RouteNeedsOwnerLabel is the table's answer for the request's route; a route the table does not list needs the label.
func RouteNeedsOwnerLabel(r *http.Request) bool {
	_, mode := tunnel.OwnerRoute(r.Method, r.URL.Path)
	return mode == tunnel.OwnerNone || mode.LabelRequired()
}

func OwnerLabelRecordedWith(r *http.Request, label func(context.Context) (string, error)) bool {
	if label == nil {
		return false
	}
	l, err := label(r.Context())
	return err == nil && l != ""
}

// OwnerRefusals are the words a non-owner gets (403, code owner_only) on each route the table marks owner-only, by "METHOD pattern". The decision is the table's and one helper's
// (RefuseNonOwner); only the sentence belongs to the route.
var OwnerRefusals = map[string]string{
	tunnel.OwnerRouteKey("GET", "/api/skills/search"):                                               TextSkillsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/skills"):                                TextSkillsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/skills"):                                                      TextSkillsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/skills/{hex32}"):                                              TextSkillsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/queues"):                                                      TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/task-pools"):                                                  TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/queues/templates"):                                            TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/queues/{name}"):                                               TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/spend-queues"):                                                TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/spend-queues/{name}"):                                         TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/merges/queues"):                                               TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/merges/queues/{id}"):                                          TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/resources"):                                                   TextHubResourcesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/resources/history"):                                           TextHubResourcesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/resource-spread"):                                             TextHubResourcesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/merges"):                                                      TextHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/thumbnail"):                                 TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}"):                                           TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts"):                                                   TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/resolve"):                                           TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/meta"):                                      TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/comments"):                                  TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/readers"):                                   TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/tasks/{id}/artifact-content"):                 TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/artifacts"):                                   TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/session-artifacts"):                                           TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/team-artifacts"):                                              TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/star"):                                      TextStarOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/star"):                                   TextStarOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/opened"):                                   "through Coral Hub only the account this computer is linked to can record which version of a file it opened (#13910)",
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}"):                                        "through Coral Hub only the account this computer is linked to can delete an artifact",
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/proposals"):                                   "through Coral Hub only the account this computer is linked to can decide what an agent asked to add",
	tunnel.OwnerRouteKey("GET", "/api/proposals"):                                                   "through Coral Hub only the account this computer is linked to can decide what an agent asked to add",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/goals/{id}/driver"):                          "through Coral Hub only the account this computer is linked to can change who drives a goal",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/goals/{id}/done-state"):                      "through Coral Hub only the account this computer is linked to can change a goal's row in Needs you",
	tunnel.OwnerRouteKey("POST", "/api/sessions/record-agents"):                                     "through Coral Hub only the account this computer is linked to can record its agents",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/goals/{id}/move"):                            "through Coral Hub only the account this computer is linked to can move a goal to another team",
	tunnel.OwnerRouteKey("PUT", "/api/teams/detail/{name}/daily-knowledge"):                         "through Coral Hub only the account this computer is linked to can switch a team's daily knowledge on or off",
	tunnel.OwnerRouteKey("PUT", "/api/teams/detail/{name}/daily-knowledge/auto-apply"):              "through Coral Hub only the account this computer is linked to can change whether a team's daily knowledge is applied by itself",
	tunnel.OwnerRouteKey("POST", "/api/teams/detail/{name}/daily-knowledge/accept"):                 "through Coral Hub only the account this computer is linked to can accept a team's new knowledge",
	tunnel.OwnerRouteKey("POST", "/api/teams/detail/{name}/daily-knowledge/revert"):                 "through Coral Hub only the account this computer is linked to can take back a team's last knowledge update",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/proposals/{id}/approve"):                     "through Coral Hub only the account this computer is linked to can decide what an agent asked to add",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/proposals/{id}/reject"):                      "through Coral Hub only the account this computer is linked to can decide what an agent asked to add",
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments"):                                 TextCommentsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/trust-preview"):                             "through Coral Hub only the account this computer is linked to can read whether a file's scripts are trusted",
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/trust-preview"):                             "through Coral Hub only the account this computer is linked to can allow a file's scripts to run in its preview",
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/trust-preview"):                          "through Coral Hub only the account this computer is linked to can turn a file's scripts off",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/artifacts/{id}/review"):                      "through Coral Hub only the account this computer is linked to can approve, deny or ignore an artifact or ask changes of it",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/asks/{messageID}/answer"):                    "through Coral Hub only the account this computer is linked to can answer the Operator’s question",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim"):  "through Coral Hub only the account this computer is linked to can use a button an agent put on a question",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle"): "through Coral Hub only the account this computer is linked to can use a button an agent put on a question",
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/artifacts/{digest}/edit"):                     "through Coral Hub only the account this computer is linked to can edit a file",
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/artifacts/{digest}/edit/send"):                "through Coral Hub only the account this computer is linked to can send an edit to an agent",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/artifacts/{digest}/edit/send"):               "through Coral Hub only the account this computer is linked to can send an edit to an agent",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/artifacts/{digest}/edit"):                    "through Coral Hub only the account this computer is linked to can edit a file",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/operator-artifacts"):                         "through Coral Hub only the account this computer is linked to can share a file with an agent",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/operator-artifacts/message"):                 "through Coral Hub only the account this computer is linked to can share a file with an agent",
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments/{id}/resolve"):                    TextCommentsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments/{id}/reopen"):                     TextCommentsOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/comments/lock"):                             TextCommentsOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/comments/lock"):                          TextCommentsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments/{id}/send"):                       TextCommentsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comment-images"):                           TextCommentsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/live/links/{id}/stop"):                                       TextLiveStopOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/live/links/stop-targets"):                                     TextLiveStopOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/review-drafts"):                             DraftsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/review-drafts"):                            DraftsOwnerOnly,
	tunnel.OwnerRouteKey("PATCH", "/api/artifacts/{hex64}/review-drafts/{id}"):                      DraftsOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/review-drafts/{id}"):                     DraftsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/review-drafts/send"):                       DraftsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/review-drafts/counts"):                                        DraftsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/goal-images"):                                "through Coral Hub only the account this computer is linked to can add a picture to a goal",
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/versions"):                                  TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/series/{series}"):                                   TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/series/{series}/versions"):                          TextArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/auto-sleep"):                            "through Coral Hub only the account this computer is linked to can turn an agent's auto-sleep off or on (#12111)",
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/dismiss-wait"):                          "through Coral Hub only the account this computer is linked to can dismiss an agent's wait (#11352)",
	tunnel.OwnerRouteKey("PUT", "/api/board/{project}/settings"):                                    "only the account this computer is linked to can change board settings through Coral Hub",
	tunnel.OwnerRouteKey("GET", tunnel.PromptInspectionPath):                                        "only the account this computer is linked to can read the prompts through Coral Hub",
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/cross-team/settings"):                         TextHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/custom-models"):                                               TextCustomModelsOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/custom-models"):                                               TextCustomModelsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/custom-modes"):                                                TextCustomModesOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/custom-modes"):                                                TextCustomModesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/saved"):                                                       TextSavedOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/saved/{id}/message"):                                          TextSavedOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/saved"):                                                      TextSavedOwnerOnly,
	tunnel.OwnerRouteKey("PATCH", "/api/saved/{id}"):                                                TextSavedOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/saved/{id}"):                                               TextSavedOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/enable"):                          TextHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/disable"):                         TextHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/files/enable"):                    TextHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/files/disable"):                   TextHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/dropbox/prepare"):                                            TextHubDropboxOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/dropbox/push"):                                               TextHubDropboxOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/dropbox/shared"):                                             TextHubDropboxOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/hub-auto-accept"):                                            TextHubAutoAcceptOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/activity"):                                          TextActivityOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/efficiency"):                                        TextAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/inbox-vs-chat"):                                     TextAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/resource-queue"):                                    TextAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/tasks"):                                             TextAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/task-costs"):                                        TextAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/chief"):                                                       "through Coral Hub Chief is for the account this computer is linked to only (#11470)",
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/notices/pause"):                         TextNoticesOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/notices/resume"):                        TextNoticesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/operator-asks"):                                               TextOperatorAsksOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/needs-you"):                                                   TextNeedsYouOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/activity"):                                                    TextActivityRecordOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/orchestrator-grant"):                          TextOrchGrantOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/board/{project}/orchestrator-grant"):                          TextOrchGrantOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/lifecycle-log"):                               TextOrchGrantOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/private"):                                   TextArtifactPrivateOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/private"):                                   TextArtifactPrivateOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/guide-roster"):                                TextGuideRosterOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/board/{project}/guide-roster"):                                TextGuideRosterOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board-seats/foreign"):                                         TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/goal-requests"):                               TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/groups"):                                      TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/groups/{groupID}/members"):                    TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/messages/check"):                              TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/peek"):                                        TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/queue"):                                       TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/reminder"):                                    TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/waits"):                                       TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/waits/poll"):                                  TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/waiting-on-agent"):                                            TextBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/resources/{name}"):                                            TextHubResourcesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/search-access/log"):                                           TextSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/sessions/live/{name}/waiting"):                                TextSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/waiting/send"):                          "through Coral Hub only the account this computer is linked to can send an agent's waiting messages now",
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/waiting/dismiss"):                       "through Coral Hub only the account this computer is linked to can dismiss an agent's waiting messages",
	tunnel.OwnerRouteKey("GET", "/api/sessions/live/{sessionID}/agent-candidate"):                   TextSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/sessions/resolve"):                                            TextSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/teams/detail/{name}/uncommitted"):                             TextSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/tasks/runs"):                                                  TextTaskRunsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/tasks/runs/{runID}"):                                          TextTaskRunsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/scheduled/validate-cron"):                                    TextCronCheckOwnerOnly,
}

// The class A reads of Hub parity batch A (#20257): the same decision (RefuseNonOwner), one sentence for each kind of read.
const TextBoardReadsOwnerOnly = "through Coral Hub a team's board reads (its queue, waits, groups, cross-team state and the like) are for the account this computer is linked to only (#20257)"

const TextSessionReadsOwnerOnly = "through Coral Hub this read of an agent or a team's working folders is for the account this computer is linked to only (#20257)"

const TextTaskRunsOwnerOnly = "through Coral Hub the task runs are for the account this computer is linked to only (#20257)"

const TextCronCheckOwnerOnly = "through Coral Hub only the account this computer is linked to can check a cron expression (#20257)"

const TextHubQueuesOwnerOnly = "through Coral Hub only the account this computer is linked to can read its queues"

const TextHubResourcesOwnerOnly = "through Coral Hub only the account this computer is linked to can read its resource queue (#16140)"

const TextSkillsOwnerOnly = "through Coral Hub only the account this computer is linked to can search the skills or attach one to an agent (#19430)"

const TextNoticesOwnerOnly = "through Coral Hub pausing an agent's notices is for the account this computer is linked to only (#11387)"

const TextActivityRecordOwnerOnly = "through Coral Hub the record of what the Operator did in Needs you is for the account this computer is linked to only (#12070)"

const TextNeedsYouOwnerOnly = "through Coral Hub what is waiting for the Operator is for the account this computer is linked to only (#11596)"

const TextOperatorAsksOwnerOnly = "through Coral Hub the questions asked of the Operator are for the account this computer is linked to only (#11417)"

const TextArtifactPrivateOwnerOnly = "through Coral Hub marking an artifact private to the manager is for the account this computer is linked to only (#11457)"

const TextGuideRosterOwnerOnly = "through Coral Hub the guides' names on a board are for the account this computer is linked to only (#11457)"

const TextOrchGrantOwnerOnly = "through Coral Hub what a board's orchestrator may do, and the log of it, are for the account this computer is linked to only (#11432)"

const TextAnalyticsOwnerOnly = "through Coral Hub these Analytics numbers are for the account this computer is linked to only (coral-hub #261001)"

const TextActivityOwnerOnly = "through Coral Hub the activity counts are for the account this computer is linked to only (#11225)"

const TextCustomModesOwnerOnly = "through Coral Hub only the account this computer is linked to can add or change custom permission modes (#15950)"

const TextCustomModelsOwnerOnly = "through Coral Hub only the account this computer is linked to can add or change custom models (#5996)"

const TextStarOwnerOnly = "through Coral Hub only the account this computer is linked to can star an artifact (#9819)"

const TextSavedOwnerOnly = "through Coral Hub the saved messages are for the account this computer is linked to only (#5753)"

// TextHubSwitchOwnerOnly refuses a non-owner the Coral Hub owner's cross-team switch routes (#5572); routes' cross_team_text.go names it with the switch texts.
const TextHubSwitchOwnerOnly = "Only the Coral Hub account this computer is linked to can change a team's cross-team switches through Coral Hub."

const TextHubAutoAcceptOwnerOnly = "through Coral Hub only the account this computer is linked to can turn Coral Hub auto-accept on or off; on this computer use Settings > Coral Hub and remote access"

const TextHubDropboxOwnerOnly = "through Coral Hub only the account this computer is linked to can share a file to Dropbox (#16109)"

// TextLiveStopOwnerOnly refuses a non-owner a phone Stop of a Coral Live link (#25887).
const TextLiveStopOwnerOnly = "through Coral Hub only the account this computer is linked to can stop a Live link"

const DraftsOwnerOnly = "through Coral Hub only the account this computer is linked to can keep review drafts (#21189)"

const TextCommentsOwnerOnly = "through Coral Hub only the account this computer is linked to can comment on artifacts (#7052)"

const TextArtifactsOwnerOnly = "through Coral Hub artifacts and pasted images are for the account this computer is linked to only"

// RefuseNonOwner answers 403 owner_only, in the route's words, to a request that came through Coral Hub on a route the table marks owner-only from anyone but the owner, and says it did.
// Every owner-only handler calls it first; a request from this computer is refused only on the routes that are the Hub owner's alone (OwnerHubOnly). A route that is not in the table, or has no sentence, is refused in general words:
// the table is the truth and the check fails closed.
func RefuseNonOwner(w http.ResponseWriter, r *http.Request) bool {
	if _, guide := GuideOf(r); guide && tunnel.IsGuideRoute(r.Method, r.URL.Path) {
		return false // a guide on a route of the guide table (the guard let it through): the owner marker is not theirs and their reach is the table's; each of those routes does its own check of the board and the artifact (#11457)
	}
	pattern, mode := tunnel.OwnerRoute(r.Method, r.URL.Path)
	if !cloud.Tunneled(r) && !mode.RefusesLocal() {
		return false
	}
	if mode != tunnel.OwnerNone && !mode.Refuses() {
		return false // the handler decides what a non-owner gets on this route
	}
	if id := HubOwnerRequest(r); id.Owner {
		if !id.Collab || tunnel.CollabStampRoute(r.Method, r.URL.Path) {
			return false
		}
		// A server collaborator's stamp on a route the connector never stamps for one (the Orchestrator's access, the links between teams, "keep full access": task #29428). The connector's list
		// is the first guard; this is the second, so that such a route is the owner's alone whatever reached the handler.
		WriteJSON(w, http.StatusForbidden, map[string]string{"code": "owner_only", "error": "through Coral Hub this is for the account this computer is linked to only"})
		return true
	}
	if OwnerLabelMissingFor(r) {
		if AdoptOwnerFromRequest(r) {
			return false // the person pressed Confirm owner a moment ago: this request is the one that was waited for, and it is served as the owner's (#6108)
		}
		// The hub says this is the owner, but this computer recorded no owner at enrolment (it was linked before Coral recorded one): say that, not "you are not the owner" (#6108).
		WriteJSON(w, http.StatusForbidden, map[string]string{"code": OwnerLabelMissingCode, "error": TextOwnerLabelMissing})
		return true
	}
	text, ok := OwnerRefusals[tunnel.OwnerRouteKey(r.Method, pattern)]
	if !ok {
		text = "through Coral Hub this is for the account this computer is linked to only"
	}
	WriteJSON(w, http.StatusForbidden, map[string]string{"code": "owner_only", "error": text})
	return true
}

// AdoptOwnerFromRequest is called by RefuseNonOwner for a request that passed every owner check except the missing label (OwnerLabelMissingFor): an owner-only route, the connector's own
// stamp, the owner marker and a hub user of the exact form. If the adoption is armed it is used up here, and when the connected hub is the enrolled one the request's hub user becomes the owner
// label; true means the label was recorded and the request goes on as the owner's. Only GET and HEAD adopt, and never while several hub accounts were stamped as the owner in the last hour.
func AdoptOwnerFromRequest(r *http.Request) bool {
	if HubOwnerAdopt == nil || MachineIsTeam(r.Context(), HubOwnerRecord) {
		return false // a team's machine has no person to adopt (#7061)
	}
	// Only a read can carry the adoption (a write is refused without using the arm up): a label recorded from a request that changes something would let that request act before anyone confirmed the account.
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	id := IdentifyOwner(r, HubOwnerLabel, HubOwnerRecord, &HubOwnerNoLabelLog)
	if !id.Owner || !tunnel.ValidHubUser(id.Pseudo) {
		return false
	}
	link := AddedLinkIDOf(r.Context()) // "" for the enrollment's own link; an added link has its own arm and its own record (#20407)
	// More than one hub account was stamped as the owner in the last hour: there is no one account to trust, so nothing is adopted (and the arm stays for the person to see the answer). The stamps are the
	// first link's: an added link is one Hub's, and its arm is the Operator's own act for that link alone.
	if _, _, several := OwnerCandidate(OwnerNow()); several && link == "" {
		return false
	}
	if !TakeOwnerArm(OwnerNow(), link) {
		return false
	}
	if link != "" {
		return HubLinkAdopt != nil && HubLinkAdopt(r.Context(), link, id.Pseudo)
	}
	return HubOwnerAdopt(r.Context(), id.Pseudo)
}

// OwnerLabelMissingCode is the refusal code of an owner-marked request to a machine that recorded no owner label (#6108); the dashboard says what to do about it.
const OwnerLabelMissingCode = "owner_label_missing"

const TextOwnerLabelMissing = "Coral Hub can't confirm you own this computer yet. On the computer, open Settings > Coral Hub and remote access and choose Confirm owner."

// OwnerLabelMissingFor reports whether r is a stamped owner request refused only because no owner label is recorded: the stamp passes every owner check (IdentifyOwner), the label was read
// without an error and is empty. An unreadable record is not "missing": that stays a plain refusal.
func OwnerLabelMissingFor(r *http.Request) bool {
	if HubOwnerLabel == nil || MachineIsTeam(r.Context(), HubOwnerRecord) {
		return false
	}
	if !IdentifyOwner(r, HubOwnerLabel, HubOwnerRecord, &HubOwnerNoLabelLog).Owner {
		return false
	}
	l, err := HubOwnerLabel(r.Context())
	return err == nil && l == ""
}

// OwnerStamps remembers which hub users the Hub stamped as the owner on authentic requests in the last hour, so the person at this computer can be shown who it would record (#6108): never
// written to disk, and only the stamp's own form (hub-user-<8 hex>) is kept.
var OwnerStamps = struct {
	sync.Mutex
	Seen map[string]time.Time
}{Seen: map[string]time.Time{}}

const (
	OwnerStampWindow = time.Hour
	OwnerStampsMax   = 4
)

func NoteOwnerStamp(user string, now time.Time) {
	OwnerStamps.Lock()
	defer OwnerStamps.Unlock()
	for u, at := range OwnerStamps.Seen {
		if now.Sub(at) >= OwnerStampWindow {
			delete(OwnerStamps.Seen, u)
		}
	}
	if _, ok := OwnerStamps.Seen[user]; !ok && len(OwnerStamps.Seen) >= OwnerStampsMax {
		return // bounded: a hub that stamps many different owners is itself the answer, and no candidate is offered
	}
	OwnerStamps.Seen[user] = now
}

// OwnerCandidate is the one hub user stamped as the owner in the last hour; several is true when more than one was, and then none is offered.
func OwnerCandidate(now time.Time) (user string, at time.Time, several bool) {
	OwnerStamps.Lock()
	defer OwnerStamps.Unlock()
	for u, t := range OwnerStamps.Seen {
		if now.Sub(t) >= OwnerStampWindow {
			continue
		}
		if user != "" {
			return "", time.Time{}, true
		}
		user, at = u, t
	}
	return user, at, false
}

// OwnerSeveralClearsIn is how long until at most one account is left among the stamps of the last hour: the time until the second-newest stamp ages out of the window (a newer stamp from another account
// before then puts it off again). 0 when there are not several now.
func OwnerSeveralClearsIn(now time.Time) time.Duration {
	OwnerStamps.Lock()
	defer OwnerStamps.Unlock()
	var live []time.Time
	for _, t := range OwnerStamps.Seen {
		if now.Sub(t) < OwnerStampWindow {
			live = append(live, t)
		}
	}
	if len(live) < 2 {
		return 0
	}
	sort.Slice(live, func(i, j int) bool { return live[i].Before(live[j]) })
	return live[len(live)-2].Add(OwnerStampWindow).Sub(now)
}

// IdentifyOwner runs the stamp and owner checks. It never trusts a header unless the request really came through the connector: the stamp must
// be the connector's own, the owner marker must be there once and be "owner", the hub user must have the stamp's form, and when the enrolment
// recorded the owner's label the user must equal it. An unreadable record is no owner.
//
// The machine's own record decides which rules apply, before any marker is read (#7061): a team's machine runs IdentifyTeamOwner and nothing else (the personal owner marker is not an owner there,
// whatever else the request carries), a personal one runs what follows, and a record that cannot be read or understood is no owner.
// StampedOwnerOf is IdentifyOwner for a caller that must see who the stamp says, before the label rules refuse it (the relink answer of the Hub update routes, #13258): the stamp checks stay in this file.
func StampedOwnerOf(r *http.Request, ownerUser func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) CallerIdentity {
	return IdentifyOwner(r, ownerUser, record, noLabelLogged)
}

func IdentifyOwner(r *http.Request, ownerUser func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) CallerIdentity {
	var id CallerIdentity
	if !cloud.TunneledAuthentic(r) {
		return id
	}
	if u := r.Header.Get(tunnel.HubUserHeader); tunnel.ValidHubUser(u) && len(r.Header.Values(tunnel.HubUserHeader)) == 1 {
		id.Pseudo = u
	}
	kind, org, rerr := OwnerRecordWith(r.Context(), record)
	if rerr != nil {
		return id // fail closed: a record that cannot be read or understood is no owner
	}
	switch kind {
	case tunnel.OwnerKindTeam:
		return IdentifyTeamOwner(r, id, org)
	case tunnel.OwnerKindPersonal:
		if collab, ok := identifyCollab(r, id); ok {
			return collab // a collaborator is not the owner: no owner-presence note, no label check
		}
	default:
		return id // a kind this code does not know is no owner, never personal
	}
	roles := r.Header.Values(tunnel.HubRoleHeader)
	if len(roles) != 1 || roles[0] != tunnel.HubRoleOwner {
		return id
	}
	if id.Pseudo == "" {
		return id
	}
	NoteOwnerStamp(id.Pseudo, OwnerNow())
	var label string
	if ownerUser != nil {
		l, err := ownerUser(r.Context())
		if err != nil {
			return id // fail closed: an unreadable record is no owner
		}
		label = l
	}
	if label == "" {
		// Enrolled before the label was recorded: the hub's marker alone (never recorded from a request).
		noLabelLogged.Do(func() {
			slog.Warn("[hub] this enrolment recorded no owner label: the hub's owner marker is the only owner check; link this computer again to record it")
		})
		id.Owner = true
		return id
	}
	id.Owner = subtle.ConstantTimeCompare([]byte(label), []byte(id.Pseudo)) == 1
	return id
}

// IdentifyTeamOwner is IdentifyOwner for a team's machine (#7061): the request is the owner's when the connector's stamp carries the organisation this machine was enrolled to (compared as exact
// bytes, in constant time, with the record and never with anything the request chose), the person's role in it, owner or admin (a member, and any other word, is refused), their stable hub user id
// and the label they are shown by, each exactly once and exactly in its form. A stamp missing any part, or with a repeated header, is no owner. The personal owner marker is not read: the hub does not
// send it for a team's machine, and one that arrived would not make anyone its owner.
func IdentifyTeamOwner(r *http.Request, id CallerIdentity, recorded string) CallerIdentity {
	orgs, roles, uids := r.Header.Values(tunnel.HubOrgHeader), r.Header.Values(tunnel.HubTeamRoleHeader), r.Header.Values(tunnel.HubUserIDHeader)
	if len(orgs) != 1 || len(roles) != 1 || len(uids) != 1 || id.Pseudo == "" {
		return id
	}
	if !tunnel.ValidHubOrg(recorded) || !tunnel.ValidHubOrg(orgs[0]) || subtle.ConstantTimeCompare([]byte(orgs[0]), []byte(recorded)) != 1 {
		return id
	}
	if roles[0] != tunnel.HubTeamRoleOwner && roles[0] != tunnel.HubTeamRoleAdmin {
		return id
	}
	if !tunnel.ValidHubUserID(uids[0]) {
		return id
	}
	id.Owner, id.Team, id.Org, id.HubUserID, id.TeamOwner = true, true, recorded, uids[0], roles[0] == tunnel.HubTeamRoleOwner
	return id
}

// SelfHostedDocumentOwner is set only after the identity middleware verified
// the HMAC (against this key link's own secret for tunneled request keys).
// Never infer it from a browser header, managed owner marker or request key.
func SelfHostedDocumentOwner(r *http.Request) bool {
	kind, _ := r.Context().Value(CallerKindKey{}).(string)
	return kind == CallerHubOwner && hubowner.DocumentRoute(r.Method, r.URL.Path)
}

// IsActualOwner reports whether the caller is the owner themselves: the owner's checks passed and they are not a server collaborator. Every check that needs the owner's own word, and every route that
// is the owner's alone, uses this and not Owner.
func (id CallerIdentity) IsActualOwner() bool { return id.Owner && !id.Collab }

// identifyCollab reads a collaborator stamp on a personal machine: the connector's two headers, each exactly once and exactly in its form, the label they are shown by in its form, and none of the
// owner marker or the team, guide or service stamps beside them. The second result is false when the request carries no collaborator header at all (so the owner checks go on as before); a
// request with a collaborator header that is not a complete clean stamp answers (id, true) with no rights, never falling through to the owner checks.
func identifyCollab(r *http.Request, id CallerIdentity) (CallerIdentity, bool) {
	ids, epochs := r.Header.Values(tunnel.HubServerCollabHeader), r.Header.Values(tunnel.HubCollabEpochHeader)
	if len(ids) == 0 && len(epochs) == 0 {
		return id, false
	}
	if len(ids) != 1 || len(epochs) != 1 || !tunnel.ValidHubUserID(ids[0]) || !tunnel.ValidCollabEpoch(epochs[0]) || id.Pseudo == "" {
		return id, true
	}
	for _, n := range []string{tunnel.HubRoleHeader, tunnel.HubOrgHeader, tunnel.HubTeamRoleHeader, tunnel.HubUserIDHeader, tunnel.HubServiceHeader} {
		if len(r.Header.Values(n)) != 0 {
			return id, true // a collaborator is never also an owner, a team member or the service
		}
	}
	id.Owner, id.Collab, id.HubUserID, id.CollabEpoch = true, true, ids[0], epochs[0]
	return id, true
}
