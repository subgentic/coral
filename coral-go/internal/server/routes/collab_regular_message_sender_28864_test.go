package routes

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28864 (Hub #28862): an ordinary board message (not an answer to an ask) that a server collaborator posts through the v2.2.0 tunnel is stored as the collaborator's own: the Hub user is the
// sender, the origin is hub_user, and it is never the Operator, whatever sender the body asks for.
func TestACollaboratorsRegularBoardMessageIsStoredAsTheCollaboratorNeverTheOperator(t *testing.T) {
	withLabel(t, "hub-user-1234abcd", nil)
	c := newClickRig(t)
	for name, body := range map[string]string{
		"no sender":            `{"content":"plain from the collaborator"}`,
		"asks to be Operator":  `{"subscriber_id":"Operator","content":"plain, as the Operator"}`,
		"asks as the Operator": `{"as":"Operator","content":"plain, as: Operator"}`,
	} {
		r := collabReq(t, "POST", "/api/board/clk/messages", collabOne)
		r2 := httptest.NewRequest("POST", "/api/board/clk/messages", strings.NewReader(body))
		r2.Header = r.Header.Clone()
		r2.Header.Set("Content-Type", "application/json")
		rc := chi.NewRouteContext()
		rc.URLParams.Add("project", "clk")
		ctx := context.WithValue(context.WithValue(r2.Context(), chi.RouteCtxKey, rc), callerKindKey{}, callerHub)
		w := httptest.NewRecorder()
		c.h.PostMessage(w, r2.WithContext(ctx))
		require.Equal(t, http.StatusOK, w.Code, "%s: %s", name, w.Body.String())

		all, err := c.bs.ListMessagesAfter(context.Background(), "clk", 0, 100)
		require.NoError(t, err)
		require.NotEmpty(t, all, name)
		m := all[len(all)-1]
		assert.Equal(t, "hub-user-1234abcd", m.SubscriberID, "%s: the sender is the collaborator", name)
		require.NotNil(t, m.Origin, name)
		assert.Equal(t, "hub_user", *m.Origin, "%s: never hub_operator", name)
		require.NotNil(t, m.HubUser, name)
		assert.Equal(t, "hub-user-1234abcd", *m.HubUser, name)
		assert.NotEqual(t, "Operator", m.SubscriberID, name)
	}
}
