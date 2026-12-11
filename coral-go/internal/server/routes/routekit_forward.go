// The short names package routes has always used for the shared reply, body, parameter and paging helpers, forwarded to package routekit where they
// now live (task #25654, slice 2 of the clean-up plan). Each forward is the helper itself: same arguments, same reply. New area packages call routekit directly.

package routes

import (
	"context"
	"net/http"

	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// writeJSON is routekit.WriteJSON (httputil.WriteJSON), kept as the short name the route handlers call.
var writeJSON = routekit.WriteJSON

func refuseUnreadableBody(w http.ResponseWriter) { routekit.RefuseUnreadableBody(w) }

func writeError(w http.ResponseWriter, status int, code, msg string) {
	routekit.WriteError(w, status, code, msg)
}

func errBadRequest(w http.ResponseWriter, msg string) { routekit.ErrBadRequest(w, msg) }

func errTaskStore(w http.ResponseWriter, err error) { routekit.ErrTaskStore(w, err) }

func taskNotOnBoard(err error) bool { return routekit.TaskNotOnBoard(err) }

func errTaskGone(w http.ResponseWriter, err error) { routekit.ErrTaskGone(w, err) }

func errNotFound(w http.ResponseWriter, msg string) { routekit.ErrNotFound(w, msg) }

func errInternalServer(w http.ResponseWriter, msg string) { routekit.ErrInternalServer(w, msg) }

func errForbidden(w http.ResponseWriter, msg string) { routekit.ErrForbidden(w, msg) }

func errPayloadTooLarge(w http.ResponseWriter, msg string) { routekit.ErrPayloadTooLarge(w, msg) }

func errConflict(w http.ResponseWriter, msg string) { routekit.ErrConflict(w, msg) }

func getByID[T any](w http.ResponseWriter, r *http.Request, param, badID, missing string, get func(ctx context.Context, id int64) (*T, error)) {
	routekit.GetByID(w, r, param, badID, missing, get)
}

func decodeJSON(r *http.Request, v any) error { return routekit.DecodeJSON(r, v) }

func decodeJSONStrict(r *http.Request, v any) error { return routekit.DecodeJSONStrict(r, v) }

func decodeJSONLimit(r *http.Request, v any, n int64) error { return routekit.DecodeJSONLimit(r, v, n) }

func decodeJSONMax(w http.ResponseWriter, r *http.Request, v any, n int64) error {
	return routekit.DecodeJSONMax(w, r, v, n)
}

func requireJSON(w http.ResponseWriter, r *http.Request) bool { return routekit.RequireJSON(w, r) }

func urlParam(r *http.Request, key string) string { return routekit.URLParam(r, key) }

func routedPath(r *http.Request) string { return routekit.RoutedPath(r) }

func boardRoute(r *http.Request) (project, tail string, ok bool) { return routekit.BoardRoute(r) }

func queryInt(r *http.Request, key string, fallback int) int {
	return routekit.QueryInt(r, key, fallback)
}

func clampLimit(n, def, max int) int { return routekit.ClampLimit(n, def, max) }

func clampOffset(n int) int { return routekit.ClampOffset(n) }

func parseID(s string) (int64, error) { return routekit.ParseID(s) }

func encodeIDCursor(id int64) string { return routekit.EncodeIDCursor(id) }

func decodeIDCursor(c string) (int64, bool) { return routekit.DecodeIDCursor(c) }

func idPageParams(w http.ResponseWriter, r *http.Request, def, max int) (limit int, after int64, ok bool) {
	return routekit.IDPageParams(w, r, def, max)
}

func writeErrorWith(w http.ResponseWriter, status int, msg string, extra map[string]any) {
	routekit.WriteErrorWith(w, status, msg, extra)
}

func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	return routekit.ReadJSON(w, r, v)
}

func readJSONStrict(w http.ResponseWriter, r *http.Request, v any) bool {
	return routekit.ReadJSONStrict(w, r, v)
}

func readJSONLimit(w http.ResponseWriter, r *http.Request, v any, n int64) bool {
	return routekit.ReadJSONLimit(w, r, v, n)
}

func readJSONMax(w http.ResponseWriter, r *http.Request, v any, n int64) bool {
	return routekit.ReadJSONMax(w, r, v, n)
}

func cleanSavedField(s string) string { return routekit.CleanSavedField(s) }

func noteLine(s string, max int) string { return routekit.NoteLine(s, max) }

func hasSignInLink(text string) bool { return routekit.HasSignInLink(text) }

func emptyIfNil[T any](s []T) []T { return routekit.EmptyIfNil(s) }

func operatorOnlyRead(w http.ResponseWriter, r *http.Request) bool {
	return routekit.OperatorOnlyRead(w, r)
}

func commentRefuse(w http.ResponseWriter, status int, code, msg string) {
	routekit.Refuse(w, status, code, msg)
}

func parseBoundedInt(raw string, def, min, max int) (int, bool) {
	return routekit.ParseBoundedInt(raw, def, min, max)
}

func deref(s *string) string { return routekit.Deref(s) }
