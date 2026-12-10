package routekit

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// DecodeJSON decodes JSON from the request body into v. Every body is already capped by BodyLimit (body_limit.go); a handler that takes less than that says so with DecodeJSONLimit or
// DecodeJSONMax, which differ only in how the cut shows: a read of at most n bytes (the rest is never read, a longer document fails to decode), or MaxBytesReader (the reader errors with
// *http.MaxBytesError and the server closes the connection after the reply).
func DecodeJSON(r *http.Request, v any) error {
	return json.NewDecoder(r.Body).Decode(v)
}

// DecodeJSONStrict is DecodeJSON that refuses a field the target does not have: its error reads `json: unknown field "name"` (#7239).
func DecodeJSONStrict(r *http.Request, v any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

// DecodeJSONLimit is DecodeJSON on the first n bytes of the body.
func DecodeJSONLimit(r *http.Request, v any, n int64) error {
	return json.NewDecoder(io.LimitReader(r.Body, n)).Decode(v)
}

// DecodeJSONMax is DecodeJSON on a body capped at n by http.MaxBytesReader.
func DecodeJSONMax(w http.ResponseWriter, r *http.Request, v any, n int64) error {
	return json.NewDecoder(http.MaxBytesReader(w, r.Body, n)).Decode(v)
}

// RequireJSON makes state-changing calls non-"simple" cross-site requests, so a web
// page in the user's browser cannot toggle connector settings without a CORS preflight.
func RequireJSON(w http.ResponseWriter, r *http.Request) bool {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		ErrBadRequest(w, "Content-Type must be application/json")
		return false
	}
	return true
}

// ReadJSON decodes the body into v. When it cannot, it answers 400 {"error": "invalid JSON"}, the
// reply the routes wrote by hand after a failed decode, and returns false (#25655).
func ReadJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	return readOrRefuse(w, DecodeJSON(r, v))
}

// ReadJSONStrict is ReadJSON with DecodeJSONStrict: unknown fields are refused the same way.
func ReadJSONStrict(w http.ResponseWriter, r *http.Request, v any) bool {
	return readOrRefuse(w, DecodeJSONStrict(r, v))
}

// ReadJSONLimit is ReadJSON reading at most n bytes, as DecodeJSONLimit does.
func ReadJSONLimit(w http.ResponseWriter, r *http.Request, v any, n int64) bool {
	return readOrRefuse(w, DecodeJSONLimit(r, v, n))
}

// ReadJSONMax is ReadJSON with DecodeJSONMax: a body over n bytes also gets the 400 "invalid JSON".
func ReadJSONMax(w http.ResponseWriter, r *http.Request, v any, n int64) bool {
	return readOrRefuse(w, DecodeJSONMax(w, r, v, n))
}

func readOrRefuse(w http.ResponseWriter, err error) bool {
	if err != nil {
		ErrBadRequest(w, "invalid JSON")
		return false
	}
	return true
}
