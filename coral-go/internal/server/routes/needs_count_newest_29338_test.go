package routes

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #29338: "Needs you [1]" over "8 items · 0 unread". With versions=newest a file is one row, its newest version, and the list shows that row's state. The count of what waits (waiting=1) filtered
// the versions first and collapsed after, so an older version still tagged for review and unread made the file count while the row the list shows was read. The count judges the row the list shows.
func TestWaitingCountJudgesTheNewestVersionTheListShows(t *testing.T) {
	for _, sc := range []struct {
		name   string
		v1, v2 []string
	}{
		{"older unread, newer read", []string{"for review"}, []string{"for review", "read"}},
		{"older read, newer unread", []string{"for review", "read"}, []string{"for review"}},
		{"both read", []string{"for review", "read"}, []string{"for review", "read"}},
		{"both unread", []string{"for review"}, []string{"for review"}},
	} {
		t.Run(sc.name, func(t *testing.T) {
			p := newPinnedRig(t)
			k := p.k
			ctx := context.Background()
			root, err := k.h.bs.CreateTask(ctx, "alpha", "OPERATOR the document", "", "medium", "lead", "Backend")
			require.NoError(t, err)
			var d [2]string
			for i, body := range []string{"the document, version one", "the document, version two"} {
				code, out := k.upTask("s1", root.ID, body, "&name=doc.md")
				require.Equal(t, 201, code, out)
				d[i] = digestOfURI(out["uri"].(string))
			}
			require.NoError(t, k.h.bs.SetArtifactTags(ctx, "alpha", d[0], sc.v1))
			require.NoError(t, k.h.bs.SetArtifactTags(ctx, "alpha", d[1], sc.v2))

			_, list := p.get(t, "/api/team-artifacts?tag=for+review&versions=newest&team=alpha", nil)
			rows, _ := list["artifacts"].([]any)
			require.Len(t, rows, 1, "one file, one row")
			tags, _ := rows[0].(map[string]any)["tags"].([]any)
			shownUnread := true // the row the list shows: for review and not read
			for _, tg := range tags {
				shownUnread = shownUnread && tg != "read"
			}
			want := 0
			if shownUnread {
				want = 1
			}
			_, count := p.get(t, "/api/team-artifacts?tag=for+review&waiting=1&muted=0&versions=newest&limit=1&team=alpha", nil)
			assert.EqualValues(t, want, count["total"], "the count says what the row shown says (tags %v)", tags)
			_, unread := p.get(t, "/api/team-artifacts?tag=for+review&waiting=1&versions=newest&team=alpha", nil)
			assert.Len(t, unread["artifacts"], want, "the waiting list holds the same")
			_, read := p.get(t, "/api/team-artifacts?tag=for+review&read=1&versions=newest&team=alpha", nil)
			assert.Len(t, read["artifacts"], 1-want, "and the read list the rest")
		})
	}
}
