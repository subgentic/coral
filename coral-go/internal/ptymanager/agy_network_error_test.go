package ptymanager

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #28368: agy's network-error banner is found near the bottom of its screen, and a program's echo of the words is not the banner.
func TestAgyNetworkErrorOnScreen(t *testing.T) {
	banner := "There was a network issue connecting to the server"
	pad := strings.Repeat("line\n", 3)
	for name, screen := range map[string]string{
		"plain":      pad + banner + "\n> ",
		"bullet":     pad + "⚠ " + banner + ".\n",
		"error":      pad + "Error: " + banner + "\n",
		"ansi":       pad + "\x1b[31m" + banner + "\x1b[0m\n",
		"any case":   pad + strings.ToLower(banner) + "\n",
		"wrapped":    pad + "There was a network issue connecting to\nthe server\n",
		"underneath": pad + banner + "\n\n\n   \n",
	} {
		assert.True(t, AgyNetworkErrorOnScreen(screen), name)
	}
	assert.False(t, AgyNetworkErrorOnScreen(pad+"all good\n> "), "an ordinary screen")
	assert.False(t, AgyNetworkErrorOnScreen(pad+"echo \""+banner+"\"\n"), "a command that echoes the sentence is not the banner")
	assert.False(t, AgyNetworkErrorOnScreen(banner+"\n"+strings.Repeat("working\n", 20)), "scrolled away")
}

func TestScreenTailIsTheLastNonEmptyLinesWithoutEscapes(t *testing.T) {
	got := ScreenTail("a\n\n\x1b[1mb\x1b[0m   \n\nc\r\nd\n\n", 3)
	assert.Equal(t, []string{"b", "c", "d"}, got)
	assert.Equal(t, []string{"a"}, ScreenTail("a\n", 5))
	assert.Nil(t, ScreenTail("a\n", 0))
	assert.Empty(t, ScreenTail("\n \n", 3))
}
