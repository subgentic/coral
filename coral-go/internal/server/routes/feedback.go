package routes

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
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
// forwards it to its Coral Hub, which stores it for Coral's makers to read in the Hub's admin console (no mail is sent). The browser never calls the Hub itself. It is a person's explicit action, apart from
// telemetry: it is sent with CORAL_TELEMETRY_DISABLED=1 too, and only when Send is pressed. Nothing else about this computer goes with it: the
// diagnostics are five named values, and only when the person leaves "Include diagnostics" ticked; images only when the person attaches them
// (feedback_images.go). What the Hub receives is in feedback_hub_contract.go.

// FeedbackEmail is the address the dialog's "Email us instead" link writes to (a mailto: the person's own mail app sends). Empty hides the link.
const FeedbackEmail = "support@subgentic.ai"

// feedbackMaxHubID caps the reference the Hub answers with (16 hex today): untrusted text, kept printable and short, shown after sending so the
// person can quote it to have the report deleted. With none, no reference is shown.
const feedbackMaxHubID = 64

const (
	feedbackMaxMessage        = 10000                                                              // characters, as the dialog counts them
	feedbackMaxReplyTo        = 254                                                                // an email address's longest
	feedbackMaxBody           = 64 << 10                                                           // the form as JSON (the request, or its "form" part): a 10,000-character message in JSON escapes fits
	feedbackMaxUpload         = feedbackMaxImages*feedbackMaxImageBytes + feedbackMaxBody + 64<<10 // the multipart request: the form, three images and the parts' headers
	feedbackRateLimit         = 5                                                                  // sends that reach the Hub ...
	feedbackRateWindow        = time.Hour                                                          // ... per hour, from this Coral
	feedbackHubTimeout        = 15 * time.Second
	feedbackHubBytesPerSecond = 128 << 10 // the slowest upload allowed for: a send with images gets a second more for each 128 KiB
	feedbackMaxHubReply       = 4 << 10
	feedbackMaxHubWords       = 200     // characters of the Hub's own error shown to the person
	feedbackUserAgent         = "Coral" // no version or platform: those go only in the diagnostics, when ticked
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
		Timeout:       feedbackHubTimeout + feedbackMaxUpload/feedbackHubBytesPerSecond*time.Second, // each send's own deadline is shorter (forward)
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// Info is GET /api/feedback: whether Send can reach a Hub, the email address for the link ("" hides it), and the diagnostics exactly as
// "Include diagnostics" would send them, for the dialog's "What's included".
func (h *FeedbackHandler) Info(w http.ResponseWriter, r *http.Request) {
	types := []string{"image/png", "image/jpeg", "image/gif", "image/webp"}
	writeJSON(w, http.StatusOK, map[string]any{"available": h.hubURL != "", "email": FeedbackEmail, "diagnostics": h.diagnostics(),
		"images": map[string]any{"max": feedbackMaxImages, "max_bytes": feedbackMaxImageBytes, "types": types}})
}

func (h *FeedbackHandler) diagnostics() *feedbackDiagnostics {
	d := feedbackHubDiagnostic
	return &feedbackDiagnostics{Version: d(config.ReportedVersion()), Tier: d(config.TierName), OS: d(runtime.GOOS), Arch: d(runtime.GOARCH), Backend: d(h.backend())}
}

type feedbackRequest struct {
	Kind               string `json:"kind"`
	Message            string `json:"message"`
	ReplyTo            string `json:"reply_to"`
	IncludeDiagnostics bool   `json:"include_diagnostics"`
}

// Send is POST /api/feedback {"kind": "bug"|"feedback", "message", "reply_to"?, "include_diagnostics"} as JSON, or, with images, as
// multipart/form-data: that JSON in a "form" part and up to three "image" parts (the Hub gets it as its "report" part). 200 {"ok": true, "id"} when the Hub took
// it; 400 for a bad form; 503 feedback_unavailable with no Hub; 429 rate_limited (this Coral's limit) or hub_rate_limited, with Retry-After when
// known; 502 with the Hub's answer as a code (feedbackHubAnswer: hub_feedback_off, hub_image_refused, hub_too_large, hub_unsupported,
// hub_busy, hub_refused) or hub_unreachable. It is sent once: a failure is never retried here, so a slow Hub cannot get it twice.
func (h *FeedbackHandler) Send(w http.ResponseWriter, r *http.Request) {
	var req feedbackRequest
	var raw [][]byte
	var err error
	if isMultipartForm(r) {
		req, raw, err = readFeedbackMultipart(w, r)
	} else {
		err = decodeJSONMax(w, r, &req, feedbackMaxBody)
	}
	if err != nil {
		var tooBig *http.MaxBytesError
		var refused feedbackFormError
		switch {
		case errors.As(err, &tooBig):
			writeError(w, http.StatusRequestEntityTooLarge, "body_too_large", "the feedback is too long")
		case errors.As(err, &refused):
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": refused.why, "code": "invalid", "field": refused.field})
		default:
			writeError(w, http.StatusBadRequest, "bad_request", "the feedback could not be read")
		}
		return
	}
	out, field, why := validateFeedback(req)
	if why != "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": why, "code": "invalid", "field": field})
		return
	}
	images := make([]feedbackImage, 0, len(raw))
	imageBytes := 0
	for _, data := range raw {
		img, why := cleanFeedbackImage(data)
		if why != "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": why, "code": "invalid", "field": "images"})
			return
		}
		images = append(images, img)
		imageBytes += len(img.data)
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
	status, id, hubWords, retryAfter, err := h.forward(r.Context(), out, images)
	// The log names the kind, the length and the outcome, and for images their count and total size; never the message, the reply-to address,
	// an image or a file name.
	attrs := []any{"kind", out.Kind, "chars", utf8.RuneCountInString(out.Message), "reply_to", out.ReplyTo != "", "diagnostics", out.Diagnostics != nil,
		"images", len(images), "image_bytes", imageBytes, "hub_status", status}
	if err != nil {
		slog.Warn("[feedback] the Coral Hub could not be reached", append(attrs, "error", err)...)
		writeError(w, http.StatusBadGateway, "hub_unreachable", "Coral Hub could not be reached")
		return
	}
	answer := feedbackHubAnswer(status, hubWords, len(images), retryAfter, h.now())
	switch answer.code {
	case "ok":
		slog.Info("[feedback] sent", attrs...)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
	case "hub_rate_limited":
		slog.Info("[feedback] the Coral Hub's limit was reached", attrs...)
		httputil.WriteActionLimit(w, answer.retryAfter, answer.code, answer.words)
	default:
		slog.Warn("[feedback] the Coral Hub did not take it", append(attrs, "outcome", answer.code)...)
		writeError(w, answer.status, answer.code, answer.words)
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
		if !feedbackReplyToASCII(reply) {
			return out, "reply_to", "The reply-to email can use only plain ASCII letters, digits and symbols: no spaces, accents or other scripts"
		}
		if len(reply) > feedbackMaxReplyTo || !plainEmailAddress(reply) {
			return out, "reply_to", "The reply-to email is not an email address"
		}
		out.ReplyTo = reply
	}
	return out, "", ""
}

// cleanFeedbackText drops what a person cannot see but a mail reader may act on: control characters other than newline and tab (NUL, ESC,
// BEL, CR, DEL, C1) and format characters (Cf: bidi overrides and isolates, zero-width spaces, BOM, soft hyphen), except the zero-width
// joiner and non-joiner, which emoji sequences and some scripts need, and the line and paragraph separators U+2028 and U+2029, which the Hub
// removes too (so what the person is told matches what the Hub takes). The message is passed on to Coral Hub, which stores it.
func cleanFeedbackText(s string) string {
	return strings.Map(func(c rune) rune {
		switch {
		case c == '\n' || c == '\t' || c == 0x200c || c == 0x200d:
			return c
		case unicode.IsControl(c) || unicode.Is(unicode.Cf, c) || c == 0x2028 || c == 0x2029:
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

// forward posts the feedback to the Hub once and reads its answer: the status, the reference id on success, the Hub's own words on a refusal
// (cut short and stripped of control characters, as the dialog shows them as text) and its Retry-After. The request carries no Hub auth and no
// Origin header (feedback_hub_contract.go).
func (h *FeedbackHandler) forward(ctx context.Context, report feedbackHubRequest, images []feedbackImage) (int, string, string, string, error) {
	data, contentType, err := feedbackHubBody(report, images)
	if err != nil {
		return 0, "", "", "", err
	}
	timeout := feedbackHubTimeout
	if len(images) > 0 {
		timeout += time.Duration(len(data)/feedbackHubBytesPerSecond) * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, h.hubURL+feedbackHubPath, bytes.NewReader(data))
	if err != nil {
		return 0, "", "", "", err
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", feedbackUserAgent)
	resp, err := h.client.Do(req)
	if err != nil {
		return 0, "", "", "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, feedbackMaxHubReply))
	var reply struct {
		ID    string `json:"id"`
		Error string `json:"error"`
	}
	_ = json.Unmarshal(raw, &reply)
	return resp.StatusCode, feedbackHubText(reply.ID, feedbackMaxHubID), feedbackHubText(reply.Error, feedbackMaxHubWords), resp.Header.Get("Retry-After"), nil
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

// feedbackFormError is a form the person can fix, for the field it names.
type feedbackFormError struct{ field, why string }

func (e feedbackFormError) Error() string { return e.field + ": " + e.why }

func isMultipartForm(r *http.Request) bool {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return err == nil && mt == "multipart/form-data"
}

// readFeedbackMultipart reads a send with images: one "form" part (the form as JSON) and up to feedbackMaxImages "image" parts, read as they
// stream (nothing is written to disk) with the whole request held to feedbackMaxUpload and each image to feedbackMaxImageBytes. A part's file
// name and declared type are ignored: cleanFeedbackImage decides from the bytes. Any other part, or a second form, is refused.
func readFeedbackMultipart(w http.ResponseWriter, r *http.Request) (feedbackRequest, [][]byte, error) {
	var req feedbackRequest
	r.Body = http.MaxBytesReader(w, r.Body, feedbackMaxUpload)
	mr, err := r.MultipartReader()
	if err != nil {
		return req, nil, err
	}
	var images [][]byte
	reports := 0
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return req, nil, err
		}
		switch part.FormName() {
		case "form":
			if reports++; reports > 1 {
				return req, nil, errors.New("a second form part")
			}
			data, err := io.ReadAll(io.LimitReader(part, feedbackMaxBody+1))
			if err != nil {
				return req, nil, err
			}
			if len(data) > feedbackMaxBody {
				return req, nil, &http.MaxBytesError{Limit: feedbackMaxBody}
			}
			if err := json.Unmarshal(data, &req); err != nil {
				return req, nil, err
			}
		case "image":
			if len(images) == feedbackMaxImages {
				return req, nil, feedbackFormError{"images", fmt.Sprintf("Up to %d images can be attached", feedbackMaxImages)}
			}
			data, err := io.ReadAll(io.LimitReader(part, feedbackMaxImageBytes+1))
			if err != nil {
				return req, nil, err
			}
			if len(data) > feedbackMaxImageBytes {
				return req, nil, feedbackFormError{"images", fmt.Sprintf("Each image can be at most %d MB", feedbackMaxImageBytes>>20)}
			}
			images = append(images, data)
		default:
			return req, nil, errors.New("an unknown part")
		}
		_ = part.Close()
	}
	if reports == 0 {
		return req, nil, errors.New("no form part")
	}
	return req, images, nil
}
