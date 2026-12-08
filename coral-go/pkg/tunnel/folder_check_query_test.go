package tunnel

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25090: the New team and New agent folder checks ask GET /api/filesystem/list with check=1, so a folder not there yet is the answer
// {"missing": true} and not a 403 the browser logs. Through the connector the folder list takes exactly check=1 beside its path: any other
// value, a repeat or another case is refused before the computer is asked, and no other route takes the word.
func TestCheckOnePassesTheFolderListThroughTheConnector(t *testing.T) {
	reached := 0
	hub := newHub(t, fastCfg())
	sess, _ := connect(t, hub, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"missing":true,"entries":[]}`))
	}), func(l *LocalHandler) {
		l.MaxMode = func() Mode { return TierLaunch }
		l.AllowPath = nil
		l.AllowRequest = AllowRequest(func() Mode { return TierLaunch })
	})
	get := func(path, q string) error {
		req, _ := http.NewRequest("GET", "http://x"+path+"?"+q, nil)
		resp, err := sess.RoundTrip(req)
		if err == nil {
			resp.Body.Close()
		}
		return err
	}
	const list = "/api/filesystem/list"
	for _, q := range []string{"path=~&check=1", "check=1&path=~", "path=~%2Fprojects%2Fnot-yet&check=1", "path=~"} {
		before := reached
		require.NoError(t, get(list, q), q)
		assert.Equal(t, before+1, reached, "the computer answered ?"+q)
	}
	for _, q := range []string{
		"path=~&check=2", "path=~&check=0", "path=~&check=", "path=~&check=true", "path=~&check=01", "path=~&check=1&check=1", "path=~&check=1&check=2", "path=~&Check=1", "path=~&check[]=1", "path=~&check=1%00",
	} {
		before := reached
		err := get(list, q)
		require.Error(t, err, q)
		assert.Contains(t, err.Error(), "path_not_allowed", q)
		assert.Equal(t, before, reached, "the computer was never asked ?"+q)
	}
	err := get("/api/filesystem/is-git", "path=~&check=1") // no other route takes the word
	require.Error(t, err)
	assert.Contains(t, err.Error(), "path_not_allowed")
}
