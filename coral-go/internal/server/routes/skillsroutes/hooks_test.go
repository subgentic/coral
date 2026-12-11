package skillsroutes

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/secrets"
	"github.com/subgentic/coral/internal/skills"
	"github.com/subgentic/coral/internal/store"
)

// The tests here run without routes, whose init gives the skills routes their hooks (skillsroutes_forward.go). The redactor is the Hub's and a stored time is read as routes reads it; the
// Activity record's actor, the Inbox's numbers and the key-only read notice are not looked at here. A test of those (skills_activity_test, key_read_notice_test) or of the Hub's reads of skills
// (skills_hub_reads_test) stays in routes, where the real hooks are.
func init() {
	Use(Hooks{
		ActivityMetaFor: func(_ *http.Request, title, _ string) board.ActivityMeta {
			return board.ActivityMeta{Actor: "local", Source: "local", Title: title}
		},
		RedactComment:   testRedactComment,
		NoteKeyOnlyRead: func(http.ResponseWriter, *http.Request, string) {},
		InboxActioned:   func(*http.Request, string, string, string, time.Time) {},
		InboxTime: func(s string) time.Time {
			if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
				return t
			}
			return time.Time{}
		},
	})
}

func testRedactComment(text string) (string, bool) {
	b, err := secrets.HubRedactor(func() bool { return true }).Text([]byte(text))
	if err != nil {
		return "", false
	}
	return string(b), true
}

// approvedSkill is routes' (skills_attach_test.go): an approved skill row with one SKILL.md, its digest made from n.
func approvedSkill(t *testing.T, ss *store.SessionStore, name, desc string, n int) store.SkillRow {
	t.Helper()
	d := fmt.Sprintf("%064x", n)
	row, _, err := ss.AddSkill(context.Background(), store.AddSkillInput{Skill: &skills.Skill{Name: name, Description: desc, Digest: d, Metadata: map[string]string{},
		Files: []skills.File{{Path: "SKILL.md", Size: 5, Kind: skills.KindInstructions, SHA256: strings.Repeat("a", 64)}}}, Digest: d, Kind: store.PublisherOperator})
	require.NoError(t, err)
	return *row
}
