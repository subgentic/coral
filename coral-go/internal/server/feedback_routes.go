package server

import (
	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/server/routes"
)

// registerFeedback serves the dialog behind the top bar's feedback icon (#620): whether Send can reach a Coral Hub, and the send itself, which this
// Coral passes on to its Coral Hub. Both are the Operator's alone (operatorOnlyRoutes).
func (s *Server) registerFeedback(r chi.Router) {
	h := routes.NewFeedbackHandler(s.cfg.CloudURL)
	h.SetBackend(func() string { return routes.TerminalKind(s.terminal) })
	r.Get("/api/feedback", h.Info)
	r.Post("/api/feedback", h.Send)
}
