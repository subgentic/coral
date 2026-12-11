package uiroutes

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/subgentic/coral/internal/config"
)

// #3671 (#3669 finding 4): a theme or a workflow can't be named after a Windows device ("nul.json"
// is the NUL device there), or end in a dot or a space.
func TestDeviceNamesRefusedForThemes(t *testing.T) {
	cfg := &config.Config{}
	cfg.UseCoralDir(t.TempDir())
	th := NewThemesHandler(cfg)
	for _, n := range []string{"CON", "nul", "Com1", "LPT9", "aux "} {
		assert.Empty(t, th.safePath(n), n)
	}
	assert.NotEmpty(t, th.safePath("console"))
	assert.NotEmpty(t, th.safePath("my theme"))

}
