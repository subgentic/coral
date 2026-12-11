package routekit

import "net/http"

// OperatorOnlyRead is operatorOnly for a route that only READS (the Activity record, the analytics numbers, a thread): the same check, with a refusal that says what was refused (#15740). An agent's key never gets here; the Hub's owner does, with the Hub's stamp.
func OperatorOnlyRead(w http.ResponseWriter, r *http.Request) bool {
	if RefuseNonOwner(w, r) {
		return false
	}
	if !HumanInputCaller(r) {
		Refuse(w, http.StatusForbidden, "owner_only", "only the person at this computer, or its Hub owner, can read this")
		return false
	}
	return true
}

// Refuse writes a refusal: the status, the message, and a code a client can match.
func Refuse(w http.ResponseWriter, status int, code, msg string) {
	WriteErrorWith(w, status, msg, map[string]any{"code": code})
}
