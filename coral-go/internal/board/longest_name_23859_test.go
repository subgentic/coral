package board

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
)

// Task #23859: "@Frontend Dev 4" names Frontend Dev 4 only, and "@Frontend Dev Teams UI" names that member only; the shorter name is not read out of the longer one.
func TestAMentionNamesTheLongestMemberNameAtThatPlace(t *testing.T) {
	s := newNumberedStore(t)
	ctx := context.Background()
	for _, id := range []string{"Frontend Dev", "Frontend Dev 4", "Frontend Dev Teams UI", "Orchestrator"} {
		numberedSub(t, s, "b", id)
	}
	who := func(content string) []string {
		got, _ := s.AskTargets(ctx, "b", "Orchestrator", content)
		return got
	}
	assert.ElementsMatch(t, []string{"Frontend Dev 4"}, who("@Frontend Dev 4 hi"))
	assert.ElementsMatch(t, []string{"Frontend Dev Teams UI"}, who("@Frontend Dev Teams UI please look"))
	assert.ElementsMatch(t, []string{"Frontend Dev"}, who("@Frontend Dev, hi"))
	assert.ElementsMatch(t, []string{"Frontend Dev"}, who("@Frontend Dev hi"), "a word that is no member's name after it is just text")
	assert.ElementsMatch(t, []string{"Frontend Dev"}, who("@Frontend Dev: 4 things"))
	assert.ElementsMatch(t, []string{"Frontend Dev 4", "Frontend Dev"}, who("@Frontend Dev 4 and @Frontend Dev"))
	assert.ElementsMatch(t, []string{"Frontend Dev 4", "Frontend Dev Teams UI"}, who("@Frontend Dev 4, @Frontend Dev Teams UI"))
	assert.ElementsMatch(t, []string{"Frontend Dev"}, who("@Frontend Dev 45 is not a member"), "the name must end at a word boundary")

	// who a post reaches (the asleep note and the notification read this)
	assert.ElementsMatch(t, []string{"Frontend Dev 4", "Frontend Dev 5"}, func() []string {
		numberedSub(t, s, "b", "Frontend Dev 5")
		return s.NotifiedBy(ctx, "b", "Orchestrator", "@Frontend Dev 4 and @Frontend Dev 5: go")
	}())
	// the unread read rule is the same one
	assert.False(t, containsExplicitTag("@Frontend Dev 4 hi", "Frontend Dev", "", map[string]bool{"frontend dev 4": true, "frontend dev": true}))
	assert.True(t, containsExplicitTag("@Frontend Dev 4 hi", "Frontend Dev 4", "", map[string]bool{"frontend dev 4": true, "frontend dev": true}))
}
