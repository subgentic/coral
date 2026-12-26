package server

import (
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/server/routes"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29516 (Hub #380496): the matrix behind "server_collab_controls_actor/1" (tunnel.CollabAttributionMatrix) against the real router. Group #29395: every route the router wraps in CollabAction is in the
// matrix and every matrix control is so wrapped (so the capability cannot say less or more than the controls record). Group #29459: every route is served, has its Activity decision, and has a stored-author test
// that names it. A new collaborator-attributed write fails here until it is added to the matrix, the capability's list.
var collabParamRe = regexp.MustCompile(`\{[^}]*\}`)

func collabNorm(method, pattern string) string {
	return method + " " + collabParamRe.ReplaceAllString(pattern, "{}")
}

var collabWrapRe = regexp.MustCompile(`routes\.CollabAction\([^)]*\)\)?\.(Post|Put|Delete)\("([^"]+)"`)

// storedAuthorTests names, for each #29459 route, the test that pins its stored author (in internal/server/routes) and why its Activity decision is what it is.
var storedAuthorTests = map[string]struct{ test, activity string }{
	"POST /api/board/{}/artifacts/{}/edit":         {"TestACollaboratorsSavedEditIsRecordedAsTheirsAndTheOwnersAsTheOperators", "file_edit row by the handler"},
	"POST /api/board/{}/artifacts/{}/edit/send":    {"TestACollaboratorsSendOfAnEditIsTheirMessageNeverTheOperators", "file_edit_send row by the handler"},
	"PUT /api/board/{}/artifacts/{}/review":        {"TestACollaboratorsReviewQuestionIsStoredUnderTheirNameAndTheOwnersAsTheOperators", "send_review row"},
	"POST /api/board/{}/asks/{}/close":             {"TestACollaboratorsAskCloseClaimAndSettleStoreTheCollaboratorNeverTheOperator", "ignore row"},
	"POST /api/board/{}/asks/{}/buttons/{}/claim":  {"TestACollaboratorsAskCloseClaimAndSettleStoreTheCollaboratorNeverTheOperator", "answer row"},
	"POST /api/board/{}/asks/{}/buttons/{}/settle": {"TestACollaboratorsAskCloseClaimAndSettleStoreTheCollaboratorNeverTheOperator", "none by design: the claim wrote the answer row"},
	"PATCH /api/board/{}/goals/{}":                 {"TestACollaboratorsGoalEditLineIsTheirsAndTheOwnersStaysTheOperators", "goal_edit row"},
}

func TestTheCollabAttributionMatrixMatchesTheRouterTheActivityAndTheStoredAuthorTests(t *testing.T) {
	var controls, stored []string
	for _, r := range tunnel.CollabAttributionMatrix {
		k := collabNorm(r.Method, r.Pattern)
		if r.Group == tunnel.CollabGroupControls {
			controls = append(controls, k)
		} else {
			stored = append(stored, k)
		}
	}

	// group #29395: the CollabAction wrappers of the real router files are exactly the controls
	var wrapped []string
	for _, f := range []string{"router.go", "router_board.go"} {
		src, err := os.ReadFile(f)
		require.NoError(t, err)
		for _, m := range collabWrapRe.FindAllStringSubmatch(string(src), -1) {
			wrapped = append(wrapped, collabNorm(strings.ToUpper(m[1]), m[2]))
		}
	}
	assert.ElementsMatch(t, controls, wrapped, "the routes wrapped in CollabAction (the collab:<id> Activity row) are exactly the controls of server_collab_controls_actor/1")

	srv, _, _ := strictServer(t, false)
	served := map[string]bool{}
	require.NoError(t, chi.Walk(srv.Router(), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		served[collabNorm(method, route)] = true
		return nil
	}))
	for _, k := range controls {
		assert.True(t, served[k], k+": served")
	}

	// group #29459: served, an Activity decision, and a stored-author test that exists
	recorded := map[string]bool{}
	for k := range routes.ActivityRoutes() {
		recorded[collabNorm(strings.SplitN(k, " ", 2)[0], strings.SplitN(k, " ", 2)[1])] = true
	}
	for _, m := range []map[string]string{activityByHandler, activityNotAnInboxAction} {
		for k := range m {
			recorded[collabNorm(strings.SplitN(k, " ", 2)[0], strings.SplitN(k, " ", 2)[1])] = true
		}
	}
	srcs := ""
	for _, f := range []string{"routes/collab_stored_author_29459_test.go", "routes/collab_stored_author_artifacts_29459_test.go"} {
		b, err := os.ReadFile(f)
		require.NoError(t, err)
		srcs += string(b)
	}
	assert.Len(t, storedAuthorTests, len(stored))
	for _, k := range stored {
		want, ok := storedAuthorTests[k]
		require.True(t, ok, k+": a stored-author test is named for it")
		assert.True(t, served[k], k+": served")
		assert.True(t, recorded[k], k+": has an Activity decision ("+want.activity+")")
		assert.Contains(t, srcs, "func "+want.test+"(", k+": the test that pins its stored author exists")
	}
}
