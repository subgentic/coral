package routes

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26577: group_order is stored via PUT /api/settings as a JSON list of team keys,
// rejects non-list values and payloads over the list size cap without clobbering the prior order.
func TestGroupOrderSettingPersistenceAndCap(t *testing.T) {
	put, stored := settingsClient(t)
	gotOrder := func() string {
		s, ok := stored()["group_order"].(string)
		require.True(t, ok, "group_order must be stored as a JSON list string")
		return s
	}

	initial := `["beta","alpha","gamma"]`
	body, err := json.Marshal(map[string]string{"group_order": initial})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, put(string(body)))
	assert.JSONEq(t, initial, gotOrder())

	updated := `["gamma","beta","alpha"]`
	body, err = json.Marshal(map[string]string{"group_order": updated})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, put(string(body)))
	assert.JSONEq(t, updated, gotOrder())

	for _, bad := range []string{
		`{"group_order": "not-a-list"}`,
		`{"group_order": "{}"}`,
		`{"group_order": 123}`,
		`{"group_order": "[\"a\u0000b\"]"}`,
	} {
		assert.Equal(t, http.StatusBadRequest, put(bad), bad)
		assert.JSONEq(t, updated, gotOrder(), "refused write must not change group_order")
	}

	// Keep the 2 MiB list size cap on group_order.
	overCapList, err := json.Marshal(strings.Split(strings.Repeat("team-key-xx,", settingListMaxLen/12)+"x", ","))
	require.NoError(t, err)
	overCapBody, err := json.Marshal(map[string]string{"group_order": string(overCapList)})
	require.NoError(t, err)
	assert.Equal(t, http.StatusBadRequest, put(string(overCapBody)), "group_order over 2 MiB must be refused")
	assert.JSONEq(t, updated, gotOrder())
}
