package routes

import (
	"bytes"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/textproto"
)

// The Coral Hub side of in-app feedback (#620), all in this file so it is easy to change while coral-hub confirms it:
//
//	POST {hub}/api/v1/feedback
//	Content-Type: multipart/form-data
//	  part "report" (application/json): feedbackHubRequest
//	  part "image"  (image/png, image/jpeg, image/gif or image/webp), 0 to 3 of them, each with a file name Coral makes up (image-1.png ...),
//	                never the person's own; each at most feedbackMaxImageBytes, its type checked from its bytes, its metadata removed.
//	202 {"id": "<reference>"} when it is taken, 429 when the Hub's limit is reached, another 4xx with {"error": "<why>"} otherwise.
//
// The message and the reply-to are what a person typed: untrusted text, with control and format characters already removed
// (cleanFeedbackText) and the reply-to a bare address (plainEmailAddress).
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
