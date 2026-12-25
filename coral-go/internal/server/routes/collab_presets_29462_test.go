package routes

import (
	"context"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

func presetByID(t *testing.T, bs *board.Store, id string) board.WorkflowPreset {
	t.Helper()
	presets, err := bs.ListWorkflowPresets(context.Background(), "wm")
	require.NoError(t, err)
	for _, p := range presets {
		if p.ID == id {
			return p
		}
	}
	t.Fatalf("no preset %q", id)
	return board.WorkflowPreset{}
}

// Task #29462: a stamped collaborator creates, edits and resets presets; each is stored under collab:<id>, told to the team as theirs, and is a row of the Operator's Activity.
func TestACollaboratorsPresetIsStoredUnderTheirNameAndRecorded(t *testing.T) {
	holdSettingsNotices(t)
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "wm", "Lead", "Orchestrator", "", nil, "all")
	require.NoError(t, err)
	router := collabBoardRouter(h)
	_, err = h.bs.SaveWorkflowPreset(ctx, "wm", "mine", "Mine", "The owner's preset", true)
	require.NoError(t, err)
	require.Equal(t, "", presetByID(t, h.bs, "mine").Author)

	w := hubCall(t, router, collabReq(t, "POST", "/api/board/wm/working-mode/presets", collabOne), `{"id":"theirs","name":"Theirs","instructions":"Review every change"}`)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), `"author":"collab:`+collabOne+`"`)
	assert.Equal(t, "collab:"+collabOne, presetByID(t, h.bs, "theirs").Author)

	w = hubCall(t, router, collabReq(t, "PUT", "/api/board/wm/working-mode/presets/mine", collabOne), `{"name":"Mine","instructions":"Rewritten by them"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, "collab:"+collabOne, presetByID(t, h.bs, "mine").Author, "their edit of the owner's text is theirs from then on")

	w = hubCall(t, router, collabReq(t, "PUT", "/api/board/wm/working-mode/presets/worktrees", collabOne), `{"instructions":"Their worktrees"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	wt := presetByID(t, h.bs, "worktrees")
	assert.True(t, wt.Overridden)
	assert.Equal(t, "collab:"+collabOne, wt.Author)

	w = hubCall(t, router, collabReq(t, "POST", "/api/board/wm/working-mode/presets/worktrees/reset", collabOne), `{}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	wt = presetByID(t, h.bs, "worktrees")
	assert.False(t, wt.Overridden)
	assert.Equal(t, "", wt.Author, "a reset removes the stored text and its author")

	h.bs.FlushSettingsNotice(ctx, "wm")
	told := settingsNotices(t, h.bs, "wm")
	require.NotEmpty(t, told)
	assert.Contains(t, told[0], "collab:"+collabOne)
	assert.NotContains(t, told[0], "The Operator")
	rows := collabActivityRows(t, h.bs)
	require.Len(t, rows, 4)
	for _, row := range rows {
		assert.Equal(t, "collab:"+collabOne, row.Actor)
		assert.Equal(t, board.ActCollabAction, row.Action)
		assert.Equal(t, "working_mode_preset", row.ItemKind)
	}
}

// The owner's writes are unchanged: no author, no collaborator row; a later owner edit takes a collaborator's preset back.
func TestTheOwnersPresetWriteIsUnchangedAndClearsACollaboratorsAuthor(t *testing.T) {
	holdSettingsNotices(t)
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "wm", "Lead", "Orchestrator", "", nil, "all")
	require.NoError(t, err)
	router := collabBoardRouter(h)
	owner := func(method, path string) *http.Request { return hubReq(t, method, path, "owner", "hub-user-1234abcd") }

	w := hubCall(t, router, owner("POST", "/api/board/wm/working-mode/presets"), `{"id":"owners","name":"Owner's","instructions":"Review every change"}`)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	assert.NotContains(t, w.Body.String(), "author")
	w = hubCall(t, router, collabReq(t, "PUT", "/api/board/wm/working-mode/presets/owners", collabOne), `{"name":"Owner's","instructions":"Theirs now"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Equal(t, "collab:"+collabOne, presetByID(t, h.bs, "owners").Author)
	w = hubCall(t, router, owner("PUT", "/api/board/wm/working-mode/presets/owners"), `{"name":"Owner's","instructions":"Back with the owner"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, "", presetByID(t, h.bs, "owners").Author)
	assert.Len(t, collabActivityRows(t, h.bs), 1, "only the collaborator's write is a collaborator row")
}

// An ordinary Hub guest (no collaborator stamp: what a revoked stream becomes) is refused 403 owner_only on all three routes and nothing is stored, told or recorded.
func TestAnOrdinaryGuestWritesNoPreset(t *testing.T) {
	holdSettingsNotices(t)
	withLabel(t, "hub-user-1234abcd", nil)
	_, h := setupBoardTestServer(t)
	ctx := context.Background()
	_, err := h.bs.Subscribe(ctx, "wm", "Lead", "Orchestrator", "", nil, "all")
	require.NoError(t, err)
	router := collabBoardRouter(h)
	_, err = h.bs.SaveWorkflowPreset(ctx, "wm", "mine", "Mine", "The owner's preset", true)
	require.NoError(t, err)
	for name, c := range map[string]struct{ method, path, body string }{
		"create": {"POST", "/api/board/wm/working-mode/presets", `{"id":"theirs","name":"Theirs","instructions":"x"}`},
		"edit":   {"PUT", "/api/board/wm/working-mode/presets/mine", `{"name":"Mine","instructions":"x"}`},
		"reset":  {"POST", "/api/board/wm/working-mode/presets/worktrees/reset", `{}`},
	} {
		w := hubCall(t, router, hubReq(t, c.method, c.path, "", "hub-user-9999ffff"), c.body)
		require.Equal(t, http.StatusForbidden, w.Code, name+": "+w.Body.String())
		assert.Contains(t, w.Body.String(), "owner_only", name)
	}
	assert.Equal(t, "The owner's preset", presetByID(t, h.bs, "mine").Instructions)
	assert.False(t, presetByID(t, h.bs, "worktrees").Overridden)
	h.bs.FlushSettingsNotice(ctx, "wm")
	assert.Empty(t, settingsNotices(t, h.bs, "wm"))
	assert.Empty(t, collabActivityRows(t, h.bs))
}
