package routes

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strconv"
	"strings"
	"time"
)

// The Coral Hub side of in-app feedback (#620), all in this file, as coral-hub's Security set the terms for it (#624):
//
//	POST {hub}/api/v1/feedback
//	Content-Type: multipart/form-data (always, with or without images; the Hub answers anything else with 415)
//	  part "report" (application/json), exactly one and first, at most 64 KiB: feedbackHubRequest, its keys exactly kind, message, reply_to,
//	                diagnostics and client (the Hub refuses an unknown key)
//	  part "image"  (image/png, image/jpeg, image/gif or image/webp), 0 to 3 of them, each with a file name Coral makes up (image-1.png ...),
//	                never the person's own; each at most feedbackMaxImageBytes, its type checked from its bytes, its metadata removed
//	                (the Hub ignores names and types, and decodes and re-encodes every image itself)
//	No part has a Content-Transfer-Encoding header (the Hub refuses one).
//
// Anonymous at launch: the request carries no Hub auth of any kind (no Authorization header, no cookie, no account, no install id) and no Origin
// header (the Hub refuses any request with one, 403). Auth for linked installs is a later step, on both sides.
//
// The Hub's answers (feedbackHubAnswer turns each into what the dialog says; nothing is retried):
//
//	202 {"id": "<16 hex>"}  stored: the Hub keeps it for its admin console (no mail is sent); the id is the reference to quote to have it deleted
//	400 {"error"}           a refused report; with image parts, usually an image the Hub cannot take: too large for it, or one it cannot
//	                        read (it refuses some progressive JPEGs from about 5.6 MP, and WebP and 16-bit PNG from about 11 MP, well
//	                        under the 20 MP Coral checks), or images switched off on that Hub (CORAL_HUB_FEEDBACK_IMAGES)
//	404                     feedback is switched off on that Hub (CORAL_HUB_FEEDBACK)
//	413, 415                too large; not multipart
//	429 + Retry-After       the Hub's limits, totals for all its users: 5 reports an hour, 15 a day and 10 images a day; a person may
//	                        have to wait until the next day, so the dialog never promises a quick retry
//	503 {"error"}           the Hub could not take it now
//
// The message, the reply-to and the diagnostics are cleaned here to the Hub's own rules, so a person sees a refusal in the dialog rather than
// from the Hub: the message without control, format and line/paragraph separator characters (cleanFeedbackText), the reply-to a bare
// printable-ASCII address of at most 254 bytes (feedbackReplyToASCII, plainEmailAddress), each diagnostic at most 64 characters of
// [A-Za-z0-9 ._+-] (feedbackHubDiagnostic).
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
// A value the Hub's rule cannot carry is left out (an empty field is not sent).
type feedbackDiagnostics struct {
	Version string `json:"version,omitempty"`
	Tier    string `json:"tier,omitempty"`
	OS      string `json:"os,omitempty"`
	Arch    string `json:"arch,omitempty"`
	Backend string `json:"backend,omitempty"`
}

const feedbackMaxDiagnostic = 64 // characters of [A-Za-z0-9 ._+-] in each diagnostic, as the Hub checks them

// feedbackHubDiagnostic is a diagnostic value as the Hub takes it: only [A-Za-z0-9 ._+-] kept, trimmed; "" (left out) when nothing is left
// or it is longer than the Hub allows, rather than sending a cut value that would read as another version.
func feedbackHubDiagnostic(s string) string {
	s = strings.TrimSpace(strings.Map(func(c rune) rune {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == ' ', c == '.', c == '_', c == '+', c == '-':
			return c
		}
		return -1
	}, s))
	if len(s) > feedbackMaxDiagnostic {
		return ""
	}
	return s
}

// feedbackReplyToASCII is the Hub's first rule for a reply-to: printable ASCII only (no space, no accents, no other scripts).
func feedbackReplyToASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x21 || s[i] > 0x7e {
			return false
		}
	}
	return true
}

// feedbackHubOutcome is what this Coral answers the dialog after the Hub answered: its status, code and words, and for a limit the seconds
// until it may be tried again (0 when the Hub did not say).
type feedbackHubOutcome struct {
	status     int
	code       string
	words      string
	retryAfter int
}

const feedbackMaxRetryAfter = 2 * 24 * 60 * 60 // a Retry-After further off than two days is shown as two days

// feedbackHubAnswer maps the Hub's answer (status, its cleaned words, whether images were sent and its Retry-After) to the dialog's.
func feedbackHubAnswer(status int, hubWords string, images int, retryAfter string, now time.Time) feedbackHubOutcome {
	with := func(fixed string) string {
		if hubWords != "" {
			return fixed + ": " + hubWords
		}
		return fixed
	}
	switch {
	case status == http.StatusAccepted:
		return feedbackHubOutcome{status: http.StatusOK, code: "ok"}
	case status == http.StatusTooManyRequests:
		return feedbackHubOutcome{status: http.StatusTooManyRequests, code: "hub_rate_limited", words: "Coral Hub is taking no more feedback for now", retryAfter: parseRetryAfter(retryAfter, now)}
	case status == http.StatusNotFound:
		return feedbackHubOutcome{status: http.StatusBadGateway, code: "hub_feedback_off", words: "Coral Hub is not taking feedback yet"}
	case status == http.StatusBadRequest && images > 0:
		return feedbackHubOutcome{status: http.StatusBadGateway, code: "hub_image_refused", words: with("Coral Hub could not take an attached image: it may be too large or unreadable")}
	case status == http.StatusRequestEntityTooLarge:
		return feedbackHubOutcome{status: http.StatusBadGateway, code: "hub_too_large", words: "Coral Hub found the feedback too large"}
	case status == http.StatusUnsupportedMediaType:
		return feedbackHubOutcome{status: http.StatusBadGateway, code: "hub_unsupported", words: "This Coral and Coral Hub do not agree on how feedback is sent"}
	case status == http.StatusServiceUnavailable:
		return feedbackHubOutcome{status: http.StatusBadGateway, code: "hub_busy", words: "Coral Hub could not take the feedback just now"}
	case status >= 400 && status < 500:
		return feedbackHubOutcome{status: http.StatusBadGateway, code: "hub_refused", words: with("Coral Hub did not take the feedback")}
	}
	return feedbackHubOutcome{status: http.StatusBadGateway, code: "hub_unreachable", words: "Coral Hub could not take the feedback just now"}
}

// parseRetryAfter reads a Retry-After of seconds or an HTTP date as seconds from now, at most feedbackMaxRetryAfter; 0 when absent or unreadable.
func parseRetryAfter(v string, now time.Time) int {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	secs := 0
	if n, err := strconv.Atoi(v); err == nil {
		secs = n
	} else if t, err := http.ParseTime(v); err == nil {
		secs = int(math.Ceil(t.Sub(now).Seconds()))
	}
	if secs <= 0 {
		return 0
	}
	return min(secs, feedbackMaxRetryAfter)
}

// feedbackHubBody is the request body for the Hub and its Content-Type (with the multipart boundary).
func feedbackHubBody(report feedbackHubRequest, images []feedbackImage) ([]byte, string, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", `form-data; name="report"`)
	h.Set("Content-Type", "application/json")
	part, err := mw.CreatePart(h)
	if err != nil {
		return nil, "", err
	}
	if err := json.NewEncoder(part).Encode(report); err != nil {
		return nil, "", err
	}
	for i, img := range images {
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="image"; filename="image-%d%s"`, i+1, img.ext))
		h.Set("Content-Type", img.mediaType)
		part, err := mw.CreatePart(h)
		if err != nil {
			return nil, "", err
		}
		if _, err := part.Write(img.data); err != nil {
			return nil, "", err
		}
	}
	if err := mw.Close(); err != nil {
		return nil, "", err
	}
	return buf.Bytes(), mw.FormDataContentType(), nil
}
