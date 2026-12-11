// The skills routes live in package skillsroutes (task #25656, slice 3 of the clean-up plan). These are the names routes and the server have always used for them, and the hooks the package
// takes from routes' identity layer.

package routes

import (
	"context"
	"strconv"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/server/routes/skillsroutes"
	"github.com/subgentic/coral/internal/store"
)

// SkillsHandler serves the Skills Store (skillsroutes.SkillsHandler).
type SkillsHandler = skillsroutes.SkillsHandler

// NewSkillsHandler returns the Skills Store's routes.
func NewSkillsHandler(db *store.DB, cfg *config.Config) *SkillsHandler {
	return skillsroutes.NewSkillsHandler(db, cfg)
}

func init() {
	skillsroutes.Use(skillsroutes.Hooks{
		ActivityMetaFor: activityMetaFor,
		RedactComment:   redactComment,
		NoteKeyOnlyRead: noteKeyOnlyRead,
		InboxActioned:   inboxActioned,
		InboxTime:       inboxTime,
	})
}

// SkillsNeedsYouItems are the skills waiting for the Operator, one Needs you item each: who published it (the session's agent), the team, and the skill and its version as one cleaned line. It was
// SkillsHandler.NeedsYouItems and stays with Needs you, which builds its items here (task #25656).
func SkillsNeedsYouItems(ss *store.SessionStore) func(ctx context.Context) ([]NeedsYouItem, error) {
	return func(ctx context.Context) ([]NeedsYouItem, error) {
		rows, err := ss.ListSkills(ctx, store.SkillPending)
		if err != nil {
			return nil, err
		}
		items := make([]NeedsYouItem, 0, len(rows))
		for _, r := range rows {
			items = append(items, NeedsYouItem{Kind: "skill", From: needsYouLine(r.PublisherAgent), Line: needsYouLine("Skill to approve: " + r.Name + " version " + strconv.Itoa(r.Version)), Team: r.PublisherTeam, ID: "skill:" + r.ID, At: needsYouTime(r.CreatedAt)})
		}
		return items, nil
	}
}

func validSkillID(id string) bool { return skillsroutes.ValidSkillID(id) }
