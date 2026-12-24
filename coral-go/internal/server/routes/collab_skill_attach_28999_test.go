package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/board/boardtest"
	"github.com/subgentic/coral/internal/store"
)

// Task #28999 (Security's condition on task #28710, where this route was "untraced, so closed until read"): a server collaborator's attach of an approved skill to a running agent is the
// collaborator's. The skills access log names them (actor_kind collaborator, actor collab:<id>), never "operator", and the Operator's Activity has a row under collab:<id>. The owner's attach,
// through the same Hub, is logged as the Operator's and writes no collaborator row; a skill that is not approved is refused to a collaborator and leaves nothing.
func TestACollaboratorsSkillAttachIsLoggedAndRecordedAsTheirs(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	e := newSkillsEnv(t)
	bs, err := boardtest.Open(filepath.Join(t.TempDir(), "board.db"))
	require.NoError(t, err)
	t.Cleanup(func() { bs.Close() })
	e.h.SetActivity(bs)
	ctx := context.Background()
	e.liveAgent("sid-a")
	e.liveAgent("sid-b")
	sk := e.approved("release-notes", "Writes release notes.", 1)
	send := func(base *http.Request, skill string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", base.URL.String(), strings.NewReader(attachBody(skill)))
		req.Header = base.Header.Clone()
		req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, callerHub))
		w := httptest.NewRecorder()
		e.router.ServeHTTP(w, req)
		return w
	}
	attaches := func() []store.SkillLogEntry {
		log, err := e.ss.SkillLog(ctx, 100)
		require.NoError(t, err)
		var out []store.SkillLogEntry
		for _, l := range log {
			if l.Event == "attach" {
				out = append(out, l)
			}
		}
		return out
	}

	// refused: not an approved skill
	w := send(collabReq(t, "POST", e.attachPath("sid-a"), collabOne), strings.Repeat("0", 32))
	require.Equal(t, http.StatusConflict, w.Code, w.Body.String())
	assert.Empty(t, attaches())
	assert.Empty(t, collabActivityRows(t, bs))

	w = send(collabReq(t, "POST", e.attachPath("sid-a"), collabOne), sk.ID)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	have, err := e.ss.AttachedSkills(ctx, "sid-a")
	require.NoError(t, err)
	require.Len(t, have, 1, "the skill is attached")
	log := attaches()
	require.Len(t, log, 1)
	assert.Equal(t, "collaborator", log[0].ActorKind)
	assert.Equal(t, "collab:"+collabOne, log[0].Actor, "never \"operator\"")
	assert.Equal(t, sk.ID, log[0].SkillID)
	rows := collabActivityRows(t, bs)
	require.Len(t, rows, 1)
	assert.Equal(t, "collab:"+collabOne, rows[0].Actor)
	assert.Equal(t, board.ActCollabAction, rows[0].Action)
	assert.Equal(t, "attach_skill", rows[0].ItemKind)
	assert.Equal(t, sk.ID, rows[0].ItemID)
	assert.Equal(t, sk.Digest, rows[0].Version, "the digest attached")
	assert.Equal(t, "hub", rows[0].Source)

	// a second attach of the same skill changes nothing and adds no record
	w = send(collabReq(t, "POST", e.attachPath("sid-a"), collabOne), sk.ID)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Len(t, attaches(), 1)
	assert.Len(t, collabActivityRows(t, bs), 1)

	// the owner through the same Hub: the Operator's attach, no collaborator row
	w = send(hubReq(t, "POST", e.attachPath("sid-b"), "owner", "hub-user-1234abcd"), sk.ID)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	log = attaches()
	require.Len(t, log, 2)
	for _, l := range log {
		if l.Actor != "collab:"+collabOne {
			assert.Equal(t, store.PublisherOperator, l.ActorKind)
			assert.Equal(t, "operator", l.Actor)
		}
	}
	assert.Len(t, collabActivityRows(t, bs), 1, "the owner's attach adds no collaborator row")
}
