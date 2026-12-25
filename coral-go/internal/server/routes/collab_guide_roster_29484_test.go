package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
)

// Task #29484 (Hub #380020): a server collaborator's save of the guides' names must name the roster it replaces. Without If-Match it is 428 precondition_required with the current revision;
// with a stale one 412 stale_revision; with the current one it is saved. A refused save writes, tells and records nothing. The owner's save without If-Match is as before.
func TestACollaboratorsRosterSaveMustNameTheRevision(t *testing.T) {
	h, router := rosterEnv(t)
	ctx := context.Background()
	ada := map[string]string{"hub-user-aaaa1111": "Ada"}
	_, err := h.bs.SetGuideRoster(ctx, "gr", ada)
	require.NoError(t, err)
	rev1 := board.GuideRosterRevision(ada)
	require.Regexp(t, `^[0-9a-f]{64}$`, rev1)

	untouched := func(want map[string]string, why string) {
		t.Helper()
		stored, err := h.bs.GetGuideRoster(ctx, "gr")
		require.NoError(t, err)
		assert.Equal(t, want, stored, why)
		h.bs.FlushSettingsNotice(ctx, "gr")
		assert.Empty(t, settingsNotices(t, h.bs, "gr"), why)
		assert.Empty(t, collabActivityRows(t, h.bs), why)
	}
	refusal := func(body []byte) map[string]string {
		t.Helper()
		var out map[string]string
		require.NoError(t, json.Unmarshal(body, &out), string(body))
		return out
	}

	// missing If-Match: 428, the current revision and nothing else, whatever the body is (it is not read)
	for name, body := range map[string]string{
		"a good roster": `{"roster":{"hub-user-aaaa1111":"Mallory"}}`,
		"an empty one":  `{"roster":{}}`,
		"a bad body":    `{"roster":{"Operator":"@Lead"}}`,
		"not JSON":      `roster`,
	} {
		w := hubCall(t, router, collabReq(t, "PUT", rosterPath, collabOne), body)
		require.Equal(t, http.StatusPreconditionRequired, w.Code, name+": "+w.Body.String())
		assert.Equal(t, map[string]string{"error": "precondition_required", "revision": rev1}, refusal(w.Body.Bytes()), name+": exactly these two")
		assert.Equal(t, `"`+rev1+`"`, w.Header().Get("ETag"), name)
		assert.NotContains(t, w.Body.String(), "Ada", name)
		assert.NotContains(t, w.Body.String(), "hub-user-", name)
		untouched(ada, name)
	}
	// an empty header value is a malformed If-Match, not a missing one
	empty := collabReq(t, "PUT", rosterPath, collabOne)
	empty.Header.Set("If-Match", "")
	w := hubCall(t, router, empty, `{"roster":{}}`)
	assert.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
	untouched(ada, "an empty If-Match")

	// stale If-Match: 412 with the current revision, nothing written
	stale := collabReq(t, "PUT", rosterPath, collabOne)
	stale.Header.Set("If-Match", `"`+board.GuideRosterRevision(map[string]string{"hub-user-aaaa1111": "Grace"})+`"`)
	w = hubCall(t, router, stale, `{"roster":{"hub-user-aaaa1111":"Mallory"}}`)
	require.Equal(t, http.StatusPreconditionFailed, w.Code, w.Body.String())
	assert.Equal(t, map[string]string{"error": "stale_revision", "revision": rev1}, refusal(w.Body.Bytes()), "exactly these two")
	assert.Equal(t, `"`+rev1+`"`, w.Header().Get("ETag"))
	untouched(ada, "a stale If-Match")

	// matching If-Match: saved, told and recorded as the collaborator's
	match := collabReq(t, "PUT", rosterPath, collabOne)
	match.Header.Set("If-Match", `"`+rev1+`"`)
	w = hubCall(t, router, match, `{"roster":{"hub-user-aaaa1111":"Linus"}}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	linus := map[string]string{"hub-user-aaaa1111": "Linus"}
	assert.Equal(t, linus, rosterOf(t, w.Body.Bytes()))
	assert.Equal(t, `"`+board.GuideRosterRevision(linus)+`"`, w.Header().Get("ETag"))
	stored, err := h.bs.GetGuideRoster(ctx, "gr")
	require.NoError(t, err)
	assert.Equal(t, linus, stored)
	h.bs.FlushSettingsNotice(ctx, "gr")
	told := settingsNotices(t, h.bs, "gr")
	require.Len(t, told, 1)
	assert.Contains(t, told[0], "collab:"+collabOne)
	require.Len(t, collabActivityRows(t, h.bs), 1)

	// the same revision again is now stale: the collaborator's own earlier read does not save twice
	again := collabReq(t, "PUT", rosterPath, collabOne)
	again.Header.Set("If-Match", `"`+rev1+`"`)
	w = hubCall(t, router, again, `{"roster":{}}`)
	assert.Equal(t, http.StatusPreconditionFailed, w.Code, w.Body.String())

	// the owner through the Hub without If-Match: saved as before
	w = hubCall(t, router, hubReq(t, "PUT", rosterPath, "owner", "hub-user-1234abcd"), `{"roster":{}}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	stored, err = h.bs.GetGuideRoster(ctx, "gr")
	require.NoError(t, err)
	assert.Empty(t, stored)
	require.Len(t, collabActivityRows(t, h.bs), 1, "the owner's save is no collaborator row")
}
