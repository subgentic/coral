package agentmodels

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #28307: an alias given to a restart starts the agent on the full model ID.
func TestAnAliasIsTheFullModelIDCoralKnows(t *testing.T) {
	for in, want := range map[string]string{
		"sonnet": "claude-sonnet-5-5", "Sonnet": "claude-sonnet-5-5", "opus": "claude-opus-5-5", "haiku": "claude-haiku-5-5", "fable": "claude-fable-5-1",
		"opus[1m]": "claude-opus-5-5[1m]", "claude-sonnet-5-5": "claude-sonnet-5-5", "default": "default", "": "", "gpt-5.6-sol": "gpt-5.6-sol",
	} {
		assert.Equal(t, want, FullModelID("claude", in), in)
	}
	assert.Equal(t, "sonnet", FullModelID("codex", "sonnet"), "a type with no built-in sonnet keeps the word")
}
