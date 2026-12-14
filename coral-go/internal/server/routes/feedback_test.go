package routes

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/store/storetest"
)

// #620: in-app feedback and bug reports. The dialog posts to this Coral, which passes it on to its Coral Hub once. These tests use a fake Hub
// (an httptest TLS server); none reaches a real one.

type fakeFeedbackHub struct {
	mu     sync.Mutex
	calls  int
	path   string
	method string
	agent  string
	body   map[string]any // the "report" part
	parts  []string       // every part, in order: "report application/json" or "image <file name> <type>"
	images [][]byte
	header http.Header // the last request's headers
	cte    []string    // any part's Content-Transfer-Encoding
	status int
	reply  string
	answer map[string]string // headers on the Hub's answer
	// imageReply, when set, is the Hub refusing an image it cannot take (#628: too large for it, or a progressive JPEG, WebP or
	// 16-bit PNG it cannot read, well under 20 MP): a send with an image part gets 400 and this reply, one without gets status and reply.
	imageReply string
}

// newFakeFeedbackHub reads each send as the contract says (feedback_hub_contract.go): multipart, a "report" JSON part, then "image" parts.
func newFakeFeedbackHub(t *testing.T, status int, reply string) (*fakeFeedbackHub, *httptest.Server) {
	hub := &fakeFeedbackHub{status: status, reply: reply}
	ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hub.mu.Lock()
		hub.calls++
		hub.path, hub.method, hub.agent = r.URL.Path, r.Method, r.UserAgent()
		hub.body, hub.parts, hub.images, hub.cte = nil, nil, nil, nil
		hub.header = r.Header.Clone()
		mr, err := r.MultipartReader()
		if err != nil { // the Hub's terms: multipart only, anything else 415 (so every test here also pins that Coral never sends JSON)
			hub.mu.Unlock()
			w.WriteHeader(http.StatusUnsupportedMediaType)
			return
		}
		{
			for {
				part, err := mr.NextPart()
				if err != nil {
					break
				}
				raw, _ := io.ReadAll(part)
				if v := part.Header.Get("Content-Transfer-Encoding"); v != "" {
					hub.cte = append(hub.cte, v)
				}
				switch part.FormName() {
				case "report":
					_ = json.Unmarshal(raw, &hub.body)
					hub.parts = append(hub.parts, "report "+part.Header.Get("Content-Type"))
				default:
					hub.parts = append(hub.parts, part.FormName()+" "+part.FileName()+" "+part.Header.Get("Content-Type"))
					hub.images = append(hub.images, raw)
				}
			}
		}
		for k, v := range hub.answer {
			w.Header().Set(k, v)
		}
		status, reply := hub.status, hub.reply
		if hub.imageReply != "" && len(hub.images) > 0 {
			status, reply = http.StatusBadRequest, hub.imageReply
		}
		hub.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(reply))
	}))
	t.Cleanup(ts.Close)
	return hub, ts
}

// feedbackHandlerFor is the handler pointed at the fake Hub, with the fake Hub's certificate trusted.
func feedbackHandlerFor(ts *httptest.Server) *FeedbackHandler {
	h := NewFeedbackHandler(ts.URL)
	client := ts.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	h.client = client
	h.SetBackend(func() string { return "pty" })
	return h
}

func postFeedback(h *FeedbackHandler, body any) *httptest.ResponseRecorder {
	var raw []byte
	switch b := body.(type) {
	case string:
		raw = []byte(b)
	default:
		raw, _ = json.Marshal(b)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/feedback", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.Send(rec, req)
	return rec
}

func feedbackReply(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out), rec.Body.String())
	return out
}

func TestFeedbackFormIsCheckedBeforeAnythingIsSent(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	cases := []struct {
		name  string
		body  any
		field string
	}{
		{"no kind", map[string]any{"message": "hi"}, "kind"},
		{"another kind", map[string]any{"kind": "praise", "message": "hi"}, "kind"},
		{"no message", map[string]any{"kind": "bug"}, "message"},
		{"a blank message", map[string]any{"kind": "bug", "message": " \n\t "}, "message"},
		{"over 10,000 characters", map[string]any{"kind": "bug", "message": strings.Repeat("é", feedbackMaxMessage+1)}, "message"},
		{"a reply-to that is not an address", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "someone"}, "reply_to"},
		{"a reply-to with a display name", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "A Person <person@example.com>"}, "reply_to"},
		{"a reply-to with a header after it", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "person@example.com\r\nBcc: other@example.com"}, "reply_to"},
		{"a reply-to with two addresses", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "person@example.com,other@example.com"}, "reply_to"},
		{"a reply-to with no dot in the domain", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "person@localhost"}, "reply_to"},
		{"a reply-to with a line separator inside", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "a\u2028b@example.com"}, "reply_to"},
		{"a reply-to with a bidi override at the end", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "person@example.com\u202e"}, "reply_to"},
		{"a reply-to with a zero-width space", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "per\u200bson@example.com"}, "reply_to"},
		{"a reply-to with a no-break space", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "per\u00a0son@example.com"}, "reply_to"},
		{"a reply-to with a C1 control", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "per\u0085son@example.com"}, "reply_to"},
		{"a message of invisible characters only", map[string]any{"kind": "bug", "message": "\u202e\u200b\x00\x1b"}, "message"},
		{"a reply-to with an accent", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "p\u00e9rson@example.com"}, "reply_to"},
		{"a reply-to in another script", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "\u0438\u043c\u044f@example.com"}, "reply_to"},
		{"a reply-to with an internationalised domain", map[string]any{"kind": "feedback", "message": "hi", "reply_to": "person@b\u00fccher.de"}, "reply_to"},
		{"a reply-to over 254 characters", map[string]any{"kind": "feedback", "message": "hi", "reply_to": strings.Repeat("a", 250) + "@example.com"}, "reply_to"},
	}
	for _, c := range cases {
		rec := postFeedback(h, c.body)
		assert.Equal(t, http.StatusBadRequest, rec.Code, c.name)
		out := feedbackReply(t, rec)
		assert.Equal(t, "invalid", out["code"], c.name)
		assert.Equal(t, c.field, out["field"], c.name)
	}
	rec := postFeedback(h, `{"kind": "bug", "message": `)
	assert.Equal(t, http.StatusBadRequest, rec.Code, "a body that is not JSON")
	rec = postFeedback(h, map[string]any{"kind": "bug", "message": strings.Repeat("x", feedbackMaxBody)})
	assert.Equal(t, http.StatusRequestEntityTooLarge, rec.Code, "a body over the cap is refused before it is read to the end")
	assert.Zero(t, hub.calls, "nothing reaches the Hub for a form that is refused")

	rec = postFeedback(h, map[string]any{"kind": "bug", "message": strings.Repeat("é", feedbackMaxMessage)})
	assert.Equal(t, http.StatusOK, rec.Code, "exactly 10,000 characters is taken: %s", rec.Body.String())
	rec = postFeedback(h, map[string]any{"kind": "feedback", "message": "hi", "reply_to": "person@example.com"})
	assert.Equal(t, http.StatusOK, rec.Code, "a plain address is taken: %s", rec.Body.String())
}

func TestFeedbackWithNoHubSaysSoAndSendsNothing(t *testing.T) {
	for _, url := range []string{"", "  ", "http://hub.example.com", "https://hub.example.com/path"} {
		h := NewFeedbackHandler(url)
		rec := httptest.NewRecorder()
		h.Info(rec, httptest.NewRequest(http.MethodGet, "/api/feedback", nil))
		info := feedbackReply(t, rec)
		assert.Equal(t, false, info["available"], "%q: no usable Hub", url)
		assert.Equal(t, FeedbackEmail, info["email"])
		rec = postFeedback(h, map[string]any{"kind": "bug", "message": "it broke"})
		assert.Equal(t, http.StatusServiceUnavailable, rec.Code, url)
		assert.Equal(t, "feedback_unavailable", feedbackReply(t, rec)["code"], url)
	}
}

func TestFeedbackIsForwardedOnceWithOnlyWhatTheFormSays(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-42"}`)
	h := feedbackHandlerFor(ts)
	rec := httptest.NewRecorder()
	h.Info(rec, httptest.NewRequest(http.MethodGet, "/api/feedback", nil))
	info := feedbackReply(t, rec)
	assert.Equal(t, true, info["available"])
	assert.Equal(t, map[string]any{"version": config.ReportedVersion(), "tier": config.TierName, "os": runtime.GOOS, "arch": runtime.GOARCH, "backend": "pty"}, info["diagnostics"],
		"the dialog is shown the diagnostics exactly as they would be sent")

	rec = postFeedback(h, map[string]any{"kind": "bug", "message": "  The terminal froze  ", "reply_to": "person@example.com", "include_diagnostics": true})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	out := feedbackReply(t, rec)
	assert.Equal(t, true, out["ok"])
	assert.Equal(t, "fb-42", out["id"], "the Hub's reference is passed back for the dialog to show")
	assert.Equal(t, 1, hub.calls)
	assert.Equal(t, http.MethodPost, hub.method)
	assert.Equal(t, "/api/v1/feedback", hub.path)
	assert.Equal(t, "Coral", hub.agent, "the User-Agent names Coral only: no version or platform outside the diagnostics")
	for _, name := range []string{"Authorization", "Cookie", "Origin", "Referer", "X-Coral-Install-Id"} {
		assert.Empty(t, hub.header.Get(name), "anonymous at launch: no %s goes to the Hub (the Hub refuses any Origin)", name)
	}
	assert.True(t, strings.HasPrefix(hub.header.Get("Content-Type"), "multipart/form-data; boundary="), "multipart even without images: the Hub answers anything else with 415")
	assert.Equal(t, []string{"report application/json"}, hub.parts, "exactly one report part, first")
	assert.Empty(t, hub.cte, "no part has a Content-Transfer-Encoding (the Hub refuses one)")
	assert.Equal(t, map[string]any{
		"kind": "bug", "message": "The terminal froze", "reply_to": "person@example.com", "client": "coral",
		"diagnostics": map[string]any{"version": config.ReportedVersion(), "tier": config.TierName, "os": runtime.GOOS, "arch": runtime.GOARCH, "backend": "pty"},
	}, hub.body, "the five diagnostics and nothing else")

	rec = postFeedback(h, map[string]any{"kind": "feedback", "message": "Nice", "include_diagnostics": false})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, map[string]any{"kind": "feedback", "message": "Nice", "client": "coral"}, hub.body, "unticked: no diagnostics; no reply-to when none is given")
	assert.Equal(t, "Coral", hub.agent)

	// Characters a person cannot see but a mail reader may act on are dropped before the message goes to the Hub; newlines, tabs, emoji
	// sequences (zero-width joiner) and ordinary text in any script are kept.
	rec = postFeedback(h, map[string]any{"kind": "bug", "message": "one\u2028two\u2029three"})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, "onetwothree", hub.body["message"], "the line and paragraph separators go, as the Hub removes them")

	rec = postFeedback(h, map[string]any{"kind": "bug", "message": "a\x00b\x1b[31mc\x07\r\nline\u202ed\u2066e\u200bf\ufeffg\u00adh\x7fi\u0085j\n\ttab \U0001F469\u200d\U0001F4BB k\u0101"})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, "ab[31mc\nlinedefghij\n\ttab \U0001F469\u200d\U0001F4BB k\u0101", hub.body["message"])
}

func TestFeedbackHubAnswersBecomeClearErrorsAndAreNotRetried(t *testing.T) {
	cases := []struct {
		status   int
		reply    string
		wantCode int
		code     string
		words    string
	}{
		{http.StatusTooManyRequests, `{"error":"slow down"}`, http.StatusTooManyRequests, "hub_rate_limited", "taking no more feedback for now"},
		{http.StatusInternalServerError, `oops`, http.StatusBadGateway, "hub_unreachable", ""},
		{http.StatusServiceUnavailable, `{"error":"busy"}`, http.StatusBadGateway, "hub_busy", "could not take the feedback just now"},
		{http.StatusBadRequest, `{"error":"message\u0007 too\nlong"}`, http.StatusBadGateway, "hub_refused", "message toolong"},
		{http.StatusNotFound, `404 page not found`, http.StatusBadGateway, "hub_feedback_off", "not taking feedback yet"},
		{http.StatusRequestEntityTooLarge, `{"error":"too large"}`, http.StatusBadGateway, "hub_too_large", "too large"},
		{http.StatusUnsupportedMediaType, `{"error":"multipart only"}`, http.StatusBadGateway, "hub_unsupported", "do not agree"},
		{http.StatusForbidden, `{"error":"no Origin"}`, http.StatusBadGateway, "hub_refused", "no Origin"},
		{http.StatusOK, `{"id":"x"}`, http.StatusBadGateway, "hub_unreachable", ""},
		{http.StatusFound, ``, http.StatusBadGateway, "hub_unreachable", ""},
	}
	for _, c := range cases {
		hub, ts := newFakeFeedbackHub(t, c.status, c.reply)
		h := feedbackHandlerFor(ts)
		rec := postFeedback(h, map[string]any{"kind": "bug", "message": "it broke"})
		assert.Equal(t, c.wantCode, rec.Code, "Hub %d", c.status)
		out := feedbackReply(t, rec)
		assert.Equal(t, c.code, out["code"], "Hub %d", c.status)
		if c.words != "" {
			assert.Contains(t, out["error"], c.words, "the Hub's words, without control characters")
		}
		assert.Equal(t, 1, hub.calls, "Hub %d: sent once, never retried", c.status)
		if c.wantCode == http.StatusTooManyRequests {
			assert.Equal(t, "action", rec.Header().Get(httputil.ActionLimitHeader), "the Hub's limit is not a busy Coral either")
		}
	}

	// The Hub's Retry-After reaches the dialog, as seconds, whether the Hub gave seconds or a date; without one, none is invented.
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)
	for _, c := range []struct{ hub, want string }{{"120", "120"}, {now.Add(90 * time.Minute).Format(http.TimeFormat), "5400"}, {"", ""}, {"soon", ""}, {"9999999", "172800"}} {
		hub, ts := newFakeFeedbackHub(t, http.StatusTooManyRequests, `{"error":"Too many reports"}`)
		if c.hub != "" {
			hub.answer = map[string]string{"Retry-After": c.hub}
		}
		h := feedbackHandlerFor(ts)
		h.now = func() time.Time { return now }
		rec := postFeedback(h, map[string]any{"kind": "bug", "message": "it broke"})
		assert.Equal(t, http.StatusTooManyRequests, rec.Code)
		assert.Equal(t, c.want, rec.Header().Get("Retry-After"), "the Hub's Retry-After %q", c.hub)
	}

	_, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{}`)
	h := feedbackHandlerFor(ts)
	ts.Close()
	rec := postFeedback(h, map[string]any{"kind": "bug", "message": "it broke"})
	assert.Equal(t, http.StatusBadGateway, rec.Code)
	assert.Equal(t, "hub_unreachable", feedbackReply(t, rec)["code"], "a Hub that cannot be reached")
}

func TestFeedbackIsLimitedToFivePerHourFromThisCoral(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"x"}`)
	h := feedbackHandlerFor(ts)
	now := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	h.now = func() time.Time { return now }
	for i := 0; i < feedbackRateLimit; i++ {
		require.Equal(t, http.StatusOK, postFeedback(h, map[string]any{"kind": "feedback", "message": "hi"}).Code, "send %d", i+1)
		now = now.Add(time.Minute)
	}
	rec := postFeedback(h, map[string]any{"kind": "feedback", "message": "hi"})
	assert.Equal(t, http.StatusTooManyRequests, rec.Code)
	assert.Equal(t, "rate_limited", feedbackReply(t, rec)["code"])
	assert.Equal(t, "action", rec.Header().Get(httputil.ActionLimitHeader), "this action's own limit, not a busy Coral: the dashboard does not pause or say Coral is busy")
	assert.Equal(t, "3301", rec.Header().Get("Retry-After"), "until the first send of the hour no longer counts (55 min + 1 s)")
	assert.Equal(t, feedbackRateLimit, hub.calls, "the sixth never reaches the Hub")
	assert.Equal(t, http.StatusBadRequest, postFeedback(h, map[string]any{"kind": "feedback"}).Code, "a refused form does not count against the limit")

	now = now.Add(feedbackRateWindow - 4*time.Minute) // an hour after the first send
	assert.Equal(t, http.StatusOK, postFeedback(h, map[string]any{"kind": "feedback", "message": "hi"}).Code, "an hour on, the oldest send no longer counts")
}

func TestFeedbackLogsNeverHoldTheMessageOrTheAddress(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(old) })

	const secretText, address = "my-private-words-4c1d", "person-77@example.com"
	for _, status := range []int{http.StatusAccepted, http.StatusBadRequest, http.StatusTooManyRequests, http.StatusInternalServerError} {
		_, ts := newFakeFeedbackHub(t, status, `{"error":"no"}`)
		h := feedbackHandlerFor(ts)
		postFeedback(h, map[string]any{"kind": "bug", "message": secretText, "reply_to": address, "include_diagnostics": true})
	}
	_, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{}`)
	h := feedbackHandlerFor(ts)
	ts.Close()
	postFeedback(h, map[string]any{"kind": "bug", "message": secretText, "reply_to": address})

	require.Contains(t, logs.String(), "[feedback]", "the sends are logged")
	assert.Contains(t, logs.String(), "chars=21", "the log gives the message's length")
	assert.NotContains(t, logs.String(), secretText, "the message is never logged")
	assert.NotContains(t, logs.String(), address, "the reply-to address is never logged")
}

func TestFeedbackHubTextIsPrintableAndShort(t *testing.T) {
	assert.Equal(t, "ab c", feedbackHubText(" a\x1bb c\u202e ", 10))
	assert.Equal(t, "abc", feedbackHubText("abcdef", 3))
}

// Feedback is the Operator's: an agent's token is refused on both routes before the handler (operatorOnlyRoutes), so an agent cannot read
// the diagnostics or send feedback through Coral Hub in the Operator's name; the dashboard, with no agent token, reaches both.
func TestFeedbackRoutesRefuseAnAgentToken(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-1"}`)
	h := feedbackHandlerFor(ts)
	db, err := storetest.Open(t, filepath.Join(t.TempDir(), "s.db"))
	require.NoError(t, err)
	token, err := db.MintSessionToken(context.Background(), "sid-dev", "claude-dev")
	require.NoError(t, err)
	o := NewIdentityObserver(db, nil, func(*http.Request) bool { return false })
	r := chi.NewRouter()
	r.Use(o.Middleware)
	r.Get("/api/feedback", h.Info)
	r.Post("/api/feedback", h.Send)
	send := func(method, agentToken string) *httptest.ResponseRecorder {
		var body io.Reader
		if method == http.MethodPost {
			body = strings.NewReader(`{"kind":"bug","message":"it broke"}`)
		}
		req := httptest.NewRequest(method, "/api/feedback", body)
		req.Header.Set("Content-Type", "application/json")
		if agentToken != "" {
			req.Header.Set(store.SessionTokenHeader, agentToken)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}
	for _, m := range []string{http.MethodGet, http.MethodPost} {
		assert.NotEmpty(t, operatorOnlyRoutes[m+" /api/feedback"], "%s /api/feedback is in operatorOnlyRoutes", m)
		rec := send(m, token)
		assert.Equal(t, http.StatusForbidden, rec.Code, "%s with an agent token: %s", m, rec.Body.String())
		assert.NotContains(t, rec.Body.String(), "diagnostics", "%s: nothing of the handler's reply", m)
	}
	assert.Zero(t, hub.calls, "an agent's token never reaches the Hub")

	assert.Equal(t, http.StatusOK, send(http.MethodGet, "").Code, "the dashboard reads the form's details")
	rec := send(http.MethodPost, "")
	assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, 1, hub.calls, "and sends")
}

// The Hub takes a reply-to of printable ASCII only, and says so; the dialog shows these words, so they must say what to change.
func TestFeedbackReplyToOutsideASCIIIsRefusedClearly(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"x"}`)
	h := feedbackHandlerFor(ts)
	rec := postFeedback(h, map[string]any{"kind": "feedback", "message": "hi", "reply_to": "jos\u00e9@example.com"})
	assert.Equal(t, http.StatusBadRequest, rec.Code)
	out := feedbackReply(t, rec)
	assert.Equal(t, "reply_to", out["field"])
	assert.Contains(t, out["error"], "plain ASCII")
	assert.Zero(t, hub.calls, "not sent without it, and not sent for the Hub to refuse")
	rec = postFeedback(h, map[string]any{"kind": "feedback", "message": "hi", "reply_to": "first.last+tag@sub.example.co.uk"})
	assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}

// Each diagnostic is sent as the Hub checks it: at most 64 characters of [A-Za-z0-9 ._+-], or left out, and the dialog's list shows the same.
func TestFeedbackDiagnosticsFitTheHubsRule(t *testing.T) {
	for in, want := range map[string]string{
		"1.4.148":               "1.4.148",
		"2.0.61-rc1+build.7":    "2.0.61-rc1+build.7",
		"windows":               "windows",
		"pty\x1b[0m<b>":         "pty0mb",
		"  dev  ":               "dev",
		"caf\u00e9 \u202e":      "caf",
		"\u202e\u200b":          "",
		strings.Repeat("v", 64): strings.Repeat("v", 64),
		strings.Repeat("v", 65): "",
	} {
		assert.Equal(t, want, feedbackHubDiagnostic(in), "%q", in)
	}
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"x"}`)
	h := feedbackHandlerFor(ts)
	h.SetBackend(func() string { return "\u202e" })
	rec := httptest.NewRecorder()
	h.Info(rec, httptest.NewRequest(http.MethodGet, "/api/feedback", nil))
	diag := feedbackReply(t, rec)["diagnostics"].(map[string]any)
	assert.NotContains(t, diag, "backend", "a value with nothing left is not shown")
	require.Equal(t, http.StatusOK, postFeedback(h, map[string]any{"kind": "bug", "message": "hi", "include_diagnostics": true}).Code)
	sent := hub.body["diagnostics"].(map[string]any)
	assert.NotContains(t, sent, "backend", "... nor sent")
	assert.Equal(t, diag, sent, "the dialog shows exactly what is sent")
}

// The browser may post JSON to this Coral ("Send without images" does), but the Hub takes multipart only (415 otherwise): Coral always forwards
// multipart, the report part alone when there are no images. The fake Hub answers 415 to anything else, as the real one does.
func TestFeedbackSentAsJSONReachesTheHubAsMultipart(t *testing.T) {
	hub, ts := newFakeFeedbackHub(t, http.StatusAccepted, `{"id":"fb-json"}`)
	h := feedbackHandlerFor(ts)
	rec := postFeedback(h, map[string]any{"kind": "bug", "message": "sent again without the screenshot", "include_diagnostics": true})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, "fb-json", feedbackReply(t, rec)["id"])
	assert.True(t, strings.HasPrefix(hub.header.Get("Content-Type"), "multipart/form-data; boundary="))
	assert.Equal(t, []string{"report application/json"}, hub.parts, "one report part and no image parts")
	assert.Equal(t, "sent again without the screenshot", hub.body["message"])
}

// #674: the Hub's reference is untrusted text. It reaches the dialog printable and at most feedbackMaxHubID characters, and with no id from the
// Hub none is made up.
func TestFeedbackHubReferenceIsCleanedCappedAndNeverInvented(t *testing.T) {
	for _, c := range []struct{ hub, want string }{
		{`{"id":"0123456789abcdef"}`, "0123456789abcdef"},
		{`{"id":"ab\u001b[31mcd\u0007\u200eef"}`, "ab[31mcdef"},
		{`{"id":"` + strings.Repeat("x", 500) + `"}`, strings.Repeat("x", feedbackMaxHubID)},
		{`{}`, ""},
	} {
		_, ts := newFakeFeedbackHub(t, http.StatusAccepted, c.hub)
		rec := postFeedback(feedbackHandlerFor(ts), map[string]any{"kind": "feedback", "message": "hello", "include_diagnostics": false})
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		assert.Equal(t, c.want, feedbackReply(t, rec)["id"], c.hub)
	}
}
