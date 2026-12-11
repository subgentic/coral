// The settings and UI routes (themes, templates, custom views, the glossary) live in package uiroutes (task #25656, slice 3 of the clean-up plan). These are
// the names routes and the server have always used for them, and the hooks the package takes from routes.

package routes

import (
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/server/routes/uiroutes"
	"github.com/subgentic/coral/internal/store"
)

type (
	ThemesHandler    = uiroutes.ThemesHandler
	TemplatesHandler = uiroutes.TemplatesHandler
	ViewsHandler     = uiroutes.ViewsHandler
	GlossaryHandler  = uiroutes.GlossaryHandler
)

// NewThemesHandler returns the themes' routes.
func NewThemesHandler(cfg *config.Config) *ThemesHandler { return uiroutes.NewThemesHandler(cfg) }

// NewTemplatesHandler returns the agent and command templates' routes.
func NewTemplatesHandler() *TemplatesHandler { return uiroutes.NewTemplatesHandler() }

// NewViewsHandler returns the custom views' routes.
func NewViewsHandler(db *store.DB) *ViewsHandler { return uiroutes.NewViewsHandler(db) }

// NewGlossaryHandler returns the glossary's routes.
func NewGlossaryHandler(bs *board.Store) *GlossaryHandler { return uiroutes.NewGlossaryHandler(bs) }

func init() {
	uiroutes.Use(uiroutes.Hooks{
		LocalDashboard: localDashboard,
		Notices:        func(bs *board.Store) uiroutes.Notices { return boardNotices{&BoardHandler{bs: bs}} },
	})
}
