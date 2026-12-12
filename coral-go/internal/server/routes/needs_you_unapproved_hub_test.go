package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func asHubCaller(kind string) func(*http.Request) *http.Request {
	return func(r *http.Request) *http.Request {
		return r.WithContext(context.WithValue(r.Context(), callerKindKey{}, kind))
	}
}

// Task #25971: a Hub that is not approved on a computer reaches it with its API key and no owner stamp. The computer refuses the person-only reads with code operator_only, which is what lets
// the Hub's Needs you say "approve this hub there" (a grantee's refusal is owner_only, another code, and gets no such row). Approved (a genuine stamp), the same reads are the person's and are served.
func TestAHubWithoutTheOwnerStampIsToldOperatorOnlyAndWithItIsServed(t *testing.T) {
	h, _ := operatorAsksRig(t)
	bh := NewBoardHandler(h.bs)
	t.Cleanup(bh.WaitBackground)
	reads := map[string]func(http.ResponseWriter, *http.Request){"/api/needs-you": bh.NeedsYou, "/api/operator-asks": h.OperatorAsks}
	for path, serve := range reads {
		for name, kind := range map[string]string{"the hub's key, no stamp": callerAPIKey, "no identity": ""} {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			if kind != "" {
				req = asHubCaller(kind)(req)
			}
			w := httptest.NewRecorder()
			serve(w, req)
			require.Equal(t, http.StatusForbidden, w.Code, path+" "+name)
			var body map[string]any
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
			assert.Equal(t, "operator_only", body["code"], path+" "+name)
		}
		w := httptest.NewRecorder()
		serve(w, asHubCaller(callerHubOwner)(httptest.NewRequest(http.MethodGet, path, nil)))
		assert.Equal(t, http.StatusOK, w.Code, path+" with the hub's genuine owner stamp: "+w.Body.String())
	}
}
