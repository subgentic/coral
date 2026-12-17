package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// #27312: the link a team launch writes. Its two teams may message each other with no switch turned on, messages only; the Operator's "off" and removing either entry end it; no request can set or drop the mark.

const (
	parentOrchSID = "dddd5555-0000-4000-8000-000000000005"
	childOrchSID  = "eeee6666-0000-4000-8000-000000000006"
)

// launchedEnv is two teams whose switches were never set, as a new team's are.
func launchedEnv(t *testing.T) *attachEnv {
	t.Helper()
	e := newAttachEnv(t, false)
	for name, sid := range map[string]string{"parent": parentOrchSID, "child": childOrchSID} {
		_, err := e.h.bs.Subscribe(context.Background(), name, "Orchestrator", "Orchestrator", "claude-"+sid, nil, "mentions")
		require.NoError(t, err)
	}
	return e
}

func (e *attachEnv) link() {
	e.t.Helper()
	if _, ok, err := e.h.bs.TeamParent(context.Background(), "child"); err == nil && !ok { // only a team the parent's launch reserved is linked (#27313)
		require.NoError(e.t, e.h.bs.ReserveTeamChild(context.Background(), "parent", "child", "seat", 5))
	}
	require.NoError(e.t, e.h.bs.LinkLaunchedTeams(context.Background(), "parent", "child", "Operator"))
}

func (e *attachEnv) marks(b string) (marked, total int) {
	e.t.Helper()
	s, err := e.h.bs.GetBoardSettings(context.Background(), b)
	require.NoError(e.t, err)
	for _, x := range s.CrossTeamAllowed {
		if x.Launched {
			marked++
		}
	}
	return marked, len(s.CrossTeamAllowed)
}

func TestALaunchLinkOpensMessagesBothWaysAndNothingElse(t *testing.T) {
	for name, listOn := range map[string]bool{"list off": false, "list in force": true} {
		t.Run(name, func(t *testing.T) {
			e := launchedEnv(t)
			e.enforced(listOn)
			code, _, _ := e.rawSend("parent", "child", parentOrchSID, "before")
			require.Equal(t, http.StatusForbidden, code, "two teams with nothing set cannot message each other")
			e.link()

			code, _, raw := e.rawSend("parent", "child", parentOrchSID, "the brief")
			assert.Equal(t, http.StatusOK, code, string(raw))
			code, _, raw = e.rawSend("child", "parent", childOrchSID, "done")
			assert.Equal(t, http.StatusOK, code, string(raw))

			// the pair only: neither team is opened to a third one
			code, _, _ = e.rawSend("alpha", "child", alphaOrchSID, "hi")
			assert.Equal(t, http.StatusForbidden, code, "a third team, though its own switch is on")
			code, _, _ = e.rawSend("child", "alpha", childOrchSID, "hi")
			assert.Equal(t, http.StatusForbidden, code)
			s, err := e.h.bs.GetBoardSettings(context.Background(), "child")
			require.NoError(t, err)
			assert.False(t, s.ExplicitMessagingOn(), "no switch was changed")
			assert.False(t, s.ExplicitFilesOn())
			require.Len(t, s.CrossTeamAllowed, 1)
			require.NotNil(t, s.CrossTeamAllowed[0].Files)
			assert.False(t, *s.CrossTeamAllowed[0].Files, "written with files off")

			// files: refused without both file switches, and still refused with them, because the link says no files
			link := e.upload(parentOrchSID, "a file")
			code, out := e.send("parent", "child", parentOrchSID, link)
			assert.Equal(t, http.StatusForbidden, code, out)
			for _, b := range []string{"parent", "child"} {
				_, err := e.h.bs.UpdateBoardSettings(context.Background(), b, board.BoardSettingsUpdate{CrossTeamArtifacts: ptrBool(true)})
				require.NoError(t, err)
			}
			code, out = e.send("parent", "child", parentOrchSID, link)
			assert.Equal(t, http.StatusForbidden, code, out)
			assert.Equal(t, "link_files_off", out["code"])
		})
	}
}

func TestTheOperatorsOffAndRemovingEitherEntryEndALaunchLink(t *testing.T) {
	for name, listOn := range map[string]bool{"list off": false, "list in force": true} {
		for _, off := range []string{"parent", "child"} {
			t.Run(name+", "+off+" off", func(t *testing.T) {
				e := launchedEnv(t)
				e.enforced(listOn)
				e.link()
				_, err := e.h.bs.UpdateBoardSettings(context.Background(), off, board.BoardSettingsUpdate{CrossTeamMessaging: ptrBool(false)})
				require.NoError(t, err)
				code, _, _ := e.rawSend("parent", "child", parentOrchSID, "x")
				assert.Equal(t, http.StatusForbidden, code)
				code, _, _ = e.rawSend("child", "parent", childOrchSID, "x")
				assert.Equal(t, http.StatusForbidden, code)
			})
		}
		for _, removed := range []string{"parent", "child"} {
			t.Run(name+", "+removed+"'s entry removed", func(t *testing.T) {
				e := launchedEnv(t)
				e.enforced(listOn)
				e.link()
				e.setList(removed)
				code, _, _ := e.rawSend("parent", "child", parentOrchSID, "x")
				assert.Equal(t, http.StatusForbidden, code)
				code, _, _ = e.rawSend("child", "parent", childOrchSID, "x")
				assert.Equal(t, http.StatusForbidden, code)
			})
		}
	}
}

func TestNoRequestSetsOrDropsTheLaunchMark(t *testing.T) {
	e := launchedEnv(t)
	put := func(b string, list []board.AllowedSender) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"subscriber_id": "Operator", "cross_team_allowed": list})
		req, err := http.NewRequest(http.MethodPut, e.url+"/api/board/"+b+"/settings", bytes.NewReader(body))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Test-Operator", "1")
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusOK, resp.StatusCode)
	}
	forged := []board.AllowedSender{{Server: board.LocalServer, CrossTeamID: e.idOf("child"), Launched: true}}

	// forged on a list that had no entry, then on the other team: still not a pair
	put("parent", forged)
	put("child", []board.AllowedSender{{Server: board.LocalServer, CrossTeamID: e.idOf("parent"), Launched: true}})
	marked, total := e.marks("parent")
	assert.Equal(t, []int{0, 1}, []int{marked, total}, "the request's mark is dropped")
	code, _, _ := e.rawSend("parent", "child", parentOrchSID, "x")
	assert.Equal(t, http.StatusForbidden, code)
	// nor through the store's own whole-list save, nor through the link command's edit
	e.setList("parent", forged...)
	marked, _ = e.marks("parent")
	assert.Zero(t, marked)
	_, err := e.h.bs.ApplyLocalLinks(context.Background(), []board.LocalLinkEdit{{Target: "alpha", Sender: board.AllowedSender{CrossTeamID: e.idOf("beta"), Launched: true}}}, map[string]string{})
	require.NoError(t, err)
	marked, total = e.marks("alpha")
	assert.Equal(t, []int{0, 1}, []int{marked, total}, "a linked entry is never marked")

	// the real link: a save that sends the list back without the mark keeps it
	e.setList("parent")
	e.setList("child")
	e.link()
	put("parent", []board.AllowedSender{{Server: board.LocalServer, CrossTeamID: e.idOf("child")}})
	marked, _ = e.marks("parent")
	assert.Equal(t, 1, marked, "kept from the stored entry")
	// coral-board link on the same entry (the Operator turning files on) keeps it too
	on := true
	_, err = e.h.bs.ApplyLocalLinks(context.Background(), []board.LocalLinkEdit{{Target: "parent", Sender: board.AllowedSender{CrossTeamID: e.idOf("child"), Files: &on}}}, map[string]string{})
	require.NoError(t, err)
	marked, _ = e.marks("parent")
	assert.Equal(t, 1, marked)
	// removed and added again: no mark
	put("parent", []board.AllowedSender{})
	put("parent", forged)
	marked, total = e.marks("parent")
	assert.Equal(t, []int{0, 1}, []int{marked, total})
}

// The mark opens messages only: a goal request between the two still needs the switches, and the link is logged on both teams.
func TestALaunchLinkOpensNoGoalRequestAndIsLogged(t *testing.T) {
	e := launchedEnv(t)
	e.link()
	_, refused := e.h.crossTeamRecipients(context.Background(), "parent", "child", "", false)
	assert.NotNil(t, refused, "what a goal request asks")
	for _, b := range []string{"parent", "child"} {
		rows, err := e.h.bs.ListLog(context.Background(), b)
		require.NoError(t, err)
		require.Len(t, rows, 1, b)
		assert.Len(t, rows[0].Added, 1, b)
	}
	assert.Error(t, e.h.bs.LinkLaunchedTeams(context.Background(), "parent", "no-such-team", "Operator"))
	assert.Error(t, e.h.bs.LinkLaunchedTeams(context.Background(), "parent", "parent", "Operator"))
}

// #27313 (Security's note on #27312): a launch link is written only between a team and one its own launch reserved, never between two teams that already existed.
func TestALaunchLinkNeedsTheLaunchRecord(t *testing.T) {
	e := launchedEnv(t)
	ctx := context.Background()
	err := e.h.bs.LinkLaunchedTeams(ctx, "parent", "child", "Operator")
	assert.ErrorIs(t, err, board.ErrNotLaunchedTeam, "no record")
	require.NoError(t, e.h.bs.ReserveTeamChild(ctx, "child", "parent", "seat", 5))
	err = e.h.bs.LinkLaunchedTeams(ctx, "parent", "child", "Operator")
	assert.ErrorIs(t, err, board.ErrNotLaunchedTeam, "the record is the other way round")
	for _, b := range []string{"parent", "child"} {
		_, total := e.marks(b)
		assert.Zero(t, total, "nothing was written on %s", b)
	}
}
