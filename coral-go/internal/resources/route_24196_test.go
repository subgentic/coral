package resources

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #24196: the usual test commands land in a pool, never on a plain Mac resource; a Mac-only command stays on the Mac.
func TestRouteCommandUsualCommandsLandInThePools(t *testing.T) {
	all := []resourcequeue.Resource{
		{Key: "mac-heavy", Match: []string{"bash tests/stress/run.sh", "make test"}},
		{Key: "mac-light"},
		{Key: "cdp-pool", Members: []string{"mac-heavy", "epoch-go"}, Match: []string{"node run_cdp_suites.mjs"}},
		{Key: "cloud-pool", Members: []string{"mac-light", "epoch-go"}, Match: []string{"npm run test:cloud", "npm test:cloud"}},
		{Key: "go-pool", Members: []string{"epoch-go", "mac-heavy"}, Match: []string{"go test"}},
	}
	for cmd, want := range map[string]string{
		"go test ./...": "go-pool",
		"cd coral-go && go test -run TestX ./internal/server":   "go-pool",
		"cd tests/frontend && node run_cdp_suites.mjs --only a": "cdp-pool",
		"cd tests/frontend && npm run test:cloud":               "cloud-pool",
		"npm --prefix tests/frontend run test:cloud":            "cloud-pool",
		"bash tests/stress/run.sh":                              "mac-heavy",
		"make test":                                             "mac-heavy",
		"git status":                                            "",
		`echo "go test ./..."`:                                  "",
	} {
		r, ok := RouteCommand(cmd, all)
		assert.Equal(t, want != "", ok, cmd)
		if ok {
			assert.Equal(t, want, r.Resource.Key, cmd)
		}
	}
}

func TestRouteCommandAPlainResourcesPatternBeatsAPools(t *testing.T) {
	all := []resourcequeue.Resource{
		{Key: "pool", Members: []string{"mac"}, Match: []string{"go test"}},
		{Key: "mac", Match: []string{"go test"}},
	}
	r, ok := RouteCommand("go test ./...", all)
	assert.True(t, ok)
	assert.Equal(t, "mac", r.Resource.Key, "the Mac-only pattern wins (#13751), which is why the plain resources must not carry the test patterns")
}
