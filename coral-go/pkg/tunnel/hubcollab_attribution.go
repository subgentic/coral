package tunnel

import "net/http"

// CollabAttribution is one route of the matrix behind "server_collab_controls_actor/1" (task #29516): a write a server collaborator can make whose record names them, "collab:<id>", never the Operator.
// Pattern is the route table's own pattern (parameter names as the table spells them).
type CollabAttribution struct {
	Group           string // CollabGroupControls (task #29395) or CollabGroupStoredAuthor (task #29459)
	Method, Pattern string
	Tier            Tier
	Mode            OwnerMode // how the route is an owner route: the machine refuses nobody on OwnerSees, and refuses a non-owner on OwnerRefuse
}

const (
	// CollabGroupControls: the agent and team controls of task #29395, each a row of the Operator's Activity under collab:<id> (OwnerSees, at the tier it had at v2.2.6).
	CollabGroupControls = "29395"
	// CollabGroupStoredAuthor: the writes of task #29459 whose stored author, uploader, sender, closer or asker is collab:<id> (artifact edit and Send, review question, ask close, claim and settle, goal edit line).
	CollabGroupStoredAuthor = "29459"
)

// CollabAttributionMatrix is the exact list "server_collab_controls_actor/1" stands for. A route is added here, with its tests, before a build says more than this list; a test pins every row against the
// route table, the collaborator stamp, the router's CollabAction wrappers and the stored-author tests, so the capability cannot drift from what the Coral records.
var CollabAttributionMatrix = []CollabAttribution{
	// the controls of task #29395: Activity rows under collab:<id>
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{name}/keys", TierInteract, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{name}/auto-accept/disable", TierInteract, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{id}/archive", TierInteract, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{id}/unarchive", TierInteract, OwnerSees},
	{CollabGroupControls, http.MethodPut, "/api/sessions/live/{name}/display-name", TierInteract, OwnerSees},
	{CollabGroupControls, http.MethodPut, "/api/sessions/live/{name}/icon", TierInteract, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{name}/auto-accept/enable", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{name}/resume", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{name}/restart", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{name}/model", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{id}/wake", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/team/{board}/wake", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/wake-all", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/board/{project}/resume", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/{id}/sleep", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/team/{board}/sleep", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/sessions/live/sleep-all", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/board/{project}/pause", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodPost, "/api/board/{project}/archive", TierLaunch, OwnerSees},
	{CollabGroupControls, http.MethodDelete, "/api/board/{project}/archive", TierLaunch, OwnerSees},
	// the stored-author writes of task #29459
	{CollabGroupStoredAuthor, http.MethodPost, "/api/board/{project}/artifacts/{digest}/edit", TierInteract, OwnerRefuse},
	{CollabGroupStoredAuthor, http.MethodPost, "/api/board/{project}/artifacts/{digest}/edit/send", TierInteract, OwnerRefuse},
	{CollabGroupStoredAuthor, http.MethodPut, "/api/board/{project}/artifacts/{id}/review", TierInteract, OwnerRefuse},
	{CollabGroupStoredAuthor, http.MethodPost, "/api/board/{project}/asks/{messageID}/close", TierInteract, OwnerRefuse},
	{CollabGroupStoredAuthor, http.MethodPost, "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/claim", TierInteract, OwnerRefuse},
	{CollabGroupStoredAuthor, http.MethodPost, "/api/board/{project}/asks/{messageID}/buttons/{buttonID}/settle", TierInteract, OwnerRefuse},
	{CollabGroupStoredAuthor, http.MethodPatch, "/api/board/{project}/goals/{id}", TierInteract, OwnerSees},
}
