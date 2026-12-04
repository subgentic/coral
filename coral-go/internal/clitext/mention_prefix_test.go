package clitext

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestMissingMentions(t *testing.T) {
	names := []string{"Backend Dev", "Orchestrator"}
	for _, c := range []struct {
		body string
		want []string
	}{
		{"@Backend Dev: Security sent", []string{"Orchestrator"}},
		{"  @backend dev please", []string{"Orchestrator"}},
		{"@Orchestrator @Backend Dev: both", nil},
		{"@Orchestrator: @Orchestrator: twice", []string{"Backend Dev"}},
		{"@Backend Dev 2: a numbered name is another", names},
		{"@Backend Developer: a longer name is another", names},
		{"@Someone: @Backend Dev: an unknown name first stops the reading", names},
		{"text first, @Backend Dev later", names},
		{"@Backend Dev", []string{"Orchestrator"}},
		{"", names},
	} {
		assert.Equal(t, c.want, MissingMentions(c.body, names), c.body)
	}
	assert.Nil(t, MissingMentions("@Ops: hi", nil))
}
