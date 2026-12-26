package tunnel

import (
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29516 (Hub #380496): "server_collab_controls_actor/1" says that the writes of CollabAttributionMatrix are recorded as the collaborator, collab:<id>. It signals attribution only and opens nothing:
// every row keeps its tier and its owner mode, is stamped for a collaborator, and is in the golden file of collaborator decisions. The tests of the server package pin each row's Activity row and stored author.
func TestTheCapabilityIsAttributionOnlyAndItsMatrixIsPinnedAgainstTheRouteTable(t *testing.T) {
	assert.Equal(t, "server_collab_controls_actor/1", CapServerCollabControlsActor)
	golden, err := os.ReadFile("testdata/collab_owner_routes.golden")
	require.NoError(t, err)
	lines := map[string]bool{}
	for _, l := range strings.Split(string(golden), "\n") {
		lines[l] = true
	}
	seen := map[string]bool{}
	counts := map[string]int{}
	for _, r := range CollabAttributionMatrix {
		key := r.Method + " " + r.Pattern
		require.False(t, seen[key], key+": listed once")
		seen[key] = true
		counts[r.Group]++
		path := samplePath(r.Pattern)
		pattern, tier, ok := RuleFor(r.Method, path)
		require.True(t, ok, key)
		assert.Equal(t, r.Pattern, pattern, key)
		assert.Equal(t, r.Tier, tier, key+": the tier is what it was; the capability lifts nothing")
		ownerPattern, mode := OwnerRoute(r.Method, path)
		assert.Equal(t, r.Pattern, ownerPattern, key)
		assert.Equal(t, r.Mode, mode, key+": the owner mode is pinned")
		assert.True(t, CollabStampRoute(r.Method, path), key+": stamped for a server collaborator, so the machine can name them")
		assert.True(t, lines["A "+r.Mode.String()+" "+key], key+": a collaborator decision A in collab_owner_routes.golden")
		if r.Group == CollabGroupControls {
			assert.Equal(t, OwnerSees, r.Mode, key+": the controls of #29395 are OwnerSees: the handler decides and the machine refuses nobody")
		}
	}
	assert.Equal(t, 20, counts[CollabGroupControls], "the controls of task #29395")
	assert.Equal(t, 7, counts[CollabGroupStoredAuthor], "the stored-author writes of task #29459")
	// the matrix is the list the #29395 test pins, route for route
	var fromControls []string
	for _, c := range collabActionRoutes {
		fromControls = append(fromControls, c.method+" "+c.pattern)
	}
	var inMatrix []string
	for _, r := range CollabAttributionMatrix {
		if r.Group == CollabGroupControls {
			inMatrix = append(inMatrix, r.Method+" "+r.Pattern)
		}
	}
	assert.ElementsMatch(t, fromControls, inMatrix)
}
