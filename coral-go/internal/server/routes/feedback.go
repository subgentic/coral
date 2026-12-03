package routes

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/mail"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/httputil"
)

// In-app feedback and bug reports (#620, the Operator's request): the dashboard's feedback icon opens a dialog whose Send posts here, and this Coral
// forwards it to its Coral Hub, which mails it to Coral's makers. The browser never calls the Hub itself. It is a person's explicit action, apart from
// telemetry: it is sent with CORAL_TELEMETRY_DISABLED=1 too, and only when Send is pressed. Nothing else about this computer goes with it: the
// diagnostics are five named values, and only when the person leaves "Include diagnostics" ticked.

// FeedbackEmail is the address the dialog's "Email us instead" link writes to (a mailto: the person's own mail app sends). Empty hides the link.
const FeedbackEmail = ""

// The Hub's side of the contract, in one place (proposed to coral-hub, #620): POST {hub}/api/v1/feedback with feedbackHubRequest as JSON;
// 202 {"id": "<reference>"} when it is taken, 429 when the Hub's limit is reached, another 4xx with {"error": "<why>"} otherwise.
const feedbackHubPath = "/api/v1/feedback"

type feedbackHubRequest struct {
	Kind        string               `json:"kind"`
	Message     string               `json:"message"`
	ReplyTo     string               `json:"reply_to,omitempty"`
	Diagnostics *feedbackDiagnostics `json:"diagnostics,omitempty"`
	Client      string               `json:"client"`
}

// feedbackDiagnostics is everything "Include diagnostics" sends, and the dialog's "What's included" names each field: no install id, no paths, no
// session or board content, no logs.
type feedbackDiagnostics struct {
	Version string `json:"version"`
	Tier    string `json:"tier"`
	OS      string `json:"os"`
	Arch    string `json:"arch"`
	Backend string `json:"backend"`
}

const (
	feedbackMaxMessage  = 10000     // characters, as the dialog counts them
	feedbackMaxReplyTo  = 254       // an email address's longest
	feedbackMaxBody     = 64 << 10  // the request: a 10,000-character message in JSON escapes fits
	feedbackRateLimit   = 5         // sends that reach the Hub ...
	feedbackRateWindow  = time.Hour // ... per hour, from this Coral
	feedbackHubTimeout  = 15 * time.Second
	feedbackMaxHubReply = 4 << 10
	feedbackMaxHubWords = 200     // characters of the Hub's own error shown to the person
	feedbackUserAgent   = "Coral" // no version or platform: those go only in the diagnostics, when ticked
)

// FeedbackHandler serves GET and POST /api/feedback.
type FeedbackHandler struct {
	hubURL  string // the normalized Coral Hub origin, "" when this Coral has none (dev tier, --cloud-url off)
	backend func() string
	client  *http.Client
	now     func() time.Time

	mu   sync.Mutex
	sent []time.Time // when the sends of the last feedbackRateWindow reached for the Hub
}

// NewFeedbackHandler takes the configured Coral Hub URL (--cloud-url, CORAL_CLOUD_URL or the tier's default); one that is off or not a valid
// Hub origin leaves feedback to the email link.
func NewFeedbackHandler(cloudURL string) *FeedbackHandler {
	h := &FeedbackHandler{client: newFeedbackHTTPClient(), now: time.Now, backend: func() string { return "unknown" }}
	if strings.TrimSpace(cloudURL) != "" {
		if u, err := cloud.NormalizeHubURL(cloudURL); err == nil {
			h.hubURL = u
		} else {
			slog.Warn("[feedback] the Coral Hub URL is not usable, so feedback offers the email link only", "error", err)
		}
	}
	return h
}

// SetBackend gives the diagnostics the session terminal's kind (tmux or pty).
func (h *FeedbackHandler) SetBackend(f func() string) {
	if f != nil {
		h.backend = f
	}
}

// newFeedbackHTTPClient is the Hub client's settings (certificates checked, TLS 1.2+, no redirects, short timeouts) with a User-Agent that names
// only Coral, so a person who unticks the diagnostics sends no version or platform in a header either.
func newFeedbackHTTPClient() *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.DialContext = (&net.Dialer{Timeout: 10 * time.Second}).DialContext
	tr.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	tr.ResponseHeaderTimeout = feedbackHubTimeout
	return &http.Client{
		Transport:     tr,
		Timeout:       feedbackHubTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// Info is GET /api/feedback: whether Send can reach a Hub, the email address for the link ("" hides it), and the diagnostics exactly as
// "Include diagnostics" would send them, for the dialog's "What's included".
func (h *FeedbackHandler) Info(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"available": h.hubURL != "", "email": FeedbackEmail, "diagnostics": h.diagnostics()})
}

func (h *FeedbackHandler) diagnostics() *feedbackDiagnostics {
	return &feedbackDiagnostics{Version: config.ReportedVersion(), Tier: config.TierName, OS: runtime.GOOS, Arch: runtime.GOARCH, Backend: h.backend()}
}

type feedbackRequest struct {
	Kind               string `json:"kind"`
	Message            string `json:"message"`
	ReplyTo            string `json:"reply_to"`
	IncludeDiagnostics bool   `json:"include_diagnostics"`
}

// Send is POST /api/feedback {"kind": "bug"|"feedback", "message", "reply_to"?, "include_diagnostics"}. 200 {"ok": true, "id"} when the Hub took
// it; 400 for a bad form; 503 feedback_unavailable with no Hub; 429 rate_limited (this Coral's limit) or hub_rate_limited; 502 hub_unreachable or
// hub_refused. It is sent once: a failure is never retried here, so a slow Hub cannot get it twice.
func (h *FeedbackHandler) Send(w http.ResponseWriter, r *http.Request) {
	var req feedbackRequest
	if err := decodeJSONMax(w, r, &req, feedbackMaxBody); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "body_too_large", "the feedback is too long")
			return
		}
		writeError(w, http.StatusBadRequest, "bad_request", "the feedback could not be read")
		return
	}
	out, field, why := validateFeedback(req)
	if why != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": why, "code": "invalid", "field": field})
		return
	}
	if h.hubURL == "" {
		writeError(w, http.StatusServiceUnavailable, "feedback_unavailable", "This Coral has no Coral Hub to send feedback through")
		return
	}
	// The two limits are this action's own, not a busy Coral (httputil.WriteActionLimit): the dashboard's overload logic does not pause or say "Coral is busy".
	if wait, ok := h.take(); !ok {
		httputil.WriteActionLimit(w, int(wait.Seconds())+1, "rate_limited", "Feedback was sent 5 times in the last hour from this Coral; try again later")
		return
	}
	if req.IncludeDiagnostics {
		out.Diagnostics = h.diagnostics()
	}
	status, id, hubWords, err := h.forward(r.Context(), out)
	// The log names the kind, the length and the outcome; never the message or the reply-to address.
	attrs := []any{"kind", out.Kind, "chars", utf8.RuneCountInString(out.Message), "reply_to", out.ReplyTo != "", "diagnostics", out.Diagnostics != nil, "hub_status", status}
	switch {
	case err != nil:
		slog.Warn("[feedback] the Coral Hub could not be reached", append(attrs, "error", err)...)
		writeError(w, http.StatusBadGateway, "hub_unreachable", "Coral Hub could not be reached")
	case status == http.StatusTooManyRequests:
		slog.Info("[feedback] the Coral Hub's limit was reached", attrs...)
		httputil.WriteActionLimit(w, 0, "hub_rate_limited", "Coral Hub is taking no more feedback from here for now; try again later")
	case status >= 200 && status < 300:
		slog.Info("[feedback] sent", attrs...)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
	case status >= 400 && status < 500:
		slog.Warn("[feedback] the Coral Hub refused it", attrs...)
		msg := "Coral Hub did not take the feedback"
		if hubWords != "" {
			msg += ": " + hubWords
		}
		writeError(w, http.StatusBadGateway, "hub_refused", msg)
	default:
		slog.Warn("[feedback] the Coral Hub failed", attrs...)
		writeError(w, http.StatusBadGateway, "hub_unreachable", "Coral Hub could not take the feedback just now")
	}
}

// validateFeedback checks the form and returns what is sent, or the field at fault and why.
func validateFeedback(req feedbackRequest) (feedbackHubRequest, string, string) {
	out := feedbackHubRequest{Client: "coral"}
	switch req.Kind {
	case "bug", "feedback":
		out.Kind = req.Kind
	default:
		return out, "kind", "kind must be bug or feedback"
	}
	msg := strings.TrimSpace(cleanFeedbackText(req.Message))
	if msg == "" {
		return out, "message", "Write a message"
	}
	if !utf8.ValidString(msg) {
		return out, "message", "the message is not valid text"
	}
	if n := utf8.RuneCountInString(msg); n > feedbackMaxMessage {
		return out, "message", "The message is longer than 10,000 characters"
	}
	out.Message = msg
	reply := strings.TrimSpace(req.ReplyTo)
	if reply != "" {
		if len(reply) > feedbackMaxReplyTo || !plainEmailAddress(reply) {
			return out, "reply_to", "The reply-to email is not an email address"
		}
		out.ReplyTo = reply
	}
	return out, "", ""
}

// cleanFeedbackText drops what a person cannot see but a mail reader may act on: control characters other than newline and tab (NUL, ESC,
// BEL, CR, DEL, C1) and format characters (Cf: bidi overrides and isolates, zero-width spaces, BOM, soft hyphen), except the zero-width
// joiner and non-joiner, which emoji sequences and some scripts need. The message is passed on to Coral Hub, which mails it.
func cleanFeedbackText(s string) string {
	return strings.Map(func(c rune) rune {
		switch {
		case c == '\n' || c == '\t' || c == 0x200c || c == 0x200d:
			return c
		case unicode.IsControl(c) || unicode.Is(unicode.Cf, c):
			return -1
		}
		return c
	}, s)
}

// plainEmailAddress is a bare address like name@example.com: no display name, no angle brackets, no spaces, control or format characters (a header
// cannot be added through it), with a dot in the domain.
func plainEmailAddress(s string) bool {
	for _, c := range s {
		if c <= ' ' || unicode.IsControl(c) || unicode.IsSpace(c) || unicode.Is(unicode.Cf, c) || c == '<' || c == '>' || c == ',' || c == ';' || c == '"' {
			return false
		}
	}
	a, err := mail.ParseAddress(s)
	if err != nil || a.Name != "" || a.Address != s {
		return false
	}
	at := strings.LastIndexByte(s, '@')
	return at > 0 && strings.Contains(s[at+1:], ".")
}

// take counts a send against this Coral's limit, or reports the limit reached and how long until the oldest send no longer counts.
func (h *FeedbackHandler) take() (time.Duration, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	kept := h.sent[:0]
	for _, t := range h.sent {
		if now.Sub(t) < feedbackRateWindow {
			kept = append(kept, t)
		}
	}
	h.sent = kept
	if len(h.sent) >= feedbackRateLimit {
		return feedbackRateWindow - now.Sub(h.sent[0]), false
	}
	h.sent = append(h.sent, now)
	return 0, true
}

// forward posts the feedback to the Hub once and reads its answer: the status, the reference id on success, and the Hub's own words on a refusal
// (cut short and stripped of control characters, as the dialog shows them as text).
func (h *FeedbackHandler) forward(ctx context.Context, body feedbackHubRequest) (int, string, string, error) {
	data, err := json.Marshal(body)
	if err != nil {
		return 0, "", "", err
	}
	ctx, cancel := context.WithTimeout(ctx, feedbackHubTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.hubURL+feedbackHubPath, bytes.NewReader(data))
	if err != nil {
		return 0, "", "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", feedbackUserAgent)
	resp, err := h.client.Do(req)
	if err != nil {
		return 0, "", "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, feedbackMaxHubReply))
	var reply struct {
		ID    string `json:"id"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(raw, &reply)
	return resp.StatusCode, feedbackHubText(reply.ID, 100), feedbackHubText(reply.Error, feedbackMaxHubWords), nil
}

// feedbackHubText is a string from the Hub fit to show: printable characters only, at most n of them.
func feedbackHubText(s string, n int) string {
	var b strings.Builder
	count := 0
	for _, c := range strings.TrimSpace(s) {
		if count >= n {
			break
		}
		if unicode.IsControl(c) || !unicode.IsPrint(c) && c != ' ' {
			continue
		}
		b.WriteRune(c)
		count++
	}
	return b.String()
}
