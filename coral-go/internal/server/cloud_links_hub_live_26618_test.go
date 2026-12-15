package server

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #26618: the Hub link list says whether each link's Hub has a Live a person can use ("live", from that link's own tunnel Welcome: the cloud package's TestHubLiveIsWhatThatLinksOwnHubAdvertised).
// With no tunnel for the link now it cannot be known, and the list says nothing (no "live" key), never false or another Hub's answer.
func TestTheHubLinkListSaysNothingAboutLiveWithoutATunnel(t *testing.T) {
	r, _, _, a := linkedRemoteWithManager(t) // its manager never dials (an hour's backoff): no tunnel
	rec := call(r.srv.Router(), "GET", "/api/cloud/links", "", map[string]string{"Content-Type": "application/json"})
	require.Equal(t, 200, rec.Code, rec.Body.String())
	var got struct {
		Links []map[string]any `json:"links"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
	require.Len(t, got.Links, 1)
	assert.Equal(t, a.LinkID, got.Links[0]["link_id"])
	_, has := got.Links[0]["live"]
	assert.False(t, has, "unknown, so not said: %v", got.Links[0])
}
