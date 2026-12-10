package routekit

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// reply captures what a writer sent: the status, the headers and the body bytes.
func reply(write func(w http.ResponseWriter)) (int, http.Header, []byte) {
	rec := httptest.NewRecorder()
	write(rec)
	return rec.Code, rec.Header(), rec.Body.Bytes()
}

func sameReply(t *testing.T, name string, got, want func(w http.ResponseWriter)) {
	t.Helper()
	gs, gh, gb := reply(got)
	ws, wh, wb := reply(want)
	if gs != ws || !reflect.DeepEqual(gh, wh) || !bytes.Equal(gb, wb) {
		t.Errorf("%s: helper wrote %d %v %q, the hand-built reply was %d %v %q", name, gs, gh, gb, ws, wh, wb)
	}
}

// The routes' hand-built error maps were replaced by WriteErrorWith and the err* helpers
// (#25655); these pin that each writes the bytes the map wrote, whatever the map's value type.
func TestWriteErrorWithWritesTheHandBuiltBytes(t *testing.T) {
	blocked := []map[string]any{{"id": 7, "title": "a <b> & c"}}
	sameReply(t, "string map, message",
		func(w http.ResponseWriter) {
			WriteErrorWith(w, http.StatusConflict, "not_open", map[string]any{"message": "That question is already answered."})
		},
		func(w http.ResponseWriter) {
			WriteJSON(w, http.StatusConflict, map[string]string{"error": "not_open", "message": "That question is already answered."})
		})
	sameReply(t, "any map, list and bool",
		func(w http.ResponseWriter) {
			WriteErrorWith(w, http.StatusRequestEntityTooLarge, "too big <x>", map[string]any{"code": "content_too_large", "max_bytes": 65536, "not_sent": true, "blocked_tasks": blocked})
		},
		func(w http.ResponseWriter) {
			WriteJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"not_sent": true, "error": "too big <x>", "max_bytes": 65536, "code": "content_too_large", "blocked_tasks": blocked})
		})
	sameReply(t, "empty code is still sent",
		func(w http.ResponseWriter) {
			WriteErrorWith(w, http.StatusBadRequest, "bad", map[string]any{"code": ""})
		},
		func(w http.ResponseWriter) {
			WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "bad", "code": ""})
		})
	sameReply(t, "error only",
		func(w http.ResponseWriter) { ErrConflict(w, "busy") },
		func(w http.ResponseWriter) { WriteJSON(w, 409, map[string]string{"error": "busy"}) })
	sameReply(t, "error and code",
		func(w http.ResponseWriter) {
			WriteError(w, http.StatusUnauthorized, "session_token_required", "no token")
		},
		func(w http.ResponseWriter) {
			WriteJSON(w, http.StatusUnauthorized, map[string]any{"error": "no token", "code": "session_token_required"})
		})
}

// ReadJSON and its variants replaced `if err := decodeJSONx(...); err != nil { errBadRequest(w,
// "invalid JSON"); return }` (#25655): a bad body gets exactly that reply, a good one none.
func TestReadJSONRefusesLikeTheHandWrittenCheck(t *testing.T) {
	type body struct {
		Name string `json:"name"`
	}
	refused := func(w http.ResponseWriter) { ErrBadRequest(w, "invalid JSON") }
	req := func(s string) *http.Request {
		return httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(s))
	}
	readers := map[string]func(w http.ResponseWriter, r *http.Request, v any) bool{
		"ReadJSON":       ReadJSON,
		"ReadJSONStrict": ReadJSONStrict,
		"ReadJSONLimit":  func(w http.ResponseWriter, r *http.Request, v any) bool { return ReadJSONLimit(w, r, v, 64) },
		"ReadJSONMax":    func(w http.ResponseWriter, r *http.Request, v any) bool { return ReadJSONMax(w, r, v, 64) },
	}
	for name, read := range readers {
		sameReply(t, name+" bad body", func(w http.ResponseWriter) {
			if read(w, req("{not json"), &body{}) {
				t.Errorf("%s accepted a bad body", name)
			}
		}, refused)
		var b body
		code, _, out := reply(func(w http.ResponseWriter) {
			if !read(w, req(`{"name":"ok"}`), &b) {
				t.Errorf("%s refused a good body", name)
			}
		})
		if code != http.StatusOK || len(out) != 0 || b.Name != "ok" {
			t.Errorf("%s good body: wrote %d %q, decoded %+v", name, code, out, b)
		}
	}
	sameReply(t, "ReadJSONStrict unknown field", func(w http.ResponseWriter) {
		ReadJSONStrict(w, req(`{"name":"ok","extra":1}`), &body{})
	}, refused)
	sameReply(t, "ReadJSONMax over the cap", func(w http.ResponseWriter) {
		ReadJSONMax(w, req(`{"name":"`+strings.Repeat("x", 100)+`"}`), &body{}, 16)
	}, refused)
}
