// Who is the machine's owner behind a Coral Hub request (#5280, #5307): the checks of section 13, shared by the update routes and the owner's
// configuration routes (a board's health check setup, the prompt inspection).

package routes

import (
	"context"
	"crypto/subtle"
	"log/slog"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// callerIdentity is who the stamp says is asking: owner is true only when every owner check passes.
type callerIdentity struct {
	owner  bool
	pseudo string // the stamped hub user when it has the stamp's form; "" otherwise
	// team is true when the machine is a Coral Hub organisation's (#7061) and the stamp passed the organisation checks: org is then the organisation it matched (the machine's own record, never a
	// request's value) and hubUserID the person's stable id, scoped by that organisation. Both are empty on a personal machine. pseudo is then the label the person is shown by.
	team      bool
	org       string
	hubUserID string
	teamOwner bool // the stamp's organisation role is "owner" (an admin is not): the person the organisation's machine is the Operator's own (task #23688)
	// local is the owner at this computer's own dashboard or command line (a request that did not come through the Hub's tunnel): no Hub gate applies to it, its pseudonym is "local".
	local bool
}

// hubOwnerLabel is the owner's hub-user label recorded at enrolment, read from the enrolment record. The server sets it at startup
// (SetHubOwnerLabel); unset, a request has no record and the hub's marker alone decides (as for a machine enrolled before the label).
var (
	hubOwnerLabel      func(ctx context.Context) (string, error)
	hubOwnerNoLabelLog sync.Once
)

// SetHubOwnerLabel sets where the routes read the owner's enrolled label.
func SetHubOwnerLabel(f func(ctx context.Context) (string, error)) { hubOwnerLabel = f }

// hubOwnerRecord is what the machine is enrolled as (#7061): the kind and, for a team's machine, the organisation, read from the enrolment record at every request. Unset, a machine is personal
// (as with the label, a wiring that was never made adds no team); a record that cannot be read or understood is no owner.
var hubOwnerRecord func(ctx context.Context) (kind, org string, err error)

// SetHubOwnerRecord sets where the routes read what the machine is enrolled as.
func SetHubOwnerRecord(f func(ctx context.Context) (kind, org string, err error)) { hubOwnerRecord = f }

// ownerRecordWith reads the record from record: personal when there is no source.
func ownerRecordWith(ctx context.Context, record func(context.Context) (string, string, error)) (kind, org string, err error) {
	if record == nil {
		return tunnel.OwnerKindPersonal, "", nil
	}
	return record(ctx)
}

// machineIsTeam reports whether the enrolment record says this machine is a team's. A record that cannot be read is not "personal": it is reported as a team's here, so that the callers that offer
// something only a personal machine has (adopting an owner label) offer nothing.
func machineIsTeam(ctx context.Context, record func(context.Context) (string, string, error)) bool {
	kind, _, err := ownerRecordWith(ctx, record)
	return err != nil || kind == tunnel.OwnerKindTeam
}

// hubOwnerRequest is THE owner check (#5610): who the stamp says is asking, with the server's enrolment record. Whether the enrolled owner label is REQUIRED is the route table's
// (tunnel.OwnerMode.LabelRequired): the owner routes need it (a machine whose enrolment recorded no owner label, linked before it was recorded, refuses them until it is linked again: the
// hub's marker alone is not enough to read or change the configuration or the artifacts), the update routes accept the marker alone (#5280). A route that is not in the table needs it.
func hubOwnerRequest(r *http.Request) callerIdentity {
	return ownerIdentityWith(r, hubOwnerLabel, hubOwnerRecord, &hubOwnerNoLabelLog)
}

// ownerIdentityWith is hubOwnerRequest with another source of the enrolled label (the update handler has its own, set at wiring). It is the only caller of identifyOwner.
func ownerIdentityWith(r *http.Request, label func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) callerIdentity {
	if selfHostedDocumentOwner(r) {
		return callerIdentity{owner: true}
	}
	id := identifyOwner(r, label, record, noLabelLogged)
	// A team's machine has no owner label to require: its record is the organisation, which the check has just matched.
	if id.owner && !id.team && (routeNeedsOwnerLabel(r) || viaAddedLink(r.Context())) && !ownerLabelRecordedWith(r, label) {
		id.owner = false
	}
	return id
}

// routeNeedsOwnerLabel is the table's answer for the request's route; a route the table does not list needs the label.
func routeNeedsOwnerLabel(r *http.Request) bool {
	_, mode := tunnel.OwnerRoute(r.Method, r.URL.Path)
	return mode == tunnel.OwnerNone || mode.LabelRequired()
}

func ownerLabelRecordedWith(r *http.Request, label func(context.Context) (string, error)) bool {
	if label == nil {
		return false
	}
	l, err := label(r.Context())
	return err == nil && l != ""
}

// ownerRefusals are the words a non-owner gets (403, code owner_only) on each route the table marks owner-only, by "METHOD pattern". The decision is the table's and one helper's
// (refuseNonOwner); only the sentence belongs to the route.
var ownerRefusals = map[string]string{
	tunnel.OwnerRouteKey("GET", "/api/skills/search"):                                               textSkillsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/skills"):                                textSkillsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/skills"):                                                      textSkillsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/skills/{hex32}"):                                              textSkillsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/queues"):                                                      textHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/queues/templates"):                                            textHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/queues/{name}"):                                               textHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/spend-queues"):                                                textHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/spend-queues/{name}"):                                         textHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/merges/queues"):                                               textHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/merges/queues/{id}"):                                          textHubQueuesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/resources"):                                                   textHubResourcesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/thumbnail"):                                 textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}"):                                           textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts"):                                                   textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/resolve"):                                           textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/meta"):                                      textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/comments"):                                  textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/readers"):                                   textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/tasks/{id}/artifact-content"):                 textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/artifacts"):                                   textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/session-artifacts"):                                           textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/team-artifacts"):                                              textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/star"):                                      textStarOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/star"):                                   textStarOwnerOnly,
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
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments"):                                 textCommentsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/trust-preview"):                             "through Coral Hub only the account this computer is linked to can read whether a file's scripts are trusted",
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/trust-preview"):                             "through Coral Hub only the account this computer is linked to can allow a file's scripts to run in its preview",
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/trust-preview"):                          "through Coral Hub only the account this computer is linked to can turn a file's scripts off",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/artifacts/{id}/review"):                      "through Coral Hub only the account this computer is linked to can approve, deny or ignore an artifact or ask changes of it",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim"):  "through Coral Hub only the account this computer is linked to can use a button an agent put on a question",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle"): "through Coral Hub only the account this computer is linked to can use a button an agent put on a question",
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/artifacts/{digest}/edit"):                     "through Coral Hub only the account this computer is linked to can edit a file",
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/artifacts/{digest}/edit/send"):                "through Coral Hub only the account this computer is linked to can send an edit to an agent",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/artifacts/{digest}/edit/send"):               "through Coral Hub only the account this computer is linked to can send an edit to an agent",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/artifacts/{digest}/edit"):                    "through Coral Hub only the account this computer is linked to can edit a file",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/operator-artifacts"):                         "through Coral Hub only the account this computer is linked to can share a file with an agent",
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/operator-artifacts/message"):                 "through Coral Hub only the account this computer is linked to can share a file with an agent",
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments/{id}/resolve"):                    textCommentsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments/{id}/reopen"):                     textCommentsOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/comments/lock"):                             textCommentsOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/comments/lock"):                          textCommentsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comments/{id}/send"):                       textCommentsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/comment-images"):                           textCommentsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/review-drafts"):                             draftsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/review-drafts"):                            draftsOwnerOnly,
	tunnel.OwnerRouteKey("PATCH", "/api/artifacts/{hex64}/review-drafts/{id}"):                      draftsOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/artifacts/{hex64}/review-drafts/{id}"):                     draftsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/artifacts/{hex64}/review-drafts/send"):                       draftsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/review-drafts/counts"):                                        draftsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/goal-images"):                                "through Coral Hub only the account this computer is linked to can add a picture to a goal",
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/versions"):                                  textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/series/{series}"):                                   textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/series/{series}/versions"):                          textArtifactsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/auto-sleep"):                            "through Coral Hub only the account this computer is linked to can turn an agent's auto-sleep off or on (#12111)",
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/dismiss-wait"):                          "through Coral Hub only the account this computer is linked to can dismiss an agent's wait (#11352)",
	tunnel.OwnerRouteKey("PUT", "/api/board/{project}/settings"):                                    "only the account this computer is linked to can change board settings through Coral Hub",
	tunnel.OwnerRouteKey("GET", tunnel.PromptInspectionPath):                                        "only the account this computer is linked to can read the prompts through Coral Hub",
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/cross-team/settings"):                         textHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/custom-models"):                                               textCustomModelsOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/custom-models"):                                               textCustomModelsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/custom-modes"):                                                textCustomModesOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/custom-modes"):                                                textCustomModesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/saved"):                                                       textSavedOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/saved/{id}/message"):                                          textSavedOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/saved"):                                                      textSavedOwnerOnly,
	tunnel.OwnerRouteKey("PATCH", "/api/saved/{id}"):                                                textSavedOwnerOnly,
	tunnel.OwnerRouteKey("DELETE", "/api/saved/{id}"):                                               textSavedOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/enable"):                          textHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/disable"):                         textHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/files/enable"):                    textHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/board/{project}/cross-team/files/disable"):                   textHubSwitchOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/dropbox/prepare"):                                            textHubDropboxOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/dropbox/push"):                                               textHubDropboxOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/dropbox/shared"):                                             textHubDropboxOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/hub-auto-accept"):                                            textHubAutoAcceptOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/activity"):                                          textActivityOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/efficiency"):                                        textAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/inbox-vs-chat"):                                     textAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/resource-queue"):                                    textAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/tasks"):                                             textAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/analytics/task-costs"):                                        textAnalyticsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/chief"):                                                       "through Coral Hub Chief is for the account this computer is linked to only (#11470)",
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/notices/pause"):                         textNoticesOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/sessions/live/{name}/notices/resume"):                        textNoticesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/operator-asks"):                                               textOperatorAsksOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/needs-you"):                                                   textNeedsYouOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/activity"):                                                    textActivityRecordOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/orchestrator-grant"):                          textOrchGrantOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/board/{project}/orchestrator-grant"):                          textOrchGrantOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/lifecycle-log"):                               textOrchGrantOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/artifacts/{hex64}/private"):                                   textArtifactPrivateOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/artifacts/{hex64}/private"):                                   textArtifactPrivateOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/guide-roster"):                                textGuideRosterOwnerOnly,
	tunnel.OwnerRouteKey("PUT", "/api/board/{project}/guide-roster"):                                textGuideRosterOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board-seats/foreign"):                                         textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/goal-requests"):                               textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/groups"):                                      textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/groups/{groupID}/members"):                    textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/messages/check"):                              textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/peek"):                                        textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/queue"):                                       textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/reminder"):                                    textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/waits"):                                       textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/board/{project}/waits/poll"):                                  textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/waiting-on-agent"):                                            textBoardReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/resources/{name}"):                                            textHubResourcesOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/search-access/log"):                                           textSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/sessions/live/{name}/waiting"):                                textSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/sessions/live/{sessionID}/agent-candidate"):                   textSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/sessions/resolve"):                                            textSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/teams/detail/{name}/uncommitted"):                             textSessionReadsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/tasks/runs"):                                                  textTaskRunsOwnerOnly,
	tunnel.OwnerRouteKey("GET", "/api/tasks/runs/{runID}"):                                          textTaskRunsOwnerOnly,
	tunnel.OwnerRouteKey("POST", "/api/scheduled/validate-cron"):                                    textCronCheckOwnerOnly,
}

// The class A reads of Hub parity batch A (#20257): the same decision (refuseNonOwner), one sentence for each kind of read.
const textBoardReadsOwnerOnly = "through Coral Hub a team's board reads (its queue, waits, groups, cross-team state and the like) are for the account this computer is linked to only (#20257)"
const textSessionReadsOwnerOnly = "through Coral Hub this read of an agent or a team's working folders is for the account this computer is linked to only (#20257)"
const textTaskRunsOwnerOnly = "through Coral Hub the task runs are for the account this computer is linked to only (#20257)"
const textCronCheckOwnerOnly = "through Coral Hub only the account this computer is linked to can check a cron expression (#20257)"

const textHubQueuesOwnerOnly = "through Coral Hub only the account this computer is linked to can read its queues"

const textHubResourcesOwnerOnly = "through Coral Hub only the account this computer is linked to can read its resource queue (#16140)"
const textSkillsOwnerOnly = "through Coral Hub only the account this computer is linked to can search the skills or attach one to an agent (#19430)"
const textNoticesOwnerOnly = "through Coral Hub pausing an agent's notices is for the account this computer is linked to only (#11387)"
const textActivityRecordOwnerOnly = "through Coral Hub the record of what the Operator did in Needs you is for the account this computer is linked to only (#12070)"
const textNeedsYouOwnerOnly = "through Coral Hub what is waiting for the Operator is for the account this computer is linked to only (#11596)"
const textOperatorAsksOwnerOnly = "through Coral Hub the questions asked of the Operator are for the account this computer is linked to only (#11417)"
const textArtifactPrivateOwnerOnly = "through Coral Hub marking an artifact private to the manager is for the account this computer is linked to only (#11457)"
const textGuideRosterOwnerOnly = "through Coral Hub the guides' names on a board are for the account this computer is linked to only (#11457)"
const textOrchGrantOwnerOnly = "through Coral Hub what a board's orchestrator may do, and the log of it, are for the account this computer is linked to only (#11432)"
const textAnalyticsOwnerOnly = "through Coral Hub these Analytics numbers are for the account this computer is linked to only (coral-hub #261001)"
const textActivityOwnerOnly = "through Coral Hub the activity counts are for the account this computer is linked to only (#11225)"

const textCustomModesOwnerOnly = "through Coral Hub only the account this computer is linked to can add or change custom permission modes (#15950)"
const textCustomModelsOwnerOnly = "through Coral Hub only the account this computer is linked to can add or change custom models (#5996)"

const textStarOwnerOnly = "through Coral Hub only the account this computer is linked to can star an artifact (#9819)"
const textSavedOwnerOnly = "through Coral Hub the saved messages are for the account this computer is linked to only (#5753)"

const textHubAutoAcceptOwnerOnly = "through Coral Hub only the account this computer is linked to can turn Coral Hub auto-accept on or off; on this computer use Settings > Coral Hub and remote access"

const textHubDropboxOwnerOnly = "through Coral Hub only the account this computer is linked to can share a file to Dropbox (#16109)"

const draftsOwnerOnly = "through Coral Hub only the account this computer is linked to can keep review drafts (#21189)"

const textCommentsOwnerOnly = "through Coral Hub only the account this computer is linked to can comment on artifacts (#7052)"

const textArtifactsOwnerOnly = "through Coral Hub artifacts and pasted images are for the account this computer is linked to only"

// RefuseNonOwner is refuseNonOwner for a handler outside this package (Chief's state, #11470): the same check, in the route table's words.
func RefuseNonOwner(w http.ResponseWriter, r *http.Request) bool { return refuseNonOwner(w, r) }

// refuseNonOwner answers 403 owner_only, in the route's words, to a request that came through Coral Hub on a route the table marks owner-only from anyone but the owner, and says it did.
// Every owner-only handler calls it first; a request from this computer is refused only on the routes that are the Hub owner's alone (OwnerHubOnly). A route that is not in the table, or has no sentence, is refused in general words:
// the table is the truth and the check fails closed.
func refuseNonOwner(w http.ResponseWriter, r *http.Request) bool {
	if _, guide := guideOf(r); guide && tunnel.IsGuideRoute(r.Method, r.URL.Path) {
		return false // a guide on a route of the guide table (the guard let it through): the owner marker is not theirs and their reach is the table's; each of those routes does its own check of the board and the artifact (#11457)
	}
	pattern, mode := tunnel.OwnerRoute(r.Method, r.URL.Path)
	if !cloud.Tunneled(r) && !mode.RefusesLocal() {
		return false
	}
	if mode != tunnel.OwnerNone && !mode.Refuses() {
		return false // the handler decides what a non-owner gets on this route
	}
	if hubOwnerRequest(r).owner {
		return false
	}
	if ownerLabelMissingFor(r) {
		if adoptOwnerFromRequest(r) {
			return false // the person pressed Confirm owner a moment ago: this request is the one that was waited for, and it is served as the owner's (#6108)
		}
		// The hub says this is the owner, but this computer recorded no owner at enrolment (it was linked before Coral recorded one): say that, not "you are not the owner" (#6108).
		writeJSON(w, http.StatusForbidden, map[string]string{"code": ownerLabelMissingCode, "error": textOwnerLabelMissing})
		return true
	}
	text, ok := ownerRefusals[tunnel.OwnerRouteKey(r.Method, pattern)]
	if !ok {
		text = "through Coral Hub this is for the account this computer is linked to only"
	}
	writeJSON(w, http.StatusForbidden, map[string]string{"code": "owner_only", "error": text})
	return true
}

// adoptOwnerFromRequest is called by refuseNonOwner for a request that passed every owner check except the missing label (ownerLabelMissingFor): an owner-only route, the connector's own
// stamp, the owner marker and a hub user of the exact form. If the adoption is armed it is used up here, and when the connected hub is the enrolled one the request's hub user becomes the owner
// label; true means the label was recorded and the request goes on as the owner's. Only GET and HEAD adopt, and never while several hub accounts were stamped as the owner in the last hour.
func adoptOwnerFromRequest(r *http.Request) bool {
	if hubOwnerAdopt == nil || machineIsTeam(r.Context(), hubOwnerRecord) {
		return false // a team's machine has no person to adopt (#7061)
	}
	// Only a read can carry the adoption (a write is refused without using the arm up): a label recorded from a request that changes something would let that request act before anyone confirmed the account.
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	id := identifyOwner(r, hubOwnerLabel, hubOwnerRecord, &hubOwnerNoLabelLog)
	if !id.owner || !tunnel.ValidHubUser(id.pseudo) {
		return false
	}
	link := addedLinkIDOf(r.Context()) // "" for the enrollment's own link; an added link has its own arm and its own record (#20407)
	// More than one hub account was stamped as the owner in the last hour: there is no one account to trust, so nothing is adopted (and the arm stays for the person to see the answer). The stamps are the
	// first link's: an added link is one Hub's, and its arm is the Operator's own act for that link alone.
	if _, _, several := ownerCandidate(ownerNow()); several && link == "" {
		return false
	}
	if !takeOwnerArm(ownerNow(), link) {
		return false
	}
	if link != "" {
		return hubLinkAdopt != nil && hubLinkAdopt(r.Context(), link, id.pseudo)
	}
	return hubOwnerAdopt(r.Context(), id.pseudo)
}

// ownerLabelMissingCode is the refusal code of an owner-marked request to a machine that recorded no owner label (#6108); the dashboard says what to do about it.
const ownerLabelMissingCode = "owner_label_missing"

const textOwnerLabelMissing = "Coral Hub can't confirm you own this computer yet. On the computer, open Settings > Coral Hub and remote access and choose Confirm owner."

// ownerLabelMissingFor reports whether r is a stamped owner request refused only because no owner label is recorded: the stamp passes every owner check (identifyOwner), the label was read
// without an error and is empty. An unreadable record is not "missing": that stays a plain refusal.
func ownerLabelMissingFor(r *http.Request) bool {
	if hubOwnerLabel == nil || machineIsTeam(r.Context(), hubOwnerRecord) {
		return false
	}
	if !identifyOwner(r, hubOwnerLabel, hubOwnerRecord, &hubOwnerNoLabelLog).owner {
		return false
	}
	l, err := hubOwnerLabel(r.Context())
	return err == nil && l == ""
}

// ownerStamps remembers which hub users the Hub stamped as the owner on authentic requests in the last hour, so the person at this computer can be shown who it would record (#6108): never
// written to disk, and only the stamp's own form (hub-user-<8 hex>) is kept.
var ownerStamps = struct {
	sync.Mutex
	seen map[string]time.Time
}{seen: map[string]time.Time{}}

const (
	ownerStampWindow = time.Hour
	ownerStampsMax   = 4
)

func noteOwnerStamp(user string, now time.Time) {
	ownerStamps.Lock()
	defer ownerStamps.Unlock()
	for u, at := range ownerStamps.seen {
		if now.Sub(at) >= ownerStampWindow {
			delete(ownerStamps.seen, u)
		}
	}
	if _, ok := ownerStamps.seen[user]; !ok && len(ownerStamps.seen) >= ownerStampsMax {
		return // bounded: a hub that stamps many different owners is itself the answer, and no candidate is offered
	}
	ownerStamps.seen[user] = now
}

// ownerCandidate is the one hub user stamped as the owner in the last hour; several is true when more than one was, and then none is offered.
func ownerCandidate(now time.Time) (user string, at time.Time, several bool) {
	ownerStamps.Lock()
	defer ownerStamps.Unlock()
	for u, t := range ownerStamps.seen {
		if now.Sub(t) >= ownerStampWindow {
			continue
		}
		if user != "" {
			return "", time.Time{}, true
		}
		user, at = u, t
	}
	return user, at, false
}

// ownerSeveralClearsIn is how long until at most one account is left among the stamps of the last hour: the time until the second-newest stamp ages out of the window (a newer stamp from another account
// before then puts it off again). 0 when there are not several now.
func ownerSeveralClearsIn(now time.Time) time.Duration {
	ownerStamps.Lock()
	defer ownerStamps.Unlock()
	var live []time.Time
	for _, t := range ownerStamps.seen {
		if now.Sub(t) < ownerStampWindow {
			live = append(live, t)
		}
	}
	if len(live) < 2 {
		return 0
	}
	sort.Slice(live, func(i, j int) bool { return live[i].Before(live[j]) })
	return live[len(live)-2].Add(ownerStampWindow).Sub(now)
}

// identifyOwner runs the stamp and owner checks. It never trusts a header unless the request really came through the connector: the stamp must
// be the connector's own, the owner marker must be there once and be "owner", the hub user must have the stamp's form, and when the enrolment
// recorded the owner's label the user must equal it. An unreadable record is no owner.
//
// The machine's own record decides which rules apply, before any marker is read (#7061): a team's machine runs identifyTeamOwner and nothing else (the personal owner marker is not an owner there,
// whatever else the request carries), a personal one runs what follows, and a record that cannot be read or understood is no owner.
// stampedOwnerOf is identifyOwner for a caller that must see who the stamp says, before the label rules refuse it (the relink answer of the Hub update routes, #13258): the stamp checks stay in this file.
func stampedOwnerOf(r *http.Request, ownerUser func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) callerIdentity {
	return identifyOwner(r, ownerUser, record, noLabelLogged)
}

func identifyOwner(r *http.Request, ownerUser func(context.Context) (string, error), record func(context.Context) (string, string, error), noLabelLogged *sync.Once) callerIdentity {
	var id callerIdentity
	if !cloud.TunneledAuthentic(r) {
		return id
	}
	if u := r.Header.Get(tunnel.HubUserHeader); tunnel.ValidHubUser(u) && len(r.Header.Values(tunnel.HubUserHeader)) == 1 {
		id.pseudo = u
	}
	kind, org, rerr := ownerRecordWith(r.Context(), record)
	if rerr != nil {
		return id // fail closed: a record that cannot be read or understood is no owner
	}
	switch kind {
	case tunnel.OwnerKindTeam:
		return identifyTeamOwner(r, id, org)
	case tunnel.OwnerKindPersonal:
	default:
		return id // a kind this code does not know is no owner, never personal
	}
	roles := r.Header.Values(tunnel.HubRoleHeader)
	if len(roles) != 1 || roles[0] != tunnel.HubRoleOwner {
		return id
	}
	if id.pseudo == "" {
		return id
	}
	noteOwnerStamp(id.pseudo, ownerNow())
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
		id.owner = true
		return id
	}
	id.owner = subtle.ConstantTimeCompare([]byte(label), []byte(id.pseudo)) == 1
	return id
}

// identifyTeamOwner is identifyOwner for a team's machine (#7061): the request is the owner's when the connector's stamp carries the organisation this machine was enrolled to (compared as exact
// bytes, in constant time, with the record and never with anything the request chose), the person's role in it, owner or admin (a member, and any other word, is refused), their stable hub user id
// and the label they are shown by, each exactly once and exactly in its form. A stamp missing any part, or with a repeated header, is no owner. The personal owner marker is not read: the hub does not
// send it for a team's machine, and one that arrived would not make anyone its owner.
func identifyTeamOwner(r *http.Request, id callerIdentity, recorded string) callerIdentity {
	orgs, roles, uids := r.Header.Values(tunnel.HubOrgHeader), r.Header.Values(tunnel.HubTeamRoleHeader), r.Header.Values(tunnel.HubUserIDHeader)
	if len(orgs) != 1 || len(roles) != 1 || len(uids) != 1 || id.pseudo == "" {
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
	id.owner, id.team, id.org, id.hubUserID, id.teamOwner = true, true, recorded, uids[0], roles[0] == tunnel.HubTeamRoleOwner
	return id
}
