package routes

import (
	"context"
	"log/slog"
	"net/http"
	"sync/atomic"

	"github.com/subgentic/coral/internal/cloud"
)

// Who may change a team's settings through Coral Hub (#27488, Security design v2 for #27339 and #27343): the Hub owner, and a Hub person who holds a live full grant that the owner's device signed and this
// computer stores (board member_grant). The Hub's tier, the Hub's user header, the link's person label and the bare tunnel stamp are never evidence.

// TeamSettingsGrantCheck reads, now, whether the person behind a link holds the live grant a team setting of this board needs, and names that grant. Any read error is a no.
type TeamSettingsGrantCheck func(ctx context.Context, v cloud.Via, boardID string) (grantID string, ok bool)

var teamSettingsGrant atomic.Pointer[TeamSettingsGrantCheck]

// SetTeamSettingsGrant wires the grant check (the server's, which reuses the member grant guard's decision). Unwired, only the owner passes.
func SetTeamSettingsGrant(f TeamSettingsGrantCheck) { teamSettingsGrant.Store(&f) }

// TeamSettingsCaller is who was let through: the owner, or a person by their grant (for the audit line and the board notice of a change; neither field is a name or an email).
type TeamSettingsCaller struct {
	Owner   bool
	GrantID string
	HubUser string
}

// MayChangeTeamSettings decides one request that came through Coral Hub for one team, named by its board id. It admits nothing else: a request of this computer's own dashboard is not its business (it answers
// no), so a handler keeps its local check and asks this only for a tunneled request. Nothing is cached. On no, the handler answers with RefuseTeamSettings.
func MayChangeTeamSettings(r *http.Request, boardID string) (TeamSettingsCaller, bool) {
	if hubOwnerRequest(r).Owner {
		return TeamSettingsCaller{Owner: true}, true
	}
	if !cloud.TunneledAuthentic(r) {
		return TeamSettingsCaller{}, false
	}
	if _, guide := guideOf(r); guide || cloud.ViewOnlyFrom(r.Context()) {
		return TeamSettingsCaller{}, false
	}
	v, ok := cloud.ViaFrom(r.Context())
	if !ok || v.LinkID == "" || !hubUserRe.MatchString(v.HubUser) || boardID == "" {
		return TeamSettingsCaller{}, false
	}
	check := teamSettingsGrant.Load()
	if check == nil || *check == nil {
		return TeamSettingsCaller{}, false
	}
	grantID, ok := (*check)(r.Context(), v, boardID)
	slog.Info("[cloud] a Hub person asked for a team setting", "allowed", ok, "grant", grantID, "user", v.HubUser, "link", v.LinkID, "board", boardID, "method", r.Method, "path", r.URL.Path)
	if !ok || grantID == "" {
		return TeamSettingsCaller{}, false
	}
	return TeamSettingsCaller{GrantID: grantID, HubUser: v.HubUser}, true
}

// RefuseTeamSettings is the answer to a no: one closed code, no detail about why.
func RefuseTeamSettings(w http.ResponseWriter) {
	writeJSON(w, http.StatusForbidden, map[string]any{"error": "the access you were given does not include this", "code": "member_grant_ended"})
}
