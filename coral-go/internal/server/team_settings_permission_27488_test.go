package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/pkg/tunnel"
)

// #27488: of everyone who can send a request through Coral Hub, only the owner and a person with a live full grant may change a team's settings. Design v2's nine cases, and the ways the second stops being true.
func TestOnlyTheOwnerAndALiveFullGrantMayChangeTeamSettings(t *testing.T) {
	board.AllowMemberGatesForTest(t)
	ctx := context.Background()
	bs := guardStore(t)
	const owner = "hub-user-0000aaaa"
	routes.SetHubOwnerLabel(func(context.Context) (string, error) { return owner, nil })
	routes.SetHubOwnerRecord(func(context.Context) (string, string, error) { return tunnel.OwnerKindPersonal, "", nil })

	cp := &guardCap{}
	cp.set(tunnel.TierLaunch)
	var later time.Duration
	routes.SetTeamSettingsGrant(teamSettingsGrant(bs, cp.get, func() time.Time { return time.Now().Add(later) }))

	person := func(user string, edit func(*http.Request)) *http.Request {
		r := httptest.NewRequest(http.MethodPut, "/api/board/team1/review-size", nil)
		r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret())
		r.Header.Set(tunnel.HubUserHeader, user)
		r = r.WithContext(cloud.WithVia(r.Context(), cloud.Via{LinkID: guardLink, HubUser: user}))
		if edit != nil {
			edit(r)
		}
		return r
	}
	may := func(r *http.Request, boardID string) bool {
		_, ok := routes.MayChangeTeamSettings(r, boardID)
		return ok
	}
	grant := func(user, level string) *board.MemberGrant {
		g, err := bs.CreateMemberGrant(ctx, guardGrant(user, level))
		require.NoError(t, err)
		return g
	}

	// 1, the owner.
	who, ok := routes.MayChangeTeamSettings(person(owner, func(r *http.Request) { r.Header.Set(tunnel.HubRoleHeader, tunnel.HubRoleOwner) }), "team1")
	assert.True(t, ok)
	assert.Equal(t, routes.TeamSettingsCaller{Owner: true}, who)

	// 2, a live full grant.
	const member = "hub-user-bbbb2222"
	assert.False(t, may(person(member, nil), "team1"), "no grant yet: never having had one is not access")
	full := grant(member, board.MemberLevelFull)
	who, ok = routes.MayChangeTeamSettings(person(member, nil), "team1")
	assert.True(t, ok)
	assert.Equal(t, routes.TeamSettingsCaller{GrantID: full.GrantID, HubUser: member}, who)

	// 3, expired.
	later = 30 * 24 * time.Hour
	assert.False(t, may(person(member, nil), "team1"), "expired")
	later = 0

	// 4, wrong board: not a team of this computer.
	assert.False(t, may(person(member, nil), "team-elsewhere"))
	assert.False(t, may(person(member, nil), ""))

	// 5, a forged stamp, with the grant live.
	assert.False(t, may(person(member, func(r *http.Request) { r.Header.Set(tunnel.ViaHeader, cloud.ViaSecret()+"x") }), "team1"), "forged stamp")
	assert.False(t, may(person(member, func(r *http.Request) { r.Header.Del(tunnel.ViaHeader) }), "team1"), "this computer's own request")

	// 6, a guide, even one whose label holds a full grant.
	assert.False(t, may(person(member, func(r *http.Request) {
		r.Header.Set(tunnel.HubRoleHeader, "guide")
		r.Header.Set(tunnel.HubGuideBoardHeader, "1")
		r.Header.Set(tunnel.HubGuideLabelHeader, member)
		r.Header.Set(tunnel.HubGuideSinceHeader, "2026-10-31T07:00:00Z")
		_, isGuide := cloud.GuideCaller(r)
		require.True(t, isGuide, "the stamp is a well formed guide's")
	}), "team1"), "guide")

	// The Hub's words are not evidence: an owner marker on another account, and a user header that names the member.
	assert.False(t, may(person("hub-user-cccc3333", func(r *http.Request) {
		r.Header.Set(tunnel.HubRoleHeader, tunnel.HubRoleOwner)
		r.Header.Set(tunnel.HubUserHeader, member)
	}), "team1"))

	// The link's cap now, and the link itself.
	cp.set(tunnel.TierInteract)
	assert.False(t, may(person(member, nil), "team1"), "the link is capped below launch")
	cp.set(tunnel.Mode(-1))
	assert.False(t, may(person(member, nil), "team1"), "the link is gone")
	cp.set(tunnel.TierLaunch)

	// 7, revoked.
	require.True(t, may(person(member, nil), "team1"))
	_, err := bs.RevokeMemberGrant(ctx, full.GrantID, time.Now())
	require.NoError(t, err)
	assert.False(t, may(person(member, nil), "team1"), "revoked")

	// 8, view only: a view grant on this very team, and a request the guard marked View-only.
	const viewer = "hub-user-dddd4444"
	grant(viewer, board.MemberLevelView)
	assert.False(t, may(person(viewer, nil), "team1"), "view grant")
	grant(member, board.MemberLevelFull)
	assert.False(t, may(person(member, func(r *http.Request) { *r = *r.WithContext(cloud.WithViewOnly(r.Context())) }), "team1"), "marked view-only")

	// 9, no grant.
	assert.False(t, may(person("hub-user-eeee5555", nil), "team1"), "no grant")

	// Unwired, only the owner passes.
	routes.SetTeamSettingsGrant(nil)
	assert.False(t, may(person(member, nil), "team1"))

	rec := httptest.NewRecorder()
	routes.RefuseTeamSettings(rec)
	assert.Equal(t, http.StatusForbidden, rec.Code)
	assert.Contains(t, rec.Body.String(), `"code":"member_grant_ended"`)
}
