package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/subgentic/coral/internal/clierr"
	"github.com/subgentic/coral/internal/clihttp"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/hooks"
	"github.com/subgentic/coral/internal/mediatype"
)

// The result of a goal (#21811, the Operator): closing a goal sends its finished result to the Operator's Needs you, or says why there is none. `goal close` takes --result <file or coral://artifacts link> or
// --no-result "why", and refuses to close with neither: a result posted as plain text never reached Needs you, and the one agent that knew what was finished had to remember a three-step upload.

const goalResultWords = `goal close needs --result <file or coral://artifacts/<digest> link> (the finished result, sent to the Operator's Needs you) or --no-result "why there is none"`

var resultLinkRe = regexp.MustCompile(`^(?:coral://artifacts/)?([0-9a-f]{64})$`)

// sendGoalResult puts the goal's result in the Operator's Needs you as a finished result (kind done) and returns its digest. A file is uploaded as a file for the goal; a link is the newest version of a file the
// team already has (or was sent), sent for review. The question is one line.
func sendGoalResult(goal int64, result string) (digest string, approved bool, err error) {
	question := fmt.Sprintf("Goal #%d is closed: is its result right?", goal)
	sid := hooks.ResolveSessionID("")
	if sid == "" {
		return "", false, fmt.Errorf("the result goes to the Operator's Needs you from an agent session: no Coral agent session here (no tmux session name or CORAL_SESSION_NAME)")
	}
	if m := resultLinkRe.FindStringSubmatch(strings.TrimSpace(result)); m != nil {
		payload, _ := json.Marshal(map[string]any{"question": question, "skip_if_approved": true}) // a result the Operator already approved is not reviewed again (task #26029)
		data, status, cerr := apiCallRawAt("/api/agent", "POST", "/artifacts/"+m[1]+"/review?session_id="+url.QueryEscape(sid), json.RawMessage(payload), time.Minute)
		if cerr != nil {
			return "", false, cerr
		}
		if status < 200 || status >= 300 {
			return "", false, fmt.Errorf("could not send the result for review: %s", clierr.Describe(nil, status, data))
		}
		var reply struct {
			Digest          string `json:"digest"`
			AlreadyApproved bool   `json:"already_approved"`
		}
		_ = json.Unmarshal(data, &reply)
		if !resultLinkRe.MatchString(reply.Digest) {
			reply.Digest = m[1]
		}
		return reply.Digest, reply.AlreadyApproved, nil
	}
	info, serr := os.Stat(result)
	if serr != nil || !info.Mode().IsRegular() {
		return "", false, fmt.Errorf("--result %q is neither a file nor a coral://artifacts/<digest> link", clitext.Clean(result))
	}
	q := "?session_id=" + url.QueryEscape(sid) + "&tag=" + url.QueryEscape("for review") + "&question=" + url.QueryEscape(question) + "&kind=done&goal=" + fmt.Sprint(goal)
	uri, _, err := uploadArtifactFile(result, q, "none", "the result") // the result belongs to the goal, not to whatever task this agent has open
	if err != nil {
		return "", false, err
	}
	return strings.TrimPrefix(uri, "coral://artifacts/"), false, nil
}

// uploadArtifactFile uploads the file at path as a Coral artifact (POST /api/agent/artifacts with query q, linked to task, a number or "none") and returns its coral://artifacts link and
// media type. what names the file in an error.
func uploadArtifactFile(path, q, task, what string) (uri, mediaType string, err error) {
	f, oerr := os.Open(path)
	if oerr != nil {
		return "", "", oerr
	}
	defer f.Close()
	name := mediatype.EnsureExtension(filepath.Base(path), path)
	req, rerr := http.NewRequest(http.MethodPost, serverURL+"/api/agent/artifacts"+q, f)
	if rerr != nil {
		return "", "", rerr
	}
	req.Header.Set("X-Artifact-Name", name)
	req.Header.Set("X-Artifact-Task", task)
	mt := mediatype.Resolve("", path, name)
	if mt != "" {
		req.Header.Set("X-Artifact-Media-Type", mt)
	}
	wait := clierr.Timeout(5 * time.Minute)
	resp, derr := clihttp.Do(serverURL, req, wait)
	if derr != nil {
		return "", "", derr
	}
	defer resp.Body.Close()
	clierr.NoteStatus(resp.StatusCode)
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var reply struct {
		URI string `json:"uri"`
	}
	_ = json.Unmarshal(bytes.TrimSpace(body), &reply)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || !strings.HasPrefix(reply.URI, "coral://artifacts/") {
		return "", "", fmt.Errorf("could not upload %s: %s", what, clierr.Describe(nil, resp.StatusCode, body))
	}
	return reply.URI, mt, nil
}
