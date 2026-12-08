package routes

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

// #25244: an ask that links a file already waiting for the Operator's review is warned about; a decided file, an untagged one and a link-less ask are not.
func TestOpenReviewIn(t *testing.T) {
	id := strings.Repeat("a", 64)
	other := strings.Repeat("b", 64)
	file := func(digest string, tags ...string) teamArtifact { return teamArtifact{ID: digest, Tags: tags} }
	cases := []struct {
		name  string
		files []teamArtifact
		want  bool
	}{
		{"open review", []teamArtifact{file(id, "for review")}, true},
		{"opened but not decided is still open", []teamArtifact{file(id, "for review", "read")}, true},
		{"approved", []teamArtifact{file(id, "for review", "approved")}, false},
		{"changes requested", []teamArtifact{file(id, "for review", "changes requested")}, false},
		{"denied", []teamArtifact{file(id, "for review", "denied")}, false},
		{"replaced by a newer version", []teamArtifact{file(id, "for review", "superseded")}, false},
		{"no review tag", []teamArtifact{file(id)}, false},
		{"another file is in review", []teamArtifact{file(other, "for review")}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			assert.Equal(t, c.want, openReviewIn(c.files, []string{id}))
		})
	}
	assert.Contains(t, askAlreadyInReviewNote, "coral-board ask withdraw")
	var h *BoardHandler
	assert.Equal(t, "", h.askLinksOpenReview(nil, "team", "Ship it? no link here"), "no link: nothing is read")
}
