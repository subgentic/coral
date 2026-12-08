package routes

import (
	"net/http"
	"strings"
)

// askAlreadyInReviewNote is what post --ask says when the question links a file that is already waiting in the Operator's Needs you for review (#25244).
const askAlreadyInReviewNote = "this file is already in the Operator's Needs you for review; a second ask makes two items. Withdraw this one with coral-board ask withdraw <id> unless it asks something else."

// reviewDecidedTags are the tags that end a review: a file with one of them is not waiting on the Operator.
var reviewDecidedTags = []string{"approved", "changes requested", "denied", "ignored", "superseded"}

// openReviewIn reports whether any of the files named by hexes (lower-case artifact ids) is in a review that is not decided: tagged for review (opened or saved still counts) and none of the decided tags.
func openReviewIn(files []teamArtifact, hexes []string) bool {
	want := map[string]bool{}
	for _, h := range hexes {
		want[strings.ToLower(h)] = true
	}
	for _, f := range files {
		if !want[strings.ToLower(artifactStoreID(f))] || !hasTag(f.Tags, tagForReview) {
			continue
		}
		decided := false
		for _, t := range reviewDecidedTags {
			if hasTag(f.Tags, t) {
				decided = true
				break
			}
		}
		if !decided {
			return true
		}
	}
	return false
}

// askLinksOpenReview is askAlreadyInReviewNote when text links a coral://artifacts/<id> that has an open review question on this board, else "". It reads the files' tags and writes nothing.
func (h *BoardHandler) askLinksOpenReview(r *http.Request, project, text string) string {
	m := needsYouFileLink.FindAllStringSubmatch(text, -1)
	if len(m) == 0 {
		return ""
	}
	hexes := make([]string, len(m))
	for i := range m {
		hexes[i] = m[i][1]
	}
	files, _, err := h.projectArtifactItems(r, project, "")
	if err != nil || !openReviewIn(files, hexes) {
		return ""
	}
	return askAlreadyInReviewNote
}
